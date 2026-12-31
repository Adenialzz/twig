#!/bin/bash
# Local macOS build. The binary uses this checkout's .venv and web/dist.
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo "需要在 macOS 上构建桌面应用。" >&2; exit 1; }
# Tauri's dev mode replaces the Dock icon at launch with the unpadded tray PNG.
# Use production mode so macOS keeps the bundle's padded .icns.
cargo build --release --locked --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml
target="${CARGO_TARGET_DIR:-src-tauri/target}"
app="$target/twig.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
install -m 755 "$target/release/twig" "$app/Contents/MacOS/twig"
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
