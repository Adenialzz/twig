> 本文是 motion-video 的效果参考，不是独立技能。已随附的 scripts/、assets/ 和 references/ 资源以本文所在目录为基准；正文要求创建的文件放到目标渲染项目。只在使用此效果时读取。

# Procedural Fish Render

## Workflow

1. Resolve `skill_dir` and run the helper script:
   ```bash
   skill_dir="$(git rev-parse --show-toplevel)/.agents/skills/motion-video/references/procedural-fish-render"

   uv run python "$skill_dir/scripts/render_procedural_fish.py"
   ```
2. Optional parameters:
   ```bash
   uv run python "$skill_dir/scripts/render_procedural_fish.py" \
     --workspace "$(pwd)" \
     --output "out/procedural-fish-custom.mov" \
     --props-file "shared/project/render-presets/default.json"
   ```
3. Return the final absolute video path printed by the script.

## Behavior

- Repository source is fixed to `https://github.com/vibe-motion/procedural-fish` by default.
- If local repo exists, the script performs `git fetch` + `git checkout main` + `git pull --ff-only`.
- If local repo does not exist, the script clones it.
- Rendering always uses project command `pnpm run remotion:render`.
- Default output is `out/procedural-fish-transparent.mov`.
- Default props file is `shared/project/render-presets/default.json`.
