//! Antigravity (agy) 状态上报与只读观察；通过官方 hooks.json 驱动，不逆向私有存储。
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use twig_cli::notification::AntigravityState;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub conversation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_conversation_id: Option<String>,
    pub cwd: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    pub status: AntigravityState,
    pub started_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub completed_seq: u64,
    #[serde(default)]
    pub waiting_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid_starttime: Option<u64>,
}

impl Session {
    pub fn id(&self) -> &str {
        &self.conversation_id
    }

    pub fn key(&self) -> String {
        format!("agy:{}", self.conversation_id)
    }

    pub fn root_id(&self) -> &str {
        self.root_conversation_id
            .as_deref()
            .filter(|id| !id.is_empty())
            .unwrap_or(&self.conversation_id)
    }

    pub fn is_subagent(&self) -> bool {
        self.root_id() != self.conversation_id
    }

    pub fn parent(&self) -> Option<&str> {
        self.is_subagent().then(|| self.root_id())
    }

    pub fn label(&self) -> &'static str {
        self.status.label()
    }

    pub fn title(&self) -> &str {
        self.model_name
            .as_deref()
            .filter(|name| !name.is_empty())
            .unwrap_or(&self.conversation_id)
    }

    pub fn priority(&self) -> u8 {
        match self.status {
            AntigravityState::Waiting => 0,
            AntigravityState::Failed => 1,
            AntigravityState::Busy => 2,
            AntigravityState::Idle | AntigravityState::Stopped => 3,
        }
    }

    pub fn is_active(&self) -> bool {
        self.status != AntigravityState::Stopped
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct StoreData {
    #[serde(default)]
    sessions: BTreeMap<String, Session>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolCall {
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HookPayload {
    conversation_id: String,
    #[serde(default)]
    root_conversation_id: Option<String>,
    cwd: PathBuf,
    hook_event_name: String,
    #[serde(default)]
    model_name: Option<String>,
    #[serde(default)]
    termination_reason: Option<String>,
    #[serde(default)]
    continuation_active: bool,
    #[serde(default)]
    fully_idle: Option<bool>,
    #[serde(default)]
    tool_call: Option<ToolCall>,
}

pub fn state_path(registry: &Path) -> Result<PathBuf> {
    let parent = registry.parent().context("登记表无父目录")?;
    Ok(
        if registry.file_name().is_some_and(|n| n == "config.toml") {
            parent.join("antigravity.json")
        } else {
            parent
                .join("antigravity")
                .join(format!("{}.json", crate::config::repository_id(registry)))
        },
    )
}

pub fn cursor_path(registry: &Path) -> Result<PathBuf> {
    let parent = registry.parent().context("登记表无父目录")?;
    Ok(
        if registry.file_name().is_some_and(|n| n == "config.toml") {
            parent.join("antigravity-cursor.json")
        } else {
            parent.join("antigravity").join(format!(
                "{}.cursor.json",
                crate::config::repository_id(registry)
            ))
        },
    )
}

fn lock_path(path: &Path) -> PathBuf {
    path.with_extension("lock")
}

fn with_lock<T>(path: &Path, f: impl FnOnce() -> Result<T>) -> Result<T> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let lock = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .mode(0o600)
        .open(lock_path(path))?;
    ensure!(
        unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) } == 0,
        "无法锁定 Antigravity 状态文件：{}",
        std::io::Error::last_os_error()
    );
    f()
}

fn load_data(path: &Path) -> Result<StoreData> {
    match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text)
            .with_context(|| format!("Antigravity 状态文件格式错误：{}", path.display())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(StoreData::default()),
        Err(error) => Err(error).with_context(|| format!("读取失败：{}", path.display())),
    }
}

