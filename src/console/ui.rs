use super::{App, data};
use ratatui::{
    Frame,
    layout::{Alignment, Constraint, Direction, Layout, Rect},
    style::{Color, Modifier, Style},
    text::{Line, Span, Text},
    widgets::{
        Block, Borders, Cell, Clear, List, ListItem, ListState, Paragraph, Row, Table, TableState,
        Wrap,
    },
};
use std::time::{Duration, Instant};
use twig_cli::notification::ClaudeState;

fn safe(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}
fn is_stale(checked: Option<Instant>) -> bool {
    checked.is_some_and(|at| at.elapsed() >= Duration::from_secs(30))
}
fn beijing_time(timestamp: i64) -> String {
    let Some(shifted) = timestamp.checked_add(8 * 60 * 60) else {
        return "时间无效".into();
    };
    let mut date = std::mem::MaybeUninit::<libc::tm>::uninit();
    // gmtime_r 只写入独立输出，不读取或修改进程时区；先偏移到 UTC+8。
    let result = unsafe { libc::gmtime_r(&shifted, date.as_mut_ptr()) };
    if result.is_null() {
        return "时间无效".into();
    }
    // gmtime_r 成功后所有日期字段均已初始化。
    let date = unsafe { date.assume_init() };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
        i64::from(date.tm_year) + 1900,
        date.tm_mon + 1,
        date.tm_mday,
        date.tm_hour,
        date.tm_min,
        date.tm_sec
    )
}
fn block(title: String, focused: bool) -> Block<'static> {
    Block::default()
        .title(title)
        .borders(Borders::ALL)
        .border_style(Style::default().fg(if focused {
            Color::Cyan
        } else {
            Color::DarkGray
        }))
}
// 焦点区用底色标记选中行，非焦点区只保留箭头，键盘落点一眼可辨。
fn highlight(focused: bool) -> Style {
    if focused {
        Style::default()
            .bg(Color::DarkGray)
            .add_modifier(Modifier::BOLD)
    } else {
        Style::default().add_modifier(Modifier::BOLD)
    }
}
fn list(
    frame: &mut Frame,
    area: Rect,
    title: String,
    items: Vec<Line<'static>>,
    selected: Option<usize>,
    focused: bool,
) {
    let widget = List::new(items)
        .block(block(title, focused))
        .highlight_style(highlight(focused))
        .highlight_symbol("› ");
    let mut state = ListState::default().with_selected(selected);
    frame.render_stateful_widget(widget, area, &mut state);
}
/// 按显示宽度截断，超出时以省略号结尾，避免截断后的名称看起来像另一个值。
fn fit(line: Line<'static>, width: usize) -> Line<'static> {
    if line.width() <= width {
        return line;
    }
    let mut used = 0;
    let mut spans = Vec::new();
    for span in line.spans {
        let mut text = String::new();
        for c in span.content.chars() {
            let w = unicode_width::UnicodeWidthChar::width(c).unwrap_or(0);
            if used + w + 1 > width {
                break;
            }
            used += w;
            text.push(c);
        }
        let full = text.len() == span.content.len();
        spans.push(Span::styled(text, span.style));
        if !full {
            break;
        }
    }
    if width > 0 {
        spans.push(Span::raw("…"));
    }
    Line::from(spans)
}
/// 用户目录下的路径缩写为 ~，减少详情折行。
fn tilde(path: &std::path::Path) -> String {
    match dirs::home_dir().and_then(|home| path.strip_prefix(home).ok().map(|p| p.to_owned())) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}
/// 宽度不足 80 列时按焦点单页显示；80～99 列上方并排项目与任务，下方为详情和监控。
fn stacked(area: Rect) -> bool {
    area.width < 80
}
fn panels(area: Rect, app: &App) -> [Rect; 4] {
    let rows = Layout::vertical([
        Constraint::Length(crate::tabs::HEADER_HEIGHT),
        Constraint::Min(6),
        Constraint::Length(if app.searching { 2 } else { 1 }),
    ])
    .split(area);
    let body = rows[1];
    if stacked(area) {
        let parts =
            Layout::vertical([Constraint::Percentage(65), Constraint::Percentage(35)]).split(body);
        return [parts[0], parts[0], parts[0], parts[1]];
    }
    if area.width < 100 {
        let parts = Layout::vertical([
            Constraint::Percentage(35),
            Constraint::Min(0),
            Constraint::Percentage(35),
        ])
        .split(body);
        let top = Layout::horizontal([Constraint::Percentage(30), Constraint::Percentage(70)])
            .split(parts[0]);
        return [top[0], top[1], parts[1], parts[2]];
    }
    let columns =
        Layout::horizontal([Constraint::Percentage(40), Constraint::Percentage(60)]).split(body);
    let left = Layout::vertical([Constraint::Percentage(45), Constraint::Percentage(55)])
        .split(columns[0]);
    let right = Layout::vertical([Constraint::Percentage(45), Constraint::Percentage(55)])
        .split(columns[1]);
    [left[0], right[0], right[1], left[1]]
}

pub fn selection_regions(area: Rect, app: &App) -> Vec<Rect> {
    if area.width < 38 || area.height < 12 {
        return Vec::new();
    }
    if let Some(form) = &app.form {
        return vec![form_area(area, form).inner(ratatui::layout::Margin::new(1, 1))];
    }
    if app.help || app.searching {
        return Vec::new();
    }
    let areas = panels(area, app);
    let mut regions = Vec::new();
    for (index, panel) in areas.into_iter().enumerate() {
        if stacked(area) && index < 3 && index != app.focus {
            continue;
        }
        regions.push(panel);
    }
    let mut regions: Vec<_> = regions
        .into_iter()
        .map(|area| area.inner(ratatui::layout::Margin::new(1, 1)))
        .filter(|area| area.width > 0 && area.height > 0)
        .collect();
    regions.push(Rect::new(area.x, area.bottom() - 1, area.width, 1));
    regions
}

fn codex_stale(app: &App) -> bool {
    app.snapshot.codex_error.is_some() || is_stale(app.snapshot.codex_checked)
}

/// 底栏左侧的按键提示，随焦点和待完成的前缀变化。
fn key_hints(app: &App) -> String {
    if app.pane_prefix {
        return "Ctrl-W → h 项目 · l 任务 · j 详情 · k 任务 · u 未读/最近 · f 通知 · Esc 取消"
            .into();
    }
    if app.delete_prefix {
        return "再按 d 打开删除确认 · 其他键取消".into();
    }
    if app.top_prefix {
        return "再按 g 到列表顶部 · 其他键取消".into();
    }
    match app.focus {
        0 => "Enter 任务列表 · n 登记仓库 · / 搜索 · ? 帮助 · q 退出".into(),
        1 => "Enter 进入 · n 新建 · dd 删除 · / 搜索 · ? 帮助 · q 退出".into(),
        _ if app.history => "↑↓ 会话 · Enter 轮次 · ] 下一页 · a 子目录 · H 已加载 · ? 帮助".into(),
        _ => "↑↓ 会话 · Enter 轮次 · i 元数据 · H 历史 · ? 帮助".into(),
    }
}

pub fn draw(frame: &mut Frame, app: &App) {
    let area = frame.area();
    if area.width < 38 || area.height < 12 {
        frame.render_widget(Paragraph::new("终端过小，请扩大到至少 38×12；q 退出"), area);
        return;
    }
    let rows = Layout::default()
        .direction(Direction::Vertical)
        .constraints([
            Constraint::Length(crate::tabs::HEADER_HEIGHT),
            Constraint::Min(6),
            Constraint::Length(if app.searching { 2 } else { 1 }),
        ])
        .split(area);
    let count: usize = app
        .snapshot
        .repos
        .iter()
        .map(|r| r.tasks.len().saturating_sub(1))
        .sum();
    let summary = global_summary(&app.snapshot);
    let dim = Style::default().fg(Color::DarkGray);
    let mut info = vec![Span::styled(
        format!("{} 个项目 · {count} 个任务", app.snapshot.repos.len()),
        dim,
    )];
    if fresh_sources(&app.snapshot) == (false, false, false)
        && sources(&app.snapshot)
            .iter()
            .any(|(_, error, checked)| error.is_some() || is_stale(*checked))
    {
        info.push(Span::styled(
            " · Agent 未知 / 旧值过期",
            Style::default().fg(Color::Yellow),
        ));
    } else if !summary.is_empty() {
        info.push(Span::styled(format!(" · Agent {}", safe(&summary)), dim));
    }
    crate::tabs::draw(
        frame,
        rows[0],
        crate::tabs::Tab::Console,
        Line::from(info),
        app.chat_status.0,
    );
    let areas = panels(area, app);
    if !stacked(area) {
        projects(frame, areas[0], app);
        tasks(frame, areas[1], app);
        sessions(frame, areas[2], app);
    } else {
        match app.focus {
            0 => projects(frame, areas[0], app),
            1 => tasks(frame, areas[1], app),
            _ => sessions(frame, areas[2], app),
        }
    }
    monitor(frame, areas[3], app);
    let all_failed = sources(&app.snapshot)
        .iter()
        .all(|(_, error, _)| error.is_some());
    let message = app
        .message
        .as_deref()
        .or(app.notification_error.as_deref())
        .or(app.snapshot.registry_error.as_deref())
        .or(app.snapshot.delivery_error.as_deref())
        .or(app.snapshot.codex_error.as_deref().filter(|_| all_failed));
    let connection = health(&app.snapshot);
    let bar = Rect {
        height: 1,
        ..rows[2]
    };
    let right = Line::from(connection.0).width() as u16;
    let left = if app.pane_prefix || app.delete_prefix || app.top_prefix {
        Line::styled(key_hints(app), Style::default().fg(Color::Cyan))
    } else if let Some(message) = message {
        Line::styled(safe(message), Style::default().fg(Color::Yellow))
    } else {
        Line::styled(key_hints(app), dim)
    };
    // 全部断连时同时显示诊断与连接状态；其他消息保留整行。
    let hints = message.is_none() || app.pane_prefix || app.delete_prefix || app.top_prefix;
    let left_width = if (hints || all_failed) && left.width() as u16 + right + 3 <= bar.width {
        frame.render_widget(
            Paragraph::new(connection.0)
                .alignment(Alignment::Right)
                .style(Style::default().fg(connection.1)),
            bar,
        );
        bar.width - right - 2
    } else {
        bar.width
    };
    frame.render_widget(
        Paragraph::new(left),
        Rect {
            width: left_width,
            ..bar
        },
    );
    if app.searching {
        frame.render_widget(
            Paragraph::new(format!("搜索：/{}", safe(&app.search_input)))
                .wrap(Wrap { trim: false }),
            Rect {
                y: bar.y + 1,
                ..bar
            },
        );
        let candidates = app.command_candidates();
        if !candidates.is_empty() {
            let height = candidates.len() as u16 + 2;
            let popup = Rect::new(
                area.x,
                rows[2].y.saturating_sub(height),
                area.width.min(72),
                height,
            );
            frame.render_widget(Clear, popup);
            let items = candidates
                .iter()
                .map(|name| {
                    format!(
                        "/{name}  {}",
                        match *name {
                            "new" if app.focus == 0 => "登记已有仓库",
                            "new" if app.focus == 1 => "新建任务",
                            "new" => "请先切到项目或任务区",
                            "delete" => "删除选中任务（确认后执行）",
                            "refresh" => "刷新状态",
                            "help" => "查看帮助",
                            "quit" => "退出控制台",
                            _ => unreachable!(),
                        }
                    )
                })
                .map(|text| Line::from(safe(&text)))
                .collect();
            list(
                frame,
                popup,
                " 命令 · 默认仍为搜索 ".into(),
                items,
                app.command_selection,
                true,
            );
        }
    }
    if app.help {
        help(frame, rows[1]);
    }
    if let Some(form) = &app.form {
        draw_form(frame, area, form);
    }
}

const HELP: [(&str, &[(&str, &str)]); 5] = [
    (
        "导航",
        &[
            ("Tab / 点击标签", "切换 Console 与 Agent"),
            ("1 / 2", "聚焦项目 / 任务，保留选择与筛选"),
            ("h / l", "聚焦左侧项目 / 右侧任务"),
            ("Ctrl-W h/l/j/k", "项目 / 任务 / 详情 / 任务"),
            ("↑↓ 或 j/k", "选择；gg / G 到顶部 / 底部"),
            ("/", "搜索当前区域；/new /delete /refresh /help /quit"),
            ("Esc", "取消搜索或详情，返回上一层"),
            ("r", "重新查询"),
            ("I", "展开 / 收起空闲会话"),
            ("q / Ctrl-C", "退出导航，保留所有任务和 Agent"),
        ],
    ),
    (
        "项目与任务",
        &[
            ("Enter", "项目区进入任务列表；任务区进入终端工作台"),
            ("n", "项目区登记已有仓库；任务区新建任务"),
            ("dd", "删除所选任务（弹窗确认，默认取消）"),
        ],
    ),
    (
        "任务详情",
        &[
            ("↑↓ / Enter", "选择会话 / 读取最近轮次"),
            ("i", "展开或收起会话元数据"),
            ("PgUp / PgDn", "滚动详情"),
            ("H", "切换已加载与历史会话"),
            ("] / a", "历史下一页 / 包含子目录"),
        ],
    ),
    (
        "终端工作台",
        &[
            ("Ctrl-W d", "返回导航，任务进程保留"),
            ("Ctrl-W s / v", "左右 / 上下分屏"),
            ("Ctrl-W h/j/k/l", "切换 Pane；Ctrl-W z 放大"),
            ("Alt-h/j/k/l", "调整分隔线"),
            ("Shift-PgUp/PgDn", "浏览 Pane 历史"),
            ("Ctrl-W Ctrl-W", "向程序发送 Ctrl-W（Shell 删词）"),
            ("Ctrl-C", "发送给程序，不退出工作台"),
            (
                "Cmd/Ctrl+点击",
                "底栏「用 Zed 打开 ↗」（需配置 [zed].ssh_host）",
            ),
        ],
    ),
    (
        "通知",
        &[
            ("Ctrl-W f", "跳转当前通知对应的任务或主控"),
            ("uu", "将选中的任务标为未读"),
            ("Ctrl-W u", "Tab 切换未读 / 最近，Enter 进入，Esc 关闭"),
        ],
    ),
];

fn help(frame: &mut Frame, area: Rect) {
    let panel = block(" 帮助 · 任意键返回 ".into(), true);
    let inner = panel.inner(area);
    frame.render_widget(Clear, area);
    frame.render_widget(panel, area);
    let group = |(title, keys): &(&str, &[(&str, &str)])| {
        let mut lines = vec![Line::styled(
            title.to_string(),
            Style::default().add_modifier(Modifier::BOLD),
        )];
        for (key, action) in keys.iter() {
            let pad = 18usize.saturating_sub(Line::from(*key).width()).max(1);
            lines.push(Line::from(vec![
                Span::styled(
                    format!("  {key}{}", " ".repeat(pad)),
                    Style::default().fg(Color::Cyan),
                ),
                Span::raw(action.to_string()),
            ]));
        }
        lines.push(Line::default());
        lines
    };
    let footer = [
        "窗口已打开不代表 Agent 正在运行，空闲不代表完成。",
        "时间为北京时间；完整说明：twig guide console",
    ]
    .map(|text| Line::styled(text, Style::default().fg(Color::DarkGray)));
    if inner.width >= 120 {
        let columns = Layout::horizontal([Constraint::Percentage(50), Constraint::Percentage(50)])
            .split(inner);
        let left: Vec<_> = HELP[..2].iter().flat_map(group).collect();
        let mut right: Vec<_> = HELP[2..].iter().flat_map(group).collect();
        right.extend(footer);
        frame.render_widget(Paragraph::new(left), columns[0]);
        frame.render_widget(Paragraph::new(right).wrap(Wrap { trim: false }), columns[1]);
    } else {
        let mut lines: Vec<_> = HELP.iter().flat_map(group).collect();
        lines.extend(footer);
        frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: false }), inner);
    }
}
fn codex_root<'a>(
    snapshot: &'a data::Snapshot,
    thread: &'a crate::codex::Thread,
) -> Option<&'a str> {
    let mut current = thread;
    let mut visited = std::collections::HashSet::new();
    while current.is_subagent() {
        if !visited.insert(current.id.as_str()) {
            return None;
        }
        let parent = current.parent()?;
        let Some(ancestor) = snapshot.threads.iter().find(|t| t.id == parent) else {
            return Some(parent);
        };
        current = ancestor;
    }
    Some(current.id.as_str())
}

