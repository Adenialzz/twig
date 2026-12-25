mod support;

use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicUsize, Ordering},
};
use tempfile::TempDir;

static NEXT: AtomicUsize = AtomicUsize::new(0);

struct Fixture {
    _temp: TempDir,
    repo: PathBuf,
    root: PathBuf,
    bin: PathBuf,
    tmux: String,
    socket: String,
}

impl Fixture {
    fn new() -> Self {
        let temp = tempfile::tempdir().unwrap();
        let repo = temp.path().join("repo with ' spaces");
        let root = temp.path().join("work trees");
        let bin = temp.path().join("bin");
        fs::create_dir(&repo).unwrap();
        fs::create_dir(&bin).unwrap();
        let output = Command::new("sh")
            .args(["-c", "command -v tmux"])
            .output()
            .unwrap();
        assert!(output.status.success(), "集成测试需要安装 tmux");
        let tmux = String::from_utf8(output.stdout).unwrap().trim().to_owned();
        let socket = format!(
            "twig-test-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let wrapper = bin.join("tmux");
        fs::write(&wrapper, format!("#!/bin/sh\nif [ \"$TWIG_FAIL_TMUX\" = 1 ] && [ \"$1\" = new-window ]; then echo injected-failure >&2; exit 71; fi\nexec '{}' -L '{}' -f /dev/null \"$@\"\n", tmux.replace('\'', "'\\''"), socket)).unwrap();
        fs::set_permissions(&wrapper, fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(
            bin.join("codex"),
            "#!/bin/sh\nprintf '%s\\n' '{\"status\":\"stopped\"}'\n",
        )
        .unwrap();
        fs::set_permissions(bin.join("codex"), fs::Permissions::from_mode(0o755)).unwrap();
        fs::write(bin.join("claude"), "#!/bin/sh\nprintf '[]\\n'\n").unwrap();
        fs::set_permissions(bin.join("claude"), fs::Permissions::from_mode(0o755)).unwrap();
        let f = Self {
            _temp: temp,
            repo,
            root,
            bin,
            tmux,
            socket,
        };
        f.git(&["init", "-b", "main"]);
        f.git(&["config", "user.email", "test@example.invalid"]);
        f.git(&["config", "user.name", "Twig Test"]);
        f.git(&["config", "commit.gpgsign", "false"]);
        f.git(&["commit", "--allow-empty", "-m", "initial"]);
        f.ok(&[
            "add",
            "local",
            "--path",
            f.repo.to_str().unwrap(),
            "--root",
            f.root.to_str().unwrap(),
        ]);
        f
    }
    fn command(&self, cwd: &Path) -> Command {
        self.command_with_registry(cwd, &self.registry_path())
    }
    fn command_with_registry(&self, cwd: &Path, registry: &Path) -> Command {
        let mut c = Command::new(env!("CARGO_BIN_EXE_twig"));
        c.arg("--config").arg(registry);
        c.current_dir(cwd)
            .env(
                "PATH",
                format!("{}:{}", self.bin.display(), std::env::var("PATH").unwrap()),
            )
            .env("SHELL", "/bin/sh")
            .env_remove("TMUX")
            .env_remove("TMUX_PANE");
        c
    }
    fn run(&self, args: &[&str]) -> Output {
        self.command(&self.repo).args(args).output().unwrap()
    }
    fn registry_path(&self) -> PathBuf {
        self._temp.path().join("user-config/config.toml")
    }
    fn registered(&self, args: &[&str]) -> Output {
        self.command(self._temp.path()).args(args).output().unwrap()
    }
    fn ok(&self, args: &[&str]) -> String {
        success(self.run(args))
    }
    fn fail(&self, args: &[&str], expected: &str) {
        let out = self.run(args);
        assert!(!out.status.success(), "应拒绝：{args:?}");
        assert!(
            String::from_utf8_lossy(&out.stderr).contains(expected),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    }
    fn git(&self, args: &[&str]) -> String {
        success(
            Command::new("git")
                .current_dir(&self.repo)
                .args(args)
                .output()
                .unwrap(),
        )
    }
    fn mux(&self, args: &[&str]) -> String {
        success(
            Command::new(&self.tmux)
                .args(["-L", &self.socket])
                .args(args)
                .output()
                .unwrap(),
        )
    }
    fn session(&self) -> String {
        let v: serde_json::Value = serde_json::from_slice(
            &fs::read(support::project_dir(&self.repo, &self.registry_path()).join("config.json"))
                .unwrap(),
        )
        .unwrap();
        v["session"].as_str().unwrap().to_owned()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        support::daemon::stop_under(self._temp.path());
        let _ = Command::new(&self.tmux)
            .args(["-L", &self.socket, "kill-server"])
            .output();
    }
}

fn success(out: Output) -> String {
    assert!(
        out.status.success(),
        "stdout={}\nstderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8(out.stdout).unwrap()
}

#[test]
fn startup_mixed_modes_keep_process_output_and_close_shell() {
    let f = Fixture::new();
    fs::create_dir(f.repo.join(".twig")).unwrap();
    let literal = "quote ' $(touch unwanted) ;";
    let layout = serde_json::json!({"tmux": {"panes": [
        {"mode": "shell", "focus": true},
        {"split": "right", "mode": "process", "command": ["/bin/echo", literal]},
        {"split": "down", "mode": "process", "command": ["/usr/bin/false"]},
        {"split": "down", "mode": "process", "command": ["/bin/sleep", "60"]}
    ]}});
    fs::write(
        f.repo.join(".twig/config.toml"),
        toml::to_string(&layout).unwrap(),
    )
    .unwrap();
    f.ok(&["new", "local", "--no-fetch", "mixed", "--no-open"]);
    let target = format!("{}:mixed", f.session());
    let output = f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"]);
    let panes: Vec<_> = output.lines().collect();
    assert_eq!(panes.len(), 4);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while f
        .mux(&[
            "display-message",
            "-p",
            "-t",
            panes[3],
            "#{pane_current_command}",
        ])
        .trim()
        != "sleep"
    {
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    f.mux(&["send-keys", "-t", panes[3], "C-c"]);
    for pane in &panes[1..] {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        while f
            .mux(&["display-message", "-p", "-t", pane, "#{pane_dead}"])
            .trim()
            != "1"
        {
            assert!(std::time::Instant::now() < deadline);
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
    }
    assert_eq!(
        f.mux(&[
            "display-message",
            "-p",
            "-t",
            panes[1],
            "#{pane_dead_status}"
        ])
        .trim(),
        "0"
    );
    assert_eq!(
        f.mux(&[
            "display-message",
            "-p",
            "-t",
            panes[2],
            "#{pane_dead_status}"
        ])
        .trim(),
        "1"
    );
    assert!(
        f.mux(&["capture-pane", "-p", "-S", "-", "-t", panes[1]])
            .contains(literal)
    );
    assert!(!f.root.join("mixed/unwanted").exists());
    f.mux(&[
        "send-keys",
        "-t",
        panes[0],
        "-l",
        "printf ready > shell-ready",
    ]);
    f.mux(&["send-keys", "-t", panes[0], "Enter"]);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while fs::read_to_string(f.root.join("mixed/shell-ready"))
        .ok()
        .as_deref()
        != Some("ready")
    {
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    f.mux(&["send-keys", "-t", panes[0], "C-d"]);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    while f
        .mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"])
        .lines()
        .count()
        != 3
    {
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(
        f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"])
            .lines()
            .collect::<Vec<_>>(),
        panes[1..]
    );
    f.fail(
        &["new", "local", "--no-fetch", "mixed", "--no-open"],
        "已存在",
    );
    assert_eq!(
        f.mux(&["list-panes", "-t", &target, "-F", "#{pane_dead}"])
            .lines()
            .collect::<Vec<_>>(),
        vec!["1", "1", "1"]
    );
}

#[test]
fn startup_commands_return_to_shell_and_ctrl_d_closes_panes() {
    let f = Fixture::new();
    fs::create_dir(f.repo.join(".twig")).unwrap();
    let script = f.repo.join("start 'command.sh");
    fs::write(&script, "#!/bin/sh\nprintf '%s' \"$1\" > received\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    f.git(&["add", "start 'command.sh"]);
    f.git(&["commit", "-m", "startup script"]);
    let literal = "quote ' backslash \\ $(touch unwanted) ;\nsecond line";
    let layout = serde_json::json!({"tmux": {"panes": [
        {"command": ["./start 'command.sh", literal]},
        {"split": "right", "command": ["/usr/bin/false"]},
        {"split": "down", "command": ["/bin/sleep", "60"]}
    ]}});
    fs::write(
        f.repo.join(".twig/config.toml"),
        toml::to_string(&layout).unwrap(),
    )
    .unwrap();
    // Shell 初始化不读取真实用户 dotfiles。
    f.mux(&[
        "set-environment",
        "-g",
        "HOME",
        f._temp.path().to_str().unwrap(),
    ]);
    for (task, shell) in [
        ("sh", "/bin/sh"),
        ("bash", "/bin/bash"),
        ("zsh", "/bin/zsh"),
    ] {
        f.mux(&["set-option", "-t", &f.session(), "default-shell", shell]);
        f.ok(&["new", "local", "--no-fetch", task, "--no-open"]);
        let target = format!("{}:{task}", f.session());
        let output = f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"]);
        let panes: Vec<_> = output.lines().collect();
        assert_eq!(panes.len(), 3);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while fs::read_to_string(f.root.join(task).join("received"))
            .ok()
            .as_deref()
            != Some(literal)
            || f.mux(&[
                "display-message",
                "-p",
                "-t",
                panes[2],
                "#{pane_current_command}",
            ])
            .trim()
                != "sleep"
        {
            assert!(
                std::time::Instant::now() < deadline,
                "{shell} 的启动命令未按预期执行"
            );
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!f.root.join(task).join("unwanted").exists());
        f.mux(&["send-keys", "-t", panes[2], "C-c"]);
        for (index, pane) in panes.iter().enumerate() {
            f.mux(&[
                "send-keys",
                "-t",
                pane,
                "-l",
                &format!(
                    r"stty -opost; printf '\r\n12345\nMARK\r\n'; stty opost; printf 'ready' > after-{index}"
                ),
            ]);
            f.mux(&["send-keys", "-t", pane, "Enter"]);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while fs::read_to_string(f.root.join(task).join(format!("after-{index}")))
                .ok()
                .as_deref()
                != Some("ready")
            {
                assert!(
                    std::time::Instant::now() < deadline,
                    "{shell} 在命令结束后未接受输入"
                );
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            // 关闭 PTY 输出转换后，单独的 LF 应保留上一行的光标列。
            let screen = f.mux(&["capture-pane", "-p", "-S", "-", "-t", pane]);
            assert!(
                screen.contains("12345\n     MARK\n"),
                "{shell} Pane {index} 换行后列位置错误：{screen:?}"
            );
        }
        // 所有 Pane 验证完成后再依次 Ctrl-D 关闭，避免中途布局变化触发 SIGWINCH 重绘覆盖输出。
        for pane in &panes {
            f.mux(&["send-keys", "-t", pane, "C-d"]);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            while f
                .mux(&["list-panes", "-a", "-F", "#{pane_id}"])
                .lines()
                .any(|id| id == *pane)
            {
                assert!(std::time::Instant::now() < deadline, "Ctrl-D 未关闭 Pane");
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
    }
}

#[test]
fn startup_shells_inherit_global_options_and_honor_session_overrides() {
    let f = Fixture::new();
    // 使用隔离的登录配置，以真正出现的提示符作为 Shell 就绪信号。
    for profile in [".profile", ".bash_profile"] {
        fs::write(
            f._temp.path().join(profile),
            "sleep 0.2\nPS1='TWIG_SHELL_READY> '\n",
        )
        .unwrap();
    }
    f.mux(&[
        "set-environment",
        "-g",
        "HOME",
        f._temp.path().to_str().unwrap(),
    ]);
    fs::create_dir(f.repo.join(".twig")).unwrap();
    fs::write(
        f.repo.join(".twig/config.toml"),
        "[tmux]\npanes = [{}, {split = 'right'}]",
    )
    .unwrap();
    f.mux(&["set-option", "-g", "default-shell", "/bin/sh"]);
    for (task, shell) in [("inherited", "/bin/sh"), ("override", "/bin/bash")] {
        if task == "override" {
            f.mux(&["set-option", "-t", &f.session(), "default-shell", shell]);
        }
        f.ok(&["new", "local", "--no-fetch", task, "--no-open"]);
        let panes = f.mux(&[
            "list-panes",
            "-t",
            &format!("{}:{task}", f.session()),
            "-F",
            "#{pane_id}",
        ]);
        assert_eq!(panes.lines().count(), 2);
        for (index, pane) in panes.lines().enumerate() {
            let command = f.mux(&["display-message", "-p", "-t", pane, "#{pane_start_command}"]);
            assert!(command.contains(shell), "Shell 启动命令错误：{command}");
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            loop {
                let screen = f.mux(&["capture-pane", "-p", "-t", pane]);
                if screen.contains("TWIG_SHELL_READY>") {
                    break;
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "{task}/{pane} Shell 未就绪：{screen}"
                );
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            let marker = format!("shell-ready-{index}");
            f.mux(&[
                "send-keys",
                "-t",
                pane,
                "-l",
                &format!("printf 'ready' > {marker}"),
            ]);
            f.mux(&["send-keys", "-t", pane, "Enter"]);
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
            let path = f.root.join(task).join(marker);
            while fs::read_to_string(&path).ok().as_deref() != Some("ready") {
                assert!(
                    std::time::Instant::now() < deadline,
                    "{task}/{pane} Shell 未执行输入的命令，状态：{}，画面：{}",
                    f.mux(&[
                        "display-message",
                        "-p",
                        "-t",
                        pane,
                        "#{pane_pid} #{pane_dead} #{pane_current_command}"
                    ]),
                    f.mux(&["capture-pane", "-p", "-t", pane])
                );
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            assert_eq!(
                f.mux(&["display-message", "-p", "-t", pane, "#{pane_dead}"])
                    .trim(),
                "0"
            );
        }
    }
}

#[test]
fn startup_layout_precedence_commands_and_reopen() {
    let f = Fixture::new();
    let global = fs::read_to_string(f.registry_path()).unwrap();
    fs::write(
        f.registry_path(),
        format!(
            "[tmux]\npanes = [{{}}, {{ split = 'right', percent = 35, focus = true }}]\n{global}"
        ),
    )
    .unwrap();
    success(f.registered(&["new", "local", "--no-fetch", "global", "--no-open"]));
    let target = format!("{}:global", f.session());
    assert_eq!(
        f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"])
            .lines()
            .count(),
        2
    );
    assert_eq!(
        f.mux(&[
            "list-panes",
            "-t",
            &format!("{}:main", f.session()),
            "-F",
            "#{pane_id}"
        ])
        .lines()
        .count(),
        1
    );
    // 取消登记和重新登记不能丢失用户启动配置。
    f.ok(&["rm", "local"]);
    let saved: toml::Value =
        toml::from_str(&fs::read_to_string(f.registry_path()).unwrap()).unwrap();
    assert_eq!(saved["tmux"]["panes"].as_array().unwrap().len(), 2);
    f.ok(&["add", "local", "--path", f.repo.to_str().unwrap()]);
    fs::create_dir(f.repo.join(".twig")).unwrap();
    let local = f.repo.join(".twig/config.toml");
    fs::write(&local, "[tmux]\npanes = [{ command = ['/bin/echo', 'literal $(touch unwanted) ;'], focus = true }, { split = 'down', percent = 30 }]\n").unwrap();
    success(f.registered(&["new", "local", "--no-fetch", "configured", "--no-open"]));
    let target = format!("{}:configured", f.session());
    let panes = f.mux(&[
        "list-panes",
        "-t",
        &target,
        "-F",
        "#{pane_id}\t#{pane_active}\t#{pane_start_path}",
    ]);
    let first = panes.lines().next().unwrap().split('\t').next().unwrap();
    assert!(panes.lines().next().unwrap().contains("\t1\t"));
    assert!(
        panes
            .lines()
            .all(|line| line.ends_with(f.root.join("configured").to_str().unwrap()))
    );
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let output = f.mux(&["capture-pane", "-p", "-S", "-", "-t", first]);
        if output
            .lines()
            .any(|line| line.trim() == "literal $(touch unwanted) ;")
        {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "未看到命令输出：{output}"
        );
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert_eq!(
        f.mux(&["display-message", "-p", "-t", first, "#{pane_dead}"])
            .trim(),
        "0"
    );
    assert!(!f.root.join("configured/unwanted").exists());
    fs::write(&local, "[tmux]\npanes = []\n").unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "configured", "--no-open"],
        "已存在",
    );
    assert_eq!(
        f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"])
            .lines()
            .count(),
        2
    );
    f.ok(&["stop", "local", "configured", "-y"]);
    f.fail(&["open", "local", "configured"], "工作台需要交互式终端");
    assert_eq!(
        f.mux(&["list-panes", "-t", &target, "-F", "#{pane_id}"])
            .lines()
            .count(),
        1
    );
    fs::write(&local, "# 未定义 tmux，继承用户配置\n").unwrap();
    f.ok(&["new", "local", "--no-fetch", "fallback", "--no-open"]);
    assert_eq!(
        f.mux(&[
            "list-panes",
            "-t",
            &format!("{}:fallback", f.session()),
            "-F",
            "#{pane_id}"
        ])
        .lines()
        .count(),
        2
    );
}

#[test]
fn startup_rejects_invalid_configuration_without_creating_window() {
    let f = Fixture::new();
    fs::create_dir(f.repo.join(".twig")).unwrap();
    for (index, text) in [
        "[tmux]\npanes = [{command = []}]",
        "[tmux]\npanes = [{}, {split = 'right', percent = 0}]",
        "[tmux]\npanes = [{focus = true}, {split = 'down', focus = true}]",
        "[tmux]\npanes = [{unknown = true}]",
        "[tmux]\npanes = [{mode = 'process'}]",
        "[tmux]\npanes = [{mode = 'unknown'}]",
    ]
    .into_iter()
    .enumerate()
    {
        fs::write(f.repo.join(".twig/config.toml"), text).unwrap();
        if index == 0 {
            f.fail(
                &["new", "local", "--no-fetch", "invalid", "--no-open"],
                "配置",
            );
        } else {
            f.fail(&["open", "local", "invalid"], "配置");
        }
        assert!(
            !f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_name}"])
                .lines()
                .any(|n| n == "invalid")
        );
    }
    fs::write(
        f.repo.join(".twig/config.toml"),
        "[tmux]\npanes = [{command = ['/usr/bin/false']}]",
    )
    .unwrap();
    f.fail(&["open", "local", "invalid"], "工作台需要交互式终端");
}

#[test]
fn startup_partial_failure_keeps_window_and_does_not_run_commands() {
    let f = Fixture::new();
    fs::create_dir(f.repo.join(".twig")).unwrap();
    let mut panes = vec!["{command = ['/usr/bin/touch', 'must-not-run']}"; 1];
    panes.extend(std::iter::repeat_n("{split = 'down'}", 30));
    fs::write(
        f.repo.join(".twig/config.toml"),
        format!("[tmux]\npanes = [{}]", panes.join(",")),
    )
    .unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "partial", "--no-open"],
        "初始化失败",
    );
    assert!(!f.root.join("partial/must-not-run").exists());
    f.fail(
        &["new", "local", "--no-fetch", "partial", "--no-open"],
        "已存在",
    );
    f.fail(&["open", "local", "partial"], "初始化未完成");
    fs::write(f.repo.join(".twig/config.toml"), "[tmux]\npanes = []").unwrap();
    f.ok(&["stop", "local", "partial", "-y"]);
    f.fail(&["open", "local", "partial"], "工作台需要交互式终端");
}

#[test]
fn duplicate_new_preserves_state_branches_windows_and_usage() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "auth", "--no-open"]);
    let state_path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    for stopped in [false, true] {
        if stopped {
            f.ok(&["stop", "local", "auth", "-y"]);
        }
        let state = fs::read(&state_path).unwrap();
        let registry = fs::read(f.registry_path()).unwrap();
        let refs = f.git(&["show-ref"]);
        let windows = f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"]);
        for args in [
            vec!["new", "local", "--no-fetch", "auth"],
            vec![
                "new",
                "local",
                "--no-fetch",
                "auth",
                "--no-open",
                "--base",
                "absent",
            ],
            vec![
                "new",
                "local",
                "auth",
                "--no-open",
                "--expected-branch",
                "invalid",
            ],
        ] {
            f.fail(&args, "已存在");
            assert_eq!(fs::read(&state_path).unwrap(), state);
            assert_eq!(fs::read(f.registry_path()).unwrap(), registry);
            assert_eq!(f.git(&["show-ref"]), refs);
            assert_eq!(
                f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"]),
                windows
            );
        }
    }
}

#[test]
fn lifecycle_and_recovery() {
    let f = Fixture::new();
    f.ok(&["add", "local", "--path", f.repo.to_str().unwrap()]);
    f.ok(&["new", "local", "--no-fetch", "--no-open", "auth"]);
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "auth"],
        "已存在",
    );
    f.ok(&["new", "local", "--no-fetch", "--no-open", "search"]);
    assert_eq!(
        f.git(&["worktree", "list", "--porcelain"])
            .matches("worktree ")
            .count(),
        3
    );
    assert_eq!(
        f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"])
            .lines()
            .count(),
        3
    );
    success(
        f.command(&f.root.join("auth"))
            .args(["ls", "local"])
            .output()
            .unwrap(),
    );
    f.ok(&["stop", "local", "auth", "-y"]);
    assert!(f.root.join("auth").is_dir());
    assert!(f.ok(&["ls", "local"]).contains("Closed"));
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "auth"],
        "已存在",
    );
    // open 的非交互工作台会失败，但必须已经重建窗口。
    f.ok(&["stop", "local", "auth", "-y"]);
    let _ = f.run(&["open", "local", "auth"]);
    assert!(
        f.mux(&["list-windows", "-t", &f.session(), "-F", "#{@twig-feature}"])
            .lines()
            .any(|line| line == "auth")
    );
    f.ok(&["stop", "local", "auth", "-y"]);
    f.ok(&["rm", "local", "auth", "-y"]);
    f.ok(&["rm", "local", "auth", "-y"]);
    assert!(!f.root.join("auth").exists());
    assert!(f.root.join("search").is_dir());
    f.mux(&["kill-server"]);
    assert!(f.ok(&["ls", "local"]).contains("Closed"));
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "search"],
        "已存在",
    );
}