fn save_data(path: &Path, data: &StoreData) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let parent = path.parent().context("状态文件无父目录")?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .context("状态文件名无效")?;
    let tmp = parent.join(format!(".{name}.{}.tmp", std::process::id()));
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(true)
        .mode(0o600)
        .open(&tmp)?;
    file.write_all(serde_json::to_string_pretty(data)?.as_bytes())?;
    file.sync_all()?;
    fs::rename(&tmp, path)?;
    Ok(())
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// 解析 `/proc/<pid>/stat` 返回 `(state, ppid, comm, starttime)`。
fn parse_proc_stat(content: &str) -> Option<(char, u32, String, u64)> {
    let open = content.find('(')?;
    let close = content.rfind(')')?;
    let comm = content[open + 1..close].to_owned();
    let rest: Vec<&str> = content.get(close + 2..)?.split_whitespace().collect();
    // rest[0] = state, rest[1] = ppid, rest[19] = starttime (0-indexed after comm)
    let state = rest.first()?.chars().next()?;
    let ppid = rest.get(1)?.parse().ok()?;
    let starttime = rest.get(19)?.parse().ok()?;
    Some((state, ppid, comm, starttime))
}

fn proc_stat(pid: u32) -> Option<(char, u32, String, u64)> {
    let content = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    parse_proc_stat(&content)
}

fn is_alive_state(state: char) -> bool {
    !matches!(state, 'Z' | 'X' | 'x')
}

fn is_shell_comm(comm: &str) -> bool {
    matches!(comm, "sh" | "bash" | "dash" | "zsh" | "fish")
}

#[cfg(not(target_os = "linux"))]
fn ps_ppid_and_comm(pid: u32) -> Option<(u32, String)> {
    let output = std::process::Command::new("ps")
        .args(["-o", "ppid=,comm=", "-p", &pid.to_string()])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let line = String::from_utf8_lossy(&output.stdout);
    let mut parts = line.trim().splitn(2, char::is_whitespace);
    let ppid = parts.next()?.trim().parse().ok()?;
    let comm_raw = parts.next()?.trim();
    let comm = Path::new(comm_raw)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(comm_raw)
        .to_owned();
    Some((ppid, comm))
}

/// 跳过 `sh -c` 壳进程，尽量定位到长期运行的宿主进程 PID 及启动时间。
fn detect_host_process() -> (Option<u32>, Option<u64>) {
    let mut pid = std::os::unix::process::parent_id();
    for _ in 0..4 {
        if pid <= 1 {
            break;
        }
        #[cfg(target_os = "linux")]
        {
            let Some((_, ppid, comm, starttime)) = proc_stat(pid) else {
                return (None, None);
            };
            if !is_shell_comm(&comm) {
                return (Some(pid), Some(starttime));
            }
            pid = ppid;
        }
        #[cfg(not(target_os = "linux"))]
        {
            let Some((ppid, comm)) = ps_ppid_and_comm(pid) else {
                return (None, None);
            };
            if !is_shell_comm(&comm) {
                return (Some(pid), None);
            }
            pid = ppid;
        }
    }
    (None, None)
}

