# compare-passive：本地被动提示策略差异观察器

`bench/compare-passive.mjs` 是离线、零外部依赖（仅 Node 内置 ESM）的诊断 CLI：通过 `readPassiveSnapshot` 读取已初始化项目的轻量被动快照（仅含 `key`、`version`、`waypoints`、`status`、`category` 5 个匹配字段），使用 `node:readline` 逐行读取标准输入中的 JSONL 事件 `{host,payload}`，按冻结的 `normalize`、`match` 与 `createObserver()` 接口观察旧基线与严格候选策略之间的差异。它不启用任何 hook，不联网，不调用模型，不写盘，也不会把原始输入、payload、卡片正文、路径或错误详情回显到 stdout/stderr。默认输出与既有 API 保持不变；仅在显式传入 `--evidence` 且运行成功时额外输出 `evidence` 字段。

## 最小用法

POSIX（`--workspace` 必须是项目根目录的绝对路径）：

```sh
node bench/compare-passive.mjs --workspace /abs/path/to/project < events.jsonl
```

带索引证据（可选）：

```sh
node bench/compare-passive.mjs --workspace /abs/path/to/project --evidence < events.jsonl
```

或显式管道：

```sh
cat events.jsonl | node bench/compare-passive.mjs --workspace /abs/path/to/project
```

Windows PowerShell（使用管道输入）：

```powershell
Get-Content -Path .\events.jsonl -Encoding UTF8 |
  node .\bench\compare-passive.mjs --workspace C:\abs\path\to\project
```

`events.jsonl` 每行是一个 JSON 对象，例如：

```json
{"host":"codex","payload":{"session_id":"s1","cwd":"C:\\abs\\path\\to\\project","tool_name":"read_file","tool_input":{"file_path":"C:\\abs\\path\\to\\project\\src\\app.js"}}}
```

成功时 stdout 只输出一行 JSON：`{"ok":true,"skipped":0,...report}`。示例：

```json
{"ok":true,"skipped":0,"events":1,"candidateEvents":1,"differences":0,"direct":0,"downstream":0,"rate":0,"candidateRate":0,"baseline":{"hits":1,"reasons":{"selected":1,"empty":0,"duplicate":0,"budget":0,"fallback":0}},"strict":{"hits":1,"reasons":{"selected":1,"empty":0,"duplicate":0,"budget":0,"fallback":0}},"examples":[]}
```

带 `--evidence` 成功时在上述对象末尾追加 `evidence:{indexId,cardCount,baselineTiming,strictTiming}`；失败输出不追加 `evidence`。

参数缺失、`--workspace` 非绝对路径、项目未初始化、根不匹配或内部错误时，输出 `{"ok":false,"code":"<通用码>","skipped":0,...createObserver().report()}` 并以非零码退出；空报告字段统一来自 `createObserver().report()`，不输出堆栈、原始错误详情、路径或输入内容。坏 JSON、非对象记录、未知 host、空值、失败工具调用、规范化失败、`match` 或观察器异常只计入 `skipped`，不参与任何报告分母，也不泄露敏感内容。

## 报告字段与分母

- `events`：`normalize` 成功并交给观察器的有效事件总数；不含 `skipped` 行，空行忽略且不计入 `skipped`。它是 `rate` 的分母。
- `candidateEvents`：`match(event)` 至少返回一个候选的事件数；它是 `candidateRate` 的分母。越根、路径穿越、根外 `cwd`、保留目录或没有卡片命中路径的事件仍计入 `events`，但不计入 `candidateEvents`。
- `differences`：基线与严格候选策略在同一事件轨上结果不同的事件数。
- `direct`：基线在该事件选中了 `fallback: true` 候选而严格策略未选中的直接分歧数。
- `downstream`：其余分歧数，主要是先前分歧改变会话去重/预算状态后产生的后续漂移（也可能包含非 fallback 差异）。
- `rate`：`differences / events`；当 `events === 0` 时为 `null`。
- `candidateRate`：`differences / candidateEvents`；当 `candidateEvents === 0` 时为 `null`。
- `baseline`：`{hits, reasons}`。`hits` 是非严格基线策略的累计命中数，与真实旧 `passive-replay` 回放的 `hits.length` 对齐；`reasons` 固定包含 `{selected, empty, duplicate, budget, fallback}` 五个原因计数，原因计数之和等于 `events`。
- `strict`：`{hits, reasons}`，结构同上；严格模式只禁止选择 `fallback: true` 候选，不改变其它去重/预算语义。
- `examples`：最多 8 条脱敏分歧样例，每条形如 `{seq, baseline, strict, baselineReason, strictReason, classification}`：`seq` 为事件序号，`baseline`/`strict` 为 `{key, version}` 或 `null`，原因是固定枚举，`classification` 为 `direct` 或 `downstream`；不含原始 payload、正文、路径或会话标识。
- `skipped`：CLI 因坏行、空值、非法输入或内部异常跳过的行数，仅作为计数出现。

## `--evidence` 索引快照与时序

- `evidence.indexId`：对当前 `active` 且非 `focus` 的卡片，逐卡取 `[key, version, 排序并去重的 waypoints]`，按 `key`、`version`、`waypoints` 确定性排序后序列化为 JSON，再用 Node 内置 `createHash('sha256')` 计算的十六进制摘要。它只用于判断两次同轨回放使用的匹配输入快照是否相同：同一批卡片重复运行得到相同 `indexId`，新增/修改/移除活动非 focus 卡片（例如新增记忆卡使同轨 `candidateEvents` 由 29 变为 35）会改变 `indexId`；`focus`、已归档/取代卡片及卡片标题、正文、摘要不参与摘要。
- `evidence.cardCount`：参与上述摘要的活动非 focus 卡片数。
- `evidence` 仅表示**匹配输入快照**，不是历史还原，也不代表事件轨、运行环境或真实宿主状态；摘要不输出卡片原文、waypoints、路径、项目/会话身份或整库内容，只输出哈希与计数。
- `evidence.baselineTiming` / `evidence.strictTiming`：分别直接复用基线与严格策略实例已有的 `policy.timing()`，不复制预算/去重逻辑，也不为取证增加任何决策。`candidateEvents` 是该策略已提交决策中包含至少一个有效候选的事件数（正常 matcher 输出下与报告 `candidateEvents` 一致，后者是 `candidateRate` 的分母；`events` 仍是 `rate` 的分母，不含 `skipped`）；`multiCandidateEvents` 是有效唯一候选不少于两个的事件数；其余 `budget*` 是各会话位置与预算触发统计。离线回放没有真实快照/TTL 缓存等待，因此 `snapshotMisses` 不递增、恒为 0（不代表真实宿主在线时不会出现快照缺失）。

## 同轨反事实限制

观察器把基线与严格候选策略放在**同一条**规范化事件轨上做反事实对比：每一步输入同一批事件与候选，并分别推进状态。选择分歧会改变后续的会话去重集合与每会话预算，因此 `downstream` 是该反事实轨道上的状态漂移结果，不代表真实宿主切换策略后必然出现同样的事件序列；真实宿主会因提示变化改变后续工具调用。不能把后续事件当作真实 A/B 轨迹，也不能据此推断因果收益。

## 分歧不等于收益

`differences`、`rate`、`candidateRate` 与原因计数只衡量策略选择分歧，不是 token 节省、命中收益或用户体验提升。过滤 `fallback: true` 可能减少提示，也可能漏掉必要提示；任何收益结论都必须来自独立的真实回放或对照实验。该 CLI 仅用于本地、低成本、只读差异观察，不启用任何 hook，也不修改宿主集成。
