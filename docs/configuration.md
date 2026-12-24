# 配置与存储

命令行阅读：`twig guide configuration`。

## 选择用户配置

默认文件是 `~/.twig/config.toml`。全局参数 `--config PATH` 可以放在子命令前后；相对路径以命令调用目录为基准。它同时选择登记表、用户启动配置和项目状态所在目录，不再读取默认用户配置。

```sh
twig --config ~/work/twig/config.toml ls
twig ls myapp --config ~/work/twig/config.toml
```

## 项目登记与默认启动配置

```toml
[projects.myapp]
path = "/home/me/projects/myapp"

[tmux]
panes = [
  { focus = true },
  { split = "right", percent = 35 },
]
```

推荐用 `twig add myapp --path /path/to/myapp` 登记。手工配置的项目路径须是绝对路径或以 `~/` 开头；仅写登记表不会完成项目初始化。twig 更新登记时保留 tmux 和 Zed 配置，但重新序列化 TOML，不保留手写注释。remote 以 Git 为准，不在登记表中维护。

## 在本机 Zed 打开远程任务

在运行 Twig 的服务器上，编辑 `--config` 所选的用户配置（默认 `~/.twig/config.toml`）：

```toml
[zed]
ssh_host = "me@devbox:2222"
```

`ssh_host` 支持本机 `~/.ssh/config` 中的别名（如 `devbox`），或 `[user@]host[:port]`；IPv6 地址使用方括号。这里填写的是运行 Zed 的电脑连接服务器所用的地址，不是服务器自己的 SSH 别名；不包含协议、路径或密码。密钥、跳板机等仍由本机 SSH 配置管理。多台电脑连接时，可使用共同的 SSH 别名。

进入任务工作台后，底部状态栏右侧显示「用 Zed 打开 ↗」，其 `zed://ssh/...` 链接自动带上当前任务的绝对 Worktree 路径，主工作目录也支持（Console 全局导航页不显示该入口）。在支持 OSC 8 的终端中 Cmd/Ctrl + 点击，由本机打开 Zed 并连接服务器。Twig 不执行远程 `zed` 命令，也不主动唤起本机程序；本机终端、系统协议关联和 Zed 必须支持该链接。若终端启用了鼠标上报，打开链接的修饰键以终端设置为准。

未配置或格式错误时底栏不显示该入口，也不继续提供旧链接。修改配置保存后，工作台会自动生效或停用旧链接；切换任务窗口时链接跟随更新。按下 `Ctrl-W` 前缀、拖选文本、打开任务列表弹窗或终端过窄时暂停提供链接，恢复后重新提供；没有键盘直接打开功能。

## 项目启动配置

主仓库 `.twig/config.toml` 的 `[tmux]` 整体覆盖用户 `[tmux]`，不合并 Pane。项目未定义该节时才继承用户配置；空 `[tmux]` 或 `panes = []` 明确恢复单 Shell。配置错误直接报错。

项目配置始终从主仓库读取，不从任务分支或调用目录读取。字段、运行模式和实例见 [任务窗口](windows.md)（`twig guide windows`）。Twig 内置工作台的快捷键、鼠标交互与外观由 Twig 定义，不加载 tmux 状态栏或键绑定；操作见 [Console](console.md)。

## 项目资源与任务状态

默认结构如下；使用其他配置文件时以该文件所在目录为数据根目录：

```text
~/.twig/
├── config.toml
├── config.lock
└── projects/
    └── <仓库 ID>/
        ├── config.json
        ├── state.json
        └── lock
```

- `config.lock`：写登记表期间的互斥锁。
- `config.json`：项目 version、主目录 main、Worktree 根目录 root、基础分支 base、合并目标 target、tmux session。
- `state.json`：任务名对应的 branch、base、path。
- `lock`：项目命令运行期间的互斥锁。

仓库 ID 来自规范化共享 Git 目录路径的稳定哈希。主仓库与关联 Worktree 共用状态，同一远端的不同本地克隆独立存储。别名不参与 ID。相同目录下的不同登记表共享项目状态；不同目录隔离内部状态，但不隔离 Git、Worktree 或 tmux 外部资源。

`add --base/--target/--root` 用于首次初始化。已初始化项目不能通过 add 重新指定 root 或改变 base/target；需要修改已有资源参数时编辑错误提示所指向的 config.json。修改路径不会自动移动资源，须先核实真实 Git/tmux 状态；不要把编辑状态文件当成迁移工具。

取消登记保留项目状态。twig 不自动迁移仓库路径，不清理仓库删除后的残留状态；也不读取或迁移旧 `.git/twig/` 数据。不要直接删除状态目录来重置仍在使用的任务，这不会清理外部资源，也不会使 twig 自动接管它们。

异常锁和资源不一致见 [故障排查](troubleshooting.md)（`twig guide troubleshooting`）。

项目条目的可选 `last_used` 由 Twig 自动记录，为 Unix 毫秒时间戳，用于 Console 最近使用排序。成功创建任务（含 `new --no-open`）或进入工作台时更新，遵循 `--config`；保存时保留项目路径和启动配置，并重新序列化 TOML。

## 可选主控数据

主控默认保存于 `~/.twig/controller/`，包含 workspace 和 runtime.json；遵循 `--config` 隔离，详情见 [主控 Agent](agent.md)。受管任务登记记录增加 `agent_thread`，工作树创建 `.twig/state.md`，由共享 Git `info/exclude` 精确忽略。普通任务不创建这些资源，不迁移旧任务。飞书主动通知地址通过 Twig 后台环境 `TWIG_FEISHU_WEBHOOK_URL` 传入；双向机器人另使用 APP_ID、APP_SECRET 和允许用户列表，申请、完整变量名和配置步骤见[飞书机器人指南](feishu.md)。本地核心操作位于配置旁 `operations/<配置身份>/operations/<ID>.json`，与后台操作分开保存，共用执行锁；`operation ls/show` 汇总读取。后台操作和渠道状态位于配置旁 `daemon/<配置身份>/`，不写入 config.toml。
