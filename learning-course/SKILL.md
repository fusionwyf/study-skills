---
name: learning-course
description: "Build and continue evidence-backed multi-lesson courses for durable mastery."
disable-model-invocation: true
---

# 通用教学课程

## 核心约束

以 durable mastery 为目标，把主题组织成可持续的自适应课程。HTML 是课程内容源产物；PDF 是按需生成的静态发布物。

考试日期、目标分数、真题和 readiness 是主要目标时，选择 exam-prep；一次性辅导直接处理，不建课程包。

课程必须能够跨 Agent、跨会话继续维护：

- `course.yaml` 保存机器状态。
- `PLAN.md` 保存学习者可读、可人工维护的课程契约、路线和边界。
- `records/` 保存学习者原始反馈、可观察行为和 Agent 判断。
- mastery 依据学习证据更新，不依据 Agent 已经讲过什么。

不能渲染 PDF 时保留 HTML 并说明限制，不创建伪 PDF。无法完成要求的视觉检查时明确标记未验证。

## 教学表达：可视化与交互优先

写文字之前先判断：这个概念有没有**状态、过程、参数或反直觉点**？有，就优先设计一个学生可操作的表达，而不是只写段落。

- **连续演化 / 状态随时间变化** → `kit-island`：播放、步进、回放、改参数。
- **参数关系 / 权衡** → `kit-param` + 联动输出，或 `viz` 图表。
- **反直觉事实** → `kit-predict`：先让学习者承诺答案，再揭晓。
- **流程 / 状态机 / 时序** → Mermaid + `learning.step` 分步展开。
- **数据 / 几何** → `viz.kinds.chart` / `plot` / `spatial`（opt-in，必须有 fallback）。

每节课至少设计一个**学生动作**——预测、调参、步进、观察、分类或复述；如果主题确实不适合交互，用 Mermaid + 分步推导 + 检索题替代，并在 `PLAN.md` 写明原因。可视化必须服务于一个可观察的学习判断，不做装饰性动画；必须有 `data-viz-fallback`、无脚本/打印可读、`prefers-reduced-motion` 处理，并接入一条 evidence（预测原文、参数探索或仿真观察）。组件选择与质量检查见 `references/lesson.md` §13 与 `references/assets.md`。

## 工作模式

- **create**：建立课程契约、课程包和第一课。
- **continue**：根据状态、到期复习和最新 evidence 继续教学。
- **export**：导出单课或整门课程，不改变学习状态。

向已有包添加资料是当前课程的内部操作，按下文注册来源，不要求切换 skill。

单次答疑保持普通答疑。课程中的独立知识问题可以进入 `teaching` phase，但回答本身不等于生成新课件。

## 课程包

```text
{course}/
├── course.yaml
├── PLAN.md
├── INDEX.md
├── index.html
├── lessons/0001-<slug>.html
├── assets/
│   ├── kit/             # Course Kit v2 生成物 (kit.js, kit.css, kit.lock.json)
│   └── course/          # 课程专用配置 (config.json, theme.css, themes/ 自创主题)
├── reference/
├── records/
│   └── inbox/           # 浏览器作答原始快照（点击提交后由 kit.py serve 写入）
└── exports/
    └── shots/           # kit.py shot 视觉自检截图
```

保留完整目录骨架。课号使用四位连续数字，slug 使用安全的 dash-case。创建前检查现有文件，避免覆盖已有课程。

Course Kit v2 将所有教学资产统一维护在 `kit/`（L0 运行时、L1 基础设施与主题、L2 块外壳、L3 页面骨架与 TOC、L4 题目与记录、L5 可视化）。课程包通过 `python kit/build/kit.py sync <course-dir>` 自动扫描课件，按需将 auto 与 opt-in 模块打包为单文件 `assets/kit/kit.js` 与 `assets/kit/kit.css`，并写入 `kit.lock.json`。

## Create

1. 确认学习者的真实目标和可观察成功标准。动机、基础、时间和其他约束只在会影响路线时补充。
   携带补课交接文件时先读取 `../shared/references/learning-handoff.md`，将 goal、boundary 和返回条件写入目标包 `PLAN.md`，保存交接路径并遵守该边界。
