# FEATURE_EXPORT.md - 数据导出功能设计说明

> 本文档描述在"智能数据库查询工具"上扩展的**结果导出模块**：导出格式、
> 交互设计、自动化命令，以及导出子任务如何被拆解并逐步呈现给用户。

---

## 1. 功能定位

导出模块让用户把查询结果落成文件，提供三条互补的使用路径：

| 路径 | 入口 | 特点 |
| --- | --- | --- |
| 结果卡片按钮 | RESULTS 卡片右上角 `EXPORT CSV` / `EXPORT JSON` | 直接点击，保留大数据量二次确认 |
| AI 助手对话 | 右下角悬浮"查查"鸭子图标 | 自然语言触发，能看到子任务逐个完成 |
| 终端命令 | Claude Code 自定义命令 `/dump-result` | 一行命令完成"跑查询 + 落文件" |

支持 **CSV** 与 **JSON**。文件名形如 `query_export_interview_db_20260805_093000.csv`
（本地时间紧凑数字串，Windows 下不会有非法冒号），带时间戳避免相互覆盖。

---

## 2. 模块设计

### 2.1 导出流水线：utils/resultExporter.ts

导出逻辑不写在页面组件里，而是抽成独立模块 `frontend/src/utils/resultExporter.ts`，
建模为三段式流水线，每段对应一个子任务：

| 阶段 | 函数 | 职责 |
| --- | --- | --- |
| ① 取出结果集 | `resolveDataset(result)` | 校验结果集是否可导出，不可导出直接抛错 |
| ② 转成目标格式 | `serializeResult(result, kind)` | CSV：全字段引号转义 + UTF-8 BOM（Excel 打开不乱码），CRLF 行尾；JSON：带 `exportedAt` / `columns` / `rowCount` 的结构化对象 |
| ③ 保存到本地 | `saveToLocal(text, file, mime)` | 构造 Blob、触发下载并立刻释放对象 URL |

入口函数 `runResultExport(result, databaseName, kind)` 依次驱动三个阶段，
返回 `{ file, rows, kind }` 摘要；文件名由 `composeExportFilename` 生成。

> **抽成独立模块的原因**：结果卡片按钮、查查助手、终端命令三条路径共享同一份
> 序列化与落盘规则，任何格式调整只需改一处。

### 2.2 对话入口：AI 助手"查查"

屏幕右下角有一只**黄色小鸭子**悬浮图标（呼应项目的 MotherDuck 视觉：黄色身体、
橙色鸭嘴、黑色 2px 描边、轻微摇摆漂浮动画），点开是对话面板：

- **人设**：数据库导出小帮手"查查"，语气轻快，自称"查查"。
- **意图理解**：完全本地识别，不依赖任何 API Key。实现方式是**规则表驱动**——
  `INTENT_RULES` 数组按优先级排列 `正则 -> 意图` 映射，`detectIntent` 取第一个
  命中项；格式词（csv/json）永远排在泛化动词（导出/保存）之前，避免"导出 csv"
  被泛化意图截胡。覆盖问候、求助、导出、执行指引、致谢、拒绝等意图，未命中时
  给出引导话术。
- **快捷回复**：消息气泡下方附可点按的快捷按钮（如 `存成 CSV` / `存成 JSON` /
  `先不用`），按钮文案同样走意图识别，等价于用户输入。
- **主动搭话**：用户点 `EXECUTE` 成功后，`Home` 调用
  `useAssistantChat().handleQueryDone(result, dbName)`，面板自动展开并询问：

  > "这条查询跑完了，一共 N 行。需要查查帮你把结果存成文件吗？"

  附带 `存成 CSV` / `存成 JSON` / `先不用` 三个快捷按钮——满足"执行完数据操作后
  AI 主动弹出提示"的要求。

### 2.3 终端入口：Claude Code 自定义命令

新增 `.claude/commands/dump-result.md`，把"跑查询"和"落文件"合并成一条命令：

```
/dump-result interview_db csv SELECT * FROM candidates LIMIT 50
```

命令内部由 Agent 串联完成：

1. `curl` 探活后端 `/health`，不通则提示 `make dev-backend` 并终止；
2. `POST /api/v1/dbs/<database>/query` 执行 SQL；
3. 用内嵌的 **Node** 单行脚本把响应转成 CSV / JSON（与前端流水线同一套规则：
   BOM、全字段引号、CRLF、结构化 JSON），写入 `out/` 目录；
4. 汇报行数、耗时与文件绝对路径。

原来"写 SQL → 点 EXECUTE → 等结果 → 点导出 → 选格式"的五步操作被压缩成一句话。

