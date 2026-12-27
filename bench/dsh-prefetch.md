# DSH 推理期预取：开发者用法与边界

`src/hosts/dsh-plugin.mjs` 的 DSH 影子预取默认关闭；只有显式传入布尔值 `prefetch: true` 且配置了绝对路径 `shadow: true` / `workspace` 时，才额外注册 `session/event` 监听并在会话步内刷新快照缓存。默认配置或 `prefetch: false`、`prefetch: "true"` 均不会启用预取。

快照 worker（`src/hosts/passive-snapshot-worker.mjs`）不再调用 `readMap()`，而是调用引擎内部函数 `readPassiveSnapshot({ workspace })`：同样解析工作区并以只读方式打开数据库，但只 `SELECT` 匹配所需的 `key` / `version` / `waypoints` / `status` / `category` 五个字段，不读取正文、标题、摘要或历史卡片，也不生成 `formatted` 等展示数据。其卡片顺序与默认 `readMap().cards` 的五字段投影严格一致（复用同一排序与 waypoints 解析逻辑）；该函数仅作为引擎内部导出供快照 worker 使用，不新增包 `exports` 条目、CLI 或 MCP 命令。worker 仍保留原有错误隔离、工作区同根校验与 `load` / `snapshot` 消息协议，统计字段名称与口径不变。

## 显式启用

在 DSH 插件配置中显式开启（其余字段保持原有影子观察约束）：

```yaml
- id: mcp-agent-lavatory
  name: agent-lavatory/dsh-plugin
  config:
    shadow: true
    workspace: /absolute/path/to/project
    prefetch: true
    ttlMs: 15000
```

直接调用插件导出时使用同一配置对象：

```js
import { apply } from 'agent-lavatory/dsh-plugin';

const dispose = apply(ctx, {
  shadow: true,
  workspace: '/absolute/path/to/project',
  prefetch: true,
  ttlMs: 15000,
});
await dispose.ready(); // 等待当前在途加载结束（若有）
dispose(); // 注销 tools/post-execute 与 session/event，清理定时器和 worker
```

宿主 `session/event` 的真实事件形状为 `(session, { type, data: { turn, step } })`；真实步号位于 `event.data.step`。预取只观察已显式开启且 `session.header.cwd`（及宿主 `workingDirectory` 服务返回值，如存在）与配置 `workspace` 同根的会话；错根事件、未显式开启和配置根非绝对路径都不会触发预取。

## 统计字段含义

`dispose.stats()` 中与预取相关的字段：

- `prefetchSteps`：接收并登记 `step/start` 的次数（仅在会话根匹配且事件形状有效后累计）。
- `prefetchStarts`：由预取路径发起的后台 worker 加载尝试数（worker 构造失败也计入一次尝试）；同一时刻最多一个在途加载，事件或工具请求不会并发再起第二个 worker。
- `prefetchReady`：预取加载成功并生成可用匹配快照的次数；失败计入 `readMapFailures` / `errors`（取决于失败类型），不计入 `prefetchReady`。
- `prefetchUsed`：保持历史口径——前一份缓存 TTL 结束后实际消费了刷新快照的次数，判定使用 `observe` 已捕获的 `now` 与该快照发布时记录的“前一份缓存 TTL 截止点”，每个预取快照最多记一次；仅表示“用到了”，不代表节省或提速。
- `prefetchConsumed`：任何实际参与成功策略决策的预取快照个数，每份预取快照最多记一次，无论是否已超过前一份缓存 TTL；与 `prefetchUsed` / `prefetchReady` 保持 `prefetchUsed <= prefetchConsumed <= prefetchReady`。
- 关联字段：`readMapCalls` / `reloads` 统计所有快照加载尝试（含初始加载、TTL 到期重载与预取；字段名沿用历史口径，实际调用轻量快照而非完整 `readMap`），`readMapFailures` / `errors` 统计失败，`cards` 为最近快照卡片数。`workersStarted` / `workersStopped` / `activeWorkers` 为逻辑计数：`workersStopped` 表示发起 `terminate()` 的次数，不等待也不代表 worker 线程已实际退出；`activeWorkers = workersStarted - workersStopped`，不是操作系统实时存活线程数。
- 策略 epoch 只绑定到**成功发布**的快照，而不是 `reloads` 等请求发起计数：在途或失败的加载不会改变旧快照的 `duplicates`；只有成功刷新发布新快照时才递增 epoch，并维持原有“同一会话每代去重一次”的策略口径。