fn codex_groups<'a>(
    snapshot: &'a data::Snapshot,
    sessions: impl IntoIterator<Item = &'a crate::codex::Thread>,
) -> impl Iterator<Item = &'a crate::codex::Thread> {
    let mut groups = std::collections::BTreeMap::new();
    for thread in sessions {
        if let Some(root) = codex_root(snapshot, thread) {
            let representative = groups.entry(root).or_insert(thread);
            if (thread.priority(), &thread.id) < (representative.priority(), &representative.id) {
                *representative = thread;
            }
        }
    }
    groups.into_values()
}

pub(super) fn fresh_sources(snapshot: &data::Snapshot) -> (bool, bool, bool) {
    let [codex, claude, agy] =
        sources(snapshot).map(|(_, error, at)| error.is_none() && at.is_some() && !is_stale(at));
    (codex, claude, agy)
}

fn sources(s: &data::Snapshot) -> [(&'static str, Option<&str>, Option<Instant>); 3] {
    [
        ("Codex", s.codex_error.as_deref(), s.codex_checked),
        ("Claude", s.claude_error.as_deref(), s.claude_checked),
        ("Agy", s.antigravity_error.as_deref(), s.antigravity_checked),
    ]
}

fn health(s: &data::Snapshot) -> (&'static str, Color) {
    let sources = sources(s);
    let errors = sources.iter().filter(|(_, e, _)| e.is_some()).count();
    let stale = sources.iter().filter(|(_, _, at)| is_stale(*at)).count();
    if errors == 3 {
        ("Agent 不可用", Color::Red)
    } else if errors > 0 {
        ("部分 Agent 异常", Color::Yellow)
    } else if stale == 3 {
        ("Agent 状态过期", Color::Yellow)
    } else if stale > 0 {
        ("部分 Agent 过期", Color::Yellow)
    } else if sources.iter().any(|(_, _, at)| at.is_none()) {
        ("正在读取 Agent…", Color::DarkGray)
    } else {
        ("Agent 正常", Color::DarkGray)
    }
}

fn global_summary(s: &data::Snapshot) -> String {
    let (codex, claude, agy) = fresh_sources(s);
    let mut counts = std::collections::BTreeMap::new();
    if codex {
        for t in codex_groups(
            s,
            s.threads
                .iter()
                .filter(|t| s.associations.contains_key(&t.id)),
        ) {
            *counts.entry((t.priority(), t.label())).or_insert(0) += 1;
        }
    }
    if claude {
        for t in &s.claude {
            if t.key()
                .is_some_and(|k| s.claude_associations.contains_key(&k))
            {
                let label = t.status().map_or("未知", ClaudeState::label);
                *counts.entry((t.priority(), label.into())).or_insert(0) += 1;
            }
        }
    }
    if agy {
        for t in agy_groups(
            s.antigravity
                .iter()
                .filter(|t| t.is_active() && s.antigravity_associations.contains_key(&t.key())),
        ) {
            *counts.entry((t.priority(), t.label().into())).or_insert(0) += 1;
        }
    }
    counts
        .into_iter()
        .map(|((_, label), n)| format!("{label} {n}"))
        .collect::<Vec<_>>()
        .join(" · ")
}

pub(super) fn workbench_summary(s: &data::Snapshot) -> String {
    let sources = sources(s);
    if fresh_sources(s) == (false, false, false) {
        if sources.iter().any(|(_, e, _)| e.is_some()) {
            return "连接异常".into();
        }
        if sources.iter().any(|(_, _, at)| is_stale(*at)) {
            return "状态过期".into();
        }
        return "正在读取".into();
    }
    let summary = global_summary(s);
    if summary.is_empty() {
        "无会话".into()
    } else {
        summary
    }
}

pub(super) fn running_tasks(
    snapshot: &data::Snapshot,
) -> std::collections::BTreeSet<(String, String)> {
    let (codex_fresh, claude_fresh, agy_fresh) = fresh_sources(snapshot);
    let mut sessions = std::collections::BTreeMap::<_, Vec<_>>::new();
    if codex_fresh {
        for thread in &snapshot.threads {
            if let Some((project, path)) = snapshot.associations.get(&thread.id) {
                sessions.entry((project, path)).or_default().push(thread);
            }
        }
    }
    let mut running = std::collections::BTreeSet::new();
    for repo in &snapshot.repos {
        for task in &repo.tasks {
            let codex_running = sessions
                .remove(&(&repo.name, &task.path))
                .is_some_and(|threads| {
                    codex_groups(snapshot, threads).any(|thread| thread.label() == "运行中")
                });
            let claude_running = claude_fresh
                && claude_sessions(snapshot, &repo.name, Some(&task.path))
                    .into_iter()
                    .any(|session| session.status() == Some(ClaudeState::Busy));
            let agy_running = agy_fresh
                && agy_sessions(snapshot, &repo.name, Some(&task.path))
                    .into_iter()
                    .any(|session| {
                        session.status == twig_cli::notification::AntigravityState::Busy
                    });
            if codex_running || claude_running || agy_running {
                running.insert((repo.name.clone(), task.name.clone()));
            }
        }
    }
    running
}

fn active_codex_groups(snapshot: &data::Snapshot, project: &str) -> usize {
    snapshot
        .threads
        .iter()
        .filter(|thread| {
            thread.status["type"] == "active"
                && snapshot
                    .associations
                    .get(&thread.id)
                    .is_some_and(|(owner, _)| owner == project)
        })
        .filter_map(|thread| codex_root(snapshot, thread))
        .collect::<std::collections::HashSet<_>>()
        .len()
}

fn projects(frame: &mut Frame, area: Rect, app: &App) {
    let repos = app.repos();
    if repos.is_empty() {
        frame.render_widget(
            Paragraph::new(if app.snapshot.registry_error.is_some() {
                "登记表读取失败，请检查底部错误信息；修复后按 r 重试。"
            } else if app.snapshot.registry_checked.is_none() {
                "正在读取登记表…"
            } else if !app.filters[0].is_empty() {
                "没有匹配的项目"
            } else {
                "尚未登记项目。\n按 n 登记已有仓库；\n或执行 twig add <别名> --path <路径>。"
            })
            .block(block(" 项目 ".into(), app.focus == 0))
            .wrap(Wrap { trim: false }),
            area,
        );
        return;
    }
    let items = repos
        .iter()
        .map(|repo| {
            let mut spans = vec![
                Span::raw(safe(&repo.name)),
                unread(app.notifications.count(&repo.name, None)),
                Span::styled(
                    format!("  [{}]  ", repo.tasks.len().saturating_sub(1)),
                    Style::default().fg(Color::DarkGray),
                ),
            ];
            if repo.error.is_some() {
                spans.push(Span::styled("异常", Style::default().fg(Color::Red)));
            }
            let (codex, claude, agy) = fresh_sources(&app.snapshot);
            let mut total_active = 0;
            if codex {
                total_active += active_codex_groups(&app.snapshot, &repo.name);
            }
            if claude {
                total_active += claude_sessions(&app.snapshot, &repo.name, None)
                    .iter()
                    .filter(|s| {
                        matches!(s.status(), Some(ClaudeState::Busy | ClaudeState::Waiting))
                    })
                    .count();
            }
            if agy {
                total_active += active_agy_groups(&app.snapshot, &repo.name);
            }
            if total_active > 0 {
                spans.push(Span::styled(
                    format!(" 运行中 {total_active}"),
                    Style::default().fg(Color::Cyan),
                ));
            }
            Line::from(spans)
        })
        .collect();
    list(
        frame,
        area,
        format!(" 项目 / {} ", safe(&app.filters[0])),
        items,
        repos
            .iter()
            .position(|r| Some(&r.name) == app.project.as_ref()),
        app.focus == 0,
    );
}
fn unread(count: usize) -> Span<'static> {
    if count == 0 {
        Span::raw("")
    } else {
        Span::styled(
            format!(" [未读 {count}]"),
            Style::default()
                .fg(Color::Yellow)
                .add_modifier(Modifier::BOLD),
        )
    }
}
fn git_line(task: &data::Task) -> Line<'static> {
    let freshness = if task.error.is_some() {
        ""
    } else if is_stale(task.checked) {
        "（状态过期）"
    } else if task.checked.is_none() {
        "（未刷新）"
    } else {
        ""
    };
    let (mark, color) = if task.error.is_some() {
        ("! ", Color::Red)
    } else if task.git == "干净" {
        ("✓ ", Color::Green)
    } else if task.checked.is_none() {
        ("", Color::DarkGray)
    } else {
        ("● ", Color::Yellow)
    };
    Line::from(vec![
        Span::styled(
            format!("{mark}{}", safe(&task.git)),
            Style::default().fg(color),
        ),
        Span::styled(freshness, Style::default().fg(Color::DarkGray)),
    ])
}
fn tasks(frame: &mut Frame, area: Rect, app: &App) {
    if let Some(error) = app.repo().and_then(|r| r.error.as_ref()) {
        frame.render_widget(
            Paragraph::new(safe(error))
                .block(block(" 项目异常 ".into(), app.focus == 1))
                .wrap(Wrap { trim: false }),
            area,
        );
        return;
    }
    let tasks = app.tasks();
    let stale = codex_stale(app);
    let sessions: Vec<_> = tasks
        .iter()
        .map(|task| {
            app.repo()
                .map(|r| data::for_task(&app.snapshot.threads, &app.snapshot, &r.name, &task.path))
                .unwrap_or_default()
        })
        .collect();
    let project = app.project.as_deref().unwrap_or_default();
    let codex = app.snapshot.threads.iter().any(|thread| {
        app.snapshot
            .associations
            .get(&thread.id)
            .is_some_and(|(owner, _)| owner == project)
    }) || app.notifications.source_count(project, None, false) > 0;
    let claude = !claude_sessions(&app.snapshot, project, None).is_empty()
        || app.notifications.source_count(project, None, true) > 0;
    let antigravity = !agy_sessions(&app.snapshot, project, None).is_empty()
        || app.notifications.antigravity_count(project, None) > 0;
    let agents = codex || claude || antigravity;
    let compact = area.width < if agents { 80 } else { 50 };
    let mut headers = if compact {
        vec!["任务", "Git / 窗口"]
    } else {
        vec!["任务", "Git", "窗口"]
    };
    if compact && agents {
        headers.push("Agent");
    } else if !compact {
        if codex {
            headers.push("Codex");
        }
        if claude {
            headers.push("Claude");
        }
        if antigravity {
            headers.push("Agy");
        }
    }
    let panel = block(
        format!(
            " {} · 任务 / {} ",
            safe(app.project.as_deref().unwrap_or("—")),
            safe(&app.filters[1])
        ),
        app.focus == 1,
    );
    let highlight_symbol = "› ";
    let column_spacing = 1;
    let content_width = panel
        .inner(area)
        .width
        .saturating_sub(Line::from(highlight_symbol).width() as u16);
    let available = content_width.saturating_sub(column_spacing * (headers.len() as u16 - 1));
    // 两个来源列按相同字符数分配（各 20%），取整余量留给任务列。
    let share = |percent| (u32::from(available) * percent / 100) as u16;
    let provider_count = usize::from(codex) + usize::from(claude) + usize::from(antigravity);
    let widths = match (compact, provider_count) {
        (false, 2) => vec![
            Constraint::Fill(1),
            Constraint::Length(share(20)),
            Constraint::Length(share(12)),
            Constraint::Length(share(20)),
            Constraint::Length(share(20)),
        ],
        (false, 3) => vec![
            Constraint::Fill(1),
            Constraint::Length(share(18)),
            Constraint::Length(share(10)),
            Constraint::Length(share(15)),
            Constraint::Length(share(15)),
            Constraint::Length(share(15)),
        ],
        _ => {
            let percentages = match (compact, agents) {
                (true, false) => vec![55, 45],
                (true, true) => vec![35, 30, 35],
                (false, false) => vec![45, 40, 15],
                (false, true) => vec![34, 28, 12, 26],
            };
            percentages
                .into_iter()
                .map(Constraint::Percentage)
                .collect()
        }
    };
    // 内容截断与 Table 共用边框、选择区和列间隔的计算依据。
    let columns: Vec<usize> = Layout::horizontal(widths.clone())
        .spacing(column_spacing)
        .split(Rect::new(0, 0, content_width, 1))
        .iter()
        .map(|r| usize::from(r.width))
        .collect();
    let items = tasks
        .iter()
        .zip(&sessions)
        .map(|(task, sessions)| {
            let main = task.name == "main";
            let mut name = vec![Span::raw(safe(if main {
                "主工作目录"
            } else {
                &task.name
            }))];
            if let Some(badge) = task_state_badge(task) {
                name.push(Span::raw(" "));
                name.push(badge);
            }
            if app.notifications.manually_marked(project, &task.path) {
                name.push(unread(1));
            }
            let codex_unread = app
                .notifications
                .source_count(project, Some(&task.path), false);
            let claude_unread = app
                .notifications
                .source_count(project, Some(&task.path), true);
            let agy_unread = app
                .notifications
                .antigravity_count(project, Some(&task.path));
            // 任务名即分支名；仅在不同（如主工作目录、复用远端分支）时提示分支。
            let branch = (main || task.branch != task.name).then(|| {
                Span::styled(
                    format!("⎇ {}", safe(&task.branch)),
                    Style::default().fg(Color::DarkGray),
                )
            });
            let window = Line::styled(
                safe(&task.window),
                Style::default().fg(if task.window == "已打开" {
                    Color::Reset
                } else {
                    Color::DarkGray
                }),
            );
            let mut codex_counts = std::collections::BTreeMap::new();
            for thread in codex_groups(&app.snapshot, sessions.iter().copied()) {
                let entry = codex_counts
                    .entry((thread.priority(), thread.label()))
                    .or_insert((0, status_style(thread, stale)));
                entry.0 += 1;
            }
            let mut claude_counts = std::collections::BTreeMap::new();
            for session in claude_sessions(
                &app.snapshot,
                app.project.as_deref().unwrap_or_default(),
                Some(&task.path),
            ) {
                let entry = claude_counts
                    .entry((session.priority(), session.label()))
                    .or_insert((0, claude_style(session, &app.snapshot)));
                entry.0 += 1;
            }
            let mut agy_counts = std::collections::BTreeMap::new();
            for session in agy_groups(agy_sessions(
                &app.snapshot,
                app.project.as_deref().unwrap_or_default(),
                Some(&task.path),
            )) {
                let entry = agy_counts
                    .entry((session.priority(), session.label().to_owned()))
                    .or_insert((0, agy_style(session, &app.snapshot)));
                entry.0 += 1;
            }
            let mut cells = if compact {
                let mut lines = vec![fit(Line::from(name), columns[0])];
                lines.extend(branch.map(|b| fit(Line::from(b), columns[0])));
                vec![
                    Cell::from(Text::from(lines)),
                    Cell::from(Text::from(vec![
                        fit(git_line(task), columns[1]),
                        fit(window, columns[1]),
                    ])),
                ]
            } else {
                if let Some(branch) = branch {
                    name.push(Span::raw(" "));
                    name.push(branch);
                }
                vec![
                    Cell::from(fit(Line::from(name), columns[0])),
                    Cell::from(fit(git_line(task), columns[1])),
                    Cell::from(fit(window, columns[2])),
                ]
            };
            if compact && agents {
                let width = *columns.last().unwrap();
                let mut lines = Vec::new();
                for (enabled, provider, counts, unread_count) in [
                    (codex, "Codex", codex_counts, codex_unread),
                    (claude, "Claude", claude_counts, claude_unread),
                    (antigravity, "Agy", agy_counts, agy_unread),
                ] {
                    if enabled {
                        let prefix = format!("{provider:<6} ");
                        let mut line = Line::from(prefix.clone());
                        line.spans.extend(
                            agent_status(counts, width.saturating_sub(prefix.len()), unread_count)
                                .spans,
                        );
                        lines.push(fit(line, width));
                    }
                }
                cells.push(Cell::from(Text::from(lines)));
            } else if !compact {
                if codex {
                    cells.push(Cell::from(agent_status(
                        codex_counts,
                        columns[cells.len()],
                        codex_unread,
                    )));
                }
                if claude {
                    cells.push(Cell::from(agent_status(
                        claude_counts,
                        columns[cells.len()],
                        claude_unread,
                    )));
                }
                if antigravity {
                    cells.push(Cell::from(agent_status(
                        agy_counts,
                        columns[cells.len()],
                        agy_unread,
                    )));
                }
            }
            let row_height = if compact {
                provider_count.max(2) as u16
            } else {
                1
            };
            Row::new(cells).height(row_height)
        })
        .collect::<Vec<_>>();
    let table = Table::new(items, widths)
        .header(Row::new(headers).style(Style::default().fg(Color::DarkGray)))
        .column_spacing(column_spacing)
        .block(panel)
        .row_highlight_style(highlight(app.focus == 1))
        .highlight_symbol(highlight_symbol)
        .highlight_spacing(ratatui::widgets::HighlightSpacing::Always);
    let mut state = TableState::default().with_selected(
        tasks
            .iter()
            .position(|t| Some(&t.path) == app.task.as_ref()),
    );
    frame.render_stateful_widget(table, area, &mut state);
}
fn agent_status(
    counts: std::collections::BTreeMap<(u8, String), (usize, Style)>,
    width: usize,
    unread_count: usize,
) -> Line<'static> {
    let marker = unread(unread_count);
    let marker_width = Line::from(marker.clone()).width();
    let mut line = agent_summary(counts, width.saturating_sub(marker_width));
    line.spans.push(marker);
    fit(line, width)
}

