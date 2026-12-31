# 本地 Qwen3-TTS CustomVoice

## 已验证范围

本项目运行过 `Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice`，使用 `qwen-tts==0.1.1`、Python 3.12、CUDA、BF16 和 SDPA，生成中文 Serena 音色。GPU 为 A100；不据此承诺其他设备的速度、显存需求或兼容性。

已有资源（使用前确认存在）：

- 权重：仓库根目录的 `models/qwen3_tts_12hz_1p7b_customvoice/`。
- 环境：`/tmp/policy-gradient-tts-venv/`，曾使用 torch 2.14.1、transformers 4.57.3。
- 示例：`outputs/policy-gradient-popular/synthesize.py`。

`/tmp` 环境可能被清理；它不是可移植安装位置。新环境按官方依赖和当前 CUDA 条件安装，不盲目套用历史 torch 版本。

## 部署

先检查已有模型及环境，避免重复下载大权重。缺失时使用 uv 建立独立环境；例如在工作目录执行：

```bash
uv venv --python 3.12 .venv-tts
uv pip install --python .venv-tts/bin/python qwen-tts==0.1.1 soundfile
```

安装前核对官方仓库与 CUDA/PyTorch 要求。完整下载上述 CustomVoice 模型仓库，包含配置、tokenizer、权重以及 `speech_tokenizer/` 等子目录，不仅下载一个权重文件。可使用 Hugging Face 或对应的官方 ModelScope 模型镜像。

网络超时先检查代理配置，但不输出可能包含凭据的代理 URL。本项目 Hugging Face 连接失败时，ModelScope 下载曾成功。

官方入口：[Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS)、[1.7B CustomVoice 权重](https://huggingface.co/Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice)。

## 生成接口

以下为已运行接口的最小改写示例；替换模型目录和文本后，用 `uv run --no-project --python <环境>/bin/python <脚本>` 执行：

```python
import torch
import soundfile as sf
from qwen_tts import Qwen3TTSModel

model = Qwen3TTSModel.from_pretrained(
    "models/qwen3_tts_12hz_1p7b_customvoice",
    device_map="cuda:0",
    dtype=torch.bfloat16,
    attn_implementation="sdpa",
    local_files_only=True,
)
torch.manual_seed(42)
with torch.inference_mode():
    wavs, sr = model.generate_custom_voice(
        text="策略，就是把眼前的局面，变成动作选择的规则。",
        language="Chinese",
        speaker="Serena",
        instruct="标准普通话，平稳中性的课程讲解。保持一致的音色和语速，自然停顿，避免夸张的情绪和语调起伏。",
        do_sample=True,
        temperature=0.5,
        top_p=0.85,
        top_k=30,
        subtalker_dosample=True,
        subtalker_temperature=0.5,
        subtalker_top_p=0.85,
        subtalker_top_k=30,
        max_new_tokens=1000,
    )
sf.write("narration.wav", wavs[0], sr, subtype="PCM_16")
```

本次输出采样率为 24 kHz，通用代码应使用返回的 `sr`。不要将 `generate_custom_voice` 用在 Base 检查点；音色克隆、VoiceDesign 属于其他接口，本技能不声称已经测试。

## 稳定性与失败处理

- 原始流程每章独立生成，即便统一 Serena 和指令，章间仍出现明显韵律差异；它只验证了“能生成”，没有解决听感一致性。
- 同时控制主模型与 subtalker 的采样设置。固定种子便于复现，不能保证跨不同文本的音色、句速一致。
- `max_new_tokens` 是生成上限，不是目标时长或语速开关。根据段落长度留余量，检查结尾有没有截断、循环。曾有段落 seed 42 输出异常，换 seed 43 完成；不要将“某章永远用 43”复制到新任务。
- 异常时先检查文本、上限和输出，做一次有针对性的重试；仍异常则报告，不无限采样筛选。长稿用有语义的段落，避免逐句都重新启动语调。
- 缓存键至少覆盖模型标识、文本、音色、指令、所有生成参数和随机种子。历史项目脚本缓存键未完整涵盖这些内容，不应原样作为通用缓存实现。
- 音量均衡能减轻响度跳变，不能稳定音色。留峰值余量，避免把静音段大幅放大。

## 可选：对齐与语速修正

已验证 `Qwen/Qwen3-ForcedAligner-0.6B`，使用 `qwen-asr==0.0.6`、transformers 4.57.6。在独立环境安装，避免与 TTS 环境的 transformers 版本互相影响。不要依赖历史环境通过 `.pth` 跨环境借用依赖的临时做法。

```python
from qwen_asr import Qwen3ForcedAligner
aligner = Qwen3ForcedAligner.from_pretrained(
    "<完整的本地对齐模型目录>",
    dtype=torch.bfloat16,
    device_map="cuda:0",
    attn_implementation="sdpa",
    local_files_only=True,
)
items = aligner.align(audio=(wav, sr), text=text, language="Chinese")[0]
# item.text / item.start_time / item.end_time
```

其中 `wav` 为音频数组；另行导入 torch。中文返回字级时间；存在零长度字时间戳时，应组合成语义短句，不直接按单字剪音频。强制对齐以输入讲稿为条件，不能代替独立的漏读/错读核验。

本片测得主体短句多在约 5 字/秒，结尾约 3.5 字/秒。后来按短句用 FFmpeg `atempo` 保持音高地修正，目标约 4.5 字/秒，倍率限制 0.80–1.25，并调整句间停顿。这些是本片的修正参数，不是通用“标准普通话语速”。

变速倍率可按 `目标字速 / 原始字速` 估算，避开极短片段；裁剪留出音素余量，防止截掉字头字尾。保留原音，修改后重新对齐或准确映射字幕时间；听感仍不佳时优先重生成或比较另一提供方。

参考：[Qwen3-ASR / ForcedAligner](https://github.com/QwenLM/Qwen3-ASR)。