#[test]
fn refuses_dirty_unmerged_and_busy_removal() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "auth"]);
    let path = f.root.join("auth");
    fs::write(path.join("notes"), "unsaved").unwrap();
    f.fail(&["rm", "local", "auth", "-y"], "未提交");
    success(
        Command::new("git")
            .current_dir(&path)
            .args(["add", "notes"])
            .output()
            .unwrap(),
    );
    success(
        Command::new("git")
            .current_dir(&path)
            .args(["commit", "-m", "work"])
            .output()
            .unwrap(),
    );
    f.fail(&["rm", "local", "auth", "-y"], "尚未合并");
    let target = format!("{}:auth", f.session());
    f.mux(&["send-keys", "-t", &target, "sleep 60", "Enter"]);
    std::thread::sleep(std::time::Duration::from_millis(150));
    f.fail(&["rm", "local", "auth", "--keep-branch", "-y"], "活动进程");
    f.ok(&["stop", "local", "auth", "-y"]);
    f.ok(&["rm", "local", "auth", "--keep-branch", "-y"]);
    assert!(f.git(&["branch", "--list", "auth"]).contains("auth"));
}

#[test]
fn detects_conflicts_and_preserves_partial_creation() {
    let f = Fixture::new();
    f.git(&["branch", "existing"]);
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "existing"],
        "分支已存在",
    );
    fs::create_dir(f.root.join("occupied")).unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "occupied"],
        "路径已存在",
    );
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "../escape"],
        "名称须",
    );
    let mut command = f.command(&f.repo);
    command.env("TWIG_FAIL_TMUX", "1");
    let out = command
        .args(["new", "local", "--no-fetch", "--no-open", "partial"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(f.root.join("partial").is_dir());
    support::daemon::stop_under(f._temp.path());
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "partial"],
        "已存在",
    );
    f.fail(&["open", "local", "partial"], "工作台需要交互式终端");
    assert_eq!(
        f.git(&["worktree", "list", "--porcelain"])
            .matches("worktree ")
            .count(),
        2
    );
    // 手动切换分支后拒绝删除。
    success(
        Command::new("git")
            .current_dir(f.root.join("partial"))
            .args(["switch", "-c", "other"])
            .output()
            .unwrap(),
    );
    f.fail(&["rm", "local", "partial", "-y"], "分支已改变");
    assert!(f.ok(&["ls", "local"]).contains("Mismatch"));
}