## 失败快照与指标边界

- 加载失败（目录未初始化、工作区同根校验失败、worker 错误/超时等）写入的是**不可用失败哨兵**，不是“零卡成功快照”。普通加载失败哨兵仍保留在缓存中直到 `ttlMs` 到期（原负缓存），用于避免失败期间每次调用都重试 worker；正常成功读取且卡片数为 0 时写入的是可用快照，仍按正常路径参与决策。
- 归一化后的工具事件命中失败哨兵或已过期快照时：计入 `skipped` 与 `snapshotMisses`，不增加 `consumeCalls`，不调用策略决策，因此不推进会话位置与预算统计（`candidateEvents` / `multiCandidateEvents` / `budget*` 不变），也不产生命中；`next()` 仍只调用一次并原样透传结果或异常。
- 预取失败时，若旧的成功快照尚未超过原 `ttlMs`，继续保留并允许正常消费；若旧快照已过期，则回退为可重试的不可用失败哨兵，过期快照不会被消费（只记 `snapshotMisses`）。
- `worker` 构造失败计为一次加载尝试和一次失败（`readMapCalls` / `reloads` / 预取时 `prefetchStarts` 各加一，`readMapFailures` 加一，`errors` 加一，不增加 `workersStarted` / `workersStopped`）；`postMessage` 同步抛错复用统一的在途失败处理，同样只计一次失败并清理超时定时器，不重复计数、不遗留定时器。
- 指标口径只覆盖插件已注册且判定为合法的事件：被跳过的事件（失败结果、abort、parent 调用、非法会话/路径等）不进入上述 `snapshotMisses` 等统计；`snapshotMisses` 是调用侧快照不可用/过期计数，不包含未触发工具的纯模型等待时长。

## 预取退避与进程退出

- **失败退避与重试**：预取失败会记录退避时限，基准为 `min(1000, max(50, ttlMs / 4))` 毫秒，每次连续失败按指数翻倍且封顶 30 秒；预取成功后失败计数与退避清零。因旧快照过期或超时生成的不可用哨兵在活跃会话期间，退避期满即可再次发起预取重试，不会被“失败时间 + `ttlMs`”额外阻塞；连续失败仍受退避防风暴约束。没有活跃会话（未收到有效 `step/start` 或已 `step/end` / `turn/end`）时不建立轮询定时器，不会后台空转重试。
- **普通加载负缓存不变**：非预取的普通加载失败仍按不可用失败哨兵与 `ttlMs` 负缓存，不会因预取退避逻辑提前重试；预取重试也只在预取开启且存在活跃会话时生效。
- **宿主退出与显式等待**：所有影子 worker（包括首载、按需重载和预取）均作为后台任务，在安装消息监听后执行 `unref()`；没有显式等待时，即使加载挂起也不会阻止宿主进程退出或把退出拖到 10 秒超时。显式调用 `dispose.ready()` 等待任何在途加载（含首载与预取）时会先 `ref()` 当前 worker 再返回等待 Promise，确保显式等待能等到加载结束。worker 超时仍为原值 10 秒，`dispose()` 仍会注销监听、清理定时器并发起 worker 终止，均未放宽或改变。

## 局限与注意

- **额外读库**：预取会在步内按 TTL 提前再读一次轻量快照并启动快照 worker，因此仍会增加后台读库次数与 worker 创建/停止开销；轻量快照只读取五个匹配字段且不生成格式化文档，但不保证减少总读库次数，也不保证每次工具调用都命中。
- **120 秒会话上限**：活动会话记录从 `step/start` 起最多保留 120 秒（`PREFETCH_SESSION_LIMIT_MS`）；超过上限的长等待需要新的 `step/start` 才会继续纳入预取，不能把预取当作无限期保活。
- **仅进程内缓存**：刷新仍受 `ttlMs`、worker 超时与失败退避影响；非预取失败时缓存不可用失败哨兵，预取失败时可能保留未过期的旧快照或回退为可重试的失败哨兵，二者都不会消费失败快照，预取异常不得改变 `next()` 的主路径行为。
- **不构成收益结论**：本文件只说明开发者用法、统计口径和限制，不含实录数据，也不对命中率、延迟或 token 收益作保证；实际效果需另行用独立对照测量。