---

## 3. 子任务拆解与可见的执行过程

"导出"被显式拆成三个子任务，查查在气泡里逐步点亮它们，让 Agent 的协调过程
对用户可见而不是黑盒：

```
用户："存成 CSV"
   │
   ▼
查查：收到！查查按三步来处理：
   ⑴ 取出结果集          ← resolveDataset()
   ⑵ 转成 CSV 文本       ← serializeResult()
   ⑶ 保存到本地          ← saveToLocal()
   │（每完成一段，编号圆点变成 ✓，段间有短暂停顿模拟"思考"）
   ▼
查查：搞定！文件 xxx.csv（N 行）已经存到你的电脑上了~
```

- **取出结果集**：从最近一次 EXECUTE 的缓存结果（`lastResult`）读取；没有结果
  时引导用户先执行查询。
- **转成目标格式**：按用户选择调用对应序列化逻辑。
- **保存到本地**：生成带时间戳的文件名，触发浏览器下载。

每段状态在气泡内实时刷新（`waiting -> ok`）。终端侧 `/dump-result` 把同样的
三段交给 Claude Code Agent 在命令行完成。

---

## 4. 实现细节

### 4.1 文件布局

```
frontend/src/
├── utils/
│   └── resultExporter.ts                # 新增：三段式导出流水线
├── context/
│   └── AssistantChatContext.tsx         # 新增：查查 Provider + 悬浮组件
├── App.tsx                              # 修改：AssistantChatProvider 包裹 Home
└── pages/
    └── Home.tsx                         # 修改：EXECUTE 后调用 handleQueryDone；按钮复用流水线

.claude/commands/
└── dump-result.md                       # 新增：一行命令"跑查询 + 落文件"
```

### 4.2 核心组件：AssistantChatContext

- React Context 只暴露一个方法 `handleQueryDone(result, databaseName)`，
  供 `Home` 在查询成功后调用。
- Provider 内部维护对话条目、最近结果集与面板开关状态，并渲染悬浮图标与面板。
- 对话与导出在前端闭环，不需要新增后端接口。

### 4.3 调用链

```
Home: EXECUTE 成功
  └─> assistant.handleQueryDone(result, db)
        └─> 查查面板自动展开 + 主动询问
              └─> 用户点"存成 CSV" / 输入"存成 csv"
                    └─> detectIntent() -> want_csv
                          └─> performExport("csv")
                                ├─ ① resolveDataset()
                                ├─ ② serializeResult()
                                └─ ③ saveToLocal() 触发下载
```

### 4.4 视觉

延续项目的 MotherDuck 风格（奶油色背景、黑色 2px 描边、2px 圆角、大写粗体
标题），查查的面板头部用主题青绿 `#16AA98`、用户气泡用浅青 `#D9F2EC`、
快捷按钮用淡黄 `#FFF6D6`，与整体界面同一家族。

---

## 5. 设计取舍

| 议题 | 取舍 | 理由 |
| --- | --- | --- |
| 意图识别放哪 | 纯前端规则表 | 后端 `openai_api_key` 为必填项，无 Key 时后端起不来；本地识别保证任何环境可演示，且导出相关意图集合小、正则规则足够可靠 |
| 主动提示形式 | 自动展开面板 + 快捷按钮 | 要求是"弹出提示"，自动展开最直接；快捷按钮让用户零输入即可决策 |
| CSV 编码 | 带 UTF-8 BOM + CRLF | 用 Excel 双击打开中文不乱码，跨平台表格软件兼容性最好 |
| JSON 结构 | 包一层元信息 | 除数据行外附 `exportedAt` / `columns` / `rowCount`，落盘文件自解释，便于留档比对 |
| 自动化载体 | Claude Code 自定义命令 | 任务要求体现 Agent / Command 能力；一条命令串起"执行 + 导出" |

**后续演进**：需要更聪明的对话时，可在后端加 `/api/v1/dbs/{name}/assistant`
聊天接口（复用现有 OpenAI 客户端，用 function calling 反过来调导出流水线），
前端只需把 `detectIntent` 换成该接口调用，其余流程不动。

---

## 6. 如何验证

1. `cd frontend && npx tsc -p tsconfig.json --noEmit` - 类型检查通过。
2. `make dev` 起前后端：选库 → 执行查询 → 查查自动弹出询问 → 点"存成 CSV /
   JSON"，观察三个子任务逐个点亮后文件下载。
3. 直接点右下角鸭子 → 输入"存成 json""查查能做什么？"等验证对话。
4. 在 Claude Code 中执行 `/dump-result <db> csv <sql>` 验证终端一键导出。
