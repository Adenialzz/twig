mod agent;
mod antigravity;
mod claude;
mod codex;
mod completion;
mod config;
mod console;
mod core;
mod daemon;
mod git;
mod guide;
mod registry;
mod startup;
mod tabs;
mod task_state;
mod tmux;
mod zed;

use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use clap_complete::ArgValueCompleter;
use config::{BranchStart, Config, Feature, Project, State};
use git::git;
use std::{
    io::{self, IsTerminal, Write},
    path::{Path, PathBuf},
};

#[derive(Parser)]
#[command(
    name = "twig",
    version,
    about = "Git Worktree + tmux 任务环境管理",
    after_help = "项目通过登记别名定位；任务命令显式指定项目和任务。裸 twig 打开交互控制台。\n\n普通任务、Console 和工作台无需后台；Agent、受管任务与飞书需显式启动 Twig 后台。\n\n开始使用：\n  twig add myapp --path /path/to/repo\n  twig new myapp auth\n  twig ls myapp\n\n深入阅读：twig <命令> --help；twig guide；twig guide --all"
)]
struct Cli {
    /// 使用其他登记表及同目录项目状态（默认 ~/.twig/config.toml）
    #[arg(long, global = true)]
    config: Option<PathBuf>,
    #[command(subcommand)]
    command: Option<Action>,
}