2. 当起点不确定且会改变路线时进行最小诊断；题数和形式由 Agent 决定。
3. 读取 `references/state.md`，确定 v3 初始状态，再初始化课程包：

   ```text
   python scripts/init_course.py --course-dir <course-dir> \
     --title "<课程标题>" --goal "<学习者真实目标>" [--language zh-CN] [--diagnostic]
   ```

   `--course-dir`、`--title`、`--goal` 均为必填；`--diagnostic` 只在第 2 步判定起点需要诊断时传入；`--theme` 选择视觉预设（内置 8 套：`swiss`/`blueprint`/`riso`/`brutal`/`field`/`course`/`ink`/`paper`，按学科匹配——理工/数学优先 `swiss` 或 `blueprint`，编程/练习优先 `brutal` 或 `blueprint`，通识/概念优先 `riso`，自然/生物/人文笔记优先 `field`）。目标目录已存在时脚本拒绝覆盖，除非显式加 `--force`。
   若课程有鲜明的学科气质或学习者提出了特殊审美偏好，允许并鼓励在 `<course-dir>/assets/course/themes/<name>.css` 中自创课程专属预设（写法见 `references/assets.md`），`kit.py sync` 会自动发现并注入。
4. 在 `PLAN.md` 中维护课程路线和边界。它不是可重新生成文件。
5. 读取 `references/lesson.md` 与 `references/assets.md`，按课程目标从 `kit/catalog.json` 选择已实现能力；有公式、图形或动态模型时读取 `references/render.md`。以原生语义 HTML + data-* 契约为制作入口，生成一个具有可验证学习成果和 evidence opportunity 的 HTML 课件。
   生成 HTML 前先在 `PLAN.md` 写一行「教学表达选择」：本课的核心概念类型、选用的交互/可视化、学生动作、要观察的量、后备与证据；至少一个学生动作。
   把学习者要求的深度、视觉风格、交互与验收标准写入课程 `PLAN.md`；不足的能力按 assets 协议选择静态表达或课程专用扩展。
   成熟第三方库优先，允许固定版本 CDN；代码使用原生 `<pre><code class="language-...">`（由 Kit 块外壳与 highlight.js 渲染），公式使用 KaTeX 语法（`\(...\)` / `\[...\]`），流程图/状态图/时序图使用 Mermaid（`<pre class="mermaid">`），不手写 SVG 替代 Mermaid 能表达的图形。题目统一使用 `<section class="question" data-role="evidence" data-kind="...">` 题块（或 `<kit-question>` 双轨简写）。反直觉事实前用 `<kit-predict>` 先预测后揭晓；联动参数用 `<kit-param>`；连续演化仿真用 `<kit-island>`；版式用 `.sidenote` / `.wide` / `.pull-quote` 打破卡片堆砌（契约见 `references/lesson.md` §9–12）。视觉定制写入 `assets/course/theme.css`，主题与第三方配置写入 `assets/course/config.json`。
   `templates/lesson.html` 是标准课件模板：复制后必须替换其中占位的 `data-course-id` 与 `data-objective`，并确保该 objective 已写入 `course.yaml` 的 `objectives`。
6. 运行 `python kit/build/kit.py sync <course-dir>` 同步模块并重新生成 `nav.json`（导航与进度数据），然后验证课程包：

   ```text
   python kit/build/kit.py sync <course-dir>
   python kit/build/kit.py check <course-dir>
   python scripts/validate_course.py <course-dir> --strict-schema --pedagogical
   ```

完成条件：成功标准和 objective 已写入状态，第一课文件存在且引用已定义 objective，第一课至少有一个可视化/交互环节（或 PLAN 说明为何不适合），phase 为 `awaiting_evidence`，模块已同步，nav.json 已更新，验证命令均通过。
向学习者交付课件时启动本地服务（学习者点击提交后实时落盘，无需手动收集反馈）：

```text
python kit/build/kit.py serve <course-dir> [--lan]
```

服务同时托管只读仪表盘 `http://127.0.0.1:<port>/dashboard`（目标掌握地图、独立性分布、证据时间线、到期复习队列与收件箱），其数据来自三个只读端点：`/api/course`（course.yaml 状态）、`/api/records`（记录 frontmatter 摘要）、`/api/inbox`（设备原始快照）。自创主题或大改版式后必须运行 `python kit/build/kit.py shot <course-dir>` 截图自检（对比度、溢出、公式与图表渲染）。分章课程用 `--chapter <目录名>` 指定章节；同名课号跨章重复时，`--lesson` 必须配合 `--chapter`，否则脚本会报歧义而不是静默覆盖前一章的截图。

## Continue

