use crate::config::Project;
use crate::git::git;
use anyhow::{Context, Result, bail, ensure};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
};

pub const STATE_REL: &str = ".twig/state.md";
pub const SKILL_DIR_REL: &str = ".twig/skills/twig-task";
pub const SKILL_FILE_REL: &str = ".twig/skills/twig-task/SKILL.md";
pub const AGENTS_LINK_REL: &str = ".agents/skills/twig-task";
pub const CLAUDE_LINK_REL: &str = ".claude/skills/twig-task";
pub const SKILL_LINK_TARGET: &str = "../../.twig/skills/twig-task";

pub const SKILL_CONTENT: &str = include_str!("../skills/twig-task/SKILL.md");

const EXCLUDE_RULES: [&str; 4] = [
    "/.twig/state.md",
    "/.twig/skills/twig-task/",
    "/.agents/skills/twig-task",
    "/.claude/skills/twig-task",
];

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Pending,
    InProgress,
    WaitingUser,
    Blocked,
    InReview,
    Done,
}

impl Status {
    pub fn parse(value: &str) -> Option<Self> {
        match value.trim() {
            "pending" => Some(Self::Pending),
            "in_progress" => Some(Self::InProgress),
            "waiting_user" => Some(Self::WaitingUser),
            "blocked" => Some(Self::Blocked),
            "in_review" => Some(Self::InReview),
            "done" => Some(Self::Done),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pending => "未开始",
            Self::InProgress => "进行中",
            Self::WaitingUser => "等待用户",
            Self::Blocked => "受阻",
            Self::InReview => "待验收",
            Self::Done => "已完成",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Summary {
    pub status: Option<Status>,
    pub error: Option<String>,
    pub body: String,
}

pub struct CleanCheck {
    pub has_task_state: bool,
}

pub fn initial_state_content(task_name: &str) -> String {
    format!(
        "---\nstatus: pending\n---\n\n# {task_name}\n\n## 目标与验收标准\n待补充\n\n## 已确认决策\n暂无\n\n## 当前进展\n尚未开始\n\n## 阻塞与待决策\n无\n\n## 下一步\n待明确\n\n## 验证结果\n尚未验证\n"
    )
}

pub fn initialize(project: &Project, cwd: &Path, task_name: &str) -> Result<()> {
    for rel in [
        ".twig",
        ".twig/skills",
        SKILL_DIR_REL,
        ".agents",
        ".agents/skills",
        ".claude",
        ".claude/skills",
    ] {
        ensure_regular_dir(cwd, rel)?;
    }

    let state_path = cwd.join(STATE_REL);
    ensure_absent(&state_path)?;
    let skill_path = cwd.join(SKILL_FILE_REL);
    ensure_absent(&skill_path)?;
    let agents_link = cwd.join(AGENTS_LINK_REL);
    ensure_absent(&agents_link)?;
    let claude_link = cwd.join(CLAUDE_LINK_REL);
    ensure_absent(&claude_link)?;

    write_new_file(&state_path, initial_state_content(task_name).as_bytes())?;
    write_new_file(&skill_path, SKILL_CONTENT.as_bytes())?;
    create_skill_link(&agents_link)?;
    create_skill_link(&claude_link)?;
    ensure_exclude_rules(&project.common)?;
    Ok(())
}

pub fn read_raw(cwd: &Path) -> Result<String> {
    let dir = cwd.join(".twig");
    let dir_meta = fs::symlink_metadata(&dir).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            anyhow::anyhow!(
                "任务尚未创建 {STATE_REL}：{}",
                cwd.join(STATE_REL).display()
            )
        } else {
            anyhow::Error::new(error).context(format!("无法访问 {}", dir.display()))
        }
    })?;
    ensure!(
        !dir_meta.file_type().is_symlink() && dir_meta.is_dir(),
        "{} 必须是普通目录，不能是软链接或文件",
        dir.display()
    );
    let path = cwd.join(STATE_REL);
    let meta = fs::symlink_metadata(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            anyhow::anyhow!("任务尚未创建 {STATE_REL}：{}", path.display())
        } else {
            anyhow::Error::new(error).context(format!("无法访问 {}", path.display()))
        }
    })?;
    ensure!(
        meta.file_type().is_file(),
        "{} 必须是普通文件，不能是软链接或目录",
        path.display()
    );
    fs::read_to_string(&path).with_context(|| format!("读取任务状态失败：{}", path.display()))
}