fn agent_summary(
    counts: std::collections::BTreeMap<(u8, String), (usize, Style)>,
    width: usize,
) -> Line<'static> {
    let total: usize = counts.values().map(|(count, _)| count).sum();
    let mut spans = Vec::new();
    let mut shown = 0;
    for ((_, label), (count, style)) in counts {
        let mut next = spans.clone();
        if !next.is_empty() {
            next.push(Span::raw(" · "));
        }
        next.push(Span::styled(safe(&format!("{label} {count}")), style));
        let remaining = total - shown - count;
        let suffix = if remaining > 0 {
            format!(" · +{remaining}")
        } else {
            String::new()
        };
        if Line::from(next.clone()).width() + Line::from(suffix.as_str()).width() > width {
            if spans.is_empty() {
                let mut line = fit(
                    Line::from(next),
                    width.saturating_sub(Line::from(suffix.as_str()).width()),
                );
                line.spans.push(Span::raw(suffix));
                return fit(line, width);
            }
            spans.push(Span::raw(format!(" · +{}", total - shown)));
            return fit(Line::from(spans), width);
        }
        spans = next;
        shown += count;
    }
    Line::from(spans)
}

fn status_style(thread: &crate::codex::Thread, stale: bool) -> Style {
    priority_style(thread.priority(), stale)
}

fn priority_style(priority: u8, stale: bool) -> Style {
    Style::default().fg(if stale {
        Color::DarkGray
    } else {
        match priority {
            0 => Color::Yellow,
            1 => Color::Red,
            2 => Color::Cyan,
            _ => Color::Gray,
        }
    })
}

fn claude_sessions<'a>(
    snapshot: &'a data::Snapshot,
    project: &str,
    path: Option<&std::path::Path>,
) -> Vec<&'a crate::claude::Session> {
    let mut sessions: Vec<_> = snapshot
        .claude
        .iter()
        .filter(|session| {
            session
                .key()
                .and_then(|key| snapshot.claude_associations.get(&key))
                .is_some_and(|(owner, task)| {
                    owner == project && path.is_none_or(|path| path == task)
                })
        })
        .collect();
    sessions.sort_by(|a, b| a.priority().cmp(&b.priority()).then(a.id().cmp(&b.id())));
    sessions
}

fn claude_style(session: &crate::claude::Session, snapshot: &data::Snapshot) -> Style {
    priority_style(
        session.priority(),
        snapshot.claude_error.is_some() || is_stale(snapshot.claude_checked),
    )
}

fn agy_sessions<'a>(
    snapshot: &'a data::Snapshot,
    project: &str,
    path: Option<&std::path::Path>,
) -> Vec<&'a crate::antigravity::Session> {
    let mut sessions: Vec<_> = snapshot
        .antigravity
        .iter()
        .filter(|session| {
            session.is_active()
                && snapshot
                    .antigravity_associations
                    .get(&session.key())
                    .is_some_and(|(owner, task)| {
                        owner == project && path.is_none_or(|path| path == task)
                    })
        })
        .collect();
    sessions.sort_by(|a, b| a.priority().cmp(&b.priority()).then(a.id().cmp(b.id())));
    sessions
}

fn agy_groups<'a>(
    sessions: impl IntoIterator<Item = &'a crate::antigravity::Session>,
) -> impl Iterator<Item = &'a crate::antigravity::Session> {
    let mut groups = std::collections::BTreeMap::new();
    for session in sessions {
        let representative = groups.entry(session.root_id()).or_insert(session);
        if (session.priority(), session.id()) < (representative.priority(), representative.id()) {
            *representative = session;
        }
    }
    groups.into_values()
}

fn active_agy_groups(snapshot: &data::Snapshot, project: &str) -> usize {
    agy_sessions(snapshot, project, None)
        .into_iter()
        .filter(|s| {
            matches!(
                s.status,
                twig_cli::notification::AntigravityState::Busy
                    | twig_cli::notification::AntigravityState::Waiting
            )
        })
        .map(crate::antigravity::Session::root_id)
        .collect::<std::collections::HashSet<_>>()
        .len()
}

fn agy_style(session: &crate::antigravity::Session, snapshot: &data::Snapshot) -> Style {
    priority_style(
        session.priority(),
        snapshot.antigravity_error.is_some() || is_stale(snapshot.antigravity_checked),
    )
}

enum ObservedSession<'a> {
    Codex(&'a crate::codex::Thread),
    Claude(&'a crate::claude::Session),
    Antigravity(&'a crate::antigravity::Session),
}
impl ObservedSession<'_> {
    fn parent(&self) -> Option<&str> {
        match self {
            Self::Codex(t) if t.is_subagent() => t.parent(),
            Self::Antigravity(s) => s.parent(),
            _ => None,
        }
    }
    fn child_of(&self, other: &Self) -> bool {
        std::mem::discriminant(self) == std::mem::discriminant(other)
            && self.parent() == Some(other.id())
    }
    fn id(&self) -> &str {
        match self {
            Self::Codex(thread) => &thread.id,
            Self::Claude(session) => session.id().unwrap_or(""),
            Self::Antigravity(session) => session.id(),
        }
    }
    fn title(&self) -> &str {
        match self {
            Self::Codex(t) => t.title(),
            Self::Claude(s) => s.title(),
            Self::Antigravity(s) => s.title(),
        }
    }
    fn label(&self) -> String {
        match self {
            Self::Codex(t) => format!(
                "{} {}",
                if t.is_subagent() {
                    "Codex subagent"
                } else {
                    "Codex"
                },
                t.label()
            ),
            Self::Claude(s) => format!("Claude {}", s.label()),
            Self::Antigravity(s) => format!(
                "{} {}",
                if s.is_subagent() {
                    "Agy subagent"
                } else {
                    "Agy"
                },
                s.label()
            ),
        }
    }
    fn priority(&self) -> u8 {
        match self {
            Self::Codex(t) => t.priority(),
            Self::Claude(s) => s.priority(),
            Self::Antigravity(s) => s.priority(),
        }
    }
    fn stale(&self, snapshot: &data::Snapshot) -> bool {
        match self {
            Self::Codex(_) => snapshot.codex_error.is_some() || is_stale(snapshot.codex_checked),
            Self::Claude(_) => snapshot.claude_error.is_some() || is_stale(snapshot.claude_checked),
            Self::Antigravity(_) => {
                snapshot.antigravity_error.is_some() || is_stale(snapshot.antigravity_checked)
            }
        }
    }
}

// 只读取全局快照；不使用项目选择、搜索、历史分页或焦点状态。
// 返回带会话标记的行和会话总数，布局据此收缩空监控。
fn monitor_rows(app: &App) -> (Vec<(Line<'static>, bool)>, usize) {
    let snapshot = &app.snapshot;
    let mut grouped = std::collections::BTreeMap::<_, Vec<_>>::new();
    let mut hidden = 0;
    for thread in &snapshot.threads {
        if let Some(owner) = snapshot.associations.get(&thread.id) {
            grouped
                .entry(owner)
                .or_default()
                .push(ObservedSession::Codex(thread));
        }
    }
    for session in &snapshot.claude {
        if let Some(owner) = session
            .key()
            .and_then(|key| snapshot.claude_associations.get(&key))
        {
            grouped
                .entry(owner)
                .or_default()
                .push(ObservedSession::Claude(session));
        }
    }
    for session in &snapshot.antigravity {
        if session.is_active()
            && let Some(owner) = snapshot.antigravity_associations.get(&session.key())
        {
            grouped
                .entry(owner)
                .or_default()
                .push(ObservedSession::Antigravity(session));
        }
    }
    for threads in grouped.values_mut() {
        if !app.monitor_idle {
            let mut visible = vec![false; threads.len()];
            for (index, thread) in threads.iter().enumerate() {
                let idle = match thread {
                    ObservedSession::Codex(t) => t.status["type"] == "idle",
                    ObservedSession::Claude(s) => {
                        matches!(s.status(), Some(ClaudeState::Idle | ClaudeState::Done))
                    }
                    ObservedSession::Antigravity(s) => {
                        s.status == twig_cli::notification::AntigravityState::Idle
                    }
                };
                if idle && !thread.stale(snapshot) {
                    continue;
                }
                let mut current = index;
                while !visible[current] {
                    visible[current] = true;
                    if threads[current].parent().is_none() {
                        break;
                    }
                    let Some(parent) = threads.iter().position(|p| threads[current].child_of(p))
                    else {
                        break;
                    };
                    current = parent;
                }
            }
            hidden += visible.iter().filter(|v| !**v).count();
            let mut visible = visible.into_iter();
            threads.retain(|_| visible.next().unwrap());
        }
        threads.sort_by(|a, b| a.priority().cmp(&b.priority()).then(a.id().cmp(b.id())));
    }
    let mut projects: Vec<_> = snapshot
        .repos
        .iter()
        .filter_map(|repo| {
            let mut tasks: Vec<_> = repo
                .tasks
                .iter()
                .filter_map(|task| {
                    let threads = grouped
                        .remove(&(repo.name.clone(), task.path.clone()))
                        .unwrap_or_default();
                    (!threads.is_empty()).then_some((task, threads))
                })
                .collect();
            tasks.sort_by(|a, b| {
                a.1[0]
                    .priority()
                    .cmp(&b.1[0].priority())
                    .then(a.0.name.cmp(&b.0.name))
            });
            (!tasks.is_empty()).then_some((repo, tasks))
        })
        .collect();
    projects.sort_by(|a, b| {
        a.1[0].1[0]
            .priority()
            .cmp(&b.1[0].1[0].priority())
            .then(a.0.name.cmp(&b.0.name))
    });
    let total: usize = projects
        .iter()
        .flat_map(|(_, tasks)| tasks)
        .map(|(_, threads)| threads.len())
        .sum();
    // 标记会话行，裁剪时不留下没有会话的项目或任务标题。
    let mut rows = Vec::new();
    for (repo, tasks) in &projects {
        rows.push((
            Line::styled(
                safe(&repo.name),
                Style::default().add_modifier(Modifier::BOLD),
            ),
            false,
        ));
        for (task_index, (task, threads)) in tasks.iter().enumerate() {
            let last_task = task_index + 1 == tasks.len();
            rows.push((
                Line::styled(
                    format!(
                        "{} {}",
                        if last_task { "└─" } else { "├─" },
                        safe(&task.name)
                    ),
                    Style::default().fg(Color::DarkGray),
                ),
                false,
            ));
            let mut ordered: Vec<(usize, usize)> = Vec::new();
            let mut pending: Vec<_> = (0..threads.len()).rev().collect();
            let mut seen = std::collections::HashSet::new();
            while let Some(index) = pending.pop() {
                if seen.contains(&index) {
                    continue;
                }
                // 父节点先于子节点，缺失父节点或环状数据仍保留可见行。
                let mut lineage = vec![index];
                while let Some(parent) = threads
                    .iter()
                    .position(|p| threads[*lineage.last().unwrap()].child_of(p))
                {
                    if seen.contains(&parent) || lineage.contains(&parent) {
                        break;
                    }
                    lineage.push(parent);
                }
                for index in lineage.into_iter().rev() {
                    if !seen.insert(index) {
                        continue;
                    }
                    let depth = ordered
                        .iter()
                        .find(|(i, _)| threads[index].child_of(&threads[*i]))
                        .map_or(0, |(_, d)| d + 1);
                    ordered.push((index, depth));
                    for child in (0..threads.len()).rev() {
                        if threads[child].child_of(&threads[index]) {
                            pending.push(child);
                        }
                    }
                }
            }
            for (index, (thread_index, depth)) in ordered.iter().enumerate() {
                let thread = &threads[*thread_index];
                let title = safe(thread.title());
                let duplicate = threads
                    .iter()
                    .filter(|other| safe(other.title()) == title)
                    .count()
                    > 1;
                let label = format!(
                    "● {}{}",
                    safe(&thread.label()),
                    if thread.stale(snapshot) {
                        "（过期）"
                    } else {
                        ""
                    }
                );
                let mut spans = vec![
                    Span::raw("  ".repeat(*depth)),
                    Span::styled(
                        format!(
                            "{}{} ",
                            if last_task { "   " } else { "│  " },
                            if index + 1 == threads.len() {
                                "└─"
                            } else {
                                "├─"
                            }
                        ),
                        Style::default().fg(Color::DarkGray),
                    ),
                    Span::styled(
                        format!("{label} "),
                        priority_style(thread.priority(), thread.stale(snapshot)),
                    ),
                    Span::raw(if title.is_empty() {
                        "未命名会话".into()
                    } else {
                        title
                    }),
                ];
                if let ObservedSession::Codex(t) = thread
                    && let Some(role) = &t.agent_role
                {
                    spans.push(Span::raw(format!(" [{}]", safe(role))));
                }
                if (thread.parent().is_some()
                    || matches!(thread, ObservedSession::Codex(t) if t.is_subagent()))
                    && !threads.iter().any(|p| thread.child_of(p))
                {
                    spans.push(Span::raw(" · 父会话未显示"));
                }
                if duplicate {
                    spans.push(Span::styled(
                        format!(
                            " · {}",
                            safe(thread.id()).chars().take(8).collect::<String>()
                        ),
                        Style::default().fg(Color::DarkGray),
                    ));
                }
                rows.push((Line::from(spans), true));
            }
        }
    }
    if hidden > 0 {
        rows.push((
            Line::styled(
                format!("空闲会话 {hidden} 个已折叠 · I 展开"),
                Style::default().fg(Color::DarkGray),
            ),
            false,
        ));
    }
    (rows, total + hidden)
}

fn monitor(frame: &mut Frame, area: Rect, app: &App) {
    let snapshot = &app.snapshot;
    let (mut rows, total) = monitor_rows(app);
    let mut health = String::new();
    for (name, error, checked) in sources(snapshot) {
        if error.is_some() {
            health.push_str(&format!(" · {name} 不可用"));
        } else if is_stale(checked) {
            health.push_str(&format!(" · {name} 状态过期"));
        }
    }
    let panel = block(format!(" 全局 Agent · {total}{health} "), false);
    let inner = panel.inner(area);
    frame.render_widget(panel, area);
    if rows.is_empty() {
        let mut messages: Vec<_> = sources(snapshot)
            .into_iter()
            .filter_map(|(name, error, checked)| {
                if error.is_some() {
                    Some(format!("{name} 状态不可用"))
                } else if checked.is_none() {
                    Some(format!("正在读取 {name}…"))
                } else {
                    None
                }
            })
            .collect();
        if messages.is_empty() {
            messages.push("暂无关联会话".into());
        }
        frame.render_widget(
            Paragraph::new(messages.join("\n"))
                .style(Style::default().fg(Color::DarkGray))
                .wrap(Wrap { trim: false }),
            inner,
        );
        return;
    }
    if rows.len() > usize::from(inner.height) {
        rows.truncate(usize::from(inner.height.saturating_sub(1)));
        while rows.last().is_some_and(|(_, session)| !session) {
            rows.pop();
        }
        let visible = rows.iter().filter(|(_, session)| *session).count();
        rows.push((
            Line::styled(
                format!("另有 {} 个会话 · 优先显示需关注状态", total - visible),
                Style::default().fg(Color::DarkGray),
            ),
            false,
        ));
    }
    frame.render_widget(
        Paragraph::new(rows.into_iter().map(|(line, _)| line).collect::<Vec<_>>()),
        inner,
    );
}

fn task_state_style(status: crate::task_state::Status) -> Style {
    use crate::task_state::Status;
    match status {
        Status::Pending => Style::default().fg(Color::DarkGray),
        Status::InProgress => Style::default().fg(Color::Cyan),
        Status::WaitingUser => Style::default()
            .fg(Color::Yellow)
            .add_modifier(Modifier::BOLD),
        Status::Blocked => Style::default().fg(Color::Red),
        Status::InReview => Style::default().fg(Color::Magenta),
        Status::Done => Style::default().fg(Color::Green),
    }
}

fn task_state_badge(task: &data::Task) -> Option<Span<'static>> {
    let summary = task.task_state.as_ref()?;
    if summary.error.is_some() {
        Some(Span::styled("[状态异常]", Style::default().fg(Color::Red)))
    } else {
        summary
            .status
            .map(|status| Span::styled(format!("[{}]", status.label()), task_state_style(status)))
    }
}

fn task_state_lines(task: &data::Task) -> Vec<Line<'static>> {
    if task.name == "main" {
        return Vec::new();
    }
    let Some(summary) = &task.task_state else {
        return if task.checked.is_some() {
            vec![Line::styled(
                "任务状态：暂无（未创建 .twig/state.md）",
                Style::default().fg(Color::DarkGray),
            )]
        } else {
            Vec::new()
        };
    };
    let mut lines = Vec::new();
    if let Some(error) = &summary.error {
        lines.push(Line::styled(
            format!("任务状态（格式异常：{}）", safe(error)),
            Style::default().fg(Color::Red),
        ));
    } else if summary.status.is_some() {
        lines.push(Line::styled(
            "任务状态",
            Style::default().add_modifier(Modifier::BOLD),
        ));
    } else {
        lines.push(Line::styled(
            "任务状态（未设置阶段）",
            Style::default().fg(Color::DarkGray),
        ));
    }
    if !summary.body.is_empty() {
        lines.extend(summary.body.lines().map(|line| Line::from(safe(line))));
    }
    lines
}

