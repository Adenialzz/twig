---
name: openui
description: 在 Web 工作台回复中嵌入 OpenUI Lang（https://github.com/thesysdev/openui）交互式轻量界面（卡片、指标、对比表、柱状图、标签页、Wiki 文档卡与追问按钮）。当用户调用 /openui，或要求用可视化卡片、对比面板、交互界面呈现回答时使用。
---

# OpenUI 工作台可视化输出

本工作台前端基于 [thesysdev/openui](https://github.com/thesysdev/openui)（`@openuidev/react-lang`），支持在普通 Markdown 回复中混排 ```` ```openui ````（或 ```` ```openui-lang ````）代码块，实时流式渲染为交互组件。

## 使用原则

1. **按需混排**：简短结论、长文解释、代码与公式仍使用普通 Markdown；把适合结构化展示、对比、汇总、导航或引导追问的部分放进 ```` ```openui ```` 代码块。
2. **先结构后数据（流式友好）**：始终把 `root = Stack(...)` 写在第一行，先声明骨架，再在后面逐行定义被引用的子组件与数据。
3. **只用下方已注册组件**：参数严格按**位置顺序**传入，**禁止**写 `direction: "row"` 这类命名参数，可选参数可从末尾省略。
4. **所有变量必须被 `root` 可达**：除 `root` 外，每个定义的标识符都必须被父组件引用，否则会被静默丢弃。
5. **诚实引用 Wiki 文档**：`DocLink` 只能传入 `wiki/index.json` 中真实存在的 `doc_id`，不要编造 ID。

## 可用组件签名

组件定义见 `web/src/agent/openui.tsx`。带 `?` 的参数可选。

### 布局与容器
- `Stack(children: (Card | Tabs | Row | Text | Badge | Metric | DocLink | ActionButton | Table | BarChart)[], direction?: "column" | "row", gap?: "s" | "m" | "l")` — 根容器与纵向/横向排布（`direction: "row"` 适合并排多张卡片或指标）
- `Card(children: (Text | Badge | Metric | DocLink | ActionButton | Table | BarChart | Row)[], title?: string, subtitle?: string)` — 带标题和副标题的卡片容器
- `Row(children: (Text | Badge | Metric | DocLink | ActionButton | Table | BarChart)[], gap?: "s" | "m" | "l")` — 卡片内或顶层的横向换行行，适合放一排标签、指标或操作按钮
- `Tabs(items: TabItem[], label?: string)` — 单行标签页容器，本地点击切换视角
- `TabItem(label: string, children: (Text | Badge | Metric | DocLink | ActionButton | Table | BarChart | Row | Card)[])` — 单个标签页项

### 内容与数据
- `Text(content: string, variant?: "title" | "subtitle" | "body" | "muted")` — 文本（标题/副标题/正文/次要说明）
- `Badge(label: string, tone?: "neutral" | "accent" | "warn" | "danger")` — 状态/分类标签
- `Metric(label: string, value: string, delta?: string, tone?: "neutral" | "accent" | "warn" | "danger")` — 关键指标卡
- `Table(columns: string[], rows: string[][], caption?: string)` — 响应式对比/数据表（`rows` 每行元素数量与 `columns` 一致，值均为字符串）
- `BarChart(labels: string[], values: number[], unit?: string, title?: string)` — 水平柱状对比图（`values` 为数字数组，与 `labels` 一一对应）

### Wiki 联动与交互
- `DocLink(docId: string, note?: string)` — 可点击的 Wiki 资料卡，前端自动根据 `docId` 显示标题与类型，点击跳转到对应文档
- `ActionButton(label: string, prompt: string, variant?: "primary" | "secondary")` — 追问按钮，点击后把 `prompt` 填入工作台输入框供用户确认发送

## 语法要点

- 每行一条赋值语句：`id = Component(arg1, arg2)`。
- 字符串统一使用双引号 `"..."`，内部双引号用 `\"` 转义。
- `Table` 的单元格统一用字符串；`BarChart` 的 `values` 用数字。
- 涉及 Wiki 内容时，仍遵循 `wiki-query` 技能的查库与事实核验要求。

## 示例

### 示例 1：多方案对比与柱状图

```openui
root = Stack([header, metrics, tabs, actions], "column", "m")
header = Row([title, tag], "s")
title = Text("Generative UI 方案对比", "title")
tag = Badge("已验证", "accent")
metrics = Row([m1, m2], "m")
m1 = Metric("OpenUI Lang", "4,800", "较 JSON 省 52.8%", "accent")
m2 = Metric("JSON-Render", "10,180", "基准对照", "neutral")
tabs = Tabs([tabCompare, tabChart], "方案视角")
tabCompare = TabItem("核心对比", [cmpTable])
tabChart = TabItem("Token 消耗", [chart])
cmpTable = Table(["方案", "输出格式", "特点"], [["OpenUI", "行式 DSL", "位置参数更省 token"], ["json-render", "JSONL Patch", "生态通用"]], "主要差异")
chart = BarChart(["OpenUI Lang", "YAML", "JSON-Render"], [4800, 9122, 10180], "tokens", "7 场景总 Token 数")
actions = Row([btn1, btn2], "s")
btn1 = ActionButton("展开对比 A2UI", "帮我展开对比一下 OpenUI 和 Google A2UI 的架构差异", "primary")
btn2 = ActionButton("查看收录建议", "如果把 OpenUI 收录到本仓库 wiki，建议归到哪些 topic？", "secondary")
```

### 示例 2：带 Wiki 文档跳转的专题卡片

```openui
root = Stack([summaryCard, nextSteps], "column", "m")
summaryCard = Card([intro, docs], "相关知识库资料", "点击卡片直接打开对应文档")
intro = Text("以下资料覆盖了当前问题的背景与关键结论。", "muted")
docs = Row([d1], "s")
d1 = DocLink("example-doc-id", "核心设计背景与架构取舍")
nextSteps = Row([followUp], "s")
followUp = ActionButton("继续追问实现细节", "请结合上述资料，详细讲讲具体实现路径", "primary")
```

## 输出前自检

1. 第一行是否为 `root = Stack(...)`？
2. 是否只使用了上面列出的 12 个组件，且全部采用位置参数？
3. 除 `root` 外，所有定义的变量是否都被引用？
4. 是否闭合了 ```` ``` ```` 代码块？
