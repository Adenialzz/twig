#!/usr/bin/env bash
set -euo pipefail

HOOKS_FILE="${ANTIGRAVITY_HOOKS_FILE:-$HOME/.gemini/config/hooks.json}"
TWIG_BIN="${TWIG_BIN:-twig}"

if ! command -v "$TWIG_BIN" >/dev/null 2>&1; then
  echo "未找到 twig 可执行文件：$TWIG_BIN（请先执行 make install 或设置 TWIG_BIN）" >&2
  exit 1
fi

mkdir -p "$(dirname "$HOOKS_FILE")"

python3 - "$HOOKS_FILE" "$TWIG_BIN" <<'PY'
import json
import os
import shlex
import sys

hooks_path, twig_bin = sys.argv[1], sys.argv[2]

data = {}
if os.path.exists(hooks_path):
    with open(hooks_path, "r", encoding="utf-8") as f:
        text = f.read().strip()
        if text:
            data = json.loads(text)
            if not isinstance(data, dict):
                raise SystemExit(f"{hooks_path} 顶层必须是 JSON 对象")

command = f"{shlex.quote(twig_bin)} agy-hook"
handler = [{"type": "command", "command": command, "timeout": 5}]
ask_question_handler = [{"matcher": "ask_question", "hooks": handler}]
data["twig-status"] = {
    "SessionStart": handler,
    "PreInvocation": handler,
    "PreToolUse": ask_question_handler,
    "PostToolUse": ask_question_handler,
    "Stop": handler,
}

tmp_path = f"{hooks_path}.{os.getpid()}.tmp"
try:
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp_path, hooks_path)
except Exception:
    if os.path.exists(tmp_path):
        os.unlink(tmp_path)
    raise
print(f"已更新 Antigravity Hooks 配置：{hooks_path}")
PY