#[derive(Subcommand, serde::Serialize, serde::Deserialize, Clone)]
enum Action {
    /// 管理 Twig 本机后台；不影响 Codex daemon 和任务进程
    #[command(after_help = "后台管理与托管说明：twig guide daemon")]
    #[serde(skip)]
    Daemon(daemon::Cli),
    /// 查询本地及后台操作的进度与结果
    Operation(daemon::operations::Cli),
    /// 阅读离线用户手册；不带主题时显示导航
    #[command(
        after_help = "示例：twig guide quickstart\n      twig guide windows\n      twig guide --all | less\n\n输出 Markdown 文本，不读取配置、不联网、不调用 Git/tmux，也不自动打开分页器。"
    )]
    #[serde(skip)]
    Guide {
        /// 要阅读的主题；省略时显示手册目录
        #[arg(value_enum)]
        topic: Option<guide::Topic>,
        /// 输出目录及所有主题，不能与主题同时使用
        #[arg(long, conflicts_with = "topic")]
        all: bool,
    },
    /// 全局项目、任务与 Codex / Claude 会话控制台
    #[command(
        after_help = "需要交互终端。任务区 Enter 打开内置终端工作台，Ctrl-W d 返回导航并保留进程。\n浏览不改项目资源；未读状态独立持久化，退出重进仍保留，进入对应任务或 Agent 后清除。提交表单、确认删除和进入缺失窗口会操作资源。\n配置用户级 [zed].ssh_host 后，可在任务工作台底栏 Cmd/Ctrl + 点击「用 Zed 打开 ↗」，在本机 Zed 打开远程目录。\n完整操作说明：twig guide console；脚本请使用 twig ls。"
    )]
    #[serde(skip)]
    Console,
    /// 与主控 Codex 对话；Tab 切换 Console，退出不停止会话
    #[command(
        after_help = "主控默认 YOLO：无需审批、完整访问权限，页面常驻红色提示；子任务权限不变。daemon 不可用时只提示启动。完整说明：twig guide agent"
    )]
    #[serde(skip)]
    Chat,
    /// 主控 Agent CLI；使用 Codex daemon，不启动后台服务
    #[command(after_help = "使用 twig agent init 初始化；完整说明：twig guide agent")]
    Agent(agent::Cli),
    /// 登记并初始化已有 Git 仓库（不联网）
    #[command(
        after_help = "需要已有提交的非裸仓库。同路径复用原别名，别名冲突不覆盖。\n首次初始化创建配置、根目录及主窗口；已有配置时只补登记，冲突初始化参数拒绝。\n示例：twig add myapp --path ~/projects/myapp --base develop\n详细规则：twig guide commands；twig guide configuration"
    )]
    Add {
        /// 项目别名：1–64 位 ASCII 字母数字、横线或下划线，首位为字母数字
        name: String,
        /// 已有仓库路径；支持 ~/ 和相对调用目录的路径
        #[arg(long, value_hint = clap::ValueHint::DirPath)]
        path: PathBuf,
        /// 首次初始化的已有本地基础分支；默认 main，其次 master
        #[arg(long, add = ArgValueCompleter::new(completion::branches))]
        base: Option<String>,
        /// 安全删除的本地合并检查目标；默认等于基础分支
        #[arg(long, add = ArgValueCompleter::new(completion::branches))]
        target: Option<String>,
        /// Worktree 根目录；默认主仓库旁的 <目录名>.worktrees，不能与主目录相互包含
        #[arg(long, value_hint = clap::ValueHint::DirPath)]
        root: Option<PathBuf>,
        #[arg(long, hide = true)]
        print_name: bool,
    },
    /// 创建并进入新任务 Shell 窗口；拒绝已登记的同名任务
    #[command(
        after_help = "任务名直接作为分支名，可用 / 分段，总长 1–64；每段为 ASCII 字母数字、横线或下划线且首位为字母数字，main 保留。\n默认进入内置终端工作台，Ctrl-W d 返回 Console；--no-open 仅准备环境。已登记的同名任务直接报错，请使用 open。\n新建分支前默认 fetch base 的远端 upstream，并从远端最新提交创建；不更新本地 base 或工作目录。失败停止创建，--no-fetch 使用本地 base。\n同名本地分支或远端跟踪分支存在时询问是否使用，默认取消；本地优先，多个 remote 时选择来源，不自动 fetch。非交互环境拒绝。不会接管已有 Worktree；失败保留已创建资源。\n示例：twig new myapp feat/login --no-open\n启动配置：twig guide windows；twig guide troubleshooting"
    )]
    New {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: String,
        /// 任务名
        #[arg(add = ArgValueCompleter::new(completion::tasks))]
        name: String,
        /// 已有本地起点分支；默认项目 base，从其远端 upstream 最新提交创建
        #[arg(long, add = ArgValueCompleter::new(completion::branches))]
        base: Option<String>,
        /// 不进入窗口；仍创建 Pane 并执行配置的启动命令（不是 dry-run）
        #[arg(long)]
        no_open: bool,
        /// 跳过远端更新，从本地 base 创建，适用于离线或纯本地仓库
        #[arg(long)]
        #[serde(default = "legacy_no_fetch")]
        no_fetch: bool,
        /// 创建受管 Codex 任务；专用启动方式替代 tmux 配置，不接管旧任务
        #[arg(long)]
        agent: bool,
        /// Console 确认时的仓库、分支与提交快照
        #[arg(long, hide = true)]
        expected_branch: Option<String>,
    },
    /// 列出项目；指定项目时列出其任务及实际状态
    #[command(
        after_help = "Open 只表示窗口存在；Clean 不包含 ignored 文件，不代表已合并/推送。\nMissing/Mismatch 请检查目录和 stderr 诊断；Mismatch 可能伴随成功退出码。\n示例：twig ls；twig ls myapp\n详细状态：twig guide commands"
    )]
    Ls {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: Option<String>,
    },
    /// 查看任务的状态文件（.twig/state.md，只读）
    #[command(
        after_help = "只读输出任务 Worktree 中的 .twig/state.md，不修改任何文件。\n如需更新阶段或正文，直接用编辑器修改 .twig/state.md。\n示例：twig state myapp auth\n详细说明：twig guide commands"
    )]
    State {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: String,
        /// 任务名
        #[arg(add = ArgValueCompleter::new(completion::tasks))]
        name: String,
    },
    /// 进入任务窗口；窗口丢失时重建 Shell
    #[command(
        after_help = "窗口缺失时会执行当前启动配置；Worktree 缺失或归属错误时报错。分支切换、重命名或 detached HEAD 不阻止进入，删除仍校验登记分支。\n打开内置终端工作台，Ctrl-W d 返回 Console 并选中任务。普通任务不恢复原进程或对话；--agent 任务连接原 Codex session。需要交互终端；脚本准备环境用 new --no-open。\n示例：twig open myapp auth\n详细说明：twig guide windows"
    )]
    Open {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: String,
        /// 任务名
        #[arg(add = ArgValueCompleter::new(completion::tasks))]
        name: String,
    },
    /// 关闭窗口及其中的进程，保留 Worktree 和分支
    #[command(
        after_help = "默认确认后终止窗口内全部进程，保留代码、分支和任务记录。\n受管任务还会中断当前轮次并取消待发消息，不停止共享 daemon。重新准备窗口用 open；stop 不重建缺失窗口。\n示例：twig stop myapp auth\n详细说明：twig guide cleanup"
    )]
    Stop {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: String,
        /// 任务名
        #[arg(add = ArgValueCompleter::new(completion::tasks))]
        name: String,
        /// 跳过终止进程的确认
        #[arg(short = 'y', long)]
        yes: bool,
    },
    /// 取消项目登记；指定任务时安全删除该任务
    #[command(
        after_help = "rm PROJECT 立即取消登记，保留所有资源；rm PROJECT NAME 确认后安全删除任务。\n默认保护未提交、未跟踪、ignored 文件和活动进程，检查合并及本地 upstream；不提供强制删除。\n任务自有的 .twig/state.md 和未改动的 twig-task Skill 及软链接会随任务一并移除，其余 ignored 文件仍需显式 --delete-ignored。\n--target/--keep-branch/--delete-ignored 必须指定任务名。部分失败保留剩余资源。\n示例：twig rm myapp auth --keep-branch\n完整清理条件：twig guide cleanup"
    )]
    Rm {
        /// 已登记的项目别名，不根据当前目录推断
        #[arg(add = ArgValueCompleter::new(completion::projects))]
        project: String,
        /// 任务名；rm 中省略时只取消项目登记
        #[arg(add = ArgValueCompleter::new(completion::tasks))]
        name: Option<String>,
        #[command(flatten)]
        options: RemoveOptions,
        /// 控制台确认时的仓库、分支和路径快照
        #[arg(long, hide = true)]
        expected_task: Option<String>,
    },
    /// Antigravity (agy) Hook 回调；由 hooks.json 自动调用
    #[command(name = "agy-hook", hide = true)]
    #[serde(skip)]
    AgyHook,
}

