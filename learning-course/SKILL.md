---
name: learning-course
description: "Build and continue evidence-backed multi-lesson courses for durable mastery."
disable-model-invocation: true
---

# 通用教学课程

## 核心约束

- 目标是 **durable mastery**：HTML 是课程源产物，PDF 按需导出；以考试/真题为主时改用 `exam-prep`，一次性答疑不建课程包。
- 跨会话可维护：`course.yaml` 存机器状态、`PLAN.md` 存课程契约与路线、`records/` 存原始反馈与判断；**mastery 只依据 finalized evidence 更新**，不依据讲过什么。
- **可视化与交互优先**：写正文前先判断概念有无状态、过程、参数或反直觉点；每课至少设计一个学生动作（不适合时在 `PLAN.md` 说明并用 Mermaid + 分步推导 + 检索题替代），详见 `references/lesson.md` §十三与 `references/assets.md`。
- **编程/实验课**：演示 demo、独立任务空桩与参考实现必须物理分离，并配一条自动检验命令（零手动替换调用点），详见 `references/labs.md`。
- 不能渲染 PDF 时保留 HTML 并说明限制，不创建伪 PDF；未完成视觉检查时明确标记未验证。

## 工作模式

- **create**：建立课程契约、课程包和第一课。
- **continue**：根据状态、到期复习和最新 evidence 继续教学。
- **export**：导出单课或整门课程，不改变学习状态。

向已有包添加资料直接在当前课程注册来源；课程内单独答疑进入 `teaching` phase（要求作答后转 `awaiting_evidence`，纯澄清后恢复原 phase），不生成新课件。

## 课程包

```text
{course}/
├── course.yaml / PLAN.md / INDEX.md / index.html
├── lessons/0001-<slug>.html      # 四位课号 + dash-case（分章包按 lessons/<章>/ 组织）
├── assets/
│   ├── kit/                      # kit.py sync 生成物（kit.js, kit.css, kit.lock.json）
│   └── course/                   # config.json, theme.css, nav.json, themes/
├── reference/                    # 配套资料与实验代码（结构见 references/labs.md）
├── records/inbox/                # 原始作答快照与学习记录
└── exports/shots/                # PDF 导出与 kit.py shot 视觉自检截图
```

创建前检查目标目录避免覆盖。模块管理（`kit.py sync / add / list / check`）与主题机制见 `references/assets.md`。

## Create

1. 确认学习者的真实目标与可观察成功标准；携带跨包补课交接时先读 `../shared/references/learning-handoff.md`。
2. 起点不确定且会影响路线时做最小诊断。
3. 读 `references/state.md` 确定 v3 初始状态并初始化课程包（主题预设与自创主题见 `references/assets.md`）：

   ```text
   python scripts/init_course.py --course-dir <course-dir> \
     --title "<课程标题>" --goal "<学习者真实目标>" [--language zh-CN] [--diagnostic] [--theme <id>]
   ```

4. 在 `PLAN.md` 维护课程路线、边界与验收标准（不可自动重建）。
5. 读 `references/lesson.md` 与 `references/assets.md`（按需加读 `references/render.md`、`references/labs.md`）：
   - 写 HTML 前先在 `PLAN.md` 写一行「教学表达选择」（概念类型、交互/可视化、学生动作、观察量、后备与证据）。
   - 从 `templates/lesson.html` 复制后替换占位的 `data-course-id` 与 `data-objective`（必须已在 `course.yaml` 定义）。
   - 遵循第三方库优先与原生语义 `data-*` 契约：静态流程/图表优先 Mermaid 与 `viz.kinds`，交互仿真孤岛（`kit-island`）须配状态驱动的图形主舞台（`.kit-island__stage`）与单步变化高亮，而非单独换字表格（见 `references/lesson.md` §12–13）。
6. 同步资产、校验并启动本地服务交付（自创主题或大改版式后用 `kit.py shot` 视觉自检）：

   ```text
   python kit/build/kit.py sync <course-dir>
   python kit/build/kit.py check <course-dir>
   python scripts/validate_course.py <course-dir> --strict-schema --pedagogical
   python kit/build/kit.py serve <course-dir> [--lan]
   ```

完成条件：成功标准与 objective 已落盘，第一课存在且至少含一个可视化/交互动作（或 `PLAN.md` 说明原因），`phase: awaiting_evidence`，同步与校验全部通过。

## Continue