fn field(label: &str, value: &str) -> Line<'static> {
    Line::from(vec![
        Span::styled(format!("{label}  "), Style::default().fg(Color::DarkGray)),
        Span::raw(safe(value)),
    ])
}

// 详情顶部：工作目录和工作区异常。
fn detail_header(app: &App) -> Vec<Line<'static>> {
    let Some(task) = app.task() else {
        return Vec::new();
    };
    let mut lines = vec![field("工作目录", &tilde(&task.path))];
    if let Some(summary) = &task.task_state {
        if let Some(error) = &summary.error {
            lines.push(Line::from(vec![
                Span::styled("任务阶段  ", Style::default().fg(Color::DarkGray)),
                Span::styled(
                    format!("格式异常：{}", safe(error)),
                    Style::default().fg(Color::Red),
                ),
            ]));
        } else if let Some(status) = summary.status {
            lines.push(Line::from(vec![
                Span::styled("任务阶段  ", Style::default().fg(Color::DarkGray)),
                Span::styled(status.label(), task_state_style(status)),
            ]));
        }
    }
    if let Some(error) = &task.error {
        lines.push(Line::styled(
            format!("! 工作区异常：{}", safe(error)),
            Style::default().fg(Color::Red),
        ));
    }
    lines.push(Line::default());
    lines
}

fn sessions(frame: &mut Frame, area: Rect, app: &App) {
    let sessions = app.threads();
    let claude = app
        .task()
        .map(|task| {
            claude_sessions(
                &app.snapshot,
                app.project.as_deref().unwrap_or_default(),
                Some(&task.path),
            )
        })
        .unwrap_or_default();
    let antigravity = app
        .task()
        .map(|task| {
            agy_sessions(
                &app.snapshot,
                app.project.as_deref().unwrap_or_default(),
                Some(&task.path),
            )
        })
        .unwrap_or_default();
    let panel = block(
        format!(
            " 任务详情 · i {}信息 · PgUp/PgDn ",
            if app.metadata { "收起" } else { "更多" }
        ),
        app.focus == 2,
    );
    let inner = panel.inner(area);
    frame.render_widget(panel, area);
    let header = detail_header(app);
    let sections = Layout::vertical([Constraint::Length(header.len() as u16), Constraint::Min(0)])
        .split(inner);
    frame.render_widget(
        Paragraph::new(header).wrap(Wrap { trim: false }),
        sections[0],
    );
    let inner = sections[1];
    let selected = sessions
        .iter()
        .position(|t| Some(&t.id) == app.thread.as_ref());
    let list_height = if sessions.len() > 1 { 2 } else { 0 };
    let portions = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(list_height),
        Constraint::Min(0),
    ])
    .split(inner);
    frame.render_widget(
        Paragraph::new(format!(
            "Codex {}{} · {} 个会话 / Claude {} / Agy {}",
            if app.history { "历史" } else { "已加载" },
            if app.history && app.descendants {
                "+子目录"
            } else {
                ""
            },
            sessions.len(),
            claude.len(),
            antigravity.len()
        ))
        .style(Style::default().fg(Color::DarkGray)),
        portions[0],
    );
    if sessions.len() > 1 {
        let items: Vec<_> = sessions
            .iter()
            .map(|thread| {
                ListItem::new(format!(
                    "{}  {}",
                    thread.id.chars().take(8).collect::<String>(),
                    safe(thread.title())
                ))
            })
            .collect();
        let mut state = ListState::default().with_selected(selected);
        frame.render_stateful_widget(
            List::new(items)
                .highlight_symbol("› ")
                .highlight_style(highlight(app.focus == 2)),
            portions[1],
            &mut state,
        );
    }
    let mut lines = Vec::new();
    let state_section = app.task().map(task_state_lines).unwrap_or_default();
    let no_sessions = sessions.is_empty() && claude.is_empty() && antigravity.is_empty();
    if no_sessions && !state_section.is_empty() {
        lines.extend(state_section.clone());
        lines.push(Line::default());
    }
    let shared_error = match (
        &app.snapshot.codex_error,
        &app.snapshot.claude_error,
        &app.snapshot.antigravity_error,
    ) {
        (Some(a), Some(b), Some(c)) if a == b && b == c => Some(a.as_str()),
        _ => None,
    };
    if let Some(error) = shared_error {
        lines.push(Line::styled(
            format!("Agent 不可用：{}", safe(error)),
            Style::default().fg(Color::DarkGray),
        ));
    } else {
        if let Some(error) = &app.snapshot.codex_error {
            lines.push(Line::styled(
                format!("Codex 不可用：{}", safe(error)),
                Style::default().fg(Color::DarkGray),
            ));
        }
        if let Some(error) = &app.snapshot.claude_error {
            lines.push(Line::styled(
                format!("Claude 不可用 / 旧状态过期：{}", safe(error)),
                Style::default().fg(Color::DarkGray),
            ));
        }
    }
    if let Some(error) = &app.snapshot.claude_notification_error {
        lines.push(Line::styled(
            safe(error),
            Style::default().fg(Color::Yellow),
        ));
    }
    for session in claude {
        let stale = app.snapshot.claude_error.is_some() || is_stale(app.snapshot.claude_checked);
        lines.push(Line::styled(
            format!(
                "Claude · {} · {}{}",
                safe(session.title()),
                safe(&session.label()),
                if stale { "（状态过期）" } else { "" }
            ),
            claude_style(session, &app.snapshot),
        ));
        if app.metadata {
            lines.push(field("ID", session.id().unwrap_or("未知")));
            lines.push(field("类型", &session.kind));
            lines.push(field("目录", &session.cwd.display().to_string()));
        }
    }
    if shared_error.is_none()
        && let Some(error) = &app.snapshot.antigravity_error
    {
        lines.push(Line::styled(
            format!("Agy 状态不可用：{}", safe(error)),
            Style::default().fg(Color::DarkGray),
        ));
    }
    if let Some(error) = &app.snapshot.antigravity_notification_error {
        lines.push(Line::styled(
            safe(error),
            Style::default().fg(Color::Yellow),
        ));
    }
    for session in antigravity {
        let stale =
            app.snapshot.antigravity_error.is_some() || is_stale(app.snapshot.antigravity_checked);
        lines.push(Line::styled(
            format!(
                "{} · {} · {}{}",
                if session.is_subagent() {
                    "Agy subagent"
                } else {
                    "Agy"
                },
                safe(session.title()),
                safe(session.label()),
                if stale { "（状态过期）" } else { "" }
            ),
            agy_style(session, &app.snapshot),
        ));
        if app.metadata {
            if let Some(parent) = session.parent() {
                lines.push(field("父级", parent));
            }
            lines.push(field("ID", session.id()));
            lines.push(field("目录", &session.cwd.display().to_string()));
        }
    }
    if let Some(thread) = selected.map(|index| sessions[index]) {
        let stale = app.snapshot.codex_error.is_some() || is_stale(app.snapshot.codex_checked);
        lines.push(Line::styled(
            format!(
                "{} · {} · {}{}",
                if thread.is_subagent() {
                    "Codex subagent"
                } else {
                    "Codex"
                },
                safe(thread.title()),
                safe(&thread.label()),
                if stale { "（状态过期）" } else { "" }
            ),
            status_style(thread, stale),
        ));
        lines.push(Line::from(vec![
            Span::styled("模型  ", Style::default().fg(Color::DarkGray)),
            Span::raw(safe(thread.model.as_deref().unwrap_or("未知"))),
            Span::styled("    推理  ", Style::default().fg(Color::DarkGray)),
            Span::raw(safe(thread.reasoning_effort.as_deref().unwrap_or("未设置"))),
        ]));
        lines.push(field(
            "更新",
            &format!("{} · 北京时间", beijing_time(thread.updated_at)),
        ));
        lines.push(Line::default());
        lines.push(Line::styled(
            "最近轮次",
            Style::default().add_modifier(Modifier::BOLD),
        ));
        if app.detail {
            match &app.snapshot.turn {
                Some((id, result)) if id == &thread.id => match result {
                    Ok(text) => lines.extend(text.lines().map(|line| Line::from(safe(line)))),
                    Err(error) => lines.push(Line::styled(
                        format!("读取失败：{}", safe(error)),
                        Style::default().fg(Color::Red),
                    )),
                },
                _ => lines.push(Line::from("正在读取…")),
            }
        } else {
            lines.push(Line::styled(
                "在详情区按 Enter 查看",
                Style::default().fg(Color::DarkGray),
            ));
        }
        if app.metadata {
            lines.push(Line::default());
            lines.push(field("ID  ", &thread.id));
            lines.push(field("来源", &thread.source.to_string()));
            lines.push(field(
                "创建",
                &format!("{} · 北京时间", beijing_time(thread.created_at)),
            ));
            if let Some(parent) = &thread.parent_thread_id {
                lines.push(field("父级", parent));
            }
        }
    } else if no_sessions || (app.history && sessions.is_empty()) {
        lines.push(Line::styled(
            if app.history {
                "暂无匹配的 Codex 会话"
            } else {
                "暂无关联会话"
            },
            Style::default().fg(Color::DarkGray),
        ));
    }
    if app.history {
        lines.push(Line::default());
        lines.push(Line::styled(
            format!(
                "历史已扫描 {} 条 / {} 页 · {}",
                app.snapshot.history_scanned,
                app.snapshot.history_pages,
                if app.snapshot.history_more {
                    "] 下一页"
                } else {
                    "已到末页"
                }
            ),
            Style::default().fg(Color::DarkGray),
        ));
        if let Some(error) = &app.snapshot.history_error {
            lines.push(Line::styled(
                format!("历史读取失败：{}", safe(error)),
                Style::default().fg(Color::Red),
            ));
        }
    }
    if !no_sessions && !state_section.is_empty() {
        lines.push(Line::default());
        lines.extend(state_section);
    }
    frame.render_widget(
        Paragraph::new(Text::from(lines))
            .scroll((app.scroll, 0))
            .wrap(Wrap { trim: false }),
        portions[2],
    );
}

fn form_area(area: Rect, form: &super::form::Form) -> Rect {
    let (max_width, max_height) = if form.deletion.is_some() {
        (78, 22)
    } else {
        (72, 20)
    };
    let width = area.width.saturating_sub(4).min(max_width);
    let height = area.height.saturating_sub(2).min(max_height);
    Rect::new(
        area.x + (area.width - width) / 2,
        area.y + (area.height - height) / 2,
        width,
        height,
    )
}