#[test]
fn open_allows_changed_branch_without_relaxing_delete_protection() {
    for change in ["switch", "rename", "detach"] {
        let f = Fixture::new();
        f.ok(&["new", "local", "task", "--no-fetch", "--no-open"]);
        let path = f.root.join("task");
        let state_path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
        let state = fs::read(&state_path).unwrap();
        let args = match change {
            "switch" => vec!["switch", "-c", "other"],
            "rename" => vec!["branch", "-m", "other"],
            "detach" => vec!["switch", "--detach"],
            _ => unreachable!(),
        };
        success(
            Command::new("git")
                .current_dir(&path)
                .args(args)
                .output()
                .unwrap(),
        );
        let head = f.git(&["-C", path.to_str().unwrap(), "rev-parse", "HEAD"]);
        // 已有窗口与缺失窗口都经过归属校验，最终到达非交互终端检查。
        for rebuild in [false, true] {
            if rebuild {
                f.ok(&["stop", "local", "task", "-y"]);
            }
            let output = f.run(&["open", "local", "task"]);
            let error = String::from_utf8_lossy(&output.stderr);
            assert!(!output.status.success());
            assert!(error.contains("需要交互式终端"), "{change}: {error}");
            assert!(error.contains("允许进入"), "{change}: {error}");
            assert!(f.ok(&["ls", "local"]).contains("Open"));
            f.fail(
                &["rm", "local", "task", "-y", "--keep-branch"],
                "分支已改变",
            );
            assert!(path.join(".git").exists());
            assert_eq!(fs::read(&state_path).unwrap(), state);
            assert_eq!(
                f.git(&["-C", path.to_str().unwrap(), "rev-parse", "HEAD"]),
                head
            );
        }
    }
}

#[test]
fn ignored_files_and_missing_directory_are_protected() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "ignored"]);
    fs::OpenOptions::new()
        .append(true)
        .open(f.repo.join(".git/info/exclude"))
        .unwrap()
        .write_all(b"cache/\n")
        .unwrap();
    fs::create_dir(f.root.join("ignored/cache")).unwrap();
    fs::write(f.root.join("ignored/cache/file"), "data").unwrap();
    f.fail(&["rm", "local", "ignored", "-y"], "被忽略");
    f.ok(&["new", "local", "--no-fetch", "--no-open", "lost"]);
    f.ok(&["stop", "local", "lost", "-y"]);
    fs::remove_dir_all(f.root.join("lost")).unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "lost"],
        "已存在",
    );
    f.git(&["worktree", "prune"]);
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "lost"],
        "已存在",
    );
    assert!(!f.root.join("lost").exists());
}

