use crossterm::event::{KeyCode, KeyEvent, KeyEventKind, KeyModifiers};
use ratatui::{
    Frame,
    layout::Rect,
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, BorderType, Borders, Clear, List, ListItem, ListState, Paragraph, Wrap},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClaudeState {
    Busy,
    Waiting,
    Idle,
    Done,
    Failed,
    Stopped,
}

impl ClaudeState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Busy => "运行中",
            Self::Waiting => "等待处理",
            Self::Idle | Self::Done => "空闲",
            Self::Failed => "失败",
            Self::Stopped => "已停止",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AntigravityState {
    Busy,
    Waiting,
    Idle,
    Failed,
    Stopped,
}

impl AntigravityState {
    pub fn label(self) -> &'static str {
        match self {
            Self::Busy => "运行中",
            Self::Waiting => "等待处理",
            Self::Idle => "空闲",
            Self::Failed => "失败",
            Self::Stopped => "已停止",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CompletionNotice {
    pub claude: Option<ClaudeState>,
    pub antigravity: bool,
    pub antigravity_waiting: bool,
    pub message: bool,
    pub project: String,
    pub task: String,
}

impl CompletionNotice {
    pub fn same_task(&self, other: &Self) -> bool {
        self.project == other.project && self.task == other.task
    }
}

/// 仅绘制覆盖层，不改变输入焦点或底层终端尺寸。
pub fn draw(frame: &mut Frame, notice: &CompletionNotice) {
    let safe = |value: &str| {
        value
            .chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
    };
    let title = notice
        .claude
        .map(|state| format!(" Claude 状态变化 · {} ", state.label()));
    draw_card(
        frame,
        if let Some(title) = &title {
            title
        } else if notice.antigravity_waiting {
            " Antigravity 等待处理 "
        } else if notice.antigravity {
            " ✓ Antigravity 本轮已完成 "
        } else if notice.message {
            " Agent 收到新消息 "
        } else {
            " ✓ Codex 本轮已完成 "
        },
        vec![
            Line::from(format!("项目：{}", safe(&notice.project))),
            Line::from(format!("任务：{}", safe(&notice.task))),
            Line::from(""),
            Line::from("Ctrl-W f 跳转"),
        ],
    );
}

pub fn draw_chat(frame: &mut Frame) {
    draw_card(
        frame,
        " 主控有新消息 ",
        vec![
            Line::from("主控收到消息或完成回复"),
            Line::from(""),
            Line::from("Ctrl-W f 查看 Agent"),
        ],
    );
}

fn draw_card(frame: &mut Frame, title: &str, lines: Vec<Line<'_>>) {
    let screen = frame.area();
    let width = screen.width.saturating_sub(2).min(48);
    let height = screen.height.saturating_sub(2).min(8);
    let area = Rect::new(
        screen.right().saturating_sub(width + 1),
        screen.y + 1,
        width,
        height,
    );
    let card = Paragraph::new(lines)
        .wrap(Wrap { trim: false })
        .style(Style::default().fg(Color::White).bg(Color::Indexed(24)))
        .block(
            Block::default()
                .title(title)
                .borders(Borders::ALL)
                .border_type(BorderType::Thick)
                .border_style(
                    Style::default()
                        .fg(Color::Yellow)
                        .add_modifier(Modifier::BOLD),
                ),
        );
    frame.render_widget(Clear, area);
    frame.render_widget(card, area);
}

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::{Terminal, backend::TestBackend};

    #[test]
    fn card_is_top_right_and_preserves_footer_and_cursor() {
        for width in [38, 80, 140] {
            let mut terminal = Terminal::new(TestBackend::new(width, 24)).unwrap();
            terminal
                .draw(|frame| {
                    frame.render_widget(Paragraph::new("底部状态"), Rect::new(0, 23, width, 1));
                    frame.set_cursor_position((2, 12));
                    draw(
                        frame,
                        &CompletionNotice {
                            claude: None,
                            antigravity: false,
                            antigravity_waiting: false,
                            message: false,
                            project: "demo".into(),
                            task: "notify".into(),
                        },
                    );
                })
                .unwrap();
            let buffer = terminal.backend().buffer();
            let row = |y| {
                let mut text = String::new();
                let mut x = 0;
                while x < width {
                    let symbol = buffer[(x, y)].symbol();
                    text.push_str(symbol);
                    x += Line::from(symbol).width().max(1) as u16;
                }
                text
            };
            assert!(row(1).contains("Codex 本轮已完成"));
            assert!(row(2).contains("项目：demo"));
            assert!(row(3).contains("任务：notify"));
            assert!(row(5).contains("Ctrl-W f 跳转"));
            assert!(row(23).contains("底部状态"));
            assert_eq!(buffer[(width - 2, 1)].symbol(), "┓");
            assert_eq!(terminal.get_cursor_position().unwrap(), (2, 12).into());
            terminal
                .draw(|frame| {
                    frame.render_widget(Paragraph::new("终端内容已恢复"), frame.area());
                })
                .unwrap();
            assert_eq!(terminal.backend().buffer()[(width - 2, 1)].symbol(), " ");
        }
        let mut terminal = Terminal::new(TestBackend::new(80, 24)).unwrap();
        terminal
            .draw(|frame| {
                draw(
                    frame,
                    &CompletionNotice {
                        claude: None,
                        antigravity: true,
                        antigravity_waiting: true,
                        message: false,
                        project: "demo".into(),
                        task: "ask".into(),
                    },
                );
            })
            .unwrap();
        let buffer = terminal.backend().buffer();
        let mut row1 = String::new();
        let mut x = 0;
        while x < 80 {
            let symbol = buffer[(x, 1)].symbol();
            row1.push_str(symbol);
            x += Line::from(symbol).width().max(1) as u16;
        }
        assert!(row1.contains("Antigravity 等待处理"), "{row1}");
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnreadTask {
    pub notice: CompletionNotice,
    pub count: usize,
}

pub struct RecentTask {
    key: (String, String),
    current: bool,
}

impl RecentTask {
    pub fn new(key: (String, String)) -> Self {
        Self {
            key,
            current: false,
        }
    }

    pub fn current(key: (String, String)) -> Self {
        Self { key, current: true }
    }
}

#[derive(Default)]
pub struct TaskPicker {
    selected: Option<CompletionNotice>,
    recent: Vec<RecentTask>,
    recent_error: Option<String>,
    recent_index: usize,
    pending_repeat: Option<char>,
    feedback: Option<String>,
    showing_recent: bool,
    prefix: bool,
}

pub enum PickerAction {
    Stay,
    Close,
    Open(CompletionNotice),
    Recent(String, String),
    Mark(String, String),
}

enum ListAction {
    Stay,
    Close,
    Select(usize),
    Open(usize),
}

fn list_key(key: KeyEvent, prefix: &mut bool, index: Option<usize>, len: usize) -> ListAction {
    if key.kind == KeyEventKind::Release {
        return ListAction::Stay;
    }
    if key.code == KeyCode::Esc {
        return ListAction::Close;
    }
    if std::mem::take(prefix) {
        return if key.code == KeyCode::Char('u') {
            ListAction::Close
        } else {
            ListAction::Stay
        };
    }
    if key.code == KeyCode::Char('w') && key.modifiers.contains(KeyModifiers::CONTROL) {
        *prefix = true;
        return ListAction::Stay;
    }
    let Some(index) = index.filter(|i| *i < len) else {
        return ListAction::Stay;
    };
    match key.code {
        KeyCode::Char('j') | KeyCode::Down => ListAction::Select((index + 1).min(len - 1)),
        KeyCode::Char('k') | KeyCode::Up => ListAction::Select(index.saturating_sub(1)),
        KeyCode::Char('G') if (key.modifiers - KeyModifiers::SHIFT).is_empty() => {
            ListAction::Select(len - 1)
        }
        KeyCode::Enter => ListAction::Open(index),
        _ => ListAction::Stay,
    }
}

impl TaskPicker {
    pub fn new(recent: anyhow::Result<Vec<RecentTask>>) -> Self {
        match recent {
            Ok(recent) => {
                let recent_index = recent.iter().position(|task| !task.current).unwrap_or(0);
                Self {
                    recent,
                    recent_index,
                    ..Self::default()
                }
            }
            Err(error) => Self {
                recent_error: Some(format!("读取最近任务失败：{error:#}")),
                ..Self::default()
            },
        }
    }

    pub fn sync(&mut self, tasks: &[UnreadTask]) {
        if !tasks.iter().any(|task| {
            self.selected
                .as_ref()
                .is_some_and(|selected| selected.same_task(&task.notice))
        }) {
            self.selected = tasks.first().map(|task| task.notice.clone());
        }
    }

    pub fn key(&mut self, key: KeyEvent, tasks: &[UnreadTask]) -> PickerAction {
        if key.kind == KeyEventKind::Release {
            return PickerAction::Stay;
        }
        self.feedback = None;
        let previous = self.pending_repeat.take();
        let mut first = false;
        if !self.prefix
            && key.modifiers.is_empty()
            && let KeyCode::Char(c) = key.code
            && (c == 'g' || (c == 'u' && self.showing_recent))
        {
            if previous != Some(c) {
                self.pending_repeat = Some(c);
                return PickerAction::Stay;
            }
            if c == 'u' {
                if let Some(row) = self.recent.get(self.recent_index) {
                    if row.current {
                        self.feedback = Some("当前正在查看该任务".into());
                        return PickerAction::Stay;
                    }
                    let (project, task) = row.key.clone();
                    return PickerAction::Mark(project, task);
                }
                return PickerAction::Stay;
            }
            first = true;
        }
        if key.kind == KeyEventKind::Press && key.code == KeyCode::Tab && !self.prefix {
            self.showing_recent = !self.showing_recent;
            return PickerAction::Stay;
        }
        let (index, len) = if self.showing_recent {
            (Some(self.recent_index), self.recent.len())
        } else {
            (self.unread_index(tasks), tasks.len())
        };
        let action = if first && len > 0 {
            ListAction::Select(0)
        } else {
            list_key(key, &mut self.prefix, index, len)
        };
        match action {
            ListAction::Close => PickerAction::Close,
            ListAction::Open(i) if self.showing_recent => {
                if self.recent[i].current {
                    PickerAction::Close
                } else {
                    let (project, task) = self.recent[i].key.clone();
                    PickerAction::Recent(project, task)
                }
            }
            ListAction::Open(i) => PickerAction::Open(tasks[i].notice.clone()),
            ListAction::Select(i) => {
                if self.showing_recent {
                    self.recent_index = i;
                } else {
                    self.selected = Some(tasks[i].notice.clone());
                }
                PickerAction::Stay
            }
            ListAction::Stay => PickerAction::Stay,
        }
    }

    pub fn marked(&mut self, result: anyhow::Result<()>) {
        self.feedback = Some(match result {
            Ok(()) => "已标为未读".into(),
            Err(error) => format!("标记失败：{error:#}"),
        });
    }

    pub fn draw(
        &self,
        frame: &mut Frame,
        tasks: &[UnreadTask],
        running: Option<&std::collections::BTreeSet<(String, String)>>,
    ) {
        let screen = frame.area();
        let width = screen.width.saturating_sub(2).min(76);
        let height = screen.height.saturating_sub(2).min(16);
        let area = Rect::new(
            screen.x + (screen.width - width) / 2,
            screen.y + (screen.height - height) / 2,
            width,
            height,
        );
        let empty = if self.showing_recent {
            self.recent_error.as_deref().unwrap_or("暂无最近任务")
        } else {
            "暂无未读任务"
        };
        let footer = if width < 44 {
            " Tab 切换 · Enter 进入 · Esc "
        } else if self.showing_recent && width >= 54 {
            " Tab 切换 · Enter 进入 · Esc 关闭 · uu 未读 "
        } else {
            " Tab 切换 · Enter 进入 · Esc 关闭 "
        };
        let block = Block::default()
            .title(" 任务 ")
            .title_bottom(self.feedback.as_deref().unwrap_or(footer))
            .borders(Borders::ALL)
            .border_type(BorderType::Rounded)
            .style(Style::default().fg(Color::White).bg(Color::Black))
            .border_style(Style::default().fg(Color::DarkGray));
        let inner = block.inner(area);
        frame.render_widget(Clear, area);
        frame.render_widget(block, area);

        let tabs = if self.showing_recent {
            Line::from(vec![
                Span::styled("  未读    ", Color::Gray),
                Span::styled("[最近]", Modifier::BOLD),
            ])
        } else {
            Line::from(vec![
                Span::styled("  [未读]", Modifier::BOLD),
                Span::styled("    最近", Color::Gray),
            ])
        };
        let mut rows = inner.rows();
        frame.render_widget(Paragraph::new(tabs), rows.next().unwrap_or_default());

        let stacked = inner.width < 42;
        let available = usize::from(inner.width).saturating_sub(if stacked { 4 } else { 5 });
        let unread_width = tasks
            .iter()
            .map(|task| task.count.to_string().len())
            .max()
            .unwrap_or_default()
            .max(4)
            .min(available);
        let status_width = 6.min(available - unread_width);
        let names_width = available - unread_width - status_width;
        let project_width = if stacked {
            0
        } else {
            (names_width / 3).min(20)
        };
        let task_width = names_width - project_width;
        let columns = |marker: &str,
                       task: &str,
                       project: &str,
                       status: Span<'static>,
                       unread: Span<'static>| {
            let mut spans = vec![Span::raw(format!(
                "{marker}{}",
                field(task, task_width, false)
            ))];
            if !stacked {
                spans.push(Span::styled(
                    format!(" {}", field(project, project_width, false)),
                    Color::Gray,
                ));
            }
            spans.extend([Span::raw(" "), status, Span::raw(" "), unread]);
            Line::from(spans)
        };
        let header = columns(
            "  ",
            "任务",
            "项目",
            Span::raw(field("状态", status_width, false)),
            Span::raw(field("未读", unread_width, true)),
        );
        frame.render_widget(
            Paragraph::new(header).style(Style::default().add_modifier(Modifier::BOLD)),
            rows.next().unwrap_or_default(),
        );
        let body = Rect::new(
            inner.x,
            inner.y.saturating_add(2),
            inner.width,
            inner.height.saturating_sub(2),
        );

        let selected = if self.showing_recent {
            Some(self.recent_index)
        } else {
            self.unread_index(tasks)
        };
        let row = |index, project: &String, task: &String, current: bool, count: Option<usize>| {
            let active = selected == Some(index);
            let marker = if active { "› " } else { "  " };
            let label = if task == "main" {
                "主工作目录"
            } else {
                task
            };
            let task_text = task_label(label, current, task_width);
            let status =
                if running.is_some_and(|keys| keys.contains(&(project.clone(), task.clone()))) {
                    "运行中"
                } else {
                    ""
                };
            let count = count.map(|count| count.to_string()).unwrap_or_default();
            let line = columns(
                marker,
                &task_text,
                project,
                Span::styled(field(status, status_width, false), Color::Cyan),
                Span::styled(field(&count, unread_width, true), Color::Yellow),
            );
            let mut lines = vec![line];
            if stacked && body.height >= 2 {
                lines.push(Line::styled(
                    format!(
                        "  {}",
                        field(project, usize::from(inner.width).saturating_sub(2), false)
                    ),
                    Color::Gray,
                ));
            }
            ListItem::new(lines)
        };
        let items: Vec<_> = if self.showing_recent {
            self.recent
                .iter()
                .enumerate()
                .map(|(index, recent)| {
                    let (project, task) = &recent.key;
                    let count = tasks
                        .iter()
                        .find(|unread| {
                            unread.notice.project == *project && unread.notice.task == *task
                        })
                        .map(|unread| unread.count);
                    row(index, project, task, recent.current, count)
                })
                .collect()
        } else {
            tasks
                .iter()
                .enumerate()
                .map(|(index, unread)| {
                    row(
                        index,
                        &unread.notice.project,
                        &unread.notice.task,
                        false,
                        Some(unread.count),
                    )
                })
                .collect()
        };
        if items.is_empty() {
            frame.render_widget(Paragraph::new(empty), body);
            return;
        }
        frame.render_stateful_widget(
            List::new(items).highlight_style(Style::default().bg(Color::DarkGray)),
            body,
            &mut ListState::default().with_selected(selected),
        );
    }

    fn unread_index(&self, tasks: &[UnreadTask]) -> Option<usize> {
        tasks.iter().position(|task| {
            self.selected
                .as_ref()
                .is_some_and(|selected| selected.same_task(&task.notice))
        })
    }
}

fn truncate(value: &str, width: usize) -> String {
    use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};
    let mut text: String = value.chars().filter(|c| !c.is_control()).collect();
    if text.width() > width {
        let mut used = 0;
        text = text
            .chars()
            .take_while(|c| {
                used += c.width().unwrap_or(0);
                used < width
            })
            .collect();
        if width > 0 {
            text.push('…');
        }
    }
    text
}

fn field(value: &str, width: usize, right_aligned: bool) -> String {
    use unicode_width::UnicodeWidthStr;
    let text = truncate(value, width);
    let padding = " ".repeat(width.saturating_sub(text.width()));
    if right_aligned {
        format!("{padding}{text}")
    } else {
        format!("{text}{padding}")
    }
}

fn task_label(label: &str, current: bool, width: usize) -> String {
    use unicode_width::UnicodeWidthStr;
    if !current {
        return label.to_owned();
    }
    let suffix = " [当前]";
    let suffix_width = suffix.width();
    let clean: String = label.chars().filter(|c| !c.is_control()).collect();
    if width <= suffix_width || clean.width() + suffix_width <= width {
        format!("{clean}{suffix}")
    } else {
        format!("{}{suffix}", truncate(&clean, width - suffix_width))
    }
}

#[cfg(test)]
mod picker_tests {
    use super::*;
    use ratatui::{Terminal, backend::TestBackend};

