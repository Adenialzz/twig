use std::env;

fn main() {
    println!("cargo:rerun-if-env-changed=PATH");
    println!("cargo:rerun-if-env-changed=AGENTIC_WIKI_WEB_PORT");
    let tools = ["uv", "node", "codex", "agy", "dsh", "git"];
    let dirs = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute() && tools.iter().any(|tool| dir.join(tool).is_file()))
        .collect::<Vec<_>>();
    println!(
        "cargo:rustc-env=WIKI_TOOL_PATH={}",
        env::join_paths(dirs).unwrap().to_string_lossy()
    );
    println!(
        "cargo:rustc-env=WIKI_BUILD_PORT={}",
        env::var("AGENTIC_WIKI_WEB_PORT").unwrap_or_else(|_| "8765".into())
    );
    tauri_build::build()
}