pub fn read_for_display(cwd: &Path) -> Option<Summary> {
    let dir = cwd.join(".twig");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if !meta.file_type().is_symlink() && meta.is_dir() => {}
        Ok(_) => {
            return Some(Summary {
                status: None,
                error: Some(".twig 必须是普通目录".into()),
                body: String::new(),
            });
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            return Some(Summary {
                status: None,
                error: Some(format!("无法访问 .twig：{error}")),
                body: String::new(),
            });
        }
    }
    let path = cwd.join(STATE_REL);
    match fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_file() => {}
        Ok(_) => {
            return Some(Summary {
                status: None,
                error: Some(".twig/state.md 必须是普通文件".into()),
                body: String::new(),
            });
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
        Err(error) => {
            return Some(Summary {
                status: None,
                error: Some(format!("无法读取 .twig/state.md：{error}")),
                body: String::new(),
            });
        }
    }
    match fs::read_to_string(&path) {
        Ok(raw) => Some(parse(&raw)),
        Err(error) => Some(Summary {
            status: None,
            error: Some(format!("读取 .twig/state.md 失败：{error}")),
            body: String::new(),
        }),
    }
}

pub fn parse(raw: &str) -> Summary {
    let normalized = raw.replace("\r\n", "\n");
    let Some(rest) = normalized.strip_prefix("---\n") else {
        return Summary {
            status: None,
            error: None,
            body: normalized.trim_end_matches('\n').to_owned(),
        };
    };

    let mut frontmatter = Vec::new();
    let mut body_offset = None;
    let mut cursor = 0;
    for line in rest.split_inclusive('\n') {
        let stripped = line.strip_suffix('\n').unwrap_or(line);
        cursor += line.len();
        if stripped == "---" {
            body_offset = Some(cursor);
            break;
        }
        frontmatter.push(stripped);
    }

    let Some(offset) = body_offset else {
        return Summary {
            status: None,
            error: Some("状态头缺少结束分隔符 ---".into()),
            body: normalized.trim_end_matches('\n').to_owned(),
        };
    };

    let body = rest[offset..]
        .trim_start_matches('\n')
        .trim_end_matches('\n')
        .to_owned();

    let mut status_value: Option<String> = None;
    for line in frontmatter {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((key, value)) = trimmed.split_once(':') else {
            return Summary {
                status: None,
                error: Some(format!("状态头格式错误：{trimmed}")),
                body: normalized.trim_end_matches('\n').to_owned(),
            };
        };
        if key.trim() == "status" {
            if status_value.is_some() {
                return Summary {
                    status: None,
                    error: Some("状态头包含重复的 status 字段".into()),
                    body,
                };
            }
            let value = value.trim().trim_matches('"').trim_matches('\'').trim();
            status_value = Some(value.to_owned());
        }
    }

    match status_value.as_deref() {
        None | Some("") => Summary {
            status: None,
            error: None,
            body,
        },
        Some(value) => match Status::parse(value) {
            Some(status) => Summary {
                status: Some(status),
                error: None,
                body,
            },
            None => Summary {
                status: None,
                error: Some(format!("未知阶段：{value}")),
                body,
            },
        },
    }
}

/// 校验 Worktree 是否允许清理：
/// - 未提交与未跟踪文件始终阻止删除；
/// - 未传 `--delete-ignored` 时，仅放行普通文件 `.twig/state.md` 以及原样未改动的 `twig-task` Skill 与软链接，
///   其余被忽略文件（及被修改或替换的 Skill/链接）依然阻止删除。
pub fn check_worktree_clean(worktree: &Path, delete_ignored: bool) -> Result<CleanCheck> {
    let raw = git(
        worktree,
        &[
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=all",
            if delete_ignored {
                "--ignored=no"
            } else {
                "--ignored=matching"
            },
        ],
    )?;

    let mut blocking = Vec::new();
    let mut has_task_state = false;
    let mut fields = raw.split('\0');
    while let Some(entry) = fields.next() {
        if entry.len() < 4 {
            continue;
        }
        let code = &entry[..2];
        let path = &entry[3..];
        let bytes = code.as_bytes();
        if matches!(bytes[0], b'R' | b'C') || matches!(bytes[1], b'R' | b'C') {
            fields.next();
        }
        if code != "!!" {
            blocking.push(format!("{code} {path}"));
            continue;
        }
        if !delete_ignored {
            match classify_managed_ignored(worktree, path) {
                ManagedIgnored::TaskState => has_task_state = true,
                ManagedIgnored::ManagedSkill => {}
                ManagedIgnored::Other => blocking.push(format!("{code} {path}")),
            }
        }
    }

    ensure!(
        blocking.is_empty(),
        "Worktree 有未提交、未跟踪或被忽略的文件；请先保存或手动清理：\n{}",
        blocking.join("\n")
    );
    Ok(CleanCheck { has_task_state })
}

