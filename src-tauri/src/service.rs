//! The HTTP server remains the only owner of the library and AgentService.
//! A file-local Unix socket advertises readiness without exposing a control API.
use serde::Deserialize;
use std::{
    env, fs,
    io::{self, Read},
    os::unix::{net::UnixStream, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::Duration,
};

#[derive(Deserialize, Clone, Debug)]
pub struct Status {
    protocol: u8,
    pub pid: u32,
    pub port: u16,
    pub active: u32,
    pub library: String,
    pub fixed_library: bool,
    pub completed: u64,
    pub failed: u64,
    #[serde(default)]
    pub tools: std::collections::BTreeMap<String, Option<String>>,
}

impl Status {
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }
}

pub fn root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
}

pub fn status() -> io::Result<Status> {
    let socket = UnixStream::connect(".agent-wiki/desktop.sock")?;
    socket.set_read_timeout(Some(Duration::from_secs(2)))?;
    let state: Status = serde_json::from_reader(socket.take(65536))?;
    if state.protocol != 1 || state.port == 0 {
        return Err(io::Error::other("请重启 Web 服务以更新版本。"));
    }
    Ok(state)
}

// Finder doesn't inherit terminal PATH. Retain explicitly configured paths,
// supplement them with absolute paths found during packaging and common bins.
fn search_path() -> io::Result<std::ffi::OsString> {
    let mut paths = vec![root().join(".venv/bin")];
    let home = PathBuf::from(env::var_os("HOME").unwrap_or_default());
    for dir in env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .chain(env::split_paths(env!("WIKI_TOOL_PATH")))
        .chain([
            home.join(".local/bin"),
            home.join(".bun/bin"),
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            "/usr/bin".into(),
            "/bin".into(),
        ])
    {
        if dir.is_absolute() && !paths.contains(&dir) {
            paths.push(dir);
        }
    }
    env::join_paths(paths).map_err(io::Error::other)
}

pub struct Service {
    pub initial: Status,
    // Keeping stdin open owns the child. Dropping it signals graceful shutdown.
    pub child: Option<Child>,
}

pub fn connect() -> io::Result<Service> {
    match status() {
        Ok(initial) => {
            return Ok(Service {
                initial,
                child: None,
            })
        }
        Err(err)
            if matches!(
                err.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
            ) => {}
        Err(err) => return Err(err),
    }
    let root = root();
    let python = root.join(".venv/bin/python");
    if !python.is_file() || !root.join("web/dist/index.html").is_file() {
        return Err(io::Error::other(
            "找不到 Python 环境或前端产物。请在原仓库运行 make desktop。",
        ));
    }
    let folder = root.join(".agent-wiki");
    fs::create_dir_all(&folder)?;
    let log = fs::File::create(folder.join("desktop.log"))?;
    let mut child = Command::new(python)
        .args(["-m", "backend.server", "--desktop-child"])
        .current_dir(root)
        .env("PATH", search_path()?)
        .env(
            "AGENTIC_WIKI_WEB_PORT",
            env::var("AGENTIC_WIKI_WEB_PORT").unwrap_or_else(|_| env!("WIKI_BUILD_PORT").into()),
        )
        .process_group(0)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(log)
        .spawn()?;
    for _ in 0..150 {
        if let Ok(initial) = status() {
            let owned = initial.pid == child.id();
            if !owned {
                // A concurrent Web launch won the server lock.
                child.stdin.take();
                thread::spawn(move || child.wait());
                return Ok(Service {
                    initial,
                    child: None,
                });
            }
            return Ok(Service {
                initial,
                child: Some(child),
            });
        }
        if child.try_wait()?.is_some() {
            return Err(io::Error::other("Web 服务启动失败。请检查端口占用及 .agent-wiki/desktop.log，旧版 Web 服务请先重启。"));
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err(io::Error::other(
        "等待 Web 服务就绪超时，请检查 .agent-wiki/desktop.log。",
    ))
}