// 旧持久化操作尚无该字段，当时的 new 使用本地基础分支；只恢复记录，不自动重跑。
fn legacy_no_fetch() -> bool {
    true
}

#[derive(clap::Args, serde::Serialize, serde::Deserialize, Clone)]
struct RemoveOptions {
    /// 保留本地分支，跳过合并/upstream 检查，仍保护文件和进程
    #[arg(long)]
    keep_branch: bool,
    /// Console 已确认删除本地分支，跳过合并和 upstream 检查
    #[arg(long, hide = true, requires = "expected_task", conflicts_with_all = ["keep_branch", "target"])]
    console_delete_branch: bool,
    /// 同时删除 Worktree 中被 Git 忽略的文件（仍保护未提交和未跟踪文件）
    #[arg(long)]
    delete_ignored: bool,
    #[arg(long, hide = true)]
    expected_ignored: Option<String>,
    /// 本次合并检查的已有本地目标分支；默认项目 target
    #[arg(long, add = ArgValueCompleter::new(completion::branches))]
    target: Option<String>,
    /// 仅跳过确认，不绕过删除保护
    #[arg(short = 'y', long)]
    yes: bool,
}

fn main() {
    completion::complete();
    if let Err(error) = execute(Cli::parse()) {
        eprintln!("错误：{error:#}");
        std::process::exit(1);
    }
}

fn execute(cli: Cli) -> Result<()> {
    if let Some(Action::Guide { topic, all }) = cli.command {
        return Ok(guide::print(topic, all)?);
    }
    let invocation_dir = std::env::current_dir()?;
    let registry_path = registry::location(cli.config)?;
    let action = cli.command.unwrap_or(Action::Console);
    match action {
        Action::Daemon(args) => daemon::execute(&registry_path, args.command),
        Action::Operation(args) => core::operation_cli(&registry_path, args.command),
        Action::Console => console::run(registry_path, invocation_dir, None),
        Action::Chat => console::run_chat(registry_path, invocation_dir),
        Action::AgyHook => antigravity::handle_hook_stdin(&registry_path),
        action => core::client(&registry_path, action),
    }
}