#[test]
fn merged_branch_cleanup_and_confirmation() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "done"]);
    success(
        Command::new("git")
            .current_dir(f.root.join("done"))
            .args(["commit", "--allow-empty", "-m", "done"])
            .output()
            .unwrap(),
    );
    f.git(&["merge", "--ff-only", "done"]);
    f.ok(&["stop", "local", "done", "-y"]);
    f.fail(&["rm", "local", "done"], "已取消");
    f.ok(&["rm", "local", "done", "-y"]);
    assert!(f.git(&["branch", "--list", "done"]).trim().is_empty());
}

#[test]
fn numeric_names_renamed_windows_and_background_jobs() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "0"]);
    let windows = f.mux(&[
        "list-windows",
        "-t",
        &f.session(),
        "-F",
        "#{window_id}\t#{window_name}\t#{@twig-feature}",
    ]);
    let id = windows
        .lines()
        .find(|l| l.ends_with("\t0\t0"))
        .unwrap()
        .split('\t')
        .next()
        .unwrap();
    f.mux(&["rename-window", "-t", id, "renamed"]);
    f.fail(&["new", "local", "--no-fetch", "--no-open", "0"], "已存在");
    assert_eq!(
        f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"])
            .lines()
            .count(),
        2
    );
    f.mux(&["send-keys", "-t", id, "sleep 60 &", "Enter"]);
    std::thread::sleep(std::time::Duration::from_millis(150));
    f.fail(&["rm", "local", "0", "-y"], "活动进程");
    f.ok(&["stop", "local", "0", "-y"]);
    f.ok(&["rm", "local", "0", "-y"]);
}

#[test]
fn upstream_and_foreign_window_protection() {
    let f = Fixture::new();
    f.git(&["branch", "upstream"]);
    f.ok(&["new", "local", "--no-fetch", "--no-open", "unpushed"]);
    f.git(&["branch", "--set-upstream-to=upstream", "unpushed"]);
    success(
        Command::new("git")
            .current_dir(f.root.join("unpushed"))
            .args(["commit", "--allow-empty", "-m", "unpushed"])
            .output()
            .unwrap(),
    );
    f.git(&["merge", "--ff-only", "unpushed"]);
    f.fail(&["rm", "local", "unpushed", "-y"], "未推送提交");
    f.mux(&["new-window", "-d", "-t", &f.session(), "-n", "foreign"]);
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "foreign"],
        "同名非 twig",
    );
    // prepare 在创建资源前发现外来窗口，不能留下半成品 Worktree。
    assert!(!f.root.join("foreign").exists());
    f.mux(&[
        "rename-window",
        "-t",
        &format!("{}:foreign", f.session()),
        "personal",
    ]);
    f.ok(&["new", "local", "--no-fetch", "--no-open", "foreign"]);
    f.fail(&["open", "local", "foreign"], "工作台需要交互式终端");
}

#[test]
fn rechecks_files_after_confirmation_prompt() {
    use std::io::{Read, Write};
    use std::process::Stdio;
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "race"]);
    f.ok(&["stop", "local", "race", "-y"]);
    fs::OpenOptions::new()
        .append(true)
        .open(f.repo.join(".git/info/exclude"))
        .unwrap()
        .write_all(b"late-file\n")
        .unwrap();
    let mut child = f
        .command(&f.repo)
        .args(["rm", "local", "race"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut prompt = Vec::new();
    let mut byte = [0];
    while !prompt.ends_with(b"[y/N] ") {
        assert_eq!(child.stdout.as_mut().unwrap().read(&mut byte).unwrap(), 1);
        prompt.push(byte[0]);
    }
    fs::write(f.root.join("race/late-file"), "save me").unwrap();
    child.stdin.take().unwrap().write_all(b"y\n").unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(!out.status.success());
    assert!(f.root.join("race/late-file").exists());
}

#[test]
fn new_and_open_inside_tmux_keep_the_outer_client_in_its_session() {
    use std::process::Stdio;
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "auth", "--no-open"]);
    f.mux(&["new-session", "-d", "-s", "driver", "-x", "140", "-y", "36"]);
    let mut client = Command::new(&f.tmux)
        .args(["-L", &f.socket, "-C", "attach-session", "-t", "driver"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let wait_screen = |needle: &str| {
        for _ in 0..200 {
            if f.mux(&["capture-pane", "-p", "-t", "driver:"])
                .contains(needle)
            {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        panic!(
            "未看到 {needle}: {}",
            f.mux(&["capture-pane", "-p", "-t", "driver:"])
        );
    };
    for (i, action) in [
        "open local auth",
        "new local fresh --no-fetch",
        "open local fresh",
    ]
    .iter()
    .enumerate()
    {
        let command = format!(
            "'{}' --config '{}' {action}; printf 'RETURN_{i}_%s\\n' DONE",
            env!("CARGO_BIN_EXE_twig").replace('\'', "'\\''"),
            f.registry_path().to_str().unwrap().replace('\'', "'\\''")
        );
        f.mux(&["send-keys", "-t", "driver:", &command, "Enter"]);
        wait_screen(" · 全局 Agent ");
        let sessions = f.mux(&["list-clients", "-F", "#{session_name}"]);
        assert!(sessions.lines().any(|session| session == "driver"));
        assert!(sessions.lines().any(|session| session == f.session()));
        assert!(
            !support::project_dir(&f.repo, &f.registry_path())
                .join("lock")
                .exists()
        );
        f.mux(&["send-keys", "-t", "driver:", "C-w", "d"]);
        wait_screen("任务 / ");
        f.mux(&["send-keys", "-t", "driver:", "q"]);
        wait_screen(&format!("RETURN_{i}_DONE"));
    }
    f.ok(&["new", "local", "--no-fetch", "background", "--no-open"]);
    assert_eq!(
        f.mux(&["list-clients", "-F", "#{session_name}"]).trim(),
        "driver"
    );
    drop(client.stdin.take());
    client.wait().unwrap();
}

#[test]
fn new_preserves_environment_when_workbench_requires_a_terminal() {
    let f = Fixture::new();
    f.fail(
        &["new", "local", "--no-fetch", "auth"],
        "工作台需要交互式终端",
    );
    assert!(f.root.join("auth/.git").exists());
    assert!(
        !support::project_dir(&f.repo, &f.registry_path())
            .join("lock")
            .exists()
    );
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "auth"],
        "已存在",
    );
    assert!(f.ok(&["ls", "local"]).contains("Open"));
}

#[test]
fn slash_task_names_and_legacy_branches() {
    let f = Fixture::new();
    for name in ["feat/login", "fix/bug"] {
        f.ok(&["new", "local", "--no-fetch", "--no-open", name]);
        f.fail(&["new", "local", "--no-fetch", "--no-open", name], "已存在");
        let state: serde_json::Value = serde_json::from_slice(
            &fs::read(support::project_dir(&f.repo, &f.registry_path()).join("state.json"))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(state[name]["branch"], name);
        assert_eq!(
            state[name]["path"],
            f.root.join(name).canonicalize().unwrap().to_str().unwrap()
        );
        assert!(
            f.mux(&["list-windows", "-t", &f.session(), "-F", "#{@twig-feature}"])
                .lines()
                .any(|line| line == name)
        );
        f.ok(&["stop", "local", name, "-y"]);
        let _ = f.run(&["open", "local", name]);
        f.ok(&["stop", "local", name, "-y"]);
        f.ok(&["rm", "local", name, "-y"]);
        assert!(!f.root.join(name).exists());
        assert!(f.git(&["branch", "--list", name]).is_empty());
    }
    f.ok(&["new", "local", "--no-fetch", "--no-open", "legacy"]);
    f.git(&["branch", "-m", "legacy", "feature/legacy"]);
    let path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    let mut state: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    state["legacy"]["branch"] = "feature/legacy".into();
    fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "legacy"],
        "已存在",
    );
    assert!(f.ok(&["ls", "local"]).contains("feature/legacy"));
    f.ok(&["stop", "local", "legacy", "-y"]);
    f.ok(&["rm", "local", "legacy", "-y"]);
}

#[test]
fn slash_tasks_reject_unsafe_paths_before_recording() {
    use std::os::unix::fs::symlink;
    let f = Fixture::new();
    for name in [
        "../escape",
        "/absolute",
        "feat/../escape",
        "feat//login",
        "feat/",
        "feat/.hidden",
    ] {
        f.fail(&["new", "local", "--no-fetch", "--no-open", name], "名称须");
    }
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "HEAD"],
        "not a valid branch",
    );
    symlink(f._temp.path(), f.root.join("escape")).unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "escape/task"],
        "不是普通目录",
    );
    fs::create_dir_all(f.root.join("nested/.git")).unwrap();
    f.fail(
        &["new", "local", "--no-fetch", "--no-open", "nested/task"],
        "已有仓库",
    );
    assert!(
        !support::project_dir(&f.repo, &f.registry_path())
            .join("state.json")
            .exists()
    );
    assert!(!f._temp.path().join("task").exists());
}