1. 读取 `course.yaml`、`PLAN.md`、最近相关 lesson 和最新 `records/`；有交接时同时定位 `PLAN.md` 保存的 incoming 交接路径或当前包 `handoffs/` 中的 outgoing 交接。
2. schema 缺失、损坏或不是 v3 时按 recovery 处理，不自动迁移。
3. 优先处理到期复习和学习者明确提出的问题。
4. 根据 evidence 强度决定保持难度、补前置、增加变式、推进或设为 `uncertain`。
   若有 incoming 交接、已有跨包交接待返回，或 finalized evidence 表明需要独立的有界补课包，读取 `../shared/references/learning-handoff.md` 并按对应分支处理。incoming 补课获得约定的返回证据时执行协议的返回分支；课程内可补的前置仍按本流程教学。
5. 制作下一课时复用 `PLAN.md` 的制作约定，按 `references/assets.md` 检查资产选择与接线；若本课主题适合但还没有交互/可视化，优先补一个学生动作，而不是继续增加文字段落。生成下一课后运行 `python kit/build/kit.py sync <course-dir>` 同步模块与导航，进入 `awaiting_evidence`。不要提前创建不存在的反馈。

完成条件：所有新 mastery 都可追溯到 finalized record；下一项动作是到期复习、针对性补救、有界补课交接或一节引用已定义 objective 的新课；状态与索引已经验证。

单独回答课程问题时使用 `teaching`：要求学习者作答后进入 `awaiting_evidence`；纯澄清后恢复先前 phase。生成课件不使用 `teaching`。

## 注册来源

学习者提供 PDF、教材、讲义或网页时，读取 `../shared/references/material-intake.md`。从 `learning-course/` 目录运行（目标包路径使用绝对路径）：

```text
python ../shared/scripts/register_source.py <course-dir> \
  --title "<标题>" --type textbook --reliability unknown --raw <原文件路径>
python ../shared/scripts/validate_sources.py <course-dir>
```

按实际资料选择 type 和 reliability；网页无本地文件时省略 `--raw`。完成条件：`sources/SOURCES.md` 已登记 `S###`，所需摘录与主张可回查，lesson 按组件契约引用来源，来源校验通过。

## Evidence 与反馈

每课必须包含一个获取掌握证据的机会。证据可以是练习答案、解释、作品、操作结果、反思或普通聊天回复。

捕获入口是课件末尾的**"复制并提交学习记录"按钮**——学习者作答完成后**主动点击**提交（不做后台自动同步）。每次点击同时做两件事：把学习记录提交给 `kit.py serve`（运行时），并把同样的 Markdown 复制到剪贴板（离线兜底）。产出的 `records/<NNNN>-feedback.md` 模板收敛在 `scripts/record_builder.py`，各路径字节级一致。

- **提交（serve 运行时）**：点击后服务进程把设备快照写入 `records/inbox/`，并实时合成/更新 `records/<NNNN>-feedback.md`（`assessment_status: pending`）与 `course.yaml` 的 `last_feedback`。学习者回到对话窗口后，Agent **直接读取已落盘的 record 文件**完成教学评估：区分可观察行为与自我报告，填写 evidence type、strength、independence、supported objectives 与「下一步」段（next_action 具体到下一次动作），设为 `finalized`。已被 Agent 定稿的 record 不会被新提交覆盖（原始快照保留在 `records/inbox/`）。
- **复制（离线兜底）**：未启动服务时点击按钮得到剪贴板里的结构化 Markdown（原始答案、检查次数、提示使用、即时判定、反思），学习者粘贴给 Agent 后运行 `scripts/update_progress.py <course-dir> --lesson <N> --feedback-file <file>`。
- **离线补传**：点击时若无法提交（serve 未运行或断网），payload 暂存浏览器（IndexedDB）；下次以 http(s) 打开任一课件页面时自动补传，成功后清除。手动导出 JSON 放入 `records/inbox/` 的补偿路径不变（`kit.py ingest <course-dir>` 或 `update_progress.py --from-inbox`）。

定稿与状态更新（两条通道相同）：

1. record 保持 `assessment_status: pending` 直到 Agent 填写判断；独立性字段与升级边界读取 `../shared/references/record-contract.md`；页面反馈包含多轮回答时逐轮保留问题与原话。
2. 使用 `--evidence-record <record> --objective <ID=MASTERY>` 更新状态。objective 必须已经存在，record 必须明确支持该更新。

完成条件：原始反馈未被改写，finalized record 不含待判断占位符，状态中的 evidence type、strength 和 mastery 与 record frontmatter 一致。除 `uncertain` 外，修改 mastery 必须引用 finalized record。复习间隔只由 `update_progress.py` 的当前算法管理，主文件不复制算法。

最近 3 条定稿记录连续为 `ai_guided` 时提醒近期缺乏独立验证，下一步安排无辅助变式或迁移任务。这是补证信号，不能据此断言能力下降；长期比较应使用难度、允许工具和评分标准可比的独立测试。

