# twig

本仓库维护 twig 程序。用户提供自己的笔记、博客的 Markdown 源码，以及自己感兴趣的网络上的其他资源。Agent 一次编译并持续维护 wiki，便于快速索引、链接相关知识。在用户需要时，agent 主要基于预编译的 wiki 回答用户的问题，与用户进行讨论。

## 涉及知识库资料时先定位知识库

在程序目录运行 `uv run python -m backend.storage path` 获取当前知识库。Web、桌面和命令行共用这个目录，默认是 `~/.twig/wiki`。本文和各技能里的 `source/`、`wiki/`、`journal/`、`evals/` 和会话目录均相对于知识库。读取和编辑请使用该目录下的路径。程序、文档、技能和命令则相对于本仓库。不要在本仓库创建个人资料或把任何知识库加入程序 Git。测试一律使用临时知识库。资料维护与程序提交分开进行。工作台只对当轮的文件哈希差异进行结构检查，不依赖 Git。

## 数据模型

见 `schema.py`。两类对象：

- `Document`：一篇笔记、专题文章或外部资源。`doc_type` 区分 `user_note` / `article` / `external_resource`。
- `Topic`：一个主题簇。

主题按具体问题平铺，涵盖技术、人文、商业、生活等内容，不保留领域大类或父子层级。一篇文档可属于多个主题，以实质讲解或证据贡献为依据，不能仅因提及就归入；`topics` 首项放首要阅读入口（当前图谱据此着色），其他主题同样参与连线与筛选。主题叙事围绕问题和方法组织，不按模型品牌追加大段分组。

外部资源必填 `resource_type`，每篇选一个主要类型：`paper`（研究论文）、`article`（文章）、`docs`（参考文档）、`product`（产品介绍）、`git_repo`（Git 仓库整体）。外部文章涵盖技术解读、评论、随笔等，没有合适主题时允许 `topics: []`。按内容主要用途判断，不按网站或发布渠道判断；仓库内单篇文档仍按其内容分类。与主题 `topics` 独立；本地笔记和项目文档不填写。分类以 `wiki/index.json` 为准，卡片元信息同步；目录仍按标题组织，快照与维护状态不复制分类。

`collections` 用于按具体产品、软件库或工作项目打包汇总的一组跨类型资料（可同时包含外部资料、专题文章和笔记），每篇可属于多个资料集，未归组时省略。名称为非空、无首尾空格、不含逗号或方括号的文本，沿用索引中已有写法；允许单篇建集，方便新项目从第一篇笔记开始归组。独立论文、算法文献或训练框架、评测资料不因篇数较多就自动建集；TRL 和 Terminal-Bench 按用户要求不归组。例如 dots 的官方文档、产品介绍和安全文章共同归入 `collections: ["dots"]`；「看山 Agent」相关的方案笔记、总结大纲和专题调研共同归入 `collections: ["看山 Agent"]`。`collections` 回答“这组资料属于哪个产品或项目”，`topics` 回答“讨论哪些问题”；两者独立。

`collections` 以 `wiki/index.json` 为准，卡片元信息用 `- **collections**: [名称1, 名称2]` 同步；未归组时卡片也省略这一行。资料集列表及篇数从文档推导，不新增 Collection 对象或叙事页，目录保持平铺；快照与维护状态不复制该字段。仅调整归属不推进原文内容核验时间。

`updated_at` 表示文档在 wiki 中最近一次实际内容更新的时间，以 `wiki/index.json` 为准，使用含时区的 ISO 8601 时间戳。所有类型的新文档收录时初始化为 `ingested_at`；后续维护中，原文或快照正文、卡片的摘要、解释或结论等实质内容发生变化时，在完成维护后更新，`ingested_at` 保持不变。通过网页编辑笔记时，正文或标题实际变化会在保存时同步更新 `updated_at`。保存有实际变化的阅读笔记时，也更新对应资料的 `updated_at`。仅调整关联、主题、分类或资料集归属（包括同步原文元信息和卡片中的对应条目）时，只记维护日志，保留原有 `updated_at`。仅核验、重新抓取相同正文、刷新维护记录、迁移路径或修改时间字段本身不推进 `updated_at`；只改主题叙事不推进关联文档的时间。它不代表外部网站的修改时间，也不以 `maintained_at`、`last_verified_at` 或文件 mtime 代替。历史记录缺乏可靠内容变更时间时省略或留空，不以迁移时间回填。页面只展示已知更新时间；按“最近更新”排序时未知项置后。该字段不复制到卡片、快照或维护状态中。