#[test]
fn delete_ignored_is_explicit_and_still_protects_other_files() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "--no-open", "cache-task"]);
    let path = f.root.join("cache-task");
    fs::OpenOptions::new()
        .append(true)
        .open(f.repo.join(".git/info/exclude"))
        .unwrap()
        .write_all(b"cache/\n")
        .unwrap();
    fs::create_dir(path.join("cache")).unwrap();
    fs::write(path.join("cache/data"), "ignored data").unwrap();
    f.fail(&["rm", "local", "cache-task", "-y"], "被忽略");
    fs::write(path.join("unsaved"), "save me").unwrap();
    f.fail(
        &["rm", "local", "cache-task", "--delete-ignored", "-y"],
        "未提交",
    );
    success(
        Command::new("git")
            .current_dir(&path)
            .args(["add", "unsaved"])
            .output()
            .unwrap(),
    );
    f.fail(
        &["rm", "local", "cache-task", "--delete-ignored", "-y"],
        "未提交",
    );
    success(
        Command::new("git")
            .current_dir(&path)
            .args(["reset", "HEAD", "--", "unsaved"])
            .output()
            .unwrap(),
    );
    fs::remove_file(path.join("unsaved")).unwrap();
    f.fail(
        &[
            "rm",
            "local",
            "cache-task",
            "--delete-ignored",
            "--expected-ignored",
            "[]",
            "-y",
        ],
        "清单已变化",
    );
    assert!(path.join("cache/data").exists());
    f.ok(&["rm", "local", "cache-task", "--delete-ignored", "-y"]);
    assert!(!path.exists());
}

#[test]
fn global_state_shares_worktrees_and_isolates_data_roots_and_clones() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "shared", "--no-open"]);
    let dir = support::project_dir(&f.repo, &f.registry_path());
    assert!(dir.join("state.json").is_file());
    assert!(!f.repo.join(".git/twig").exists());
    assert!(
        success(
            f.command(&f.root.join("shared"))
                .args(["ls", "local"])
                .output()
                .unwrap()
        )
        .contains("shared")
    );
    // 同目录的不同登记表仍共用项目状态；命令始终通过登记别名定位。
    let sibling = f.registry_path().with_file_name("other.toml");
    fs::copy(f.registry_path(), &sibling).unwrap();
    assert!(
        success(
            f.command_with_registry(&f.repo, &sibling)
                .args(["ls", "local"])
                .output()
                .unwrap()
        )
        .contains("shared")
    );
    assert!(sibling.exists());
    // 切换数据根目录后不能看见原状态。
    let isolated = f._temp.path().join("isolated/config.toml");
    fs::create_dir_all(isolated.parent().unwrap()).unwrap();
    fs::copy(f.registry_path(), &isolated).unwrap();
    let out = f
        .command_with_registry(&f.repo, &isolated)
        .args(["ls", "local"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("请先执行 twig add"));
    assert!(dir.join("state.json").is_file());
    let clone = f._temp.path().join("clone");
    f.git(&["clone", f.repo.to_str().unwrap(), clone.to_str().unwrap()]);
    success(
        f.command(&clone)
            .args(["add", "clone", "--path", clone.to_str().unwrap()])
            .output()
            .unwrap(),
    );
    let clone_dir = support::project_dir(&clone, &f.registry_path());
    assert_ne!(dir, clone_dir);
    assert!(!success(f.command(&clone).args(["ls", "clone"]).output().unwrap()).contains("shared"));
    // 即使误放了另一个仓库的配置，也必须拒绝使用。
    fs::copy(dir.join("config.json"), clone_dir.join("config.json")).unwrap();
    let out = f.command(&clone).args(["ls", "clone"]).output().unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("仓库归属不一致"));
}

#[test]
fn default_global_storage_ignores_and_preserves_old_files() {
    let f = Fixture::new();
    let home = f._temp.path().join("home");
    let old = f.repo.join(".git/twig");
    fs::create_dir(&old).unwrap();
    fs::write(old.join("config.json"), "invalid old config").unwrap();
    fs::write(old.join("state.json"), "invalid old state").unwrap();
    let mut c = Command::new(env!("CARGO_BIN_EXE_twig"));
    c.current_dir(&f.repo)
        .env("HOME", &home)
        .env(
            "PATH",
            format!("{}:{}", f.bin.display(), std::env::var("PATH").unwrap()),
        )
        .env("SHELL", "/bin/sh")
        .env_remove("TMUX")
        .env_remove("TMUX_PANE");
    success(
        c.args(["add", "default", "--path", f.repo.to_str().unwrap()])
            .output()
            .unwrap(),
    );
    let registry = home.join(".twig/config.toml");
    assert!(registry.is_file());
    assert!(
        support::project_dir(&f.repo, &registry)
            .join("config.json")
            .is_file()
    );
    assert_eq!(
        fs::read_to_string(old.join("config.json")).unwrap(),
        "invalid old config"
    );
    assert_eq!(
        fs::read_to_string(old.join("state.json")).unwrap(),
        "invalid old state"
    );
}

#[test]
fn global_commands_ignore_cwd_and_project_removal_preserves_resources() {
    let f = Fixture::new();
    success(f.registered(&["new", "local", "--no-fetch", "auth", "--no-open"]));
    assert!(success(f.registered(&["ls"])).contains("local"));
    assert!(success(f.registered(&["ls", "local"])).contains("auth"));
    let state_path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    let before = fs::read(&state_path).unwrap();
    let registry = fs::read(f.registry_path()).unwrap();
    for args in [
        vec!["new", "local"],
        vec!["open", "local"],
        vec!["stop", "local"],
        vec!["rm"],
        vec!["rm", "local", "--keep-branch"],
        vec!["rm", "local", "--delete-ignored"],
        vec!["rm", "local", "--target", "main"],
        vec!["init"],
        vec!["config", "list"],
        vec!["clone", "local"],
        vec!["--repo", "local", "ls"],
    ] {
        assert!(!f.registered(&args).status.success(), "应拒绝 {args:?}");
        assert_eq!(fs::read(f.registry_path()).unwrap(), registry);
    }
    success(f.registered(&["rm", "local"]));
    assert!(success(f.registered(&["ls"])).is_empty());
    assert!(f.root.join("auth/.git").exists());
    assert_eq!(fs::read(&state_path).unwrap(), before);
    assert!(
        f.mux(&["list-sessions", "-F", "#{session_name}"])
            .contains(&f.session())
    );
    assert!(!f.registered(&["ls", "local"]).status.success());
    success(f.registered(&["add", "renamed", "--path", f.repo.to_str().unwrap()]));
    assert!(success(f.registered(&["ls", "renamed"])).contains("auth"));
}

#[test]
fn add_reuses_alias_and_rejects_conflicts_without_overwriting() {
    let f = Fixture::new();
    f.ok(&["new", "local", "--no-fetch", "auth", "--no-open"]);
    let before = fs::read(f.registry_path()).unwrap();
    success(f.registered(&[
        "add",
        "another",
        "--path",
        f.root.join("auth").to_str().unwrap(),
    ]));
    assert_eq!(fs::read(f.registry_path()).unwrap(), before);
    let other = f._temp.path().join("other");
    f.git(&["clone", f.repo.to_str().unwrap(), other.to_str().unwrap()]);
    let out = f.registered(&["add", "local", "--path", other.to_str().unwrap()]);
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("已指向其他路径"));
    assert!(
        !support::project_dir(&other, &f.registry_path())
            .join("config.json")
            .exists()
    );
    assert_eq!(fs::read(f.registry_path()).unwrap(), before);
    f.fail(
        &["add", "bad name", "--path", other.to_str().unwrap()],
        "名称须",
    );
    f.fail(
        &["add", "missing", "--path", "/twig-nonexistent-test-path"],
        "仓库目录不存在",
    );
    f.fail(
        &[
            "add",
            "local",
            "--path",
            f.repo.to_str().unwrap(),
            "--base",
            "missing",
        ],
        "项目已初始化",
    );
    assert_eq!(fs::read(f.registry_path()).unwrap(), before);
    fs::write(f.registry_path(), "invalid {").unwrap();
    assert!(
        !f.registered(&["add", "other", "--path", other.to_str().unwrap()])
            .status
            .success()
    );
    assert!(!f.registered(&["rm", "local"]).status.success());
    assert_eq!(fs::read_to_string(f.registry_path()).unwrap(), "invalid {");
}