fn execute_business(
    registry_path: PathBuf,
    action: Action,
    expected: &serde_json::Value,
) -> Result<()> {
    match action {
        Action::Agent(args) => {
            daemon::operations::progress("处理 Agent 绑定与消息")?;
            return agent::execute(&registry_path, args.command);
        }
        Action::Add {
            name,
            path,
            base,
            target,
            root,
            print_name,
        } => {
            daemon::operations::progress("初始化并登记项目")?;
            let name = registry::add(&registry_path, &path, name, base, target, root)?;
            if print_name {
                crate::output!("{}", serde_json::to_string(&name)?);
            }
            return Ok(());
        }
        Action::Ls { project: None } => return registry::list(&registry_path),
        Action::Rm {
            ref project,
            name: None,
            ref options,
            ref expected_task,
        } => {
            ensure!(
                !options.keep_branch
                    && !options.console_delete_branch
                    && !options.delete_ignored
                    && options.target.is_none()
                    && options.expected_ignored.is_none()
                    && expected_task.is_none(),
                "任务删除选项必须指定任务名；取消登记请使用 twig rm <项目名>"
            );
            daemon::operations::progress("取消项目登记")?;
            return registry::remove(&registry_path, project);
        }
        _ => {}
    }
    let project_name = match &action {
        Action::New { project, .. }
        | Action::State { project, .. }
        | Action::Open { project, .. }
        | Action::Stop { project, .. }
        | Action::Rm { project, .. } => project,
        Action::Ls {
            project: Some(project),
        } => project,
        _ => unreachable!(),
    };
    let entry = registry::entry(&registry_path, project_name)?;
    let path = registry::expand(&entry.path)?;
    let root = git(&path, &["rev-parse", "--show-toplevel"])?;
    ensure!(
        PathBuf::from(root).canonicalize()? == path.canonicalize()?,
        "登记路径不是仓库根目录"
    );
    let project = Project::discover_at(&path, &registry_path)?;
    if matches!(action, Action::Ls { .. }) {
        return list(&project, &project.config()?, &project.state()?);
    }
    if let Action::State { name, .. } = action {
        return show_state(&project.config()?, &project.state()?, &name);
    }
    daemon::operations::progress("获取项目锁并复查归属")?;
    let lock = project.lock()?;
    ensure!(
        daemon::operations::fingerprint(&registry_path, &action)? == *expected,
        "资源已变化，请重新确认操作"
    );
    let config = project.config()?;
    let mut state = project.state()?;
    match action {
        Action::New {
            name,
            base,
            no_open,
            no_fetch,
            expected_branch,
            project: alias,
            agent,
        } => {
            let window = new(
                &project,
                &config,
                &mut state,
                &alias,
                &name,
                CreateOptions {
                    base,
                    expected_branch,
                    managed: agent,
                    no_fetch,
                },
            )?;
            drop(lock); // 工作台交互期间不能持有项目锁。
            registry::record_use(&registry_path, &alias, &name)?;
            if no_open {
                Ok(())
            } else {
                let path = feature(&state, &name)?.path.clone();
                daemon::output::terminal(
                    path,
                    console::TerminalTarget {
                        project: alias,
                        session: config.session,
                        window,
                    },
                );
                Ok(())
            }
        }
        Action::Ls { .. } => list(&project, &config, &state),
        Action::Open {
            name,
            project: alias,
        } => {
            daemon::operations::progress("核对 Worktree 并准备任务窗口")?;
            let (path, window) = if name == "main" {
                (
                    config.main.clone(),
                    if let Some(window) = expected["window"].as_str() {
                        tmux::reuse_window(&config, &project, &name, window)?
                    } else {
                        tmux::ensure_main_window(&config, &project)?
                    },
                )
            } else {
                let feature = feature(&state, &name)?;
                let branch = check_worktree_identity_in(
                    &git::worktrees(&config.main)?,
                    &project.common,
                    feature,
                )?
                .context("Worktree 不存在；请检查 twig ls <项目名>，new 不恢复已登记任务")?;
                if branch != feature.branch {
                    crate::diagnostic!(
                        "Worktree 分支已改变：登记为 {}，当前为 {}；允许进入，删除仍须核对登记分支",
                        feature.branch,
                        if branch.is_empty() {
                            "(detached)"
                        } else {
                            &branch
                        }
                    );
                }
                let window = if let Some(window) = expected["window"].as_str() {
                    tmux::reuse_window(&config, &project, &name, window)?
                } else {
                    tmux::ensure_window(&config, &project, &name, &feature.path)?
                };
                if let Some(thread) = &feature.agent_thread {
                    agent::Store::new(&registry_path)?.reactivate(thread)?;
                }
                (feature.path.clone(), window)
            };
            drop(lock); // 工作台交互期间不能持有项目锁。
            daemon::output::terminal(
                path,
                console::TerminalTarget {
                    project: alias,
                    session: config.session,
                    window,
                },
            );
            Ok(())
        }
        Action::Stop { name, yes, .. } => {
            daemon::operations::progress("停止受管轮次和任务窗口")?;
            let feature = feature(&state, &name)?;
            let window = tmux::window(&config, &project, &name)?;
            if window.is_some() || feature.agent_thread.is_some() {
                confirm(&format!("关闭 {name} 窗口并终止其中的全部进程？"), yes)?;
                if let Some(thread) = &feature.agent_thread {
                    agent::Store::new(&registry_path)?.stop_task(thread)?;
                }
            }
            if let Some(window) = window {
                tmux::tmux(&["kill-window", "-t", &window])?;
            }
            crate::output!("已停止 {name}；Worktree 和分支保留");
            Ok(())
        }
        Action::Rm {
            name,
            options,
            expected_task,
            ..
        } => {
            let name = name.unwrap();
            if let Some(expected) = expected_task {
                let (common, branch, path): (PathBuf, String, PathBuf) =
                    serde_json::from_str(&expected)?;
                let task = feature(&state, &name)?;
                ensure!(
                    project.common == common && task.branch == branch && task.path == path,
                    "任务归属已变化，请取消并重新确认删除"
                );
            }
            remove(&project, &config, &mut state, &name, &options, false)
        }
        Action::Daemon(_)
        | Action::Operation(_)
        | Action::Guide { .. }
        | Action::Console
        | Action::Chat
        | Action::AgyHook
        | Action::Agent(_)
        | Action::Add { .. }
        | Action::State { .. } => unreachable!(),
    }
}

