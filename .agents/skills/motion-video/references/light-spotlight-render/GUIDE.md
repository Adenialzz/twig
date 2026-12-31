> 本文是 motion-video 的效果参考，不是独立技能。已随附的 scripts/、assets/ 和 references/ 资源以本文所在目录为基准；正文要求创建的文件放到目标渲染项目。只在使用此效果时读取。

# Light Spotlight Render

## Workflow

1. Collect the animation parameters:
   - `label_text`
   - `swing_angle_degrees`
   - `swing_cycle_seconds`
   - `lamp_scale`
   - `glow_opacity`
   - `mask_color`
   - `text_color`
   - `background_color`
   - `video_width`
   - `video_height`
   - optional `output`
2. Resolve the installed skill directory and run `scripts/render_light_spotlight.py`.
3. Return the final absolute HTML path printed by the script.

## Command

```bash
uv run python scripts/render_light_spotlight.py \
  --label-text "vibe-motion" \
  --output "out/light-spotlight-vibe-motion.html"
```

## Installed Skill Resolution

Use the installed skill copy, not the source repo checkout:

```bash
skill_dir="$(git rev-parse --show-toplevel)/.agents/skills/motion-video/references/light-spotlight-render"

uv run python "$skill_dir/scripts/render_light_spotlight.py" \
  --label-text "vibe-motion" \
  --output "$(pwd)/out/light-spotlight-vibe-motion.html"
```

## Behavior

- Read `assets/light_spotlight_template.html`.
- Replace template placeholders with sanitized parameter values.
- Keep the SVG spotlight animation self-contained in one HTML file.
- Default output name is derived from `label_text`.
- Preserve the top-vertex lamp scale pivot so the spotlight grows from the lamp tip rather than the swing axis.
- Allow `background_color=transparent` for transparent-background workflows.

## Output

- Primary output: a standalone `.html` animation file.
- Tell the user to open the HTML file in a browser to preview the animation.
- If the user wants video output after generating the HTML, suggest rendering it with another tool or browser capture flow rather than rewriting the skill.