#[test]
fn add_resolves_relative_paths_and_can_retry_partial_initialization() {
    let f = Fixture::new();
    let other = f._temp.path().join("other");
    f.git(&["clone", f.repo.to_str().unwrap(), other.to_str().unwrap()]);
    let wrapper = f.bin.join("tmux");
    let original = fs::read(&wrapper).unwrap();
    fs::write(&wrapper, "#!/bin/sh\necho injected-failure >&2\nexit 71\n").unwrap();
    let before = fs::read(f.registry_path()).unwrap();
    let out = f
        .command_with_registry(f._temp.path(), Path::new("user-config/config.toml"))
        .args(["add", "other", "--path", "other", "--root", "other-tasks"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let config_path = support::project_dir(&other, &f.registry_path()).join("config.json");
    let saved = fs::read(&config_path).unwrap();
    let config: serde_json::Value = serde_json::from_slice(&saved).unwrap();
    assert_eq!(
        PathBuf::from(config["root"].as_str().unwrap()),
        f._temp.path().join("other-tasks").canonicalize().unwrap()
    );
    assert_eq!(fs::read(f.registry_path()).unwrap(), before);
    fs::write(&wrapper, original).unwrap();
    success(f.registered(&["add", "other", "--path", "other"]));
    assert_eq!(fs::read(&config_path).unwrap(), saved);
    success(f.registered(&["new", "other", "--no-fetch", "task", "--no-open"]));
    assert!(f._temp.path().join("other-tasks/task/.git").exists());
}

#[test]
fn listing_missing_registry_is_readonly_and_requires_no_repository() {
    let f = Fixture::new();
    let registry = f._temp.path().join("missing/config.toml");
    assert!(
        success(
            f.command_with_registry(f._temp.path(), &registry)
                .arg("ls")
                .output()
                .unwrap()
        )
        .is_empty()
    );
    assert!(
        !f.command_with_registry(f._temp.path(), &registry)
            .args(["rm", "unknown"])
            .output()
            .unwrap()
            .status
            .success()
    );
    assert!(!registry.exists());
    assert!(!registry.parent().unwrap().join("projects").exists());
}

#[test]
fn disconnected_submit_and_retry_keep_one_managed_operation() {
    use serde_json::{Value, json};
    use std::io::{BufRead, BufReader, Write};
    use std::os::unix::net::UnixStream;
    let f = Fixture::new();
    support::daemon::ensure(&f.command(&f.repo), &f.registry_path());
    let status: Value = serde_json::from_str(&f.ok(&["daemon", "status"])).unwrap();
    let socket = status["socket"].as_str().unwrap();
    let rpc = |method: &str, params: Value, read: bool| -> Value {
        let mut stream = UnixStream::connect(socket).unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(10)))
            .unwrap();
        writeln!(
            stream,
            "{}",
            json!({"version":status["version"],"id":"client","method":method,"params":params})
        )
        .unwrap();
        if !read {
            return Value::Null;
        }
        let mut line = String::new();
        BufReader::new(stream).read_line(&mut line).unwrap();
        let value: Value = serde_json::from_str(&line).unwrap();
        assert!(value["error"].is_null(), "{value}");
        value["result"].clone()
    };
    let plan = rpc(
        "operation.prepare",
        json!({"Agent":{"command":"Status"}}),
        true,
    );
    let params = json!({"plan":plan["id"],"request":"lost-response","confirmed":true});
    rpc("operation.submit", params.clone(), false);
    let id = rpc("operation.submit", params, true);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let record = rpc("operation.get", json!("lost-response"), true);
        if record["status"] == "succeeded" {
            assert_eq!(record["id"], id);
            assert!(!record["stages"].as_array().unwrap().is_empty());
            break;
        }
        assert!(
            record["status"] == "queued" || record["status"] == "running",
            "{record}"
        );
        assert!(std::time::Instant::now() < deadline);
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    let records = rpc("operation.list", Value::Null, true);
    assert_eq!(records.as_object().unwrap().len(), 1);
    assert_eq!(
        f.git(&["worktree", "list", "--porcelain"])
            .matches("worktree ")
            .count(),
        1
    );
}

#[test]
fn new_fetches_selected_upstream_without_changing_local_base_or_files() {
    let f = Fixture::new();
    let remote = f._temp.path().join("remote.git");
    let writer = f._temp.path().join("writer");
    f.git(&[
        "clone",
        "--bare",
        f.repo.to_str().unwrap(),
        remote.to_str().unwrap(),
    ]);
    f.git(&["clone", remote.to_str().unwrap(), writer.to_str().unwrap()]);
    f.git(&["-C", writer.to_str().unwrap(), "checkout", "-b", "trunk"]);
    fs::write(writer.join("remote-only"), "latest remote").unwrap();
    f.git(&["-C", writer.to_str().unwrap(), "add", "remote-only"]);
    f.git(&[
        "-C",
        writer.to_str().unwrap(),
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "remote update",
    ]);
    f.git(&["-C", writer.to_str().unwrap(), "push", "origin", "trunk"]);
    let remote_commit = f.git(&["-C", writer.to_str().unwrap(), "rev-parse", "HEAD"]);
    f.git(&["remote", "add", "upstream", remote.to_str().unwrap()]);
    // 远端分支名与本地 base 不同，且没有本地远端跟踪引用。
    f.git(&["branch", "release"]);
    f.git(&["config", "branch.release.remote", "upstream"]);
    f.git(&["config", "branch.release.merge", "refs/heads/trunk"]);
    f.git(&["commit", "--allow-empty", "-m", "local only"]);
    fs::write(f.repo.join("unsaved"), "keep me").unwrap();
    let local_head = f.git(&["rev-parse", "HEAD"]);
    let local_base = f.git(&["rev-parse", "release"]);
    success(f.run(&["new", "local", "fresh", "--base", "release", "--no-open"]));
    assert_eq!(f.git(&["rev-parse", "fresh"]), remote_commit);
    assert_eq!(f.git(&["rev-parse", "HEAD"]), local_head);
    assert_eq!(f.git(&["rev-parse", "release"]), local_base);
    assert_eq!(
        fs::read_to_string(f.repo.join("unsaved")).unwrap(),
        "keep me"
    );
    assert!(!f.repo.join("remote-only").exists());
    assert!(f.root.join("fresh/remote-only").exists());
    success(f.run(&["new", "local", "offline", "--no-fetch", "--no-open"]));
    assert_eq!(f.git(&["rev-parse", "offline"]), local_head);
}

#[test]
fn new_fetch_failure_leaves_no_task_record_and_can_retry_offline() {
    let f = Fixture::new();
    let state_path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    let before = fs::read(&state_path).ok();
    for configured in [false, true] {
        if configured {
            f.git(&[
                "remote",
                "add",
                "unavailable",
                f._temp.path().join("missing.git").to_str().unwrap(),
            ]);
            f.git(&["config", "branch.main.remote", "unavailable"]);
            f.git(&["config", "branch.main.merge", "refs/heads/main"]);
        }
        let out = f.run(&["new", "local", "retry", "--no-open"]);
        assert!(!out.status.success());
        assert!(
            String::from_utf8_lossy(&out.stderr).contains(if configured {
                "更新基础分支 main"
            } else {
                "未配置远端 upstream"
            })
        );
        assert_eq!(fs::read(&state_path).ok(), before);
        assert!(!f.root.join("retry").exists());
        assert!(
            f.git(&["for-each-ref", "--format=%(refname)", "refs/heads/retry"])
                .trim()
                .is_empty()
        );
    }
    success(f.run(&["new", "local", "retry", "--no-fetch", "--no-open"]));
    assert!(f.root.join("retry/.git").exists());
}

#[test]
fn open_plan_allows_work_changes_but_preserves_resource_and_delete_guards() {
    use std::io::{BufRead, BufReader};
    use std::os::fd::AsRawFd;
    use std::process::Stdio;
    use std::time::Duration;
    for change in ["files", "main", "directory", "branch", "window", "delete"] {
        let f = Fixture::new();
        f.ok(&["new", "local", "task", "--no-fetch", "--no-open"]);
        let path = f.root.join("task");
        let directory = fs::read_dir(f.registry_path().parent().unwrap().join("operations"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(directory.join("execution.lock"))
            .unwrap();
        assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
        let name = if change == "main" { "main" } else { "task" };
        let mut command = f.command(&f.repo);
        if change == "delete" {
            command.args(["rm", "local", "task", "--yes", "--keep-branch"]);
        } else {
            command.args(["open", "local", name]);
        }
        let mut child = command
            .env("TWIG_OPERATION_PROGRESS", "1")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stderr = child.stderr.take().unwrap();
        let (ready, waiting) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let mut text = String::new();
            for line in BufReader::new(stderr).lines() {
                let line = line.unwrap();
                if line.contains("等待执行锁") {
                    ready.send(()).unwrap();
                }
                text.push_str(&line);
                text.push('\n');
            }
            text
        });
        waiting.recv_timeout(Duration::from_secs(10)).unwrap();
        match change {
            "files" | "main" | "delete" => {
                let cwd = if change == "main" { &f.repo } else { &path };
                fs::write(cwd.join("startup-output"), "created after prepare").unwrap();
                fs::write(cwd.join(".gitignore"), "ignored-output\n").unwrap();
                fs::write(cwd.join("ignored-output"), "ignored startup output").unwrap();
                if change != "delete" {
                    f.git(&["-C", cwd.to_str().unwrap(), "add", ".gitignore"]);
                    f.git(&[
                        "-C",
                        cwd.to_str().unwrap(),
                        "commit",
                        "-m",
                        "work during open",
                    ]);
                }
            }
            "directory" => {
                fs::rename(&path, f.root.join("original-task")).unwrap();
                fs::create_dir(&path).unwrap();
            }
            "branch" => {
                f.git(&["-C", path.to_str().unwrap(), "checkout", "-b", "replaced"]);
            }
            "window" => {
                let windows = f.mux(&["list-windows", "-a", "-F", "#{window_id} #{@twig-feature}"]);
                let window = windows
                    .lines()
                    .find(|line| line.ends_with(" task"))
                    .unwrap()
                    .split_whitespace()
                    .next()
                    .unwrap();
                f.mux(&["kill-window", "-t", window]);
            }
            _ => unreachable!(),
        }
        drop(lock);
        let output = child.wait_with_output().unwrap();
        let error = reader.join().unwrap();
        assert!(!output.status.success());
        if matches!(change, "files" | "main" | "branch") {
            assert!(error.contains("需要交互式终端"), "{change}: {error}");
            if change == "branch" {
                assert!(error.contains("允许进入"), "{error}");
            }
        } else {
            assert!(error.contains("资源已变化"), "{change}: {error}");
            assert!(path.exists());
        }
    }
}