    #[test]
    fn gg_and_g_select_first_and_last_tasks_in_each_tab() {
        let tasks = vec![task("one"), task("two"), task("three")];
        let mut picker = TaskPicker::new(Ok(tasks
            .iter()
            .map(|t| RecentTask::new(("demo".into(), t.notice.task.clone())))
            .collect()));
        picker.sync(&tasks);
        for recent in [false, true] {
            if recent {
                picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &tasks);
            }
            for (c, expected) in [('G', "three"), ('g', "three"), ('g', "one")] {
                assert!(matches!(
                    picker.key(KeyEvent::new(KeyCode::Char(c), KeyModifiers::NONE), &tasks),
                    PickerAction::Stay
                ));
                let selected = if recent {
                    &picker.recent[picker.recent_index].key.1
                } else {
                    &picker.selected.as_ref().unwrap().task
                };
                assert_eq!(selected, expected);
            }
        }
    }

    #[test]
    fn picker_keeps_status_and_unread_visible_on_resize() {
        let key = ("long-project-name".to_owned(), "长任务名称".repeat(10));
        let mut unread = task(&key.1);
        unread.notice.project = key.0.clone();
        unread.count = 2;
        let running = [key.clone()].into_iter().collect();
        let mut picker = TaskPicker::new(Ok(vec![RecentTask::new(key)]));
        picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &[]);
        for width in [38, 65, 100] {
            let mut terminal = Terminal::new(TestBackend::new(width, 20)).unwrap();
            terminal
                .draw(|frame| picker.draw(frame, std::slice::from_ref(&unread), Some(&running)))
                .unwrap();
            let buf = terminal.backend().buffer();
            let pos = |symbol| {
                (0..20)
                    .find_map(|y| {
                        (0..width)
                            .find(|&x| buf[(x, y)].symbol() == symbol)
                            .map(|x| (x, y))
                    })
                    .unwrap()
            };
            assert_eq!(pos("状").0, pos("运").0);
            assert_eq!(pos("…").1, pos("运").1);
            assert_eq!(pos("2").1, pos("运").1);
            assert_eq!(buf[pos("2")].fg, Color::Yellow);
            if width == 38 {
                assert_eq!(pos("p").1, pos("运").1 + 1);
            }
        }
    }

    #[test]
    fn recent_status_and_unread_keep_their_colors_on_both_row_backgrounds() {
        let tasks = vec![("demo".into(), "one".into()), ("demo".into(), "two".into())];
        let running = tasks.iter().cloned().collect();
        let mut picker = TaskPicker::new(Ok(tasks.into_iter().map(RecentTask::new).collect()));
        picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &[]);
        let unread = [task("one"), task("two")];
        let mut terminal = Terminal::new(TestBackend::new(80, 20)).unwrap();
        terminal
            .draw(|frame| picker.draw(frame, &unread, Some(&running)))
            .unwrap();
        let cells = &terminal.backend().buffer().content;
        for symbol in ["运", "行", "中"] {
            let colors: Vec<_> = cells
                .iter()
                .filter(|cell| cell.symbol() == symbol)
                .map(|cell| (cell.fg, cell.bg))
                .collect();
            assert_eq!(
                colors,
                [(Color::Cyan, Color::DarkGray), (Color::Cyan, Color::Black)]
            );
        }
        let colors: Vec<_> = cells
            .chunks(80)
            .filter(|row| row.iter().any(|cell| cell.symbol() == "运"))
            .flatten()
            .filter(|cell| cell.symbol() == "1")
            .map(|cell| (cell.fg, cell.bg))
            .collect();
        assert_eq!(
            colors,
            [
                (Color::Yellow, Color::DarkGray),
                (Color::Yellow, Color::Black)
            ]
        );
    }

    #[test]
    fn picker_keeps_task_selected_when_notice_type_changes() {
        let mut tasks = vec![task("first"), task("selected")];
        let mut picker = TaskPicker::default();
        picker.sync(&tasks);
        picker.key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), &tasks);
        tasks[1].notice.message = true;
        picker.sync(&tasks);
        assert!(
            matches!(picker.key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), &tasks), PickerAction::Open(notice) if notice.task == "selected" && notice.message)
        );
    }

    fn task(name: &str) -> UnreadTask {
        UnreadTask {
            notice: CompletionNotice {
                claude: None,
                antigravity: false,
                antigravity_waiting: false,
                message: false,
                project: "demo".into(),
                task: name.into(),
            },
            count: 1,
        }
    }

    #[test]
    fn selection_tracks_identity_during_reordering_and_empty_updates() {
        let mut picker = TaskPicker::default();
        let tasks = vec![task("one"), task("two")];
        picker.sync(&tasks);
        picker.key(
            KeyEvent::new(KeyCode::Char('j'), KeyModifiers::NONE),
            &tasks,
        );
        let updated = vec![task("new"), task("two"), task("one")];
        picker.sync(&updated);
        assert!(
            matches!(picker.key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), &updated), PickerAction::Open(notice) if notice.task == "two")
        );
        picker.sync(&[task("remaining")]);
        assert_eq!(picker.selected.as_ref().unwrap().task, "remaining");
        picker.sync(&[]);
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), &[]),
            PickerAction::Stay
        ));
        picker.key(
            KeyEvent::new(KeyCode::Char('w'), KeyModifiers::CONTROL),
            &[],
        );
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::NONE), &[]),
            PickerAction::Close
        ));
    }

    #[test]
    fn renders_empty_and_scrolls_selected_task_on_narrow_screens() {
        for width in [38, 80, 140] {
            let mut terminal = Terminal::new(TestBackend::new(width, 24)).unwrap();
            let mut picker = TaskPicker::default();
            terminal
                .draw(|frame| picker.draw(frame, &[], None))
                .unwrap();
            let tasks = (0..30)
                .map(|i| task(&format!("task{i}")))
                .collect::<Vec<_>>();
            picker.sync(&tasks);
            for _ in 0..29 {
                picker.key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE), &tasks);
            }
            terminal
                .draw(|frame| picker.draw(frame, &tasks, None))
                .unwrap();
            let text = terminal
                .backend()
                .buffer()
                .content
                .iter()
                .map(|cell| cell.symbol())
                .collect::<String>();
            assert!(text.contains("task29"));
        }
    }

    #[test]
    fn recent_picker_marks_current_task_and_defaults_to_previous_task() {
        let mut picker = TaskPicker::new(Ok(vec![
            RecentTask::current(("demo".into(), "current-task".into())),
            RecentTask::new(("demo".into(), "previous-task".into())),
        ]));
        picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &[]);
        // 默认选中第一个非当前任务，方便一键切回上一个任务。
        assert_eq!(picker.recent_index, 1);
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), &[]),
            PickerAction::Recent(project, task) if project == "demo" && task == "previous-task"
        ));

        // 上移到当前任务后，uu 给出提示且不触发未读标记，Enter 直接关闭弹窗。
        picker.key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE), &[]);
        assert_eq!(picker.recent_index, 0);
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::NONE), &[]),
            PickerAction::Stay
        ));
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::NONE), &[]),
            PickerAction::Stay
        ));
        assert_eq!(picker.feedback.as_deref(), Some("当前正在查看该任务"));
        assert!(matches!(
            picker.key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE), &[]),
            PickerAction::Close
        ));

        // 只有当前任务时，光标停在当前任务自身。
        let only_current = TaskPicker::new(Ok(vec![RecentTask::current((
            "demo".into(),
            "solo".into(),
        ))]));
        assert_eq!(only_current.recent_index, 0);
    }

    #[test]
    fn current_task_tag_stays_visible_when_long_name_truncates() {
        let key = ("long-project".to_owned(), "超长任务名称".repeat(10));
        let running = [key.clone()].into_iter().collect();
        let mut picker = TaskPicker::new(Ok(vec![RecentTask::current(key)]));
        picker.key(KeyEvent::new(KeyCode::Tab, KeyModifiers::NONE), &[]);
        for width in [38, 65, 100] {
            let mut terminal = Terminal::new(TestBackend::new(width, 20)).unwrap();
            terminal
                .draw(|frame| picker.draw(frame, &[], Some(&running)))
                .unwrap();
            let buffer = terminal.backend().buffer();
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
            assert!(text.contains("… [当前]"), "width={width}: {text}");
            assert!(text.contains("运行中"), "width={width}: {text}");
        }
    }
}
