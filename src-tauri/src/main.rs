mod library;
mod service;

use rfd::{MessageButtons, MessageDialog, MessageDialogResult};
use service::Status;
use std::{
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::Duration,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::StateFlags;

static CHECKING: AtomicBool = AtomicBool::new(false);
static EXITING: AtomicBool = AtomicBool::new(false);

fn reveal(app: &AppHandle, search: bool) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = app.show();
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        if search {
            let _ = window.eval("window.dispatchEvent(new Event('wiki-desktop-search'))");
        }
    }
}

fn open(url: &tauri::Url) {
    if matches!(url.scheme(), "http" | "https" | "mailto") {
        let _ = Command::new("/usr/bin/open").arg(url.as_str()).spawn();
    }
}

fn message(text: &str) -> MessageDialog {
    MessageDialog::new()
        .set_title("twig")
        .set_description(text)
}

fn confirm(text: &str) -> bool {
    message(text)
        .set_buttons(MessageButtons::OkCancelCustom("退出".into(), "取消".into()))
        .show()
        == MessageDialogResult::Custom("退出".into())
}

// Read a synchronous snapshot from the main frame. No native APIs or IPC
// capabilities are granted to the HTTP origin.
fn can_quit(app: &AppHandle, owned: bool) -> bool {
    let Some(window) = app.get_webview_window("main") else {
        return true;
    };
    let (tx, rx) = mpsc::channel();
    let _ = window.eval_with_callback("window.wikiQuitState?.() ?? 'unavailable'", move |raw| {
        let _ = tx.send(serde_json::from_str::<String>(&raw).ok());
    });
    match rx
        .recv_timeout(Duration::from_secs(4))
        .ok()
        .flatten()
        .as_deref()
    {
        Some("dirty") => {
            reveal(app, false);
            message("还有编辑内容未保存。请完成保存或处理冲突后再退出。").show();
            return false;
        }
        Some("draft") => {
            if !confirm("退出后将丢失未发送的草稿，确定退出吗？") {
                return false;
            }
        }
        Some("ready") => (),
        _ => {
            if !confirm("无法确认页面保存状态。退出可能丢失更改，仍要退出吗？")
            {
                return false;
            }
        }
    }
    match service::status() {
        Ok(s) if s.active > 0 && owned => confirm(&format!(
            "还有 {} 个 Agent 任务。退出后服务将等待任务结束再关闭，期间无法再从桌面接收通知。",
            s.active
        )),
        Ok(s) if s.active > 0 => {
            confirm("仍有 Agent 在运行。退出桌面端后，独立启动的 Web 服务和任务将继续运行。")
        }
        _ => true,
    }
}

