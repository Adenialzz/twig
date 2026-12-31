//! Folder selection is available only through the native menu, never over HTTP.
use crate::{message, service};
use rfd::{FileDialog, MessageButtons, MessageDialogResult};
use std::process::Command;

pub fn select(action: &str, current: &str, owned: bool) {
    let (title, detail) = match action {
        "open" => (
            "打开知识库",
            "选择已有知识库根目录。不会合并或删除当前资料。",
        ),
        "new" => ("新建知识库", "选择空目录。新库从空白开始，原库仍保留。"),
        "copy" => (
            "复制知识库并切换",
            "选择空目录。下次启动时复制原文、随笔及 Wiki，保留原库。工作台会话和项目配置不复制。",
        ),
        _ => return,
    };
    let Some(path) = FileDialog::new()
        .set_title(format!("{title} · {detail}"))
        .pick_folder()
    else {
        return;
    };
    let text = format!("{detail}\n\n当前目录\n{current}\n\n下次启动使用\n{}\n\n已打开的页面将继续使用当前目录，直到服务重启。",path.display());
    let label = "确认选择".to_string();
    if message(&text)
        .set_buttons(MessageButtons::OkCancelCustom(label.clone(), "取消".into()))
        .show()
        != MessageDialogResult::Custom(label)
    {
        return;
    }
    let result = Command::new(service::root().join(".venv/bin/python"))
        .args(["-m", "backend.storage", "--next", action])
        .arg(&path)
        .current_dir(service::root())
        .output();
    let result_text = match result {
        Ok(output) if output.status.success() => {
            if owned {
                "选择已保存。请先保存编辑，按 ⌘Q 退出并重新打开应用，再刷新浏览器中的旧页面。"
                    .to_owned()
            } else {
                "选择已保存。当前复用了独立 Web 服务，请先保存编辑，退出应用并重启 Web 服务，再重新打开应用。".to_owned()
            }
        }
        Ok(output) => String::from_utf8_lossy(&output.stderr).trim().to_string(),
        Err(error) => format!("无法设置目录：{error}"),
    };
    message(&result_text).show();
}
