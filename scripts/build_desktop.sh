#!/bin/bash
# Local macOS build. The binary uses this checkout's .venv and web/dist.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo "需要在 macOS 上构建桌面应用。" >&2; exit 1; }

minimum=$(sed -n 's/^rust-version = "\([^"]*\)".*/\1/p' src-tauri/Cargo.toml)
current=$(rustc --version | awk '{print $2}')
if ! printf '%s\n' "$minimum" "$current" | sort -VC; then
  echo "当前 rustc 为 ${current}，twig 需要 Rust $minimum 或更高版本。" >&2
  echo "请运行 rustup update stable 更新 Rust，然后重新运行 make desktop。" >&2
  exit 1
fi

uv sync
node scripts/install_web.mjs
make build

# Tauri's dev mode replaces the Dock icon at launch with the unpadded tray PNG.
# Use production mode so macOS keeps the bundle's padded .icns.
cargo build --release --locked --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
target="${CARGO_TARGET_DIR:-src-tauri/target}"
app="$target/twig.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
install -m 755 "$target/release/twig" "$app/Contents/MacOS/twig"
swiftc -parse-as-library -target "$(uname -m)-apple-macosx13.0" src-tauri/MobileSettings.swift -o "$app/Contents/MacOS/TwigMobile"
codesign --force --sign - "$app/Contents/MacOS/TwigMobile"
strip -x "$app/Contents/MacOS/twig"
cp src-tauri/Info.plist "$app/Contents/Info.plist"
icons="$target/Wiki.iconset"
mkdir -p "$icons"
# Dock artwork occupies 824 of 1024 pixels. Keep the menu bar's source full size.
dock="$target/Wiki-dock.png"
sips -z 824 824 src-tauri/icons/icon.png --out "$dock" >/dev/null
sips -p 1024 1024 "$dock" >/dev/null
for n in 16 32 128 256 512; do
  sips -z "$n" "$n" "$dock" --out "$icons/icon_${n}x${n}.png" >/dev/null
  sips -z "$((2*n))" "$((2*n))" "$dock" --out "$icons/icon_${n}x${n}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/Wiki.icns"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
touch "$app"
echo "已生成 $app"
