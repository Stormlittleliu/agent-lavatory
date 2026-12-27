# step-window：离线步窗摘要

`bench/step-window.mjs` 导出 `summarizeStepWindows(rows)`，只用于纯离线分析。它不读盘、不读取会话、不联网、不调用模型，也不启用或修改任何线上 hook、策略或宿主集成。

## 输入与边界

`rows` 表示**单个独立开发段**（一个 session 的一个 turn）中已归一的有效工具结果，必须按实际完成顺序排列。每项结构为：

```js
{
  step: 0, // 非负安全整数
  kind: 'read' | 'write' | 'other',
  candidates: [/* matcher.match(event) 的完整候选数组 */],
}
```

- 顶层必须是数组；空数组返回全部为 `0` 的扁平结果。
- `step` 必须是 `Number.isSafeInteger(step) && step >= 0`；步号必须非递减，允许多个事件共享同一步号，但回退到更小步号会直接抛错。
- `kind` 必须是 `'read'`、`'write'`、`'other'` 之一。
- `candidates` 必须是数组；每个候选必须包含符合策略约束的 `key` 和正整数 `version`。其它 matcher 字段（如 `depth`、`fallback`）可原样保留，并原样交给策略。
- 非法输入、非法候选或乱序回退步号立即抛出固定通用错误，不携带 `key`、路径、会话、原始错误文本或其它输入标识。

## 决策口径与每段重置

- 每次调用 `summarizeStepWindows(rows)` 都新建一个 `createPolicy()` 和一个固定虚拟 `dsh` 身份，不在调用间共享策略、去重集合、预算或任何计数器。
- 每个输入事件按完成顺序调用**恰好一次** `policy.decide(...)`；候选数组的顺序即策略看到的选择顺序。
- 身份识别统一使用 `key@version`，不按对象引用、`depth` 或 `fallback` 区分。
- 同一步号内的多个并发事件仍按输入顺序逐个决策，但始终属于同一个步号：不把同一步并发的多个事件当成多个步，也不在步内重置策略状态。
- 同一调用内策略的默认每会话命中预算、去重规则和候选顺序选择均保持原样；摘要不额外改变选择逻辑。

## 输出字段

返回严格扁平的数值对象，字段固定为：

```js
{
  events,
  steps,
  hits,
  readHits,
  writeHits,
  otherHits,
  priorStep,
  sameStepOnly,
  firstHere,
  laterStep,
  laterWrite,
  sameStepMultiHitSteps,
}
```

- `events`：有效输入事件数，即 `rows.length`。
- `steps`：输入中不同步号的数量。
- `hits`：策略实际选中的命中总数（`decision.hit` 非空）。
- `readHits` / `writeHits` / `otherHits`：按触发该命中的事件 `kind` 计数，三者之和等于 `hits`。
- `priorStep` / `sameStepOnly` / `firstHere`：只对每个被选中的命中分类，三者互斥且之和等于 `hits`：
  - `priorStep`：同一 `key@version` 在此前**更小步号**的事件中曾作为候选出现。
  - `sameStepOnly`：没有更小步号出现记录，但同一 `key@version` 在当前步号下**本事件之前**已作为候选出现。
  - `firstHere`：该 `key@version` 此前从未在任何事件候选列表中出现。
  - 当前事件自身候选列表中的重复项不算“此前出现”。
- `laterStep`：被选中命中的 `key@version` 在**后续更大步号**的事件候选列表中再次出现的命中数；每个命中至多计一次，不看后续是否被选中。
- `laterWrite`：属于上述 `laterStep` 命中、且后续更大步号中至少有一个 `kind: 'write'` 事件的候选列表包含同一 `key@version` 的命中数；每个命中至多计一次。
- `sameStepMultiHitSteps`：至少选中两张卡的步号数量，按步号去重计数。

## 顺序敏感

- 输入必须保持真实完成顺序；不能按步号重新排序、合并或拆分同一步事件后再传入。
- 事件顺序会影响策略选中的命中、同一步去重/预算状态，以及 `priorStep`、`sameStepOnly`、`firstHere`、`laterStep`、`laterWrite` 的判定。
- 候选数组顺序也会影响策略在多个未见候选中的选择；摘要不会重新排序候选。

## 非收益与可观察性限制

- 所有字段都是离线描述性计数或同轨窗口统计，**不是** token 节省、命中收益、效率提升或产品效果的证明，也不能替代真实回放或对照实验。
- `laterStep` / `laterWrite` 只说明后续同版本候选再次出现在候选列表中，不代表模型读到了卡片、采纳了提示或产生了行为变化。
- 本模块只能观察“候选出现”和“策略选中”这两层离线事实，**无法观察 Agent 是否理解**卡片内容、是否形成正确认知或是否按要求执行；这些需要独立实验与外部评价。
