# twig

用 Git Worktree 隔离并行开发任务，用内置终端工作台进入和管理任务。Agent 协作与飞书是可选扩展。

一个项目对应一个 tmux Session，一个任务拥有独立的分支、Worktree 和任务窗口。你可以自己在任务中开发，也可以让主控协调多个受管 Codex 会话。

Twig 提供两个可切换的页面：**Console** 管理项目、任务和终端工作台；**Agent** 与主控对话、查看进展。核心 CLI、Console 导航和普通任务工作台可独立使用，无需 Twig daemon 或 Codex。

Console 表单查询在独立线程完成，等待时可按 Esc 取消；项目与分支校验超时会显示错误；删除文件清单不限时，仍可取消。已提交的创建、删除等写操作会继续执行，避免中断后留下不明确的资源状态。

## 核心能力

- **任务隔离与状态白板**：为每项工作创建独立分支、Worktree、`.twig/state.md` 状态文件与 `twig-task` Skill（由共享 Git `info/exclude` 精确忽略），在 Console 列表与详情只读展示阶段和正文，并支持 `twig state PROJECT TASK` 查看。
- **终端工作台**：在 Twig 内使用 Shell、编辑器或任务启动程序，支持分屏、滚动、按住左键配合滚轮跨屏拖选复制，以及双击选词、三击选行复制；复制合并终端自动折行，保留真正换行；离开界面后任务进程继续运行。
- **Zed 远程编辑**：配置 `[zed].ssh_host` 后，在任务工作台底栏点击「用 Zed 打开 ↗」链接，在本机 Zed 打开服务器上的 Worktree；见 [配置说明](docs/configuration.md#在本机-zed-打开远程任务)。

## 可选扩展

启用 Agent、持续监控与通知需要显式启动 Twig daemon；飞书按需配置。

- **对话阅读**：主控回复支持 Markdown 排版、代码高亮与自适应表格；工具过程以紧凑状态和输出预览展示，F4 展开详情；Console 列表、详情、全局监控、底部状态行、表单弹窗和 Agent 对话/输入区也支持拖选、双击选词和三击选行复制。
- **主控协作**：通过 Codex daemon 创建受管任务、派发消息、跟进完成回调，要求子任务回报结果和阻塞，并核对验收。
- **持续后台**：Console、CLI 和飞书共享状态与消息队列；多窗口同步未读，界面退出后继续采集与投递。
- **状态与提醒**：查看 Codex / Claude / Antigravity 会话状态，接收 Codex 消息送达、轮次完成、Claude 状态变化及 Antigravity 轮次完成提醒，从通知直接跳转任务或主控；重要事项可由主控发送飞书通知。Claude 使用零配置轮询，Antigravity 使用官方 hooks 上报，详见 [Console](docs/console.md#antigravity-状态与提醒)。

## 安装

基础环境需要 Git、**tmux 3.8 或更新版本**（Linux 或 macOS）；源码安装还需要 Rust/Cargo 和 Make。可先用 `tmux -V` 检查版本，支持范围见 [安装指南](docs/installation.md)。在仓库目录执行：

```sh
make install
```

`make install` 和 `make install-restart` 在编译前检查 tmux 客户端版本。进入工作台时还会检查实际连接的服务端版本，两者都需要达到 3.8。

已有手动启动的后台，日常更新可用 `make install-restart` 一次完成安装和保留环境重启；仅重启用 `twig daemon restart`。首次升级到支持此命令的版本需先从原环境 stop/start 一次。托管实例使用服务管理器重启，详见 [后台指南](docs/daemon.md)。

确保 `~/.cargo/bin` 在 `PATH` 中。此命令安装 Twig，并将主控 skill 复制更新到 `~/.twig/controller/workspace/.agents/skills/twig-controller/`，不写入 Codex 主目录。

| 可选能力 | 额外依赖 |
| --- | --- |
| 主控与受管 Codex 任务 | 支持 app-server daemon 的 Codex，且服务已启动 |
| Claude 状态与变化提醒 | Twig 后台的 PATH 中有支持 `claude agents --json --all` 的 Claude Code，无需 hooks 或 SDK |
| Antigravity 状态与轮次完成提醒 | 运行 `./scripts/install-agy-hooks.sh` 或在 `~/.gemini/config/hooks.json` 配置 `twig agy-hook` |
| 飞书双向机器人 / 主动 webhook 通知 | curl、应用凭证与允许用户 / `TWIG_FEISHU_WEBHOOK_URL` |

也可用 `cargo install --path . --locked` 只安装二进制；使用主控时需另行复制 skill。完整说明及平台验证范围见 [安装指南](docs/installation.md)。

## 快速开始

### 自己管理任务

先准备一个已有提交的 Git 仓库，登记后创建任务：

```sh
twig add myapp --path ~/projects/myapp
twig new myapp feat/login
```

创建成功后直接进入任务的终端工作台。按 `Ctrl-W d` 返回 Console，任务进程保留。

```sh
twig                         # 打开 Console
twig ls myapp                # 列出项目任务
twig state myapp feat/login  # 只读查看任务 .twig/state.md
twig open myapp feat/login   # 再次进入已有任务
```

普通任务默认启动 Shell，也可配置分屏和启动程序。已有任务使用 `open`，不要重复 `new`。完成后可用 `stop` 停止进程、`rm` 清理资源；操作前阅读 [快速开始](docs/quickstart.md) 和 [安全清理](docs/cleanup.md)。

### 让主控协调任务

完成安装和项目登记后，由你启动 Codex daemon，再打开 Agent 页面：

```sh
codex app-server daemon start
twig daemon start
twig chat
```

例如告诉主控：

> 在 myapp 创建一个受管任务，排查登录失败并补充回归测试。要求子任务回报修改和验证结果，由你检查是否达到验收标准；先不要提交或推送。

主控通过 Twig CLI 操作项目，按内置 skill 派活并跟进。Agent 页面分别标识你的输入、子任务回报和轮次结束通知，子任务消息展示来源项目与任务。也可以自己创建受管任务和发送需求：

```sh
twig new myapp fix/login --agent --no-open
twig agent send --project myapp --task fix/login --message '排查登录失败，补充回归测试，更新 .twig/state.md 并回报结果。'
```

受管任务拥有绑定的 Codex session、持久化消息队列和完成回调。`.twig/state.md` 记录任务目标、进展与验证结果，主控工作区默认位于 `~/.twig/controller/workspace/`。

主控默认 **YOLO：无需审批、完整访问权限**，页面顶部常驻红色提示；子任务沿用 Codex 自身权限配置。

飞书支持应用机器人双向单聊，允许的用户可直接向同一主控发消息，并在已接入单聊中同步用户输入和每轮 Codex 最终回复（从接入时开始只收发新消息，不读取旧历史，工具详情保留在 Console）；旧 webhook 保留为显式主动通知。从个人申请、权限到长连接与凭证配置，见 [飞书机器人指南](docs/feishu.md)（`twig guide feishu`）。后台持续运行与 Linux/macOS 系统托管见 [后台指南](docs/daemon.md)。

## 常用交互

`Ctrl-W d` 表示先按 `Ctrl-W`，再按 `d`。

| 位置 | 按键 | 操作 |
| --- | --- | --- |
| Console 普通导航 / Agent | `Tab` | 切换两个页面，保留选择和草稿 |
| Console 普通导航 | `1` / `2`、`h` / `l`、`Enter` | 聚焦项目 / 任务，进入所选项 |
| Console 普通导航 | `?` | 分组帮助；底栏随焦点显示常用按键 |
| 终端工作台 | `Ctrl-W d` | 返回 Console，保留任务进程 |
| Console / 工作台 | `Ctrl-W f` | 跳转当前通知对应的任务或主控；无卡片时不操作 |
| Console 项目栏、任务栏 / 最近任务标签 | `uu` | 将选中任务标为未读 |
| Console / 工作台 | `Ctrl-W u` | 打开任务列表（Tab 切换未读 / 最近） |
| Agent | `Enter` / `Alt-Enter` | 发送 / 换行 |
| Agent | `Ctrl-C` | 有输入时清空，无输入时退出 Twig |

通知未读会持久化，退出重进仍保留，进入对应任务或 Agent 后清除；后台离线时进入普通任务也会保存已读，不清除尚未看到的新事件。默认保存在 `~/.twig/notifications.json`，不修改配置文件；重启后补查已建立采集基线的新事件。工作台中的 `Ctrl-C` 发送给 Pane 内程序；Console 的表单、搜索和帮助有各自的键位规则。完整操作见 [Console](docs/console.md) 和 [主控指南](docs/agent.md)。

项目和任务列表按最近成功创建任务或进入工作台的时间排序，重启后保留；仅浏览不更新，重排保留当前选择。

## 行为边界

- 普通任务的 `add/ls/new/open/stop/rm`、Console 导航和工作台始终在本地执行，使用调用进程的环境；后台是否在线不改变执行路径。Twig 不启动、重启或停止共享 Codex daemon。
- 主控、受管任务的创建/打开/停止/删除、持续通知及飞书需要 Twig 后台。后台断开不影响普通任务；受管操作明确报错，不回退或重发。
- Console 打开普通任务遇到执行锁忙时立即提示；连接已有窗口不新增操作记录，重建窗口仍记录。终态记录自动归档保留，执行前不扫描完整历史。
- 本地核心操作被强制中断时不会保证继续执行；操作记录和已有资源保留，通过 `twig operation ls/show/resolve` 核对。后台退出后的待核对操作也可离线解除，无需为恢复普通任务启动后台。已启动的 tmux 任务继续独立运行。
- 受管任务通过 `new --agent` 新建，不自动迁移或接管旧任务。普通任务的已有 Codex session 是否可通信，需核对当前 daemon 中的会话并取得用户授权。
- 消息送达和一轮回复完成都不代表任务通过验收。投递结果未知时按消息 ID 核对，不自动重发。
- 新建分支默认 fetch base 的远端 upstream，从最新远端提交创建，不改动本地 base 或工作目录；`--no-fetch` 使用本地 base。复用已有分支不 fetch，其他任务管理不联网，不自动 pull、push 或合并。

## 完整文档

[用户手册](docs/index.md) 按主题提供完整说明，也随二进制分发，支持离线阅读：

```sh
twig --help
twig new --help
twig guide quickstart
twig guide agent
twig guide --all
```

常用主题：[后台与操作查询](docs/daemon.md) · [配置](docs/configuration.md) · [任务窗口与启动命令](docs/windows.md) · [Shell 补全](docs/completion.md) · [Agent 与脚本](docs/automation.md) · [故障排查](docs/troubleshooting.md)。

## 开发

构建用 `make build`，格式检查、Clippy 和 Rust 测试用 `make check`。终端与主控验收使用临时仓库、独立服务和模拟模型，不操作真实用户会话或 webhook。

[GitHub Actions CI](.github/workflows/ci.yml) 的 `check`、`terminal` 和 `agent` 均覆盖 Ubuntu 24.04 与 macOS 26，共六项检查；Agent 使用独立 app-server、本地固定模型和模拟飞书，不访问真实用户会话。运行范围见 [贡献指南](CONTRIBUTING.md#持续集成)。

开发约定见 [AGENTS.md](AGENTS.md)，贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，架构与决策记录见 [DESIGN.md](DESIGN.md)，隔离验收入口见 [examples/README.md](examples/README.md)。