fn monitor(app: AppHandle, item: MenuItem<tauri::Wry>, mut previous: Status) {
    thread::spawn(move || {
        let mut last = String::new();
        while !EXITING.load(Ordering::Relaxed) {
            let text = match service::status() {
                Ok(now) if now.port == previous.port => {
                    if now.pid == previous.pid {
                        let ok = now.completed.saturating_sub(previous.completed);
                        let failed = now.failed.saturating_sub(previous.failed);
                        if ok + failed > 0 {
                            let _ = app
                                .notification()
                                .builder()
                                .title("twig")
                                .body(format!(
                                    "Agent 完成 {ok} 轮，异常 {failed} 轮。请到工作台查看结果。"
                                ))
                                .show();
                        }
                    }
                    previous = now;
                    match previous.active {
                        0 => "服务运行中 · 无进行中的任务".to_string(),
                        n => format!("服务运行中 · {n} 个任务进行中"),
                    }
                }
                _ => "服务已断开 · 请重新启动应用".into(),
            };
            if text != last {
                let _ = item.set_text(&text);
                last = text;
            }
            thread::sleep(Duration::from_secs(2));
        }
    });
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // The stock AppKit Quit item calls terminate: directly. Route Cmd+Q
    // through ExitRequested so the WebView can veto quitting with dirty tabs.
    let menu = Menu::default(app.handle())?;
    menu.remove_at(0)?;
    let application = Submenu::with_items(
        app,
        "twig",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("关于 twig"), None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("服务"))?,
            &PredefinedMenuItem::hide(app, Some("隐藏 twig"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他应用"))?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "app-quit", "退出 twig", true, Some("Cmd+Q"))?,
        ],
    )?;
    menu.insert(&application, 0)?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| {
        if event.id.as_ref() == "app-quit" {
            app.exit(0);
        }
    });
    let service = service::connect()?;
    let owned = service.child.is_some();
    let current = service.initial.library.clone();
    let selectable = !service.initial.fixed_library;
    let libraries = Submenu::with_items(
        app,
        "知识库",
        true,
        &[
            &MenuItem::with_id(
                app,
                "reveal-library",
                "在访达中显示当前知识库",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, "refresh-library", "刷新知识库", true, Some("Cmd+R"))?,
            &MenuItem::with_id(app, "open", "打开知识库…", selectable, None::<&str>)?,
            &MenuItem::with_id(app, "new", "新建知识库…", selectable, None::<&str>)?,
            &MenuItem::with_id(app, "copy", "复制知识库并切换…", selectable, None::<&str>)?,
        ],
    )?;
    app.menu().unwrap().insert(&libraries, 1)?;
    app.on_menu_event(move |app, event| match event.id.as_ref() {
        "refresh-library" => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.eval("window.dispatchEvent(new Event('wiki-desktop-refresh'))");
            }
        }
        "reveal-library" => {
            let _ = Command::new("/usr/bin/open").arg(&current).spawn();
        }
        action @ ("open" | "new" | "copy") if selectable => {
            library::select(action, &current, owned)
        }
        _ => (),
    });
    let url = tauri::Url::parse(&service.initial.url())?;
    let origin = url.origin();
    WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url.clone()))
        .title("twig")
        .inner_size(1280., 840.)
        .min_inner_size(780., 540.)
        .center()
        .initialization_script("window.wikiDesktop = true;")
        .on_navigation(move |target| {
            if target.origin() == origin
                || target.as_str() == "about:blank"
                || target.as_str() == "about:srcdoc"
            {
                return true;
            }
            open(target);
            false
        })
        .on_new_window(|url, _| {
            open(&url);
            NewWindowResponse::Deny
        })
        .build()?;

    let hotkey = app
        .global_shortcut()
        .on_shortcut("Command+Shift+K", |handle, _, event| {
            if event.state() == ShortcutState::Pressed {
                reveal(handle, true)
            }
        });
    let status = MenuItem::new(app, "正在连接…", false, None::<&str>)?;
    let show = MenuItem::with_id(app, "show", "打开 twig", true, None::<&str>)?;
    let search = MenuItem::with_id(
        app,
        "search",
        if hotkey.is_ok() {
            "搜索资料    ⇧⌘K"
        } else {
            "搜索资料（全局快捷键不可用）"
        },
        true,
        None::<&str>,
    )?;
    let browser = MenuItem::with_id(app, "browser", "在浏览器中打开", true, None::<&str>)?;
    let mobile = MenuItem::with_id(app, "mobile", "手机连接…", true, None::<&str>)?;
    let tools = MenuItem::with_id(app, "tools", "查看运行环境…", true, None::<&str>)?;
    let owner = if service.child.is_some() {
        "桌面端启动"
    } else {
        "复用独立 Web 服务"
    };
    let paths = service
        .initial
        .tools
        .iter()
        .map(|(name, path)| format!("{name}    {}", path.as_deref().unwrap_or("未找到")))
        .collect::<Vec<_>>()
        .join("\n");
    let diagnostics = format!(
        "{owner} · {url}\n知识库    {}\n\n{paths}",
        service.initial.library
    );
    let quit = MenuItem::with_id(app, "quit", "退出 twig", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(
        app,
        &[
            &status, &line, &show, &search, &browser, &mobile, &tools, &quit,
        ],
    )?;
    TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .tooltip("twig")
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => reveal(app, false),
            "search" => reveal(app, true),
            "browser" => open(&url),
            "mobile" => {
                let result = std::env::current_exe().and_then(|path| {
                    Command::new(path.with_file_name("TwigMobile"))
                        .current_dir(service::root())
                        .spawn()
                });
                match result {
                    Ok(mut child) => {
                        thread::spawn(move || {
                            let _ = child.wait();
                        });
                    }
                    Err(error) => {
                        message(&format!("无法打开手机连接：{error}")).show();
                    }
                }
            }
            "tools" => {
                message(&diagnostics).show();
            }
            "quit" => app.exit(0),
            _ => (),
        })
        .build(app)?;
    let handle = app.handle().clone();
    app.notification()
        .on_action(move |_| reveal(&handle, false))?;
    monitor(app.handle().clone(), status, service.initial);
    app.manage(service.child);
    Ok(())
}

fn main() {
    // macOS limits Unix socket paths to 103 bytes. Use a relative path even
    // for deeply nested checkouts, just like the Python process.
    if let Err(err) = std::env::set_current_dir(service::root()) {
        message(&format!("无法打开原仓库，请重新运行 make desktop。{err}")).show();
        return;
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            reveal(app, false)
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(StateFlags::POSITION | StateFlags::SIZE | StateFlags::MAXIMIZED)
                .build(),
        )
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            if let Err(e) = setup(app) {
                message(&format!("启动失败：{e}")).show();
                std::process::exit(1);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("无法初始化桌面端");
    app.run(|app, event| match event {
        RunEvent::Reopen { .. } => reveal(app, false),
        RunEvent::ExitRequested { api, .. } if !EXITING.load(Ordering::Acquire) => {
            api.prevent_exit();
            if !CHECKING.swap(true, Ordering::AcqRel) {
                let app = app.clone();
                thread::spawn(move || {
                    let owned = app.state::<Option<std::process::Child>>().is_some();
                    if can_quit(&app, owned) {
                        EXITING.store(true, Ordering::Release);
                        app.exit(0);
                    } else {
                        CHECKING.store(false, Ordering::Release);
                    }
                });
            }
        }
        _ => (),
    });
}