#[test]
fn deletion_rejects_unknown_pane_process_and_does_not_require_ps() {
    let f = Fixture::new();
    f.ok(&["new", "local", "safe", "--no-fetch", "--no-open"]);
    let wrapper = f.bin.join("tmux");
    let original = fs::read_to_string(&wrapper).unwrap();
    let state_path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    let state = fs::read(&state_path).unwrap();
    // 已退出/不可查的 PID 不能被视为没有子进程。
    fs::write(&wrapper, original.replacen("#!/bin/sh\n", "#!/bin/sh\nif [ \"$1\" = list-panes ]; then printf '2147483647\\tsh\\t0\\n'; exit 0; fi\n", 1)).unwrap();
    f.fail(&["rm", "local", "safe", "-y"], "无法确认 Pane 进程");
    assert!(f.root.join("safe").is_dir());
    assert_eq!(fs::read(&state_path).unwrap(), state);
    fs::write(&wrapper, original).unwrap();
    // 进程保护不再依赖全机 ps；真实空闲 Shell 仍能正常删除。
    fs::write(
        f.bin.join("ps"),
        "#!/bin/sh\necho unexpected-ps >&2\nexit 99\n",
    )
    .unwrap();
    fs::set_permissions(f.bin.join("ps"), fs::Permissions::from_mode(0o755)).unwrap();
    f.ok(&["rm", "local", "safe", "-y"]);
    assert!(!f.root.join("safe").exists());
}

#[test]
fn core_execution_uses_client_environment_even_with_daemon_online() {
    let f = Fixture::new();
    let mut backend = f.command(&f.repo);
    backend.env("TWIG_FAIL_TMUX", "1");
    support::daemon::ensure(&backend, &f.registry_path());
    // 后台环境会拒绝 new-window；普通任务仍使用调用进程的环境。
    f.ok(&["new", "local", "standalone", "--no-fetch", "--no-open"]);
    let records: serde_json::Value = serde_json::from_str(&f.ok(&["operation", "ls"])).unwrap();
    assert!(
        records
            .as_object()
            .unwrap()
            .keys()
            .all(|id| id.starts_with("local-"))
    );
    support::daemon::stop_under(f._temp.path());
    f.fail(
        &[
            "new",
            "local",
            "managed",
            "--agent",
            "--no-fetch",
            "--no-open",
        ],
        "后台不可用",
    );
    assert!(!f.root.join("managed").exists());
    assert!(!f.git(&["branch", "--list", "managed"]).contains("managed"));
    f.ok(&["stop", "local", "standalone", "--yes"]);
}