fn is_process_alive(pid: u32, starttime: Option<u64>) -> bool {
    let Ok(raw_pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    if raw_pid <= 0 {
        return false;
    }
    if let Some(expected) = starttime {
        return proc_stat(pid)
            .is_some_and(|(state, _, _, actual)| is_alive_state(state) && actual == expected);
    }
    #[cfg(target_os = "linux")]
    if let Some((state, _, _, _)) = proc_stat(pid) {
        return is_alive_state(state);
    }
    (unsafe { libc::kill(raw_pid, 0) == 0 })
        || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

pub fn handle_hook_stdin(registry: &Path) -> Result<()> {
    let mut input = String::new();
    std::io::stdin()
        .read_to_string(&mut input)
        .context("读取 Antigravity Hook stdin 失败")?;
    handle_hook(registry, &input)?;
    println!("{{}}");
    Ok(())
}

pub fn handle_hook(registry: &Path, input: &str) -> Result<()> {
    let payload: HookPayload =
        serde_json::from_str(input).context("Antigravity Hook 输入不是合法 JSON")?;
    ensure!(
        !payload.conversation_id.is_empty(),
        "Antigravity Hook 缺少 conversationId"
    );
    ensure!(
        payload.cwd.is_absolute(),
        "Antigravity Hook 返回了非绝对工作目录"
    );
    let path = state_path(registry)?;
    let cursor = cursor_path(registry)?;
    let now = now_secs();
    let (pid, pid_starttime) = detect_host_process();
    apply_hook(&path, Some(&cursor), payload, now, pid, pid_starttime)
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
enum Cursor {
    Full {
        started_at: u64,
        completed_seq: u64,
        waiting_seq: u64,
    },
    Legacy(u64, u64),
}

impl Cursor {
    fn new(started_at: u64, completed_seq: u64, waiting_seq: u64) -> Self {
        Self::Full {
            started_at,
            completed_seq,
            waiting_seq,
        }
    }

    fn parts(self) -> (u64, u64, u64) {
        match self {
            Self::Full {
                started_at,
                completed_seq,
                waiting_seq,
            } => (started_at, completed_seq, waiting_seq),
            Self::Legacy(started_at, completed_seq) => (started_at, completed_seq, 0),
        }
    }
}

fn load_cursor(path: &Path) -> BTreeMap<String, Cursor> {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn apply_hook(
    path: &Path,
    cursor: Option<&Path>,
    payload: HookPayload,
    now: u64,
    pid: Option<u32>,
    pid_starttime: Option<u64>,
) -> Result<()> {
    with_lock(path, || {
        let mut data = load_data(path)?;
        let need_cursor = data.sessions.values().any(|session| {
            session.completed_seq > 0
                && now.saturating_sub(session.updated_at) >= 300
                && session
                    .pid
                    .is_some_and(|pid| !is_process_alive(pid, session.pid_starttime))
        });
        let observed = if need_cursor {
            cursor.map(load_cursor).unwrap_or_default()
        } else {
            BTreeMap::new()
        };
        // 清理已退出超过 5 分钟且无未消费完成序号的过期记录，避免文件无限增长。
        data.sessions.retain(|_, session| {
            let dead = session
                .pid
                .is_some_and(|pid| !is_process_alive(pid, session.pid_starttime));
            if !dead || now.saturating_sub(session.updated_at) < 300 {
                return true;
            }
            if session.completed_seq == 0 {
                return false;
            }
            !observed
                .get(&session.conversation_id)
                .copied()
                .map(Cursor::parts)
                .is_some_and(|(started_at, seq, _)| {
                    started_at == session.started_at && seq >= session.completed_seq
                })
        });
        let root_conversation_id = payload
            .root_conversation_id
            .filter(|id| !id.is_empty() && id != &payload.conversation_id);
        let entry = data
            .sessions
            .entry(payload.conversation_id.clone())
            .or_insert_with(|| Session {
                conversation_id: payload.conversation_id.clone(),
                root_conversation_id: root_conversation_id.clone(),
                cwd: payload.cwd.clone(),
                model_name: payload.model_name.clone(),
                status: AntigravityState::Idle,
                started_at: now,
                updated_at: now,
                completed_seq: 0,
                waiting_seq: 0,
                pid,
                pid_starttime,
            });
        if root_conversation_id.is_some() {
            entry.root_conversation_id = root_conversation_id;
        }
        entry.cwd = payload.cwd;
        if payload.model_name.is_some() {
            entry.model_name = payload.model_name;
        }
        entry.updated_at = now;
        if pid.is_some() {
            entry.pid = pid;
            entry.pid_starttime = pid_starttime;
        }
        match payload.hook_event_name.as_str() {
            "SessionStart" => {
                entry.status = AntigravityState::Idle;
            }
            "PreToolUse"
                if payload
                    .tool_call
                    .as_ref()
                    .and_then(|tool| tool.name.as_deref())
                    == Some("ask_question") =>
            {
                entry.status = AntigravityState::Waiting;
                if !entry.is_subagent() {
                    entry.waiting_seq += 1;
                }
            }
            "PreInvocation" | "PreToolUse" | "PostToolUse" | "PostInvocation" => {
                entry.status = AntigravityState::Busy;
            }
            "Stop" => {
                let reason = payload.termination_reason.as_deref();
                if reason == Some("ERROR") {
                    entry.status = AntigravityState::Failed;
                    if !payload.continuation_active && !entry.is_subagent() {
                        entry.completed_seq += 1;
                    }
                } else if reason != Some("USER_CANCELED") && payload.fully_idle == Some(false) {
                    entry.status = AntigravityState::Busy;
                } else {
                    entry.status = AntigravityState::Idle;
                    if !payload.continuation_active && !entry.is_subagent() {
                        entry.completed_seq += 1;
                    }
                }
            }
            _ => {}
        }
        save_data(path, &data)
    })
}

pub fn query(registry: &Path) -> Result<Vec<Session>> {
    let path = state_path(registry)?;
    query_path(&path, is_process_alive)
}

fn query_path(
    path: &Path,
    mut alive: impl FnMut(u32, Option<u64>) -> bool,
) -> Result<Vec<Session>> {
    let data = load_data(path)?;
    let mut sessions = Vec::with_capacity(data.sessions.len());
    for (_, mut session) in data.sessions {
        if session.status != AntigravityState::Stopped
            && let Some(pid) = session.pid
            && !alive(pid, session.pid_starttime)
        {
            session.status = AntigravityState::Stopped;
        }
        sessions.push(session);
    }
    Ok(sessions)
}

#[derive(Default)]
pub struct Observer {
    path: Option<PathBuf>,
    previous: BTreeMap<String, Cursor>,
    dirty: bool,
}

impl Observer {
    pub fn load(registry: &Path) -> Result<Self> {
        Self::with_path(cursor_path(registry)?)
    }

    fn with_path(path: PathBuf) -> Result<Self> {
        let previous = match fs::read_to_string(&path) {
            Ok(text) => serde_json::from_str(&text)
                .with_context(|| format!("Antigravity 水位文件格式错误：{}", path.display()))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
            Err(error) => {
                return Err(error).with_context(|| format!("读取失败：{}", path.display()));
            }
        };
        Ok(Self {
            path: Some(path),
            previous,
            dirty: false,
        })
    }

    fn save(&self) -> Result<()> {
        let Some(path) = &self.path else {
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let parent = path.parent().context("水位文件无父目录")?;
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .context("水位文件名无效")?;
        let tmp = parent.join(format!(".{name}.{}.tmp", std::process::id()));
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        file.write_all(serde_json::to_string_pretty(&self.previous)?.as_bytes())?;
        file.sync_all()?;
        fs::rename(&tmp, path)?;
        Ok(())
    }

    /// 首次发现会话时建立基线，不把历史轮次或历史等待通知为新事件。
    /// 逐个处理新增序号并在每条成功持久化后推进水位，保存失败时保留已成功进度。
    pub fn observe(
        &mut self,
        sessions: &[Session],
        mut emit: impl FnMut(&Session, bool, &str) -> Result<()>,
    ) -> Result<()> {
        let present: HashSet<_> = sessions
            .iter()
            .filter(|session| !session.is_subagent())
            .map(|session| session.conversation_id.as_str())
            .collect();
        let before_len = self.previous.len();
        self.previous.retain(|id, _| present.contains(id.as_str()));
        self.dirty |= self.previous.len() != before_len;
        let mut pending_err = None;
        for session in sessions.iter().filter(|session| !session.is_subagent()) {
            let Some((started_at, before_completed, before_waiting)) = self
                .previous
                .get(&session.conversation_id)
                .copied()
                .map(Cursor::parts)
                .filter(|&(started_at, completed, waiting)| {
                    started_at == session.started_at
                        && session.completed_seq >= completed
                        && session.waiting_seq >= waiting
                })
            else {
                self.previous.insert(
                    session.conversation_id.clone(),
                    Cursor::new(
                        session.started_at,
                        session.completed_seq,
                        session.waiting_seq,
                    ),
                );
                self.dirty = true;
                continue;
            };
            let mut completed_seq = before_completed;
            let mut waiting_seq = before_waiting;
            if session.completed_seq > completed_seq {
                for seq in (completed_seq + 1)..=session.completed_seq {
                    let event_id = format!("agy:{}:{started_at}:{seq}", session.conversation_id);
                    if let Err(error) = emit(session, false, &event_id) {
                        pending_err = Some(error);
                        break;
                    }
                    completed_seq = seq;
                    self.previous.insert(
                        session.conversation_id.clone(),
                        Cursor::new(started_at, completed_seq, waiting_seq),
                    );
                    self.dirty = true;
                }
                if pending_err.is_some() {
                    break;
                }
            }
            if session.waiting_seq > waiting_seq {
                if session.status == AntigravityState::Waiting {
                    let event_id = format!(
                        "agy-wait:{}:{started_at}:{}",
                        session.conversation_id, session.waiting_seq
                    );
                    if let Err(error) = emit(session, true, &event_id) {
                        pending_err = Some(error);
                        break;
                    }
                }
                waiting_seq = session.waiting_seq;
                self.previous.insert(
                    session.conversation_id.clone(),
                    Cursor::new(started_at, completed_seq, waiting_seq),
                );
                self.dirty = true;
            }
        }
        if self.dirty {
            self.save()?;
            self.dirty = false;
        }
        if let Some(error) = pending_err {
            return Err(error);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hook_json(id: &str, event: &str, reason: Option<&str>) -> String {
        serde_json::json!({
            "conversationId": id,
            "cwd": "/tmp/work",
            "hookEventName": event,
            "modelName": "gemini-pro",
            "terminationReason": reason,
            "continuationActive": false
        })
        .to_string()
    }

    #[test]
    fn hook_lifecycle_updates_status_and_completed_seq() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("antigravity.json");
        let cursor = dir.path().join("antigravity-cursor.json");

        apply_hook(
            &path,
            Some(&cursor),
            serde_json::from_str(&hook_json("c1", "SessionStart", None)).unwrap(),
            10,
            Some(1234),
            Some(99),
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].status, AntigravityState::Idle);
        assert_eq!(sessions[0].priority(), 3);
        assert_eq!(sessions[0].completed_seq, 0);

        apply_hook(
            &path,
            Some(&cursor),
            serde_json::from_str(&hook_json("c1", "PreInvocation", None)).unwrap(),
            11,
            Some(1234),
            Some(99),
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Busy);

        apply_hook(
            &path,
            Some(&cursor),
            serde_json::from_str(&hook_json("c1", "Stop", Some("NO_TOOL_CALL"))).unwrap(),
            12,
            Some(1234),
            Some(99),
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Idle);
        assert_eq!(sessions[0].completed_seq, 1);

        // 进程退出后应标记为 Stopped，保留 completed_seq 供 Observer 消费
        let sessions = query_path(&path, |_, _| false).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Stopped);
        assert_eq!(sessions[0].completed_seq, 1);

        // 超过 5 分钟后若尚未被消费，新 hook 不应删除 c1
        apply_hook(
            &path,
            Some(&cursor),
            serde_json::from_str(&hook_json("c2", "SessionStart", None)).unwrap(),
            400,
            Some(u32::MAX),
            Some(1),
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert!(sessions.iter().any(|s| s.conversation_id == "c1"));

        // 消费水位写入后再触发新 hook，已退出的 c1 应被清理
        let mut observed = BTreeMap::new();
        observed.insert("c1".to_owned(), (10_u64, 1_u64));
        fs::write(&cursor, serde_json::to_string(&observed).unwrap()).unwrap();
        apply_hook(
            &path,
            Some(&cursor),
            serde_json::from_str(&hook_json("c2", "Stop", Some("NO_TOOL_CALL"))).unwrap(),
            401,
            Some(u32::MAX),
            Some(1),
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert!(!sessions.iter().any(|s| s.conversation_id == "c1"));
    }

    #[test]
    fn observer_establishes_baseline_persists_cursor_and_emits_every_new_seq() {
        let dir = tempfile::tempdir().unwrap();
        let cursor = dir.path().join("cursor.json");
        let mut observer = Observer::with_path(cursor.clone()).unwrap();
        let mut s = Session {
            conversation_id: "c1".into(),
            root_conversation_id: None,
            cwd: "/tmp/work".into(),
            model_name: None,
            status: AntigravityState::Idle,
            started_at: 1,
            updated_at: 1,
            completed_seq: 3,
            waiting_seq: 0,
            pid: None,
            pid_starttime: None,
        };
        let mut emitted = Vec::new();
        observer
            .observe(&[s.clone()], |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert!(emitted.is_empty(), "首次发现应只建立基线");

        // 模拟后台重启期间连续完成 2 轮（3 -> 5）
        s.completed_seq = 5;
        let mut restarted = Observer::with_path(cursor.clone()).unwrap();
        restarted
            .observe(&[s.clone()], |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted, vec!["agy:c1:1:4", "agy:c1:1:5"]);

        // 连续增长 5 -> 7 时，若第 7 条失败，应保留第 6 条进度，下次仅重试第 7 条
        s.completed_seq = 7;
        let err = restarted.observe(&[s.clone()], |_, _, id| {
            if id.ends_with(":7") {
                anyhow::bail!("disk full");
            }
            emitted.push(id.to_owned());
            Ok(())
        });
        assert!(err.is_err());
        assert_eq!(emitted, vec!["agy:c1:1:4", "agy:c1:1:5", "agy:c1:1:6"]);

        let mut after_restart = Observer::with_path(cursor).unwrap();
        after_restart
            .observe(&[s.clone()], |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(
            emitted,
            vec!["agy:c1:1:4", "agy:c1:1:5", "agy:c1:1:6", "agy:c1:1:7"]
        );

        // save() 失败后应保留 dirty，后续即使序号未变也继续重试持久化
        let bad_path = dir.path().join("blocked");
        fs::create_dir(&bad_path).unwrap();
        let mut failing = Observer::with_path(bad_path.join("sub").join("cursor.json")).unwrap();
        // 把目标路径的父目录替换成普通文件以制造 save() 失败
        let file_parent = dir.path().join("as_file");
        fs::write(&file_parent, "not a dir").unwrap();
        failing.path = Some(file_parent.join("cursor.json"));
        assert!(
            failing
                .observe(std::slice::from_ref(&s), |_, _, _| Ok(()))
                .is_err()
        );
        assert!(failing.dirty);
        let recovered = dir.path().join("recovered.json");
        failing.path = Some(recovered.clone());
        failing.observe(&[s], |_, _, _| Ok(())).unwrap();
        assert!(!failing.dirty);
        assert!(recovered.is_file());
    }

    #[test]
    fn subagent_tracks_root_id_and_skips_completion_notifications() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("antigravity.json");
        let cursor = dir.path().join("antigravity-cursor.json");

        // 顶层会话 rootConversationId 与自身相同时，不当作 subagent
        let root_payload: HookPayload = serde_json::from_value(serde_json::json!({
            "conversationId": "root-1",
            "rootConversationId": "root-1",
            "cwd": "/tmp/work",
            "hookEventName": "Stop",
            "modelName": "gemini-pro",
            "terminationReason": "NO_TOOL_CALL",
            "continuationActive": false
        }))
        .unwrap();
        apply_hook(&path, Some(&cursor), root_payload, 10, None, None).unwrap();

        // subagent 的 rootConversationId 指向根会话
        let child_start: HookPayload = serde_json::from_value(serde_json::json!({
            "conversationId": "sub-1",
            "rootConversationId": "root-1",
            "cwd": "/tmp/work",
            "hookEventName": "PreInvocation",
            "modelName": "gemini-flash"
        }))
        .unwrap();
        apply_hook(&path, Some(&cursor), child_start, 11, None, None).unwrap();

        let child_stop: HookPayload = serde_json::from_value(serde_json::json!({
            "conversationId": "sub-1",
            "rootConversationId": "root-1",
            "cwd": "/tmp/work",
            "hookEventName": "Stop",
            "modelName": "gemini-flash",
            "terminationReason": "NO_TOOL_CALL",
            "continuationActive": false
        }))
        .unwrap();
        apply_hook(&path, Some(&cursor), child_stop, 12, None, None).unwrap();

        let sessions = query_path(&path, |_, _| true).unwrap();
        let root = sessions
            .iter()
            .find(|s| s.conversation_id == "root-1")
            .unwrap();
        let child = sessions
            .iter()
            .find(|s| s.conversation_id == "sub-1")
            .unwrap();
        assert!(!root.is_subagent());
        assert_eq!(root.root_id(), "root-1");
        assert_eq!(root.completed_seq, 1);
        assert!(child.is_subagent());
        assert_eq!(child.root_id(), "root-1");
        assert_eq!(child.parent(), Some("root-1"));
        assert_eq!(child.completed_seq, 0);

        // 即使历史数据里 subagent 带有 completed_seq，Observer 也跳过不发通知
        let mut observer = Observer::with_path(cursor).unwrap();
        let mut sub_with_seq = child.clone();
        sub_with_seq.completed_seq = 1;
        let mut emitted = Vec::new();
        observer
            .observe(&[sub_with_seq.clone()], |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        sub_with_seq.completed_seq = 2;
        observer
            .observe(&[sub_with_seq], |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert!(emitted.is_empty());
    }

    #[test]
    fn stop_while_waiting_for_background_tasks_stays_busy_until_fully_idle() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("antigravity.json");
        let cursor = dir.path().join("antigravity-cursor.json");
        let mut observer = Observer::with_path(cursor.clone()).unwrap();
        let mut emitted = Vec::new();

        let hook = |event: &str, reason: Option<&str>, fully_idle: Option<bool>| -> HookPayload {
            let mut value = serde_json::json!({
                "conversationId": "bg-1",
                "cwd": "/tmp/work",
                "hookEventName": event,
                "modelName": "gemini-pro",
                "terminationReason": reason,
                "continuationActive": false
            });
            if let Some(idle) = fully_idle {
                value["fullyIdle"] = serde_json::json!(idle);
            }
            serde_json::from_value(value).unwrap()
        };

        apply_hook(
            &path,
            Some(&cursor),
            hook("PreInvocation", None, None),
            10,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        observer
            .observe(&sessions, |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert!(emitted.is_empty());

        // 后台 shell 命令未结束时先退出对话：fullyIdle = false，应保持运行中且不产生未读
        apply_hook(
            &path,
            Some(&cursor),
            hook("Stop", Some("NO_TOOL_CALL"), Some(false)),
            11,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Busy);
        assert_eq!(sessions[0].completed_seq, 0);
        observer
            .observe(&sessions, |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert!(emitted.is_empty());

        // 后台命令完成唤醒后真正结束：fullyIdle = true，标为空闲并只记 1 次未读
        apply_hook(
            &path,
            Some(&cursor),
            hook("PreInvocation", None, None),
            12,
            None,
            None,
        )
        .unwrap();
        apply_hook(
            &path,
            Some(&cursor),
            hook("Stop", Some("NO_TOOL_CALL"), Some(true)),
            13,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Idle);
        assert_eq!(sessions[0].completed_seq, 1);
        observer
            .observe(&sessions, |_, _, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted, vec!["agy:bg-1:10:1"]);

        // 出错即使 fullyIdle = false 也应标为失败并提醒
        apply_hook(
            &path,
            Some(&cursor),
            hook("Stop", Some("ERROR"), Some(false)),
            14,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Failed);
        assert_eq!(sessions[0].completed_seq, 2);

        // 用户主动取消即使 fullyIdle = false 也不应卡在运行中
        apply_hook(
            &path,
            Some(&cursor),
            hook("PreInvocation", None, None),
            15,
            None,
            None,
        )
        .unwrap();
        apply_hook(
            &path,
            Some(&cursor),
            hook("Stop", Some("USER_CANCELED"), Some(false)),
            16,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Idle);
    }

    #[test]
    fn ask_question_marks_waiting_notifies_once_and_recovers_on_post_tool() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("antigravity.json");
        let cursor = dir.path().join("antigravity-cursor.json");
        // 验证旧格式水位文件 `[started_at, completed_seq]` 可平滑加载
        fs::write(&cursor, r#"{"q1":[10,0]}"#).unwrap();
        let mut observer = Observer::with_path(cursor.clone()).unwrap();
        let mut emitted = Vec::new();

        let tool_hook = |event: &str, tool: Option<&str>| -> HookPayload {
            let mut value = serde_json::json!({
                "conversationId": "q1",
                "cwd": "/tmp/work",
                "hookEventName": event,
                "modelName": "gemini-pro"
            });
            if let Some(name) = tool {
                value["toolCall"] = serde_json::json!({ "id": "call_1", "name": name });
            }
            serde_json::from_value(value).unwrap()
        };

        // 非 ask_question 的 PreToolUse 保持运行中
        apply_hook(
            &path,
            Some(&cursor),
            tool_hook("PreToolUse", Some("run_command")),
            10,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Busy);
        assert_eq!(sessions[0].waiting_seq, 0);

        // ask_question 的 PreToolUse 切为 Waiting，优先级最高，并产生 1 条等待提醒
        apply_hook(
            &path,
            Some(&cursor),
            tool_hook("PreToolUse", Some("ask_question")),
            11,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Waiting);
        assert_eq!(sessions[0].priority(), 0);
        assert_eq!(sessions[0].waiting_seq, 1);

        observer
            .observe(&sessions, |_, waiting, id| {
                emitted.push((waiting, id.to_owned()));
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted, vec![(true, "agy-wait:q1:10:1".to_owned())]);

        // 持续等待期间不重复提醒
        observer
            .observe(&sessions, |_, waiting, id| {
                emitted.push((waiting, id.to_owned()));
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted.len(), 1);

        // 用户回答触发 PostToolUse，恢复运行中
        apply_hook(
            &path,
            Some(&cursor),
            tool_hook("PostToolUse", Some("ask_question")),
            12,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Busy);

        // 若用户在两次轮询之间已快速回答，跳过过期的等待提醒，只推进水位
        apply_hook(
            &path,
            Some(&cursor),
            tool_hook("PreToolUse", Some("ask_question")),
            13,
            None,
            None,
        )
        .unwrap();
        apply_hook(
            &path,
            Some(&cursor),
            tool_hook("PostToolUse", Some("ask_question")),
            14,
            None,
            None,
        )
        .unwrap();
        let sessions = query_path(&path, |_, _| true).unwrap();
        assert_eq!(sessions[0].status, AntigravityState::Busy);
        assert_eq!(sessions[0].waiting_seq, 2);
        observer
            .observe(&sessions, |_, waiting, id| {
                emitted.push((waiting, id.to_owned()));
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted.len(), 1);
    }

    #[test]
    fn zombie_and_dead_proc_states_are_not_alive() {
        let zombie = "1946445 (agy) Z 1 1946445 1945767 0 -1 4227332 56001 13431 29 0 241 98 23 6 20 0 1 0 932205945 0 0";
        let (state, ppid, comm, starttime) = parse_proc_stat(zombie).unwrap();
        assert_eq!(
            (state, ppid, comm.as_str(), starttime),
            ('Z', 1, "agy", 932205945)
        );
        assert!(!is_alive_state(state));
        assert!(!is_alive_state('X'));
        assert!(!is_alive_state('x'));
        assert!(is_alive_state('S'));
        assert!(is_alive_state('R'));
    }
}
