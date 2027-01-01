---
name: wiki-query
description: 仅在用户询问知识库中的笔记、资料或所涵盖的知识主题，或要求基于库内资料解释、比较、讨论时使用。讨论 twig 自身的代码、架构、产品设计、技能配置或开发维护时不触发，除非用户明确要求查阅库内资料。
---

# Wiki Query

基于 wiki 回答用户问题。数据布局见 `.agents/skills/wiki-ingest/SKILL.md` / `schema.py`。

## 检索流程

1. **先读概览，再检索索引**：先读 `wiki/README.md`，了解知识覆盖、代表对象与概念、主题入口及跨主题联系，再检索 `wiki/index.json` 中的 `Document` / `Topic` metadata，依据 `title` / `collection` / `topics` / `related_to` 做粗筛；涉及某产品或系统的一组资料时按 `collection` 聚合，不把它当作技术主题；涉及具体项目时结合 `project` 筛选，定位最相关的若干 `doc_id`。先根据资料确认用户所指的对象或概念，再展开具体问题。概览不替代索引，未列出不等于未收录；检索须覆盖完整索引，不能只读开头若干行后判断没有相关资料。
2. **按需读卡片**：打开对应的 `wiki/cards/<doc_id>-*.md`，通过卡片的"覆盖范围 / 核心观点 / 关键术语"判断相关度，决定是否深入。
3. **按需读 topic 叙事页**：如果问题是"某 topic 下的脉络 / 多篇笔记的关系"，直接读 `wiki/topics/<Topic.slug>.md` 的"核心脉络"段。
4. **按需读原文**：
   - `doc_type` 为 `user_note` / `project_doc` / `article`：读 `Document.source` 指向的本地原文。
   - `doc_type == "external_resource"`：卡片不足时，先按标题（沿用卡片的路径特殊字符替换规则）定位 `source/external/<title>/`，检查 `snapshot.json` 中的 `doc_id` 并读取可用的 `source.md`；同名目录可带来源后缀，必要时遍历 `snapshot.json` 按 ID 查找，公式图表若在转换中缺失或有疑问，按快照记录的 URL 和版本回抓核对。快照缺失、不完整或问题要求最新情况时回抓 `Document.source`（URL）。卡片的"未涉及 / 何时需回抓"标明需深入原文的细节，不表示已有快照时仍必须联网。
   - `resource_type == "git_repo"`：先读卡片中的定位、架构骨架与核心要点；需要实现细节时先读本地详尽拆解正文 `source/external/<title>/source.md`（若存在，核对 `snapshot.json` 的 `doc_id` 与 commit 版本）及带 commit 的源码直链。回答涉及仓库最新现状、未覆盖模块或需核实具体实现细节前，运行 `git ls-remote --symref <仓库 URL> HEAD`，将 HEAD 与 `wiki/maintenance.json` 的 `last_verified_commit` 比较；HEAD 改变或问题超出本地卡片与正文范围时直接查对应 commit / 最新源码文件，先复核所引用的结论；需要持续维护或追加新技术点时按 wiki-ingest 流程更新正文、卡片及核验 commit。远端不可达时仅按已核验 commit 回答，并明确版本与未能检查最新状态；没有核验 commit 时不能把卡片或正文当成当前仓库事实。不要为一次查询未经复核就更新核验状态。
5. **必要时联网搜索**：仅当本地 wiki 明显覆盖不到且没有相关 external_resource 时才启用。

## 回答时的引用规则

- 引用 user_note：给出笔记标题和 Document.source 路径。笔记是用户自己的想法、理解与总结；保留疑问与猜测语气，不将记录当作已验证事实。最小卡片不足时直接读原文。
- 引用 article：给出标题与 `Document.source` 路径，按原文 YAML 的 status 区分文章草稿和用户确认的定稿；定稿不等于已验证事实，保留正文的推断和待验证边界。
- 引用 project_doc：给出项目名、文档标题和 `Document.source` 路径；区分方案、已实施、实验结果及待验证项，不将项目个案泛化为通用结论。
- 引用 external_resource：给出 URL；如果引用的内容来自卡片而非原文，明说"基于卡片记录"，避免冒充。若读取本地快照，标明抓取时间或论文版本，不将其视为当前网页。
- 引用 Git 仓库：给出仓库 URL 和所依据的 commit；涉及具体实现时尽量给出该 commit 下的文件路径。远端 HEAD 比已核验 commit 新时，说明结论核对到了哪个 commit。
- 引用 topic 叙事：给出 `wiki/topics/<slug>.md` 路径。

## 讨论风格

- 用户通常希望先看"整体地图"再看细节。回答复杂问题时先引 topic 脉络，再点到具体 doc。
- 讨论库内知识前先查找 wiki 中的相关信息；
- 回复的最后**必须**标注你参考的文档或外部资源 URL，或者你进行联网搜索所参考的 URL
- 注意，无论是本地笔记、项目文档还是外部资源，都**不能**确保内容是一定合理、准确、全面的；你需要批判性地理解和参考这些资料，有必要是可以自行联网搜索来交叉验证；
- 如果用户问的是"X 和 Y 的区别"这类对比题，优先从 topic 页的"核心脉络"切入，再引两篇笔记对照。
- 遇到 wiki 里没有的内容，**明确说"wiki 没覆盖"**，不要瞎编。

## 输出要求

- 用 $/$$ 来输出行内/单行公式