enum ManagedIgnored {
    TaskState,
    ManagedSkill,
    Other,
}

fn classify_managed_ignored(worktree: &Path, rel: &str) -> ManagedIgnored {
    match rel {
        STATE_REL => {
            if is_regular_dir_chain(worktree, &[".twig"])
                && is_regular_file(&worktree.join(STATE_REL))
            {
                ManagedIgnored::TaskState
            } else {
                ManagedIgnored::Other
            }
        }
        ".twig/skills/twig-task/" | SKILL_DIR_REL | SKILL_FILE_REL => {
            if is_unmodified_skill_dir(worktree) {
                ManagedIgnored::ManagedSkill
            } else {
                ManagedIgnored::Other
            }
        }
        AGENTS_LINK_REL => {
            if is_regular_dir_chain(worktree, &[".agents", ".agents/skills"])
                && is_expected_skill_link(&worktree.join(AGENTS_LINK_REL))
            {
                ManagedIgnored::ManagedSkill
            } else {
                ManagedIgnored::Other
            }
        }
        CLAUDE_LINK_REL => {
            if is_regular_dir_chain(worktree, &[".claude", ".claude/skills"])
                && is_expected_skill_link(&worktree.join(CLAUDE_LINK_REL))
            {
                ManagedIgnored::ManagedSkill
            } else {
                ManagedIgnored::Other
            }
        }
        _ => ManagedIgnored::Other,
    }
}

fn is_regular_dir_chain(root: &Path, dirs: &[&str]) -> bool {
    dirs.iter().all(|rel| {
        fs::symlink_metadata(root.join(rel))
            .is_ok_and(|meta| !meta.file_type().is_symlink() && meta.is_dir())
    })
}

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

fn is_unmodified_skill_dir(worktree: &Path) -> bool {
    if !is_regular_dir_chain(worktree, &[".twig", ".twig/skills", SKILL_DIR_REL]) {
        return false;
    }
    let dir = worktree.join(SKILL_DIR_REL);
    let Ok(entries) = fs::read_dir(&dir) else {
        return false;
    };
    let mut names = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else {
            return false;
        };
        names.push(entry.file_name());
    }
    if names.len() != 1 || names[0] != "SKILL.md" {
        return false;
    }
    let skill_file = dir.join("SKILL.md");
    is_regular_file(&skill_file)
        && fs::read(&skill_file).is_ok_and(|bytes| bytes == SKILL_CONTENT.as_bytes())
}

fn is_expected_skill_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink())
        && fs::read_link(path).is_ok_and(|target| target == Path::new(SKILL_LINK_TARGET))
}

fn ensure_regular_dir(cwd: &Path, rel: &str) -> Result<()> {
    let path = cwd.join(rel);
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            ensure!(
                !meta.file_type().is_symlink() && meta.is_dir(),
                "路径冲突，无法初始化任务状态和 Skill（期望普通目录）：{}；保留现场，不覆盖",
                path.display()
            );
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&path).with_context(|| format!("创建目录失败：{}", path.display()))
        }
        Err(error) => Err(error).with_context(|| format!("检查目录失败：{}", path.display())),
    }
}

fn ensure_absent(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(_) => bail!(
            "路径已存在，无法初始化任务状态和 Skill：{}；保留现场，不覆盖",
            path.display()
        ),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).with_context(|| format!("检查路径失败：{}", path.display())),
    }
}

fn write_new_file(path: &Path, content: &[u8]) -> Result<()> {
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .with_context(|| format!("文件已存在或不可创建：{}；保留现场，不覆盖", path.display()))?;
    file.write_all(content)
        .with_context(|| format!("写入文件失败：{}", path.display()))?;
    Ok(())
}

fn create_skill_link(path: &Path) -> Result<()> {
    symlink(SKILL_LINK_TARGET, path).with_context(|| {
        format!(
            "创建 Skill 软链接失败（{} -> {SKILL_LINK_TARGET}）；保留现场，不覆盖",
            path.display()
        )
    })
}

fn ensure_exclude_rules(common_git_dir: &Path) -> Result<()> {
    let exclude = common_git_dir.join("info/exclude");
    fs::create_dir_all(exclude.parent().context("info/exclude 缺少父目录")?)?;
    let previous = match fs::read_to_string(&exclude) {
        Ok(s) => s,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(error) => return Err(error.into()),
    };
    let missing: Vec<&str> = EXCLUDE_RULES
        .iter()
        .copied()
        .filter(|rule| !previous.lines().any(|line| line == *rule))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&exclude)
        .with_context(|| format!("写入 {} 失败", exclude.display()))?;
    if !previous.is_empty() && !previous.ends_with('\n') {
        file.write_all(b"\n")?;
    }
    for rule in missing {
        writeln!(file, "{rule}")?;
    }
    Ok(())
}

