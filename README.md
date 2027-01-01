# <img src="docs/logo.svg" alt="" width="40" align="absmiddle"> twig

**twig 是一个本地知识库，用来整理 Markdown 笔记、网页和论文。**

读到一篇有用的文章，可以把链接发给 Agent，请它整理成知识卡片，关联你以前写过的笔记。下次想起其中一个观点，可以搜索关键词，沿关系图谱找到相关资料，再回到原文核对。

你可以在浏览器和 macOS 桌面端使用同一份资料。写笔记、搜索、阅读和批注都能在本地完成，无需接入 Agent。

[快速开始](#快速开始) · [macOS 桌面端](#macos-桌面端) · [接入 Agent](#接入-agent) · [数据与备份](#数据与备份) · [使用手册](docs/reference.md)

## 快速开始

在 macOS 或 Linux 上准备好 Git、Make、[uv](https://docs.astral.sh/uv/getting-started/installation/) 和 [Node.js](https://nodejs.org/en/download) 22.12+（含 npm）。uv 管理 Python 3.10+ 和后端依赖。只用浏览器时，无需安装 Rust 或配置模型。

```bash
git clone https://github.com/Adenialzz/twig.git
cd twig
make serve
```

首次启动需要联网下载依赖并构建前端。服务默认只监听本机。终端显示服务地址后，打开 <http://127.0.0.1:8765>。twig 会自动创建空的知识库。使用期间保持终端运行，按 `Ctrl+C` 停止服务。下次在仓库目录运行 `make serve` 即可。

### 写下第一篇笔记

1. 点击「Wiki」左侧栏顶部的 **＋**（窄屏时在底部导航栏），选择 **记一篇笔记**，标题填「咖啡实验」。
2. 在正文写下「今天用 16 克咖啡粉和 240 克水，下一杯试试更粗的研磨。」点 **保存笔记**。
3. 按 `⌘K` 或 `Ctrl+K`，输入「研磨」。打开搜索结果，切换到 **原文** 就能看到刚才的记录。

以后再做一次实验，可以在 **阅读笔记** 里补充结果，保留第一次的记录。搜索会匹配标题、资料集、主题、arXiv 编号、笔记原文、阅读笔记和知识卡片。外部文章的全文快照不参与搜索。

### 按主题写随笔

在最左侧的模块栏选择 **随笔**。窄屏时，Wiki、随笔和工作台的切换入口都在顶部。点 **新建随笔**，或选中已有随笔直接续写。正文自动保存，点 **完成** 可以阅读。随笔单独保存在 `journal/`，有独立的全文搜索和标签页，不进入 Wiki 索引。

常写的随笔可以置顶。选择 **排序 → 手动排序** 后用上下箭头调整顺序。置顶和排序保存在当前设备上。

## macOS 桌面端

在上述环境的基础上，安装 Xcode Command Line Tools（`xcode-select --install`）和 [Rust](https://rustup.rs/) 1.97+（含 Cargo）。在克隆好的仓库目录运行以下命令，无需预先启动 Web 服务。

```bash
make desktop
open src-tauri/target/twig.app
```

桌面端会复用同一仓库正在运行的 Web 服务，或自行启动本地服务。按 `⇧⌘K` 可从其他应用唤起搜索。关闭窗口会隐藏应用，按 `⌘Q` 退出。

这是从源码构建的本机应用，运行时依赖仓库中的 `.venv` 和 `web/dist`。请保留仓库目录，移动后重新运行 `make desktop`。

## 接入 Agent

> [!WARNING]
> 工作台允许 Agent 以当前用户的权限读写文件、执行命令，无需逐条确认，访问范围可能超出知识库。使用云端模型时，提示词和读取的资料可能发送给模型服务商。请只处理可信内容，并避免将服务直接暴露到公网。

1. 任选一个本机命令行工具，完成登录或模型配置，并在终端确认能正常对话。支持 [Codex](https://developers.openai.com/codex/cli/)（`codex`）、DeepSeek Harness（`dsh`）和 Antigravity（`agy`）。
2. 打开 **工作台**，选择 **Wiki** 项目，新建会话并选中已配置的工具。
3. 先试着问「根据我的《咖啡实验》，这次的粉水比是多少？引用原文，区分做过的实验和下一步计划。」

要收录外部资料，点击「Wiki」导航栏的 **＋**，直接在小窗里粘贴链接，按 Enter 或点 **收录**。提交成功后，工作台会自动打开这次收录的会话，方便查看进度和继续提问。

下面是一些可以直接发给 Agent 的请求。更多设置见[工作台配置](docs/reference.md#配置-agent)。

| 任务 | 可以这样说 |
| --- | --- |
| 收录链接 | 收录这篇文章，整理出知识卡片，并关联库里讨论同一问题的笔记。（附上网址） |
| 对照资料 | 这篇文章的建议和我的实验记录有哪些差异？把依据链接到对应的原文。 |
| 整理已有笔记 | 检查最近改过的笔记，更新对应的知识卡片和关联，保留笔记原文。 |

已有 Markdown 笔记可以先复制到**知识库目录**下的 `source/notes/`，再请 Agent 按文件名收录。单独复制文件不会自动建立索引。

## 数据与备份

Web 和桌面端默认共用 `~/.twig/wiki`。程序和个人数据分开存放，使用知识库无需配置 Git。

| 目录 | 保存的内容 |
| --- | --- |
| `source/` | Markdown 笔记、专题文章、外部资料快照 |
| `wiki/` | 索引、卡片、主题、批注和阅读笔记 |
| `journal/` | 个人随笔 |
| `.agent-wiki/` | 工作台会话、队列和项目设置，可能含敏感信息 |

**备份时**，先保存编辑并停止服务，再备份整个知识库目录，包括隐藏文件。请将备份保存在私密位置。

**换目录时**，macOS 用户可以从「知识库」菜单选择「复制知识库并切换…」，然后按 `⌘Q` 退出并重开应用。若另有 Web 服务在运行，也要重启该服务。Web 用户可以停止服务后在程序仓库运行以下命令，将资料复制到仓库外的空目录并切换过去。

```bash
uv run python -m backend.storage path
uv run python -m backend.storage copy "$HOME/Documents/Twig"
make serve
```

`copy` 保留原件，工作台会话留在旧库。新建空库、打开已有库或从旧版迁移，请看[选择和迁移知识库](docs/reference.md#选择和迁移知识库)。

## 常见问题

- **8765 端口已占用？** 运行 `AGENTIC_WIKI_WEB_PORT=9000 make serve`，然后打开 <http://127.0.0.1:9000>。
- **工作台找不到命令？** 在启动服务的终端检查 `command -v codex`（按需换成 `dsh` 或 `agy`），修正 `PATH` 后重启服务。桌面端可在菜单栏选择「查看运行环境」。
- **如何更新？** 保存编辑，退出应用并停止服务。在仓库运行 `git pull --ff-only`，然后重新执行 `make serve` 或 `make desktop`。

## 深入了解

- [使用与维护手册](docs/reference.md) · [搜索机制](docs/search.md) · [远程访问与安全部署](docs/remote-access.md)
- [代码目录](docs/reference.md#代码目录) · [编辑器架构](docs/editor-architecture.md) · [Agent 操作规范](AGENTS.md)
- 开发时先运行 `make install` 安装依赖，再用 `make dev` 启动前后端。运行 `make test` 执行 Python 和前端测试。