fn init(
    project: &Project,
    cwd: &Path,
    base: Option<String>,
    target: Option<String>,
    root: Option<PathBuf>,
) -> Result<()> {
    if project.dir.join("config.json").exists() {
        let config = project.config()?;
        ensure!(
            base.as_ref().is_none_or(|b| b == &config.base)
                && target.as_ref().is_none_or(|t| t == &config.target)
                && root.is_none(),
            "项目已初始化；如需修改配置，请编辑 {}",
            project.dir.join("config.json").display()
        );
        crate::output!("项目已初始化：{}", project.dir.display());
        return Ok(());
    }
    ensure!(
        git(cwd, &["rev-parse", "--is-bare-repository"])? == "false",
        "暂不支持裸仓库"
    );
    let main = git::worktrees(cwd)?
        .first()
        .context("未找到主工作目录")?
        .0
        .canonicalize()?;
    let base = match base {
        Some(value) => value,
        None if git::exists(&main, "main")? => "main".to_owned(),
        None if git::exists(&main, "master")? => "master".to_owned(),
        None => bail!("未找到 main/master，请通过 --base 指定已有本地分支"),
    };
    ensure!(git::exists(&main, &base)?, "基础分支不存在：{base}");
    let target = target.unwrap_or_else(|| base.clone());
    ensure!(git::exists(&main, &target)?, "合并目标分支不存在：{target}");
    let root = root.unwrap_or_else(|| {
        main.with_file_name(format!(
            "{}.worktrees",
            main.file_name().unwrap().to_string_lossy()
        ))
    });
    let root = if root.is_absolute() {
        root
    } else {
        cwd.join(root)
    };
    std::fs::create_dir_all(&root)?;
    let root = root.canonicalize()?;
    ensure!(
        !root.starts_with(&main) && !main.starts_with(&root),
        "Worktree 根目录必须与主工作目录分离，不能相互包含"
    );
    ensure!(
        root.to_str().is_some() && main.to_str().is_some() && project.common.to_str().is_some(),
        "暂不支持非 UTF-8 路径"
    );
    let config = Config {
        version: 1,
        main,
        root,
        base,
        target,
        session: config::session(&project.common),
    };
    project.save("config.json", &config)?;
    tmux::ensure_session(&config, project)
        .context("配置已保存；修复 tmux 后可通过 new/open 创建窗口；登记未完成时可重试 twig add")?;
    crate::output!(
        "已初始化：{}\nWorktree 根目录：{}\ntmux Session：{}",
        project.dir.display(),
        config.root.display(),
        config.session
    );
    Ok(())
}

fn feature<'a>(state: &'a State, name: &str) -> Result<&'a Feature> {
    config::task_name(name)?;
    state
        .get(name)
        .with_context(|| format!("没有任务 {name}，请运行 twig ls <项目名>"))
}

