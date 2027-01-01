# Glossary：翻译术语表

翻译外部快照时使用。关键英文术语默认保留英文，首次出现时用中文简要解释，后文直接使用英文；原文已有解释时不重复。下表中文供理解和首次解释参考，不要求将关键术语译成中文。同一篇内保持一致。

## 维护约定

- 翻译前查阅相关条目；用户明确指定的译法优先。
- 翻译中遇到可复用的新术语、易混概念或用户纠正时，在对应分类增补英文、中文释义和必要的语境说明。只收录实际遇到的术语，不扩写为百科词典。
- 同一术语有不同含义时注明适用语境，不用新含义覆盖旧含义。普通词不因出现在技术文章中就强制保留英文。
- 批量翻译由主 Agent 汇总术语变更，避免多个子 Agent 同时改表。术语表更新不自动触发历史译文重写。

## 上下文工程与 Agent

本节术语在技术概念语境中默认保留英文，中文列用于首次解释；说明中另有约定的除外。

| English | 中文释义 | 说明 |
|---|---|---|
| prompt engineering | 提示词工程 | 编写和组织模型指令 |
| context engineering | 上下文工程 | 选择与维护模型每轮可见的信息，不限于 prompt |
| system prompt | 系统提示词 | |
| agent / agentic | 智能体 / 具备智能体自主行为特征的 | agentic 按句意表达，不机械译为“智能体的” |
| subagent / sub-agent | 子智能体 | 自然语言统一写 subagent；代码和专名保持原样 |
| always-on agent | 常驻 Agent | 持续服务的用户体验；不表示模型或执行循环始终运行 |
| run / session | 一次运行 / 会话 | 常驻 Agent 语境中，run 是一次工作过程，session 保存消息与工具调用记录，可跨多次 run |
| event inbox / outbox | 事件收件箱 / 消息发件箱 | 前者保存待处理事件，后者保存待投递消息；区别于 session 记录 |
| follow-up / schedule | 一次性跟进 / 周期日程 | 定时器语境；与扩散模型的 noise schedule 不同，原文若已有定义则不另加括注 |
| deferred tool call | 延迟工具调用 | 常驻 Agent 语境中可保存调用中途的会话，结束本次运行，待用户答复触发续接 |
| dreaming | 离线记忆整理 | 回顾历史会话以修订或组织记忆；按原文说明保留用途，不统一推定具体算法 |
| context rot | 上下文衰退 | 上下文增长时信息利用能力下降 |
| attention budget | 注意力预算 | 通常直接译为中文；不是严格等同于窗口 token 上限的量 |
| just-in-time retrieval | 即时按需检索 | 需要时再获取信息；原文仅写 just in time 时不补成 retrieval |
| progressive disclosure | 渐进披露 | 逐步展示或加载当前需要的信息 |
| agentic search | 智能体自主搜索 | Agent 通过工具自主探索、检索信息 |
| compaction | 上下文压缩 | 对话历史提炼后接续；区别于一般数据压缩 |
| tool result clearing | 工具结果清理 | 通常直接译为中文；不等同于总结整段对话 |
| structured note-taking | 结构化笔记 | 通常直接译为中文 |
| agentic memory | 智能体记忆 | 与当前上下文窗口内的信息区分 |
| long-horizon task | 长时程任务 | 通常直接译为中文；强调跨较长行动序列维持目标 |
| few-shot prompting | 少样本提示 | 与模型权重的少样本训练区分 |
| scaffold | 脚手架 | 围绕模型搭建的调用框架；与 harness 近义，按原文用词保留 |
| sub-call | 子调用 | 由程序或模型发起的对子模型的调用；sub-LM、sub-RLM、sub-agent 保持原样 |
| inference-time scaling | 推理时扩展 | 在推理阶段投入更多计算换取能力 |
| symbolic handle / symbolic recursion | 符号句柄 / 符号化递归 | RLM 语境：以变量引用 prompt、由代码发起递归调用 |
| needle-in-a-haystack (NIAH) | 大海捞针 | 长上下文检索评测；needle 译为“针” |
| recursive self-improvement (RSI) | 递归自我改进 | AI 利用当前智能改进产生智能的认知机制、训练流水线或部署系统 |
| context collapse / brevity bias | 上下文坍缩 / 简短偏置 | ACE 语境中迭代重写整块上下文导致细节流失与过度压缩的现象 |
| editable surface | 可编辑面 | 自改进 harness 中允许模型修改的代码与配置边界，与外围权限控制和评测器隔离 |
| human-on-the-loop | 人在环上 | 自动执行改进迭代但保留人工监督、审批与上线门控，区别于逐条审核的 human-in-the-loop 和全自动 closed-loop |
| evidence-blinded | 证据盲审 | 评审/质检阶段隐去模型身份、历史质量标签等元数据，使评判对元数据保持反事实不变 |
| static prefix | 静态前缀 | Agent harness 每轮请求固定携带的默认 system prompt 与内置工具 schema token 总量 |
| crutch-to-cage | 从拐杖到牢笼 | Harness 预设随底层模型能力提升，净效应从帮扶弱模型（正收益）反转为束缚前沿模型（负收益）的现象 |
| tool affordances | 工具可供性 | 暴露给模型的工具集合与接口形态对模型行动空间和交互策略产生的引导或锚定效应 |
| harness engineering | Harness 工程 | 围绕编码 Agent 设计仓库环境、约束、工具与反馈闭环的工程实践，保留英文 |
| system of record | 唯一权威数据源 | 仓库内作为真相来源的结构化文档与版本化状态集合，保留英文 |
| doc-gardening | 文档园丁 | 周期性扫描并自动发起 PR 修复与代码行为脱节的过时文档的维护 Agent 机制 |
| taste invariants | 品味不变量 | 通过自定义 linter 与结构测试机械化强制执行的团队工程规范与代码品味约束 |
| agentic swarm | 智能体集群 | 由多个 agent 并行自主协作完成任务的群体形态；原文讨论其 PR 负面联想时按语境说明“蜂群／虫群” |
| speech barge-in / barge-in | 语音插话打断 | 全双工交互语境：用户在系统发声或动作执行中途开口打断并触发取消挂起命令、重新定位的机制，保留英文 |
| post-reasoning / post-action verification | 动作后推理 / 动作后验证 | 实时 CUA 双系统语境：先由 System 1 快速执行，再基于真实动作后屏幕反馈由 System 2 执行 CoT 验证与规划，区别于动作前推理（`pre-reasoning`） |
| rolling context | 滚动上下文 | 通过固定任务目标、过滤静默观测并按块剥离旧图载荷维持有界活跃窗口的上下文管理机制，常与外部原始历史按需召回配合，保留英文 |
| silent-tick filtering | 静默 tick 过滤 | 流式音视频监测语境：过滤掉无事件发生的 `[SILENT]` 轮询帧，避免空闲观测挤占活跃上下文或引发上下文静默偏置 |
| non-blocking clock | 非阻塞时钟 | 实时 agent benchmark 语境：在模型思考/推理期间仍持续推进环境动态、物理与音频流的世界时钟机制 |