fn draw_form(frame: &mut Frame, area: Rect, form: &super::form::Form) {
    let area = form_area(area, form);
    if let Some(deletion) = &form.deletion {
        let border = block(" 删除任务 ".into(), true).title_alignment(Alignment::Center);
        let inner = border.inner(area);
        frame.render_widget(Clear, area);
        frame.render_widget(border, area);
        let compact = inner.height < 14;
        let rows = Layout::vertical([
            Constraint::Length(if compact { 2 } else { 4 }),
            Constraint::Length(2),
            Constraint::Min(1),
            Constraint::Length(1),
            Constraint::Length(if compact { 2 } else { 3 }),
        ])
        .split(inner);
        let identity = format!(
            "项目：{} · 任务：{}\n分支：{}\nWorktree：{}",
            safe(form.project.as_deref().unwrap_or_default()),
            safe(&form.fields[0]),
            safe(&deletion.branch),
            safe(&deletion.path.to_string_lossy())
        );
        frame.render_widget(
            Paragraph::new(identity)
                .alignment(Alignment::Center)
                .wrap(Wrap { trim: false }),
            rows[0],
        );
        for (i, (label, checked)) in [
            ("删除本地分支", deletion.delete_branch),
            ("同时删除被忽略文件", deletion.delete_ignored),
        ]
        .iter()
        .enumerate()
        {
            let selected = deletion.option == i;
            let style = if selected {
                Style::default()
                    .bg(Color::DarkGray)
                    .fg(Color::Cyan)
                    .add_modifier(Modifier::BOLD)
            } else {
                Style::default()
            };
            frame.render_widget(
                Paragraph::new(format!(
                    "{} [{}] {label}",
                    if selected { "›" } else { " " },
                    if *checked { "x" } else { " " }
                ))
                .alignment(Alignment::Center)
                .style(style),
                Rect {
                    y: rows[1].y + i as u16,
                    height: 1,
                    ..rows[1]
                },
            );
        }
        let mut details = Vec::new();
        if let Some(error) = &form.error {
            details.push(if form.operation_started {
                format!(
                    "删除失败：{}\n可能已完成部分清理；请检查后重试。",
                    safe(error)
                )
            } else {
                format!(
                    "查询失败：{}\n尚未执行删除，可重试查询或取消。",
                    safe(error)
                )
            });
        }
        details.push(format!(
            "Worktree：{}",
            safe(&deletion.path.to_string_lossy())
        ));
        details.push(format!(
            "删除窗口、Worktree 和任务记录{}。",
            if !deletion.delete_branch {
                "，保留分支"
            } else {
                "及本地分支"
            }
        ));
        if !deletion.delete_branch {
            details.push("保留分支时跳过合并/推送检查。".into());
        } else {
            details.push("不检查合并和推送状态，未合并或未推送的本地提交也会随分支删除。".into());
        }
        if !deletion.ignored.is_empty() {
            details.push(format!(
                "被忽略文件/目录（目录内全部内容）：\n{}",
                deletion
                    .ignored
                    .iter()
                    .map(|s| safe(s))
                    .collect::<Vec<_>>()
                    .join("\n")
            ));
        }
        frame.render_widget(
            Paragraph::new(details.join("\n"))
                .alignment(Alignment::Center)
                .wrap(Wrap { trim: false })
                .scroll((form.scroll, 0)),
            rows[2],
        );
        let buttons = if form.busy() {
            form.progress.clone()
        } else {
            format!(
                "{}[ 取消 ]    {}[ 确认删除 ]",
                if deletion.confirm { "  " } else { "› " },
                if deletion.confirm { "› " } else { "  " }
            )
        };
        frame.render_widget(
            Paragraph::new(buttons)
                .alignment(Alignment::Center)
                .style(Style::default().fg(Color::Cyan)),
            rows[3],
        );
        let hint = if form.reading() {
            "正在查询… Esc 取消"
        } else if compact {
            "↑↓ 选项 · 空格勾选 · Tab 按钮\nEnter 执行 · Esc 取消 · PgUp/Dn 滚动"
        } else {
            "↑↓ / j k 选择选项 · 空格切换\nTab / ←→ 切换按钮 · Enter 执行 · Esc 取消\nPgUp/PgDn 滚动清单及错误"
        };
        frame.render_widget(
            Paragraph::new(hint)
                .alignment(Alignment::Center)
                .style(Style::default().fg(Color::Gray)),
            rows[4],
        );
        return;
    }
    if let Some(existing) = &form.existing {
        let border = block(" 使用已有分支 ".into(), true);
        let inner = border.inner(area);
        frame.render_widget(Clear, area);
        frame.render_widget(border, area);
        let rows = Layout::vertical([Constraint::Min(1), Constraint::Length(3)]).split(inner);
        let source_hint = if existing.branches.len() > 1 {
            format!(
                "↑↓ 选择来源（{}/{}） · PgUp/PgDn 滚动",
                existing.selected + 1,
                existing.branches.len()
            )
        } else {
            "PgUp/PgDn 滚动说明".into()
        };
        frame.render_widget(
            Paragraph::new(format!(
                "分支 {} 已存在，是否使用它创建任务？\n保留已有提交，忽略起点分支；远端来源建立跟踪。\n{}",
                safe(existing.branches[existing.selected].label()),
                source_hint,
            )).wrap(Wrap { trim: false }).scroll((form.scroll, 0)),
            rows[0],
        );
        frame.render_widget(
            Paragraph::new(if form.reading() {
                form.progress.clone()
            } else {
                format!(
                    "{}取消    {}使用分支\nTab / ←→ 切换 · Enter 确认\nEsc 返回表单",
                    if existing.confirmed { "  " } else { "› " },
                    if existing.confirmed { "› " } else { "  " },
                )
            }),
            rows[1],
        );
        return;
    }
    if let Some(project) = &form.project {
        draw_task_form(frame, area, form, project);
        return;
    }
    let border = block(" 登记已有仓库 ".into(), true);
    let inner = border.inner(area).inner(ratatui::layout::Margin::new(1, 0));
    frame.render_widget(Clear, area);
    frame.render_widget(border, area);
    let sections = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(2),
        Constraint::Length(2),
        Constraint::Min(1),
        Constraint::Length(2),
    ])
    .split(inner);
    frame.render_widget(
        Paragraph::new("登记已有 Git 仓库").style(Style::default().add_modifier(Modifier::BOLD)),
        sections[0],
    );
    let labels = ["仓库路径（~ / 相对路径）", "项目别名"];
    for (i, label) in labels.iter().enumerate() {
        let style = if form.field == i {
            Style::default()
                .fg(Color::Cyan)
                .add_modifier(Modifier::BOLD)
        } else {
            Style::default()
        };
        draw_form_field(frame, sections[i + 1], form, i, label, style);
    }
    frame.render_widget(
        Paragraph::new(if form.reading() {
            "正在查询… Esc 取消"
        } else if form.busy() {
            "正在执行，请等待…\n执行期间不强制取消，避免中断写操作。"
        } else if form.completing_path() {
            "↑↓ 选目录 · Tab 补全/切字段\nEnter 下一步 · Esc 取消"
        } else {
            "Enter 登记 · Esc 取消\nShift+Tab 返回 · PgUp/Dn 滚动"
        }),
        sections[4],
    );
    if form.completing_path() && form.error.is_none() && !form.directories.is_empty() {
        let items = form
            .directories
            .iter()
            .map(|path| {
                format!(
                    "{}/",
                    path.trim_end_matches('/')
                        .rsplit('/')
                        .next()
                        .unwrap_or(path)
                )
            })
            .map(|text| Line::from(safe(&text)))
            .collect();
        if sections[3].height < 3 {
            let mut state = ListState::default().with_selected(Some(form.directory_selection));
            frame.render_stateful_widget(
                List::new(items)
                    .highlight_style(Style::default().bg(Color::DarkGray))
                    .highlight_symbol("› "),
                sections[3],
                &mut state,
            );
        } else {
            list(
                frame,
                sections[3],
                " 本地目录 · Tab 补全 ".into(),
                items,
                Some(form.directory_selection),
                true,
            );
        }
        return;
    }
    let message = match &form.error {
        Some(error) if form.operation_started => format!(
            "操作失败：{}\n已创建的资源会保留；修正输入或处理错误后可重试。",
            safe(error)
        ),
        Some(error) => format!("请检查输入：{}", safe(error)),
        None if form.completing_path() && form.directory_error.is_some() => format!(
            "路径补全失败：{}",
            safe(form.directory_error.as_deref().unwrap())
        ),
        None => {
            "登记已有 Git 仓库；未初始化时自动初始化，不克隆、不创建空仓库。已有登记复用原别名。"
                .into()
        }
    };
    frame.render_widget(
        Paragraph::new(message)
            .wrap(Wrap { trim: false })
            .scroll((form.scroll, 0))
            .style(Style::default().fg(if form.error.is_some() {
                Color::Red
            } else {
                Color::Gray
            })),
        sections[3],
    );
}

fn draw_form_field(
    frame: &mut Frame,
    area: Rect,
    form: &super::form::Form,
    index: usize,
    label: &str,
    style: Style,
) {
    let focused = form.field == index;
    frame.render_widget(
        Paragraph::new(format!("{} {label}", if focused { "›" } else { " " })).style(style),
        Rect { height: 1, ..area },
    );
    if area.height > 1 {
        let mut value = Line::from(format!(
            "{}{}",
            safe(&form.fields[index]),
            if focused && !form.busy() { "▏" } else { "" }
        ));
        if index == 0
            && form.fields[0].is_empty()
            && let Some(suggestion) = &form.suggestion
        {
            value.spans.push(Span::styled(
                format!(
                    "{}  ← Enter 使用当前仓库",
                    safe(&tilde(std::path::Path::new(suggestion)))
                ),
                Style::default().fg(Color::Gray),
            ));
        }
        let offset = value
            .width()
            .saturating_sub(area.width as usize)
            .min(u16::MAX as usize) as u16;
        frame.render_widget(
            Paragraph::new(value)
                .style(style.bg(Color::DarkGray))
                .scroll((0, offset)),
            Rect {
                y: area.y + 1,
                height: 1,
                ..area
            },
        );
    }
}