fn check_worktree(config: &Config, feature: &Feature) -> Result<bool> {
    let trees = git::worktrees(&config.main)?;
    let expected = PathBuf::from(git(
        &config.main,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?)
    .canonicalize()?;
    check_worktree_in(&trees, &expected, feature)
}

// 只读批量查询共享同一轮快照；写操作仍通过 check_worktree 实时查询。
fn check_worktree_in(
    trees: &[(PathBuf, String)],
    expected: &Path,
    feature: &Feature,
) -> Result<bool> {
    let branch = check_worktree_identity_in(trees, expected, feature)?;
    if let Some(branch) = &branch {
        ensure!(
            branch == &feature.branch,
            "Worktree 分支已改变：{}；登记为 {}，当前为 {}；仍可进入工作台，其他操作须核对登记分支",
            feature.path.display(),
            feature.branch,
            if branch.is_empty() {
                "(detached)"
            } else {
                branch
            }
        );
    }
    Ok(branch.is_some())
}

// 进入工作台只要求目录仍属于登记仓库；分支变化不改变 Worktree 身份。
fn check_worktree_identity_in(
    trees: &[(PathBuf, String)],
    expected: &Path,
    feature: &Feature,
) -> Result<Option<String>> {
    if let Some((_, branch)) = trees.iter().find(|(path, _)| path == &feature.path) {
        ensure!(
            feature.path.is_dir(),
            "Worktree 记录存在但目录丢失：{}；请先检查 git worktree prune --dry-run，再手动修复或清理失效记录",
            feature.path.display()
        );
        let common = PathBuf::from(git(
            &feature.path,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )?)
        .canonicalize()?;
        ensure!(
            common == expected && feature.path.canonicalize()? == feature.path,
            "Worktree 路径归属异常，拒绝操作"
        );
        return Ok(Some(branch.clone()));
    }
    ensure!(
        !feature.path.exists(),
        "路径已存在但不属于登记的 Worktree：{}",
        feature.path.display()
    );
    Ok(None)
}

// 斜杠任务使用子目录；中间目录不得是符号链接或另一个仓库。
fn check_task_parent(root: &Path, path: &Path) -> Result<()> {
    let relative = path
        .strip_prefix(root)
        .context("任务路径不在 Worktree 根目录内")?;
    let mut parent = root.to_path_buf();
    for part in relative.parent().into_iter().flat_map(Path::components) {
        parent.push(part);
        match std::fs::symlink_metadata(&parent) {
            Ok(metadata) => {
                ensure!(
                    metadata.is_dir() && !metadata.file_type().is_symlink(),
                    "任务父路径不是普通目录：{}",
                    parent.display()
                );
                match std::fs::symlink_metadata(parent.join(".git")) {
                    Ok(_) => bail!("任务父目录属于已有仓库：{}", parent.display()),
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.into()),
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

// 只查询本地引用，不联网；本地同名分支优先。
fn existing_branches(config: &Config, name: &str) -> Result<Vec<BranchStart>> {
    if git::exists(&config.main, name)? {
        for (path, branch) in git::worktrees(&config.main)? {
            ensure!(
                branch != name,
                "分支 {name} 已被其他 Worktree 占用：{}",
                path.display()
            );
        }
        let reference = format!("refs/heads/{name}");
        let commit = git(&config.main, &["rev-parse", &reference])?;
        return Ok(vec![BranchStart { reference, commit }]);
    }
    let remotes = git(&config.main, &["remote"])?;
    let references = git(
        &config.main,
        &[
            "for-each-ref",
            "--format=%(refname) %(objectname) %(symref)",
            "refs/remotes/",
        ],
    )?;
    let mut branches = Vec::new();
    for line in references.lines() {
        let mut fields = line.split(' ');
        let reference = fields.next().context("缺少分支引用")?;
        let commit = fields.next().context("缺少分支提交")?;
        if fields.next() == Some("")
            && remotes
                .lines()
                .any(|remote| reference == format!("refs/remotes/{remote}/{name}"))
        {
            branches.push(BranchStart {
                reference: reference.into(),
                commit: commit.into(),
            });
        }
    }
    Ok(branches)
}

fn choose_branch(branches: &[BranchStart], base: &Option<String>) -> Result<BranchStart> {
    ensure!(
        io::stdin().is_terminal(),
        "同名分支已存在；请在交互终端或 Console 中确认使用"
    );
    let selected = if branches.len() == 1 {
        0
    } else {
        println!("多个远端有同名分支，请选择来源（回车取消）：");
        for (index, branch) in branches.iter().enumerate() {
            println!("  {}. {}", index + 1, branch.label());
        }
        print!("分支编号：");
        io::stdout().flush()?;
        let mut answer = String::new();
        io::stdin().read_line(&mut answer)?;
        ensure!(!answer.trim().is_empty(), "操作已取消");
        let number: usize = answer.trim().parse().context("请输入有效的分支编号")?;
        ensure!(
            (1..=branches.len()).contains(&number),
            "请输入有效的分支编号"
        );
        number - 1
    };
    let branch = &branches[selected];
    let note = if base.is_some() {
        "（忽略 --base，保留已有提交）"
    } else {
        ""
    };
    confirm(
        &format!("分支 {} 已存在，是否使用它创建任务？{note}", branch.label()),
        false,
    )?;
    Ok(branch.clone())
}

struct CreateOptions {
    base: Option<String>,
    expected_branch: Option<String>,
    managed: bool,
    no_fetch: bool,
}
fn new(
    project: &Project,
    config: &Config,
    state: &mut State,
    alias: &str,
    name: &str,
    options: CreateOptions,
) -> Result<String> {
    let CreateOptions {
        base,
        expected_branch,
        managed,
        no_fetch,
    } = options;
    config::task_name(name)?;
    ensure!(name != "main", "main 保留给项目主窗口");
    ensure!(
        !state.contains_key(name),
        "任务 {name} 已存在；请使用 twig open {alias} {name}，或从 Console 任务列表进入"
    );
    let branch = name.to_owned();
    git(&config.main, &["check-ref-format", "--branch", &branch])?;
    let branches = existing_branches(config, name)?;
    let selected = if let Some(expected) = expected_branch {
        let (common, source): (PathBuf, BranchStart) = serde_json::from_str(&expected)?;
        ensure!(
            common == project.common && branches.contains(&source),
            "分支已变化，请重新确认"
        );
        Some(source)
    } else if branches.is_empty() {
        None
    } else {
        Some(choose_branch(&branches, &base)?)
    };
    let base = base.unwrap_or_else(|| config.base.clone());
    if let Some(source) = &selected {
        ensure!(
            existing_branches(config, name)?.contains(source),
            "分支已变化，请重新确认"
        );
    } else {
        ensure!(git::exists(&config.main, &base)?, "基础分支不存在：{base}");
    }
    let remote_start = selected
        .as_ref()
        .filter(|source| source.reference.starts_with("refs/remotes/"))
        .cloned();
    let path = config.root.join(name);
    check_task_parent(&config.root, &path)?;
    ensure!(
        state
            .values()
            .all(|task| !path.starts_with(&task.path) && !task.path.starts_with(&path)),
        "任务路径与已有任务相互包含"
    );
    ensure!(
        !path.try_exists()? && std::fs::symlink_metadata(&path).is_err(),
        "路径已存在：{}",
        path.display()
    );
    let start = if selected.is_none() {
        Some(if no_fetch {
            format!("refs/heads/{base}")
        } else {
            git::fetch_base(&config.main, &base)?
        })
    } else {
        None
    };
    if managed {
        agent::Store::new(&project.registry)?.initialize()?;
    }
    daemon::operations::progress("登记任务意图")?;
    // 先保存意图，部分失败保留资源及可诊断记录；重复 new 不执行恢复。
    state.insert(
        name.to_owned(),
        Feature {
            branch,
            base,
            path,
            remote_start,
            agent_thread: None,
        },
    );
    project.save("state.json", state)?;
    let feature = feature(state, name)?;
    check_task_parent(&config.root, &feature.path)?;
    let path = feature.path.to_str().context("暂不支持非 UTF-8 路径")?;
    daemon::operations::progress("创建 Git Worktree")?;
    if let Some(source) = &selected {
        ensure!(
            existing_branches(config, name)?.contains(source),
            "分支已变化；保留任务记录，请检查 twig guide troubleshooting"
        );
        if source.reference.starts_with("refs/heads/") {
            git(
                &config.main,
                &["worktree", "add", "--", path, &feature.branch],
            )?;
        } else {
            git(
                &config.main,
                &[
                    "worktree",
                    "add",
                    "--track",
                    "-b",
                    &feature.branch,
                    "--",
                    path,
                    &source.reference,
                ],
            )?;
        }
    } else {
        git(
            &config.main,
            &[
                "worktree",
                "add",
                "-b",
                &feature.branch,
                "--",
                path,
                start.as_deref().unwrap(),
            ],
        )?;
    }
    let task_path = feature.path.clone();
    daemon::operations::progress("初始化任务状态与 Skill")?;
    task_state::initialize(project, &task_path, name)?;
    if managed {
        daemon::operations::progress("创建受管 Agent 会话")?;
        let thread = agent::Store::new(&project.registry)?.create_task(alias, name, &task_path)?;
        state.get_mut(name).unwrap().agent_thread = Some(thread);
        project.save("state.json", state)?;
    }
    let feature = crate::feature(state, name)?;
    daemon::operations::progress("准备 tmux 窗口与启动命令")?;
    let window = tmux::ensure_window(config, project, name, &feature.path).with_context(|| {
        format!(
            "Worktree 已保留在 {}；修复后执行 twig open {alias} {name}",
            feature.path.display()
        )
    })?;
    crate::output!(
        "{name}\n分支：{}\n目录：{}\n进入：twig open {alias} {name}",
        feature.branch,
        feature.path.display()
    );
    Ok(window)
}

fn list(project: &Project, config: &Config, state: &State) -> Result<()> {
    crate::output!(
        "{:<20} {:<28} {:<12} {:<12} 路径",
        "任务",
        "分支",
        "tmux",
        "Git"
    );
    let trees = git::worktrees(&config.main);
    let windows = tmux::windows(config, project)?;
    for (name, feature) in state {
        let status = match trees
            .as_ref()
            .map_err(|e| anyhow::anyhow!("{e:#}"))
            .and_then(|trees| check_worktree_in(trees, &project.common, feature))
        {
            Ok(true) => {
                if git(
                    &feature.path,
                    &["status", "--porcelain", "--untracked-files=all"],
                )?
                .is_empty()
                {
                    "Clean"
                } else {
                    "Dirty"
                }
            }
            Ok(false) => "Missing",
            Err(error) => {
                crate::diagnostic!("{name}: {error:#}");
                "Mismatch"
            }
        };
        let window = tmux::window_in(&windows, name)?;
        crate::output!(
            "{:<20} {:<28} {:<12} {:<12} {}",
            name,
            feature.branch,
            if window.is_some() { "Open" } else { "Closed" },
            status,
            feature.path.display()
        );
    }
    Ok(())
}

fn show_state(config: &Config, state: &State, name: &str) -> Result<()> {
    config::task_name(name)?;
    ensure!(name != "main", "主工作目录不维护任务状态文件");
    let feature = feature(state, name)?;
    ensure!(
        check_worktree(config, feature)?,
        "任务 {name} 的 Worktree 不存在：{}",
        feature.path.display()
    );
    let content = task_state::read_raw(&feature.path)?;
    daemon::output::raw(content);
    Ok(())
}

fn confirm(message: &str, yes: bool) -> Result<()> {
    if yes {
        return Ok(());
    }
    print!("{message} [y/N] ");
    io::stdout().flush()?;
    let mut answer = String::new();
    io::stdin().read_line(&mut answer)?;
    ensure!(matches!(answer.trim(), "y" | "Y"), "操作已取消");
    Ok(())
}

fn remove(
    project: &Project,
    config: &Config,
    state: &mut State,
    name: &str,
    options: &RemoveOptions,
    preview: bool,
) -> Result<()> {
    let keep_branch = options.keep_branch;
    let yes = options.yes;
    let target = options.target.clone();
    config::task_name(name)?;
    let Some(feature) = state.get(name).cloned() else {
        crate::output!("任务 {name} 已不存在；未操作任何外部资源");
        return Ok(());
    };
    let agent_store = agent::Store::new(&project.registry)?;
    if preview && let Some(thread) = &feature.agent_thread {
        agent_store.check_removal(thread)?;
    }
    let _agent_guard = feature
        .agent_thread
        .as_deref()
        .filter(|_| !preview)
        .map(|thread| agent_store.removal_guard(thread))
        .transpose()?;
    let target = target.unwrap_or_else(|| config.target.clone());
    let validate = |report: bool| -> Result<(bool, bool)> {
        let present = check_worktree(config, &feature)?;
        if present {
            let clean = task_state::check_worktree_clean(&feature.path, options.delete_ignored)?;
            if report && !options.delete_ignored && clean.has_task_state {
                crate::diagnostic!("将同时删除任务状态文件：.twig/state.md");
            }
        }
        if present && options.delete_ignored {
            let ignored = git::ignored(&feature.path)?;
            if let Some(expected) = &options.expected_ignored {
                let expected: Vec<String> = serde_json::from_str(expected)?;
                ensure!(
                    ignored == expected,
                    "被忽略文件清单已变化，请取消并重新打开删除确认"
                );
            }
            if report && !ignored.is_empty() {
                crate::diagnostic!(
                    "同时删除以下被忽略文件/目录（包含目录内全部内容）：\n{}",
                    ignored.join("\n")
                );
            }
        }
        let branch_exists = git::exists(&config.main, &feature.branch)?;
        if branch_exists && !keep_branch && !options.console_delete_branch {
            ensure!(
                git::exists(&config.main, &target)?,
                "合并目标不存在：{target}"
            );
            ensure!(
                git::merged(
                    &config.main,
                    &format!("refs/heads/{}", feature.branch),
                    &format!("refs/heads/{target}")
                )?,
                "{} 尚未合并到 {target}；可用 --keep-branch 保留分支",
                feature.branch
            );
            let upstream = git(
                &config.main,
                &[
                    "for-each-ref",
                    "--format=%(upstream)",
                    &format!("refs/heads/{}", feature.branch),
                ],
            )?;
            if upstream.is_empty() && report {
                crate::diagnostic!(
                    "提示：未配置 upstream，无法验证推送状态；已验证合并到本地 {target}。"
                );
            } else if !upstream.is_empty() {
                let ahead = git(
                    &config.main,
                    &[
                        "rev-list",
                        "--count",
                        &format!("{upstream}..refs/heads/{}", feature.branch),
                    ],
                )?;
                ensure!(
                    ahead == "0",
                    "相对本地 upstream 记录还有 {ahead} 个未推送提交；请先推送或使用 --keep-branch"
                );
            }
        }
        Ok((present, branch_exists))
    };
    validate(true)?;
    let window = tmux::window(config, project, name)?;
    if let Some(id) = &window {
        ensure!(
            tmux::idle(id)?,
            "窗口仍有活动进程或状态未知；请先退出任务，或明确执行 twig stop {name}"
        );
    }
    if preview {
        return Ok(());
    }
    confirm(
        &format!(
            "移除 {name} 的窗口和 Worktree{}{}？",
            if options.delete_ignored {
                "（包含被忽略文件）"
            } else {
                ""
            },
            if keep_branch {
                "，保留分支"
            } else if options.console_delete_branch {
                "及本地分支（不检查合并和推送状态）"
            } else {
                "及已合并分支"
            }
        ),
        yes,
    )?;
    daemon::operations::progress("复查删除保护")?;
    // 确认期间可能发生外部写入；再次验证，包括 Git remove 默认不保护的 ignored 文件。
    let (present, branch_exists) = validate(false)?;
    ensure!(
        tmux::window(config, project, name)? == window,
        "窗口状态已变化，取消清理"
    );
    if let Some(id) = &window {
        ensure!(tmux::idle(id)?, "窗口状态已变化，取消清理");
        daemon::operations::progress("删除任务窗口")?;
        tmux::tmux(&["kill-window", "-t", id])?;
    }
    if present {
        daemon::operations::progress("删除 Worktree")?;
        git(
            &config.main,
            &["worktree", "remove", "--", feature.path.to_str().unwrap()],
        )
        .context("窗口可能已关闭；Worktree 和记录已保留，可修复后重试")?;
    }
    if branch_exists && !keep_branch {
        daemon::operations::progress("删除本地分支")?;
        let flag = if options.console_delete_branch {
            "-D"
        } else {
            "-d"
        };
        git(&config.main, &["branch", flag, "--", &feature.branch])
            .context("Worktree 已移除，但 Git 拒绝删除分支；分支和 twig 记录保留，可用 rm --keep-branch 完成清理")?;
    }
    state.remove(name);
    project.save("state.json", state)?;
    crate::output!(
        "已移除 {name}{}",
        if keep_branch {
            "（分支保留）"
        } else {
            ""
        }
    );
    Ok(())
}