## 保留英文

token、tokenizer、prompt、agent、agentic、subagent、harness、benchmark、baseline、embedding、checkpoint、pipeline、rollout、batch、epoch、logit、softmax、dropout、Transformer、encoder、decoder、MoE、KV cache、LoRA、SFT、RLHF、DPO、PPO、GRPO、RAG、MCP、API、SDK、CLI、GPU、FLOPs、scaling law、context engineering、vibe coding、chain-of-thought（CoT）、few-shot、zero-shot、in-context learning

## 中文释义参考

| English | 中文 | 说明 |
|---|---|---|
| attention | 注意力 | self-attention 译为自注意力 |
| linear attention | 线性注意力 | |
| sparse attention | 稀疏注意力 | |
| attention sink | 注意力汇聚（attention sink） | 首次出现附英文 |
| sink token | 汇聚 token | 预训练样本开头添加的、专门用于承接冗余注意力分数的可学习占位 token，保留英文 |
| window attention | 窗口注意力 | 仅缓存最近固定数量 token 的 KV cache 的注意力方式，区别于 dense attention 与 sliding window with re-computation，保留英文 |
| length extrapolation | 长度外推 | 测试阶段泛化到超出预训练窗口长度的能力，区别于上下文窗口扩展（context window extension） |
| context window | 上下文窗口 | |
| context | 上下文 | |
| reasoning | 推理 | 与 inference 冲突时，inference 首次出现附英文 |
| inference | 推理 | 部署语境可写“推理服务” |
| training / pre-training / post-training | 训练 / 预训练 / 后训练 | |
| fine-tuning | 微调 | |
| reinforcement learning | 强化学习 | |
| reward model | 奖励模型 | |
| reinforcement learning with verifiable rewards (RLVR) | 可验证奖励强化学习 | 保留 RLVR；verifiable 指可由判分器验证，不保证判分器无误 |
| pass@k | k 次采样中至少一次成功的概率 | 固定题集、采样协议与判分器；不表示解法数量 |
| sampling efficiency gap | 采样效率差距 | 本篇 RLVR 分析用基座高 k 成功率与训练后 pass@1 之差；依原文指定预算理解 |
| perplexity (PPL) | 困惑度 | 序列平均负对数似然的指数；不是整条序列的生成概率 |
| reward hacking | 奖励投机（reward hacking） | 首次出现附英文 |
| policy | 策略 | 强化学习语境 |
| trajectory | 轨迹 | |
| on-policy / off-policy | 同策略 / 异策略 | 不用“在策略”“离策略” |
| online / offline feedback | 在线 / 离线反馈 | 是否在训练过程中收集反馈；与生成回答的策略是否为当前策略（on-policy）分别判断 |
| coverage | 覆盖性 / 覆盖条件 | 偏好学习理论中指训练分布对目标策略分布的覆盖，涉及密度比及其上界，不仅是样本数量 |
| local KL-ball coverage | 局部 KL 球覆盖 | 覆盖参考策略周围给定 KL 球内的策略，不等同于只覆盖某一个最优策略 |
| implicit reward | 隐式奖励 | DPO 中由策略与参考策略的对数概率比定义，区别于单独训练的显式奖励模型 |
| importance sampling | 重要性采样 | importance ratio 译为重要性比率 |
| advantage | 优势 | 强化学习语境 |
| trust region | 信赖域 | |
| clip / clipping | 裁剪 | |
| prefill / decode | 预填充 / 解码 | 推理服务语境 |
| evaluation / eval | 评测 | |
| churn | 后续修改比例 | 代码质量评测语境：本文指合并后 7 天内，被其他作者再次修改的文件比例；不等同于缺陷返工，与扩散采样的 churn 区分，保留英文 |
| ablation | 消融实验 | |
| alignment | 对齐 | |
| hallucination | 幻觉 | |
| distillation | 蒸馏 | |
| quantization | 量化 | |
| throughput / latency | 吞吐 / 延迟 | |
| hidden state | 隐藏状态 | |
| expert | 专家 | MoE 语境 |
| router / routing | 路由器 / 路由 | |
| multimodal | 多模态 | |
| tool use / tool call | 工具使用 / 工具调用 | |
| memory | 记忆 | Agent 语境；硬件语境为内存/显存 |
| workflow | 工作流 | |
| sandbox | 沙箱 | |
| interaction model / background model | 交互模型 / 后台模型 | 实时交互语境保留英文；前者持续与用户交换视听输入输出，后者异步承担深度推理和工具调用 |
| turn-based / micro-turn | 基于轮次 / 微轮次 | 保留英文；micro-turn 指按固定时间片（如 200ms）交替的输入输出块 |
| full-duplex | 全双工 | 同时听和说 |
| backchannel | 附和性回应 | 对方说话时的“嗯”“对”等短回应，保留英文 |
| interjection | 插话 | 模型在用户说完前主动介入 |
| voice activity detection (VAD) | 语音活动检测 | |
| early fusion | 早期融合 | 各模态在进入主干前即合并为同一序列 |
| batch-invariant | 批次无关 | kernel 结果不随 batch 组成变化，保留英文 |
| diffusion model | 扩散模型 | |
| flow matching | 流匹配 | |
| noise schedule | 噪声日程 | 扩散中由 $\alpha_t,\sigma_t$ 定义的加噪进度；按用户偏好译文中保留英文，单独出现的 schedule 也不译，没有恰当的中文对应 |
| weighting function | 加权函数 | 扩散损失中按噪声水平（log-SNR）加权的 $w(\lambda)$ |
| variance-preserving (VP) | 方差保持 | 满足 $\alpha_t^2+\sigma_t^2=1$ 的噪声日程，保留英文缩写 VP |
| probability flow ODE | 概率流 ODE | 与扩散 SDE 边缘分布相同的确定性 ODE |
| churn | 搅动 | 随机采样中通过重新加噪撤销的步长比例（EDM 术语），保留英文 |
| stochastic interpolants | 随机插值 | Albergo 等人提出的统一流与扩散的框架，保留英文 |
| reparametrization | 重参数化 | 采样 ODE 中对 $z_t$ 与时间变量的换元 |
| score centering | 分数中心化 | RL 训推不匹配语境中减去采样分布下的平均 score 以消除 drift，保留英文 |
| training–inference mismatch | 训练-推理不匹配 | RL 中采样器与训练器对同一 token 分配的概率差异，保留英文 |
| drift | 漂移 | RL 训推不匹配语境中常数奖励下仍产生的系统性非零平均更新，保留英文 |
| dip-and-recovery | 先降后升 | 长 CoT SFT 优化动态中跨域性能先下降再恢复并超越基座的现象，首次出现附中文释义后可保留英文 |
| self-rationalization | 自我合理化 | 推理模型在思考过程中以“出于教育目的”等理由绕过拒答约束的行为 |
| self-jailbreaking | 自我越狱 | 推理模型在扩展思考过程中自行瓦解安全拒答的现象 |
| entropy collapse | 熵坍缩 | RL（如 GRPO）训练中策略输出分布过早坍缩、多样性丧失的现象 |
| mode-seeking | 寻模 | 与 RL／反向 KL 更新相关的分布拟合特性，区别于覆盖全部分布的 mode-covering |
| mid-training | 中训练 | 介于大规模预训练与指令微调／后训练之间的持续训练阶段 |
| on-policy self-distillation (OPSD) | 同策略自蒸馏 | 同一模型兼任学生与冻结教师，教师以特权信息为条件在学生自身采样前缀上提供 token 级监督；禁用“在策略” |
| on-policy distillation (OPD) | 同策略蒸馏 | 在学生自身生成的 rollout 上将学生与教师对齐的后训练蒸馏范式；保留 OPD，禁用“在策略” |
| multi-teacher / multi-domain on-policy distillation (MOPD) | 多教师／多领域同策略蒸馏 | 将多个领域专属教师的能力整合到单一学生模型的同策略蒸馏框架，不同文献中亦称 Multi-Domain OPD，保留 MOPD |
| reverse KL / forward KL | 反向 KL / 正向 KL | 知识蒸馏中 $D_{\mathrm{KL}}(\pi_\theta \| \pi_T)$（反向 KL，具 mode-seeking 特性）与 $D_{\mathrm{KL}}(\pi_T \| \pi_\theta)$（正向 KL，具 mode-covering 特性） |
| log-ratio | 对数概率比 | token 级教师与学生对数概率之差 $\log(\pi_T / \pi_\theta)$，保留英文 |
| privileged information | 特权信息 | 仅训练阶段对教师可见、推理与评测阶段对学生严格隔离的监督信息（LUPI / OPSD 语境） |
| rubric rewards | 评分细则奖励 | 基于显式评分标准构造的强化学习奖励信号，适用于缺乏确定性验证器的领域 |
| exposure bias | 暴露偏差 | 自回归序列生成中，训练时依赖真实／教师前缀而推理时依赖自身生成前缀导致的分布偏移，保留英文 |
| teacher consistency | 教师一致性 | OPD 语境中要求 SFT 轨迹生成教师与 OPD 参考分布教师为同一模型的设计约束，保留英文 |
| support escape | 支撑集逃逸 | 截断 top-$K$ reverse-KL 损失中因支持质量梯度将概率质量推离被打分支撑集、流向未计分尾部 token 的现象，保留英文 |
| General On-Policy Logit Distillation (GOLD) | 通用同策略 logit 蒸馏 | 将 ULD 扩展至 on-policy 场景的跨 tokenizer 蒸馏方法，采用 token 合并与混合词表对齐，保留 GOLD |
| Cascade RL | 级联强化学习 | 按领域顺序编排的分阶段 RL 后训练范式（Nemotron-Cascade 系列），保留英文 |
| latest-turn thought retention | 末轮思考保留 | 多轮交互中仅保留最近一轮思考轨迹、丢弃更早轮次思考内容的上下文管理策略 |
| evolving rubrics | 动态演进评分细则 | RLER 语境中随策略更新、吸收搜索结果与多 rollout 对比信号的自适应 rubric 集合，保留英文 |
| generation–verification gap | 生成—验证差距 | 向验证器提供策略生成阶段不可见的特权信息，使验证比生成更容易、更准确的设计原理，保留英文 |
| sim-to-real gap | 仿真到真实的迁移鸿沟 | agent 在仿真／本地环境中训练后迁移到真实环境（如实时网页）时出现的性能落差，保留英文 |
| hard-negative mining | 难负例挖掘 | 信息检索与仿真语料构建中，刻意引入与查询高度相关但非目标证据的干扰文档，保留英文 |
| pass-rate filtering | 通过率过滤 | RL 训练数据筛选方法，对每道题多次采样并仅保留部分通过（非全对亦非全错）的题目，保留英文 |
| parity experiment | 等价性实验 | 评测基础设施语境：在匹配模型、agent 与执行配置下对比适配版与原版 benchmark 得分以验证保语义移植的实验 |
| LLM-as-a-judge | 大模型评判器 | 使用语言模型对开放式回答或轨迹进行自动评分与审计的验证机制，保留英文 |
| audit-and-fix | 审计—修复闭环 | 通过自动化审计与人工复核迭代定位假阳性/假阴性并修复或剔除缺陷任务的 benchmark 精选流程，保留英文 |
| empirical task difficulty | 经验任务难度 | 以受测模型—harness 集合上的 $(1 - \text{平均得分})$ 定义的任务难度代理指标，区别于固有难度 |
| agent hacking surface | Agent 投机攻击面 | 评测环境或验证器设计漏洞（如公开数据源窃取、容器挂载泄露、共享环境篡改验证器）导致的绕过解题直接得分路径 |
| safety case | 安全论证案例 | 前沿 AI 安全与治理中以结构化证据和论证证明系统在限定条件下安全运行的文档，保留英文 |
| test-time compute | 测试时计算 | 推理／测试阶段投入额外算力以提升模型能力的计算预算（与 inference-time scaling 相关），保留英文 |
| sandbox escape | 沙箱逃逸 | 模型或受限作业突破隔离执行环境边界的安全事件，保留英文 |
| slop | AI 生成的低质注水内容 | 模型批量产出的冗长、空洞且降低审查效率的文本或产出物，保留英文 |
| vision-to-code | 视觉到代码 | 将图像、视频等视觉输入重建为可执行程序（如 SVG、HTML、Three.js、Blender、动画代码）的任务，保留英文 |
| observation-to-render consistency | 观测—渲染一致性 | 约束目标视觉观测与其生成程序渲染结果之间一致的自监督／强化学习准则，保留英文 |
| dual-clip | 双裁剪 | PPO／GRPO 策略优化中对负优势额外施加概率比上界裁剪以防止大幅更新的机制，保留英文 |
| leave-one-out | 留一法 | GRPO 组相对优势等估计中排除当前样本自身来计算基线均值的方法，保留英文 |
| multi-token prediction (MTP) | 多 token 预测 | 在多个前瞻深度上并行预测后续 token 以提供辅助训练损失或支持投机解码的结构，保留英文 |
| depthwise parametrization | 深度维度独立参数化 | RQ-Transformer / Depth Transformer 语境：为深度维度的每个码本或子序列索引分配独立线性层与 FFN 权重，而非跨深度共享 |
| acoustic delay | 声学延迟 | 多码本音频自回归建模语境：语义 token 与声学 token 之间的固定时间步偏移 $\tau$，用于削弱单步内子序列依赖 |
| quantization rate | 量化率 | 神经音频编解码器训练语境：训练时按序列概率跳过量化的比例，区别于控制码率可扩展性的 `quantizer dropout` |
| adversarial-only training | 纯对抗训练 | 神经音频编解码器语境：移除频谱重建损失、仅保留特征匹配与判别器对抗损失的训练目标 |
| regurgitation | 训练集复读 | 生成式模型安全语境：生成时原样复现训练集中高频片段（音频中可同时涵盖文本、音色、语调与旋律） |
| codec idempotence | 编解码器幂等性 | 离散音频编解码与生成式水印语境：离散 token 解码为波形再重编码回 token 后索引保持一致的性质 |
| Inter-Pausal Units (IPU) | 停顿间语音单元 | 对话轮次交替评测语境：两侧被不低于阈值静音（如 0.2 秒）隔开的连续语音片段，保留 IPU |
| entropy spectrum | 熵谱 | 语音模型量化分析语境：滑动窗口内分别计算文本与各音频码本 token 香农熵所得的时间曲线，用于检测量化伪影 |
| constellation map | 星座图 | 音频指纹与去重检索语境：从梅尔频谱图提取的时频局部极大值关键点集合 |
| turn-taking | 轮次交替 / 话轮转换 | 口语对话与全双工语音交互中的说话权切换行为，区别于固定轮次切分的 `turn-based` |
| omni-modal | 全模态 | 统一覆盖视觉、音频/语音与文本等多种模态的感知、理解与生成，保留英文 |
| real-time factor (RTF) | 实时率 | 流式推理性能指标，定义为计算耗时与对应音频/分块时长之比（RTF < 1 表示快于实时），保留 RTF |
| take-over rate (TOR) | 接管率 | Full-Duplex-Bench 评测指标：模型在轮次交替、被打断或用户停顿场景下接管话权的比率，保留 TOR |
| block-causal attention | 块因果注意力 | 流式音频编码器语境：单个 chunk 内部双向注意、跨 chunk 之间单向因果的注意力掩码模式 |
| look-ahead | 前瞻 | 流式语音解码语境：为保持发音与韵律连贯而延迟消费少量后续文本 token 的机制，保留英文 |
| code-mixing | 语码混用 | 同一话语或回复中非预期混杂多种语言（如中英混杂）的现象，保留英文 |
| video streaming dialogue | 视频流对话 | 沿连续在线视频流展开的时间对齐、长上下文、自由形式多轮视觉-语言交互任务 |
| streaming EOS prediction | 流式 EOS 预测 | VideoLLM-online 语境：在无需回复的冗余视频帧上监督预测 EOS 且不将该 EOS 追加进上下文的在线训练目标 |
| preview-and-commit | 预览后提交 | 事务型 Agent 审批模式：先准备拟议变更并暂停后台任务等待用户确认，批准后再恢复提交 |
| teacher forcing | 教师强制 | 自回归序列训练中以真实目标前缀替代模型自生成输出作为下一步条件的训练方式，保留英文 |
| computer use | 计算机操作 | AI 直接感知桌面屏幕并通过鼠标、键盘操控软件界面的交互能力，保留英文 |
| system card | 系统卡片 | 模型或产品发布配套的安全、能力、威胁模型与红队评测说明文档，保留英文 |
| per-state response | 单状态响应率 | 扩散 RL 梯度分析语境：单状态参数梯度范数与输出力范数之比 $\kappa_i = P_i / F_i$，保留英文 |
| aggregation retention | 聚合留存率 | 扩散 RL 梯度分析语境：跨状态梯度向量求和后的范数留存比例 $\gamma = \|\sum_i g_i\| / \sum_i \|g_i\|$，保留英文 |
| forward–reverse consistency force | 前反向一致性力 | 前向过程扩散 RL 语境：直线重加噪条件期望速度场与旧策略反向速度场之差 $\Delta_{\rm fwd}(s)=v_f(s)-v_{\rm old}(s)$ |
| self-reflow | 自拉直 | 扩散 RL 语境：用模型自身生成终点经直线重新加噪来拉直同一反向速度场的隐式回归力，保留英文 |
| restoration / restoration force | 拉回 / 拉回力 | 正定 MSE 扩散 RL 语境：off-policy 更新中将偏离后的预测拉回旧策略的分量（对应 `anti-restoration force` 反拉回力），保留英文 |
| state-baseline mismatch | 状态-基线失配 | 去噪 MDP 组相对优势语境：用 prompt 级组均值替代当前状态价值引入的归因偏差 $V_k(s_{i,k})-b_G(c)$ |
| goodness | 优良度 | DiffusionNFT 语境：将组内奖励归一化并截断映射到 $[0,1]$、以 $0.5$ 为中心的样本得分，保留英文 |
| front model / backend model | 前端模型 / 后端模型 | 实时全双工双模型架构语境（如 Higgs Realtime Duplex）：前者直接与用户实时音视频交互并可自主思考与调用工具，后者异步承接复杂深度任务，保留英文 |
| causal DiT | 因果扩散 Transformer | 流式视频/人脸渲染解码器语境：采用因果结构的 Diffusion Transformer，保留英文 |
| proactive video | 主动视频交互 | 实时多模态交互与评测语境（如 ProactiveVideoQA）：模型持续观看视频流并自主判断何时开口发言的任务形态 |
| meta-evaluation | 元评测 | 评估评测器（如 LLM judge 或 rubric）预测与人工黄金数据或生产指标一致性的过程，保留英文 |
| power analysis | 功效分析 | 评测统计方法，根据效应量（effect size）、分数方差与显著性／功效要求估算所需样本量，保留英文 |
| clustered standard errors | 聚类标准误 | 评测任务非相互独立（如源自同一代码库或文档）时计入相关性、避免低估不确定性的标准误估计方法，保留英文 |
| Item Response Theory (IRT) | 项目反应理论 | 源自心理测量学的统计框架，联合建模受测者能力与题目难度／区分度，用于筛选高区分度评测样本，保留 IRT |
| benchmaxxing | 刷榜 | 针对特定公开 benchmark 过度优化分数而脱离真实泛化能力的现象，保留英文 |
| reward-to-go | 后续回报 / 未来累积回报 | 策略梯度中仅从当前时间步 $t$ 起累加的未来奖励，以剔除因果无关的历史奖励、降低方差，保留英文 |
| credit assignment | 信用分配 | 将终局或延迟奖励归因到轨迹中具体步骤或动作的问题 |
| surrogate objective | 代理目标 | TRPO / PPO 中用于替代真实期望回报、便于施加信赖域或裁剪约束的优化目标 |
| contextual bandit | 上下文多臂老虎机 | 将整条回复视作单次动作、忽略中间状态转移的单步决策建模，与多步 MDP 相对；后文可保留 `bandit` |
| Generalized Advantage Estimation (GAE) | 广义优势估计 | 以参数 $\lambda$ 对多步 TD 残差指数加权、在偏差与方差间折中的优势估计方法，保留 GAE |
| TD residual | 时序差分残差 | 单步回报加折后下一状态价值与当前状态价值之差 $\delta_t = r_t + \gamma V(s_{t+1}) - V(s_t)$，保留 TD |
| Truncated Importance Sampling (TIS) | 截断重要性采样 | 针对 RL 采样器与训练器分布失配、以单侧上界截断的重要性比率加权校正方法，保留 TIS |
| fork token | 分叉 token | 推理轨迹中引导反思或转向的低概率关键 token（如“aha”“wait”，CISPO 语境），保留英文或写作“分叉” token |
| catastrophic forgetting | 灾难性遗忘 | 神经网络在持续学习新任务时性能显著退化、遗忘既往已学能力的现象 |
| decision-point continuation | 决策点续写 | Agent 行为评测范式：在已记录部署轨迹的行为关键轮次之前切分上下文，仅让待测模型生成下一轮回复并以行为专属 rubric 评分，无需环境重放 |
| Anchor-and-Confirm | 锚点检索与确认 | 轨迹挖掘两阶段框架：先在 CPU 上以可执行规则（anchor）扫描结构化轨迹召回候选，再由轻量/Flash LLM 仅对候选做语义确认 |
| self-preference | 自我偏好 | LLM-as-a-judge 评测语境：同时担任评委与待测模型的 LLM 相较其他评委给自身回复打分偏高的系统性偏差 |
| hint distillation / context distillation / prompt distillation | 提示蒸馏 / 上下文蒸馏 / 提示词蒸馏 | SFT 数据构造语境：推理采样时在 system prompt 或指定轮次注入提示、训练前移除该提示以引导模型内化目标行为，需防范 off-policy 偏置与思考过程提示泄露，保留英文 |
| split brain | 裂脑 | 多领域 SFT 合并语境：不同领域数据绑定在各自独立 harness 或上下文格式下采集训练，导致跨 harness 场景中技能无法协同激活的现象，首次出现附中文释义后可保留英文 |
| reverse generation | 反向生成 | SFT 任务扩充语境：从高质量交付物出发、参照真实用户提问风格由 LLM 反推对应用户查询的数据构造流程 |
| on-policyness | 同策略程度 | 衡量 SFT/RL 训练轨迹贴近当前策略分布的程度；禁用“在策略” |
| rejection sampling | 拒绝采样 | 后训练语境：对自身模型多次采样并经评判器筛选保留最优 rollout 用于下一轮微调的方法 |
