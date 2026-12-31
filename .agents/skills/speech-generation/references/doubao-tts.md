# 豆包语音合成 2.0 API

## 开通与凭据

通过[豆包语音控制台](https://console.volcengine.com/speech/)完成注册、实名认证，在同一项目中开通“豆包语音合成模型 2.0”，并创建 API Key。使用系统音色不需要购买声音复刻槽位。

新版使用 `X-Api-Key`；旧版的 App ID / Access Token 不要与新版配置混用。模型开通、Key、音色和额度需对应正确项目。

凭据从用户指定的环境变量或本地 dotenv 文件读取。不要输出 `.env` 全文、Key、完整请求头，也不要把它们放入技能、生成脚本、输出元数据或 Git。

本仓库约定：用户把可用 Key 放在根目录 `.env` 的 `ARK_SPEECH_API_KEY` 中，已成功调用下述语音接口。可以使用此变量，但**仅凭变量名称不能判断其他项目的方舟 Key 也具有语音权限**。不要自动改名、覆盖用户配置，或要求已成功调用的用户重新注册。

dotenv 读取宜使用 `python-dotenv`（如 `dotenv_values`），不执行文件内容；程序只报告配置存在/缺失，不回显值。不要将凭据放入命令行实参。鉴权失败时报告 HTTP 状态及脱敏后的业务错误，不持续重试。

## 已跑通的请求

```text
POST https://openspeech.bytedance.com/api/v3/tts/unidirectional
Content-Type: application/json
X-Api-Key: <从本地读取，不写死>
X-Api-Resource-Id: seed-tts-2.0
X-Api-Request-Id: <每次请求新建 UUID>
```

```json
{
  "user": {"uid": "narration-test"},
  "req_params": {
    "text": "策略，就是把眼前的局面，变成动作选择的规则。",
    "speaker": "zh_female_vv_uranus_bigtts",
    "audio_params": {
      "format": "mp3",
      "sample_rate": 24000,
      "speech_rate": 0
    }
  }
}
```

响应为 HTTP 流中的逐行 JSON，不能把整个响应当一个 JSON 或直接保存为 MP3：

1. 逐行读取，忽略空行，解析 JSON。
2. `code == 0` 的音频记录中，`data` 为 Base64 音频数据，解码后按顺序拼接。
3. `code == 20000000` 表示正常结束。
4. 其他业务错误即失败；**HTTP 200 不代表合成成功**。
5. 确认收到终止成功码且音频非空，再发布最终音频。失败时不把部分输出冒充完整结果。

以上是已验证的 MP3 输出处理；换音频容器时先核对分片格式。先写临时输出，成功后再替换目标文件，避免网络失败覆盖已有成品。

本次使用默认 `speech_rate=0` 已生成约 240 字连续试听，输出位于项目的 `outputs/policy-gradient-popular/audio/doubao-vv-preview.mp3`。这是连通性和音频返回验证，不是所有音色、参数或长文稳定性的实测结论。

## 音色选择

官方音色表在 2026-10-16 查阅时曾列出 16 个系统音色；之后官方列表已扩充，不能再把 16 当作当前总数。具体权限和可用性以当前控制台为准；不要混用 1.0、实时 S2S 专属音色或声音复刻音色 ID。脚本内维护了一份 TTS 2.0 系统音色易读名称映射，可用 `--list-speakers` 查看；接口资源固定为 `seed-tts-2.0`。

优先试听候选：

| 名称 | 类型 | speaker |
| --- | --- | --- |
| Vivi 2.0 | 女声，已调用成功 | `zh_female_vv_uranus_bigtts` |
| 小何 2.0 | 女声，待试听 | `zh_female_xiaohe_uranus_bigtts` |
| 云舟 2.0 | 男声，待试听 | `zh_male_m191_uranus_bigtts` |
| 解说小明 2.0 | 男声，待试听 | `zh_male_jieshuoxiaoming_uranus_bigtts` |

对比用同一段文本和默认语速生成未经变速的原音。名字中的“解说”不证明一定最适合当前讲稿。选定后用完整讲稿验证段落衔接、句速和音色一致性。

## 控制与视频接入

- `audio_params.speech_rate`：官方范围 -50 到 100；0 为默认、-50 为 0.5 倍速、100 为 2 倍速。控制整体速度不保证句内节奏恒定；先听默认速度，再适度调整。
- 需要中性讲解指令时查阅当前文档中的 `req_params.additions.context_texts`；本项目最初成功的试听未使用此字段，不将它标为已验证参数。
- 如使用时间戳、SSML 或音素修正，先确认所选版本和音色支持，并核对最新字段结构；旧文档与新版接口的支持范围可能不同。
- 生成时保留自然句段；字幕另按语义拆成单行。没有服务端时间戳时，可使用本地强制对齐，见 [Qwen 参考中的对齐流程](qwen3-tts.md#可选对齐与语速修正)。
- 先按用户批准的试听规模调用，不为列举音色批量合成所有声音。失败不无限重试；改动请求前先分清鉴权、额度、音色和参数问题。

## 官方资料

- [新版控制台与开通](https://docs.volcengine.com/docs/DoubaoVoice/console-guidance?lang=zh)
- [API Key 使用](https://docs.volcengine.com/docs/DoubaoVoice/APIKeyUsage?lang=zh)
- [单向流式 HTTP 合成](https://docs.volcengine.com/docs/DoubaoVoice/unidirectional-streaming-text-to-speech-http?lang=zh)
- [音色列表](https://docs.volcengine.com/docs/DoubaoVoice/Tonelist-1?lang=zh)
- [计费说明](https://docs.volcengine.com/docs/DoubaoVoice/Billinginstructions-21?lang=zh)

部分官方页面直接读取仅返回 JavaScript 占位，需使用浏览器或官方文档的搜索索引核实正文。不要据此把社区转载当成接口依据。价格、免费额度和音色收费在实际新增方案时重新核对，不写死历史单价。