/// 仅用于测试中构造临时仓库验证。
#[allow(dead_code)]
pub fn managed_paths(worktree: &Path) -> [PathBuf; 4] {
    [
        worktree.join(STATE_REL),
        worktree.join(SKILL_FILE_REL),
        worktree.join(AGENTS_LINK_REL),
        worktree.join(CLAUDE_LINK_REL),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn git_ok(dir: &Path, args: &[&str]) {
        let output = Command::new("git")
            .current_dir(dir)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo_and_worktree(root: &Path) -> (Project, PathBuf) {
        let main = root.join("main");
        fs::create_dir_all(&main).unwrap();
        git_ok(&main, &["init", "-b", "main"]);
        git_ok(&main, &["config", "user.email", "test@example.com"]);
        git_ok(&main, &["config", "user.name", "Test"]);
        fs::write(main.join("README.md"), "hi\n").unwrap();
        git_ok(&main, &["add", "README.md"]);
        git_ok(&main, &["commit", "-m", "init"]);
        let wt = root.join("wt");
        git_ok(
            &main,
            &["worktree", "add", "-b", "feat/demo", wt.to_str().unwrap()],
        );
        let project = Project {
            common: main.join(".git"),
            dir: root.join("project"),
            registry: root.join("config.toml"),
        };
        (project, wt)
    }

    #[test]
    fn parse_valid_statuses_and_preserves_body() {
        for (raw_status, expected) in [
            ("pending", Status::Pending),
            ("in_progress", Status::InProgress),
            ("waiting_user", Status::WaitingUser),
            ("blocked", Status::Blocked),
            ("in_review", Status::InReview),
            ("done", Status::Done),
        ] {
            let text = format!("---\nstatus: {raw_status}\n---\n\n# 标题\n正文行\n");
            let parsed = parse(&text);
            assert_eq!(parsed.status, Some(expected));
            assert_eq!(parsed.error, None);
            assert_eq!(parsed.body, "# 标题\n正文行");
        }
    }

    #[test]
    fn parse_handles_legacy_markdown_and_malformed_frontmatter() {
        let legacy = "# 任务状态\n\n## 目标\n完成修复\n";
        let parsed = parse(legacy);
        assert_eq!(parsed.status, None);
        assert_eq!(parsed.error, None);
        assert_eq!(parsed.body, "# 任务状态\n\n## 目标\n完成修复");

        let unknown = "---\nstatus: wait_user\n---\n\n正文";
        let parsed = parse(unknown);
        assert_eq!(parsed.status, None);
        assert!(parsed.error.as_deref().unwrap().contains("未知阶段"));
        assert_eq!(parsed.body, "正文");

        let unclosed = "---\nstatus: pending\n# 忘了闭合";
        let parsed = parse(unclosed);
        assert_eq!(parsed.status, None);
        assert!(parsed.error.as_deref().unwrap().contains("缺少结束分隔符"));
        assert!(parsed.body.contains("# 忘了闭合"));
    }

    #[test]
    fn initialize_creates_state_skill_symlinks_and_preserves_existing_skills() {
        let temp = tempfile::tempdir().unwrap();
        let (project, wt) = init_repo_and_worktree(temp.path());
        fs::create_dir_all(wt.join(".agents/skills/other")).unwrap();
        fs::write(wt.join(".agents/skills/other/SKILL.md"), "other\n").unwrap();
        fs::write(project.common.join("info/exclude"), "# existing\n*.tmp\n").unwrap();

        initialize(&project, &wt, "feat/demo").unwrap();

        let state = read_raw(&wt).unwrap();
        assert!(state.starts_with("---\nstatus: pending\n---"));
        assert!(state.contains("# feat/demo"));
        assert_eq!(
            fs::read_to_string(wt.join(SKILL_FILE_REL)).unwrap(),
            SKILL_CONTENT
        );
        assert_eq!(
            fs::read_link(wt.join(AGENTS_LINK_REL)).unwrap(),
            Path::new(SKILL_LINK_TARGET)
        );
        assert_eq!(
            fs::read_link(wt.join(CLAUDE_LINK_REL)).unwrap(),
            Path::new(SKILL_LINK_TARGET)
        );
        assert_eq!(
            wt.join(AGENTS_LINK_REL).canonicalize().unwrap(),
            wt.join(SKILL_DIR_REL).canonicalize().unwrap()
        );
        assert_eq!(
            wt.join(CLAUDE_LINK_REL).canonicalize().unwrap(),
            wt.join(SKILL_DIR_REL).canonicalize().unwrap()
        );
        assert_eq!(
            fs::read_to_string(wt.join(".agents/skills/other/SKILL.md")).unwrap(),
            "other\n"
        );
        let exclude = fs::read_to_string(project.common.join("info/exclude")).unwrap();
        assert!(exclude.contains("*.tmp"));
        for rule in EXCLUDE_RULES {
            assert_eq!(exclude.lines().filter(|line| *line == rule).count(), 1);
        }
    }

    #[test]
    fn initialize_rejects_conflicts_and_external_symlinks_without_overwriting() {
        let temp = tempfile::tempdir().unwrap();
        let (project, wt) = init_repo_and_worktree(temp.path());
        let outside = temp.path().join("outside");
        fs::create_dir_all(&outside).unwrap();

        // 指向外部的 .twig 软链接
        symlink(&outside, wt.join(".twig")).unwrap();
        let err = initialize(&project, &wt, "feat/demo").unwrap_err();
        assert!(format!("{err:#}").contains(".twig"));
        assert!(!outside.join("state.md").exists());
        fs::remove_file(wt.join(".twig")).unwrap();

        // 同名冲突的 .agents/skills/twig-task 普通文件
        fs::create_dir_all(wt.join(".agents/skills")).unwrap();
        fs::write(wt.join(AGENTS_LINK_REL), "custom").unwrap();
        let err = initialize(&project, &wt, "feat/demo").unwrap_err();
        assert!(format!("{err:#}").contains("twig-task"));
        assert_eq!(
            fs::read_to_string(wt.join(AGENTS_LINK_REL)).unwrap(),
            "custom"
        );
        assert!(!wt.join(STATE_REL).exists());
    }

    #[test]
    fn clean_check_allows_task_state_and_unmodified_skill_but_blocks_tampering_or_other_ignored() {
        let temp = tempfile::tempdir().unwrap();
        let (project, wt) = init_repo_and_worktree(temp.path());
        initialize(&project, &wt, "feat/demo").unwrap();

        // 刚初始化的任务：git status 干净，clean_check 直接放行并报告存在 state.md
        assert!(git(&wt, &["status", "--porcelain"]).unwrap().is_empty());
        let report = check_worktree_clean(&wt, false).unwrap();
        assert!(report.has_task_state);

        // 编辑 state.md 后仍然放行（方案 A）
        fs::write(
            wt.join(STATE_REL),
            "---\nstatus: in_review\n---\n\n已完成\n",
        )
        .unwrap();
        assert!(check_worktree_clean(&wt, false).unwrap().has_task_state);

        // 在 twig-task 目录内新增额外文件 -> 拦截
        fs::write(wt.join(SKILL_DIR_REL).join("extra.md"), "user note").unwrap();
        assert!(check_worktree_clean(&wt, false).is_err());
        fs::remove_file(wt.join(SKILL_DIR_REL).join("extra.md")).unwrap();

        // 修改 SKILL.md 内容 -> 拦截
        fs::write(wt.join(SKILL_FILE_REL), "modified").unwrap();
        assert!(check_worktree_clean(&wt, false).is_err());
        fs::write(wt.join(SKILL_FILE_REL), SKILL_CONTENT).unwrap();
        assert!(check_worktree_clean(&wt, false).is_ok());

        // 篡改软链接目标 -> 拦截
        fs::remove_file(wt.join(CLAUDE_LINK_REL)).unwrap();
        symlink("/tmp", wt.join(CLAUDE_LINK_REL)).unwrap();
        assert!(check_worktree_clean(&wt, false).is_err());
        fs::remove_file(wt.join(CLAUDE_LINK_REL)).unwrap();
        symlink(SKILL_LINK_TARGET, wt.join(CLAUDE_LINK_REL)).unwrap();
        assert!(check_worktree_clean(&wt, false).is_ok());

        // 其他 ignored 文件（如 .env）-> 严格拦截
        fs::OpenOptions::new()
            .append(true)
            .open(project.common.join("info/exclude"))
            .unwrap()
            .write_all(b".env\n")
            .unwrap();
        fs::write(wt.join(".env"), "SECRET=1\n").unwrap();
        assert!(check_worktree_clean(&wt, false).is_err());
        // 显式 delete_ignored 才放行
        assert!(check_worktree_clean(&wt, true).is_ok());
    }
}
