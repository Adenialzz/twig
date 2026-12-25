use super::{
    inbox::{Event as InboxEvent, Inbox},
    notifications::{ChatNotifications, Completion},
    query,
};
use crate::{
    codex::{Client, Thread},
    config::{Config, Feature, Project},
    git::git,
    registry,
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Task {
    pub name: String,
    pub path: PathBuf,
    pub branch: String,
    pub git: String,
    pub window: String,
    pub error: Option<String>,
    #[serde(default)]
    pub task_state: Option<crate::task_state::Summary>,
    #[serde(with = "crate::daemon::time")]
    pub checked: Option<Instant>,
}
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct Repo {
    pub name: String,
    pub path: PathBuf,
    pub tasks: Vec<Task>,
    pub error: Option<String>,
    pub context: Option<(Project, Config)>,
}
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Snapshot {
    pub repos: Vec<Repo>,
    pub registry_error: Option<String>,
    #[serde(with = "crate::daemon::time")]
    pub registry_checked: Option<Instant>,
    pub threads: Vec<Thread>,
    pub codex_error: Option<String>,
    pub delivery_error: Option<String>,
    #[serde(with = "crate::daemon::time")]
    pub codex_checked: Option<Instant>,
    #[serde(default)]
    pub claude: Vec<crate::claude::Session>,
    #[serde(default)]
    pub claude_error: Option<String>,
    #[serde(default)]
    pub claude_notification_error: Option<String>,
    #[serde(default, with = "crate::daemon::time")]
    pub claude_checked: Option<Instant>,
    #[serde(default)]
    pub claude_associations: BTreeMap<String, (String, PathBuf)>,
    #[serde(default)]
    pub antigravity: Vec<crate::antigravity::Session>,
    #[serde(default)]
    pub antigravity_error: Option<String>,
    #[serde(default)]
    pub antigravity_notification_error: Option<String>,
    #[serde(default, with = "crate::daemon::time")]
    pub antigravity_checked: Option<Instant>,
    #[serde(default)]
    pub antigravity_associations: BTreeMap<String, (String, PathBuf)>,
    pub history: Vec<Thread>,
    pub history_key: Option<(PathBuf, bool)>,
    pub history_more: bool,
    pub history_pages: u64,
    pub history_scanned: usize,
    pub history_error: Option<String>,
    pub turn: Option<(String, Result<String, String>)>,
    pub associations: BTreeMap<String, (String, PathBuf)>,
}
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Request {
    pub project: Option<String>,
    pub path: Option<PathBuf>,
    pub history: bool,
    pub descendants: bool,
    pub page: u64,
    pub turn: Option<String>,
    pub refresh: u64,
    pub background: bool,
}

impl Snapshot {
    fn backend_error(&mut self, error: String) {
        self.codex_error = Some(error.clone());
        self.claude_error = Some(error.clone());
        self.antigravity_error = Some(error);
    }

    fn query_error(&mut self, request: &Request, error: String) {
        if let Some(id) = &request.turn {
            self.turn = Some((id.clone(), Err(error.clone())));
        }
        if request.history {
            self.history_error = Some(error);
        }
    }
}

// 快照可覆盖；完成事件使用独立队列，不能丢弃。
#[derive(Default)]
struct Published {
    snapshot: Snapshot,
    core: Option<Snapshot>,
    dirty: bool,
}
#[derive(Clone, Default)]
pub struct Updates {
    state: Arc<Mutex<Published>>,
    publishers: Arc<Mutex<AssociationCache>>,
}
impl Updates {
    pub fn take(&self) -> Option<Snapshot> {
        let mut state = self.state.lock().unwrap();
        if !state.dirty {
            return None;
        }
        state.dirty = false;
        Some(state.snapshot.clone())
    }
    fn publish(&self, snapshot: &Snapshot) {
        let mut publisher = self.publishers.lock().unwrap();
        let core = self.state.lock().unwrap().core.clone();
        let mut snapshot = snapshot.clone();
        if let Some(core) = core {
            Self::merge(&mut snapshot, &core);
            publisher.apply(&mut snapshot);
        }
        let mut state = self.state.lock().unwrap();
        state.snapshot = snapshot;
        state.dirty = true;
    }
    fn publish_core(&self, core: &Snapshot) {
        let mut publisher = self.publishers.lock().unwrap();
        let mut snapshot = self.state.lock().unwrap().snapshot.clone();
        // 归属解析含文件系统 I/O；UI 取快照的锁只保护内存交换。
        Self::merge(&mut snapshot, core);
        publisher.apply(&mut snapshot);
        let mut state = self.state.lock().unwrap();
        state.snapshot = snapshot;
        state.core = Some(core.clone());
        state.dirty = true;
    }
    fn merge(snapshot: &mut Snapshot, core: &Snapshot) {
        snapshot.repos = core.repos.clone();
        snapshot.registry_error = core.registry_error.clone();
        snapshot.registry_checked = core.registry_checked;
    }
}
// 路径解析只在归属输入变化或登记表刷新时重做；普通状态发布复用结果。
#[derive(Default)]
struct AssociationCache {
    tasks: Vec<(String, PathBuf)>,
    threads: Vec<(String, PathBuf, Option<String>)>,
    claude: Vec<(String, PathBuf)>,
    claude_associations: BTreeMap<String, (String, PathBuf)>,
    antigravity: Vec<(String, PathBuf, Option<String>)>,
    antigravity_associations: BTreeMap<String, (String, PathBuf)>,
    checked: Option<Instant>,
    associations: BTreeMap<String, (String, PathBuf)>,
}
impl AssociationCache {
    fn apply(&mut self, snapshot: &mut Snapshot) {
        let tasks: Vec<_> = snapshot
            .repos
            .iter()
            .filter(|r| r.error.is_none())
            .flat_map(|r| {
                r.tasks
                    .iter()
                    .map(move |t| (r.name.clone(), t.path.clone()))
            })
            .collect();
        let threads: Vec<_> = snapshot
            .threads
            .iter()
            .chain(&snapshot.history)
            .map(|t| (t.id.clone(), t.cwd.clone(), t.parent().map(str::to_owned)))
            .collect();
        let claude: Vec<_> = snapshot
            .claude
            .iter()
            .filter_map(|s| Some((s.key()?, s.cwd.clone())))
            .collect();
        let antigravity: Vec<_> = snapshot
            .antigravity
            .iter()
            .map(|s| (s.key(), s.cwd.clone(), s.parent().map(str::to_owned)))
            .collect();
        if self.tasks != tasks
            || self.claude != claude
            || self.antigravity != antigravity
            || self.threads != threads
            || self.checked != snapshot.registry_checked
        {
            associate(snapshot);
            self.tasks = tasks;
            self.threads = threads;
            self.claude = claude;
            self.claude_associations = snapshot.claude_associations.clone();
            self.antigravity = antigravity;
            self.antigravity_associations = snapshot.antigravity_associations.clone();
            self.checked = snapshot.registry_checked;
            self.associations = snapshot.associations.clone();
        } else {
            snapshot.associations = self.associations.clone();
            snapshot.claude_associations = self.claude_associations.clone();
            snapshot.antigravity_associations = self.antigravity_associations.clone();
        }
    }
}
pub struct Requests {
    primary: Sender<Request>,
    core: Option<Sender<Request>>,
}
impl Requests {
    pub fn send(&self, request: Request) -> Result<()> {
        if let Some(core) = &self.core {
            core.send(request.clone())?;
        }
        self.primary.send(request)?;
        Ok(())
    }
}

pub struct Worker {
    pub requests: Requests,
    pub updates: Updates,
    pub inbox: Inbox,
    pub chat: Arc<Mutex<ChatNotifications>>,
    cancel: Arc<AtomicBool>,
    handles: Vec<JoinHandle<()>>,
}
impl Worker {
    pub fn start(registry: PathBuf) -> Result<Self> {
        let inbox = Inbox::remote(&registry, crate::agent::message_id())?;
        let saved = inbox.load()?;
        let (tx, rx) = mpsc::channel::<Request>();
        let updates = Updates::default();
        let out = updates.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let stop = cancel.clone();
        let chat = Arc::new(Mutex::new(ChatNotifications::persisted(
            inbox.clone(),
            &saved,
        )));
        let client = inbox.client_id().unwrap().to_owned();
        let remote_inbox = inbox.clone();
        let (core_tx, core_rx) = mpsc::channel();
        let core_registry = registry.clone();
        let core_out = updates.clone();
        let core_stop = cancel.clone();
        let core_handle = thread::spawn(move || {
            query::install(core_stop.clone());
            collect_core(core_registry, core_rx, core_out, core_stop);
        });
        let handle = thread::spawn(move || {
            let mut request = Request::default();
            let mut latest = Snapshot::default();
            let mut version = None::<u64>;
            let mut instance = serde_json::Value::Null;
            let mut detail_key = None;
            let mut detail_retry_at = None::<Instant>;
            let mut detail = Snapshot::default();
            while !stop.load(Ordering::Relaxed) {
                for next in rx.try_iter() {
                    request = next;
                }
                let subscription = Request {
                    background: true,
                    refresh: request.refresh,
                    ..Default::default()
                };
                let result = crate::daemon::call::<serde_json::Value>(
                    &registry,
                    "snapshot",
                    serde_json::json!({"client":client,"request":subscription,"version":version,"instance":instance}),
                );
                match result {
                    Ok(value) => {
                        if instance != value["instance"] {
                            detail_key = None;
                        }
                        instance = value["instance"].clone();
                        version = value["version"].as_u64();
                        if !value["snapshot"].is_null() {
                            match serde_json::from_value(value["snapshot"].clone()) {
                                Ok(snapshot) => latest = snapshot,
                                Err(error) => {
                                    latest.backend_error(format!("Agent 后台快照格式错误：{error}"))
                                }
                            }
                        }
                    }
                    Err(error) => {
                        version = None;
                        latest.backend_error(format!("Agent 扩展不可用，旧状态过期：{error:#}"));
                    }
                }
                let key = serde_json::json!([
                    request.path,
                    request.history,
                    request.descendants,
                    request.page,
                    request.turn,
                    request.refresh
                ]);
                if !request.background
                    && (detail_key.as_ref() != Some(&key)
                        || detail_retry_at.is_some_and(|at| Instant::now() >= at))
                {
                    detail_key = Some(key);
                    detail_retry_at = None;
                    detail = Snapshot::default();
                    if request.history || request.turn.is_some() {
                        match crate::daemon::call::<Option<Snapshot>>(
                            &registry,
                            "details",
                            serde_json::json!({"client": client, "request": request}),
                        ) {
                            Ok(Some(snapshot)) => detail = snapshot,
                            Ok(None) => {
                                detail_retry_at = Some(Instant::now() + Duration::from_millis(250))
                            }
                            Err(error) => {
                                detail.query_error(&request, format!("{error:#}"));
                            }
                        }
                        if detail.history_error.is_some()
                            || detail
                                .turn
                                .as_ref()
                                .is_some_and(|(_, result)| result.is_err())
                        {
                            detail_retry_at = Some(Instant::now() + Duration::from_secs(2));
                        }
                    }
                }
                latest.history = detail.history.clone();
                latest.history_key = detail.history_key.clone();
                latest.history_more = detail.history_more;
                latest.history_pages = detail.history_pages;
                latest.history_scanned = detail.history_scanned;
                latest.history_error = detail.history_error.clone();
                latest.turn = detail.turn.clone();
                if let Err(error) = remote_inbox.sync() {
                    latest.delivery_error = Some(format!("未读同步失败：{error:#}"));
                }
                out.publish(&latest);
                for _ in 0..5 {
                    if stop.load(Ordering::Relaxed) {
                        break;
                    }
                    thread::sleep(Duration::from_millis(50));
                }
            }
            if version.is_some() {
                let _ = remote_inbox.sync();
                let _ = crate::daemon::call::<serde_json::Value>(
                    &registry,
                    "disconnect",
                    serde_json::json!(client),
                );
            }
        });
        Ok(Self {
            requests: Requests {
                primary: tx,
                core: Some(core_tx),
            },
            updates,
            inbox,
            chat,
            cancel,
            handles: vec![core_handle, handle],
        })
    }
    pub fn start_local(registry: PathBuf) -> Result<Self> {
        let inbox = Inbox::new(&registry)?;
        let saved = inbox.load()?;
        let (tx, rx) = mpsc::channel();
        let updates = Updates::default();
        let out = updates.clone();
        let cancel = Arc::new(AtomicBool::new(false));
        let stop = cancel.clone();
        let chat = Arc::new(Mutex::new(ChatNotifications::persisted(
            inbox.clone(),
            &saved,
        )));
        let inbox_out = inbox.clone();
        let chat_out = chat.clone();
        let handle = thread::spawn(move || {
            query::install(stop.clone());
            collect(registry, rx, out, inbox_out, saved, stop, chat_out);
        });
        Ok(Self {
            requests: Requests {
                primary: tx,
                core: None,
            },
            updates,
            inbox,
            chat,
            cancel,
            handles: vec![handle],
        })
    }
}
impl Drop for Worker {
    fn drop(&mut self) {
        self.cancel.store(true, Ordering::Relaxed);
        for h in self.handles.drain(..) {
            let _ = h.join();
        }
    }
}

fn refresh_registry(snapshot: &mut Snapshot, registry: &Path) {
    match repositories(registry) {
        Ok(mut repos) => {
            for repo in &mut repos {
                if let Some(old) = snapshot
                    .repos
                    .iter()
                    .find(|old| old.name == repo.name && old.path == repo.path)
                {
                    for task in &mut repo.tasks {
                        if let Some(old) = old.tasks.iter().find(|old| {
                            old.name == task.name
                                && old.path == task.path
                                && (task.name == "main" || old.branch == task.branch)
                        }) {
                            task.git = old.git.clone();
                            task.window = old.window.clone();
                            task.error = old.error.clone();
                            task.task_state = old.task_state.clone();
                            task.checked = old.checked;
                            if task.name == "main" {
                                task.branch = old.branch.clone();
                            }
                        }
                    }
                }
            }
            snapshot.repos = repos;
            snapshot.registry_error = None;
            snapshot.registry_checked = Some(Instant::now());
        }
        Err(error) => {
            snapshot.registry_error = Some(format!("登记表读取失败，旧数据过期：{error:#}"));
        }
    }
}

// 核心采集不连接 Codex、不读写通知；独立线程避免可选服务阻塞导航。
fn collect_core(
    registry: PathBuf,
    requests: Receiver<Request>,
    updates: Updates,
    cancel: Arc<AtomicBool>,
) {
    let mut snapshot = Snapshot::default();
    let mut request = Request::default();
    let mut registry_at = None;
    let mut windows_at = None;
    let mut git_at = None;
    let mut refresh = 0;
    let mut project = None;
    let mut scan: Option<GitScan> = None;
    let mut unpublished = false;
    let mut published_at = Instant::now();
    while !cancel.load(Ordering::Relaxed) {
        for next in requests.try_iter() {
            request = next;
        }
        if request.background {
            scan = None;
            git_at = None;
            thread::sleep(Duration::from_millis(50));
            continue;
        }
        let force = request.refresh != refresh;
        refresh = request.refresh;
        if force || due(registry_at, 10) {
            refresh_registry(&mut snapshot, &registry);
            updates.publish_core(&snapshot);
            registry_at = Some(Instant::now());
        }
        if force || due(windows_at, 2) {
            refresh_windows(&mut snapshot.repos);
            updates.publish_core(&snapshot);
            windows_at = Some(Instant::now());
        }
        if force || request.project != project {
            scan = None;
            git_at = None;
            project = request.project.clone();
        }
        if scan.is_none() && due(git_at, 5) {
            scan = snapshot
                .repos
                .iter()
                .find(|repo| Some(&repo.name) == project.as_ref())
                .and_then(|repo| GitScan::new(repo, request.path.as_deref()));
            git_at = Some(Instant::now());
        }
        if let Some(current) = &mut scan {
            if let Some(repo) = snapshot
                .repos
                .iter_mut()
                .find(|repo| repo.name == current.project)
            {
                current.next(repo);
            } else {
                current.paths.clear();
            }
            if current.paths.is_empty() {
                scan = None;
            }
            unpublished = true;
        }
        if unpublished && (scan.is_none() || published_at.elapsed() >= Duration::from_millis(100)) {
            updates.publish_core(&snapshot);
            unpublished = false;
            published_at = Instant::now();
        }
        thread::sleep(Duration::from_millis(if scan.is_some() { 1 } else { 50 }));
    }
}

struct Owners {
    paths: Vec<(PathBuf, String, PathBuf)>,
    resolved: BTreeMap<PathBuf, Option<(String, PathBuf)>>,
}
impl Owners {
    fn new(repos: &[Repo]) -> Self {
        let mut paths: Vec<_> = repos
            .iter()
            .filter(|r| r.error.is_none())
            .flat_map(|r| r.tasks.iter().map(move |t| (r, t)))
            .filter_map(|(r, t)| {
                Some((t.path.canonicalize().ok()?, r.name.clone(), t.path.clone()))
            })
            .collect();
        paths.sort_by_key(|(path, _, _)| std::cmp::Reverse(path.components().count()));
        Self {
            paths,
            resolved: BTreeMap::new(),
        }
    }
    fn get(&mut self, cwd: &Path) -> Option<(String, PathBuf)> {
        self.resolved
            .entry(cwd.to_owned())
            .or_insert_with(|| {
                let cwd = cwd.canonicalize().ok()?;
                self.paths
                    .iter()
                    .find(|(path, _, _)| cwd.starts_with(path))
                    .map(|(_, r, p)| (r.clone(), p.clone()))
            })
            .clone()
    }
}
#[cfg(test)]
pub fn owner<'a>(cwd: &Path, repos: &'a [Repo]) -> Option<(&'a str, &'a Path)> {
    let (name, path) = Owners::new(repos).get(cwd)?;
    let repo = repos.iter().find(|r| r.name == name)?;
    Some((
        &repo.name,
        &repo.tasks.iter().find(|t| t.path == path)?.path,
    ))
}
pub fn for_task<'a>(
    threads: &'a [Thread],
    snapshot: &Snapshot,
    project: &str,
    path: &Path,
) -> Vec<&'a Thread> {
    let mut result: Vec<_> = threads
        .iter()
        .filter(|thread| {
            snapshot
                .associations
                .get(&thread.id)
                .is_some_and(|(r, p)| r == project && p == path)
        })
        .collect();
    result.sort_by(|a, b| a.priority().cmp(&b.priority()).then(a.id.cmp(&b.id)));
    result
}
pub fn repositories(registry_path: &Path) -> Result<Vec<Repo>> {
    let config = registry::load(registry_path)?;
    let repos = config
        .into_recent_projects()
        .into_iter()
        .map(|(name, entry)| {
            query::check()?;
            let path = registry::expand(&entry.path)?;
            let mut repo = Repo {
                name,
                path: path.clone(),
                tasks: vec![],
                error: None,
                context: None,
            };
            let result = (|| -> Result<()> {
                let canonical = path.canonicalize().context("登记路径不存在或无法访问")?;
                ensure!(
                    PathBuf::from(git(&path, &["rev-parse", "--show-toplevel"])?).canonicalize()?
                        == canonical,
                    "登记路径不是仓库根目录"
                );
                let project = Project::discover_at(&path, registry_path)?;
                let config = project.config()?;
                ensure!(
                    config.main.canonicalize()? == canonical,
                    "登记路径与项目主目录不一致"
                );
                repo.tasks.push(Task {
                    name: "main".into(),
                    path: config.main.clone(),
                    branch: String::new(),
                    git: "待查询".into(),
                    window: "待查询".into(),
                    error: None,
                    task_state: None,
                    checked: None,
                });
                for (name, f) in project.state()? {
                    repo.tasks.push(Task {
                        name,
                        path: f.path,
                        branch: f.branch,
                        git: "待查询".into(),
                        window: "待查询".into(),
                        error: None,
                        task_state: None,
                        checked: None,
                    });
                }
                repo.tasks.sort_by_key(|task| {
                    std::cmp::Reverse(entry.task_last_used.get(&task.name).copied())
                });
                repo.context = Some((project, config));
                Ok(())
            })();
            if let Err(error) = result {
                repo.error = Some(format!("{error:#}"));
            }
            Ok(repo)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(repos)
}

struct GitScan {
    project: String,
    common: PathBuf,
    trees: Result<Vec<(PathBuf, String)>>,
    paths: std::collections::VecDeque<PathBuf>,
}
impl GitScan {
    fn new(repo: &Repo, selected: Option<&Path>) -> Option<Self> {
        let (project, config) = repo.context.as_ref()?;
        let mut paths: Vec<_> = repo.tasks.iter().map(|t| t.path.clone()).collect();
        paths.sort_by_key(|path| Some(path.as_path()) != selected);
        Some(Self {
            project: repo.name.clone(),
            common: project.common.clone(),
            trees: crate::git::worktrees(&config.main),
            paths: paths.into(),
        })
    }
    fn next(&mut self, repo: &mut Repo) {
        let Some(path) = self.paths.pop_front() else {
            return;
        };
        let Some(task) = repo.tasks.iter_mut().find(|t| t.path == path) else {
            return;
        };
        let result = (|| -> Result<(String, String)> {
            ensure!(task.path.is_dir(), "工作目录缺失");
            if task.name != "main" {
                let trees = self.trees.as_ref().map_err(|e| anyhow::anyhow!("{e:#}"))?;
                ensure!(
                    crate::check_worktree_in(
                        trees,
                        &self.common,
                        &Feature {
                            path: task.path.clone(),
                            branch: task.branch.clone(),
                            base: String::new(),
                            remote_start: None,
                            agent_thread: None,
                        }
                    )?,
                    "Worktree 尚未创建"
                );
            }
            let status = git(
                &task.path,
                &[
                    "status",
                    "--porcelain=v1",
                    "--branch",
                    "-z",
                    "--untracked-files=all",
                ],
            )?;
            branch_status(&status)
        })();
        match result {
            Ok((branch, status)) => {
                task.branch = branch;
                task.git = status;
                task.error = None;
                task.task_state = if task.name == "main" {
                    None
                } else {
                    crate::task_state::read_for_display(&task.path)
                };
                task.checked = Some(Instant::now());
            }
            Err(error) => {
                task.error = Some(format!("{error:#}"));
                task.git = "异常 / 旧值过期".into();
                task.task_state = if task.name != "main" && task.path.is_dir() {
                    crate::task_state::read_for_display(&task.path)
                } else {
                    None
                };
            }
        }
    }
}
fn branch_status(status: &str) -> Result<(String, String)> {
    let (header, files) = status.split_once('\0').context("Git 状态缺少分支头")?;
    let branch = header.strip_prefix("## ").context("Git 分支头格式异常")?;
    let branch = if branch == "HEAD (no branch)" {
        "(detached)"
    } else {
        branch
            .strip_prefix("No commits yet on ")
            .or_else(|| branch.strip_prefix("Initial commit on "))
            .unwrap_or(branch)
            .split("...")
            .next()
            .unwrap()
    };
    Ok((branch.to_owned(), git_summary(files)))
}
fn git_summary(status: &str) -> String {
    let (mut staged, mut modified, mut untracked) = (0, 0, 0);
    let mut fields = status.split('\0');
    while let Some(field) = fields.next() {
        let b = field.as_bytes();
        if b.len() < 3 {
            continue;
        }
        if &b[..2] == b"??" {
            untracked += 1;
        } else {
            if b[0] != b' ' {
                staged += 1;
            }
            if b[1] != b' ' {
                modified += 1;
            }
            if matches!(b[0], b'R' | b'C') || matches!(b[1], b'R' | b'C') {
                fields.next();
            }
        }
    }
    let parts: Vec<_> = [("暂存", staged), ("修改", modified), ("未跟踪", untracked)]
        .into_iter()
        .filter(|(_, n)| *n > 0)
        .map(|(label, n)| format!("{label} {n}"))
        .collect();
    if parts.is_empty() {
        "干净".into()
    } else {
        parts.join(" · ")
    }
}
fn refresh_windows(repos: &mut [Repo]) {
    if repos.iter().all(|repo| repo.context.is_none()) {
        return;
    }
    let result = (|| -> Result<BTreeMap<String, Vec<Vec<String>>>> {
        let output = crate::git::run("tmux", &[
            "list-windows".as_ref(), "-a".as_ref(), "-F".as_ref(),
            "#{session_name}\t#{@twig-repo}\t#{window_id}\t#{window_name}\t#{@twig-feature}\t#{pane_start_path}".as_ref(),
        ], None)?;
        if !output.status.success() {
            let error = String::from_utf8_lossy(&output.stderr);
            if error.contains("no server running") || error.contains("No such file or directory") {
                return Ok(BTreeMap::new());
            }
            anyhow::bail!("无法查询 tmux：{}", error.trim());
        }
        let text = String::from_utf8(output.stdout)?;
        let mut sessions: BTreeMap<String, Vec<Vec<String>>> = BTreeMap::new();
        for line in text.lines() {
            let fields: Vec<_> = line.split('\t').map(str::to_owned).collect();
            ensure!(fields.len() == 6, "无法解析 tmux 窗口信息");
            sessions.entry(fields[0].clone()).or_default().push(fields);
        }
        Ok(sessions)
    })();
    for repo in repos {
        let Some((project, config)) = &repo.context else {
            continue;
        };
        let windows = result
            .as_ref()
            .map_err(|e| format!("{e:#}"))
            .and_then(|sessions| {
                let rows = sessions
                    .get(&config.session)
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                if rows
                    .iter()
                    .any(|f| f[1] != project.common.to_string_lossy())
                {
                    Err(format!(
                        "同名 tmux Session 不属于本项目：{}",
                        config.session
                    ))
                } else {
                    Ok(rows)
                }
            });
        let mut marked = BTreeMap::<&str, usize>::new();
        let mut names = HashSet::new();
        if let Ok(rows) = &windows {
            for f in *rows {
                names.insert(f[3].as_str());
                let name = if f[4].is_empty()
                    && f[3] == "main"
                    && Path::new(&f[5]).canonicalize().ok().as_deref()
                        == Some(config.main.as_path())
                {
                    "main"
                } else {
                    f[4].as_str()
                };
                *marked.entry(name).or_default() += 1;
            }
        }
        for task in &mut repo.tasks {
            task.window = match &windows {
                Err(error) => format!("查询失败：{error}"),
                Ok(_) => match marked.get(task.name.as_str()).copied().unwrap_or(0) {
                    0 if names.contains(task.name.as_str()) => "归属冲突：同名窗口".into(),
                    0 => "未打开".into(),
                    1 => "已打开".into(),
                    _ => "归属冲突：重复标记".into(),
                },
            };
        }
    }
}

// 只有成功读取后确认取消登记或实例变化才终止处理；读失败不能当作已失效。
fn message_task_current(
    store: &crate::agent::Store,
    binding: &crate::agent::Binding,
    alias: &str,
    name: &str,
) -> Result<bool> {
    std::fs::metadata(&store.registry).context("无法读取项目登记表")?;
    let registry = registry::load(&store.registry)?;
    let Some(entry) = registry.projects.get(alias) else {
        return Ok(false);
    };
    let project = Project::discover_at(&registry::expand(&entry.path)?, &store.registry)?;
    let state: crate::config::State = serde_json::from_slice(
        &std::fs::read(project.dir.join("state.json")).context("无法读取任务记录")?,
    )?;
    let Some(task) = state.get(name) else {
        return Ok(false);
    };
    if task.agent_thread.as_deref() != Some(&binding.thread) || task.path != binding.cwd {
        return Ok(false);
    }
    ensure!(
        crate::check_worktree(&project.config()?, task)?,
        "任务 Worktree 不存在"
    );
    Ok(true)
}

fn collect(
    registry: PathBuf,
    requests: Receiver<Request>,
    updates: Updates,
    inbox: Inbox,
    saved: super::inbox::State,
    cancel: Arc<AtomicBool>,
    chat: Arc<Mutex<ChatNotifications>>,
) {
    let mut snapshot = Snapshot::default();
    let mut request = Request::default();
    let mut client: Option<Client> = None;
    let mut watched = saved.watched;
    let mut catchup: HashSet<_> = watched.keys().cloned().collect();
    let mut deliveries = saved.deliveries;
    let mut registry_at = None;
    let mut activity_at = None;
    let mut claude_at = None;
    let mut claude_interval = 5;
    let mut claude_observer = crate::claude::Observer::default();
    let mut antigravity_at = None;
    let mut antigravity_observer = match crate::antigravity::Observer::load(&registry) {
        Ok(observer) => Some(observer),
        Err(error) => {
            snapshot.antigravity_notification_error =
                Some(format!("Antigravity 水位读取失败：{error:#}"));
            None
        }
    };
    let mut retry_at = None;
    let mut retry_delay = 2;
    let mut handled_refresh = 0;
    let mut revision = crate::daemon::REVISION.load(Ordering::Relaxed);
    while !cancel.load(Ordering::Relaxed) {
        for next in requests.try_iter() {
            request = next;
        }
        let next_revision = crate::daemon::REVISION.load(Ordering::Relaxed);
        let force = request.refresh != handled_refresh || revision != next_revision;
        revision = next_revision;
        handled_refresh = request.refresh;
        let mut dirty = false;
        let mut associations_changed = false;
        if force || due(registry_at, 10) {
            refresh_registry(&mut snapshot, &registry);
            registry_at = Some(Instant::now());
            dirty = true;
            // 先发布项目列表，Codex 或 Git 慢时仍可开始导航。
            associate(&mut snapshot);
            updates.publish(&snapshot);
        }
        if force || due(claude_at, claude_interval) {
            if snapshot
                .claude_checked
                .is_some_and(|at| at.elapsed() > Duration::from_secs(30))
            {
                claude_observer.reset();
            }
            match crate::claude::query() {
                Ok(sessions) => {
                    claude_interval = 5;
                    snapshot.claude = sessions;
                    associate(&mut snapshot);
                    let relevant: Vec<_> = snapshot
                        .claude
                        .iter()
                        .filter(|session| {
                            session
                                .key()
                                .is_some_and(|key| snapshot.claude_associations.contains_key(&key))
                        })
                        .cloned()
                        .collect();
                    let result = claude_observer.observe(&relevant, |session, status, id| {
                        let (project, path) =
                            &snapshot.claude_associations[&session.key().unwrap()];
                        let task = snapshot
                            .repos
                            .iter()
                            .find(|repo| &repo.name == project)
                            .unwrap()
                            .tasks
                            .iter()
                            .find(|task| &task.path == path)
                            .unwrap();
                        inbox.record(
                            InboxEvent {
                                id: id.into(),
                                thread: format!("claude:{}", session.key().unwrap()),
                                task: Some(Completion {
                                    claude: Some(status),
                                    antigravity: false,
                                    antigravity_waiting: false,
                                    message: false,
                                    project: project.clone(),
                                    task: task.name.clone(),
                                    path: path.clone(),
                                }),
                            },
                            false,
                        )
                    });
                    snapshot.claude_error = None;
                    snapshot.claude_notification_error = result
                        .err()
                        .map(|error| format!("Claude 提醒保存失败：{error:#}"));
                    snapshot.claude_checked = Some(Instant::now());
                }
                Err(error) => {
                    claude_interval = 30;
                    snapshot.claude_error = Some(format!("{error:#}"));
                    claude_observer.reset();
                }
            }
            claude_at = Some(Instant::now());
            dirty = true;
            updates.publish(&snapshot);
        }
        if force || due(antigravity_at, 2) {
            match crate::antigravity::query(&registry) {
                Ok(sessions) => {
                    snapshot.antigravity = sessions;
                    associate(&mut snapshot);
                    let relevant: Vec<_> = snapshot
                        .antigravity
                        .iter()
                        .filter(|session| {
                            snapshot
                                .antigravity_associations
                                .contains_key(&session.key())
                        })
                        .cloned()
                        .collect();
                    if antigravity_observer.is_none() {
                        match crate::antigravity::Observer::load(&registry) {
                            Ok(observer) => antigravity_observer = Some(observer),
                            Err(error) => {
                                snapshot.antigravity_error = None;
                                snapshot.antigravity_notification_error =
                                    Some(format!("Antigravity 水位读取失败：{error:#}"));
                                snapshot.antigravity_checked = Some(Instant::now());
                            }
                        }
                    }
                    if let Some(observer) = antigravity_observer.as_mut() {
                        let result = observer.observe(&relevant, |session, waiting, id| {
                            let (project, path) =
                                &snapshot.antigravity_associations[&session.key()];
                            let task = snapshot
                                .repos
                                .iter()
                                .find(|repo| &repo.name == project)
                                .and_then(|repo| repo.tasks.iter().find(|task| &task.path == path))
                                .context("Antigravity 关联的任务已不在快照中")?;
                            inbox.record(
                                InboxEvent {
                                    id: id.into(),
                                    thread: session.key(),
                                    task: Some(Completion {
                                        claude: None,
                                        antigravity: true,
                                        antigravity_waiting: waiting,
                                        message: false,
                                        project: project.clone(),
                                        task: task.name.clone(),
                                        path: path.clone(),
                                    }),
                                },
                                false,
                            )
                        });
                        snapshot.antigravity_error = None;
                        snapshot.antigravity_notification_error = result
                            .err()
                            .map(|error| format!("Antigravity 提醒保存失败：{error:#}"));
                        snapshot.antigravity_checked = Some(Instant::now());
                    }
                }
                Err(error) => {
                    snapshot.antigravity_error = Some(format!("{error:#}"));
                }
            }
            antigravity_at = Some(Instant::now());
            dirty = true;
            updates.publish(&snapshot);
        }
        if force || due(activity_at, 2) {
            if query::cancelled() {
                return;
            }
            // 后台仅保留通知归属所需的登记信息；窗口由各 Console 核心采集。
            // 本地投递记录不依赖 daemon 连接或重试退避；采集本身不投递消息。
            let state = crate::agent::Store::new(&registry).and_then(|store| {
                let state = store.load()?;
                inbox.controller(
                    state
                        .bindings
                        .get("controller")
                        .map(|binding| binding.thread.as_str()),
                )?;
                let mut errors = Vec::new();
                let mut obsolete = HashSet::new();
                for event in inbox.load()?.unread {
                    let Some(task) = &event.task else { continue };
                    let binding = state
                        .bindings
                        .values()
                        .find(|binding| binding.thread == event.thread);
                    if let Some(binding) = binding.filter(|binding| binding.project.is_some()) {
                        match message_task_current(&store, binding, &task.project, &task.task) {
                            Ok(false) => {
                                obsolete.insert(event.id);
                            }
                            Err(error) => errors.push(format!("未读归属检查失败：{error:#}")),
                            Ok(true) => {}
                        }
                    } else if task.message {
                        obsolete.insert(event.id);
                    }
                }
                inbox.discard(&obsolete)?;
                errors.extend(deliveries.observe(&state, |binding, id| {
                    if let (Some(project), Some(task)) = (&binding.project, &binding.task) {
                        if message_task_current(&store, binding, project, task)? {
                            inbox.record(
                                InboxEvent {
                                    id: format!("message:{id}"),
                                    thread: binding.thread.clone(),
                                    task: Some(Completion {
                                        claude: None,
                                        antigravity: false,
                                        antigravity_waiting: false,
                                        message: true,
                                        project: project.clone(),
                                        task: task.clone(),
                                        path: binding.cwd.clone(),
                                    }),
                                },
                                false,
                            )?;
                        }
                    } else if state
                        .bindings
                        .get("controller")
                        .is_some_and(|b| b.thread == binding.thread)
                    {
                        chat.lock().unwrap().record(InboxEvent {
                            id: format!("message:{id}"),
                            thread: binding.thread.clone(),
                            task: None,
                        })?;
                    }
                    Ok(())
                }));
                snapshot.delivery_error = (!errors.is_empty()).then(|| errors.join("\n"));
                Ok(state)
            });
            if let Err(error) = &state {
                snapshot.delivery_error = Some(format!("消息记录读取失败：{error:#}"));
            }
            if force || retry_at.is_none_or(|at: Instant| Instant::now() >= at) {
                let result = (|| -> Result<Vec<Thread>> {
                    let state = state?;
                    if client.is_none() {
                        client = Some(Client::discover()?);
                    }
                    let client = client.as_mut().unwrap();
                    let threads = client.loaded()?;
                    // 即使上次为空历史或已完成，消失前也可能执行了一个快速轮次。
                    // 失败时保留待查集合，只有轮次与通知处理成功才移除。
                    catchup.extend(disappeared_threads(&snapshot.threads, &threads));
                    let controller = state.bindings.get("controller");
                    let mut owners = Owners::new(&snapshot.repos);
                    let mut paths: BTreeMap<_, _> = threads
                        .iter()
                        .filter(|t| {
                            owners.get(&t.cwd).is_some()
                                || controller.is_some_and(|c| c.thread == t.id)
                        })
                        .map(|t| (t.id.clone(), t.cwd.clone()))
                        .collect();
                    // 重启期间会话可能已完成并卸载；继续补查所有已观察会话。
                    for (id, (path, turn)) in &watched {
                        if catchup.contains(id)
                            || turn
                                .as_ref()
                                .is_some_and(|turn| turn.status == "inProgress")
                        {
                            paths.entry(id.clone()).or_insert_with(|| path.clone());
                        }
                    }
                    let mut errors = Vec::new();
                    for (id, path) in paths {
                        let result = (|| -> Result<()> {
                            // 原生子会话完成由父会话汇总，不能冒充任务完成。
                            let subagent = match threads.iter().find(|t| t.id == id) {
                                Some(thread) => thread.is_subagent(),
                                None => client.thread(&id)?.is_subagent(),
                            };
                            if subagent {
                                if watched.contains_key(&id) {
                                    inbox.forget_subagent(&id)?;
                                }
                                watched.remove(&id);
                                catchup.remove(&id);
                                return Ok(());
                            }
                            if controller.is_some_and(|c| c.thread == id) {
                                let (latest, turns) = client
                                    .completed_turns(&id, watched.get(&id).map(|(_, turn)| turn))?;
                                for turn in turns {
                                    chat.lock().unwrap().record(InboxEvent {
                                        id: format!("turn:{id}:{}", turn.id),
                                        thread: id.clone(),
                                        task: None,
                                    })?;
                                }
                                watched.insert(id.clone(), (path, latest));
                                catchup.remove(&id);
                                return Ok(());
                            }
                            if let Some(binding) =
                                state.bindings.values().find(|binding| binding.thread == id)
                                && let (Some(project), Some(task)) =
                                    (&binding.project, &binding.task)
                                && !message_task_current(
                                    &crate::agent::Store::new(&registry)?,
                                    binding,
                                    project,
                                    task,
                                )?
                            {
                                return Ok(());
                            }
                            let Some((project, task_path)) = owners.get(&path) else {
                                return Ok(());
                            };
                            let (latest, turns) = client
                                .completed_turns(&id, watched.get(&id).map(|(_, turn)| turn))?;
                            for turn in turns {
                                let task = snapshot
                                    .repos
                                    .iter()
                                    .find(|r| r.name == project)
                                    .unwrap()
                                    .tasks
                                    .iter()
                                    .find(|t| t.path == task_path)
                                    .unwrap();
                                inbox.record(
                                    InboxEvent {
                                        id: format!("turn:{id}:{}", turn.id),
                                        thread: id.clone(),
                                        task: Some(Completion {
                                            claude: None,
                                            antigravity: false,
                                            antigravity_waiting: false,
                                            message: false,
                                            project: project.to_owned(),
                                            path: task_path.to_owned(),
                                            task: task.name.clone(),
                                        }),
                                    },
                                    false,
                                )?;
                            }
                            watched.insert(id.clone(), (path, latest));
                            catchup.remove(&id);
                            Ok(())
                        })();
                        if let Err(error) = result {
                            // 卸载不代表完成或空历史；保留水位，待重新加载后补查。
                            if crate::codex::thread_not_loaded(&error, "thread/turns/list", &id)
                                || crate::codex::thread_not_loaded(&error, "thread/read", &id)
                            {
                                continue;
                            }
                            errors.push(format!("会话 {id}：{error:#}"));
                        }
                    }
                    if !errors.is_empty() {
                        // 轮次查询或通知落盘失败不否定已成功取得的 loaded 快照。
                        let error = format!("Codex 轮次提醒查询失败：{}", errors.join("\n"));
                        snapshot.delivery_error = Some(match snapshot.delivery_error.take() {
                            Some(previous) => format!("{previous}\n{error}"),
                            None => error,
                        });
                    }
                    Ok(threads)
                })();
                match result {
                    Ok(threads) => {
                        snapshot.threads = threads;
                        associations_changed = true;
                        // 历史页曾经返回 active/idle；当前完整 loaded 快照已不含该 ID
                        // 时，其在本服务的状态应显示未加载，而非保留旧的运行状态。
                        let loaded: HashSet<_> =
                            snapshot.threads.iter().map(|t| t.id.as_str()).collect();
                        for thread in &mut snapshot.history {
                            if !loaded.contains(thread.id.as_str()) {
                                thread.status = serde_json::json!({"type":"notLoaded"});
                            }
                        }
                        snapshot.codex_error = None;
                        snapshot.codex_checked = Some(Instant::now());
                        retry_at = None;
                        retry_delay = 2;
                    }
                    Err(e) => {
                        snapshot.codex_error = Some(format!("{e:#}"));
                        client = None;
                        retry_at = Some(Instant::now() + Duration::from_secs(retry_delay));
                        retry_delay = (retry_delay * 2).min(30);
                    }
                }
            }
            if let Err(error) = inbox.checkpoint(&deliveries, &watched) {
                snapshot.delivery_error = Some(format!("未读进度保存失败：{error:#}"));
            }
            activity_at = Some(Instant::now());
            dirty = true;
        }
        if associations_changed {
            associate(&mut snapshot);
        }
        if dirty {
            updates.publish(&snapshot);
        }
        thread::sleep(Duration::from_millis(50));
    }
}
fn disappeared_threads(previous: &[Thread], current: &[Thread]) -> Vec<String> {
    let loaded: HashSet<_> = current.iter().map(|thread| &thread.id).collect();
    previous
        .iter()
        .filter(|thread| !loaded.contains(&thread.id))
        .map(|thread| thread.id.clone())
        .collect()
}

pub(crate) fn associate(snapshot: &mut Snapshot) {
    let mut owners = Owners::new(&snapshot.repos);
    snapshot.associations = snapshot
        .threads
        .iter()
        .chain(&snapshot.history)
        .filter_map(|t| owners.get(&t.cwd).map(|owner| (t.id.clone(), owner)))
        .collect();
    // 子会话可在不同 cwd 执行；优先跟随父会话归属，支持多层派生。
    let threads: Vec<_> = snapshot.threads.iter().chain(&snapshot.history).collect();
    for _ in 0..threads.len() {
        let mut changed = false;
        for thread in &threads {
            if thread.is_subagent()
                && let Some(owner) = thread
                    .parent()
                    .and_then(|id| snapshot.associations.get(id))
                    .cloned()
                && snapshot.associations.get(&thread.id) != Some(&owner)
            {
                snapshot.associations.insert(thread.id.clone(), owner);
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    snapshot.claude_associations = snapshot
        .claude
        .iter()
        .filter_map(|session| Some((session.key()?, owners.get(&session.cwd)?)))
        .collect();
    snapshot.antigravity_associations = snapshot
        .antigravity
        .iter()
        .filter_map(|session| Some((session.key(), owners.get(&session.cwd)?)))
        .collect();
    // Antigravity 子会话优先跟随根会话归属。
    for session in &snapshot.antigravity {
        if let Some(root) = session.parent()
            && let Some(owner) = snapshot
                .antigravity_associations
                .get(&format!("agy:{root}"))
                .cloned()
        {
            snapshot
                .antigravity_associations
                .insert(session.key(), owner);
        }
    }
}
fn due(at: Option<Instant>, seconds: u64) -> bool {
    at.is_none_or(|t| t.elapsed() >= Duration::from_secs(seconds))
}

pub fn prepare_terminal(registry_path: &Path, name: &str, task: &str) -> Result<(String, String)> {
    let output = crate::core::execute(
        registry_path,
        crate::Action::Open {
            project: name.into(),
            name: task.into(),
        },
    )?;
    let (_, target) = output.terminal.context("操作未返回终端目标")?;
    Ok((target.session, target.window))
}

#[cfg(test)]
mod tests {
    #[test]
    fn subagent_ownership_follows_parent_and_invalidates_cached_lineage() {
        let temp = tempfile::tempdir().unwrap();
        let a = temp.path().join("a");
        let b = temp.path().join("b");
        std::fs::create_dir(&a).unwrap();
        std::fs::create_dir(&b).unwrap();
        let make = |id: &str, cwd: &Path, parent: Option<&str>| {
            serde_json::from_value(
                serde_json::json!({"id":id,"cwd":cwd,"status":null,"parentThreadId":parent}),
            )
            .unwrap()
        };
        let mut snapshot = Snapshot {
            repos: vec![repo("a", a.clone()), repo("b", b.clone())],
            threads: vec![
                make("grandchild", &b, Some("child")),
                make("child", &b, Some("parent")),
                make("parent", &a, None),
            ],
            ..Default::default()
        };
        let mut cache = AssociationCache::default();
        cache.apply(&mut snapshot);
        assert_eq!(snapshot.associations["grandchild"].0, "a");
        snapshot.threads[1].parent_thread_id = None;
        cache.apply(&mut snapshot);
        assert_eq!(snapshot.associations["grandchild"].0, "b");
    }

    #[test]
    fn antigravity_subagent_ownership_follows_root_and_invalidates_cache() {
        let temp = tempfile::tempdir().unwrap();
        let a = temp.path().join("a");
        let b = temp.path().join("b");
        std::fs::create_dir(&a).unwrap();
        std::fs::create_dir(&b).unwrap();
        let make = |id: &str, cwd: &Path, root: Option<&str>| crate::antigravity::Session {
            conversation_id: id.into(),
            root_conversation_id: root.map(str::to_owned),
            cwd: cwd.to_path_buf(),
            model_name: None,
            status: twig_cli::notification::AntigravityState::Busy,
            started_at: 1,
            updated_at: 1,
            completed_seq: 0,
            waiting_seq: 0,
            pid: None,
            pid_starttime: None,
        };
        let mut snapshot = Snapshot {
            repos: vec![repo("a", a.clone()), repo("b", b.clone())],
            antigravity: vec![make("child", &b, Some("root")), make("root", &a, None)],
            ..Default::default()
        };
        let mut cache = AssociationCache::default();
        cache.apply(&mut snapshot);
        assert_eq!(snapshot.antigravity_associations["agy:child"].0, "a");
        snapshot.antigravity[0].root_conversation_id = None;
        cache.apply(&mut snapshot);
        assert_eq!(snapshot.antigravity_associations["agy:child"].0, "b");
    }

    #[test]
    fn disappearing_idle_and_empty_sessions_remain_pending_until_caught_up() {
        let thread = |id: &str| -> Thread {
            serde_json::from_value(serde_json::json!({
                "id": id, "cwd": "/tmp/task", "status": {"type": "idle"}
            }))
            .unwrap()
        };
        let previous = vec![thread("completed"), thread("empty"), thread("still-loaded")];
        let current = vec![thread("still-loaded")];
        let mut catchup = HashSet::new();
        catchup.extend(disappeared_threads(&previous, &current));
        assert_eq!(catchup.len(), 2);
        assert!(catchup.contains("empty"));
        assert!(catchup.contains("completed"));
        // 后续快照不再包含消失会话，失败的补查仍须保留。
        catchup.extend(disappeared_threads(&current, &current));
        assert_eq!(catchup.len(), 2);
        catchup.remove("empty");
        catchup.extend(disappeared_threads(&current, &current));
        assert!(!catchup.contains("empty"));
        assert!(catchup.contains("completed"));
    }

    #[test]
    fn backend_disconnect_invalidates_both_providers() {
        let mut snapshot = Snapshot {
            codex_checked: Some(Instant::now()),
            claude_checked: Some(Instant::now()),
            ..Default::default()
        };
        snapshot.backend_error("disconnected".into());
        assert_eq!(snapshot.codex_error.as_deref(), Some("disconnected"));
        assert_eq!(snapshot.claude_error.as_deref(), Some("disconnected"));
        assert_eq!(snapshot.antigravity_error.as_deref(), Some("disconnected"));
        assert!(snapshot.claude_notification_error.is_none());
    }

    #[test]
    fn ownership_cache_reuses_inputs_and_refreshes_changed_paths() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("task");
        std::fs::create_dir(&path).unwrap();
        let mut snapshot = Snapshot {
            repos: vec![repo("demo", path.clone())],
            threads: vec![
                serde_json::from_value(serde_json::json!({"id":"t","cwd":path,"status":null}))
                    .unwrap(),
            ],
            ..Default::default()
        };
        snapshot.claude = vec![serde_json::from_value(serde_json::json!({"sessionId":"c", "cwd":path, "kind":"interactive", "startedAt":1})).unwrap()];
        let mut cache = AssociationCache::default();
        cache.apply(&mut snapshot);
        assert!(snapshot.claude_associations.contains_key("session:c"));
        assert!(snapshot.associations.contains_key("t"));
        std::fs::remove_dir(&path).unwrap();
        // 未改变的普通状态发布不做文件系统查询。
        snapshot.associations.clear();
        snapshot.claude_associations.clear();
        cache.apply(&mut snapshot);
        assert!(snapshot.claude_associations.contains_key("session:c"));
        assert!(snapshot.associations.contains_key("t"));
        snapshot.registry_checked = Some(Instant::now());
        cache.apply(&mut snapshot);
        assert!(snapshot.associations.is_empty());
        std::fs::create_dir(&path).unwrap();
        snapshot.claude[0].session_id = Some("new-claude".into());
        cache.apply(&mut snapshot);
        assert!(
            snapshot
                .claude_associations
                .contains_key("session:new-claude")
        );
        assert!(!snapshot.claude_associations.contains_key("session:c"));
        snapshot.threads[0].id = "new".into();
        cache.apply(&mut snapshot);
        assert!(snapshot.associations.contains_key("new"));
        snapshot.repos[0].error = Some("失效".into());
        cache.apply(&mut snapshot);
        assert!(snapshot.associations.is_empty());
    }
    #[test]
    fn ui_can_take_last_snapshot_while_a_publisher_is_busy() {
        let updates = Updates::default();
        updates.publish(&Snapshot {
            history_pages: 7,
            ..Default::default()
        });
        let _busy = updates.publishers.lock().unwrap();
        let reader = updates.clone();
        let (output, input) = mpsc::channel();
        let thread = thread::spawn(move || {
            output.send(reader.take().unwrap().history_pages).unwrap();
        });
        assert_eq!(input.recv_timeout(Duration::from_secs(1)).unwrap(), 7);
        thread.join().unwrap();
    }

    #[test]
    fn details_failure_is_associated_with_the_requested_turn() {
        let request = super::Request {
            turn: Some("thread".into()),
            ..Default::default()
        };
        let mut snapshot = super::Snapshot::default();
        snapshot.query_error(&request, "连接失败".into());
        assert_eq!(
            snapshot.turn,
            Some(("thread".into(), Err("连接失败".into())))
        );
        assert!(snapshot.history_error.is_none());
        let request = super::Request {
            history: true,
            ..request
        };
        snapshot.query_error(&request, "再次失败".into());
        assert_eq!(snapshot.history_error.as_deref(), Some("再次失败"));
        assert_eq!(
            snapshot.turn,
            Some(("thread".into(), Err("再次失败".into())))
        );
    }
    use super::*;
    #[test]
    fn status_header_keeps_upstream_detached_and_rename_counts() {
        assert_eq!(
            branch_status("## topic...origin/topic [ahead 1]\0R  new\0old\0?? extra\0").unwrap(),
            ("topic".into(), "暂存 1 · 未跟踪 1".into())
        );
        assert_eq!(
            branch_status("## HEAD (no branch)\0").unwrap(),
            ("(detached)".into(), "干净".into())
        );
        assert!(branch_status("invalid").is_err());
    }

    #[test]
    fn pending_snapshots_replace_old_values_without_dropping_completion_events() {
        let updates = Updates::default();
        let (out, events) = mpsc::channel();
        for index in 0..3 {
            updates.publish(&Snapshot {
                history_pages: index,
                ..Default::default()
            });
            out.send(Completion {
                claude: None,
                antigravity: false,
                antigravity_waiting: false,
                message: false,
                project: "repo".into(),
                path: "/repo".into(),
                task: index.to_string(),
            })
            .unwrap();
        }
        assert_eq!(updates.take().unwrap().history_pages, 2);
        assert!(updates.take().is_none());
        assert_eq!(
            events
                .try_iter()
                .map(|event| event.task)
                .collect::<Vec<_>>(),
            ["0", "1", "2"]
        );
    }
    fn repo(name: &str, path: PathBuf) -> Repo {
        Repo {
            name: name.into(),
            path: path.clone(),
            tasks: vec![Task {
                name: "main".into(),
                path,
                branch: "main".into(),
                git: String::new(),
                window: String::new(),
                error: None,
                task_state: None,
                checked: None,
            }],
            error: None,
            context: None,
        }
    }
    #[test]
    fn cwd_matching_uses_deepest_components_and_existing_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let a = root.join("a");
        let nested = a.join("nested");
        let sibling = root.join("ab");
        std::fs::create_dir_all(nested.join("src")).unwrap();
        std::fs::create_dir(&sibling).unwrap();
        let repos = vec![repo("a", a.clone()), repo("nested", nested.clone())];
        assert_eq!(
            owner(&nested.join("src"), &repos),
            Some(("nested", nested.as_path()))
        );
        assert!(owner(&sibling, &repos).is_none());
        assert!(owner(&a.join("missing"), &repos).is_none());
        let alias = root.join("alias");
        std::os::unix::fs::symlink(&nested, &alias).unwrap();
        assert_eq!(owner(&alias, &repos), Some(("nested", nested.as_path())));
    }
    #[test]
    fn porcelain_rename_does_not_count_original_path_as_a_file() {
        assert_eq!(
            git_summary("R  dest\0?? original\0 M modified\0?? new\0"),
            "暂存 1 · 修改 1 · 未跟踪 1"
        );
        assert_eq!(git_summary(""), "干净");
    }
    #[test]
    fn broken_project_does_not_hide_others_or_create_registry() {
        let dir = tempfile::tempdir().unwrap();
        let registry = dir.path().join("registry.toml");
        assert!(repositories(&registry).unwrap().is_empty());
        assert!(!registry.exists());
        std::fs::write(
            &registry,
            format!(
                "[projects.missing]\npath = {:?}\n",
                dir.path().join("missing")
            ),
        )
        .unwrap();
        let repos = repositories(&registry).unwrap();
        assert_eq!(repos.len(), 1);
        assert!(repos[0].error.is_some());
        assert!(!dir.path().join("missing").exists());
    }
}