#[test]
fn interrupted_local_record_blocks_writes_and_is_resolvable_without_daemon() {
    let f = Fixture::new();
    f.ok(&["new", "local", "recorded", "--no-fetch", "--no-open"]);
    let records: serde_json::Value = serde_json::from_str(&f.ok(&["operation", "ls"])).unwrap();
    let (id, _) = records
        .as_object()
        .unwrap()
        .iter()
        .find(|(_, record)| record["plan"]["action"]["New"]["name"] == "recorded")
        .unwrap();
    let directory = fs::read_dir(f.registry_path().parent().unwrap().join("operations"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let path = directory.join("operations").join(format!("{id}.json"));
    fs::rename(
        directory
            .join("operations/archive")
            .join(format!("{id}.json")),
        &path,
    )
    .unwrap();
    let mut journal: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    journal["status"] = "running".into();
    fs::write(&path, serde_json::to_vec(&journal).unwrap()).unwrap();
    use std::os::fd::AsRawFd;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(directory.join("execution.lock"))
        .unwrap();
    assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
    let running: serde_json::Value =
        serde_json::from_str(&f.ok(&["operation", "show", id])).unwrap();
    assert_eq!(
        running["status"], "running",
        "活跃持锁操作不能被误判为已中断"
    );
    drop(lock);
    let status: serde_json::Value =
        serde_json::from_str(&f.ok(&["operation", "show", id])).unwrap();
    assert_eq!(status["status"], "needs_inspection");
    f.fail(
        &["new", "local", "blocked", "--no-fetch", "--no-open"],
        "待核对",
    );
    assert!(!f.root.join("blocked").exists());
    f.ok(&["operation", "resolve", id, "--yes"]);
    f.ok(&["new", "local", "allowed", "--no-fetch", "--no-open"]);
    assert!(f.root.join("recorded").is_dir());
    let status: serde_json::Value =
        serde_json::from_str(&f.ok(&["operation", "show", id])).unwrap();
    assert_eq!(status["status"], "resolved");
}

#[test]
fn managed_task_lifecycle_requires_daemon_before_changing_resources() {
    let f = Fixture::new();
    f.ok(&["new", "local", "bound", "--no-fetch", "--no-open"]);
    let path = support::project_dir(&f.repo, &f.registry_path()).join("state.json");
    let mut state: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    state["bound"]["agent_thread"] = "isolated-binding".into();
    fs::write(&path, serde_json::to_vec(&state).unwrap()).unwrap();
    let windows = f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"]);
    for args in [
        vec!["open", "local", "bound"],
        vec!["stop", "local", "bound", "--yes"],
        vec!["rm", "local", "bound", "--yes"],
    ] {
        f.fail(&args, "后台不可用");
        assert_eq!(
            windows,
            f.mux(&["list-windows", "-t", &f.session(), "-F", "#{window_id}"])
        );
        assert!(f.root.join("bound").is_dir());
        assert_eq!(
            state,
            serde_json::from_slice::<serde_json::Value>(&fs::read(&path).unwrap()).unwrap()
        );
    }
}

#[test]
fn crashed_backend_record_can_be_inspected_and_resolved_offline() {
    use std::os::fd::AsRawFd;
    let f = Fixture::new();
    f.ok(&["new", "local", "recorded", "--no-fetch", "--no-open"]);
    let records: serde_json::Value = serde_json::from_str(&f.ok(&["operation", "ls"])).unwrap();
    let completed = records.as_object().unwrap().keys().next().unwrap();
    f.fail(&["operation", "resolve", completed], "只有待核对操作");
    let mut record = records
        .as_object()
        .unwrap()
        .values()
        .find(|record| record["plan"]["action"]["New"]["name"] == "recorded")
        .unwrap()
        .clone();
    support::daemon::ensure(&f.command(&f.repo), &f.registry_path());
    support::daemon::stop_under(f._temp.path());
    let root = fs::read_dir(f.registry_path().parent().unwrap().join("daemon"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    record["id"] = "orphan-agent".into();
    record["request"] = "orphan-request".into();
    record["status"] = "running".into();
    record["plan"]["action"]["New"]["agent"] = true.into();
    let path = root.join("operations/orphan-agent.json");
    fs::write(&path, serde_json::to_vec(&record).unwrap()).unwrap();
    fs::rename(
        root.join("maintenance.lock"),
        root.join("maintenance.saved"),
    )
    .unwrap();
    f.ok(&["operation", "ls"]);
    let unknown: serde_json::Value =
        serde_json::from_str(&f.ok(&["operation", "show", "orphan-agent"])).unwrap();
    assert_eq!(
        unknown["status"], "running",
        "无法确认离线时不能推断进程退出"
    );
    assert!(
        !root.join("maintenance.lock").exists(),
        "只读命令不得创建维护锁"
    );
    fs::rename(
        root.join("maintenance.saved"),
        root.join("maintenance.lock"),
    )
    .unwrap();
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(root.join("instance.lock"))
        .unwrap();
    assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
    f.fail(
        &["operation", "resolve", "orphan-agent", "--yes"],
        "后台不可用",
    );
    let untouched: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        untouched["status"], "running",
        "持锁实例存在时不能回退到离线修改"
    );
    drop(lock);
    let shown: serde_json::Value =
        serde_json::from_str(&f.ok(&["operation", "show", "orphan-agent"])).unwrap();
    assert_eq!(shown["status"], "needs_inspection");
    f.fail(
        &["new", "local", "blocked", "--no-fetch", "--no-open"],
        "待核对",
    );
    // 在线解除不应等待正在运行的其他受管操作持有的执行锁。
    let mut online = record.clone();
    online["id"] = "online-agent".into();
    online["request"] = "online-request".into();
    fs::write(
        root.join("operations/online-agent.json"),
        serde_json::to_vec(&online).unwrap(),
    )
    .unwrap();
    support::daemon::ensure(&f.command(&f.repo), &f.registry_path());
    let execution_root = fs::read_dir(f.registry_path().parent().unwrap().join("operations"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let execution = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(execution_root.join("execution.lock"))
        .unwrap();
    assert_eq!(
        unsafe { libc::flock(execution.as_raw_fd(), libc::LOCK_EX) },
        0
    );
    let output = tempfile::tempfile().unwrap();
    let mut child = f
        .command(&f.repo)
        .args(["operation", "resolve", "online-agent", "--yes"])
        .stdout(output.try_clone().unwrap())
        .stderr(output.try_clone().unwrap())
        .spawn()
        .unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break Some(status);
        }
        if std::time::Instant::now() >= deadline {
            break None;
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    };
    drop(execution);
    if status.is_none() {
        child.wait().unwrap();
    }
    assert!(status.expect("在线 resolve 不得等待执行锁").success());
    support::daemon::stop_under(f._temp.path());
    f.fail(&["operation", "resolve", "unknown-id"], "操作不存在");
    f.fail(&["operation", "resolve", "online-agent"], "只有待核对操作");
    f.ok(&["operation", "resolve", "orphan-agent", "--yes"]);
    f.ok(&["new", "local", "allowed", "--no-fetch", "--no-open"]);
    assert!(f.root.join("recorded").is_dir());
}

#[test]
fn removal_failure_keeps_captured_file_list_and_original_error() {
    let f = Fixture::new();
    fs::write(f.repo.join(".gitignore"), "protected-cache\n").unwrap();
    f.git(&["add", ".gitignore"]);
    f.git(&["commit", "-m", "ignore cache"]);
    f.ok(&["new", "local", "unmerged", "--no-fetch", "--no-open"]);
    let task = f.root.join("unmerged");
    fs::write(task.join("protected-cache"), "preserve").unwrap();
    fs::write(task.join("feature"), "unmerged work").unwrap();
    f.git(&["-C", task.to_str().unwrap(), "add", "feature"]);
    f.git(&["-C", task.to_str().unwrap(), "commit", "-m", "feature"]);
    let result = f.run(&["rm", "local", "unmerged", "--yes", "--delete-ignored"]);
    assert!(!result.status.success());
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(error.contains("protected-cache"), "{error}");
    assert!(error.contains("尚未合并"), "{error}");
    assert!(task.join("protected-cache").is_file());
}

#[test]
fn final_journal_failure_preserves_business_error_and_resources() {
    let f = Fixture::new();
    let directory = fs::read_dir(f.registry_path().parent().unwrap().join("operations"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path()
        .join("operations");
    let wrapper = f.bin.join("tmux");
    let script = fs::read_to_string(&wrapper).unwrap().replace("echo injected-failure", "mv \"$TWIG_TEST_ARCHIVE\" \"$TWIG_TEST_ARCHIVE.saved\"; printf blocked > \"$TWIG_TEST_ARCHIVE\"; echo injected-failure");
    fs::write(wrapper, script).unwrap();
    let result = f
        .command(&f.repo)
        .env("TWIG_TEST_ARCHIVE", directory.join("archive"))
        .env("TWIG_FAIL_TMUX", "1")
        .args(["new", "local", "interrupted", "--no-fetch", "--no-open"])
        .output()
        .unwrap();
    assert!(!result.status.success());
    let error = String::from_utf8_lossy(&result.stderr);
    assert!(error.contains("结果保存失败"), "{error}");
    assert!(error.contains("injected-failure"), "{error}");
    assert!(error.contains("Worktree 已保留"), "{error}");
    assert!(f.root.join("interrupted").is_dir());
    assert!(fs::read_dir(directory).unwrap().any(|entry| {
        entry
            .unwrap()
            .path()
            .extension()
            .is_some_and(|ext| ext == "json")
    }));
}

#[test]
fn opening_existing_windows_does_not_grow_the_operation_journal() {
    let f = Fixture::new();
    f.ok(&["new", "local", "existing", "--no-fetch", "--no-open"]);
    let count = || {
        serde_json::from_str::<serde_json::Value>(&f.ok(&["operation", "ls"]))
            .unwrap()
            .as_object()
            .unwrap()
            .len()
    };
    let before = count();
    for _ in 0..3 {
        f.fail(&["open", "local", "existing"], "需要交互式终端");
    }
    assert_eq!(count(), before);
    f.ok(&["stop", "local", "existing", "--yes"]);
    let before_rebuild = count();
    f.fail(&["open", "local", "existing"], "需要交互式终端");
    assert_eq!(count(), before_rebuild + 1, "重建窗口仍需记录启动过程");
}

#[test]
fn new_initializes_task_state_skill_readonly_cli_and_scheme_a_cleanup() {
    let f = Fixture::new();
    // 配置启动命令，验证首次运行启动命令时即可读到 .twig/state.md 与 Skill 软链接。
    fs::create_dir_all(f.repo.join(".twig")).unwrap();
    fs::write(
        f.repo.join(".twig/config.toml"),
        "[[tmux.panes]]\nmode = \"process\"\ncommand = [\"sh\", \"-c\", \"test -f .twig/state.md && test -f .agents/skills/twig-task/SKILL.md && test -f .claude/skills/twig-task/SKILL.md && touch .startup-saw-state\"]\n",
    )
    .unwrap();
    f.git(&["add", ".twig/config.toml"]);
    f.git(&["commit", "-m", "add startup config"]);

    f.ok(&["new", "local", "--no-fetch", "--no-open", "feat/state-demo"]);
    let wt = f.root.join("feat/state-demo");

    // 启动命令很快就会运行，等片刻确认其首次启动时已看到状态和 Skill。
    let marker = wt.join(".startup-saw-state");
    for _ in 0..40 {
        if marker.exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert!(
        marker.exists(),
        "启动程序首次运行时应已可见 state.md 和 Skill"
    );
    fs::remove_file(&marker).unwrap();

    // 验证状态文件、Skill、相对软链接与干净的 git status。
    let state_out = f.ok(&["state", "local", "feat/state-demo"]);
    assert!(
        state_out.starts_with("---\nstatus: pending\n---"),
        "{state_out}"
    );
    assert!(state_out.contains("# feat/state-demo"), "{state_out}");
    assert_eq!(
        fs::read_link(wt.join(".agents/skills/twig-task")).unwrap(),
        std::path::Path::new("../../.twig/skills/twig-task")
    );
    assert_eq!(
        fs::read_link(wt.join(".claude/skills/twig-task")).unwrap(),
        std::path::Path::new("../../.twig/skills/twig-task")
    );
    let git_status = String::from_utf8(
        Command::new("git")
            .current_dir(&wt)
            .args(["status", "--porcelain"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    assert!(git_status.is_empty(), "git status 应保持干净：{git_status}");

    // 其他 Skill 与 .twig/config.toml 仍可被 Git 正常识别。
    fs::create_dir_all(wt.join(".agents/skills/team-skill")).unwrap();
    fs::write(wt.join(".agents/skills/team-skill/SKILL.md"), "team\n").unwrap();
    let git_status = String::from_utf8(
        Command::new("git")
            .current_dir(&wt)
            .args(["status", "--porcelain", "--untracked-files=all"])
            .output()
            .unwrap()
            .stdout,
    )
    .unwrap();
    assert!(
        git_status.contains(".agents/skills/team-skill/SKILL.md"),
        "其他 Skill 不应被忽略：{git_status}"
    );
    fs::remove_dir_all(wt.join(".agents/skills/team-skill")).unwrap();

    // 编辑 .twig/state.md 后，twig state 只读输出最新内容。
    let updated = "---\nstatus: waiting_user\n---\n\n# 登录修复\n等待用户确认错误码\n";
    fs::write(wt.join(".twig/state.md"), updated).unwrap();
    assert_eq!(f.ok(&["state", "local", "feat/state-demo"]), updated);
    f.fail(&["state", "local", "main"], "主工作目录");

    // 篡改 Skill 文件会阻止默认 rm（必须 --delete-ignored）。
    let original_skill = fs::read_to_string(wt.join(".twig/skills/twig-task/SKILL.md")).unwrap();
    fs::write(wt.join(".twig/skills/twig-task/SKILL.md"), "tampered").unwrap();
    f.fail(&["rm", "local", "feat/state-demo", "-y"], "被忽略");
    fs::write(wt.join(".twig/skills/twig-task/SKILL.md"), &original_skill).unwrap();

    // 新增无关 ignored 文件依然阻止默认 rm。
    fs::OpenOptions::new()
        .append(true)
        .open(f.repo.join(".git/info/exclude"))
        .unwrap()
        .write_all(b".env\n")
        .unwrap();
    fs::write(wt.join(".env"), "TOKEN=1\n").unwrap();
    f.fail(&["rm", "local", "feat/state-demo", "-y"], "被忽略");
    fs::remove_file(wt.join(".env")).unwrap();

    // 方案 A：仅存在已编辑的 .twig/state.md 和原样 Skill/软链接时，默认 rm 放行并在 stderr 提示。
    let output = f.run(&["rm", "local", "feat/state-demo", "-y"]);
    assert!(
        output.status.success(),
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains(".twig/state.md"), "{stderr}");
    assert!(!wt.exists());
}