Document / Topic 元数据序列化到 **`wiki/index.json`**（单一事实来源）。`wiki/maintenance.json` 只保存维护完成基线和外部核验记录，不复制标题、分类等元数据。

## 目录布局

```
source/
  notes/<title>.md               # 用户笔记（含项目方案/汇报等本地文档），用户维护，agent 只读
  articles/<title>.md           # 教程、综述与设计分析等专题文章，带 YAML 元信息
  external/<title>/             # 外部正文快照及 snapshot.json

wiki/
  index.json                     # Document + Topic 记录（唯一事实来源）
  figures/<doc_id>/<名称>.svg     # 可选正文配图，按 ID 归属
  maintenance.json               # 已整理原文的哈希及维护时间；外部核验记录
  CHANGELOG.md                   # 按维护任务记录增删改、关联调整及原因
  cards/
    <doc_id>-<slug>.md           # 每个 Document 一张结构化卡片；slug 从 title 生成
  topics/
    <topic.slug>.md              # 每个 Topic 的"核心脉络"叙事
```

路径由约定推导，**不进 schema**：卡片位置由 `doc_id` 唯一确定，叙事页由 `Topic.slug` 唯一确定。

外部资源保留 URL，正文统一转换为 Markdown，本地只保存 `source.md` 与 `snapshot.json`，不保留 PDF/HTML。按需将正文快照存入 `source/external/<title>/`。目录名按卡片相同规则替换标题中的路径特殊字符，同名资源加来源等可读后缀；按标题定位快照，用 `snapshot.json` 中的 `doc_id` 核对身份，必要时遍历快照元数据按 ID 查找。改标题时同步重命名目录并更新链接。查询先读卡片，再按需读快照；快照缺失、不完整或需要最新信息时凭 `Document.source` 回抓。Git 仓库（`git_repo`）不保存拼贴源码快照也不走翻译，改为「精炼中文卡片 + 详尽中文正文」双层收录：卡片提炼定位、架构骨架与核心技术点摘要，详尽拆解正文存入 `source/external/<title>/source.md`（配 `snapshot.json` 记录 `doc_id`、仓库 URL、依据的 commit 版本及文件哈希），围绕用户关注点与 Agent 通览发现的亮眼设计展开实现机制、数据结构、流程图与固定 commit 的 GitHub 源码直链，并在 `maintenance.json` 记录 `last_verified_commit`；后续按需往同篇正文与卡片追加新技术点，查询涉及最新现状或未覆盖模块时先核对远端 HEAD 再查对应源码；阅读器对有本地正文的 `git_repo` 显示「正文」标签页，无本地正文时隐藏该标签页。快照格式见 [外部正文快照](docs/reference.md#外部正文快照)；下载成功不等于卡片已核验。

专题文章以 `article` 收录，位于 `source/articles/`（可递归）。每篇必填 YAML front matter：`title`、`topics`（slug 列表）、`abstract`、`create_time`、`update_time`（含时区 ISO 8601）、`contributors`（非空列表）、`status`（`draft` / `final`）。Agent 按用户写作任务维护；draft 表示草稿，final 表示用户确认定稿。未经用户确认不将草稿标为 final，定稿不等于方案已实施或事实已验证。文档正文修订时更新 update_time，create_time 保持不变；首次迁入文章目录时可用登记时间并注明此前创建时间的精度。

`doc_id`、`related_to` 仍由索引管理；文章原文的 title/topics 是 wiki-ingest 输入，收录时同步到索引，浏览和检索继续以索引为准。两者不一致时 wiki-lint 报错，不能自动选择某一方覆盖另一方。摘要、参与者、状态与更新时间保留在原文，卡片说明文章结论、建议与待验证项；创建时间映射为 source_created_at。本地哈希扫描和完成基线覆盖 article。contributors 记录参与构思、整理和修订的人，author 可标明实际作者。格式与示例见 [专题文章](docs/reference.md#专题文章)。本地 article 与外部资源的 resource_type: article 独立；筛选前者用 article，后者用 resource:article，其他外部子类型也使用 resource: 前缀。

笔记统一以 `user_note` 收录到 `source/notes/`，只保存用户自己写的想法、理解和总结；他人内容由用户自行总结成笔记，不直接以摘录收录为笔记。长短不分类型，允许 `topics: []`，不要求为随手记录扩写内容或创建主题。最小卡片保留 type/topics/source 与 TL;DR，由 Agent 提炼主要观点；内容复杂时再补覆盖范围、术语与关联，不将设想写成已证实结论。阅读默认打开笔记原文，标题、主题和关联以索引为准，原文参与本地维护扫描。

网页「记一篇笔记」经 `/api/notes` 直接登记原文、卡片、索引、维护基线和日志（支持同时选择或新建多个资料集），复用本机请求校验与 Agent 操作锁；Agent 运行期间拒绝网页保存，避免同时写索引。`backend/notes.py` 提供共用创建函数和命令行入口，新建文件为 `source/notes/<标题>-<doc_id>.md`，YAML 记录含时区的 `create_time`，已有笔记无需补齐元信息或重命名。网页不依赖模型；对话按 wiki-ingest 流程调用该入口后按需整理主题、关联。基线表示卡片忠实保存输入，不表示观点已经事实核验。测试必须使用临时知识库。

## 编辑规范

`docs/` 存放面向使用者和维护者的说明、设计文档；`.agents/` 存放 Agent 执行任务时遵循的规范和技能。`.claude/skills` 是指向 `.agents/skills` 的软链接，供 Claude Code 发现项目技能；技能只在 `.agents/skills/` 维护。

Agent 撰写或修订文档前，阅读并遵循 [AGENT 行文规范](.agents/AGENT行文规范.md)。引用格式与行文要求统一在该文档维护。

英文外部快照可附中文译文 `source/external/<title>/translation.zh.md`，规则与检查脚本见 `.agents/skills/wiki-translate/SKILL.md`。译文只作阅读辅助，`source.md` 仍是唯一原文；翻译不推进内容更新时间与核验状态，不记入 CHANGELOG。

## Wiki 技能

- `wiki-query`：仅用于询问库内资料或其涵盖的知识主题。详见 `.agents/skills/wiki-query/SKILL.md`。
- `wiki-ingest`：把新增笔记 / 专题文章 / 项目文档 / 外部资源登记到 wiki。详见 `.agents/skills/wiki-ingest/SKILL.md`。
- `wiki-lint`：结构检查加全量深度核验，逐篇对照原文复核卡片、关联与主题叙事；单独运行脚本只算结构检查。详见 `.agents/skills/wiki-lint/SKILL.md`。

按本轮意图选择 Wiki 技能，仅用于知识库内容的查询、收录、维护、核验、写作和翻译。讨论 twig 的代码、架构、产品设计、技能实现或开发维护时，默认依据源码和项目文档回答。仅提及技能名、知识库概念、路径或 URL 不触发操作。只有用户明确要求对库内内容执行相应操作时，才在项目讨论中使用对应技能。

为知识库撰写或修订专题文章时使用 `.agents/skills/wiki-article/SKILL.md`：先查库并给出提纲与拟收录清单，用户确认后回到原文取材、成文、配图，再按 wiki-ingest 流程登记。

## Web 阅读器、知识关系图与 Agent 工作台

每次修改前端并完成构建后，必须在 ChatGPT 右侧预览栏打开本次改动对应的页面，检查实际显示和交互，并保留页面供用户查看。预览固定使用 `http://127.0.0.1:8877`（`AGENTIC_WIKI_WEB_PORT=8877`）。已有预览时复用并刷新该标签页，不影响默认端口上的服务。

Web 后端集中在 `backend/`：`server.py` 负责 HTTP 服务，`agent.py` 负责编排各运行时的会话和轮次。`cli/` 保留命令行工具，`scripts/` 保留维护、评测及开发启动脚本。前端按 `web/src/reader/`、`graph/`、`agent/` 组织功能与样式，共享组件和工具位于 `web/src/` 根层；前端测试跟随组件，Python 测试放在 `tests/`。

`uv run python -m backend.server` 启动本地 Web UI，前端采用 React + TypeScript + Vite，源码入口为 `web/src/main.tsx`，HTML 入口为 `web/index.html`，左侧导航在资料与关系图谱（`/graph`）之间切换。颜色、字号与尺寸统一由 `web/src/app.css` 的 CSS 变量定义，深色主题只覆盖颜色变量，图谱画布同样读取这些变量；主题选择保存在浏览器本地，图标集中在 `web/src/Icon.tsx`。`⌘K` 快速跳转（`web/src/CommandPalette.tsx`）复用 `/api/search`。图谱实现在 `web/src/graph/Graph.tsx`、`web/src/graph/graphCanvas.ts` 和 `web/src/graph/graph.css`，与阅读器共享导航、主题配色和 `/api/library` 数据；离开图谱视图时释放动画与尺寸监听。阅读器支持资料集/主题/类型筛选、标题与卡片搜索、卡片/原文/已登记中文译文切换（译文不进搜索索引）、公式和代码渲染。Mermaid 代码块由 `web/src/Markdown.tsx` 按需加载 `web/src/mermaid.ts` 渲染为 SVG，使用 strict 安全模式；切换文档时忽略旧渲染结果，失败保留源码与错误提示，依赖随本地构建发布。引用块首行为 `[!type]-` / `[!type]+` 的 Obsidian callout 在 `renderMarkdown` 中转为可折叠的 `<details>`，不开放原始 HTML。`/api/library` 从现有文件生成阅读所需数据，通过 `snapshot.json` 的 `doc_id` 定位成功的外部快照。卡片路径由服务按文件名推导，资料列表仅返回卡片摘要，打开卡片时按需读取正文；不另存索引或图数据，不在浏览时更新维护状态或触发 Agent。Web 写任务结束后刷新阅读索引；外部修改后手动刷新页面。前端依赖通过 `web/package-lock.json` 锁定。首次运行 `npm --prefix web ci`，修改前端后运行 `npm --prefix web run build`；服务只提供 `web/dist/` 构建产物，不开放前端源码或 node_modules。根目录 Makefile 提供 install/build/serve/dev/test/check；`make serve` 通过 `scripts/install_web.mjs` 检查依赖文件内容指纹，仅在指纹缺失或变化时运行 `npm ci`，安装成功后将指纹保存在 `web/node_modules/`，再构建并启动；`make install` 强制安装并更新指纹，`make dev` 同时管理后端与 Vite，任一退出时停止另一进程组。后端及 Vite 代理统一读取 `AGENTIC_WIKI_WEB_PORT`（默认 8765），该变量不改变 Vite 自身的开发端口；前端测试运行 `npm --prefix web test`。页面不依赖运行时 CDN。 搜索由 `backend/search.py` 的 SQLite FTS5 BM25 提供，中文使用 jieba 搜索分词，英文完整 token 匹配；阅读器与图谱共用 `/api/search` 和 `web/src/useSearch.ts`，不能重新使用子串匹配。搜索索引保存在内存，知识索引、卡片、本地笔记原文或阅读笔记文件版本变化后重建；不改写知识内容或维护状态。搜索默认按相关度排序，索引标题、元数据（资料集、主题名与来源中的 arXiv 编号）、用户自写内容（本地笔记原文与阅读笔记，权重高于卡片）及卡片正文，返回原始可见文本的命中片段及 UTF-16 高亮位置；关联说明、普通链接地址和维护说明不参与索引。

交互式嵌入由 `web/src/reader/interactive.ts` 处理。已登记资料用 `interactive` 围栏引用 `wiki/figures/<doc_id>/<名称>.html`，只放已审查的自包含文件，规则见 [交互组件示例](docs/reference.md#交互组件示例)。保持 iframe 沙箱、内容安全策略和组件源码的纯文本响应。外观随阅读器同步，同篇正文内通过独立 MessageChannel 转发组件状态，切换正文时释放端口。

静态正文配图为 SVG（手写或由 `scripts/figures/<doc_id>_figures.py` 生成，公共排版工具在 `scripts/figures/svg_figures.py`），保存为 `wiki/figures/<doc_id>/<名称>.svg`，以相对路径 Markdown 图片插入；不截图成 PNG，详见 [正文配图](docs/reference.md#正文配图)。

Web 与桌面端共用 `backend/agent.py` 的 `AgentService`。`backend/workbench/` 分别处理 Codex 通信（rpc）、会话与历史存储（sessions）、待发队列（queue）、项目和模型目录（catalogs）、消息合并（transcript）、知识库检查（checks）和状态推送（events、stream）。状态变更在服务的 condition 锁内推进版本并通知订阅者，网络写入在锁外完成。只有已有消息的连续文本追加可以发增量，其他变化使用快照。保留 `/api/agent/state` 的长轮询和既有写接口，`/api/agent/events` 复用相同的访问校验。前端 `web/src/agent/agentStream.ts` 负责订阅、校验版本和回退。

工作台页面在 `web/src/agent/` / `web/src/agent/agent.css`。Codex 通过本机 `codex app-server --stdio` 接入，`backend/runtimes.py` 适配 DSH headless JSON 与 Antigravity ACP。后两者每轮启动独立子进程，按 native_id 恢复原生会话。DSH 设置 danger-full-access / never，agy 设置 --dangerously-skip-permissions。新会话由浏览器记住上次选择，已有会话绑定 runtime，旧记录默认 codex。服务启动时读取 `.agent-wiki/workspaces.json`（项目名到绝对路径），内置 Wiki 指向当前知识库。通过 `/api/agent/projects` 浏览服务器目录、添加、创建和移除项目，使用写请求校验和原子写入，通知所有页面刷新。移除只改配置，保留目录及会话。新会话绑定项目名和解析后的路径，旧会话默认 Wiki。续聊校验原绑定，目录失效或变化时拒绝发送。技能按项目目录发现，仅 Wiki 会话附加资料和专属指令；桌面端最左侧固定 Wiki、随笔、工作台三个模块入口，底部放主题和退出登录，第二列为模块自己的导航。窄屏统一在顶栏切换，三个模块分别记住各自的路由，工作台统一会话入口，不按技能或会话类型分流；同一会话按本轮意图读取 wiki-query / wiki-ingest / wiki-lint 技能。按用户要求统一使用 YOLO：新建和恢复会话设为 danger-full-access / never，每轮显式设置 dangerFullAccess / never；关闭 Codex 内层沙箱与命令/文件权限审批，适配当前容器的 bwrap 限制。工作目录不限制文件权限，执行可访问容器内当前用户可访问的文件；用户补充问题仍沿用现有交互。普通问答和核验只读由指令约束，仅用户明确要求收录、修改或修复时写入。旧会话续聊采用统一规则。资料路径、URL 与维护需求直接通过对话提供，不设置资料或维护操作面板。消息开头或空白后的 `/` 触发技能菜单，`$` 作为普通文本。Codex 通过 `skills/list` 获取可用技能并补全；发送时按正文中的标记附加 skill input，后端核对启用状态和路径，不接受任意技能路径。DSH 从 ctx.skills.snapshot({cwd}) 读取允许用户调用的技能，agy 通过 ACP available_commands_update 读取原生技能与命令（通知可能早于 session/new 响应）。按运行时和项目目录缓存完整结果 60 秒。发送时校验菜单项，原样传递 /名称，不额外扫描目录或注入技能文件路径。agy 的 Wiki 指令走 ACP systemPrompt.append。DSH 用 backend/dsh_models.mjs 临时替代 headless-runner 查询模型与推理档位，按会话保存选择，每轮通过临时 --patch 覆盖 agent-default-model，未选择时沿用本机配置。agy 通过 agy models 查询选项。三个运行时的模型目录按 runtime 缓存在 AgentService 内存中，合并并发查询。首次成功后每 24 小时后台刷新，手动刷新走 POST /api/agent/models/refresh，失败保留旧值，服务关闭时取消定时器。新会话默认使用 Codex 的 `gpt-6-luna`（Low）、DSH 的 DeepSeek-V4.1-Flash（High）或 Antigravity 的 Gemini 4 Hydrogen（High）。已有会话保留所选模型，不改本机全局模型配置。模型和 Fast 控件通过 `model/list` 获取选项和能力，按轮传入 model / serviceTier，不改全局配置；会话索引保存最近使用的模型、推理强度和服务档位。Wiki 会话每轮结束后比较 source / wiki 文件内容哈希，发生变化才执行结构检查和刷新阅读索引；已有未提交内容不等于本轮改动。复用现有技能，不另写一套知识维护规则。不同会话可并行，每个会话同时只运行一轮。按会话隔离停止、状态和内容检查基线。页面离开时关闭 SSE 或取消长轮询，不中断 Agent。正确处理流式消息、审批与完成事件；完成事件可能只含部分 items，不能用它覆盖前面的提问与工具记录。工作台消息支持混排 `openui` / `openui-lang` 代码块，由 `web/src/agent/openuiBlocks.ts` 拆分并按需懒加载 `web/src/agent/openui.tsx`（`@openuidev/react-lang` 轻量组件库）流式渲染，追问按钮回填输入框供用户确认；对应调用规范维护在 `.agents/skills/openui/SKILL.md`。

会话管理通过 `POST /api/agent/sessions` 和 `web/src/agent/SessionRow.tsx` 实现。改名、归档、取消归档不修改 updated_at，归档会话继续发送时自动恢复。活动会话允许改名、置顶、取消置顶和标记已读。清除未读须匹配轮次。删除须经用户确认，只清理工作台索引、待发消息、本地历史文件和对应缓存，保留运行时原生会话与项目文件。测试使用临时会话。

工作台通过 `POST /api/agent/queue` 管理会话队列和 Codex 插话。待发消息保存到 `.agent-wiki/queues.json`，仅随当前会话返回。成功完成且结构检查未报错才自动续发，重启后手动恢复。插话须校验 `expectedTurnId`。引用由 `web/src/agent/references.ts` 统一排序，`/api/agent/files?q=...` 递归搜索文件名和路径，目录清单缓存最多 15 秒，跳过符号链接和受保护路径。Wiki 正文召回复用 BM25。阅读器提问与审阅意见只填入草稿。按轮保留每次 fileChange，行级评论区分新旧行号。

工作台右侧文件与预览栏由 `web/src/agent/FileViewerPane.tsx` 和 `backend/workspace_files.py` 实现，支持按需展开目录树、多标签只读预览代码（行号高亮与 `#L` 定位）、Markdown（预览/源码切换）、图片（适应/100% 缩放）及对话 `fileChange` 改动 Diff，并支持拖拽分隔线调宽与快捷键 `]` 开关；对话内的项目内相对路径、绝对路径与 `file://` 文件链接和图片均通过 `/api/agent/files`、`/api/agent/file` 与 `/api/agent/raw` 安全联动渲染。三组接口复用 `_local()` 认证并经 `resolve()` 严格限制在当前会话绑定的工作区目录内，拦截越权符号链接、`.git`、`.agent-wiki` 与 `wiki/annotations.json`，`/api/agent/raw` 仅放行图片 MIME 白名单并附 `nosniff` 与无脚本 CSP。

`.agent-wiki/sessions.json` 只保存网页会话索引、运行状态和检查结果，聊天正文和工具记录按会话原子保存到 `.agent-wiki/history/`，旧 Codex 记录首次读取时缓存，续聊上下文由各运行时管理；不提交本地会话。不能把结构检查、任务完成等同于内容已核验。服务不自动 git commit/push，不向静态请求开放隐藏文件、会话索引或目录列表；新增写接口时沿用本机来源与请求标记检查。测试写流程使用独立临时知识库，避免污染真实知识内容。

## 持续维护

arXiv HTML 快照使用 `uv run fetch-arxiv <URL或编号> --doc-id <ID>`（`cli/fetch_arxiv.py`），流程见 [arXiv HTML 抓取工具](docs/reference.md#arxiv-html-抓取工具)。工具只处理抓取、转换和快照报告；卡片、索引、主题及维护核验时间仍按 wiki-ingest 流程更新。

用户新增/修改笔记、专题文章或项目文档后，以及提交前，运行 `uv run python scripts/check_maintenance.py`。默认不联网，只检查本地原文与维护状态并展示已有外部核验记录；需要比较已收录 Git 仓库默认分支 HEAD 时显式加 `--check-remote`。脚本只读，退出码 1 表示存在待维护项或启用后的 Git 远端检查失败，不代表脚本故障。`--json` 提供当前原文哈希、必查卡片、主题/双向关联复核候选和回归题候选，并以 `check_remote` 标明是否启用远端检查；仅启用时报告 HEAD 差异。默认检查通过不表示远端版本已核验，扫描不自动更新已核验 commit。

原文变化时保留 `doc_id`，按 wiki-ingest 的增量维护流程复核内容。先完成卡片、关联与必要主题更新，验证后才更新该文档的维护基线；扫描或只改了一半不能刷新基线。删除或疑似改名只报告，不自动删除文档记录。详情及状态文件格式见 [维护状态格式](docs/reference.md#维护状态格式)。

每次 wiki 知识内容维护任务（包括独立的删除、分类或关联调整）完成并验证通过后，按 知识库的 `wiki/CHANGELOG.md` 的约定新增一条任务记录，说明增删改及原因，并附文档 ID 和有效链接。日志记录变化历史，`maintenance.json` 保存当前维护状态，备份由用户独立管理。

`wiki/CHANGELOG.md` 只记录 wiki 知识内容变更，不记录代码、工具、流程规范变更或无内容改动的检查。纯 wiki-lint 不记日志；根据 wiki-lint 修复知识内容后，记录实际变化及原因。

阅读批注由 `backend/annotations.py` 和 `web/src/reader/useAnnotations.tsx` 管理，通过 `/api/annotations` 读写 `wiki/annotations.json`，复用本机来源与请求标记校验。按文档 ID + card/source/translation 隔离，其他本地文档按路径区分；文字锚点采用选中文字与上下文，歧义或失效时保留批注并提示。标注不写入原文、知识索引或维护状态，不计入知识内容哈希检测或维护日志；批注文件及写入临时文件不开放静态访问，测试使用临时目录。

首页 `web/src/reader/Home.tsx` 默认展示最近阅读的五篇资料，无有效阅读记录时展示最近更新。`wiki.recentReads` 仅保存在浏览器本地。左侧「批注与阅读笔记」由 `web/src/reader/RecentAnnotations.tsx` 通过 `useRecentActivity` 合并 `/api/annotations/recent` 与 `/api/summaries/recent`，支持全部、批注、阅读笔记筛选。批注按 `updated_at`（缺省时 `created_at`），非空总结按文件 mtime 混合倒序展示；阅读笔记的保存操作另行更新对应资料的更新时间。最近总结只读取已登记文档的总结，跳过空文件与符号链接，不写回正文或另建索引。用 `annotation` 参数打开并定位批注，正文内批注仍按文字位置排序。`/doc/<id>/note` 打开阅读笔记视图。`/topic/<slug>` 打开主题脉络，`/library?topic=<slug>` 筛选资料列表。


### 用户的阅读笔记与网页编辑

随笔（/journal）与 Wiki、工作台平级，桌面列表常驻，窄屏列表与正文分页。随笔从列表新建，默认打开编辑器，章节链接进入阅读视图。置顶和手动排序按知识库保存在本机。随笔与资料分别保存标签页，两者均由 `web/src/reader/ReaderTabs.tsx` 管理，左侧列表和筛选独立于文档标签，列表路由不创建标签，当前标签同步 URL，后台标签保留已挂载的阅读器和自动保存。新增全局快捷键或浮窗时通过 ReaderTab 上下文区分活动标签。关闭前提交编辑内容并等待保存，失败保留标签。

阅读页「阅读笔记」（`web/src/reader/Summary.tsx`、`backend/summaries.py`，读写 `wiki/summaries/<doc_id>.md`）与「记一篇笔记 / 编辑原文」（`web/src/reader/NoteForm.tsx`、`backend/notes.py`、`backend/source_editor.py`）共用 `MarkdownEditor.tsx`、`useAutosave.ts` 与按需加载的 Milkdown 可视编辑器（固定 `@milkdown/kit 7.23.0` 与 `remark-math 6.0.0`）。写作与编辑通过 `backend/file_writes.py` 原子替换与 `wiki_write_lock` 跨进程锁落盘，失败自动回滚；复用本机请求检查、Agent 操作锁与正文哈希冲突校验。阅读笔记由用户维护，Agent 不得覆盖。完整编辑器契约、原地编辑与回归测试细则见 [docs/editor-architecture.md](docs/editor-architecture.md)。

### iPhone 局域网原型

`ios/Twig.xcodeproj` 使用 SwiftUI 和 iOS 17，源码在 `ios/Twig/`。客户端复用现有登录、会话快照、SSE 增量和长轮询协议。恢复前台先取完整状态，不自动重放写请求。发送时为每条消息生成 `client_message_id`，重试沿用原编号和请求体。后端将请求摘要和回执保存在知识库的 `.agent-wiki/receipts/`，未确认的请求不重复执行。无编号的调用沿用原发送流程。

登录后默认进入 Wiki。工作台直接展示对话，左侧抽屉按状态和日期分组显示会话，选中后按需订阅该会话的历史和追问。手机回答普通追问时附带服务实例、会话和轮次标识，由后端在处理请求的同一把锁内校验。插话和停止须绑定用户看到的轮次。审批和机密追问留在 Mac 上处理。

桌面、Web 和 iOS 从列表、搜索或最近阅读打开资料时，优先显示译文，其次显示原文，缺少本地正文时才回退到卡片。最近阅读显示目标版本的进度。手动切换版本、批注定位和已打开的标签页保留指定版本。

Wiki 列表与搜索复用现有接口，在线阅读在临时 WKWebView 中打开相同来源的阅读器。资料阅读页由 `ios/Twig/ReadingView.swift` 提供原生导航和工具栏，随 App 打包的 `ReadingPane.js` 和 `ReadingPane.css` 只用于资料页。改动网页阅读器的版本切换、目录、批注或阅读位置存储时，同步检查手机端交互。阅读笔记通过 `/api/summary` 读写，保存须带上读取时的 revision，冲突时保留输入。

分享扩展 `ios/Share/` 使用独立登录。桌面端菜单启动 `src-tauri/MobileSettings.swift`，通过仅当前用户可读写的 `.agent-wiki/mobile.sock` 控制 `backend/mobile.py`。管理操作不开放 HTTP 接口。动态监听仅绑定选定的局域网地址，复用主服务的 AgentService。关闭前撤销全部远程登录。

在 Mac 上运行 `uv run python -m tests.ios_smoke`，使用 Swift 客户端、临时知识库、模拟远程连接和 FakeRPC 验证协议。`uv run --extra push python -m unittest discover -s tests` 包含模拟推送测试。真机安装与跨端验收见 README 和 [iOS 说明](docs/ios.md)，协议测试不能代替真机验证。

### 网络与局域网安全边界

`--proxy-login` 只配合 HTTPS 的 `--public-origin` 使用，监听回环且所有业务入口要求登录，与 `--lan` 互斥。可选 APNs 推送绑定访问会话，设备注销、撤销或过期时移除订阅。通知不携带项目、会话标题和对话内容。

服务默认仅监听回环地址（HTTP/1.1 Keep-Alive + Gzip + `/api/library` ETag）。单独使用 `--public-origin` 时保持回环监听且免密码，用于 `tailscale serve` 等本机私有反向代理，继续校验 Host、Origin 与写请求标记。显式启用 `--lan` 时，远程连接使用本次启动设置的密码登录后可使用完整功能，Session 带 TTL 并自动清理。静态资源、读取和写入接口共用认证入口，本机免登录同时检查连接来源与 Host。使用 `--lan --public-origin` 接受指定 HTTP/HTTPS 转发地址时，所有入口均须密码登录（包括回环连接），HTTPS 来源自动为 Cookie 添加 `Secure`。