1. 读取 `course.yaml`、`PLAN.md`、最近相关 lesson 与最新 `records/`（有交接时核对 `handoffs/`）。
2. schema 缺失、损坏或非 v3 时走 Recovery，不自动迁移。
3. 优先处理到期复习与学习者明确提出的问题。
4. 按 evidence 强度决定保持难度、补前置、增加变式、推进、设为 `uncertain` 或按 `../shared/references/learning-handoff.md` 发起/返回有界补课。
5. 制作下一课并运行 `kit.py sync` 同步导航，进入 `awaiting_evidence`；不提前创建不存在的反馈。

完成条件：所有新 mastery 均追溯到 finalized record；下一步明确且状态与索引通过校验。

## 注册来源

学习者提供教材、PDF、讲义或网页时先读 `../shared/references/material-intake.md`（从 `learning-course/` 目录运行，课程路径用绝对路径；网页无本地文件省略 `--raw`）：

```text
python ../shared/scripts/register_source.py <course-dir> \
  --title "<标题>" --type textbook --reliability unknown --raw <原文件路径>
python ../shared/scripts/validate_sources.py <course-dir>
```

完成条件：`sources/SOURCES.md` 已登记 `S###`，课件按契约引用来源，来源校验通过。

## Evidence 与反馈

每课必须提供获取掌握证据的机会。学习者作答后主动点击页尾「复制并提交学习记录」按钮：

- **serve 运行时**：实时写入 `records/inbox/` 与 `records/<NNNN>-feedback.md`（`pending`），Agent 直接读取落盘文件完成评估；
- **离线兜底**：复制结构化 Markdown 粘贴给 Agent，运行 `scripts/update_progress.py <course-dir> --lesson <N> --feedback-file <file>`（IndexedDB 离线补传与 `kit.py ingest` 细则见 `references/state.md` §六）。

定稿与状态更新：
1. 区分可观察行为与自述，按 `../shared/references/record-contract.md` 填写 `evidence_type`、`evidence_strength`、`independence`、`supported_objectives` 与具体「下一步」，将 `assessment_status` 设为 `finalized`；不改写原始反馈，不留占位符。
2. 用 `--evidence-record <record> --objective <ID=MASTERY>` 更新 `course.yaml`（除 `uncertain` 外必须引用 finalized record；复习间隔只由 `update_progress.py` 管理）。
3. 连续 3 条定稿记录为 `ai_guided` 时提醒缺乏独立验证，下一步安排无辅助变式或迁移任务。

## Recovery & Export

- **Recovery**：读 `references/state.md` §八，生成 `course.recovered.yaml` 并标注 confirmed / inferred / unknown，经用户确认后再替换 `course.yaml`；不提供 v2 自动迁移。
- **Export**：读 `references/export.md`，确认范围与 `student`/`review` 模式，输出到 `exports/` 并抽查分页、公式与图表。

## 验证

生成或修改课程后运行：

```text
python kit/build/kit.py check <course-dir>
python scripts/validate_course.py <course-dir> --strict-schema --pedagogical
python -X utf8 ../shared/scripts/quick_validate.py <skill-dir>
```

validator 只认显式 schema 与 `data-*` 契约。首次使用新组件、动态模型或版式时须实测页面渲染与后备；纯内容微调可复用已验证行为。

## 参考路由

课程侧参考（按需读取）：
- `references/state.md`：v3 状态 schema、record 格式、捕获/同步通道、诊断挂载与恢复。
- `references/lesson.md`：HTML 组件与 `data-*` 契约、双轨简写、教学模式、可视化优先与 Bloom 层级。
- `references/labs.md`：编程/实验课的 demo、独立任务、参考实现物理分离与自动检验规范。
- `references/assets.md`：Course Kit v2 模块管理（`core/auto/opt-in/serve`）、主题与自创主题、扩展开发与视觉验收。
- `references/render.md`：公式、图表、仿真孤岛与 LearnKit 运行时渲染。
- `references/export.md`：PDF 导出与打印验收。

共享层参考（按需读取）：
- `../shared/references/record-contract.md`：记录字段契约与独立性升级边界。
- `../shared/references/material-intake.md`：资料导入、摘录与来源冲突处理。
- `../shared/references/learning-handoff.md`：跨包有界补课交接与返回协议。
- `../shared/references/diagnostic-protocol.md`：诊断流程与错误分类。
- `../shared/references/transfer-rubric.md`：练习梯度与证据升级。

（`docs/` 为重构归档、`fixtures/acceptance/` 为验收测试、`fixtures/gallery/` 为组件单展，日常 create/continue 不读取。）
