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
    pub cwd: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    pub status: AntigravityState,
    pub started_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub completed_seq: u64,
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
struct HookPayload {
    conversation_id: String,
    cwd: PathBuf,
    hook_event_name: String,
    #[serde(default)]
    model_name: Option<String>,
    #[serde(default)]
    termination_reason: Option<String>,
    #[serde(default)]
    continuation_active: bool,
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

/// 解析 `/proc/<pid>/stat` 返回 `(ppid, comm, starttime)`。
fn proc_stat(pid: u32) -> Option<(u32, String, u64)> {
    let content = fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let open = content.find('(')?;
    let close = content.rfind(')')?;
    let comm = content[open + 1..close].to_owned();
    let rest: Vec<&str> = content.get(close + 2..)?.split_whitespace().collect();
    // rest[0] = state, rest[1] = ppid, rest[19] = starttime (0-indexed after comm)
    let ppid = rest.get(1)?.parse().ok()?;
    let starttime = rest.get(19)?.parse().ok()?;
    Some((ppid, comm, starttime))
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
            let Some((ppid, comm, starttime)) = proc_stat(pid) else {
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
        return proc_stat(pid).is_some_and(|(_, _, actual)| actual == expected);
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
    let now = now_secs();
    let (pid, pid_starttime) = detect_host_process();
    apply_hook(&path, payload, now, pid, pid_starttime)
}

fn apply_hook(
    path: &Path,
    payload: HookPayload,
    now: u64,
    pid: Option<u32>,
    pid_starttime: Option<u64>,
) -> Result<()> {
    with_lock(path, || {
        let mut data = load_data(path)?;
        // 清理已退出且超过 5 分钟的过期记录，避免文件无限增长。
        data.sessions.retain(|_, session| {
            let dead = session
                .pid
                .is_some_and(|pid| !is_process_alive(pid, session.pid_starttime));
            !dead || now.saturating_sub(session.updated_at) < 300
        });
        let entry = data
            .sessions
            .entry(payload.conversation_id.clone())
            .or_insert_with(|| Session {
                conversation_id: payload.conversation_id.clone(),
                cwd: payload.cwd.clone(),
                model_name: payload.model_name.clone(),
                status: AntigravityState::Idle,
                started_at: now,
                updated_at: now,
                completed_seq: 0,
                pid,
                pid_starttime,
            });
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
            "PreInvocation" | "PreToolUse" | "PostToolUse" | "PostInvocation" => {
                entry.status = AntigravityState::Busy;
            }
            "Stop" => {
                entry.status = if payload.termination_reason.as_deref() == Some("ERROR") {
                    AntigravityState::Failed
                } else {
                    AntigravityState::Idle
                };
                if !payload.continuation_active {
                    entry.completed_seq += 1;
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
    previous: BTreeMap<String, (u64, u64)>,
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

    /// 首次发现会话时建立基线，不把历史轮次通知为新完成。
    /// 逐个处理新增序号并在每条成功持久化后推进水位，保存失败时保留已成功进度。
    pub fn observe(
        &mut self,
        sessions: &[Session],
        mut emit: impl FnMut(&Session, &str) -> Result<()>,
    ) -> Result<()> {
        let present: HashSet<_> = sessions
            .iter()
            .map(|session| session.conversation_id.as_str())
            .collect();
        let before_len = self.previous.len();
        self.previous.retain(|id, _| present.contains(id.as_str()));
        let mut dirty = self.previous.len() != before_len;
        let mut pending_err = None;
        for session in sessions {
            let entry = (session.started_at, session.completed_seq);
            match self.previous.get(&session.conversation_id).copied() {
                Some((started_at, before_seq))
                    if started_at == session.started_at && session.completed_seq > before_seq =>
                {
                    for seq in (before_seq + 1)..=session.completed_seq {
                        let event_id = format!(
                            "agy:{}:{}:{seq}",
                            session.conversation_id, session.started_at
                        );
                        if let Err(error) = emit(session, &event_id) {
                            pending_err = Some(error);
                            break;
                        }
                        self.previous
                            .insert(session.conversation_id.clone(), (session.started_at, seq));
                        dirty = true;
                    }
                    if pending_err.is_some() {
                        break;
                    }
                }
                Some((started_at, before_seq))
                    if started_at == session.started_at && before_seq == session.completed_seq => {}
                _ => {
                    self.previous.insert(session.conversation_id.clone(), entry);
                    dirty = true;
                }
            }
        }
        if dirty {
            self.save()?;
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

        apply_hook(
            &path,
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
    }

    #[test]
    fn observer_establishes_baseline_persists_cursor_and_emits_every_new_seq() {
        let dir = tempfile::tempdir().unwrap();
        let cursor = dir.path().join("cursor.json");
        let mut observer = Observer::with_path(cursor.clone()).unwrap();
        let mut s = Session {
            conversation_id: "c1".into(),
            cwd: "/tmp/work".into(),
            model_name: None,
            status: AntigravityState::Idle,
            started_at: 1,
            updated_at: 1,
            completed_seq: 3,
            pid: None,
            pid_starttime: None,
        };
        let mut emitted = Vec::new();
        observer
            .observe(&[s.clone()], |_, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert!(emitted.is_empty(), "首次发现应只建立基线");

        // 模拟后台重启期间连续完成 2 轮（3 -> 5）
        s.completed_seq = 5;
        let mut restarted = Observer::with_path(cursor.clone()).unwrap();
        restarted
            .observe(&[s.clone()], |_, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(emitted, vec!["agy:c1:1:4", "agy:c1:1:5"]);

        // 连续增长 5 -> 7 时，若第 7 条失败，应保留第 6 条进度，下次仅重试第 7 条
        s.completed_seq = 7;
        let err = restarted.observe(&[s.clone()], |_, id| {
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
            .observe(&[s], |_, id| {
                emitted.push(id.to_owned());
                Ok(())
            })
            .unwrap();
        assert_eq!(
            emitted,
            vec!["agy:c1:1:4", "agy:c1:1:5", "agy:c1:1:6", "agy:c1:1:7"]
        );
    }
}