fn draw_task_form(frame: &mut Frame, area: Rect, form: &super::form::Form, project: &str) {
    let border = block(" 新建任务 ".into(), true);
    let inner = border.inner(area).inner(ratatui::layout::Margin::new(1, 0));
    frame.render_widget(Clear, area);
    frame.render_widget(border, area);
    let sections = Layout::vertical([
        Constraint::Length(1),
        Constraint::Length(if inner.height >= 14 { 1 } else { 0 }),
        Constraint::Length(2),
        Constraint::Min(1),
        Constraint::Length(2),
        Constraint::Length(1),
        Constraint::Length(2),
    ])
    .split(inner);
    frame.render_widget(
        Paragraph::new(format!("项目：{}", safe(project)))
            .style(Style::default().add_modifier(Modifier::BOLD)),
        sections[0],
    );
    let base_label = if form
        .branches
        .iter()
        .any(|branch| branch.name == form.fields[0])
    {
        "起点分支（复用时忽略）"
    } else if !form.fetch_base {
        "起点分支（本地）"
    } else {
        "起点分支（读取其 upstream）"
    };
    for (i, (label, area)) in [("任务名", sections[2]), (base_label, sections[4])]
        .into_iter()
        .enumerate()
    {
        let style = Style::default().fg(if form.field == i {
            Color::Cyan
        } else {
            Color::Gray
        });
        draw_form_field(frame, area, form, i, label, style);
    }
    if form.completing_branch() && form.error.is_none() && form.branch_error.is_none() {
        let items: Vec<_> = form
            .matching_branches()
            .map(|branch| ListItem::new(safe(branch.label())))
            .collect();
        if items.is_empty() {
            frame.render_widget(Paragraph::new("无匹配分支，将新建分支"), sections[3]);
        } else {
            let mut widget = List::new(items)
                .highlight_style(Style::default().bg(Color::DarkGray))
                .highlight_symbol("› ");
            if sections[3].height >= 3 {
                widget = widget.block(block(" 已有分支 · 选作任务 ".into(), true));
            }
            let mut state = ListState::default().with_selected(form.branch_selection);
            frame.render_stateful_widget(widget, sections[3], &mut state);
        }
    } else {
        let message = match &form.error {
            Some(error) if form.operation_started => {
                format!(
                    "操作失败：{}。若已有资源和记录则保留；已登记任务请使用 open，尚未创建时可修复后重试。",
                    safe(error)
                )
            }
            Some(error) => format!("请检查输入：{}", safe(error)),
            None if form.busy() => form.progress.clone(),
            None if form.completing_branch() && form.branch_error.is_some() => format!(
                "读取分支失败：{}",
                safe(form.branch_error.as_deref().unwrap())
            ),
            None => "创建成功后直接进入工作台，Ctrl-W d 返回导航。".into(),
        };
        frame.render_widget(
            Paragraph::new(message)
                .wrap(Wrap { trim: false })
                .scroll((form.scroll, 0))
                .style(Style::default().fg(if form.error.is_some() {
                    Color::Red
                } else {
                    Color::Gray
                })),
            sections[3],
        );
    }
    frame.render_widget(
        Paragraph::new(format!(
            "[{}] 更新远端 base（复用已有分支时忽略）",
            if form.fetch_base { "x" } else { " " }
        ))
        .style(Style::default().fg(if form.field == 2 {
            Color::Cyan
        } else {
            Color::Gray
        })),
        sections[5],
    );
    frame.render_widget(
        Paragraph::new(if form.reading() {
            "正在查询… Esc 取消"
        } else if form.busy() {
            "执行期间请等待，避免中断写操作。"
        } else if form.completing_branch() {
            if form.branch_selection.is_some() {
                "↑↓ 选择 · Tab 填入\nEnter 选中并确认 · Esc 取消"
            } else {
                "↑↓ 选择 · Tab 填入\nEnter 按输入创建 · Esc 取消"
            }
        } else {
            "Tab 切字段 · 空格勾选 · Enter 创建\nEsc 取消 · PgUp/PgDn 滚动"
        })
        .wrap(Wrap { trim: false }),
        sections[6],
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};
    use serde_json::json;

    #[test]
    fn form_selection_uses_only_the_visible_dialog_in_all_four_forms() {
        use super::super::form::{Deletion, ExistingBranch, Form};
        let mut app = fixture();
        let mut existing = Form::task("alpha".into(), "main".into());
        existing.existing = Some(ExistingBranch {
            branches: vec![crate::config::BranchStart {
                reference: "refs/heads/existing".into(),
                commit: "abc".into(),
            }],
            common: "/tmp/repo".into(),
            selected: 0,
            confirmed: false,
        });
        let mut deletion = Form::task("alpha".into(), "main".into());
        deletion.deletion = Some(Deletion {
            branch: "task".into(),
            path: "/tmp/task".into(),
            expected: "abc".into(),
            delete_branch: true,
            delete_ignored: true,
            ignored: vec![],
            ignored_ready: true,
            confirm: false,
            option: 0,
        });
        for form in [
            Form::project(),
            Form::task("alpha".into(), "main".into()),
            existing,
            deletion,
        ] {
            app.form = Some(form);
            for (width, height) in [(38, 12), (80, 24), (140, 36)] {
                let buffer = render(&app, width, height, |frame, _, app| super::draw(frame, app));
                let regions = selection_regions(buffer.area, &app);
                let inner = form_area(buffer.area, app.form.as_ref().unwrap())
                    .inner(ratatui::layout::Margin::new(1, 1));
                assert_eq!(regions, vec![inner]);
                assert!(!inner.contains((0, 0).into()));
                let mut selection =
                    super::super::selection::Selection::new(&buffer, inner, inner.x, inner.y);
                selection.update(width - 1, height - 1);
                let copied = selection.text();
                assert!(!copied.is_empty());
                for background in ["Console", "全局 Agent", "│", "┌", "┘"] {
                    assert!(!copied.contains(background), "{copied}");
                }
            }
        }
    }

    #[test]
    fn task_dialog_is_centered_and_preserves_background_and_selection() {
        let mut app = fixture();
        let selected = (app.project.clone(), app.task.clone());
        app.snapshot.repos.reverse();
        app.reconcile();
        assert_eq!(selected, (app.project.clone(), app.task.clone()));
        app.form = Some(super::super::form::Form::task(
            "alpha".into(),
            "main".into(),
        ));
        for (width, height) in [(38, 12), (65, 24), (100, 30), (140, 40)] {
            let buffer = render(&app, width, height, |frame, _, app| super::draw(frame, app));
            let output = text(&buffer);
            for expected in [
                "新建任务",
                "项目：alpha",
                "任务名",
                "起点分支",
                "Enter 按输入创建",
                "Esc 取消",
            ] {
                assert!(
                    output.contains(expected),
                    "{width}×{height}: {expected}\n{output}"
                );
            }
            let popup_width = (width - 4).min(72);
            let popup_height = (height - 2).min(20);
            let x = (width - popup_width) / 2;
            let y = (height - popup_height) / 2;
            assert_eq!(buffer[(x, y)].symbol(), "┌");
            assert_eq!(
                buffer[(x + popup_width - 1, y + popup_height - 1)].symbol(),
                "┘"
            );
            // 小屏弹窗可遮住标签文字，标签栏下方的面板边框仍保留导航背景。
            assert!(output.lines().nth(1).unwrap().starts_with("┌"), "{output}");
            if y >= 3 {
                assert!(output.contains("Console") && output.contains("Agent"));
            }
        }
    }

    #[test]
    fn project_dialog_keeps_candidates_errors_and_actions_visible() {
        let mut app = fixture();
        app.form = Some(super::super::form::Form::project());
        for (width, height) in [(38, 12), (65, 24), (100, 30), (140, 40)] {
            let form = app.form.as_mut().unwrap();
            form.error = None;
            form.directories = vec!["/projects/alpha/".into(), "/projects/beta/".into()];
            form.directory_selection = 1;
            let buffer = render(&app, width, height, |frame, _, app| super::draw(frame, app));
            let output = text(&buffer);
            for expected in [
                "登记已有仓库",
                "仓库路径",
                "项目别名",
                "beta/",
                "Enter 下一步",
                "Esc 取消",
            ] {
                assert!(
                    output.contains(expected),
                    "{width}×{height}: {expected}\n{output}"
                );
            }
            let x = (width - (width - 4).min(72)) / 2;
            let y = (height - (height - 2).min(20)) / 2;
            assert_eq!(buffer[(x, y)].symbol(), "┌");
            app.form.as_mut().unwrap().error = Some("目录不存在".into());
            let output = text(&render(&app, width, height, |frame, _, app| {
                super::draw(frame, app)
            }));
            assert!(output.contains("目录不存在"));
            assert!(output.contains("Esc 取消"));
            assert!(!output.contains("beta/"));
        }
    }

    #[test]
    fn branch_picker_keeps_selection_and_actions_visible_on_small_screens() {
        let mut app = fixture();
        let mut form = super::super::form::Form::task("alpha".into(), "".into());
        form.field = 0;
        form.branches = (0..30)
            .map(|i| {
                let name = format!("feature/{i:02}");
                super::super::form::BranchCandidate {
                    reference: format!("refs/heads/{name}"),
                    name,
                }
            })
            .collect();
        form.branch_selection = Some(29);
        app.form = Some(form);
        for (width, height) in [(38, 12), (65, 24), (100, 30)] {
            let output = text(&render(&app, width, height, |frame, _, app| {
                super::draw(frame, app)
            }));
            for expected in ["feature/29", "Tab 填入", "Enter 选中并确认", "Esc 取消"] {
                assert!(
                    output.contains(expected),
                    "{width}×{height}: {expected}\n{output}"
                );
            }
        }
        app.form.as_mut().unwrap().fields[0] = "absent".into();
        assert!(
            text(&render(&app, 65, 24, |frame, _, app| super::draw(
                frame, app
            )))
            .contains("无匹配分支，将新建分支")
        );
        app.form.as_mut().unwrap().branch_error = Some("读取失败".into());
        assert!(
            text(&render(&app, 65, 24, |frame, _, app| super::draw(
                frame, app
            )))
            .contains("读取分支失败")
        );
    }

    fn fixture() -> App {
        let mut app = App::new("/alpha".into());
        app.monitor_idle = true;
        app.snapshot.codex_error = None;
        app.snapshot.codex_checked = Some(Instant::now());
        for (project, status) in [("alpha", "idle"), ("beta", "active")] {
            let path = std::path::PathBuf::from(format!("/{project}"));
            app.snapshot.repos.push(data::Repo {
                name: project.into(),
                path: path.clone(),
                error: None,
                context: None,
                tasks: vec![data::Task {
                    name: "main".into(),
                    path: path.clone(),
                    branch: "main".into(),
                    git: "干净".into(),
                    window: "已打开".into(),
                    error: None,
                    task_state: None,
                    checked: None,
                }],
            });
            app.snapshot.threads.push(serde_json::from_value(json!({
                "id": format!("{project}-full-id"), "cwd": path,
                "status": {"type": status, "activeFlags": []},
                "name": format!("{project} 会话"), "model": "test-model", "reasoningEffort": "high",
                "source": "cli", "updatedAt": 1, "createdAt": 1,
            })).unwrap());
            app.snapshot
                .associations
                .insert(format!("{project}-full-id"), (project.into(), path));
        }
        app.reconcile();
        app
    }

    #[test]
    fn global_health_distinguishes_loading_partial_and_offline() {
        let mut s = App::new("/alpha".into()).snapshot;
        assert_eq!(health(&s), ("正在读取 Agent…", Color::DarkGray));
        let now = Instant::now();
        s.codex_checked = Some(now);
        s.claude_checked = Some(now);
        s.antigravity_checked = Some(now);
        assert_eq!(health(&s), ("Agent 正常", Color::DarkGray));
        s.antigravity_checked = Some(now - Duration::from_secs(31));
        assert_eq!(health(&s), ("部分 Agent 过期", Color::Yellow));
        s.claude_checked = s.antigravity_checked;
        s.codex_checked = s.antigravity_checked;
        assert_eq!(workbench_summary(&s), "状态过期");
        s.codex_error = Some("offline".into());
        s.claude_checked = Some(now);
        assert_eq!(health(&s), ("部分 Agent 异常", Color::Yellow));
        assert_eq!(workbench_summary(&s), "无会话");
        s.claude_error = s.codex_error.clone();
        s.antigravity_error = s.codex_error.clone();
        assert_eq!(health(&s), ("Agent 不可用", Color::Red));
        assert_eq!(workbench_summary(&s), "连接异常");
    }

    #[test]
    fn global_header_and_workbench_only_summarize_fresh_associated_sessions() {
        let mut app = fixture();
        app.snapshot.threads.push(
            serde_json::from_value(json!({
                "id":"child","cwd":"/beta","parentThreadId":"beta-full-id",
                "source":{"subAgent":{"thread_spawn":{"parent_thread_id":"beta-full-id"}}},
                "status":{"type":"active","activeFlags":[]}
            }))
            .unwrap(),
        );
        app.snapshot
            .associations
            .insert("child".into(), ("beta".into(), "/beta".into()));
        app.snapshot.associations.remove("alpha-full-id");
        let header = |app: &App| {
            text(&render(app, 160, 30, |frame, _, app| draw(frame, app)))
                .lines()
                .next()
                .unwrap()
                .to_owned()
        };
        assert_eq!(workbench_summary(&app.snapshot), "运行中 1");
        assert!(header(&app).contains("Agent 运行中 1"));
        app.snapshot.codex_error = Some("offline".into());
        assert!(header(&app).contains("Agent 未知 / 旧值过期"));
        app.snapshot.claude_checked = Some(Instant::now());
        assert!(!header(&app).contains("旧值过期"));
        assert_eq!(workbench_summary(&app.snapshot), "无会话");
        app.snapshot.threads.clear();
        let output = text(&render(&app, 100, 20, monitor));
        assert!(output.contains("Codex 状态不可用") && output.contains("正在读取 Agy"));
        app.snapshot.antigravity_checked = Some(Instant::now());
        app.snapshot.codex_error = None;
        assert!(text(&render(&app, 100, 20, monitor)).contains("暂无关联会话"));
    }

    #[test]
    fn idle_folding_preserves_active_children_and_project_freshness() {
        let mut app = fixture();
        app.monitor_idle = false;
        let folded = text(&render(&app, 100, 30, monitor));
        assert!(folded.contains("已折叠"));
        assert!(!folded.contains("alpha 会话"));
        assert!(folded.contains("beta 会话"));
        let child: crate::codex::Thread = serde_json::from_value(json!({
            "id":"child", "cwd":"/alpha", "parentThreadId":"alpha-full-id",
            "agentNickname":"Scout", "status":{"type":"active","activeFlags":[]}
        }))
        .unwrap();
        app.snapshot.threads.push(child);
        app.snapshot
            .associations
            .insert("child".into(), ("alpha".into(), "/alpha".into()));
        let expanded = text(&render(&app, 100, 30, monitor));
        assert!(expanded.contains("subagent"));
        assert!(expanded.find("alpha 会话").unwrap() < expanded.find("Scout").unwrap());
        assert!(text(&render(&app, 100, 15, projects)).contains("运行中 1"));
        app.snapshot.codex_error = Some("offline".into());
        assert!(!text(&render(&app, 100, 15, projects)).contains("运行中"));
        assert!(text(&render(&app, 100, 30, monitor)).contains("过期"));
        app.snapshot.codex_error = None;
        app.snapshot.threads.last_mut().unwrap().status = json!({"type":"idle"});
        app.monitor_idle = true;
        assert!(text(&render(&app, 100, 30, monitor)).contains("Scout"));
    }

    #[test]
    fn recent_picker_updates_running_labels_without_moving_selection() {
        use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
        use twig_cli::notification::{RecentTask, TaskPicker};
        let mut app = fixture();
        let mut picker = TaskPicker::new(Ok(vec![
            RecentTask::new(("alpha".into(), "main".into())),
            RecentTask::new(("beta".into(), "main".into())),
        ]));
        picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &[]);
        picker.key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), &[]);
        let mut terminal = Terminal::new(TestBackend::new(85, 20)).unwrap();
        let mut draw = |snapshot: &data::Snapshot| {
            let running =
                (fresh_sources(snapshot) != (false, false, false)).then(|| running_tasks(snapshot));
            terminal
                .draw(|frame| picker.draw(frame, &[], running.as_ref()))
                .unwrap();
            text(terminal.backend().buffer())
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        };
        let active = "› 主工作目录 beta 运行中";
        let rendered = draw(&app.snapshot);
        assert!(rendered.contains("状态"), "{rendered}");
        assert!(rendered.contains(active));
        app.snapshot.threads[1].status = json!({"type":"idle"});
        assert!(!draw(&app.snapshot).contains("运行中"));
        app.snapshot.threads.push(
            serde_json::from_value(json!({
                "id":"child", "cwd":"/beta", "parentThreadId":"beta-full-id",
                "status":{"type":"active","activeFlags":[]}
            }))
            .unwrap(),
        );
        app.snapshot
            .associations
            .insert("child".into(), ("beta".into(), "/beta".into()));
        assert!(draw(&app.snapshot).contains(active));
        app.snapshot.codex_checked = Some(Instant::now() - Duration::from_secs(30));
        let stale = draw(&app.snapshot);
        assert!(!stale.contains("运行中"));
        assert!(stale.contains("› 主工作目录 beta"));
        app.snapshot.codex_checked = Some(Instant::now());
        app.snapshot.codex_error = Some("offline".into());
        assert!(!draw(&app.snapshot).contains("运行中"));
        app.snapshot.codex_error = None;
        app.snapshot.threads.last_mut().unwrap().status =
            json!({"type":"active","activeFlags":["waitingOnApproval"]});
        assert!(!draw(&app.snapshot).contains("运行中"));

        // Codex 离线时，Claude 与 Antigravity（含仅 subagent 活跃）仍各自独立显示运行中
        app.snapshot.codex_error = Some("offline".into());
        app.snapshot.claude = vec![
            serde_json::from_value(json!({
                "cwd": "/beta",
                "kind": "cli",
                "startedAt": 1,
                "sessionId": "claude-1",
                "status": "busy"
            }))
            .unwrap(),
        ];
        app.snapshot
            .claude_associations
            .insert("session:claude-1".into(), ("beta".into(), "/beta".into()));
        app.snapshot.claude_checked = Some(Instant::now());
        assert!(draw(&app.snapshot).contains(active));
        app.snapshot.claude_checked = Some(Instant::now() - Duration::from_secs(30));
        assert!(!draw(&app.snapshot).contains("运行中"));

        app.snapshot.antigravity = vec![
            crate::antigravity::Session {
                conversation_id: "agy-root".into(),
                root_conversation_id: None,
                cwd: "/beta".into(),
                model_name: None,
                status: twig_cli::notification::AntigravityState::Idle,
                started_at: 1,
                updated_at: 2,
                completed_seq: 0,
                waiting_seq: 0,
                pid: None,
                pid_starttime: None,
            },
            crate::antigravity::Session {
                conversation_id: "agy-sub".into(),
                root_conversation_id: Some("agy-root".into()),
                cwd: "/beta".into(),
                model_name: None,
                status: twig_cli::notification::AntigravityState::Busy,
                started_at: 1,
                updated_at: 2,
                completed_seq: 0,
                waiting_seq: 0,
                pid: None,
                pid_starttime: None,
            },
        ];
        app.snapshot
            .antigravity_associations
            .insert("agy:agy-root".into(), ("beta".into(), "/beta".into()));
        app.snapshot
            .antigravity_associations
            .insert("agy:agy-sub".into(), ("beta".into(), "/beta".into()));
        app.snapshot.antigravity_checked = Some(Instant::now());
        assert!(draw(&app.snapshot).contains(active));
        // 同根会话下存在 Failed 且仍有 Busy subagent 时，弹窗仍应显示运行中
        app.snapshot.antigravity[0].status = twig_cli::notification::AntigravityState::Failed;
        assert!(draw(&app.snapshot).contains(active));
        app.snapshot.antigravity_error = Some("broken".into());
        assert!(!draw(&app.snapshot).contains("运行中"));
    }

    #[test]
    fn project_activity_counts_roots_not_active_descendants() {
        let mut app = fixture();
        for (id, parent) in [
            ("child1", "alpha-full-id"),
            ("child2", "alpha-full-id"),
            ("grandchild", "child1"),
        ] {
            app.snapshot.threads.push(
                serde_json::from_value(json!({
                    "id":id, "cwd":"/alpha", "parentThreadId":parent,
                    "status":{"type":"active","activeFlags":[]}
                }))
                .unwrap(),
            );
            app.snapshot
                .associations
                .insert(id.into(), ("alpha".into(), "/alpha".into()));
        }
        // 空闲父会话下的多个活跃子会话（含多层）合计为一组。
        assert_eq!(active_codex_groups(&app.snapshot, "alpha"), 1);
        app.project = Some("alpha".into());
        let task_summary = text(&render(&app, 120, 15, tasks));
        assert!(task_summary.contains("运行中 1"), "{task_summary}");
        assert!(!task_summary.contains("运行中 3"), "{task_summary}");
        assert!(!task_summary.contains("空闲 1"), "{task_summary}");
        app.snapshot.threads.last_mut().unwrap().status =
            json!({"type":"active","activeFlags":["waitingOnApproval"]});
        let task_summary = text(&render(&app, 120, 15, tasks));
        assert!(task_summary.contains("等待审批 1"), "{task_summary}");
        assert!(!task_summary.contains("运行中 1"), "{task_summary}");
        app.snapshot.threads[0].status = json!({"type":"active","activeFlags":[]});
        assert_eq!(active_codex_groups(&app.snapshot, "alpha"), 1);
        let mut another = app.snapshot.threads[0].clone();
        another.id = "another".into();
        app.snapshot.threads.push(another);
        app.snapshot
            .associations
            .insert("another".into(), ("alpha".into(), "/alpha".into()));
        assert_eq!(active_codex_groups(&app.snapshot, "alpha"), 2);
        app.snapshot.threads.retain(|t| t.id != "alpha-full-id");
        assert_eq!(active_codex_groups(&app.snapshot, "alpha"), 2);
        for thread in &mut app.snapshot.threads {
            thread.status = json!({"type":"idle"});
        }
        assert_eq!(active_codex_groups(&app.snapshot, "alpha"), 0);
    }

    fn render(app: &App, width: u16, height: u16, draw: fn(&mut Frame, Rect, &App)) -> Buffer {
        let mut terminal = Terminal::new(TestBackend::new(width, height)).unwrap();
        terminal
            .draw(|frame| draw(frame, frame.area(), app))
            .unwrap();
        terminal.backend().buffer().clone()
    }

    fn text(buffer: &Buffer) -> String {
        let mut text = String::new();
        for y in 0..buffer.area.height {
            let mut x = 0;
            while x < buffer.area.width {
                let symbol = buffer[(x, y)].symbol();
                text.push_str(symbol);
                x += Span::raw(symbol).width().max(1) as u16;
            }
            text.push('\n');
        }
        text
    }

    #[test]
    fn long_backend_error_keeps_search_visible() {
        let mut app = fixture();
        app.snapshot.delivery_error = Some(format!(
            "未读同步失败：Twig 后台不可用；请执行 twig --config /{}/registry.toml daemon start",
            "long-directory/".repeat(20)
        ));
        app.searching = true;
        app.search_input = "auth".into();
        for width in [38, 80, 140] {
            let screen = text(&render(&app, width, 24, |frame, _, app| {
                super::draw(frame, app)
            }));
            let lines: Vec<_> = screen.lines().collect();
            assert!(lines[22].starts_with("未读同步失败"));
            assert!(lines[23].starts_with("搜索：/auth"), "{screen}");
        }
    }

    #[test]
    fn global_monitor_is_independent_of_navigation_search_and_history() {
        let mut app = fixture();
        let before = render(&app, 55, 12, monitor);
        let output = text(&before);
        assert!(output.find("beta").unwrap() < output.find("alpha").unwrap());
        for focus in 0..3 {
            app.focus = focus;
            app.project = Some("beta".into());
            app.task = Some("/beta".into());
            app.filters = ["missing".into(), "missing".into(), "missing".into()];
            app.history = true;
            app.metadata = true;
            app.scroll = 12;
            app.reconcile();
            assert_eq!(before, render(&app, 55, 12, monitor));
        }
        app.snapshot.threads[1].status = json!({"type":"idle"});
        assert_ne!(before, render(&app, 55, 12, monitor));
    }

    #[test]
    fn task_provider_columns_split_hide_and_stack_on_narrow_screens() {
        let mut app = fixture();
        app.project = Some("alpha".into());
        app.task = Some("/alpha".into());
        app.snapshot.claude_checked = Some(Instant::now());
        let session: crate::claude::Session = serde_json::from_value(json!({
            "cwd":"/alpha", "kind":"interactive", "startedAt":1,
            "sessionId":"claude", "status":"busy"
        }))
        .unwrap();
        app.snapshot
            .claude_associations
            .insert(session.key().unwrap(), ("alpha".into(), "/alpha".into()));
        app.snapshot.claude.push(session);
        for width in 80..145 {
            let buffer = render(&app, width, 10, tasks);
            let codex_x = (0..width)
                .find(|&x| buffer[(x, 1)].symbol() == "C")
                .unwrap();
            let claude_x = (codex_x + 1..width)
                .find(|&x| buffer[(x, 1)].symbol() == "C")
                .unwrap();
            assert_eq!(
                claude_x - codex_x - 1,
                width - 1 - claude_x,
                "width={width}"
            );
            assert_eq!(buffer[(codex_x, 2)].symbol(), "空");
            assert_eq!(buffer[(claude_x, 2)].symbol(), "运");
        }
        let narrow_buffer = render(&app, 70, 10, tasks);
        let codex_status_x = (0..70)
            .find(|&x| narrow_buffer[(x, 2)].symbol() == "空")
            .unwrap();
        let claude_status_x = (0..70)
            .find(|&x| narrow_buffer[(x, 3)].symbol() == "运")
            .unwrap();
        assert_eq!(codex_status_x, claude_status_x);
        let wide = text(&render(&app, 100, 10, tasks));
        let header = wide.lines().find(|line| line.contains("Codex")).unwrap();
        assert!(header.contains("Claude"), "{wide}");
        let row = wide.lines().find(|line| line.contains("空闲 1")).unwrap();
        assert!(row.contains("运行中 1"), "{wide}");
        assert!(!row.contains("Codex") && !row.contains("Claude"));
        let narrow = text(&render(&app, 70, 10, tasks));
        assert!(
            narrow.lines().any(|line| line.contains("Codex  空闲 1")),
            "{narrow}"
        );
        assert!(
            narrow.lines().any(|line| line.contains("Claude 运行中 1")),
            "{narrow}"
        );
        app.snapshot.threads.clear();
        let only_claude = text(&render(&app, 100, 10, tasks));
        assert!(!only_claude.contains("Codex"));
        assert!(only_claude.contains("Claude") && only_claude.contains("运行中 1"));
        app.snapshot.claude.clear();
        let neither = text(&render(&app, 100, 10, tasks));
        assert!(
            !neither.contains("Codex") && !neither.contains("Claude") && !neither.contains("Agent")
        );
    }

    #[test]
    fn unread_stays_in_provider_columns_after_sessions_exit() {
        let mut app = fixture();
        app.project = Some("alpha".into());
        app.task = Some("/alpha".into());
        app.snapshot.threads.clear();
        for claude in [None, None, Some(twig_cli::notification::ClaudeState::Idle)] {
            app.notifications.receive(
                super::super::notifications::Completion {
                    claude,
                    antigravity: false,
                    antigravity_waiting: false,
                    message: false,
                    project: "alpha".into(),
                    task: "main".into(),
                    path: "/alpha".into(),
                },
                None,
            );
        }
        let wide = render(&app, 120, 10, tasks);
        let codex_x = (0..120).find(|&x| wide[(x, 1)].symbol() == "C").unwrap();
        let claude_x = (codex_x + 1..120)
            .find(|&x| wide[(x, 1)].symbol() == "C")
            .unwrap();
        let segment = |mut x, end| {
            let mut value = String::new();
            while x < end {
                let symbol = wide[(x, 2)].symbol();
                value.push_str(symbol);
                x += Span::raw(symbol).width().max(1) as u16;
            }
            value
        };
        assert!(!segment(0, codex_x).contains("未读"));
        assert!(segment(codex_x, claude_x).contains("[未读 2]"));
        assert!(segment(claude_x, 120).contains("[未读 1]"));
        let narrow = text(&render(&app, 70, 10, tasks));
        assert!(
            narrow
                .lines()
                .any(|line| line.contains("Codex") && line.contains("[未读 2]")),
            "{narrow}"
        );
        assert!(
            narrow
                .lines()
                .any(|line| line.contains("Claude") && line.contains("[未读 1]")),
            "{narrow}"
        );
        assert_eq!(app.notifications.count("alpha", None), 3);
        app.notifications
            .read("alpha", std::path::Path::new("/alpha"));
        let cleared = text(&render(&app, 120, 10, tasks));
        assert!(
            !cleared.contains("未读") && !cleared.contains("Codex") && !cleared.contains("Claude")
        );
    }

    #[test]
    fn mixed_summary_prioritizes_attention_and_counts_hidden_sessions() {
        let counts = std::collections::BTreeMap::from([
            ((3, "Claude 空闲".into()), (2, Style::default())),
            ((0, "Codex 等待审批".into()), (1, Style::default())),
        ]);
        let line = agent_summary(counts, 24);
        let output: String = line.spans.iter().map(|s| s.content.as_ref()).collect();
        assert!(output.contains("Codex 等待审批"), "{output}");
        assert!(output.contains("+2"), "{output}");
        assert!(!output.contains("Claude"), "{output}");
        assert!(line.width() <= 24);
    }

    #[test]
    fn absent_provider_does_not_mark_healthy_provider_stale() {
        let mut app = fixture();
        app.snapshot.claude_error = Some("not installed".into());
        let output = text(&render(&app, 100, 20, monitor));
        assert!(output.contains("Claude 不可用"));
        assert!(!output.contains("状态过期"));
        assert!(!output.contains("（过期）"));
    }

    #[test]
    fn background_claude_order_does_not_depend_on_cli_order() {
        let mut app = fixture();
        for id in ["job-z", "job-a"] {
            let session: crate::claude::Session = serde_json::from_value(json!({
                "cwd":"/alpha", "kind":"background", "startedAt":1,
                "id":id, "state":"working"
            }))
            .unwrap();
            app.snapshot
                .claude_associations
                .insert(session.key().unwrap(), ("alpha".into(), "/alpha".into()));
            app.snapshot.claude.push(session);
        }
        let ids: Vec<_> = claude_sessions(&app.snapshot, "alpha", None)
            .iter()
            .map(|s| s.id().unwrap())
            .collect();
        assert_eq!(ids, ["job-a", "job-z"]);
        let before = render(&app, 100, 20, monitor);
        let output = text(&before);
        assert!(output.find("job-a").unwrap() < output.find("job-z").unwrap());
        app.snapshot.claude.reverse();
        assert_eq!(before, render(&app, 100, 20, monitor));
    }

    #[test]
    fn claude_monitor_and_details_keep_multiple_sessions_and_provider_freshness() {
        let mut app = fixture();
        app.snapshot.claude_checked = Some(Instant::now());
        for (id, status) in [("claude-one", "busy"), ("claude-two", "waiting")] {
            let session: crate::claude::Session = serde_json::from_value(json!({
                "cwd":"/alpha", "kind":"interactive", "startedAt":1,
                "sessionId":id, "name":id, "status":status,
                "waitingFor":"permission prompt"
            }))
            .unwrap();
            app.snapshot
                .claude_associations
                .insert(session.key().unwrap(), ("alpha".into(), "/alpha".into()));
            app.snapshot.claude.push(session);
        }
        assert!(text(&render(&app, 100, 15, projects)).contains("运行中 2"));
        assert_eq!(
            global_summary(&app.snapshot),
            "等待处理 1 · 运行中 2 · 空闲 1"
        );
        app.monitor_idle = false;
        app.snapshot.claude[0].status = Some("idle".into());
        app.snapshot.claude[0].state = Some("done".into());
        assert!(!text(&render(&app, 100, 20, monitor)).contains("claude-one"));
        app.snapshot.claude[0].status = Some("busy".into());
        let before = render(&app, 100, 20, monitor);
        let output = text(&before);
        assert!(output.contains("claude-one") && output.contains("claude-two"));
        assert!(output.contains("Claude 等待处理"));
        app.history = true;
        app.filters = ["absent".into(), "absent".into(), "absent".into()];
        assert_eq!(before, render(&app, 100, 20, monitor));
        app.filters = Default::default();
        app.history = false;
        app.project = Some("alpha".into());
        app.task = Some("/alpha".into());
        let detail = text(&render(&app, 100, 30, sessions));
        assert!(detail.contains("claude-one") && detail.contains("claude-two"));
        app.snapshot.claude_notification_error = Some("Claude 提醒保存失败：disk full".into());
        let output = text(&render(&app, 100, 20, monitor));
        assert!(!output.contains("过期"));
        assert!(text(&render(&app, 100, 30, sessions)).contains("提醒保存失败"));
        let threads = std::mem::take(&mut app.snapshot.threads);
        let selected = app.thread.take();
        let detail = text(&render(&app, 100, 30, sessions));
        assert!(detail.contains("claude-one"));
        assert!(!detail.contains("暂无"));
        app.snapshot.threads = threads;
        app.thread = selected;
        app.snapshot.claude_error = Some("mock unavailable".into());
        let output = text(&render(&app, 100, 20, monitor));
        assert!(
            output
                .lines()
                .any(|line| line.contains("Claude") && line.contains("过期"))
        );
        assert!(
            !output
                .lines()
                .any(|line| line.contains("● Codex") && line.contains("过期"))
        );
        assert!(text(&render(&app, 100, 30, sessions)).contains("mock unavailable"));
        assert!(text(&render(&app, 55, 5, monitor)).contains("另有"));
    }

    #[test]
    fn monitor_marks_overflow_staleness_and_unavailable_service() {
        let mut app = fixture();
        let output = text(&render(&app, 55, 6, monitor));
        assert!(output.contains("beta 会话"));
        assert!(output.contains("另有 1 个会话"));
        assert!(!output.contains("alpha 会话"));
        app.snapshot.codex_error = Some("offline".into());
        assert!(text(&render(&app, 55, 8, monitor)).contains("Codex 不可用"));
        app.snapshot.threads.clear();
        assert!(text(&render(&app, 55, 8, monitor)).contains("Codex 不可用"));
    }

    #[test]
    fn monitor_groups_sessions_and_prioritizes_projects_and_tasks() {
        let mut app = fixture();
        let mut duplicate = app.snapshot.threads[0].clone();
        duplicate.id = "copyabcd-full-id".into();
        app.snapshot
            .associations
            .insert(duplicate.id.clone(), ("alpha".into(), "/alpha".into()));
        app.snapshot.threads.push(duplicate);
        let mut task = app.snapshot.repos[0].tasks[0].clone();
        task.name = "urgent".into();
        task.path = "/alpha/urgent".into();
        let mut thread = app.snapshot.threads[0].clone();
        thread.id = "urgent-session".into();
        thread.name = Some("需要确认".into());
        thread.cwd = task.path.clone();
        thread.status = json!({"type":"active", "activeFlags":["waitingOnUserInput"]});
        app.snapshot
            .associations
            .insert(thread.id.clone(), ("alpha".into(), task.path.clone()));
        app.snapshot.threads.push(thread);
        app.snapshot.repos[0].tasks.push(task);
        let output = text(&render(&app, 70, 18, monitor));
        assert!(output.find("alpha").unwrap() < output.find("beta").unwrap());
        assert!(output.find("├─ urgent").unwrap() < output.find("└─ main").unwrap());
        assert_eq!(output.matches("alpha 会话").count(), 2);
        assert!(output.contains("alpha-fu"));
        assert!(output.contains("copyabcd"));
        assert!(
            output
                .lines()
                .any(|line| line.contains("等待输入") && line.contains("需要确认"))
        );

        let app = fixture();
        let short = text(&render(&app, 55, 5, monitor));
        assert!(short.contains("另有 2 个会话"));
        assert!(!short.contains("beta"));
        let clipped = text(&render(&app, 55, 7, monitor));
        assert!(clipped.contains("beta 会话"));
        assert!(!clipped.contains("alpha"));
        assert!(clipped.contains("另有 1 个会话"));
    }

    #[test]
    fn footer_selection_freezes_only_status_and_is_disabled_in_overlays() {
        let mut app = fixture();
        app.message = Some("Codex 状态错误：连接中断".into());
        let mut buffer = render(&app, 80, 24, |frame, _, app| super::draw(frame, app));
        let area = *selection_regions(buffer.area, &app).last().unwrap();
        let mut selected = super::super::selection::Selection::new(&buffer, area, 2, 23);
        selected.select_click(3);
        assert_eq!(selected.text(), "Codex 状态错误：连接中断");
        app.message = Some("Codex 已连接".into());
        buffer = render(&app, 80, 24, |frame, _, app| super::draw(frame, app));
        selected.draw(&mut buffer);
        assert!(text(&buffer).contains("Codex 状态错误：连接中断"));
        assert!(
            text(&render(&app, 80, 24, |frame, _, app| super::draw(
                frame, app
            )))
            .contains("Codex 已连接")
        );
        app.help = true;
        assert!(selection_regions(buffer.area, &app).is_empty());
        app.help = false;
        app.searching = true;
        assert!(selection_regions(buffer.area, &app).is_empty());
    }

    #[test]
    fn monitor_selection_freezes_only_its_region_until_cleared() {
        for width in [80, 140] {
            let mut app = fixture();
            let buffer = render(&app, width, 30, |frame, _, app| super::draw(frame, app));
            let area = panels(buffer.area, &app)[3].inner(ratatui::layout::Margin::new(1, 1));
            assert!(selection_regions(buffer.area, &app).contains(&area));
            let mut selected =
                super::super::selection::Selection::new(&buffer, area, area.x, area.y);
            selected.update(width - 1, 29);
            let copied = selected.text();
            assert!(!copied.is_empty());
            assert!(!copied.contains('│'));
            app.message = Some("后台继续刷新".into());
            app.snapshot.codex_error = Some("模拟断连".into());
            app.snapshot.threads.clear();
            let mut updated = render(&app, width, 30, |frame, _, app| super::draw(frame, app));
            assert!(text(&updated).contains("Codex 不可用"));
            selected.draw(&mut updated);
            for y in area.y..area.bottom() {
                for x in area.x..area.right() {
                    assert_eq!(updated[(x, y)].symbol(), buffer[(x, y)].symbol());
                }
            }
            assert!(text(&updated).contains("后台继续刷新"));
            assert!(
                text(&render(&app, width, 30, |frame, _, app| super::draw(
                    frame, app
                )))
                .contains("Codex 不可用")
            );
        }
    }

    #[test]
    fn layout_keeps_monitor_visible_and_details_hide_metadata() {
        let mut app = fixture();
        for (width, height) in [(38, 12), (65, 22), (80, 24), (100, 30), (140, 40)] {
            for focus in 0..3 {
                app.focus = focus;
                let area = Rect::new(0, 0, width, height);
                let regions = selection_regions(area, &app);
                let monitor_area = panels(area, &app)[3].inner(ratatui::layout::Margin::new(1, 1));
                let monitor_visible = monitor_area.width > 0 && monitor_area.height > 0;
                assert_eq!(
                    regions.len(),
                    (if width >= 80 { 4 } else { 2 }) + usize::from(monitor_visible)
                );
                assert_eq!(regions.last(), Some(&Rect::new(0, height - 1, width, 1)));
                assert_eq!(regions.contains(&monitor_area), monitor_visible);
                let output = text(&render(&app, width, height, |frame, _, app| {
                    super::draw(frame, app)
                }));
                assert!(
                    output.contains("全局 Agent"),
                    "{width}x{height}, focus {focus}"
                );
            }
        }
        let output = text(&render(&app, 70, 25, sessions));
        assert!(output.contains("test-model"));
        assert!(!output.contains("alpha-full-id"));
        app.metadata = true;
        assert!(text(&render(&app, 70, 25, sessions)).contains("alpha-full-id"));
    }

    #[test]
    fn antigravity_sessions_render_in_tasks_monitor_and_details() {
        let mut app = fixture();
        app.project = Some("alpha".into());
        app.task = Some("/alpha".into());
        app.snapshot.antigravity = vec![crate::antigravity::Session {
            conversation_id: "agy-conv-1".into(),
            root_conversation_id: None,
            cwd: "/alpha".into(),
            model_name: Some("gemini-pro".into()),
            status: twig_cli::notification::AntigravityState::Busy,
            started_at: 1,
            updated_at: 2,
            completed_seq: 1,
            waiting_seq: 0,
            pid: None,
            pid_starttime: None,
        }];
        app.snapshot
            .antigravity_associations
            .insert("agy:agy-conv-1".into(), ("alpha".into(), "/alpha".into()));
        app.snapshot.antigravity_checked = Some(Instant::now());
        app.notifications.receive(
            super::super::notifications::Completion {
                claude: None,
                antigravity: true,
                antigravity_waiting: false,
                message: false,
                project: "alpha".into(),
                task: "main".into(),
                path: "/alpha".into(),
            },
            None,
        );

        let task_screen = text(&render(&app, 120, 10, tasks));
        assert!(task_screen.contains("Agy"), "{task_screen}");
        assert!(task_screen.contains("运行中 1"), "{task_screen}");
        assert!(task_screen.contains("[未读 1]"), "{task_screen}");

        let monitor_screen = text(&render(&app, 60, 12, monitor));
        assert!(monitor_screen.contains("Agy 运行中"), "{monitor_screen}");

        let detail_screen = text(&render(&app, 70, 20, sessions));
        assert!(detail_screen.contains("Agy 1"), "{detail_screen}");
        assert!(
            detail_screen.contains("Agy · gemini-pro · 运行中"),
            "{detail_screen}"
        );

        app.snapshot.antigravity[0].status = twig_cli::notification::AntigravityState::Waiting;
        assert_eq!(active_agy_groups(&app.snapshot, "alpha"), 1);
        assert!(workbench_summary(&app.snapshot).starts_with("等待处理 1"));
        let task_screen = text(&render(&app, 120, 10, tasks));
        assert!(task_screen.contains("等待处理 1"), "{task_screen}");
        app.monitor_idle = false;
        let monitor_screen = text(&render(&app, 60, 12, monitor));
        assert!(monitor_screen.contains("Agy 等待处理"), "{monitor_screen}");
        let detail_screen = text(&render(&app, 70, 20, sessions));
        assert!(
            detail_screen.contains("Agy · gemini-pro · 等待处理"),
            "{detail_screen}"
        );
    }

    #[test]
    fn antigravity_subagents_group_under_root_for_counts_and_monitor() {
        use twig_cli::notification::AntigravityState;
        let mut app = fixture();
        app.snapshot.threads.clear();
        app.snapshot.associations.clear();
        app.project = Some("alpha".into());
        app.task = Some("/alpha".into());
        let session = |id: &str, root: Option<&str>, model: &str, status: AntigravityState| {
            crate::antigravity::Session {
                conversation_id: id.into(),
                root_conversation_id: root.map(str::to_owned),
                cwd: "/alpha".into(),
                model_name: Some(model.into()),
                status,
                started_at: 1,
                updated_at: 2,
                completed_seq: 0,
                waiting_seq: 0,
                pid: None,
                pid_starttime: None,
            }
        };
        app.snapshot.antigravity = vec![
            session("agy-root", None, "gemini-pro", AntigravityState::Idle),
            session(
                "agy-sub-1",
                Some("agy-root"),
                "gemini-flash",
                AntigravityState::Busy,
            ),
            session(
                "agy-sub-2",
                Some("agy-root"),
                "gemini-flash-lite",
                AntigravityState::Busy,
            ),
        ];
        for id in ["agy:agy-root", "agy:agy-sub-1", "agy:agy-sub-2"] {
            app.snapshot
                .antigravity_associations
                .insert(id.into(), ("alpha".into(), "/alpha".into()));
        }
        app.snapshot.antigravity_checked = Some(Instant::now());

        // 空闲根会话 + 两个活跃 subagent 合计只算运行中 1
        assert_eq!(active_agy_groups(&app.snapshot, "alpha"), 1);
        let project_screen = text(&render(&app, 100, 15, projects));
        assert!(project_screen.contains("运行中 1"), "{project_screen}");
        assert!(!project_screen.contains("运行中 2"), "{project_screen}");

        let task_screen = text(&render(&app, 120, 15, tasks));
        assert!(task_screen.contains("运行中 1"), "{task_screen}");
        assert!(!task_screen.contains("运行中 2"), "{task_screen}");
        assert!(!task_screen.contains("空闲 1"), "{task_screen}");

        app.monitor_idle = false;
        assert_eq!(workbench_summary(&app.snapshot), "运行中 1");
        assert!(text(&render(&app, 100, 20, monitor)).contains("gemini-pro"));
        app.metadata = true;
        assert!(text(&render(&app, 100, 35, sessions)).contains("父级  agy-root"));
        app.snapshot.antigravity_associations.remove("agy:agy-root");
        assert!(text(&render(&app, 100, 20, monitor)).contains("父会话未显示"));
        app.snapshot
            .antigravity_associations
            .insert("agy:agy-root".into(), ("alpha".into(), "/alpha".into()));
        for session in &mut app.snapshot.antigravity {
            session.status = AntigravityState::Idle;
        }
        assert!(text(&render(&app, 100, 20, monitor)).contains("空闲会话 3 个已折叠"));
        app.snapshot.antigravity_error = Some("offline".into());
        assert!(text(&render(&app, 100, 20, monitor)).contains("gemini-flash"));
        app.snapshot.antigravity_error = None;
        app.snapshot.antigravity[1].status = AntigravityState::Busy;
        app.snapshot.antigravity[2].status = AntigravityState::Busy;
        // 根会话也变为 Busy 时，整棵树依然只计运行中 1
        app.snapshot.antigravity[0].status = AntigravityState::Busy;
        assert_eq!(active_agy_groups(&app.snapshot, "alpha"), 1);
        let task_screen = text(&render(&app, 120, 15, tasks));
        assert!(task_screen.contains("运行中 1"), "{task_screen}");
        assert!(!task_screen.contains("运行中 3"), "{task_screen}");

        // 监控面板展示父子层级，详情页标明 subagent
        let monitor_screen = text(&render(&app, 100, 20, monitor));
        assert!(monitor_screen.contains("Agy 运行中"), "{monitor_screen}");
        assert!(
            monitor_screen.contains("Agy subagent 运行中"),
            "{monitor_screen}"
        );
        assert!(
            monitor_screen.find("gemini-pro").unwrap()
                < monitor_screen.find("gemini-flash").unwrap(),
            "{monitor_screen}"
        );
        let detail_screen = text(&render(&app, 80, 20, sessions));
        assert!(
            detail_screen.contains("Agy subagent · gemini-flash · 运行中"),
            "{detail_screen}"
        );
    }

    #[test]
    fn detail_deduplicates_identical_backend_error_and_omits_zed_entry() {
        let mut app = fixture();
        app.snapshot.threads.clear();
        app.thread = None;
        let error = "Agent 扩展不可用，旧状态过期：Twig 后台不可用；请执行 twig --config /tmp/registry.toml daemon start: No such file or directory (os error 2)".to_string();
        app.snapshot.codex_error = Some(error.clone());
        app.snapshot.claude_error = Some(error.clone());
        app.snapshot.antigravity_error = Some(error);

        let screen = text(&render(&app, 82, 16, sessions));
        assert!(screen.contains("Agent 不可用："), "{screen}");
        assert!(!screen.contains("Codex 不可用："), "{screen}");
        assert!(!screen.contains("Claude 不可用"), "{screen}");
        assert!(!screen.contains("Agy 状态不可用："), "{screen}");
        assert!(!screen.contains("[zed].ssh_host"), "{screen}");
        assert!(!screen.contains("Zed"), "{screen}");
    }

    #[test]
    fn task_list_and_detail_display_task_state_and_malformed_warning() {
        let mut app = fixture();
        app.snapshot.threads.clear();
        app.thread = None;
        let waiting = data::Task {
            name: "feat/login".into(),
            path: "/alpha/wt-login".into(),
            branch: "feat/login".into(),
            git: "干净".into(),
            window: "已打开".into(),
            error: None,
            task_state: Some(crate::task_state::parse(
                "---\nstatus: waiting_user\n---\n\n# 修复登录\n请确认错误码兼容性\n",
            )),
            checked: Some(Instant::now()),
        };
        let malformed = data::Task {
            name: "feat/broken".into(),
            path: "/alpha/wt-broken".into(),
            branch: "feat/broken".into(),
            git: "干净".into(),
            window: "已关闭".into(),
            error: None,
            task_state: Some(crate::task_state::parse(
                "---\nstatus: unknown_stage\n---\n\n原文保留显示\n",
            )),
            checked: Some(Instant::now()),
        };
        let legacy = data::Task {
            name: "feat/legacy".into(),
            path: "/alpha/wt-legacy".into(),
            branch: "feat/legacy".into(),
            git: "干净".into(),
            window: "已关闭".into(),
            error: None,
            task_state: None,
            checked: Some(Instant::now()),
        };
        app.snapshot.repos[0].tasks.push(waiting);
        app.snapshot.repos[0].tasks.push(malformed);
        app.snapshot.repos[0].tasks.push(legacy);
        app.task = Some("/alpha/wt-login".into());
        app.reconcile();

        let task_screen = text(&render(&app, 100, 12, tasks));
        assert!(
            task_screen.contains("feat/login [等待用户]"),
            "{task_screen}"
        );
        assert!(
            task_screen.contains("feat/broken [状态异常]"),
            "{task_screen}"
        );
        assert!(task_screen.contains("feat/legacy"), "{task_screen}");
        assert!(!task_screen.contains("feat/legacy ["), "{task_screen}");

        let detail_screen = text(&render(&app, 82, 18, sessions));
        assert!(
            detail_screen.contains("任务阶段  等待用户"),
            "{detail_screen}"
        );
        assert!(
            detail_screen.contains("请确认错误码兼容性"),
            "{detail_screen}"
        );

        app.task = Some("/alpha/wt-broken".into());
        app.reconcile();
        let broken_detail = text(&render(&app, 82, 18, sessions));
        assert!(broken_detail.contains("格式异常"), "{broken_detail}");
        assert!(broken_detail.contains("原文保留显示"), "{broken_detail}");

        app.task = Some("/alpha/wt-legacy".into());
        app.reconcile();
        let legacy_detail = text(&render(&app, 82, 18, sessions));
        assert!(
            legacy_detail.contains("任务状态：暂无（未创建 .twig/state.md）"),
            "{legacy_detail}"
        );
    }
}
