# 来源与改写范围

本技能的中文主流程、选型与交付规则由本仓库维护。不是两个上游技能全文的拼接，也不声称迁入了全部官方能力。

## Remotion 官方技能

查阅时间：2026-10-16。所读入口 front matter 标注 `version: 4.0.536`。通过官方仓库页面与 raw 文件读取；Git 远端 HEAD 查询超时，未核验完整 commit，因此不标注虚构的固定快照。

主要参考：

- [仓库与技能索引](https://github.com/remotion-dev/skills)
- [总入口](https://github.com/remotion-dev/skills/blob/main/skills/remotion-best-practices/SKILL.md)：按任务加载资料，区分创建、字幕、预览、渲染。
- [Markup](https://github.com/remotion-dev/skills/blob/main/skills/remotion-markup/SKILL.md)：帧驱动、媒体与素材、场景结构、字体与文字检查、版本配套。
- [Audio](https://github.com/remotion-dev/skills/blob/main/skills/remotion-markup/audio.md)：裁剪、延迟、音量、播放速度及预览差异。
- [Calculate metadata](https://github.com/remotion-dev/skills/blob/main/skills/remotion-markup/calculate-metadata.md)：基于媒体信息设置时长与尺寸。
- [Local fonts](https://github.com/remotion-dev/skills/blob/main/skills/remotion-markup/local-fonts.md)：本地字体与字重加载。
- [Captions](https://github.com/remotion-dev/skills/blob/main/skills/remotion-captions/SKILL.md)：Caption 数据结构与字幕工作流。
- [Display captions](https://github.com/remotion-dev/skills/blob/main/skills/remotion-captions/display-captions.md)：字幕展示入口；本项目采用单行布局。
- [Rendering](https://github.com/remotion-dev/skills/blob/main/skills/remotion-render/SKILL.md)：视频、静帧和透明视频导出入口。

采用选择性提炼与改写，未下载官方整套技能。未采纳默认只打开 Studio、不默认导出视频，以及绑定 ElevenLabs 示例的工作方式；按用户明确交付目标及独立配音技能执行。使用新 API 前核对实际项目版本，不以这份笔记替代对应版本文档。

## vibe-motion 效果实现

来自 [vibe-motion/skills](https://github.com/vibe-motion/skills)，迁入 commit：`4c86c0d016a3ba22ee673428a494f3c44f84111f`。

保留 16 个效果/动画原则模块及原有脚本、组件、素材；将独立 SKILL.md 转为 GUIDE.md，移除独立 UI 入口，调整安装路径与 Python 命令。它们作为可选实现资料，由统一流程协调。上游原文语言保留。迁移做了资源一致性和脚本语法检查，没有重新运行全部渲染项目。

## 本项目经验

Policy Gradient 中文视频提供了字体缺字、公式排版、语速波动、按语音切单行字幕、静帧缓存与字幕刷新等经验。对应产物可能在未跟踪的 outputs 目录，技能不能假定实例文件总在；通用工作方式已写入正文。

后续维护按具体任务更新相关指南与来源，不恢复 submodule，不批量覆盖已做的本地适配。不据此对第三方素材或代码作超出来源的许可承诺。