**编程/实验课的独立任务物理分离与自动检验**：含代码实测的课程中，演示 demo、学习者独立实现任务与参考实现必须物理拆分为独立文件/目录（共享组件抽离到公共模块，任务文件只放空桩与独立测试驱动，参考实现放入独立目录）——禁止把 `ref_*` 参考函数体与学习者待写任务混在同一源码里靠"自觉不看"隔离，也**禁止要求学习者手动改名或替换调用点**。每道独立任务必须配备**一条自动检验命令**（如 `make testXX` / `pytest ...`），学习者写完空桩后直接运行该命令即可自动完成编译检查、逐项用例断言与通过/失败退出码判定；参考实现通过独立命令（如 `make refXX`）复用同一测试驱动校验。详见 `references/lesson.md` §二。

## Recovery

读取 `references/state.md`。从 `PLAN.md`、`INDEX.md`、lessons 和 records 生成 `course.recovered.yaml`，标明 confirmed、inferred 和 unknown；用户确认后才替换原 `course.yaml`。不要提供或执行 v2 自动迁移。

## Export

读取 `references/export.md`，确认范围和 `student`/`review` 模式，再使用 `scripts/export_pdf.py` 或可用的浏览器打印能力。PDF 放入 `exports/`；打印课件且模型具备视觉能力时检查分页、公式、图表、重叠和裁切。

## 参考路由

课程侧参考文档按任务读取：

- `references/state.md`：创建、更新、续学或恢复课程状态；诊断与综合评估的挂载规则。诊断执行、练习梯度、证据升级和错误干预的细则见 `../shared/references/`。
- `references/lesson.md`：创建或修改 HTML 课件组件、选择学科教学模式、设计认知层级。
- `references/assets.md`：制作或修改课件时选择资源、模块同步、领域扩展和验收。
- `references/render.md`：公式、图表、交互可视化等运行时渲染（LearnKit、KaTeX、可视化适配器、可选组件与主题）。
- `references/export.md`：导出或审查 PDF。

共享层按需读取：

- 记录字段契约、record 校验报错：读取 `../shared/references/record-contract.md`。
- 导入资料、摘录、主张追踪或来源冲突：读取 `../shared/references/material-intake.md`。
- 跨包补课的创建、续接或返回：读取 `../shared/references/learning-handoff.md`。
- 诊断流程与错误分类：读取 `../shared/references/diagnostic-protocol.md`。
- 练习梯度与证据升级：读取 `../shared/references/transfer-rubric.md`。

（注：`docs/` 目录仅作为底层重构历史与工程归档，不作为 Agent 运行时参考文档；`fixtures/acceptance/` 用于资产与交互验收测试，日常 create/continue 不读取；`fixtures/gallery/` 展示单个组件的独立演示。）

## 模块管理与可选组件

Course Kit v2 采用 `core / auto / opt-in / serve` 四态模块管理（`serve` 为 `kit.py serve` 托管、不进入课程包的模块，如只读仪表盘 `shell.dashboard`）：

- **core**（运行时基础设施 L0、视觉基础与主题 L1、公共块外壳 `content._block`、外壳骨架与目录 `shell.*`、学习记录模型 `learning.records`）：随 `kit.js` 与 `kit.css` 默认包含。
- **auto**（内容增强 `content.*`、统一题目 `learning.question`、步骤向导 `learning.step`、可视化核心 `viz.core` 及通用 kind）：`kit sync` 扫描课件 HTML 自动识别并纳入打包，无需作者手动安装。
- **opt-in**（图表 `viz.kinds.chart`、空间几何 `viz.kinds.spatial` 等重型依赖）：按需添加：

```text
python kit/build/kit.py add <course-dir> viz.kinds.chart
python kit/build/kit.py add <course-dir> viz.kinds.spatial
```

模块列表与能力说明可通过 `python kit/build/kit.py list` 查询。
`python kit/build/kit.py check <course-dir>` 用于校验课程 `kit.lock.json` 的模块与文件哈希完整性。

## 验证

生成或修改课程后运行：

```text
python kit/build/kit.py check <course-dir>
python scripts/validate_course.py <course-dir> --strict-schema --pedagogical
python -X utf8 ../shared/scripts/quick_validate.py <skill-dir>
```

validator 只认显式 schema 和 `data-*` 契约，不使用关键词猜测。首次使用新的组件、动态模型或布局时，按 assets 协议实际打开页面检查初始化、交互、窄屏与无脚本/打印后备；不能完成时报告未验证。纯内容微调可复用已验证的组件行为。
