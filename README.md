# dsh-opensky 2.1.5

北辰中转站：https://beichenapi.com/register?aff=ZCS8UAQ6LFQJ

适用于 DeepSeek Harness（DSH）桌面版的 Windows 桌面操作插件。可以让会话模型看屏幕、识别控件、操作鼠标键盘，也能用本地命令完成固定动作或回放工作流。

要求 Windows 10/11 x64、Node.js 20 及以上、系统 Windows PowerShell 5.1，以及 DSH 0.2.2-rc.1 至 0.4.x（当前已在 DSH 0.4.0-rc.2 验证）。插件只注册在 Windows 平台，不会在 macOS/Linux 的 DSH 上被错误启用。

## 安装或升级（含同版本更新）

1. 确认电脑是 Windows 10/11 x64，已安装 Node.js 20 或以上版本，保留系统 Windows PowerShell 5.1。先启动一次 DeepSeek Harness（DSH）桌面版，然后退出。
2. **完整解压 `.tar.gz`**（若得到 `.tar` 文件，请再解压一次）。打开解压后的目录，双击 **`install.cmd`**，等待“安装完成”。无需 `npm install`、单独购买插件密钥或手动修改配置。
3. 重启 DSH，选择支持**图片输入和工具调用**的模型。先试“只看屏幕，告诉我当前窗口，不要操作”。若会话模型只能处理文字，本地命令仍可用，实时模式需另选视觉模型。

本包构建标识为 `focus266`。同版本更新也需要运行 `install.cmd`，完全退出并重新打开 DSH。安装与自检显示的是解压包构建标识，自检通过才表示已安装代码与该包一致；新任务的 `live.log` 中 `run-start.build` 应为 `focus266`。

**自检**：双击 `check.cmd`，它会核对当前包与已安装的代码、DSH 注册、配置和 Windows 桌面驱动。不截图、不发起模型请求，因此无法验证模型权限、余额或网络。若是同版本的早期包，自检可能报告文件不一致，请重新运行本包的 `install.cmd`。

命令行等价操作：在包含 `setup.js` 的目录运行 `node setup.js` 安装或升级，`node setup.js check` 自检。安装会更新 DSH 配置目录内的 `vendor/dsh-opensky`，建立 `node_modules` 目录联接，注册到 `dsh.profile.bundles`。用户的配置和工作流单独存放。若你修改过已安装的源码，请先备份。

升级时先复制并校验，再替换插件目录。遇到复制、入口解析或配置写入错误时会尝试恢复旧版。若提示安装中断，请关闭其他安装窗口，备份提示中的 `.dsh-opensky-install` 目录并检查 `previous` 中是否有待恢复文件，再将临时目录移出配置目录后重试。不要直接删除备份。

默认优先使用 `%USERPROFILE%\.dsh\profiles\desktop`。若有多套 DSH 环境，可在安装前指定含 `package.json` 的目标目录：

```powershell
$env:DSH_PROFILE_DIR = 'D:\DSH\profiles\desktop'
node setup.js
```

**试用示例**：在 DSH 里说“列出我的 OpenSky 工作流”，然后试“只看当前屏幕，告诉我前台是什么窗口，不要点击或输入”。前者可检查本地命令，后者需要配置支持图片输入和工具调用的模型。实时模式会把截图和控件信息提供给选用的模型，试用时请切到适合展示的窗口。

**暂停与接管**：实时运行时可点击浮层的“暂停”或“接管”。浮层正常运行时，也可以按 `Esc`（默认开启，按键仍会传给前台应用）或 `Ctrl+Alt+Shift+F12`。接管后由你继续操作，需要继续自动化时重新下指令。也可以用 DSH 的停止按钮。已执行的动作不会被撤销；若在提交时停止，先核对应用中的实际结果。锁屏和 UAC 安全桌面不在浮层控制范围内。

**禁用或回滚**：在同一配置目录设置下运行 `node setup.js disable`，重启 DSH。禁用只取消加载，保留代码和数据。要退回 2.0.0，退出 DSH，解压保留的原版，在原版目录运行 `node setup.js` 并重新启动 DSH。

## 2.1.5 改动

相对 2.1.4（focus260），2.1.5 覆盖 focus261–focus266，主要变化：

- 容差 settle 重试期间不再提前保存未稳定的中间帧；native `deferUnstable` probe 直接跳过中间帧的 UIA 扫描、缩放/编号渲染和 JPEG 编码（focus261–262）。
- `opensky_live` 支持最终动作批 `finish:true` handoff，省掉收尾模型回合；fresh `open calculator/notepad` 可带确定性 `type`/`press` 尾部在同一调用内先做就绪校验再执行；提示词写入速度契约，并补 open 未就绪时禁止 handoff 的护栏（focus263–265）。
- 修复 `live.log` 把 `run-end.reason:"handoff"` 规范化成 `"paused"` 的诊断字段问题（focus266）。
- 逐片改动与验证记录见下方 `构建 focus266` 至 `构建 focus261`；2.1.4 及更早记录见 `## 2.1.4 改动` 和后续章节。

构建 `focus266`（Phase 8 第六十二片：修复 `run-end.reason:"handoff"` 被诊断日志规范化成 `"paused"`，并回填 focus263/focus265 的真实会话判读）：

- 真实会话（20:29，focus265，`live.log` 12:29:46.358Z–12:29:48.731Z，界面“已完成，用时 7 秒”，计算器显示 11,342，答案正确）：`run-start.build:"focus265"`、`maxRounds:15`、`maxSeconds:120`、`transport:"dsh"`、`routeSource:"session"`。1 轮模型 1275ms（ttfcMs 1064，tokens 6525，images 1）；round1 `actions:[["open","type","press"]]` 一次合并执行（results returned/Changed/pause:false，calls 1、callMs 1003.3、stepsMs 721.4、settleMs 68.1、refreshMs 212）；`memory-clear rounds:1`；`run-end` elapsedMs 2373、rounds 1、frames 3、requestImages 1、usageRounds 1、reason "paused"、无 error。和此前同一计算器任务对比：focus262 4666ms/3 轮、focus263 4223ms/2 轮、focus264 8289ms/3 轮，focus265 的 live 2373ms/1 轮是当前最快的一次；界面 7 秒与 focus262/263 持平，比 focus264 的 18 秒少 11 秒。
- 根因：`runtime/diagnostics.js` 的 `reasons` 白名单只有 `done/paused/timeout/max-rounds/error/cancelled`，漏了 `handoff`；`appendDiag` 对不在集合里的 reason 一律写成 `paused`。所以 focus263 19:56 与 focus265 20:29 的 `run-end.reason:"paused"` 不是被接管或中止，而是实际 `out.reason === 'handoff'` 被日志改写；focus265 只跑 1 轮模型、round1 动作合并后直接 `memory-clear`/`run-end`，正是 `finish:true` 触发 handoff 的路径。此前“focus263/focus265 paused 原因未查清”的悬案到此关闭。
- 改动：`runtime/diagnostics.js` 的 `reasons` 加入 `handoff`，`buildId` 改为 `focus266`；`test/runtime.test.mjs` 的 appendDiag 用例补一条 `run-end reason:"handoff"` 写盘断言，防止再被规范化成 paused。未改动作/快照/模型路径，Rust 与 `openskyd.exe` 未改（沿用 focus262 的 3,719,680 字节、SHA-256 `86D1751E314EEDEF2F7A9831C169D2110382976B7AD3E6AE1267090C135889D2`）。
- 测试：改动的 JS 与测试 `node --check` 通过；`test/runtime.test.mjs` 93/93；`npm run test:offline` 953/953；`npm run test:all` 957/957；`node setup.js` / `node setup.js check` 通过并同步本机 vendor 到 `focus266`（`dsh-opensky enabled`）；安装残留 15 个旧文件移到 `%USERPROFILE%\.dsh\backup-dsh-opensky-install-focus266-20261231` 保留。未 commit/tag/push，未发起付费会话。
- 真实会话验证（20:41，focus266，`live.log` 12:41:20.416Z–12:41:22.864Z，界面“已完成，用时 6 秒”，答案 11,342 正确）：`run-start.build:"focus266"`、`maxRounds:20`、`maxSeconds:120`；初始窗口快照 159.5ms（saveMs 79.7、hostUiaMs 17）；1 个模型回合 1201ms、TTFC 1044ms、tokens 6499；round1 单轮 `actions:[["open","type","press"]]`（calls 1、callMs 1056.6、stepsMs 803、settleMs 80.4、refreshMs 171.2）；`memory-clear rounds:1`；`run-end elapsedMs 2448 rounds 1 frames 3 requestImages 1 usageRounds 1 reason:"handoff"`。日志字段首次直接写明 `handoff`，A2 合并与 handoff 再次同时生效；比 20:29 focus265 的 2373ms 多 75ms，主要是初始快照 159.5ms 对 75.4ms、stepsMs 803 对 721，界面用时 6 秒。
- 边界/已验证：这轮只修诊断字段，不改变运行时行为；A2 单轮 `open+type+press` 与 `finish:true` handoff 已在 20:29 focus265 与 20:41 focus266 两条真实会话中生效，且 focus266 的 `run-end.reason` 已直接显示 `"handoff"`，诊断修复闭环。focus263 19:56 的 `paused` 也确认为同一日志规范化问题。

构建 `focus265`（Phase 8 第六十一片：20:17 focus264 真实会话里模型仍拆开 open 和键盘尾部、也没带 `finish:true`，收紧 live 速度契约，并补上 open batch 未就绪时禁止 handoff 的防护）：

- 真实会话复盘（20:17，focus264，`live.log` 12:17:12.929Z–12:17:21.218Z，界面“已完成，用时 18 秒”，答案 11,342 正确）：`run-start.build:"focus264"`，`run-end reason:"done"`、3 轮、elapsedMs 8289、frames 3、requestImages 5、reused 0。逐轮：round1 `open`（actions `[["open"]]`，callMs 845.6、stepsMs 664.4、settle 73.6、refresh 105.1，probe 3.7ms + snapshot 67.2ms / hostUiaMs 49）；round2 `type,press`（actions `[["type","press"]]`，callMs 347.7、stepsMs 45.2、settle 141.5、refresh 159.9，probe 5.1ms + snapshot 112.3ms / hostUiaMs 89）；round3 模型只读结果收尾。模型等待 2334+2119+2403=6856ms，占 8.289s 的 82.7%；非模型部分 1.433s，比 19:56 focus263 的 1.560s 少 127ms，比 19:10 focus262 的 1.289s 多 144ms（初始 full snapshot 205ms、save 55ms 占一部分）；TTFC 2244/2025/2209ms，明显高于 focus262 的 976/992/1230ms。结论：这次变慢主要是模型侧首包变慢 + 多了一轮收尾模型回合（模型没带 `finish:true`）；A2 的合并路径根本没走到——模型仍把 `open` 单独放 round1、下一轮才发 `type+press`；插件侧动作+快照时间反而略少。界面 18 秒与 7 秒的差距还包含 live 之外的 DSH 外层模型耗时，`live.log` 只覆盖 live 的 8.289 秒。
- 改动：`runtime/live-contract.js` 把速度契约提到 live 提示词首段——fresh `open calculator/notepad` 且随后要键盘输入时禁止单独发 open（直接给出 `[open, type, press]` 示例 steps），插件先过就绪闸门再跑尾部；最终动作批（包括 type+press）只差读结果时置顶层 `"finish":true`。`desktopDeclaration.description` 和 `finish` 字段描述同步写清，并说明 open+tail 是否 handoff 取决于就绪校验。`runtime/live-round-dispatch.js` 在第一段 open 未就绪或第一段不干净时给结果标 `openBatchStopped:true`；`runtime/live-loop-finalize.js` 的 `shouldHandoffLive` 排除这个标记，防止模型给 open+tail 批次标了 `finish` 但应用没就绪时提前 handoff 给外层。
- 测试：`test/live-round.test.mjs` 的 A2 用例补 `openBatchStopped` 与“未就绪不 handoff”断言（用例数不变）；改动的 JS `node --check` 通过，`npm run test:offline` 953/953、`npm run test:all` 957/957，`live-round.test` 15/15，`window-monitor.test` 26/26，`phase2-structure.test` 97/97；smoke/integration/live-wiring 通过，10 个 PowerShell 脚本语法 0 错误；Rust 与 `openskyd.exe` 未改，沿用 focus262 的 3,719,680 字节、SHA-256 `86D1751E314EEDEF2F7A9831C169D2110382976B7AD3E6AE1267090C135889D2`；`runtime/diagnostics.js` 的 buildId 更新为 `focus265`；本机 vendor 已同步并通过 `node setup.js check`。
- 边界/待验证：这轮是提示词契约增强 + handoff 安全护栏，没有改动作/快照热路径，也没有发起付费模型会话。要验证收益仍需用户在重启 DSH 后发一条 focus265 真实会话：看 `run-start.build:"focus265"`、动作轮是否出现单轮 `actions:[["open","type","press"]]` 且带 `finish`（`rounds` 期望从 3 降到 1）、`run-end.reason` 是否为 `"handoff"`。如果模型仍把 open 单独发，说明当前会话路由/模型不遵循这段提示词，下一步应停止继续堆提示词，改从模型路由/更稳的模型或两轮动作方案考虑，不要再为提示词本身加插件热路径改动。focus263 19:56 的 `reason:"paused"` 仍无 root cause，focus265 若复现需另查 live 中止来源。（补记：focus266 已查明 `paused` 是诊断日志把 `handoff` 规范化错了；focus265 20:29 会话已以 1 轮完成 handoff，见上方 focus266 段。）

构建 `focus264`（Phase 8 第六十片：live 也允许 `open notepad/calculator` 带确定性键盘尾部合批，复用就绪校验，把 `open+type+press` 合成一轮）：

- 起点：19:10 的 focus262 真实计算器会话里 round1 `open`、round2 `[type,press]` 各占一个模型回合；`opensky_act` 早已有 `openBatchPrefix` + `runActOpenBatch`，live 仍只允许 open 单独一轮，19:56 的 focus263 会话里也还是两轮动作。按 19:10 日志，合并后预计还能省掉一次模型回合和 open 阶段的一次 settle。
- 改动：`runtime/live-round-plan.js` 把 `OPEN_READY` 规则连同 `openBatchReady(app, value)`、`isOpenReadyResult(res)` 抽到同一处并导出后两个函数，供 `opensky_act` 和 live 共用同一套就绪校验；`runtime/tool-act-run.js` 的 `runActOpenBatch` 改为复用这两个函数。`runtime/live-loop.js` 的 `planRound` 打开 `{ allowOpenBatch: true }`；`runtime/live-loop-round.js` 把每次调用交给 `runtime/live-round-dispatch.js` 新增的 `runLiveBlock`。命中白名单时 `runLiveBlock` 仍只发一次 `call-start` 事件，内部用 `runner.startCall` 先跑 `[open]` 并传 `lightFinalWhen: (res) => openBatchReady(app, res)`：只有回执确认 `Opened Notepad with a fresh blank tab.` 或 `Calculator focused.`、且没有 `snapError/stale/interrupted/pause` 才继续；否则停在 open 回执让模型先看界面。继续前把 `runner.turnObsId` 更新为 open 后的 `currentObsId`，让键盘尾部绑定新观察；第二段抛错时生成与 `runActOpenBatch` 相同的“open 已执行，剩余 N 步失败”歧义提示。最终输出合并就绪摘要与第二段结果，`res.trace` 拼接两段，`beforeObs` 取第一段，截图/观察/controls 取第二段，`perf` 两段相加；`finish:true` handoff 仍以这一个合并结果判断。`runtime/live-contract.js` 的 live 提示同步说明：fresh notepad/calculator 可以把确定性键盘尾部放进同一个 desktop 调用，插件会先验证就绪再输入；`resume notepad` 和其他 open 仍单独一轮。
- 测试：`test/live-round.test.mjs` 新增 2 项（live 单轮 `open calculator + type + press + finish:true` 只发一次模型请求并 handoff；`runLiveBlock` 两段拆分、就绪门控、第二段绑定 open 后观察、回执/trace/perf 合并，未就绪或 open 截图失败只停 open，第二段失败抛歧义提示）。`npm run test:offline` 953/953、`npm run test:all` 957/957，`live-round.test` 15/15，`live.test` 60/60，phase2 97/97，`runtime.test` 93/93，smoke/integration/live-wiring 通过，10 个 PowerShell 脚本语法 0 错误；只改 JS、测试、README 与 buildId，Rust 未改，`scripts/bin/openskyd.exe` 保持 focus262 的 3,719,680 字节、SHA-256 `86D1751E314EEDEF2F7A9831C169D2110382976B7AD3E6AE1267090C135889D2`；`runtime/diagnostics.js` 的 buildId 更新为 `focus264`。
- 边界/待验证：本轮没有发起付费模型会话；A2 的实际收益（按 19:10 日志估算约省 1 秒模型回合，并把 open+键盘两段动作的观察收敛为一次 settle）待用户发真实会话核对：`live.log` 看 `run-start.build:"focus264"`、动作轮是否从 2 轮降为 1 轮、`round-actions.actions` 是否为 `[["open","type","press"]]`、`perf` 是否合并两段。模型没有把 open 和键盘尾部写进同一调用时，会回退原来的两轮路径。另记：19:56 focus263 真实会话任务已完成（界面 7 秒、答案 11,342 正确，`live.log` 2 轮、elapsedMs 4223），但 `run-end.reason` 是 `"paused"`、error 为空、无 round3，原因尚未查清，不能作为 handoff 生效证据；focus263 handoff 仍待后续日志确认。本轮没有 commit、tag 或 push。

构建 `focus263`（Phase 8 第五十九片：live 最后一批动作带 `finish:true` 时，把新鲜截图和回执直接交给外层会话模型，省掉 live 内部收尾模型回合）：

- 起点：19:10 的 focus262 真实计算器会话里 live 用时 4666ms，3 个模型回合分别为 1043、1096、1238ms；最后 1238ms 只负责读最终截图并返回 `finish stop`，真正的最后动作在 round2 33.517 秒就结束了。外层会话模型本来就收到 live 的最终截图和回执，这个收尾回合可以省掉。
- 改动：`runtime/live-contract.js` 的 `desktop` schema 增加可选布尔顶层字段 `finish`，提示模型只在单个桌面调用承载完成目标的最后动作、只差读新鲜结果时设置；`runtime/live-round-plan.js` 把 `finish:true` 保留在计划调用上且不放进 steps。`runtime/live-loop-finalize.js` 新增 `shouldHandoffLive(plan, results, stop)`：只认单个调用、无 plan error、执行无 error/skipped、无 `snapError`、拿到 `out.ref`、无 `interrupted`/`stale`/反射停止或暂停，且 `stop` 为空；`runtime/live-loop.js` 在失败/暂停检查之后、轮数上限之前命中则设 `say:''`、`reason:'handoff'` 并结束循环（不请求下一次模型）。`buildLiveRunNotes` 给 handoff 补提示：最后动作已执行，新鲜截图和回执已附，外层模型据此回答；若目标未完成继续用 `opensky_act`/`opensky_live`。`runtime/tool-live-hud.js` 把 handoff 当作完成显示。未带 `finish:true` 或结果不干净时完全走原来的多轮路径。
- 测试：`test/live-round.test.mjs` 新增 2 项（`finish:true` 最终动作后 live 不再发第二次模型请求、`reason:'handoff'`、`rounds:1`、日志与回执渲染含 handoff 提示和最终图片；`finish` 在 pause/失败/无截图/stale/interrupted/多调用时被忽略，schema 与 `planRound` 解析正确，未带 `finish` 保持旧行为）。`test/phase2-structure.test.mjs` 补 handoff 的 `buildLiveRunNotes` 与 HUD 完成态断言。`npm run test:offline` 951/951、`npm run test:all` 955/955，`live-round.test` 13/13，`live.test` 60/60，phase2 97/97，`runtime.test` 93/93，smoke/integration/live-wiring 通过；Rust 未改，`scripts/bin/openskyd.exe` 保持 focus262 的 3,719,680 字节、SHA-256 `86D1751E314EEDEF2F7A9831C169D2110382976B7AD3E6AE1267090C135889D2`；`runtime/diagnostics.js` 的 buildId 更新为 `focus263`。
- 边界/待验证：按 19:10 日志估算，命中 handoff 时能省掉约 1.2 秒的收尾模型回合，live 约从 4.7 秒降到 3.4 秒，实际以真实会话为准；若内层模型没带 `finish:true`，仍是原来的 3 回合并完整返回；若带得太早，外层模型看到新鲜截图和回执后可继续调用工具纠正。focus263 的 19:56 真实会话任务已完成（界面 7 秒、答案 11,342 正确），但 `live.log` 的 `run-end.reason` 记为 `"paused"` 而非 `"handoff"`，原因未查清（详见上方 focus264 段的补记），因此 handoff 尚未被日志证实；后续 `live.log` 继续看 `run-end` 的 `reason:"handoff"` 和比原来少一轮的 `rounds`，以及外层回答是否直接读取最终截图；本轮没有 commit、tag 或 push，也没有发起付费模型会话。同期预取复用调查（见上条）已因延迟文字更新场景读旧 UIA 项而否决，只保留在 `%TEMP%\os-focus263-*` 临时目录，未改项目源码。（补记：focus266 已查明 `reason:"paused"` 是诊断日志把 `handoff` 规范化错了，19:56 这次实际已走 handoff，见上方 focus266 段。）

构建 `focus262`（Phase 8 第五十八片：容差 settle 重试时，未稳定帧在 native 侧直接返回 probe，跳过 UIA 扫描、缩放/编号渲染和 JPEG 编码）：

- 起点：focus261 只延迟保存附件，被拒的中间帧仍会完整执行 native UIA 扫描（同窗口约 100ms/次）与渲染。一次动作后如果画面连续变化两三次，这些中间帧的 UIA 结果和图片最终都会被丢弃。
- 改动 1（native）：`native/openskyd/src/numbered.rs` 的 snap 请求新增 `deferUnstable`。抓帧线程算完 `settle_diff` 后，只有在 `deferUnstable && settleCheck && !settle_diff_stable(diff)` 时提前返回 probe：空 `scaled_rgb`、空哈希、`hash_ms=0`、`scale_ms=0`，跳过哈希计算、缩放、主线程 UIA 扫描、编号绘制、JPEG 编码和 base64；`settle_diff` 判定不稳定时已把 mark 推进到当前帧，下一次 probe 继续比帧间变化。probe JSON 只带 `settleProbe:true`、`settleDiff`、`capture`、`foreground` 和 `timings`，没有 `jpeg`/`items`/`itemsSig`/`monitor`。带 `deferUnstable` 的非 prefetch 路径先 join 抓帧线程，确认不是 probe 后才顺序扫描 UIA；prefetch 路径 join 后遇到 probe 直接返回空 items。未带 `deferUnstable` 或 PowerShell host 忽略该字段时仍走原路径。
- 改动 2（JS）：`runtime/capture.js` 新增 `probeCaptureResult`，把 probe 映射成 `ref:null,pending:true,probe:true` 并写 `snapshot-probe` 诊断（`hostUiaMs=0`、`hostRenderMs=0`）；`acquireFrame` 接受 `settleProbe:true` 响应。`runtime/live-frames-capture.js` 收到 probe 后在 guard、保存和 `lastSnap` 之前直接返回。`runtime/live-frames-capture-state.js`、`runtime/driver-capture-snap.js` 透传 `deferUnstable` 和 `settleProbe`。`runtime/live-settle-diff.js` 里 probe 不判稳定；剩余时间不足 120ms 时不再发 `deferUnstable`，probe 到期则用普通完整快照兜底，保证最终交付的图片和 UIA 控件完整。
- 测试：`test/runtime.test.mjs` 新增 3 项（probe 响应无 jpeg 也能被 `acquireFrame` 接受并映射为 pending probe、写 `snapshot-probe` 诊断；probe 不判稳定且 deadline 超时回退普通完整快照；`captureFrame` 收到 probe 不保存、不替换 `lastSnap`）。`test/phase2-structure.test.mjs` 更新 import 断言，补 `deferUnstable` 请求透传、`settleProbe` 响应映射与 `buildCaptureRequest` 的 `deferUnstable` 断言。Rust 新增 1 项 `unstable_probe_requires_defer_check_and_unstable_diff`（76/76 通过）。`npm run test:offline` 949/949、`npm run test:all` 953/953，`runtime.test` 93/93，phase2 97/97，smoke/integration/live-wiring 通过。
- 同机同窗口零模型 ABBA（临时静态 WPF 窗口 `OpenSkyBench262`，28 个 UIA 项；独立 WinForms `NoActivateOverlay` 叠加层做唯一视觉标记，single 在 80ms 后一次切到最终状态，multi 每 25ms 推进一步共 200ms；真实 `WindowsDriver({host:'rust'})`、`Guard`、`LiveRunner`（`som:true`、`liveSettleMs:90`），假 attachments 每次保存延迟 20ms；每块 8 轮、顺序 A1 基线 focus261 / B1 候选 / B2 候选 / A2 基线，串行跑）：
  - single：A1/A2 中位 total 422.7/425.4ms（refresh 305.8/308.0ms），B1/B2 304.2/312.0ms（refresh 193.2/191.4ms）；基线中位 − 候选中位：total 117.6ms、refresh 114.5ms；候选每轮 1 次 probe + 1 次完整快照。
  - multi：A1/A2 中位 total 573.3/580.9ms（refresh 457.8/464.7ms），B1/B2 370.2/371.8ms（refresh 252.4/244.2ms）；基线中位 − 候选中位：total 207.9ms、refresh 211.6ms；候选每轮 2 次 probe + 1 次完整快照。multi 首次 ABBA 有 1 轮 UIA 瞬时超时返回 0 个 items，整组重跑后 32/32 轮语义校验（前台、最终标记、最终 UIA items=28、附件保存 1 次、无 pending、无 snapError）全部通过；single 同样 32/32 通过。
- 验证清单：Rust 单测 76/76；重新编译 `scripts/bin/openskyd.exe` 后替换项目二进制（3,719,680 字节，SHA-256 `86D1751E314EEDEF2F7A9831C169D2110382976B7AD3E6AE1267090C135889D2`）；JS 语法检查、`runtime.test` 93/93、phase2 97/97、`npm run test:offline` 949/949、`npm run test:all` 953/953；`node setup.js` / `node setup.js check` 通过（`2.1.4 · 构建 focus262`、`dsh-opensky enabled`、本机自检通过）。本轮没有 commit、tag 或 push，也没有发起付费模型会话。
- 真实会话验证状态：2026-12-31 19:10 桌面真实会话已验证 focus262（计算器 `11186 + 156 = 11,342`，界面显示“已完成，用时 7 秒”；`live.log` `run-start.build:"focus262"`，live elapsedMs 4666、rounds 3、frames 3、requestImages 5、reused 0、reason done；4 次 `snapshot-probe` 分别 4.3/4.4/3.9ms 且 `hostUiaMs=0`、`hostRenderMs=0`；round1 完整快照 totalMs 78.6、hostUiaMs 58、full saveMs 11.4；round2 完整快照 totalMs 106.7、hostUiaMs 69、saveMs 29.2；模型回合 1043/1096/1238ms，最终答案正确）。该会话也证实最终稳定快照仍会完整扫 UIA 58–69ms，成为预取复用调查的起点：临时调查把 `numbered.rs` 改成 probe 不消费预取、把预取值留到后续稳定快照，并在 JS 重试期间保持 `usePrefetch`，用延迟文字更新的临时 WPF 窗口验证时，预取在动画前扫到的 `LOADING` 文本被稳定快照复用，7 轮里 4 轮读到旧文本、2 轮条目为空，而未改的基线 7/7 都读到最终 `READY 11342`；虽有约 100–190ms 的单轮速度收益，但语义不成立，因此没有落盘到项目，项目 Rust、`openskyd.exe` 与 buildId 均保持不变。

构建 `focus261`（Phase 8 第五十七片：容差 settle 重试期间，未稳定的中间帧不再提前保存附件，减少每轮动作后观察的无效图片上传）：

- 起点：17:48 计算器真实会话的 `live.log` 里，round2 `refreshMs` 444.9ms 内连拍 3 张快照，前两张因容差判定未稳定被拒，但每张都先调了 `saveImages`（saveMs 21.7/22.6ms）；第三张 native `reuse` 命中，saveMs 为 0，但仍会重新做 UIA 扫描确认。被拒的中间帧下一轮就会被覆盖，提前上传纯属浪费。round1 `open` 的 `stepsMs` 1027ms 主要是 Windows Calculator 冷启动与 40ms 轮询，JS 侧没有可安全砍掉的固定等待，本轮未动。
- 改动：`runtime/live-settle-diff.js` 导出 `settleDiffUnstable(diff)`（沿用 `limitFor(total)` 的同一容差阈值），`snapshotWithSettle` 向 `annotatedSnap` 传 `deferUnstable: true`、`settleUnstable` 与 `settleDeadline`；快照层可在超过容差且距 deadline 还有 30ms 以上时不保存 JPEG，返回 `ref:null,pending:true`，接受/超时分支再用 `finalizePending` 兜底保存挂起帧。`runtime/live-frames-capture.js` 延迟保存时仍执行 task-frame 闸门、guard surface、观察绑定、`lastSnap`、统计和诊断，只跳过 `saveFrame`；下一次重试优先拿 pending 的 `lastSnap` 当 `prev`，native 返回 `unchanged:true` 时只保存一次 pending JPEG。`runtime/live-frames-capture-state.js` 的 `buildCaptureRequest` 在 `prev.ref || prev.pending` 时照常发送 reuse 元数据；`runtime/capture.js` 的 `acquireFrame` 接受带 reuse 请求的 pending `unchanged:true` 响应；接近 deadline 时恢复立即保存，避免超时接受路径拿到空引用。
- 测试：`test/runtime.test.mjs` 新增 4 项：`settleDiffUnstable` 边界与容差循环一致；未稳定帧不写入附件并在 pending reuse 命中时只保存一次原 JPEG；后一张新帧稳定时丢弃 pending 帧、只保存稳定帧；距截止不足 30ms 时立即保存并返回引用。`deferred tolerance settle...` 补 `deferUnstable`/`settleUnstable`/`settleDeadline` 传播断言；`test/phase2-structure.test.mjs` 补 pending `prev` 的 reuse 请求、缺 `itemsSig` 不发 reuse、pending `sameFrameBytes` 返回 false 的断言。
- 验证清单：只改 JS、测试、README 与 `buildId`，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。同机同窗口零模型 ABBA（临时 WinForms `OpenSkyBench314`，Enter 后 70ms/140ms 两段更新，每块 8 轮，A=关闭延迟保存，B=开启）：A1/B1/B2/A2 的 `medRefresh` 分别为 297.6/275.0/252.4/293.7ms，B 每轮 1 次 `saveImages`、A 每轮 2 次（两块 8/8 对 16/16）；B 两块中各有一轮多一次重试（25 对 24 张快照）仍快约 30ms，中位 `medTotal` 从 392.2/390.5ms 降到 371.4/351.6ms。`npm run test:offline` 946/946、`npm run test:all` 950/950、smoke、integration、live-wiring 通过；`node setup.js` / `node setup.js check` 通过（`2.1.4 · 构建 focus261`、`dsh-opensky enabled`、本机自检通过；安装时运行中的 `openskyd.exe` 占用旧 exe，`.dsh-opensky-install` 中留着 15 个 focus260 旧文件，按安装提示移到 `%USERPROFILE%\.dsh\backup-dsh-opensky-install-focus261-20261231` 保留、未删，再跑 `check` 通过）。自动测试与基准不发起模型请求，也没有 commit、tag 或 push。
- 真实桌面会话验证（2026-12-31 18:23，DSH 桌面会话，用户发同一条计算器任务，界面显示“已完成，用时 7 秒”，回答 11,342；`live.log` 从 568,100 增至 571,377 字节）：`run-start` 为 `build:"focus261"`、`maxRounds:12`、`maxSeconds:90`、`transport:"dsh"`、`routeSource:"session"`，3 轮 `reason:"done"`、elapsedMs 5394、tokens 19947、frames 5、requestImages 5、reused 0；TTFC 957/954/787ms。round1 `open`（callMs 1514.1、stepsMs 1182.7、settleMs 121.8、refreshMs 207.1）两张快照：第一张 totalMs 59.5、saveMs 0、bytes 33718，第二张 totalMs 100.9、saveMs 14.7、bytes 33649；round2 `[type,press]`（callMs 661.4、stepsMs 104.9、settleMs 235.4、refreshMs 318.8）两张快照：第一张 totalMs 122.4、saveMs 0、bytes 34758，第二张 totalMs 154、saveMs 38.7、bytes 36196。两个动作轮的首张快照都是 pending 未保存（saveMs=0），下一张稳定新帧替换后只保存一次；这条会话走的是 pending 帧被稳定新帧替换的分支（reused 0、两次字节数不同），native 复用 pending 的确认分支仍由本地 ABBA 与单测覆盖。该会话 transport 是 `dsh` 而非前几次桌面的 `direct:completions`，首包不到 1s，端到端 7 秒不能直接和前几次 39–111 秒对比；插件侧动作观察仍占 live 5.4 秒里约 2.3 秒，其中 round1 的 stepsMs 1.18 秒仍是计算器冷启动。没有 stale/暂停，最终附图与回答正常。
- 边界：只压缩了被拒快照的附件保存耗时，按本次保存耗时约每次 15–39ms；被拒快照的抓帧和 UIA 扫描（本次两张 pending 帧的 hostUiaMs 约 50–104ms）仍在，若要跳过 native 侧扫描需改 Rust 并重编 `openskyd.exe`，超出本轮只动 `runtime/` 的范围。pending 路径依赖 native `unchanged:true` 与 `prev.ref || prev.pending` 的 reuse 契约，已有单测覆盖缺少哈希或降级路径的情况；真实会话下 native 复用 pending 命中一次保存的路径还没出现（本次 `reused=0`），如后续日志出现 `reused:true` 且前一张 pending，请核对只保存一次且 `ref` 非空。

## 2.1.4 改动

相对 2.1.3（focus62），2.1.4 覆盖 focus63–focus260，主要变化：

- 新增 Rust 原生 helper `openskyd.exe`（源码在 `native/openskyd`，覆盖抓屏/缩放/渲染、UIA 树、输入、窗口控制、快捷方式扫描等热路径），随包附带 Windows x64 二进制 `scripts/bin/openskyd.exe`；缺少或无法启动二进制时自动回退 PowerShell host。
- 新增应用内与启动项（`.lnk`/AUMID）快捷方式注册表、Action IR 语义命令（`press <意图>`、`click <控件>`、`find <文字>`、`switch <窗口>` 等）、`repeat`/`each` 本地批量展开、窗口对象与 UIA 增量 diff、按窗口/区域 zoom、`screenshot:"auto"|"none"|"always"` 关键帧省略，以及 `opensky_act` 本地批量快路径和 `opensky_live` 实时多轮。
- 运行时拆分为 `runtime/` 分模块（观察与护栏、批反射、快照编码、浏览器 CDP、工作流、记忆、诊断等），新增 `test/` 下的性能、结构、回归与安装测试；`scripts/bin/openskyd.exe` 可直接运行，不需要安装 Rust 工具链。
- 兼容与修复：`package.json` 声明 `engines.dsh: >=0.2.2-rc.1 <0.5.0-0` 并在 DSH 0.4.0-rc.2 验证；修复已安装 vendor 布局下直连 provider 配置解析、慢路由下观察 TTL 与 `opensky_live` 默认时长、stale 恢复状态与文案、未知前台错误分类，以及 `opensky_act` 参数对象解析（`screenshot`/`monitor`）等问题。
- 逐片改动与验证记录见下方 `构建 focus260` 至 `构建 focus63`；2.1.3 及更早记录见 `## 2.1.3 改动` 和后续章节。

构建 `focus260`（Phase 8 第五十六片：收掉 focus259 挂着的五条低优先级问题——`opensky_act` 参数对象没进解析器导致 `screenshot`/`monitor` 失效、stale 恢复的状态和文案、`Interrupted` 双句号、未知前台的错误码）：

- 改动 1（`opensky_act` 的 `screenshot`/`monitor` 不生效）：根因在 `runtime/live-round-plan.js` 的 `parseArgs` 只做 `JSON.parse(raw)`，而 `opensky_act` 走 `startCall` 时传的 `block.args` 是已经构造好的对象（`{ steps, monitor, screenshot }`），`JSON.parse` 抛错被吞成 `null`，`resolveCallMonitor` 拿到空参数后 `screenshot` 一律回落 `'auto'`、`monitor` 和 `observation_id` 也读不到。现在 `parseArgs` 接受 JSON 字符串或现成对象，非字符串直接检查 `steps` 数组；`opensky_act` 只读调用（`get_state`/`list_windows`/`zoom`/`zoomTo`）传 `screenshot:"always"` 时能真正走 `host.lastSnap.ref` 复用当前帧，传 `screenshot:"none"` 时动作后截图也会按策略省略，`monitor` 切换同理恢复生效。这是上次零模型真机里 `get_state` 传 `screenshot:"always"` 仍得到 `not-attached: no screenshot` 的来源。
- 改动 2（stale 恢复的状态）：`runtime/live-call-recover.js` 在 `StaleObservation` 分支给结果补 `res.stale = true`，这样 `round-actions` 诊断里恢复出来的调用记为 `stale` 而不是 `returned`；同时按消息里是否带 `Nothing was executed` 区分两类场景：调用前探测失败（如前台窗口暂时探不到）用“The call stopped at a stale observation before any action ran; the desktop is unchanged.”，不再说“earlier steps may already have executed”；引擎执行中途才 stale 的仍保留原来的保守提示。`runtime/live-loop-format.js` 的 `summarizeRoundResults` 把 `res.interrupted === true` 规范成字符串 `'interrupted'`，不再把布尔 `true` 写进日志状态列（`'paused'`/`'blocked'` 这类字符串保持原样）。
- 改动 3（双句号）：`runtime/live-round-dispatch.js` 的失败跳过文案先去掉异常消息末尾的句号再拼接，`Interrupted: driver disconnected. Some actions…` 不再出现 `..`。
- 改动 4（未知前台错误码）：`runtime/live-task-window.js` 的 `gateTaskFrame` 探不到前台时，文案从 `Paused · TaskWindowChanged: refused to capture because the foreground window could not be verified` 改成 `Paused · ForegroundUnverified: refused to capture because the foreground window could not be verified (...). Task windows are unchanged; retry.`，不再把“验不了前台”写成“换了窗口”；`runtime/live-loop.js` 的暂停分类正则同步加入 `ForegroundUnverified`。真正探到别的窗口时仍返回 `TaskWindowChanged`。
- 测试：`test/runtime.test.mjs` 新增 1 项（`opensky_act` 只读 `get_state` 带 `screenshot:"always"` 时经对象参数走真实 `startCall`，不重拍不保存，直接附上 `lastSnap.ref` 并回“Read-only; current screenshot attached without a new capture.”）；同文件 `dispatchRound` 失败用例补 `Interrupted: driver disconnected. Some actions…` 的精确断言；`test/phase2-structure.test.mjs` 补 `parseArgs` 对象入参、`resolveCallMonitor` 对象形式 `screenshot`/`monitor` 解析、`summarizeRoundResults` 布尔 `interrupted` 记成 `'interrupted'`、`recoverCall` 两类 stale 的 `res.stale` 与文案断言；`test/window-monitor.test.mjs` 的未知前台用例补 `Paused · ForegroundUnverified` 前缀并断言不含 `TaskWindowChanged`。
- 验证清单：只改 JS、测试、README 与 `buildId`，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 942/942、`npm run test:all` 946/946、smoke、integration、live-wiring 通过；`node setup.js` 与 `node setup.js check` 通过（运行中的 `openskyd.exe` 占用旧 exe，安装后留下 `.dsh-opensky-install`，按安装提示把该目录移到 `%USERPROFILE%\.dsh\backup-dsh-opensky-install-focus259-20261231` 保留、未删，随后 `node setup.js check` 通过）；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus260`。自动测试和安装自检不发起模型请求，也没有 commit、tag 或 push。
- 真实桌面会话验证（2026-12-31 16:36，DSH 0.4.0-rc.2 桌面会话新开一轮，`deep` 路由 `direct:completions`，`live.log` 560,715 → 564,399 字节，会话 `session-ad686ffa-28ad-4921-b862-4f61046efc14`）：用户在 DSH 里发“用 opensky_live 操作电脑上的计算器：打开计算器，输入 238*47+156 并按等号，读出计算器显示的结果告诉我。只做这一件事，不要心算，不要动其他窗口。”，界面显示用时 51 秒。外层 step1 10.1s 发出 `opensky_live` 调用，参数 `maxRounds:15,maxSeconds:120`；`run-start` 记录 `build:"focus260"`、`maxRounds:15`、`maxSeconds:120`、`transport:"direct:completions"`——不重启 DSH 进程、新会话已加载新 vendor 的 `focus260`。live 内 3 轮：TTFC 9135/7160/9227ms，tokens 3688/4131/4011；round1 `open` → `WindowChanged`（callMs 1023.3、stepsMs 773.8、settleMs 72.5、refreshMs 173.6，初始快照 104.8ms、后续 72.8/61.8ms），round2 `[type,press]` → `Changed`（callMs 537.9、stepsMs 44.6、settleMs 121.3、refreshMs 370.8，快照 99.7/96.9/84.3ms 其中 1 次 reused），round3 模型读取结果收尾（ttfc 9227ms、总计 15.4s）；`run-end` 为 `reason:"done"`、3 轮、34.187s、tokens 11830、5 帧/4 张图、复用 1 次，无 stale、无暂停。外层 step2 6.5s 回答 11,342（算式行 `11186 + 156 =`），整轮 51.2s = 外层 step1 10.3s + live 34.2s + 外层 step2 6.5s，live 内模型等待 32.5s（95%），插件快照+动作约 1.7s。这次走的是 `opensky_live` 正常路径，验证了 focus260 无回归、桌面新会话能加载 focus260；`opensky_act` 对象参数修复、stale 恢复、`ForegroundUnverified` 等这几条仍只由单测覆盖。
- 已知边界：改动 1 也让 `opensky_act` 的 `monitor`、`screenshot:"none"` 真正开始生效，之前这些参数在 `opensky_act` 上是被静默忽略的；只读 `screenshot:"always"` 复用 `lastSnap.ref`，若调用前没有可用快照（冷启动或失效）仍会先拍首帧再附新图。`summarizeRoundResults` 的 `interrupted` 仍可能记录引擎给出的 `wait-timeout`/`blocked`/`missing`/`verification` 等字符串，日志里不再是布尔值。`ForegroundUnverified` 只覆盖截屏闸门这一处，`prepareTaskCall` 的同一类探测失败仍按 `StaleObservation` 自动恢复。16:36 桌面会话 TTFC 最高 9.2s，没有触发 45s TTL 或任何 stale/失败分支，这些分支仍只由单测覆盖。

构建 `focus259`（Phase 8 第五十五片：按 15:39 真实桌面会话的日志复盘，把观察 TTL 默认值和 `opensky_live` 默认时长调到能覆盖慢路由首包）：

- 会话现场：15:39 同一条计算器任务，DSH 界面显示“已完成，用时 1 分 51 秒”。`live.log` 这一段（548,866→553,574 字节）记录 `run-start.build=focus258`、`maxSeconds:90`、`transport=direct:completions`；`run-end` 为 `reason=timeout`、5 轮、90.0s、tokens 18680、6 帧/8 张图。逐轮看：模型首包 TTFC 依次为 32.3s、12.2s、26.9s、5.5s，每轮插件侧快照加执行合计不到 2s；round1 的 `open` 和 round3 的 `[type,press]` 都在 `round-actions` 被判 `stale`（观察年龄 37.2s、27.5s，超过 20s TTL），一步没执行，白耗约 64.7s；round4 执行成功（“Typed 10 characters; Pressed enter”），round5 模型刚开始 1.8s 就撞上 90s 上限被截断。外层模型拿到最后一张截图后仍算对了 11,342，但对话耗时 111.1s = 14.2s 外层首轮 + 90.1s 工具 + 6.8s 总结。focus258 的三处修复这次都正常：build 已是 focus258、没有假暂停、没有 arguments changed，两次 stale 都是真的超时。
- 改动 1（观察 TTL）：`runtime/guard-helpers.js` 的 `DEFAULT_OBS_TTL` 从 20000ms 改成 45000ms，配置项 `live.observationTtlMs` 和环境变量 `DSH_OPENSKY_OBS_TTL_MS` 的规则不变（合法范围仍是 500–60000ms）。观察是否可用不只靠时间：执行前 `verifyObservation` 还会按前台句柄、进程、窗口类、标题和矩形复验，所以把 TTL 放宽到能覆盖 30–40s 的首包尖峰，不会把过期观察直接放行。`NUMBERS_TTL`（编号控件标注过期）和 `guard-batch-numbers.js` 的数字过期逻辑维持 20s，没有跟着放大。
- 改动 2（默认时长）：`runtime/live-loop-finalize.js` 的 `normalizeLiveArgs` 和 `runtime/live-loop.js` 的 `run` 默认 `maxSeconds` 从 90 改成 120，`numArg` 回落值同步改成 120，范围仍是 5–120；`runtime/plugin-contracts-live-meta.js` 的工具描述和 `maxSeconds` 参数说明、`runtime/plugin-contracts-instructions.js` 的说明文字里的“默认 90 秒”同步改成“默认 120 秒”。这样即便首包再次出现 30s 级延迟，动作成功后的收尾轮也不容易被上限截断。
- 测试：`test/unit.test.js` 的截图 id 用例改成审批拖 45500ms 后撞 `observation expired (45500 ms > 45000 ms TTL)`；默认 TTL 用例的名称与断言改成 45000（clamp 回落、环境变量、显式覆盖的期望不变）。`test/phase2-structure.test.mjs` 的 `normalizeLiveArgs` 两条默认值断言从 90 改成 120（空串、非数字入参的回落值）。`test/unit.test.js` 里“number map expires after 20 seconds”那条依赖独立的 `NUMBERS_TTL`，在 45s obsTtl 下仍通过。
- 验证清单：只改 JS、测试、README 与 `buildId`，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 941/941、`npm run test:all` 945/945、smoke、integration、live-wiring 通过；`node setup.js` 与 `node setup.js check` 通过（补完 16:12 验证记录后重跑 setup 时发现上次安装因 helper 占用 `openskyd.exe` 留下了 `.dsh-opensky-install`，按安装提示把该目录移到 `%USERPROFILE%\.dsh\backup-dsh-opensky-install-focus258-20261231` 保留、未删，重跑通过且锁目录已清）；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus259`。自动测试清单不发起模型请求，没有 commit、tag 或 push。
- 真实会话验证（2026-12-31 16:12，`dsh headless --patch` 加载 vendor `focus259`，模型 `deepseek-official/deepseek-flash`，`live.log` 553,574 → 557,037 字节）：`run-start` 记录 `build:"focus259"`、`maxRounds:20`、`maxSeconds:120`、`transport:"dsh"`——模型按要求没有传 `maxSeconds`/`maxRounds`，`maxSeconds:120` 正是 focus259 的新默认值，旧代码这里会写 90。3 轮 `round-model` 的 TTFC 为 1030/923/919ms，走 `opensky_live`：round1 `open` → `WindowChanged`（callMs 1102.5、stepsMs 765.5、settle 109.4、refresh 224.1，快照 72.7/90.6/86.9ms），round2 `[type,press]` → `Changed`（callMs 443.4、stepsMs 28.1、settle 119.4、refresh 292.3，快照 157/101.5ms 其中 1 次复用），round3 模型直接收尾；`run-end` 为 `reason:"done"`、3 轮、4.975s、tokens 18613、4 帧/4 张图、复用 1 次，没有 stale、没有暂停，外层回答 11,342 正确。这条验证覆盖了 focus259 的默认时长改动和 `opensky_live` 全链路回归；因为 headless 模型首包只有约 1 秒，`DEFAULT_OBS_TTL=45000` 的行为只由单测覆盖，没有在这条会话里被真实触发。
- 真实桌面会话验证（2026-12-31 16:14，DSH 0.4.0-rc.2 桌面会话，`deep` 路由 `direct:completions`，`live.log` 557,037 → 560,715 字节，会话 `session-7175e392-d5a3-4627-8a07-f1d2617f1dc6`）：用户发“用 opensky_live 操作电脑上的计算器…”，界面显示用时 1 分 36 秒。外层 step1 用 55.7s 才发出 `opensky_live` 调用，参数里 `maxRounds:20`、`maxSeconds:120`——15:39 那次模型按旧描述传的是 90，这次按新描述传了 120，工具描述改动对模型生效；`run-start` 为 `build:"focus259"`、`maxSeconds:120`、`transport:"direct:completions"`；`run-end` 为 `reason:"done"`、3 轮、30.8s、tokens 11973、5 帧/4 张图、复用 1 次。逐轮 TTFC 7802/8706/10219ms（都低于旧的 20s TTL，更没到 45s，所以这次没有 stale，45s TTL 仍没被 30s 级首包的真实数据压过）；round1 `open` → `WindowChanged`（callMs 849.3、stepsMs 587.6、settle 96.6、refresh 162.8，初始快照 146.5ms、后续 62.7/59.1ms），round2 `[type,press]` → `Changed`（callMs 569.3、stepsMs 72.7、settle 120.2、refresh 374.8，快照 107/98.8/82.4ms 其中 1 次复用），round3 模型直接读出 11,342 收尾（11.0s）。整轮 96.5s = 外层 step1 55.7s + live 30.8s + 外层 step2 9.7s；live 内模型等待 29.17s（94.8%），插件快照+动作合计约 1.6s。和 15:39 比：轮数 5→3，`reason` 从 `timeout` 变 `done`，无 stale、无暂停，答案 11,342 正确；这次的大头在外层模型首包 55.7s，插件侧没有可再压的部分。
- 已知边界：45000ms 是在 20000 和 60000 之间取的折中（用户会话实测首包 37.2s，留出约 8s 余量），不是根据多轮统计数据定出来的；TTFC 32s 级尖峰本身在模型网关侧，插件只能避免因此白等和截断，根因得看后续会话是否复现，必要时同模型对比 `DSH_OPENSKY_TRANSPORT=dsh`。16:14 桌面 `deep` 路由已在 focus259 上复跑通过（3 轮 `done`），但该次 TTFC 只有 7.8–10.2s，30s 级慢首包下 45s TTL 仍未在真实会话里触发，目前只由单测覆盖；另外 15:39 这条会话里 `round-actions` 未单列瞬时 stale 状态、恢复文案“earlier steps may already have executed”等低优先级瑕疵仍未动。

构建 `focus258`（Phase 8 第五十四片：修 15:11 真实桌面会话算“238*47+156”时暴露的三个插件侧缺陷——观察 TTL 太短、前台探测失败被当成换了窗口、block-end 参数比对把格式差异当成参数变化）：

- 会话现场：DSH 0.4.0-rc.2 桌面版、`deep` 路由（`direct:completions`），模型调用 `opensky_live` 打开计算器。round1/2 的 `open` 都因 `stale` 被拒（快照后模型思考 8.7s、9.6s，超过 8s TTL）；round3 `open` 成功，`run-start` 到 `run-end` 共 31.3s、4 轮、16995 tokens、4 帧/7 张图；round4 的 `click`+`type`+`press` 整批只花了 13ms 就失败，回执是“Paused · TaskWindowChanged: foreground hwnd unknown is not a window opened by this task (hwnd 1181758 "计算器")”，整轮暂停。暂停后模型改调 `opensky_act`，又连续撞上“The early first step (click) did not complete: opensky_act arguments changed in block-end”，单独点一下还只得到一句“Cancelled by user.”，最后用户手动停止。
- 根因 1（观察 TTL）：`runtime/guard-helpers.js` 的 `DEFAULT_OBS_TTL` 只有 8000ms，而 deep 路由首包延迟常在 4–16s，`round-model` 返回时观察已过期，`verifyObservation` 直接抛 `StaleObservation`，动作根本没执行。观察的新鲜度本来就不只靠时间——`guard-pointer-verify.js` 后面还会按前台句柄、pid、窗口类、标题、矩形和 DPI 逐项复验。
- 改动 1：`DEFAULT_OBS_TTL` 改成 20000ms；`runtime/tool-live-stack.js` 和 `runtime/tool-act-stack.js` 把配置里的 `live.observationTtlMs` 传给 `Guard({ observationTtl })`，`configuredObsTtl` 仍只接受 500–60000ms，非法值回落 20000，`DSH_OPENSKY_OBS_TTL_MS` 优先级照旧低于显式配置。`NUMBERS_TTL` 仍是 20s。
- 根因 2（假暂停）：`runtime/live-task-window.js` 的 `prepareTaskCall` 用 `try { await runner.driver.foreground() } catch {}` 吞掉探测错误，`fg` 为 null 时 `describeForeground` 输出 `hwnd unknown`，再被当成“不是本任务打开的窗口”，于是清缓存、裁任务窗口、暂停整轮。原生 helper 不会返回 `unknown`（没有前台窗口时返回 `"0"`），所以出现 `unknown` 只能是 JS 侧 RPC 瞬时失败。同文件的 `gateTaskFrame` 也在截屏闸门上重探前台，有同样的误判面。
- 改动 2：新增内部 `probeForeground`，对 `driver.foreground()` 最多试 3 次（间隔 30ms），拿到非空 hwnd 才认；3 次都抛错或返回空，`prepareTaskCall` 返回 `{ ok:false, transient:true }`，消息以 `StaleObservation:` 开头（“the foreground window could not be verified…Nothing was executed; task windows are unchanged”），由 `live-round-dispatch` 走既有 stale 恢复：等画面稳定、重拍截图、给新观察号和提示后重规划，不暂停整轮，也不清除任务窗口和窗口快照缓存；`gateTaskFrame` 同样重试，仍拿不到前台时返回“refused to capture because the foreground window could not be verified”，不再写成“不是本任务打开的窗口”，也不清缓存。真正探到别的窗口（如 `hwnd 200 "照片"`）时仍按原逻辑 `TaskWindowChanged` 暂停。
- 根因 3（prefetcher 误判参数变化）：DSH 0.4 的流式 `tool-call-delta` 保留模型原始输出的空白，而 `block-end` 的 `block.arguments` 是解析后再 `JSON.stringify` 的紧凑文本（`deepseek-v4.1-flash` 的流式参数带空格和换行），`runtime/tool-act-prefetch.js` 原来用 `block.arguments !== entry.raw` 做原始字符串比较，恒不相等：未开始时直接取消预取，已开始时就 `abortRecords` 并标 `disqualified`，于是 `tool-act.js` 报“arguments changed in block-end”；若中途被中止的调用已以 `Cancelled by user.` 收尾，就只剩那句误导回执。
- 改动 3：`tool-act-prefetch.js` 新增 `sameArgumentsJson`，先比原始字符串，不等再各自 `JSON.parse` 后用 `canonicalStep` 做语义比对（键排序、忽略空白与转义差异）；语义相等就什么都不做，in-flight 的预取照常跑完并被复用；只有语义确实不同或任一侧解析失败才按原逻辑取消/中止（fail closed）。
- 测试：`test/unit.test.js` 改了两条依赖旧 8s 默认值的用例（编号控件那条显式传 `observationTtl: 8000`；截图 id 那条改成审批拖到 20500ms 后撞 `observation expired (20500 ms > 20000 ms TTL)`），新增一条默认 20s 与环境变量/显式值/clamp 的用例；`test/window-monitor.test.mjs` 新增一条覆盖前台探测抛错、返回空对象、返回 null、重试后成功以及真实外窗仍暂停的用例；`test/act-prefetch.test.mjs` 新增两条：delta 带空白 + block-end 紧凑 JSON 时在途预取不被中止且被复用，block-end 真改参数或返回坏 JSON 时仍中止；`test/phase2-structure.test.mjs` 的栈构造用例补 `live.observationTtlMs` 对 live/act 两个 Guard 的透传断言。
- 验证清单：只改 JS、测试、README 与 `buildId`，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 941/941、`npm run test:all` 945/945、smoke、integration、live-wiring 通过；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus258`。不发起模型请求，没有 commit、tag 或 push。
- 已知边界：本轮没跑真实模型会话，三个修复靠单测与栈构造断言验证；`StaleObservation` 瞬时错误走 stale 恢复时，恢复文案仍沿用“earlier steps may already have executed”的保守措辞；`live-call-start-batch.js` 里 `screenshot:"always"` 只读复用不附截图、`live-round-dispatch.js` 的 `Interrupted:` 双句号这两处小瑕疵本轮没动。
- 会话里另一个现象一并记录：`opensky_act` 失败后 `click` 单独返回 `Cancelled by user.`，来自“早跑的第一步已被 block-end 中止”，修复 3 后这条路径不再被格式差异触发。

构建 `focus257`（Phase 8 第五十三片：DSH 升到 0.4.0-rc.2 后插件被判“版本不兼容”而不加载，核对 0.4 的插件接口后把 `engines.dsh` 上界放宽到 0.4.x）：

- 现象：DSH 升级到 0.4.0-rc.2 后，插件页显示 dsh-opensky v2.1.3「未运行」，红字提示“与当前 DSH 版本不兼容（要求 engines.dsh >=0.2.2-rc.1 <0.4.0-0）”；插件根本没加载，`live.log` 停在 12/28 的 533,685 字节不再增长。
- 定位：兼容判定在 DSH 安装包 `app.asar` 里 `dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js` 的 `evaluatePluginCompatibility`：有 `engines.dsh` 就只看这一项，用 `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` 比较，运行时版本取自 `@deepseek-ai/dsh/package.json`，当前是 `0.4.0-rc.2`。用 DSH 自带的 semver 7.8.6 实测：旧范围对 `0.4.0-rc.2` 返回 false，因为上界 `<0.4.0-0` 连 0.4 的预发布版一起排除。
- 接口核对：翻了 0.4.0-rc.2 的 upgrade-guide（0.3.0-rc.5 之后各版本），没有条目落在插件用到的接口上；再对照 0.4 包源码逐项看，`ctx.tools.register(tool)`（`output`/`projectContent`/`isConcurrencySafe` 的校验和读取方式不变）、`ctx.systemPrompt.section({name,order,text})`、`ctx.get('llm')` 的 `stream(options)`（block-start、text-delta、reasoning-delta、tool-call-delta、block-end、usage、finish 分片和 finish reason 没变，与 `live-round-read.js` 的读法一致）和 `resolveModelInfo(provider, model, signal)`、`ctx.get('attachments').saveImages([{data,mediaType}])`、`ctx.get('credentials').resolve(ref)` 仍返回 `{value,source}`、`ctx.on('agent/assistant-stream', fn)`、`ctx.effect(fn, label)`、`exec.agent.session.requestHeader().config`、`exec.agent.options` 都还在，形状也一致。结论是声明过旧而非接口破坏，运行时代码不用动。
- 改动：`package.json` 的 `engines.dsh` 从 `>=0.2.2-rc.1 <0.4.0-0` 改成 `>=0.2.2-rc.1 <0.5.0-0`，保留下界，覆盖整个 0.4.x，仍把 0.5.0 及以后的预发布版挡在外面（semver 实测 `0.4.0-rc.2`、`0.4.0`、`0.4.1-rc.1` 命中，`0.5.0-0`、`0.5.0-alpha.1` 不命中）；`test/install.test.mjs` 的断言同步；`runtime/diagnostics.js` 的 `buildId` 改成 `focus257`；README 顶部要求改成 DSH 0.2.2-rc.1 至 0.4.x。DSH 启动时只在本进程内把不兼容的行标成 `disabled`（`prepareProfileEntries` → `preflight`），不落盘，所以 vendor 里的 `package.json` 同步后重启 DSH 即可重新判定，不需要动 `compatibility.json`。
- 验证清单：只改 `package.json`、测试、README 与 `buildId`，没有动运行时代码和 Rust，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 937/937、`npm run test:all` 941/941、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus257`。不发起模型请求，没有 commit、tag 或 push。
- 真实会话验证（2026-12-31 14:50，DSH 0.4.0-rc.2 重启后第一条 `live.log` 运行）：`run-start.build=focus257`、`transport=direct:completions`（`routeSource=session`，命中 `deep` 路由，openai-completions 协议），5 轮 `round-model` 全是 `direct:completions`，`run-end` 为 `reason=done`、5 轮、50.2s、tokens 21618、8 帧/9 张图；各轮 TTFC 3772/13404/15587/5341/5124ms（中位 5341ms），比 focus194 时代中位 991ms 高，但那次是 DSH 默认 provider、这次是 `deep` 路由，模型和网关都不同，不能直接对比，要对比得同模型各跑一次 `DSH_OPENSKY_TRANSPORT=dsh` 和默认直连。动作侧：4 个动作轮里 round1 `open` 为 `WindowChanged`（callMs 1249、settle 116、refresh 235），round2/3 `type`+`press` 被 stale 拒绝（旧观察快照，护栏正常，未执行），round4 `type`+`press` 为 `Changed`（callMs 708、stepsMs 71.8、settle 126.8、refresh 507.7）；3/4 动作轮是两步合批。版本门禁与直连在 0.4.0-rc.2 下均已确认跑通。
- 补充验证（2026-12-31 15:00 零模型真机、15:09 headless 真实模型会话）：（1）零模型真机——用项目 `index.js` 挂最小假上下文（临时 `DSH_OPENSKY_DATA`，真实 `live.log` 不动），经真实 helper 走 `opensky_command`/`opensky_act`：`open calculator` 85ms 返回 `Calculator focused.`；`opensky_act` 两步合批 `type 238*47+156` + `press enter` 404ms（`ok=true`、`image=attached`、`Changed: UIA 0->30`）；只读 `get_state` 121ms 复用观察 `obs_2_1341`，控件读到“显示为 11,342”。（2）真实模型会话——DSH 宿主窗口被插件自己的 `SensitiveWindowBlocked`（`policy.js` 硬策略）拦住，不能用 `opensky_act` 点 DSH 界面，改走 `dsh headless`（0.4.0-rc.2 同一个 `app.asar` 运行时）：headless profile 默认没有 `dsh-opensky`，用 `--patch` 临时 overlay 以 vendor `index.js` 绝对路径插入（裸包名会报 `Cannot find package 'dsh-opensky'`，headless 没有 node_modules），给子进程显式 `DEEPSEEK_API_KEY`（headless 不读 `.credentials.yaml`），模型走默认 `deepseek-official/deepseek-flash`；任务“用计算器算一下 123*45，把结果告诉我”，模型两轮都调 `opensky_act`：`open calculator`（total 911ms、callMs 822.3、stepsMs 790.4、rpc 27 次/176.5ms），`type`+`press enter` 两步合批（total 376ms、callMs 375.7、stepsMs 29.2、settle 58.6、refresh 282.3、snap×3），回答 5,535 正确；`live.log` 539,170 → 542,043 字节，只有 `act-perf`/`snapshot`（模型没走 `opensky_live`，无 `run-start`/`round`）。临时 patch 与脚本跑完已删，未改任何 profile 文件。边界：headless 组合只有 base+headless+dsh-opensky，不代表 desktop 的 20 多个插件组合，也没经过 `deep` 路由。
- 已知边界：深链路只用 `deep` 路由（openai-completions）实测过，`c`/`a`/`g8` 的 openai-responses 路由和 `b` 的 google-generative-ai 路由还没在 0.4 下跑过；`compatibility.json` 未动。

构建 `focus256`（Phase 8 第五十二片：修好已安装 vendor 布局下直连低延迟通道永远拿不到 provider 配置的问题——`focus65` 把凭据解析挪进 `runtime/` 后 `profileDirs()` 路径判断差了一级，`focus174` 之后的真实运行全都退回 DSH 的 `llm.stream`）：

- 起点：翻本机 `live.log` 时发现 12/27 的 `focus174`–`focus194` 共 54 次真实运行 `run-start.transport` 全是 `dsh`、`routeSource` 是 `session`，而 12/19 的早期日志里还有 7 次 `direct`（`direct` 1、`direct:completions` 1、`direct:responses` 5）。查 `createFastClient` 这条链：`runtime/fast-client-factory.js` 里 `findProviderConfig` 返回 `null` 就直接返回 `null`，`prepareLiveCall` 于是静默回退到 `ctx.llm.stream`。根因在 `runtime/fast-client-credentials.js` 的 `profileDirs()`：它用 `import.meta.url` 所在目录判断是否位于 `vendor/dsh-opensky`，可 `focus65` 把这段代码从包根 `fast-client.js` 搬进 `runtime/` 之后，`here` 变成 `...\profiles\desktop\vendor\dsh-opensky\runtime`，`/[\\/]vendor[\\/]dsh-opensky$/` 匹配不上；argv 里也筛不出 profile 目录，`profileDirs()` 返回 `[]`。修之前从已安装的 `vendor\dsh-opensky\runtime\fast-client-credentials.js` 直接 import 复现：`profileDirs()` 是 `[]`，五个 provider（`b`/`c`/`a`/`g8`/`deep`）的 `findProviderConfig` 全是 `null`，而同一份 profile 的 `cordis.patch.yml` 和 `~/.dsh/.credentials.yaml` 里路由和密钥其实都齐全。
- 改动：`runtime/fast-client-credentials.js` 新增导出 `profileDirFromRuntime(here)`，从传入目录向上最多找 4 层，遇到目录名为 `dsh-opensky` 且上一级名为 `vendor` 就返回 `vendor` 的上一级（即 profile 目录）；`profileDirs()` 先用它判断，命不中再退回原来的 argv 扫描。`DSH_PROFILE_DIR` 覆盖、`findProviderConfig` 的默认参数、`fast-client-config.js` 与 `fast-client.js` 的公共导出列表都不变，包根布局 `vendor/dsh-opensky` 和拆后的 `vendor/dsh-opensky/runtime` 都能认出同一个 profile 目录。
- 测试：`test/fast.test.mjs` 新增一项（45/45）：把 `fast-client-credentials.js` 和 `fast-client-patch.js` 复制进临时 `profiles/desktop/vendor/dsh-opensky/runtime` 再动态 import，断言 `profileDirFromRuntime` 对 runtime 目录、包根目录和再深一层都返回 `profiles/desktop`，对 `node_modules/dsh-opensky`、`vendor/other-plugin` 返回 `null`，`profileDirs()` 返回 `[profile]`，`findProviderConfig('c')` 能读回临时 profile 里 `cordis.patch.yml` 的 baseURL。原有 `DSH_PROFILE_DIR` 覆盖用例不变。
- 本机验证：`node setup.js` 同步后从 `%USERPROFILE%\.dsh\profiles\desktop\vendor\dsh-opensky\runtime\fast-client-credentials.js` import，`profileDirs()` 返回 `[%USERPROFILE%\.dsh\profiles\desktop]`，`findProviderConfig('g8')` 返回 `openai-responses` 路由，`apiKeyEnv` 对应的凭据能解析到（只看有无，不打印内容）。
- 验证清单：只改 JS，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 937/937、`npm run test:all` 941/941、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus256`。不发起模型请求，没有 commit、tag 或 push。
- 已知边界：本轮没有跑真实模型会话，直连恢复后 TTFC 实际比 DSH 路径省多少，要等下一次真实任务的 `run-start.transport` 和 `round-model.ttfcMs` 才能确认；`DSH_OPENSKY_TRANSPORT=dsh` 仍可强制走旧路径，某条路由的协议或密钥解析失败时 `createFastClient` 仍按原逻辑返回 `null` 回退。

构建 `focus255`（Phase 8 第五十一片：不调用模型的真机本地 A/B，实测 `liveSettleMs=50` 容差路径与 `DSH_OPENSKY_LIVE_SETTLE=50` 旧严格哈希路径的单动作耗时）：

- 目的与做法：`focus251`–`focus254` 改完后，唯一没在真实窗口上量过的是 settle 路径本身。本轮不起模型会话，用一个临时 WinForms 窗口（`OpenSkyBench255`，含多行 TextBox、`Ping` 按钮，以及一个每 20ms 变色的 12×12 小方块模拟光标/小幅动画），直接走真实 `WindowsDriver`（rust host）、`Guard`、`Engine`、`LiveRunner.startCall`，在同一窗口、同一进程逐对交替执行单步 `type`/`press`/`click`。每组 8 对，先做 3 次不计数的预热；配置与真实 live 栈一致（`snapMaxEdge: 768`、`snapQuality: 55`、`snapCrop: auto`、`uiaHints/som: true`、`stepVerify: false`）。A 为 `liveSettleMs=50`（focus251 容差 settle），B 为 `DSH_OPENSKY_LIVE_SETTLE=50`（旧严格哈希），对比 focus252 写出的 `perf.callMs/stepsMs/settleMs/refreshMs`。基准期间临时屏蔽 `guard.checkTakeover`，避免机器上的真实鼠标移动打断测量，其余前置校验不变；48 次记录调用全部成功，无 `snapError`、无 `stale`。
- 实测结果（8 个样本的中位数，括号内为 p90，单位 ms）：

| 动作 | 容差 callMs | 严格 callMs | 单动作节省 | settleMs（容差 → 严格） | refreshMs（容差 → 严格） |
| --- | --- | --- | --- | --- | --- |
| type | 83.6（92.6） | 543.7（554.2） | 460.1（85%） | 50.0 → 486.3 | 13.6 → 36.2 |
| press | 92.3（94.4） | 549.5（554.4） | 457.2（83%） | 49.0 → 485.2 | 14.3 → 39.2 |
| click | 89.5（98.5） | 541.7（554.5） | 452.2（83%） | 54.8 → 488.9 | 13.9 → 40.1 |

- 怎么看这组数字：`stepsMs` 两边基本相同（type 17.5 vs 20.1、press 21.7 vs 23.0、click 21.1 vs 16.6），差距几乎全在 `settleMs`：旧严格路径在画面持续有小幅变化时总是撞到 480ms 上限，实测约 485–489ms；容差路径只等最短 50ms 左右，再看像素变化比例是否超过阈值，`refreshMs` 也跟着从约 36–40ms 降到约 14ms。容差组有两次约 190–197ms 的偏慢样本（对应 `refreshMs` 约 114ms），没有影响中位数。按旧日志 120 个简单动作估算，如果都命中严格循环，单这一项可省约 54 秒；实际能省多少取决于画面是否真的在小幅变化，静态画面两边都可能很快放行。
- 边界：这是单动作本地基准，不含模型轮次等待，也不含真实鼠标物理点击的注入成本；`click` 在这个 WinForms 按钮上走的是 UIA Invoke，`type`/`press` 走真实键盘输入。测试窗口故意保留了持续的小幅动画来复现旧日志里被光标闪烁/过渡动画拖住的情况，所以不能把它当成所有真实窗口的平均值，但足以确认 focus251 的容差分支在真实驱动上是通的，也确认 focus252 的 `perf` 分段能如实反映节省来自 `settleMs`。
- 验证清单：本轮只改 `README.md` 与 `runtime/diagnostics.js` 的构建标识，运行时代码与 Rust 都没动；`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 936/936、`npm run test:all` 940/940、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus255`。不发起模型请求，没有 commit、tag 或 push。

构建 `focus254`（Phase 8 第五十片：把“默认合并成一批，少花固定模型轮次”写进 live 系统指令和 desktop 工具描述）：

- 起因：`focus253` 拆出模型等待中 TTFC 平均占 88.9%，tokens 与 TTFC 几乎不相关，剩余最大杠杆是模型轮数；旧日志里 120 个动作轮有 112 个单 call 单 step，多一轮就多约 1.1 秒固定等待。原系统指令开头写的是 “Return one desktop call per turn”，虽然单条 call 支持多步，但这句话容易被模型理解成“一轮只做一步”。
- 改动：`runtime/live-contract.js` 三处收紧表述。`liveInstructions` 开头改成“完成或受阻就回短答，否则用 ONE desktop call 装下当前阶段 ALL predictable steps（1–8 步，默认合并而不是一动作一轮）”，并明确只有下一步目标依赖不确定的界面切换才拆轮、绝不批量点进没看过的菜单/弹窗/页面，同时点破“每多一轮约一秒固定延迟”；`desktopDeclaration.description` 开头改成 “Batch ALL predictable actions for the current stage into ONE call”，`steps` 参数描述改成 “Prefer putting ALL known steps of the current stage in this array”。原有护栏、截图策略、repeat/each 和按键/另存重绑定说明全部保留，不改运行时行为与安全边界。
- 测试：`window-monitor.test.mjs` 的指令测试补充 3 条断言（`ONE desktop call containing ALL predictable steps`、`Every extra model round costs about a second`、`never batch a click into an unseen menu/dialog/page`）；`live.test.mjs` 的 schema 测试补充 `desktopDeclaration.description` 与 `steps.description` 的批量措辞断言。
- 验证清单：本片只改 JS/提示词，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 936/936、`npm run test:all` 940/940、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus254`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：这一片改的是模型提示与工具 schema，离线测试只能保证文本/schema 结构与安全约束不丢，无法证明模型一定少拆轮；效果要看下一次真实会话的 `round-model` 数量和单步比例，不能拿离线测试冒充实测收益。

构建 `focus253`（Phase 8 第四十九片：拆清模型等待的构成，确认压缩上下文/图片换不来 TTFC 收益，并补上输入/输出 token 与单轮图片数记录）：

- 结论先说：模型等待这 49.5% 里，真正能动的不是 token 数量，而是模型轮的次数。最后一段有完整数据的 `live.log`（`focus191`–`focus194`，23 次 DSH 运行、131 个 `round-model`）里，每轮模型等待中位 1122ms，其中首包 TTFC 中位 991ms（P25 864、P75 1188），`ms - ttfcMs` 的生成尾段中位只有 120ms，TTFC 平均占比 88.9%。每轮 tokens 中位 6739（范围 5466–7715），tokens 与模型总等待的相关系数是 -0.01，与 TTFC 的相关系数是 -0.035；按轮次看，首轮 tokens 中位 5716 / TTFC 中位 949ms，第 7 轮以后 tokens 中位涨到 7044 / TTFC 中位 948ms，上下文涨了约 23% 而首包时间没变。这说明等待主要是网关/模型固定延迟，压 UIA 文本、缩截图或减历史图片最多省几十毫秒，反而会伤害控件识别和准确率，本片不做这种交换。
- 剩余大头在轮数：同段日志里 120 个动作轮有 112 个（93.3%）是单 call 单 step，23 次运行里有 4 次撞到 `max-rounds`；每多一轮就多约 1.1 秒固定模型等待。日志停在 `focus194`，之后 `focus199`–`focus203` 已经补过另存重绑定和引导，不能拿旧轮次比例直接改提示词，先把可观测性补上。
- 改动：`runtime/live-round-read.js` 同时解析输入/输出/总 tokens（支持 `usage` 事件给 input/output、`finish` 给 total 的混用，并把两者合并保留），`readReply` 继续返回原有数值 `tokens`，另带 `inputTokens`/`outputTokens`；`runtime/live-reply.js` 统计本次请求实际带图数 `lastRequestImages` 并保持 `runStats.requestImages` 累加不变；`runtime/live-loop.js` 把 `inputTokens`、`outputTokens`、`images` 写进 `round-model` 诊断，`runtime/diagnostics.js` 白名单放行这三个数值字段。下一份真实日志就能分清上下文输入、输出和图片数，不必再靠猜。
- 测试：扩展现有 `live.log records progress without retaining the goal, reasoning or raw arguments`，在流里加 `usage { input_tokens: 10, completion_tokens: 5 }` 并断言 `round-model` 的 `tokens=15`、`inputTokens=10`、`outputTokens=5`、`images=1`；原有 `storage retry preserves actions, drops obsolete controls and reports partial usage` 继续覆盖只有 total 和 input/output 两种口径合算（35 tokens）。
- 验证清单：本片只改 JS，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 936/936、`npm run test:all` 940/940、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus253`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：析出的统计只覆盖 `focus191`–`focus194` 的 DSH 记录，旧日志没有 `inputTokens`/`outputTokens`/`images` 字段，不能回填历史；`readReply` 只在提供方给出 usage 时才写字段，缺失时不会伪造 0。轮次控制涉及模型行为，本片没有改提示词或评分逻辑，等新日志确认单步比例后再定。

构建 `focus252`（Phase 8 第四十八片：收掉显式 settleMs 的最后一处快速路径门禁，并给 live 动作轮日志补分项耗时——默认直接最快，不做速度/成本档位）：

- 起点：`focus251` 让显式 `live.settleMs` 重新走容差稳定性判断，但 `runtime/live-call-start-batch.js` 里 `verifiedStable` 的放行还留着旧的 `liveSettleMs == null` 条件。于是用户配置了 50/500 时，动作结尾即使已经用 `waitFor` 的 `expect.stable` 确认画面稳定，也会再被 `settleMs` 拖一下；这和 `focus251` 的修正方向不一致。
- 改动：`verifiedStable` 现在只在 `DSH_OPENSKY_LIVE_SETTLE` 环境变量显式覆盖时才禁用，普通配置不再阻挡“已验证稳定直接进快照”的捷径；同一屏、无中断、窗口数未变的条件保持不变。另一个改动是给 `live.log` 的 `round-actions` 事件补上 `perf` 字段：`runGuardedCall` 把每次调用的 `tm.finish()` 结果随返回对象带出，`live-loop-round.js` 汇总同一轮多个调用的 `calls/callMs/stepsMs/zoomMs/settleMs/refreshMs`，`live-loop.js` 在动作轮诊断里写入；字段全部是数值，继续走 `diagnostics.js` 的数值白名单，不记录窗口标题、模型参数或动作原文。这样下一次真实任务日志就能直接看到 `settleMs` 是否降下来，以及 `stepsMs/refreshMs` 各占多少。
- 测试：`post-action settling trusts a completed final stability check only on the same single screen` 的配置值用例从 `configured=500` 期望不跳过改为期望跳过；`live.log records progress without retaining the goal, reasoning or raw arguments` 增加 `receipt.perf` 的 `calls=1` 与五个数值字段断言。
- 验证清单：本片只改 JS，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 936/936、`npm run test:all` 940/940、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus252`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：`perf` 里的分段来自 `runGuardedCall` 的 `tm.lap` 口径，不含 `startCall` 外层 `resolveCallMonitor`、`prepareTaskCall` 和 `takeBaseline` 的耗时；一轮内多个桌面调用会按字段求和，但 `round-actions.ms` 仍是整轮墙钟时间（包含外层调度间隙）。

构建 `focus251`（Phase 8 第四十七片：按真实任务日志把 `live.settleMs` 从“关闭自适应容差”改回“最短等待”，消除每次动作白等 480ms 的严格哈希循环——默认直接最快，不做速度/成本档位）：

- 起点：先拆了本机唯一一份 `live.log` 里最后一段有完整回合数据的 DSH 运行。日志最高只到 `focus194`，还没有 `focus205` 之后的 `perf` 分段字段；不过按事件时间能还原大头：`focus191`–`focus194` 共 23 次运行、131 个模型轮、120 个动作轮，总耗时 301.7s。模型等待合计 149.2s（49.5%，每轮中位 1.12s），动作段合计 126.9s（42.1%，每轮中位 591ms），其余约 8.5%。动作段里，简单单步的 click 有 36/42、press 有 66/82、type 有 11/15 落在 450ms 以上，139 个简单动作里 76 个卡在 450–650ms 一档，正好贴着 `waitScreenSettled` 的 480ms 上限。
- 原因：`live.settleMs` 本是“检查前最短等待”，但 `runtime/live-hints-settle.js` 把显式配置当成退出自适应容差的条件（`this.liveSettleMs == null` 才走 `earlySample`）。真实配置里 `live.settleMs` 是 50，于是每次动作先固定等 50ms，再进入严格哈希 `settleSample` 循环，每 55ms 取一次全窗采样；光标闪烁、悬停过渡、动画或任意轻微变化都会让两次哈希对不上，于是一直拖到 480ms 上限才放行。最后快照本身只要几毫秒到几十毫秒，大头被这段空等吃掉。
- 改动：`runtime/live-hints-settle.js` 只在驱动具备 `markScreen`/`diffMark`/`foreground` 且没有设置 `DSH_OPENSKY_LIVE_SETTLE` 诊断覆盖时，让任何非零 `live.settleMs` 都走现有容差路径：先做 `markSample` 基线并调用 `prefetchUia`，把等待最短间隔的时间用来预取 UIA，随后用像素容差 `settleDiff` 判断是否稳定；`settleMs=0` 仍直接跳过，缺容差方法的驱动和设置环境变量的调试路径仍保持旧的先等 `minMs` 再严格哈希循环。这样小数值不会反而比“未配置走默认 90ms”更慢。
- 复现与收益：用假驱动模拟持续变化的采样哈希，`liveSettleMs=50` 且 `deferFinal=true` 时，改动前 495ms、7 次 `settleSample`、0 次 `markSample`、0 次 `prefetchUia`；改动后 52–55ms、1 次 `markSample`、1 次 `prefetchUia`、0 次 `settleSample`。非 defer 路径约 54ms，走 1 次 `markSample` + 1 次 `diffMark`。按日志里 120 个动作轮、每轮若多数命中严格循环估算，单动作可省约 0.4s，整段任务约 40–50s 属于可争取的区间（总时长的十几个百分点，实际取决于画面是否持续动画）；日志没有 `perf.settleMs`，精确占比留待后续新日志补齐。
- 测试：新增 `explicit liveSettleMs keeps adaptive tolerance settling and respects its minimum wait`（显式 50ms 下走 `markSample` + `diffMark`、不调 `settleSample`，实测等待落在 40–300ms）和 `explicit liveSettleMs with deferFinal prefetches UIA and returns the deferred runner`（显式 30ms 下 `prefetchUia` 一次、返回 deferred runner，快照带 `settleCheck/usePrefetch`）。原有“显式 1900ms 在延迟中可被 abort”用例在驱动无容差方法时继续通过，说明旧回退语义没有被打断。
- 验证清单：本片只改 JS，Rust 无改动，`scripts/bin/openskyd.exe` 沿用 `focus250` 构建（3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`）。`npm run test:offline` 936/936、`npm run test:all` 940/940、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus251`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：日志只到 `focus194`，验证依赖旧字段模式加合成复现，没有在本机重新发起真实模型会话；`DSH_OPENSKY_LIVE_SETTLE` 调试覆盖仍保持严格哈希语义；`live-call-start-batch.js` 里 `verifiedStable` 跳过等待的条件仍只对未显式配置生效，本片没有改。

构建 `focus250`（Phase 8 第四十六片：预热打包让主线程一起干活，减少作用域线程空等——默认直接最快，不做速度/成本档位）：

- 起点：`focus249` 的 `markSample` 预热新帧走 `pack_bgra_rows_into`，按 `worker_count` 派生 4 个作用域线程，主线程只等待不打包。单进程 release 纯函数基准（2880×1920，25 轮）显示旧实现中位 2.46ms；单线程 2.15ms、2 个派生线程 1.96ms、主线程+1 个线程 1.63ms、4 个派生线程 1.52ms、主线程+3 个线程 1.34ms。真正拖慢的是主线程空等和每个线程的启动成本，不是线程越多越好。
- 原生层：`native/openskyd/src/dxgi.rs` 的 `pack_bgra_rows_into` 改为主线程直接打包第一块，剩余块交给作用域线程并行，线程总数继续沿用 `worker_count`；小区域（`worker_count<=1`）保持原单线程路径。`copy_bgra_to_rgb` 和 DXGI 预热路径共用这个函数，GDI 回退也一并受益。
- 测试：新增 `pack_rows_into_matches_scalar_reference_across_chunks`，覆盖 512×512、701×401、2880×192 三组会走多块的尺寸，带非零 `left`/`top` 与行对齐填充，输出与逐行 `pack_row_scalar` 参考结果逐字节一致，确保主线程块与工作线程块没有错位或重复。Rust 单测 75/75。
- 基准（同机双进程逐对交替，主屏 2880×1920 全屏窗口，标题核验 `OpenSkyBench250`；A=`focus249`，B=`focus250`）：
  - 静态稳态（`staticpair` 60 对，60/60 unchanged、60/60 预取命中）：`dt` 均值 1.90→1.90ms、配对差中位 -0.05ms；`markSample` 均值 1.80→1.43ms、中位 1.36→1.32ms，无回归。
  - 换帧后命中同一帧（`transition` 50 对，预取 50/50 命中）：第一轮 `markSample` 中位 10.11→10.47ms、配对差中位 -0.13ms（候选胜 26/50），`dt` 配对差中位 +0.44ms，总耗时中位 21.46→22.09ms；交换二进制的 50 对复测中候选 `markSample` 中位 9.41ms、基线 9.81ms（候选配对差中位 -0.39ms），`dt` 候选快 0.63ms，总耗时中位 19.48 vs 20.69ms。两轮方向一致但幅度在 ±1ms 内波动，预热打包的收益较小。
  - 标记后换帧再快照（`miss` 50 对，50/50 changed）：`markSample` 中位 8.52→7.97ms、配对差中位 -3.13ms（候选胜 26/50）；`dt` 配对差中位 -1.37ms；快照 `capture` 中位 11→11ms、`worker` 18→17ms；端到端中位 56.55→55.08ms（-1.47ms），均值 54.86→53.73ms（-1.13ms）。
- 验证清单：Rust 单测 75/75；`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,710,976 字节，SHA-256 `FDE48957DC31AE7C4DFCDF0CF9A1F7B9356AA6F3B0F8C2CBC6CB10C622517D86`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus250`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：只调整 `pack_bgra_rows_into` 的线程分工，不改打包算法、缓存逻辑或哈希线程；收益主要在变化帧预热路径，静态稳态仍由整帧缓存命中主导。大区域打包仍需约 1.3ms 纯函数时间，DXGI 映射、RPC 往返和后台哈希线程开销不在其中。

构建 `focus249`（Phase 8 第四十五片：标记采样只打包不哈希，双哈希改到后台线程在 UIA 预取期间完成——默认直接最快，不做速度/成本档位）：

- 起点：`focus248` 的 `markSample` 每次新帧都走 `pack_bgra_hashed_into`，把打包和双哈希一起做完。画面接着变化时快照不会命中这帧，旧哈希白算；第一版 `focus249` 改成快照命中时再懒算哈希，但实测把“打包与哈希在 mark 内并行重叠”拆成了“mark 打包 + snapshot 串行哈希”，在换帧后立刻快照的场景反而慢了约 3ms（候选 `capture` 多约 8ms）。
- 原生层：`native/openskyd/src/dxgi.rs` 新增 `PendingHashes`（`Mutex<Option<双哈希>>` + `Condvar`）；`FullFrameCache.hashes` 改为 `Option` 并增加 `pending`。`try_capture_full_warm` 未命中时只调用 `pack_bgra_rows_into` 打包 RGB，写入缓存后把 `compute_hashes` 交给 `openskyd-hash` 后台线程，算完回填缓存并唤醒等待者；线程创建失败则当场同步算完兜底。`try_capture_full_hashed` 命中时若哈希已就绪直接返回，未就绪则等待后台结果（典型链路里等不到，因为 UIA 预取已先把时间盖住），只有缓存项没有 pending 时才同步补算。`capture.rs` 的 `capture_rect_warm_cache` 改为调用 `try_capture_full_warm`，注释同步为后台哈希语义。
- 正确性：后台线程只读取自己持有 `Arc` 的已打包 RGB 缓冲；`fill_full_frame_hashes` 只在 `seq`、矩形、尺寸一致且 `Arc::ptr_eq` 指向同一缓冲时回填，不会把旧帧哈希写进新缓存；`PendingHashes::complete` 只接受第一次结果，等待者拿到结果后由 `fill_full_frame_hashes` 清掉 `pending`。新增单测 `pending_hashes_waiter_receives_completed_result` 和 `pack_rows_into_reuses_dirty_buffer_consistently`，`lazy_hashes_fill_only_matching_cache_entry` 补充了 `pending` 清理与不匹配保护断言。
- 基准（同机双进程逐对交替，主屏 2880×1920 全屏窗口，标题核验 `OpenSkyBench249`；A=`focus248`，B=`focus249`）：
  - 静态稳态（`staticpair` 80 对，80/80 unchanged、80/80 预取命中）：`dt` 均值 2.45→2.50ms、配对差中位 +0.03ms；`markSample` 2.60→2.27ms，配对差中位 -0.02ms，无回归。
  - 换帧后命中同一帧（`transition` 50 对，触发换帧 220ms 后 mark 与 snap 同帧）：`markSample` 均值 23.01→22.68ms、中位 17.96→13.33ms，配对差中位 -3.62ms（候选胜 36/50）；`dt` 配对差中位 +0.74ms；中位总耗时 33.78→30.11ms（-3.67ms）。此前的串行懒哈希回退（`capture` 约 +8ms）已消失，`capture` 中位 0→0ms。
  - 标记后换帧再快照（`miss` 50 对，每次 mark/prefetch 后触发换帧再 snap，50/50 changed）：`markSample` 中位 12.62→8.66ms，配对差中位 -6.86ms（候选胜 28/50）；快照 `capture` 中位 15→16ms、`worker` 25→26ms 基本持平；端到端中位 75.28→70.00ms（-5.28ms），均值 73.71→74.33ms 受个别长尾样本影响基本持平。另做一次交换二进制的 30 对复测，候选（此时在 A 侧）总耗时均值仍比基线快约 4ms，确认快照差异属于单轮噪声，不是后台哈希串行化回退。
- 验证：Rust 单测 74/74。
- 验证清单：`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,712,512 字节，SHA-256 `A797D999D5703E1F2C9C4F5B7781F094765B356A478078041FAD44601E6E2F53`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus249`。用户明确不用真机逐项验收；没有 commit、tag 或 push。
- 已知边界：后台哈希线程每个新帧启动一次，计算的是完整 RGB 双哈希（约 5.7ms），正常会被下一次 `prefetchUia` 的十几到二十几毫秒盖住；若调用方 mark 后立刻快照且完全不做 UIA 预取，快照会等待剩余哈希时间，总耗时与同步哈希相当。缓存项被新帧替换后，旧后台线程算完只丢弃结果，不会污染新缓存。

构建 `focus248`（Phase 8 第四十四片：标记采样预热 DXGI 整帧缓存并共享像素缓冲，settle 全帧像素比对同缓冲直接短路，另加一槽备用缓冲回收防止变化帧退化——默认直接最快，不做速度/成本档位）：

- 起点：`focus247` 让未变化帧的快照抓屏降到接近 0，但实时 settle 链路在 `snap` 之前还要先 `markSample`，旧实现走 `capture_rect` 重新打包一份新帧；快照随后命中整帧缓存拿到的是另一份 `Arc<Vec<u8>>`，settle 判定仍要对两份 16MB 级全帧逐像素比较，静态下 `worker` 里仍有约 2–3ms 花在这里。
- 原生层：`native/openskyd/src/capture.rs` 新增 `capture_rect_warm_cache`，DXGI 可用时走 `try_capture_full_hashed` 给 `FullFrameCache` 预热整帧和双哈希，丢弃本次不用的哈希结果，DXGI 不可用则直接回退 GDI 且不额外算哈希；`settle.rs` 的 `capture_sample` 增加 `warm_cache` 参数，`mark_sample_action` 传 `true`，`settle_sample_action` 保持 `false`。
- 共享缓冲短路：`focus_state.rs` 的 `diff_pixels` 在计算裁剪区域总像素后先做 `Arc::ptr_eq(&cap.rgb, &mark.rgb)` 检查，两份帧共享同一块 RGB 缓冲时直接返回 `changed=0`、不再扫像素。这样静态场景下标记帧、整帧缓存和快照三处共用同一个 `Arc<Vec<u8>>`，settle 全帧对比变成 O(1)。
- 备用缓冲回收：第一版只做缓存预热门禁通过了静态基准，但变化帧因为旧缓冲仍被标记帧持有，`Arc::try_unwrap` 失败导致每次快照重新分配并清零 16MB，`capture` 反而慢了约 3.4ms。最终在 `dxgi.rs` 增加单槽 `SPARE_FRAME`、`take_spare_frame` 和 `recycle_full_frame`，`focus_state.rs` 用 `replace_mark_frame` 在 `mark_finish`、`mark_screen`、`publish_mark` 和 `settle_diff_and_advance` 替换标记帧时回收唯一持有的旧 RGB 缓冲；`try_capture_full_hashed` 未命中先尝试原地复用缓存旧帧，其次是备用缓冲，都不可用才新分配。变化帧在标记帧和快照之间轮换两块缓冲，不再反复分配。
- 测试：新增 `diff_pixels_short_circuits_shared_buffers`（共享缓冲整帧、子矩形和越界请求）和 `spare_frame_recycles_only_unique_matching_buffers`（唯一匹配缓冲复用、长度不符或仍被共享时拒绝回收）。Rust 单测 71/71。
- 验证：静态同机双进程 ABBA（focus247 基线 vs focus248，主屏 2880×1920 全屏静态窗口，每样本 `markSample → prefetchUia → snap(settleCheck, usePrefetch, reuse)`，四区块各 80 样本共 160/组，全部 unchanged、预取命中且 `settleDiff.changed=0`）：端到端 `dt` 均值 5.62→2.75ms，逐样本配对差中位 -2.90ms（均值 -2.87ms），候选胜 156/160；`worker` 3.09→0.05ms，`settle` 2.59→0.00ms，`markSample` 6.36→1.99ms，`capture` 0.01→0.05ms（噪声）。变化帧不回归：主屏 2880×1920 四帧循环每 100ms 切换、`crop:'full'`、`monitor:'primary'`、先 `prefetchUia`、带 `usePrefetch`/`settleCheck`、不带 `reuse`，双进程逐对交替 40 对（全部 changed，覆盖 4 种哈希）：`dt` 均值 38.02→36.17ms，配对差中位 -1.99ms（候选胜 26/40）；`worker` 30.10→28.18ms，`capture` 15.32→14.45ms，`settle` 4.53→4.33ms，`scale` 4.28→3.58ms，`render` 5.45→5.35ms，`markSample` 18.01→17.22ms。该轮变化帧绝对值受后台负载影响偏高，按逐对交替比较为准。
- 验证清单：`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,688,960 字节，SHA-256 `21F7F909B9D76EE2CC044DA1944A06FB6DE62B4F83095B629FB36548AD24B28A`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus248`。
- 已知边界：共享缓冲短路只在 DXGI 整帧缓存命中且画面未变时成立，GDI 回退和画面变化时仍走完整像素对比；`FullFrameCache` 与 `SPARE_FRAME` 各保留一块全分辨率帧缓冲，2880×1920 下合计约 32MB。没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus247`（Phase 8 第四十三片：DXGI 帧缓存直接复用整帧与双哈希，顺带复用打包缓冲——默认直接最快，不做速度/成本档位）：

- 起点：`focus246` 让未变化帧跳过缩放和渲染，但每次快照仍要把映射的 BGRA 整帧打包成 RGB 并算完像素/视觉哈希。先量了一下：2562×1641 下 `pack-only` 2.98ms、`pack+hash` 3.24ms，哈希几乎被两个打包线程完全盖住；只缓存哈希最多省 0.25ms，不到门禁，必须连 RGB 整帧一起复用。
- 原生层：`native/openskyd/src/dxgi.rs` 新增 `FullFrameCache`（键为 DXGI 桌面帧 `seq`、捕捉矩形和输出尺寸），缓存整帧 RGB 的 `Arc<Vec<u8>>` 与预计算双哈希；`try_capture_full_hashed` 命中时只克隆 `Arc` 和两个哈希字符串，不再 map/拷贝/哈希。未命中时先从缓存取走旧帧，若 `Arc::try_unwrap` 成功且尺寸一致，就用新拆出的 `pack_bgra_hashed_into` 原地写入旧缓冲，省掉分配清零和释放；旧帧被控件标记等其他地方共享时自动回退到新分配。
- 共享缓冲：`capture.rs` 的 `CaptureFrame.rgb` 从 `Vec<u8>` 改为 `Arc<Vec<u8>>`，`focus_state.rs` 的 `MarkFrame.rgb` 同步改成共享引用；`settle.rs` 接管帧和 `focus_state.rs` 不稳定时更新标记帧都改成廉价的 `Arc` 克隆，不再整帧复制 16MB。其余只读取像素的 OCR、录制、剪贴板和截图分支按新类型调整，写入路径未变。
- 测试：新增 `pack_hashed_into_reuses_dirty_buffer_consistently`（17×5 与 700×401 预填充脏缓冲后逐字节和双哈希对照旧路径）和 `full_frame_cache_matches_sequence_rect_and_size`（帧序号、矩形偏移和尺寸不匹配都拒绝）。Rust 单测 69/69。
- 验证：同机双进程 ABBA（focus246 基线 vs focus247，主屏 2880×1920 全屏静态窗口，`prefetchUia` + `reuse`，各 80 样本全部 unchanged 且预取命中）：端到端 `dt` 均值 9.86→4.14ms，逐样本配对差中位 -5.67ms，候选胜 80/80；`worker` 6.97→2.17ms，`capture` 4.80→0.00ms。变化帧不回归：40×40 局部动画且预取命中、不带 `reuse`（各 64 样本，全部渲染）`dt` 18.71→17.76ms、配对差中位 -0.76ms，`worker` 14.19→14.06ms；整屏颜色切换（各 48 样本）`dt` 24.12→21.29ms、配对差中位 -2.45ms，`worker` 15.98→14.23ms。
- 验证清单：`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,684,864 字节，SHA-256 `8153EFAA89AF97CC7543D3AB0B3AE17D217698DEBA3D36AC00D94E087C8197B8`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus247`。
- 已知边界：缓存只保留一个全分辨率帧（大窗口约 16MB），只有 DXGI 桌面帧序号未变且矩形尺寸完全匹配时才命中；DXGI 无帧或失败仍走原 GDI 回退，`zoom` 和缩略图缩放缓存路径未改。旧缓冲原地复用要求缓存帧没有其他 `Arc` 持有者，被标记帧共享时会新分配一次。没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus246`（Phase 8 第四十二片：未变化帧命中复用检查时跳过缩放与渲染——默认直接最快，不做速度/成本档位）：

- 起点：预取 UIA 命中且 `settleCheck` 判定画面稳定时，旧代码在 capture worker 里就把帧缩放、画编号并编码成 JPEG，哪怕调用方带着上一帧的 `reuse` 元数据、这一帧最终判定 `unchanged` 并丢弃图片，仍然白做一遍缩放和渲染编码。
- 原生层：`native/openskyd/src/numbered.rs` 的 `CapturedSnapshot` 把 `pre_rendered` 换成 `deferred_frame: Option<CaptureFrame>`；预取命中的稳定分支只计算哈希、`beforeDiff` 和 settle 判定，把完整帧延后返回，`scale` 记 0。scope 汇合后先算 `itemsSig` 并调用 `reuse_matches`；命中 `unchanged` 直接返回空 JPEG，缩放和渲染一步不做。未命中且带有 `deferred_frame` 时在主线程补做 `resize_rgb`、`draw_numbered`、`encode_jpeg_in_place` 和 base64，并把 `scale`、`render` 加回 `worker` 保持原有指标语义；非预取路径不变。
- 验证：Rust 单测 67/67。同机双进程 ABBA（focus245 基线 vs focus246，`reuse` + `prefetchUia`，每段 10 次丢弃前 2 次，各 96 个样本）：静态前台轮 `dt` 均值 13.90→9.73ms，逐样本配对差中位 -5.16ms（候选胜 87/96），`worker` 10.97→6.22ms，`scale` 1.16→0.06ms；另一轮前台有动画、命中数 86/77，`dt` 中位 16.95→11.56ms，未变化样本均值 16.13→10.75ms。未变化帧省掉约 5ms，稳定超过 0.3ms 门禁。另做不带 `reuse` 的全渲染 ABBA（各 80 个样本）：`dt` 中位 19.69→19.36ms，配对差中位 -0.82ms，没有回归。
- 验证清单：`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,677,184 字节，SHA-256 `CC0DC721F8F2434AEF29524EA973886C676C04E726F3293E0EDDB6BE52DDA490`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus246`。
- 已知边界：只改 `numbered.rs`，未变化帧的收益依赖调用方传入匹配的 `reuse` 且屏幕像素与控件签名完全没变；画面变化的帧仍要完整缩放和渲染，总工作量不变。`test/native-host.test.mjs` 在原有预取快照断言后补了复用命中时 `jpeg` 为空、`scale`/`render` 为 0 的检查（前台动画导致未命中时自动跳过），没有新增测试计数。没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus245`（Phase 8 第四十一片：快照打包线程数收到 2 个，让主线程更早进入串行哈希——默认直接最快，不做速度/成本档位）：

- 先把 `copy_bgra_to_rgb_hashed` 的开销拆开实测（2880×1920）：整帧输出分配+零初始化仅 0.008ms；纯源行哈希（单线程串行 FNV）约 3.39ms；空 `thread::scope` 创建 8 个线程约 0.706ms；一次完整混合打包+哈希中位约 3.8–5.1ms（随系统负载波动）。结论是像素哈希的串行依赖才是下界，打包线程只需要跑赢主线程哈希，不需要 8 个线程一起抢启动和内存带宽。
- 第一个尝试（常驻 pack worker 池）按门禁撤回：同进程与旧 `std::thread::scope` 做 80 对交替基准，两次配对差中位分别为 -0.148ms 和 +0.142ms，胜出 46/70 与 29/70，未达到稳定省 0.3ms 的门槛，相关池代码与基准全部删除。顺带试过哈希 SSSE3 16 像素展开，配对差中位 +0.088ms（反慢），同样撤回。
- 最终保留：`native/openskyd/src/dxgi.rs` 的 `copy_bgra_to_rgb_hashed` 把打包工作线程数从 `worker_count()`（本机 8 个）收窄到 `threads.min(2)`，主线程仍然一边按行顺序读 BGRA 源行算哈希，小区域（`worker_count<=1`）继续走单线程顺序路径。同进程配对基准：2 线程对比 8 线程配对差中位 -0.647ms、均值 -0.692ms，胜出 52/70；对比 1 个打包线程中位 -0.789ms、胜出 64/70，说明 2 个刚好跑在串行哈希前面，再多只增加线程启动与争用。输出像素和两种哈希与旧路径逐字节一致。
- 验证：Rust 单测 67/67（既有 `hashed_bgra_copy_matches_reference_across_widths`、`hashed_bgra_copy_matches_separate_pack_and_hash` 覆盖多线程块与尾部）。同机双进程 ABBA 八区块交替（每段 26 次快照丢弃前 2 次预热，主屏 2880×1920，`crop:auto`、`maxEdge=1024`，各 96 样本）：第一轮 `capture` 均值 8.41→7.01ms、`worker` 10.53→8.83ms；第二轮 `capture` 7.85→7.74ms、`worker` 10.03→9.46ms（两轮均未启用预取，总耗时仍由并行 UIA 主导）。
- 验证清单：`npm run test:offline`（934/934）、`npm run test:all`（938/938）、smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,701,248 字节，SHA-256 `67F4B72A281433895426DEA050D3F2F48B9B33540FAB7B1DDC52079407CB3E74`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus245`。
- 已知边界：只改 `dxgi.rs` 的打包并行度，哈希算法、输出编码与 GDI 回退未变；像素哈希仍是单线程顺序执行，是快照抓屏+哈希段的硬下界；本轮收益集中在抓屏段，未做真机逐项验收，也没有 commit、tag 或 push。

构建 `focus244`（Phase 8 第四十片：快照打包与像素哈希并行分路，主线程直接哈希映射的 BGRA 源行——默认直接最快，不做速度/成本档位）：

- `native/openskyd/src/dxgi.rs` 的 `copy_bgra_to_rgb_hashed` 改为混合路径：工作线程按行块并行 `pack_row` 写 RGB，主线程同时按行顺序从映射的 BGRA 源行计算 FNV-1a 像素哈希（SSSE3 一次抽取 8 像素的 BGR 流，尾部与无 SSSE3 走标量），不再用通道按块回收，也不再在打包完成后重读整帧；小区域（`worker_count<=1`）保持单线程顺序打包+哈希。像素哈希与 `compute_hashes` 完全一致。
- 验证：新增 `hashed_bgra_copy_matches_reference_across_widths`（宽度 1/5/8/17/64/700/2136，包含非零 left/top、随机 alpha 与尾部字节，打包结果和两种哈希都与旧路径一致）。同进程 80 对交替基准两次：旧路径中位 3.876/3.500ms → 混合路径 3.002/2.763ms，配对差中位 -0.719/-0.966ms，混合路径胜出 65/80、69/80。同机双进程 ABBA 八区块交替（每段 26 次快照丢弃前 2 次预热，主屏 2880×1920，`crop:auto`、`maxEdge=1024`，各 96 样本）：`capture` 均值 9.44→8.79ms，`worker` 均值 11.30→11.09ms（另一轮各 48 样本为 `capture` 9.38→7.75ms、`worker` 11.38→9.71ms）；单次快照总耗时仍主要由并行 UIA 决定。
- 被门禁拦下并已撤回的方向：单线程融合打包+哈希在 200 轮高优先级配对基准里反而略慢（3.475→3.636ms，融合版胜出 71/200）；WIC JPEG 编码器替换现有 GDI+ 同速且字节更多（GDI+ 中位 2.16–2.26ms / 156,891 字节，WIC 2.23–2.41ms / 159,770 字节），均未采用，相关代码与基准已删除。
- 测试：Rust 单测 67/67。验证清单：`test/native-host.test.mjs`、`test/runtime.test.mjs`、`test/phase2-structure.test.mjs`、`test/review-fixes.test.mjs`、`test/fixes-regression.test.mjs`、`test/browser-cdp.test.mjs`、`test/hook.test.mjs`、`test/perf-pipeline.test.mjs` 与 `npm run test:offline`（934/934）、`npm run test:all`（938/938，首次瞬时失败重跑通过）全部通过；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,701,248 字节，SHA-256 `0E6645018A96A848A3351C8C95CFE66FFE32188C43A633066CA61840E15B17E7`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus244`。
- 已知边界：只改 `dxgi.rs`，输出编码和 GDI 回退未变；混合路径只在多线程区域生效，小窗口仍走原单线程顺序路径；总耗时瓶颈仍在 UIA，本轮收益集中在抓屏+哈希段；没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus243`（Phase 8 第三十九片：DXGI 抓屏只拷贝目标裁剪区域并复用已有暂存帧——默认直接最快，不做速度/成本档位）：

- `native/openskyd/src/dxgi.rs` 的 DXGI 抓屏不再把整块显示器（主屏 2880×1920）`CopyResource` 到整屏 staging，而是用 `CopySubresourceRegion` 配合 `D3D11_BOX` 只拷贝需要的前台窗口裁剪矩形（快照通常 2136×1599，省掉约 38% 的拷贝与映射数据量）。`crop_box` 负责边界校验并输出带显示器局部偏移的子矩形，单测覆盖越界拒绝与偏移保持。
- staging 纹理改为只增不缩：布局按见过的最大裁剪尺寸建一次，之后小窗口/缩放请求直接复用同一纹理；同时记录最近一次拷贝到 staging 的区域（`staging_rect`）。有新桌面帧时只把本次裁剪拷到 staging 左上角；没有新帧但请求区域落在上次已拷贝区域内时（例如快照后对窗口局部 `zoom`，或静止屏幕下尺寸来回切换），直接从缓存子区域按偏移读取，不再依赖等待新帧。请求超出缓存区域且无新帧时仍返回无帧，由上层回退 GDI。
- 验证：候选与 `focus242` 基线对同一桌面矩形 `capture` 输出 PNG 逐字节哈希一致（`[0,0,64,64]`、`[100,100,64,64]`、`[2800,1800,64,64]`、`[500,300,300,200]` 均相同）。同机双进程 ABBA 八区块交替，每段 8 次快照丢弃前 2 次预热，聚焦源各 96 个样本（主屏 2880×1920，`crop:auto`、`maxEdge=1024` 编号快照，全部预取命中）：`capture` 均值 6.65→5.96ms，`worker` 均值 11.77→10.99ms，按区块配对差 `capture` -0.69ms、`worker` -0.78ms。
- 测试：新增 `crop_box_validates_bounds_and_preserves_offsets`。Rust 单测 66/66。
- 验证清单：`test/native-host.test.mjs`、`test/runtime.test.mjs`、`test/phase2-structure.test.mjs`、`test/review-fixes.test.mjs`、`test/fixes-regression.test.mjs`、`test/browser-cdp.test.mjs`、`test/hook.test.mjs`、`test/perf-pipeline.test.mjs` 与 `npm run test:offline`、`npm run test:all` 全部通过；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,701,248 字节，SHA-256 `EE54A6A95D02CB011C5A21FDF90382D15A3B7447A0B515DBFB77654EE70481F0`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus243`。
- 已知边界：只改 `dxgi.rs`，GDI 回退路径与输出编码未变；`zoom`/小区域与快照交替复用同一较大 staging，未变化帧的构图缓存命中率仍取决于实际桌面是否刷新，没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus242`（Phase 8 第三十八片：查清 `prefetchUia` 直连探针未命中的原因，并把缩放后的 RGB→BGR 改成原地转换——默认直接最快，不做速度/成本档位）：

- 先核对了上一轮留下的 `prefetchUia` 谜团：直连 `prefetchUia` 后紧跟 `settleCheck:true, usePrefetch:true` 的 `snap` 会返回 `uiaPrefetched:false`，原因是探针没有先调用 `markSample` 建立基线，`diff_capture_settle` 拿不到 settle 样本，预取结果被有意丢弃并重新扫了一遍 UIA，并不是参数或回归问题。按实时链路顺序补上 `markSample → prefetchUia → snap` 后实测 `uiaPrefetched:true`、`uia:0`，预取命中路径正常。排查用的临时日志已撤掉，本轮未改 `numbered.rs` 的预取匹配逻辑。
- 原生层：`native/openskyd/src/capture.rs` 新增 `encode_jpeg_in_place`。当输出宽度满足 `width * 3` 是 4 的倍数（行步长正好等于行字节数，1024 宽的常见横屏快照都命中）且缓冲长度正好匹配时，直接对缩放后的 RGB 缓冲逐行做原地 RGB→BGR 交换（SSSE3 4 像素一组洗牌，尾部标量处理，非 SSSE3 回退标量），再交给 `encode_jpeg_gdiplus_bgr` 编码，省掉 GDI+ 24bpp 输出前那遍整帧 BGR 拷贝和缓冲池租用；宽度不是 4 的倍数、尺寸非法或长度不符时继续走原来的 `encode_jpeg` 拷贝路径。GDI+ 编码失败时会把原地缓冲交换回 RGB，再走原 jpeg-encoder 回退，语义不变。`numbered.rs` 的两处编号渲染编码都改调这个入口。
- 测试：新增 `rgb_row_to_bgr_in_place_matches_scalar`（宽度 1–1024 的多组尾部/整行对比）和 `encode_jpeg_in_place_matches_copy_path`（宽度 4、12、10、1024，覆盖原地路径与回退路径，JPEG 输出逐字节与旧拷贝路径一致）。Rust 单测 65/65。
- 验证：同机双进程 ABBA 四区块交替，每段 8 次快照丢弃前 2 次预热，聚焦源各自 48 个样本（focus241 基线 vs focus242，主屏 2880×1920，`maxEdge=1024` 编号快照，全部预取命中）：渲染段 `render` 均值 2.92→2.23ms，`worker` 均值 15.25→13.50ms。
- 验证清单：`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 65/65；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,709,440 字节，SHA-256 `D3701786D719FA5654787646B4543E26A9FF502A87F4F45AB6D5A2131B8195A2`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus242`。
- 已知边界：原地路径只在输出宽度为 4 的倍数时启用，竖屏或非 4 倍数宽度仍走拷贝路径，收益与宽度相关；JPEG 质量、编码器和输出格式未变；没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus241`（Phase 8 第三十七片：`box_downscale` 常见 2×/3× 缩放的内联特化——默认直接最快，不做速度/成本档位）：

- 起点：上一片结束后 `worker` 约 10ms，其中 `scale` 约 1.5–2ms；`BoxJob::process_chunk` 的通用循环每个输出像素都在算 `c = x_span*y_span` 和一次 64 位除法求倒数，还要逐字节读 9 个分量，常见缩放（2136×1599→1024×766、2880×1920→1024×683）的 x/y 跨度几乎全是 2 或 3。
- 原生层：`native/openskyd/src/capture.rs` 新增 `rgb_sum_span`（1/2/3 像素用未对齐 `u16`/`u32` 读取拆出 RGB 分量，其他跨度回退标量循环）、`sum_fixed_rows::<Y>` 和 `box_row_fixed_y::<Y>`；输出行 `y_span` 为 2 或 3 时直接走编译期常量除数的特化分支（`/(2Y)`、`/(3Y)`、`/Y` 变成移位或常量乘法），避开逐像素 64 位除法；其余 y 跨度或 x 跨度大于 3 的情况继续走原来的 `box_pixel_generic`，`box_div_exact` 和舍入语义未变。`ResizePool`、线程切分和调用接口都没改。
- 测试：`box_downscale_matches_reference_and_div_exact` 的尺寸表增加 `(900,600 → 300,200)` 和 `(901,600 → 300,200)`，覆盖 3×2 与 3×3 特化分支；原有 640×480→320×240、513×401→257×199、17×9→5×4（x_span>3 回退）等用例继续逐字节比对参考实现。Rust 单测 63/63。
- 验证：同机双进程逐对交替 40 对（focus240 基线 vs focus241，主屏 2880×1920，`maxEdge=1024` 编号快照）：缩放段 `scale` 均值 2.08→1.05ms、中位 2→1ms，逐对平均差 -1.02ms；`worker` 均值 9.70→8.47ms、中位 10→8ms，逐对平均差 -1.23ms；端到端 `ms` 均值 25.53→25.57ms（这轮未走预取、UIA 与调度噪声占主导，单看 `worker`/`scale` 更稳定）。
- 验证清单：`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 63/63；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,707,904 字节，SHA-256 `17A0F4735AF75FD31B42743F8E4EF84E1090CC6310D38DB6627C87A85A641B8A`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus241`。
- 已知边界：特化只覆盖 `y_span` 为 2/3 且 `x_span` 为 1/2/3 的常见下采样；4× 以上或 `x_span > 3` 走通用回退，性能与上一片持平；舍入结果与参考实现严格一致；没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus240`（Phase 8 第三十六片：先验证并撤回缩放融合，改为加速渲染阶段的 RGB→BGR 转换与 GDI+ 编码缓冲——默认直接最快，不做速度/成本档位）：

- 先试了上一轮建议的“缩放并入抓屏拷贝流水线”：给 `BoxJob` 加输出行基址、让 DXGI 每个拷贝 worker 打包完自己的源行后直接对刚写好的 RGB 行做盒式缩放，再由主线程按块顺序做像素哈希。Rust 验证和逐像素一致性测试都通过，但同机 ABBA 四区块各 16 轮实测 `worker` 均值仅 10.84→10.72ms（`scale` 约 2ms 消失的同时 `capture` 从约 8.4ms 涨到约 10.7ms），没有达到 1.5–2ms 的收益门槛，按约定整体撤回，只保留源码原状；这段历史没有进入最终构建。
- 最终落地的改动在 `native/openskyd/src/capture.rs` 的渲染编码路径：把 `encode_jpeg_gdiplus` 和 PNG 输出共用的逐像素 RGB→BGR 标量循环换成 SSSE3 行转换（4 像素一组洗牌，宽度不足 6 的尾部或非 SSSE3 CPU 自动回退标量，安全留出加载余量不越界）；同时给 JPEG 的 GDI+ 24bpp 输出缓冲加了一个最多 4 块、按长度匹配的复用池（`BgrLease` 持有并在离开作用域时归还，错误返回也会归还），避免每次快照都重新分配并清零约 2MB 的 BGR 缓冲。缓冲池只影响 JPEG 编码路径，PNG 仍走原来的逐次分配。
- 测试：新增 `rgb_to_bgr_rows_match_scalar_across_widths_and_padding`，覆盖宽度 1、2、3、4、5、6、7、8、17、63、64、1024 以及行尾 4 字节对齐填充，逐行对比标量参考；既有 JPEG 编码/解码往返和 numbered 快照测试继续通过。Rust 单测 63/63。
- 验证：同机双进程逐对交替 36 对（focus239 基线 vs focus240，主屏 2880×1920，`maxEdge=1024` 编号快照）：渲染段 `render` 均值 3.03→2.08ms、中位 3→2ms，逐对平均差 -0.94ms；端到端 `ms` 均值 24.17→23.58ms，逐对平均差 -0.6ms（总耗时里 UIA 与调度噪声占比更高，单看渲染段更稳定）。
- 验证清单：`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 63/63；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,706,368 字节，SHA-256 `669A23DC6842BC23318157DEC6835FD447A8215EFD20CD197770B2DC7DA93903`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus240`。
- 已知边界：本轮没有改变 JPEG 质量、编码器或输出格式，GDI+ 内部的哈希/熵编码仍是渲染端的大头；非 SSSE3 环境回退标量转换，没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus239`（Phase 8 第三十五片：DXGI 抓屏拷贝的同时计算全帧哈希，省掉一遍 16.6MB 全帧读取——默认直接最快，不做速度/成本档位）：

- 起点：主屏实时快照里，`capture` 的 BGRA→RGB 并行拷贝之后，`compute_hashes` 还会把整张 2880×1920 的 RGB 帧从头扫一遍（`hashCompute` 约 2–3ms），随后缩放又读一遍；抓屏拷贝时 8 个 worker 已经按行分块写出 RGB，但出线程后这些块只用于后续读取，哈希仍要等整帧完成再单独扫。
- 原生层：`native/openskyd/src/capture.rs` 把 `PixelHasher` 和 `visual_hash` 从 `numbered.rs` 移到抓屏侧，`PixelHasher` 保留原来的 24 字节三字折叠和行序；新增 `capture_rect_hashed`，DXGI 路径调用新的 `try_capture_full_hashed`。`dxgi.rs` 的 `copy_bgra_to_rgb_hashed` 让拷贝 worker 每完成一个行块就通过 channel 把块号交给调用线程，调用线程按行序立刻对该块做 `PixelHasher::update_row`，使原本顺序依赖的全帧哈希和并行拷贝重叠；worker 计数为 1 时直接打包一行哈希一行。哈希结果与旧的分步 `compute_hashes` 逐字节一致。`settle` 复用的 adopted 帧和 GDI 回退仍走原来的单独哈希路径，没有改动语义。
- 测试：新增 `hashed_bgra_copy_matches_separate_pack_and_hash`，在 64×48（单线程）和 700×401（8 线程分块、含带偏移的 pitch 和奇数宽度）下比较合并路径与 `copy_bgra_to_rgb` + `compute_hashes` 的像素和哈希，均一致；原有 `optimized_hashes_match_the_row_staged_reference_for_odd_widths` 参考实现比对继续通过。Rust 单测 62/62。
- 验证：同机实时 ABBA 四区块各 16 轮（focus238 基线 vs focus239，主屏 2880×1920，`maxEdge=1024` 编号快照，双进程交替）：旧版 `worker` 中位 11ms / 均值 11.84ms，新版 9.5ms / 9.56ms；`hashCompute` 均值 2.5→0ms，`capture` 均值 5.72→7.19ms（哈希已并入抓屏段）；端到端 `ms` 中位 28.75→26.15ms、均值 29.91→26.97ms。主屏仍走 DXGI，哈希格式未变。
- 验证清单：`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 62/62；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,700,736 字节，SHA-256 `5E567AAD8D5986972DFFC3791A432BC751D4B11F9A703D505BF5804297A7AF18`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus239`。
- 已知边界：本轮只合并 DXGI 全帧抓屏路径的像素哈希；`reuseSample` 接管的 settle 帧、GDI 回退和 `zoom` 等路径不受影响也不受益；`visual_hash` 仍在拷贝结束后单独做一次稀疏网格采样（成本很小）；没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus238`（Phase 8 第三十四片：DXGI 抓屏从主屏扩展到所有显示器——默认直接最快，不做速度/成本档位）：

- 先否掉了原计划的全屏帧缓存：临时在 `try_capture_full` 统计实时链路 6 轮迭代的 DXGI 帧序号，共发生 12 次全屏取帧，序号从 1 走到 11，只有 1 次连续重复（约 8%），桌面上 DSH 自身有持续动画，缓存命中率太低；因此没把全屏缓存写进正式代码，临时计数已删除。
- 原生层：`native/openskyd/src/dxgi.rs` 改用 `CreateDXGIFactory1` 枚举所有适配器和输出，按显示器矩形精确匹配目标输出并用对应适配器创建 D3D11 设备；`SLOTS` 从单个主屏槽位改成按显示器缓存的槽位列表，每个显示器独立维护 duplication、staging 纹理和 100ms 失败重试冷却。`monitor_for_rect` 计算目标矩形所属的显示器和相对该显示器左上角的局部偏移，`try_capture_full` / `try_capture_scaled` 都把局部偏移传给像素打包和缩放；不再限定主屏坐标必须从 `(0,0)` 开始，副屏、负坐标显示器以及跨适配器输出都有机会走 DXGI，找不到匹配输出或初始化/映射失败仍回退 GDI。
- 测试：新增 `monitor_matching_uses_local_offsets_and_rejects_outside_rects`，用合成的左副屏 `(-1280,0)` 和右副屏 `(1920,0)` 覆盖局部偏移计算、跨屏矩形拒绝、过小显示器拒绝和主屏匹配；Rust 单测 61/61。
- 验证：主屏实时 ABBA 四区块各 12 轮确认仍走 DXGI 且无回退（`capture` 中位 9→9ms，`worker` 28→26ms，`rawCall` 35.29→34.54ms，`run` 36.64→35.56ms；绝对值高于早期轮次是因为本机当时负载偏高，只对比同轮 A/B）。本机只有一块 2880×1920 显示器，副屏 DXGI 路径无法在当前环境真机验证，只验证了纯映射逻辑和主屏同一套输出枚举/设备创建/槽位代码；`test/native-host.test.mjs` 16/16（补齐前景窗口句柄为 0 时跳过 pid/title 对比的断言保护，避免前一个记事本用例关闭窗口后偶发失败）；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 61/61；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,677,184 字节，SHA-256 `F21A78811510E781B039657C0C6B919F806D1D2D276EB13AB2EEA820EABB79EA`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus238`。
- 已知边界：副屏 DXGI 实机路径尚未在双屏环境验收；多显示器槽位不会主动清理已断开显示器的旧 grabber（仅保持少量 GPU 对象，重连同矩形会复用或失败后重建）；显示器少于 64 像素时禁用 DXGI；本轮只做只读微基准、实时 ABBA 和离线/集成验证，没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus237`（Phase 8 第三十三片：把 GDI 抓屏回退路径的 DC/DIB 缓存起来，并接上 DXGI 的并行 SIMD 像素转换——默认直接最快，不做速度/成本档位）：

- 起点与实测：先给 DXGI 抓屏加临时分段计时，确认主屏 12/12 次命中 DXGI，主路径耗时构成约为 `acquire` 0.3–2.9ms、`map` 4.5–5.5ms、`copy` 3–11ms（8 线程 `pack_row`），GDI 只用于副屏和 DXGI 失败回退。但实测 focus236 的 GDI 全屏回退需要 114ms：其中 `BitBlt` 约 77–80ms，剩下约 30ms 是每次新建/销毁 22MB DIB 和标量逐像素转换的开销。GDI 回退虽然不在主屏热路径，却是多屏或 DXGI 不可用时的严重卡顿点，本片先修这一块。
- 原生层：`native/openskyd/src/capture.rs` 抽出 `capture_rect_gdi`，用全局 `Mutex<Option<GdiSurface>>` 缓存 `CreateCompatibleDC` 和 `CreateDIBSection` 生成的 top-down 32bpp 表面，按矩形尺寸复用，尺寸变化才重建；`GdiSurface` 的 `Drop` 负责恢复旧位图并释放 GDI 对象。像素转换不再手写标量循环，改为调用 `dxgi.rs` 的 `copy_bgra_to_rgb`（与 DXGI 路径共享 SSSE3/标量 `pack_row` 和 8 线程按行分块），避免重复维护两套 BGRA→RGB 转换逻辑。DXGI 主路径的调用顺序和判定逻辑未变。
- 测试：新增 `gdi_capture_reuses_surface_and_resizes_rects` 回归，依次验证 64×48 复用、32×24 重建和恢复 64×48；通过真实宿主 RPC 以超出 DXGI 范围的矩形走 GDI 抓屏并确认 PNG 写出。Rust 单测 60/60。
- 验证：同机 release 基准（2880×1920 全屏 GDI，12 轮）：focus236 中位 114.00ms，focus237 中位 85.36ms（`BitBlt` 仍占 77–80ms，像素转换降到 4–7ms）。主屏实时 ABBA 四区块各 12 轮、24 对样本确认无回退：旧版 `worker` 中位 28ms、`rawCall` 36.47ms、`run` 37.53ms；新版 `worker` 27ms、`rawCall` 34.6ms、`run` 35.23ms（主路径无改动，差异在本机负载噪声范围内；该轮系统整体偏忙所以绝对值高于 focus236 那轮，不能横比）。`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 60/60；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,667,968 字节，SHA-256 `1BEB1663E173752C4B7C4217A8A082999A159ABB840AC515641AB23AA83F9025`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus237`。
- 已知边界：GDI 回退仍受 `BitBlt` 本身约 80ms 的固定成本限制，缓存 DIB 和 SIMD 转换只省掉其余约 30ms，不能把 GDI 变成快路径；真正要在副屏也达到主屏速度，需要把 DXGI 捕获扩展到副屏或按显示器重建 duplication 输出。GDI 表面在进程退出时由系统回收，不做显式全局析构；本轮只做只读微基准、实时 ABBA 和离线/集成验证，没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus236`（Phase 8 第三十二片：加常驻缩放线程池，去掉每张快照创建/回收 8 个线程的固定开销——默认直接最快，不做速度/成本档位）：

- 起点：focus235 把 `box_downscale` 内层计算压到约 3ms 之后，剩下的固定成本就是每轮缩放都通过 `std::thread::scope` 现场创建并回收最多 8 个线程。实测单线程缩放约 9ms、8 线程约 3ms，线程创建/回收和唤醒在每次快照里占掉约 1–2ms，静态页面反复更新时这笔账会一直付。
- 原生层：`native/openskyd/src/capture.rs` 把 `box_downscale` 的行块计算抽成 `BoxJob::process_chunk`，新增全局常驻 `ResizePool`（`OnceLock` 懒初始化，最多 8 个工作线程，按 `available_parallelism()/2` 取 2–8 并封顶 8）。每次缩放只提交一个 `BoxJob`，按块索引静态分给常驻线程，完成后由最后一个线程通知等待方；多个并发调用通过 `gate` 互斥排队，不改变单请求顺序执行时的行为。线程池不可用时回退到原来的 `std::thread::scope` 路径；小图（`sw * sh < 262144` 或只剩 1 个块）仍走调用线程直接计算，不唤醒线程池。
- 测试：新增 `box_downscale` 在 640×480 和 513×401 等会走池路径的尺寸上与标量参考逐字节比对，以及两个线程并发调用缩放和后续复用的回归；Rust 单测 59/59。
- 验证：同机发布版微基准（2880×1920→1024×683，新旧路径交替 16 轮）：旧路径每次 `std::thread::scope` 创建线程中位 4.32ms，线程池路径中位 3.37ms，每轮输出逐字节一致。实时链路 ABBA 四区块各 12 轮、24 对样本：旧版 `workerP50` 21ms、`rawCallP50` 26.15ms、`runP50` 26.81ms、`scale` 中位 3ms；新版 `workerP50` 17.5ms、`rawCallP50` 22.13ms、`runP50` 22.99ms、`scale` 中位 2.5ms（实时仍受屏幕刷新和系统负载影响，趋势以微基准和 worker 总时长为主）。`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 59/59；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,665,920 字节，SHA-256 `3D771841ED522908A7EEB4C386214C2FDC334FC76467AC37B2CA005ADD60A122`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus236`。
- 已知边界：线程池只在进程内常驻，进程退出时由系统回收，不做优雅 shutdown；池按最大线程数建一次，任务少时仍会唤醒全部常驻线程；`box_downscale` 的源长度断言和 `box_div_exact` 语义未变；本轮只做只读微基准、实时 ABBA 和离线/集成验证，没有真机逐项验收，也没有 commit、tag 或 push。

构建 `focus235`（Phase 8 第三十一片：重写 `box_downscale` 内层累加与除法，压掉缩放阶段多余的索引检查和整数除法——默认直接最快，不做速度/成本档位）：

- 起点：focus234 之后 capture 已从 8ms 降到 6ms，剩余 worker 里最稳定的大头就是 `scale`：2880×1920 降到 1024×683、8 线程并行仍要 5ms 左右，个别样本会因为线程调度冲到 7–19ms。内层代码两处明显浪费：每个输出像素对每个源行重复算 `row = sy * sw * 3`，内层 `src[i]` 每读一个字节都做边界检查；最后三个通道各做一次 u32 除法，700k 输出像素就是 210 万次除法。
- 原生层：`native/openskyd/src/capture.rs` 给 `box_downscale` 加了源长度断言，改用裸指针按行步进，去掉 x 循环的边界检查；按常见的 `x_span` 1/2/3 展开成 1、2、3 个像素的手写累加，其他比例走通用循环。`count` 改成 `x_span * y_span` 一次算好，新增 `box_div_exact` 用 32 位定点倒数乘法加一次校正替代除法，三个通道共用同一个倒数和除数。线程数策略、分块方式和最终取整结果都保持不变，输出逐字节一致。
- 验证：同一台机器上对 2880×1920→1024×683 做 12 轮新旧交替的发布版微基准，旧实现中位 5.18ms、新实现 3.16ms，约快 39%，每轮输出逐字节比对一致。实时链路再按 ABBA 四区块各 12 轮、24 对样本：旧版 `workerP50` 21.5ms、`rawCallP50` 26.81ms、`runP50` 27.93ms、`scale` p25/p50 4/5ms；新版 `workerP50` 19ms、`rawCallP50` 24.18ms、`runP50` 24.99ms、`scale` p25/p50 3/5ms（实时 `scale` 取整数毫秒且里包含每轮 8 个线程的创建和回收，调度噪声较大，稳定收益要看微基准和 worker 总时长）。`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 58/58（新增缩放结果逐字节等价与定点除法边界测试）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,657,216 字节，SHA-256 `78B77353D4B7A9F7EB9A851DFD29B1E22EDBCDBF151B1FDE54E59FE3F78D9710`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus235`。
- 已知边界：本轮只改 GDI 回退/缩放路径的 `box_downscale`，DXGI 直采的 `box_scale_bgra`、`pack_row` 和双线性放大都未动；`box_downscale` 现在要求源缓冲区长度严格等于 `sw * sh * 3`；每次缩放仍会创建和回收最多 8 个线程，这部分固定开销留给下一片；本轮没有真机逐项验收，也没有提交、打 tag 或推送。

构建 `focus234`（Phase 8 第三十片：用 SSSE3 加速 DXGI 抓帧的 BGRA→RGB 行打包，缩短快照 capture 阶段——默认直接最快，不做速度/成本档位）：

- 起点：按 focus233 的结论继续拆 `rawCall` 与 `worker` 之间的约 5.8ms 间隙。原生宿主侧拆出：`response_for_line` 外层构建约 0.5ms，`snap_json` worker 之后的 JSON 组装不到 1ms，`writeln!` 序列化加 stdout 写入仅约 0.2ms；剩余主要是管道 IPC 唤醒、worker join/整数毫秒截断和 Node 侧少量映射。也就是说快照回传已经压不出明显空间，真正的大头仍在 capture worker 内：capture 6–9ms、scale 4–5ms、settle 约 1ms、render/hash 并行 3–5ms。顺手把 `settle` 耗时记进 `timings`，以后不用再靠差值估算。
- 原生层：`native/openskyd/src/dxgi.rs` 的 `pack_row` 原来是逐像素 4 读 3 写标量循环，现改为运行时检测 `ssse3` 后走 `pack_row_ssse3`：一次载入 4 个 BGRA 像素（16 字节），用 `_mm_shuffle_epi8` 重排成 12 字节 RGB，再用 8 字节 + 4 字节非对齐写落到目标行；不足 4 像素的尾部继续标量处理，CPU 不支持 SSSE3 或非 x86_64 时走原 `pack_row_scalar`。新增 Rust 单测覆盖宽度 1 到 75 的尾部对齐并与标量结果逐字节比对。
- 验证：同一前台窗口、标量基线二进制与 SSSE3 新二进制按 ABBA 四个区块各 12 轮、共 24 对样本：旧版 `rawCallP50` 28.62ms、`rawCallP75` 32.6ms、`runP50` 29.66ms、`runP75` 33.8ms、`workerP50` 22.5ms、`captureP50` 8ms；新版 `rawCallP50` 25.59ms、`rawCallP75` 28.22ms、`runP50` 26.22ms、`runP75` 28.84ms、`workerP50` 20ms、`captureP50` 6ms。`test/native-host.test.mjs` 16/16；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 57/57；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,657,728 字节，SHA-256 `09B93A39B6235D67A4F031639CFC4290F68F82FC847D5FF3BCA7D56C355C05A9`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus234`。
- 已知边界：SSSE3 只改变 BGRA→RGB 打包实现，不改变像素值；缩放、哈希、settle 对比、编号渲染和 JPEG 编码流程本轮未动；旧 CPU 自动回退标量路径；本轮只做只读 A/B 和离线/集成验证，没有真机逐项验收。

构建 `focus233`（Phase 8 第二十九片：预取命中时把编号渲染与全帧哈希并行，缩掉快照尾部串行渲染——默认直接最快，不做速度/成本档位）：

- 起点：先按 focus232 的建议拆分预取命中后的剩余耗时，实测 `runP50` 里宿主内部计算占大头：`rawCall` 约 28.6ms，其中 capture worker 约 18.5ms（capture 约 7.5ms、hash 约 13ms 含采集、scale 约 4.5ms）、主线程渲染约 3.5–4ms，剩余 RPC、JSON/base64 和 Node 侧绑定只有约 4–5ms。结论是瓶颈不在回传序列化，而在 worker 结束后主线程串行做 `draw_numbered` + JPEG 编码这段。
- 原生层：`native/openskyd/src/numbered.rs` 把编号徽章绘制需要的几何字段抽成 `Badge { id, x, y, w, h }` 和 `badges_of`，`draw_numbered` 改吃 `&[Badge]` 不再依赖带 COM 元素的 `UiaItem`。`snap_json` 在预取命中且 `settleDiff` 稳定时，capture worker 抓帧并完成缩放后启动一个 render 线程执行 `draw_numbered`、`encode_jpeg` 和 base64 编码，同时 worker 线程计算整帧哈希和 beforeDiff；两边汇合后 `CapturedSnapshot.pre_rendered` 直接带回成品 JPEG，主线程不再重做渲染。原型曾让 hash 与 resize 同时起跑，实测 resize 在内存带宽竞争下从约 4.5ms 涨到 7–13ms、净收益被吃掉，所以最终改为先缩放、再让 render 与 hash 并行。
- 回退路径：非预取、预取元数据不匹配、`settleDiff` 不稳定或超时的情况维持原流程：capture worker 返回 `scaled_rgb`，主线程按最终控件列表渲染；PowerShell host 不变。`timings.worker` 在预渲染路径包含 render 线程总耗时，`timings.render` 记录 render 线程内绘制与编码耗时。
- 验证：同一前台窗口、focus232 旧二进制与 focus233 新二进制交替 16 轮 A/B：旧版 `runP50` 28.8ms、`runP75` 35.4ms、`totalP50` 129.0ms，新版 `runP50` 26.9ms、`runP75` 29.5ms、`totalP50` 126.9ms，配对单轮差值中位 -2.5ms，16/16 命中预取；代价是 `workerP50` 从 18.5ms（不含主线程 render 4ms）变为 20.5ms（已包含预渲染线程），`renderP50` 约 5ms 计入 worker 总时长。`test/native-host.test.mjs` 16/16，新增断言确认预取稳定快照返回有效 JPEG 且控件数量与预取结果一致；`test/runtime.test.mjs` 83/83；`test/phase2-structure.test.mjs` 97/97；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 56/56；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,652,096 字节，SHA-256 `4083B8B224F7BF2957A048D3DA3D754A48B700C8D900E6E8F5DB12203A85CBD7`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus233`。
- 已知边界：预渲染只走原生宿主且必须命中预取并通过 `settleDiff` 稳定校验；不稳定快照会在主线程丢弃预取并重扫 UIA 后重新渲染，不会复用旧徽章图；预渲染路径的 JPEG 编码在 capture worker 的 render 线程里调用 GDI+，纯 Rust 回退编码仍保留；每张稳定预取快照多起一个 render 线程（线程池外的一次性线程）；本轮只有只读 A/B 测量和离线/集成验证，没有真机逐项验收。

构建 `focus232`（Phase 8 第二十八片：在 settle 等待窗口内提前扫描 UIA，稳定快照直接复用——默认直接最快，不做速度/成本档位）：

- 起点：只读 `test/bench-phases.mjs` 显示编号快照的 `hostUiaMs` p50 约 21–22ms，而 `hostCaptureMs` 约 6ms、capture worker 约 12ms，UIA 扫描是编号快照的关键路径；同时完整 live 批次在 settle 期间有约 90ms 固定等待，宿主的 UIA 扫描原本要等到等待结束后才和抓帧一起开始。浏览器等 UIA 较慢的窗口上，单次编号快照的 UIA 耗时还会出现 70–330ms 的长尾，直接压在整个快照上。
- 运行时：`runtime/live-settle-diff.js` 在取完 settle 基线后、剩余等待之前调用原生 `driver.prefetchUia({ monitor, crop })`；宿主扫描期间 JS 继续等待到最短 settle 时间，扫描耗时小于等待时会完全藏进等待窗口，扫描更慢时也只多花超出部分，不会再在等待结束后叠加一次完整 UIA 扫描。`runtime/driver-input.js` 新增 `prefetchUia`，仅 `hostKind === 'rust'` 时启用；PowerShell host 保持原路径。
- 原生层：`native/openskyd/src/main.rs` 新增 `prefetchUia` 动作；`native/openskyd/src/numbered.rs` 的 `prefetch_uia_action` 按与 `snap` 相同的 `snapshot_plan` 解析前台窗口、裁剪和监控器，立即扫描编号 UIA 项并存入主线程 thread-local 槽位，记录 hwnd、pid、标题、窗口矩形、截图矩形与时间戳。`snap` 请求带 `usePrefetch: true` 时只接受 hwnd、pid、标题、窗口矩形、截图矩形全部匹配且 2 秒内的预取结果；等 capture worker 返回 `settleDiff` 后，只有像素对比稳定（`settle_diff_stable`）才复用预取项，矩形不一致、前台变化、不稳定或超时都会丢弃预取并在主线程重新扫描，不会把动画中途的控件列表带进快照。`settle_limit` 与 `settle_diff_stable` 抽到 `focus_state.rs`，原生稳定性判断和快照复用判断共用同一阈值。快照 timings 增加布尔值 `uiaPrefetched` 标记是否复用了预取结果。
- 运行时透传：`runtime/live-frames-capture-state.js`、`runtime/live-frames-capture.js`、`runtime/driver-capture-snap.js` 打通 `usePrefetch` 请求字段；`snapshotWithSettle` 只在第一张带 `settleCheck` 的快照上发送 `usePrefetch: true`，不稳定重试的下一张自动退回普通快照，预取结果最多消费一次。
- 验证：只读 `bench-phases` 测得编号快照 p50 31.9ms（hostUia 21ms、capture 6ms、worker 12ms）；同一前台窗口交替 12 轮 A/B：关闭预取时 `runP50` 34.8ms、`totalP50` 130.6ms，开启预取时 `runP50` 29.0ms、`totalP50` 123.7ms，12/12 命中预取，关闭预取的样本里有一次 215.8ms 的 UIA 长尾，开启后该轮最大 40.2ms。`test/runtime.test.mjs` 新增预取调用、仅首张使用和预取失败回退回归（83/83）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16（原生真实桌面验证 `prefetchUia` 后稳定快照的 `timings.uiaPrefetched === true`）；`test/review-fixes.test.mjs` 110/110；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 934/934；Rust 单测 56/56；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,632,128 字节，SHA-256 `0A36BF811FB53A538C5A68064BBDDEDC987C0D916E44CB97242FCFE9D938DCDD`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus232`。
- 已知边界：UIA 预取只在原生宿主启用，PowerShell 宿主以及 `prefetchUia` 调用失败时自动回退原来的“等待后抓帧并扫描”路径；预取接受条件是截图矩形、前台 hwnd/pid/标题/窗口矩形一致且 `settleDiff` 稳定，因此依赖“像素稳定 0.15% 阈值内时 UIA 结构也稳定”的假设，若界面在视觉变化低于阈值的情况下发生不可见 UIA 状态变化，可能短暂复用旧项（下一次不稳定或元数据变化会触发重扫）；本轮只做了只读 A/B 测量和离线/集成验证，没有做真机逐项验收。

构建 `focus231`（Phase 8 第二十七片：把 settle 的最终稳定性确认并入编号快照——默认直接最快，不做速度/成本档位）：

- 起点：每个完整 live 批次在 settle 等待结束后，仍要先单独调用一次 `driver.diffMark()`（抓屏加 RPC，focus228 同机只读基准 p50 约 8.7ms）确认画面稳定，然后才取编号快照。编号快照本身也要抓一张全分辨率帧，两张帧离得很近，却分两次抓屏、两次 RPC。
- 运行时：`runtime/live-settle-diff.js` 新增 `deferToleranceSettle`，先取容差 settle 基线并等到最短 settle 时间，返回带 `run(host, args)` 的延迟状态；`runtime/live-hints-settle.js` 的 `waitScreenSettled` 支持 `deferFinal: true` 并返回该状态；`runtime/live-call-start-batch.js` 把 settle 状态传给 `refreshCallSnapshot`；`runtime/live-call-start-refresh.js` 优先调用 `settle.run(host, snapArgs)`。编号快照请求带 `settleCheck: true`，宿主在 capture worker 里用快照帧与当前 mark（settle 基线，不是 before 槽）做整屏像素对比并返回 `settleDiff`；稳定则当前快照直接作为最终帧，不再额外抓屏；不稳定且未到 `maxMs` 时宿主顺手把当前快照帧发布为新的当前 mark（不碰 before 槽），JS 等待约 30ms 后重取快照，下一张即做帧间对比；超时则接受当前帧。
- 原生层：`native/openskyd/src/focus_state.rs` 新增 `settle_diff_and_advance` 与 `diff_capture_settle`，按 `max(400, floor(total * 0.0015))` 阈值判断，只在 unstable 时用快照帧替换当前 `store.frame` 并保留 `store.before`；`native/openskyd/src/numbered.rs` 解析 `settleCheck` 并在 capture worker 里挂出 `settleDiff`；Rust 单测新增 `settle_diff_advances_current_mark_only_when_unstable_and_keeps_before`。
- PowerShell host：`scripts/win-host.ps1` 新增 `PublishMarkFrame`、`SettleDiffFrame`、`SnapPendingSettleDiff`，`SnapStart`/`SnapAdoptSample` 末尾增加 `settleCheck` 参数并在 worker 里计算、发布结果；`scripts/host/rpc.ps1` 的 `snap` 解析 `settleCheck` 并输出 `settleDiff`。
- 运行时透传：`runtime/driver-capture-snap.js`、`runtime/live-frames-capture-state.js`、`runtime/live-frames-capture.js` 打通 `settleCheck` 请求字段和 `settleDiff` 返回值；仅 Set-of-Mark 且可截图的快照附带该字段。
- 回退：如果快照帧与基线矩形不一致（`settleDiff.mismatch`）、前台窗口变了、宿主返回缺少有效 `settleDiff`，或者当前不是 `sampleCrop` 可用的默认容差路径，就回退到原来的阻塞 `waitScreenSettled`（会重新走完整 settle）再取一次普通快照；旧行为完整保留。
- 验证：`test/runtime.test.mjs` 新增 deferred settle、不稳定帧重试与 mismatch 回退、`refreshCallSnapshot` 优先走 settle 三组回归（82/82）；`test/phase2-structure.test.mjs` 97/97（补 `deferFinal`、`driver.snap` 的 `settleCheck`/`settleDiff`、`buildCaptureRequest` 断言）；`test/native-host.test.mjs` 16/16（Rust 与 PowerShell host 都验证带 `settleCheck` 的编号快照返回 `settleDiff`）；`test/review-fixes.test.mjs` 110/110（同步 PowerShell 签名与 RPC 参数正则）；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`test/perf-pipeline.test.mjs` 4/4；`npm run test:offline` 933/933；Rust 单测 54/54；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,620,864 字节，SHA-256 `53F7769271BDEF78D0B8ED0FADE9497CB4C64B79936FE1A42620CC89583088EE`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus231`。
- 已知边界：稳定性确认只在默认容差路径且 `sampleCrop` 非空时启用；PowerShell 与原生宿主里的不稳定推进阈值必须和 JS 的 `max(400, floor(total * 0.0015))` 保持一致；PowerShell host 的 unstable `SettleDiffFrame -> PublishMarkFrame` 真实多轮重试路径只做了代码编译与稳定/矩形匹配检查，尚未做真机或集成级验证；本轮没有跑 `test/bench-phases.mjs` 做墙钟测量，也未做真机逐项验收。

构建 `focus230`（Phase 8 第二十六片：把批反射的 before-mark 像素对比并入最终编号快照——默认直接最快，不做速度/成本档位）：

- 起点：focus229 修好了延迟反射拿回动作前 before-mark 的问题，但纯像素回合仍要在编号快照之后单独走一次 `diffMarkPair`，多一次原生抓屏与 RPC（只读基准 p50 约 8.7ms）。编号快照本身就抓了全分辨率帧，可以在已经运行的 capture worker 里顺带完成与 before-mark 的对比。
- 原生层：`native/openskyd/src/focus_state.rs` 新增 `diff_capture_before(cap, cap_rect, target)`，复用现有 SSE2 `diff_pixels`，快照帧与 before-mark 矩形不一致时返回 `mismatch`，否则返回整屏和可选目标区域的 `{mismatch,changed,total,target}`；`native/openskyd/src/numbered.rs` 接受 `beforeDiff`/`beforeTarget` 请求字段，在抓帧 worker 里算好 `beforeDiff` 并随快照返回（和 UIA 扫描并发，不再额外抓屏）。
- PowerShell host：`scripts/win-host.ps1` 的 `SnapStart`/`SnapAdoptSample` 接受 `beforeDiff` 请求并在快照 capture worker 用 `BeforeDiffFrame`（复用 `DiffBmpRegion`）计算 before-mark 对比，结果按 gen 发布到 `SnapPendingBeforeDiff()`；`scripts/host/rpc.ps1` 解析请求并在快照输出里附带结构相同的 `beforeDiff`。
- 运行时：`runtime/driver-capture-snap.js` 支持并透传 `beforeDiff`/`beforeTarget`，`runtime/live-frames-capture-state.js` 的 `buildCaptureRequest` 仅在 Set-of-Mark 快照里附加这两个字段，`runtime/live-frames-capture.js` 把 `beforeDiff` 带回 `captureFrame`；`runtime/live-call-start-batch.js` 在存在 `pendingReflect` 时把 `targetRect` 传给 `refreshCallSnapshot`；`runtime/live-call-start-refresh.js` 透传参数并返回 `markDiff`（无值时保持旧返回形状）；`runtime/engine-steps.js` 的 `finishDeferredReflection` 把快照结果挂到 before 副本的 `precomputedPixelDiff`；`runtime/guard-batch-signatures.js` 优先消费预计算对比，只有缺失时才回退原来的 `diffMarkPair`/`diffMark`。
- 效果：延迟反射的完整 live 批次不再在编号快照后单独抓屏对比，像素对比被塞进快照自己的抓帧 worker 与 UIA 扫描重叠；light、只读、快照重试、非 Set-of-Mark、旧 helper 或快照失败时仍走原回退路径。focus228 的非像素证据跳过逻辑不变（这类批次仍会在快照 worker 里算出 beforeDiff 但不会进入反射分类）。
- 验证：`test/runtime.test.mjs` 新增“refresh 透传 beforeDiff 并返回 markDiff”“延迟反射消费快照 beforeDiff 不再发 diffMarkPair/diffMark”回归（79/79）；`test/native-host.test.mjs` 16/16（Rust 与 PowerShell host 都验证带 `beforeDiff` 的编号快照返回整屏/目标对比且 rect 匹配时不报 mismatch）；`test/phase2-structure.test.mjs` 97/97（补 `buildCaptureRequest`、`driver.snap`、`markScreen before` 断言）；`test/perf-pipeline.test.mjs` 4/4；`test/fixes-regression.test.mjs` 170/170；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`npm run test:offline` 930/930；Rust 单测 53/53；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,617,792 字节，SHA-256 `97D80BFE71102262C6B4C14E0B0CA3BD651C6F7F9670D11C4FE074858DE7BA40`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus230`。
- 已知边界：预计算对比只在延迟反射的编号快照请求里发出，且只在快照帧与 before-mark 矩形一致时直接给像素差，矩形不一致按 `mismatch` 判变化；未请求或宿主不支持时仍回退 `diffMarkPair`。非像素证据已决定分类的批次仍会执行快照 worker 内的像素对比，属于 worker 重叠成本。本轮未做真机逐项验收。

构建 `focus229`（Phase 8 第二十五片：批反射的像素对比改用动作前保存的 before-mark，避免被 settle 基线覆盖——默认直接最快，不做速度/成本档位）：

- 起点：focus223 把完整 live 批次的反射推迟到 settle 之后，而 focus224 的容差 settle 基线会覆盖原生/PowerShell host 的当前 mark；`guard.reflectBatch` 里的 `diffBatchState` 如果批次只有像素变化（UIA、焦点、标题、窗口都不变，如普通输入或点击），会拿最终画面和动作后基线比较，得到接近 0 的变化并误报 `NoVisibleChange`；有目标区域的批次和整屏批次（`type`/`press`）都受影响。
- 原生层 `native/openskyd/src/focus_state.rs`：`MarkStore` 的当前帧改为 `Arc<MarkFrame>` 并新增 `before` 槽；`state(mark:true)` 成功后用 `save_before_mark` 做零像素拷贝的 Arc 克隆保存动作前基线；`diff_common` 在 `both=true`（`diffMarkPair`/`diffmark2`）时优先用 `before`，没有时回退当前帧；单次 `diffmark` 仍只读当前 mark，供 settle 等原有流程使用；`mark_action` 支持 `before:true` 供 `markScreen` 兜底路径保存 before-mark。
- PowerShell host：`scripts/win-host.ps1` 增加 `beforeMarkFrame` 私有 DIB 副本与 `SaveBeforeMark()`，`DiffMarkBoth` 优先使用 before 副本、`DiffMarkRegion` 仍读当前 mark；`scripts/host/rpc.ps1` 的 `state(mark)` 与带 `before` 的 `mark` 调用保存 before。`runtime/driver-capture-mark.js` 的 `markScreen` 支持 `before:true` 请求字段，`runtime/guard-batch-controls.js` 的 `markScreen` 兜底路径传入该字段。
- 运行时：`runtime/guard-batch-signatures.js` 的 `diffBatchState` 在 `before.mark` 存在时，整屏批次（没有 `targetRect`，如 `type`/`press`）也走 `diffMarkPair(null)`，不再退回会被 settle 覆盖的 `diffMark()`；带目标区域的批次继续一次抓屏同时算整屏和目标。
- 效果：延迟反射重新拿到真正的动作前像素基线，纯像素变化的批次能正确报告 `Changed` 和像素比例；整屏批次仍只抓屏一次，不增加额外 RPC；原生侧保存 before-mark 只是 Arc 克隆，PowerShell 兜底 host 多一次内存 DIB 拷贝（不读屏）。
- 验证：`test/runtime.test.mjs` 新增“settle 覆盖当前 mark 后延迟反射仍按 before-mark 判 Changed”回归（77/77）；`test/perf-pipeline.test.mjs` 4/4（补充整屏批次走 `diffMarkPair(null)`）；`test/native-host.test.mjs` 16/16（Rust 与 PowerShell host 都验证 `markScreen` 覆盖后 `diffMarkPair` 仍读 before-mark、`diffMark` 仍读当前 mark）；`test/fixes-regression.test.mjs` 170/170；`test/phase2-structure.test.mjs` 97/97；`test/browser-cdp.test.mjs` 54/54；`test/hook.test.mjs` 3/3；`npm run test:offline` 928/928；Rust 单测 53/53；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,616,256 字节，SHA-256 `47240501E4237D1FC84B7A54B6B3046C9F1E3DD629800969683C4704D673C97C`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus229`。
- 已知边界：旧版 helper 没有 `diffMarkPair` 时 `diffBatchState` 仍回退 `diffMark`；本轮已同步原生与 PowerShell 两种 host，不遗留该缺口。PowerShell host 的 before 副本为独立 DIB，只用于 `diffMarkPair`；`diffMark`、settle 与验证流程仍使用原当前 mark。本轮未做真机逐项验收。

构建 `focus228`（Phase 8 第二十四片：批反射已由 UIA/焦点/标题/窗口/对话框判定变化时跳过多余的像素抓屏——默认直接最快，不做速度/成本档位）：

- 起点：focus227 后完整 live 回合的收尾流程里，`finishDeferredReflection` 调用 `guard.reflectBatch`，后者在编号快照之后仍无条件执行 `diffBatchState`，即通过 `driver.diffMarkPair` 再做一次原生抓屏和整屏/目标区域像素对比（此前只读基准 p50 12.4ms，本轮同机复测 p50 8.7ms），即使前后状态里的 UIA、焦点、标题、窗口或对话框证据已经足以决定分类。原计划的“最终 diffMark 与编号快照并发发起”经核对原生 host 是 stdin 单管道顺序处理，两个 RPC 无法真正重叠，因此放弃并发方案，改为去掉这次不必要的串行抓屏。
- `runtime/guard-batch-reflect.js`：先执行 `compareBatchEvidence` 和 `dialogOf`，当对话框出现、窗口/进程变化、UIA 控件哈希变化、焦点变化或标题变化任一成立时，不再调用 `diffBatchState`，直接以未采样像素占位参与后续分类；没有任何上述变化时仍执行原来的 `diffBatchState` 和像素判定，`NoVisibleChange`、证据缺失 fail-closed 为 `Changed` 的语义不变。
- 效果：已出现可见状态变化的完整 live 批次（很多点击、输入、窗口/对话框切换回合）少了快照后的整次原生抓屏与像素对比，按本轮 `diffMarkPair` 基准 p50 8.7ms（此前 12.4ms）估算每批省约 9–12ms；仅靠像素判断是否变化的回合保持原流程。
- 验证：`test/fixes-regression.test.mjs` 新增“UIA 已变化时跳过像素抓屏”回归（170/170）；`test/phase2-structure.test.mjs` 97/97；`test/runtime.test.mjs` 76/76；`test/browser-cdp.test.mjs` 54/54；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 927/927；Rust 单测 52/52（本轮未改原生代码）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,616,768 字节，SHA-256 `F18ECF96524440EA81C6522FE5A2CA39A3C2158D29B2165DA08FE9D014BAA7D6`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus228`。
- 已知边界：已由 UIA/焦点/标题/窗口/对话框判定的分支不再测量像素，反射消息里不附像素百分比，结构化 `evidence.pixel` 保留 0 占位仅表示未采样；需要靠像素决定是否变化的回合仍完整执行 `diffMarkPair`/`diffMark`，不会把缺证据误判为无变化。本轮未做真机逐项验收。

构建 `focus227`（Phase 8 第二十三片：浏览器 DOM 观察与收尾编号快照并发执行，快照完成后再绑定观察 ID——默认直接最快，不做速度/成本档位）：

- 起点：`refreshCallSnapshot` 先等 `annotatedSnap` 完成拿到 `obsId` 和 `snap.fg`，再串行调用 `browserHint` 做 CDP DOM 观察；浏览器页面上这两段延迟直接相加。
- `runtime/live-call-start-refresh.js`：非 light 路径且 host 有可用 browser/格式化方法时，刷新一开始就并发查询前台句柄并启动 `browser.observe(fg,{ fresh:true, freshAttach:false, observationId:null })`，同时发起 `annotatedSnap`；快照成功并拿到 `obsId` 后校验并发观察用的前台句柄与 `snap.fg` 的 hwnd/title 一致，再通过 `bindScreenObservation(obsId, token)` 把浏览器引用绑定到本次快照观察 ID，取出格式化提示。句柄/标题不一致、绑定 token 不匹配或旧版浏览器对象没有绑定方法时，清掉这次观察并回退原来的串行 `browserHint(obsId, snap.fg)`；light 路径、无 browser 的宿主保持原逻辑，模块仍保持 45 行、无 import。
- `runtime/cdp-session-observe.js`：新增 `bindScreenObservation(obsId, obsToken)`，只有 token 匹配当前 DOM 观察才写入 `screenObsId/screenObsAt`；`invalidate()` 递增 `obsEpoch` 清空观察，进行中的 `observe` 在抓取完成、重连前后都检查 epoch，快照失败或中止时迟到的 DOM 结果不会重新装回缓存。`browser-cdp.js` 构造函数增加 `obsEpoch` 计数初值。
- 测试更新：`test/runtime.test.mjs` 新增并发重叠与句柄不一致回退用例；`test/browser-cdp.test.mjs` 新增 `invalidate` 丢弃迟到观察和 token 校验用例；`test/phase2-structure.test.mjs` 更新 `cdpSessionObserveMethods` 键集合与总数（14）。
- 效果：浏览器页面的完整 live 回合中，CDP DOM 观察时间被藏进 native 编号快照耗时里，刷新总等待从 `快照 + DOM 观察` 变为 `max(快照, 前台查询 + DOM 观察)`；非浏览器页面在前台标题检查处立即返回，不增加网络请求。快照失败或中止时观察 ID 与浏览器引用仍然 fail-closed。
- 验证：`test/runtime.test.mjs` 76/76；`test/browser-cdp.test.mjs` 54/54；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 926/926；Rust 单测 52/52（本轮未改原生代码）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,616,768 字节，SHA-256 `F18ECF96524440EA81C6522FE5A2CA39A3C2158D29B2165DA08FE9D014BAA7D6`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus227`。
- 已知边界：并发观察先按当前前台句柄发起，若快照过程中前台切换导致 `snap.fg` 不一致，会丢弃预取观察并串行重试一次，最坏只慢在切换窗口的那一回合；本机没有带 CDP 端口的前台浏览器窗口，未做真实浏览器墙钟测量，收益按刷新串并行结构核算；本轮未做真机逐项验收。

构建 `focus226`（Phase 8 第二十二片：浏览器复用连接的可见性校验并入同一次 DOM 观察，去掉每张快照的额外 CDP 往返——默认直接最快，不做速度/成本档位）：

- 起点：focus225 复用页面连接后，每次 live 快照仍先用 `rawEvaluate` 查 `document.visibilityState/title/location.href` 验证附件，再单独执行一次 `OBSERVE_JS` 读取 DOM，同一个页面连续两轮 WebSocket 往返。
- `runtime/cdp-dom-scripts.js`：`OBSERVE_JS` 返回结果增加 `visibility`；页面不可见时在清理/写入 `data-dsh-ref` 之前直接返回 `{ ok:false, visibility, title, url }`，不白扫隐藏标签页的 DOM，也不污染它的旧标记。
- `runtime/cdp-session-observe.js`：`observe` 在 `freshAttach:false` 且当前连接、附件句柄和前台标题都匹配时，先直接执行一次新的 DOM 观察，再用这次返回的 `visibility/title/url` 做原来的可见性和同页校验；通过即采用，不需要任何额外探测，不通过则清空旧观察、关闭连接并退回完整的 fresh 列举、几何消歧再重读。句柄/标题不匹配、`preferReuse` 的其他情况仍走原来的 `attachForForeground` 路径。
- 效果：已连接且仍是前台可见页面的浏览器窗口，每次完整 live 快照只剩一次 DOM 观察往返（focus225 还要多一次可见性求值，focus224 及以前还多一次 `/json/list` 请求和几何求值）；隐藏标签页、同标题多标签切换、标题或 URL 变化时仍走完整重连校验。
- 验证：`test/browser-cdp.test.mjs` 53/53（更新连续 hint 断言：第二次只剩 1 条 CDP 方法调用；新增 tentative 扫描返回隐藏页时丢弃并触发 fresh 重连的回归）；`test/runtime.test.mjs` 75/75；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 924/924；Rust 单测 52/52（本轮未改原生代码）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,616,768 字节，SHA-256 `F18ECF96524440EA81C6522FE5A2CA39A3C2158D29B2165DA08FE9D014BAA7D6`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus226`。
- 已知边界：tentative 快路径只用于 live `browserHint` 且附件句柄、前台标题完全一致的场景；标题或 URL 变化仍会先读一次旧页再判失败重连，最坏情况比先校验多一次 DOM 扫描，但正常连续回合稳定少一次往返。本机仍没有带 CDP 调试端口的真实浏览器窗口可做墙钟测量，收益按每轮减少一次 CDP `Runtime.evaluate` 往返核算；本轮未做真机逐项验收。

构建 `focus225`（Phase 8 第二十一片：live 浏览器提示复用已验证的 CDP 页面连接，不再每张快照重列目标——默认直接最快，不做速度/成本档位）：

- 起点：先按上轮计划核对普通 click 批次 before-state 的焦点与 mark 开销。同进程交替 16 轮实测原生 `state(mark:true,uia:false)` 带焦点 8.74ms、跳过焦点 6.81ms，只差约 1.9ms——原生层已经在开 mark 抓屏线程后并行做焦点探测，并非两次串行探测；为这 2ms 改动焦点语义不划算，放弃该路线，转到浏览器页面的 `browserHint` 串行链。
- 原因：`runtime/live-hints-browser.js` 每张完整快照都以 `fresh:true` 调用 `browser.observe()`，`observe` 又把 `fresh` 原样传给 `attachForForeground`，导致即使同一个 Chrome/Edge 窗口的连接仍然有效，每轮也要重新请求一次 `/json/list` 并做一次 `window.screenX/outerWidth` 定位求值，然后才重新读 DOM。
- `runtime/cdp-session-attach.js`：`attachForForeground` 新增 `preferReuse`；为 true 且已有连接时先走原有的 `reuseAttachedForeground` 可见性/标题/URL 校验，校验通过直接复用，校验失败则立刻丢弃旧连接并强制 `listPages({ fresh:true })` 走完整的重新列举与几何消歧，失败关闭语义不变。
- `runtime/cdp-session-observe.js`：`observe` 新增 `freshAttach` 选项；`browserHint` 传 `fresh:true, freshAttach:false`，DOM 快照仍然每次全新读取并绑定新 `observationId`，只有页面连接允许在校验通过后复用。
- 效果：已连接且仍是前台可见页面的浏览器窗口，每次完整 live 快照少一次 `/json/list` HTTP 请求和一次几何 `Runtime.evaluate`；同一标题多标签切换、页面隐藏、标题或 URL 变化时仍按原路径重新列举并消歧。非浏览器窗口在前面的标题提示检查就返回，不受影响。
- 验证：`test/browser-cdp.test.mjs` 52/52（新增连续两次 live `browserHint` 只列举一次 CDP 目标但每次都重新读取 DOM、更新 `screenObsId` 的断言）；`test/runtime.test.mjs` 75/75；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 923/923；Rust 单测 52/52（本轮未改原生代码）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,616,768 字节，SHA-256 `F18ECF96524440EA81C6522FE5A2CA39A3C2158D29B2165DA08FE9D014BAA7D6`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus225`。
- 已知边界：本机当前前台不是带 CDP 调试端口的 Chrome/Edge，本轮没有做真实浏览器墙钟测量，收益按去掉的请求与求值次数核算；`preferReuse` 只用于 live `browserHint`，其他 `observe`/`attachForForeground` 调用保持原 fresh 语义；本轮未做真机逐项验收。

构建 `focus224`（Phase 8 第二十片：容差 settle 基线合并为单次抓屏，并把动作后 after-state 的短耗时计入固定等待——默认直接最快，不做速度/成本档位）：

- 起点：容差 settle 的基线先调用 `settleSample` 抓前景区域，再用 `markScreen` 抓同一块区域，同一帧抓了两遍；交替 16 组实测旧基线中位 7.47ms。另外 `waitScreenSettled` 的 90ms 最短等待从 after-state 之后才开始计时，动作后的 `state({uia:false})` 焦点探测约 5ms 没有算进这段已经流逝的时间。上轮候选的“复用最终 `diffMark` 帧给编号快照”经同进程交替 A/B 实测只省约 1.5ms 墙钟（20.5→19.0ms，富 UIA 页面仍由 UIA 扫描主导），收益不足以抵消原生帧交接复杂度，本轮放弃。
- 原生层：`native/openskyd/src/settle.rs` 抽出 `capture_sample` / `sample_line` 共享逻辑，新增仅原生的 `markSample` 动作：按与 `settleSample` 相同的 monitor/crop 规则抓一帧，发布到 mark store，返回同格式样本串，不写 settle sample store；`focus_state.rs` 新增 `publish_mark`，`main.rs` 的 `ACTIONS` 与分发注册 `markSample`。
- 运行时：`runtime/driver-input.js` 增加 `markSample(monitor, crop)`；`runtime/live-settle-diff.js` 在 `hostKind === 'rust'` 时让 `toleranceSettle` 基线优先走 `markSample`（一次抓屏替代 `settleSample` + `markScreen`），失败或 PowerShell host 回退原路径；`settleWindowStart(now, startedAt)` 把动作结束到进入等待之间的短耗时折进容差阈值，最多折 20ms，基线后仍保留足够观察窗，严格哈希回退循环不使用该折算。
- 调用链：`runtime/engine-steps.js` 在 `runSteps` 动作循环结束后记录 `this.lastActionAt`，`runtime/live-call-start-batch.js` 把 `startedAt` 传给 `waitScreenSettled`，沿用现有 `startedAt` 可选参数，测试桩不传时行为不变。
- 效果：交替 16 轮基线中位 7.47 → 4.14ms（省约 3.3ms）；加上 after-state 约 5ms 计入固定等待（封顶 20ms），普通完整 live 批每次约省 8ms。PowerShell 回退 host、显式 `liveSettleMs`/`DSH_OPENSKY_LIVE_SETTLE` 路径、严格哈希回退路径的等待语义保持不变；本轮未做真机逐项验收。
- 验证：`test/runtime.test.mjs` 75/75（新增 settleWindowStart 折算与封顶、native markSample 基线只抓一次且不调用 settleSample/markScreen 两项）；`test/native-host.test.mjs` 16/16（扩展 settleSample 用例校验原生 markSample 样本格式与紧随的 diffMark 基线）；`test/phase2-structure.test.mjs` 97/97；`test/hook.test.mjs` 3/3；`npm run test:offline` 922/922；Rust 单测 52/52；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,616,768 字节，SHA-256 `F18ECF96524440EA81C6522FE5A2CA39A3C2158D29B2165DA08FE9D014BAA7D6`；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus224`。
- 已知边界：`markSample` 是原生 host 专属动作，PowerShell 回退 host 继续走原来的 `settleSample` + `markScreen` 基线；`markSample` 不更新 settle 样本缓存，容差路径本来也不声明 `_settleSampleReuse`，后续编号快照照常重新取帧；20ms 折算上限只覆盖 after-state 这类短收尾，长尾处理不会被吞掉。

构建 `focus223`（Phase 8 第十九片：live 完整批次的 after-state UIA 扫描推迟到收尾编号快照之后，复用快照控件做批反射——默认直接最快，不做速度/成本档位）：

- 起点：只读核对确认，普通 live 完整批次里动作后的 `captureBatchState()` 会先扫一次 64 项原始 UIA，紧接着 settle 之后的编号快照再扫一次 30 项 UIA；两次扫描都针对动作后的同一窗口，after-state 扫描还发生在 settle 之前，多花约一次 UIA 耗时（当前只读基准约 15ms，重控件页面 33–51ms），拿到的控件也可能比最终截图旧。
- `runtime/guard-batch-controls.js`：`captureBatchState()` 新增 `skipUia`，透传给 `driver.state({ uia:false })`；没有 `state` 的回退分支同样跳过 `driver.uia`，仍保留前台和焦点探测（以及 `rawFocus`），控件集返回为空。
- `runtime/engine-steps.js`：`runSteps()` 新增 `deferReflect` 选项；为 true 时动作后的 after-state 只取前台/焦点（`skipUia:true`），不调用 `reflectBatch()`，把 before、after 骨架、实际执行的步骤和 `targetRect` 放到 `res.pendingReflect`。新增 `finishDeferredReflection(guard, res)`：收尾编号快照已经绑定新观察后，用观察里的编号控件（`controlsFromGrid`）补齐 after-state 的 controls/uiaHash/uiaCount 和最新前台，再调用原来的 `guard.reflectBatch()` 写回 `res.reflection` 和 notes；快照失败或观察缺失时回退一次正常的 `captureBatchState({ full:true, skipFocus:true })` UIA 扫描，反射与暂停/换策略语义不丢。
- `runtime/live-call-start-batch.js`：没有 `lightWhen`/`lightFinalWhen` 的完整 live 调用传 `deferReflect:true`，在 `refreshCallSnapshot()` 之后、返回结果之前调用 `finishDeferredReflection()`。早执行轻量中间批和 open 轻量首帧仍走原来的内联反射，不变。
- 效果：普通 live 完整批次每次少一次动作后的 64 项 UIA 扫描（焦点仍照常探测，`type` 末分块的延迟 stay 校验复用 after-state 焦点也不受影响），最终编号快照仍用最新画面重新扫 30 项 UIA，编号/徽标/控件表保持完整；批反射改用最终快照看到的同一组控件，前后证据口径更一致。未改原生层和 PowerShell host。
- 验证：`test/runtime.test.mjs` 73/73（新增 skipUia 在 state 与回退路径均不扫 UIA 且保留焦点、引擎 deferReflect 后由快照控件完成反射、`runGuardedCall` 完整调用延迟反射与轻量调用保持原路径三项）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 920/920；Rust 单测 52/52（本轮未改原生代码）；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,613,184 字节，SHA-256 `5F3D771CB44EC27E8E8334DB0362FD13D486A2CFA7EE23E20F47A9424C3EB320`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus223`。
- 已知边界：只延迟没有 `lightWhen`/`lightFinalWhen` 的完整 live 调用；早执行轻量批次、open 轻量首帧和只读调用不变。反射证据里的 after 控件来自最终编号快照的可见编号控件（最多 30 项），不再是独立的 64 项原始 UIA；before 侧复用上一张快照观察控件时口径一致，观察缺失的少见情况可能让 UIA 变更判断更敏感。快照失败时回退一次 UIA 扫描，只在失败路径发生。本轮未做真机逐项验收。

构建 `focus222`（Phase 8 第十八片：live type 最后一个分块的 stay 焦点校验复用 after-state 焦点——默认直接最快，不做速度/成本档位）：

- 起点：focus221 后一个 live `type` 回合仍有输入前 `recheckBeforeInput()` 的 `driver.focus()`，以及最后一个分块后的 `guard.stays()` 再探测一次；紧接着批反射的 after-state 又会通过 `driver.state` 探测焦点（原生层与 UIA 并行）。两步之间没有其他输入，可以把最后一个 stays 的窗口/焦点校验直接合并进 after-state 的焦点结果，省掉一次串行探测。
- `runtime/engine-steps.js`：仅当 live 批反射会执行、当前是批内最后一步且动作是 `type` 时，把 `deferFinalStay:true` 传给 perform；type 的 OS 通道实际跳过最后 stay 时记下 `deferredTypeStep/Target`，after-state 以 `includeRawFocus:true` 捕获并把原始焦点和前台交给 `guard.stays({ fg, focus })` 做原来的窗口/敏感字段/字段变化校验；校验成功后再调用 `recordTypedInput` 补记最终输入焦点。after-state 没有可用焦点或捕获失败时回退到原本的 `guard.stays()` 重新探测，安全语义不丢失。
- `runtime/engine-perform-type-os.js`：`typeTextChunks` 新增 `deferFinalStay`；只有最后一个分块跳过 `stays()`，前面分块之间的 `stays()` 保留；跳过时设置 `host._finalStayDeferred`。
- `runtime/engine-perform-type.js`：把 `ctx.deferFinalStay` 传给 `typeTextChunks`；延迟校验时把 `recordTypedInput` 推迟到 after-state 校验通过之后，校验失败时不留下最后输入记录。
- `runtime/guard-batch-controls.js`：`captureBatchState` 新增 `includeRawFocus`（默认 false，保持原返回结构）；为 true 时附带原始 `rawFocus` 供延迟 stays 校验。
- `runtime/guard-actions-input-stay.js`：`stays(prefetched?)` 支持传入 `{ fg, focus }` 复用已捕获的前台和焦点，其余窗口切换、敏感控件、焦点字段变化检查及 `focusBefore` 更新逻辑不变；不传参数时保持原探测行为。
- 验证：单分块 live type 的 `driver.focus()` 调用从 focus221 的 2 次（输入前复查 + 末尾 stays）降到 1 次；after-state 原生焦点与 UIA 并行执行，不再额外增加串行探测；多分块 type 保留中间 stays，仅最后分块复用 after-state。按当前 DSH 前台焦点探测约 4.5ms、慢焦点控件此前实测约 49ms/次估算，每个可延迟的单步/末步 type 再省一次焦点探测。测试：Rust 单测 52/52（本轮未改原生代码）；`test/runtime.test.mjs` 70/70（新增输入期间焦点变化由延迟 after-state stay 拒绝、多分块 type 仅延迟末块两项覆盖，并更新单分块延迟用例断言）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 917/917；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,613,184 字节，SHA-256 `5F3D771CB44EC27E8E8334DB0362FD13D486A2CFA7EE23E20F47A9424C3EB320`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus222`。
- 已知边界：只对 live 批反射且为批内最后一步的 type OS 通道延迟最后 stay；浏览器通道、后台 ValuePattern、空文本、非末步 type 保持原行为；after-state 焦点探测失败或捕获异常时回退一次 `stays()` 探测并失败关闭；延迟校验失败时按原错误（`Paused` / `SensitiveFieldRefused`）中止且不调用 `recordTypedInput`。

构建 `focus221`（Phase 8 第十七片：live type 在后台 ValuePattern 不可能生效时合并键盘焦点探测——默认直接最快，不做速度/成本档位）：

- 起点：`type` 在 live 回合仍有三次焦点探测：`guard.before()` 一次、输入前 `recheckBeforeInput()` 一次，以及最后一个分块后的 `guard.stays()` 一次；其中 `verifyTypeFocus` 已复用 `guard.focusBefore`，但 `guard.before()` 与 `recheckBeforeInput()` 仍各探测一次。后台 ValuePattern 路径依赖 `guard.before()` 的焦点字段，不能无条件延迟。
- `runtime/engine-perform-type-background.js`：新增 `backgroundTypePossible(host, driver, text)` 保守判断后台填字是否可能生效：`typeMode==='auto'`、`driver.setValue` 存在、文本非空、观察中存在同窗口的 `settable`/`iid`/`valueEmpty` 且非敏感 `edit`/`combobox` 候选。只要有可能命中就不延迟，保持原行为和性能。
- `runtime/engine-steps.js`：对非空文本且非显式 `browserRef`/`browserText` 的 `type`，仅在当前观察到前台标题不匹配浏览器 CDP 标题提示（不会走 active browser lane）且 `backgroundTypePossible` 返回 false 时传入 `deferKeyboardFocus:true`；before-state 仍用 `skipFocus:true`，动作后用 `guard.focusBefore` 回填 `batch.focus`（延迟路径由输入前复查写入）。
- `runtime/engine-perform-type.js`：浏览器 active lane 成功后清理延迟状态；否则读取并清除 `guard.focusDeferred`，把延迟标志传给 `verifyTypeFocus` 与 `typeTextChunks`。
- `runtime/engine-perform-type-focus.js`：延迟模式下不重复探测焦点，只确认 `recheckBeforeInput` 存在（缺失时仍以 `SensitiveFieldRefused` 失败关闭）并返回 `null`；背景 ValuePattern 因前置判断不可能命中。
- `runtime/engine-perform-type-os.js`：`typeTextChunks` 接收 `allowMissingBefore` 并传给 `recheckBeforeInput()`；首次分块前仍执行唯一一次输入前焦点探测与敏感控件拒绝，最后一个分块后的 `guard.stays()` 继续验证输入后焦点并记录最终焦点。
- 验证：`type` 焦点探测次数从 3 次降到 2 次（`guard.before` 的探测合并到 `recheckBeforeInput`，`stays` 保留）；按当前 DSH 前台焦点探测约 4.5ms、慢焦点控件此前实测约 49ms/次估算，每个可延迟 type 节省一次探测。测试：Rust 单测 52/52（本轮未改原生代码）；`test/runtime.test.mjs` 68/68（新增 live type 延迟探测与 batch.focus 回填、敏感控件拒绝、后台 ValuePattern 可能时不延迟三项覆盖）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 915/915；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,613,184 字节，SHA-256 `5F3D771CB44EC27E8E8334DB0362FD13D486A2CFA7EE23E20F47A9424C3EB320`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus221`。
- 已知边界：只延迟 live 快速路径且后台 ValuePattern 不可能命中、前台非浏览器提示的 `type`；显式浏览器字段、空文本、审批/风险路径和可能走后台填字的输入保持原探测；延迟路径没有变化前字段基线，仍以 `guard.before()` 捕获的前台 HWND 作为延迟基线，由输入前复查比较窗口切换并在敏感/目标校验失败时不发送任何字符。

构建 `focus220`（Phase 8 第十六片：live press 的键盘焦点探测合并到输入前唯一复查——默认直接最快，不做速度/成本档位）：

- 起点：focus219 后一个 live `press` 回合仍有两次连续焦点探测：`guard.before()` 一次、`recheckBeforeInput()` 一次；在焦点探测较慢的控件上每次约 49ms。
- `runtime/guard-actions-preflight.js`：`before()` 新增 `deferKeyboardFocus` 选项，每次调用重置 `focusDeferred` 与 `focusDeferredHwnd`；只在 live 快速路径（`light && review === 'never' && !policy.ask`）按调用方要求跳过键盘 focus 探测，并把当前前台 `fg.hwnd/window` 记作延迟基线，供输入前复查比较窗口切换。审批路径、风险路径和交互式复核保持原探测。
- `runtime/guard-actions-input-recheck.js`：`recheckBeforeInput()` 新增 `allowMissingBefore`；延迟首次探测时用 `guard.focusDeferredHwnd` 作为窗口基线，仍然要求本次 `driver.focus()` 成功、`current.hwnd` 非空、通过敏感控件拒绝，并按原逻辑拒绝窗口切换和 borrowed 目标不匹配；缺少基线时失败关闭。默认 `allowMissingBefore:false` 保持原行为。
- `runtime/engine-perform-press.js`：当 `guard.focusDeferred===true` 时跳过 `guard.focusBefore` 预探测和前置敏感检查（无 `recheckBeforeInput` 时直接失败关闭），把 `allowMissingBefore:true` 交给 `withBorrow()` 内输入前的唯一一次 `recheckBeforeInput()`；浏览器页面快捷键通道不延迟，仍由 `guard.before()` 先探测。
- `runtime/engine-steps.js`：只对未走浏览器快捷键通道（非 `browser.supportsShortcut` 或 `hold>0`）的 `press` 传入 `deferKeyboardFocus:true`；before-state 仍用 `skipFocus:true`，并在动作后用 `guard.focusBefore` 回填 `batch.focus`（延迟路径由 recheck 写入），焦点差异证据保持准确。`type` 保持原探测（背景 ValuePattern 输入与 `verifyTypeFocus` 依赖借出前的 focus 结果），click 等动作不变。
- `runtime/guard-policy.js`：`assertAllowed()` 同步清理 `focusDeferred`/`focusDeferredHwnd`，避免复用旧状态。
- 验证：同屏只读 press 基准（`driver.press` 为无操作桩，未注入真实输入）焦点探测次数从 2 次降到 1 次；当前 DSH 前台焦点探测约 4.5ms，收益约一次探测耗时，慢焦点控件上按此前实测约 49ms/次。测试：Rust 单测 52/52（本轮未改原生代码）；`test/runtime.test.mjs` 65/65（新增延迟 press 单次探测与 batch.focus 回填、敏感控件拒绝、延迟首次探测前台切换拒绝三项覆盖）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 912/912；smoke、integration、live-wiring 通过；10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 未改动（3,613,184 字节，SHA-256 `5F3D771CB44EC27E8E8334DB0362FD13D486A2CFA7EE23E20F47A9424C3EB320`）；`node setup.js` 与 `node setup.js check` 通过；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus220`。
- 已知边界：仅延迟 live 快速路径的 OS `press`；浏览器页面快捷键、`type`、审批/风险路径保持原有前置探测；延迟路径没有变化前的字段基线，但仍比较 `guard.before()` 捕获的前台 HWND 与输入前 HWND，并在窗口/敏感/目标校验失败时不发送任何按键。

构建 `focus219`（Phase 8 第十五片：批内分段状态复用键盘焦点探测并与 UIA 扫描并行——默认直接最快，不做速度/成本档位）：

- 起点：focus218 的端到端只读计时显示，一个 live 按键回合里 `captureBatchState` before/after 及其反射约占 141ms；其中 `state` 每次都会调用 `focused_field_info`，且 after 状态的 focus 探测与 `scan_uia_items_json` 串行执行。press/type 前 `guard.before()` 本身还会再探测一次焦点，导致同一回合重复探测。
- `native/openskyd/src/focus_state.rs`：`state_action` 新增 `skipFocus` 参数；当 `uia:true` 且未跳过 focus 时，用 `std::thread::scope` 并行运行 `focused_field_info` 与 `scan_uia_items_json`（各自创建 MTA IUIAutomation 对象），让 after 状态耗时从 focus + UIA 变成 max(focus, UIA)；`skipFocus:true` 时直接跳过 focus 探测但仍保留 foreground/mark/uia 输出，所有原有字段结构不变。
- `runtime/driver-window-base.js`：`state()` 透传 `skipFocus`（只在为 true 时放入请求）；PowerShell 回退 host 不认识该字段时会忽略它并继续探测 focus，协议兼容，不会报错。
- `runtime/guard-batch-controls.js`：`captureBatchState()` 接受 `skipFocus` 并在 `driver.state` 与无 `state` 的回退路径中都跳过焦点探测。
- `runtime/engine-steps.js`：live 批次的 before-state 对 `press` 和非浏览器 `type` 传入 `skipFocus:true`，随后用 `guard.before()` 返回的新鲜 focus 回填 `batch.focus`，焦点变化证据保持准确；浏览器 DOM 输入、click 等其余动作仍照常采集 before 焦点。
- 实测：同屏同构建对照（DSH 全屏窗口）`state(uia:true)` 旧串行 focus+UIA 27.3ms → 并行 20.8ms p50，`state(mark:true, uia:false)` 5.9ms → `skipFocus` 3.4ms p50；当前焦点探测本身仅约 4.5ms，若遇到深 UIA 焦点探测（此前实测约 49ms），before 跳过和 after 并行可省下更多。focus218 到 focus219 的合成按键动作链（输入和 guard.before 用只读桩绕过）总耗时 p50 289.3ms → 191.4ms、p90 307.7ms → 201.8ms，绝对值受前台焦点控件变化影响，仅作趋势参考。
- 测试：Rust 单测 52/52；`test/runtime.test.mjs` 63/63（新增 `captureBatchState` skipFocus 状态/回退路径、live press 回填 before 焦点两项）；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16（补充 native `skipFocus` 返回 `focus.field=null`）；`test/hook.test.mjs` 3/3；`npm run test:offline` 910/910；`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,613,184 字节，SHA-256 `5F3D771CB44EC27E8E8334DB0362FD13D486A2CFA7EE23E20F47A9424C3EB320`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus219`。
- 已知边界：`skipFocus` 仅原生 host 生效，PowerShell 回退 host 仍会探测 focus；after-state 的焦点读取仍保留，只改变并行方式；本轮未做真机逐项验收。

构建 `focus218`（Phase 8 第十四片：原生 `diffMark` 像素比较 SSE2 化——默认直接最快，不做速度/成本档位）：

- 起点：只读拆开 `waitScreenSettled` 后确认 90ms 最小等待窗内基线采样完全被覆盖，窗口外固定暴露的主要是最后一次 `diffMark`（之前实测约 16–21ms）；其中全屏 GDI 捕获约 4.3ms，`diff_pixels` 标量比较约 11–12ms，是唯一还能稳定压缩且不改变稳定性判定的部分。
- `native/openskyd/src/focus_state.rs`：`diff_pixels` 的 x86_64 路径改为 SSE2 内核 `diff_pixels_sse2`，每次处理 16 个像素（48 字节 RGB，三个 16 字节向量块），用无符号饱和减法算逐字节绝对差，将 `>12` 的字节位折叠为每像素一位后 popcount；行尾不足 16 像素保留标量尾部，非 x86_64 继续走 `diff_pixels_scalar`。比较阈值、像素计数语义和 `diffMark`/`diffMark2` 返回结构完全不变。
- 新增 Rust 单测 `simd_diff_pixels_matches_scalar_for_boundary_widths_and_rects`：用确定性伪随机数据和 -15..15 的边界差值覆盖 16/17/31/32/37/64/80 宽度及偏移/裁剪/越界矩形，与标量参考实现逐项对拍 changed 和 total；Rust 单测 52 项通过。
- 同屏交替 A/B（focus217 旧二进制 vs 带 SSE2 内核的临时二进制，全屏 2880×1920 稳定画面，各 20 次）：`diffMark` 中位 10.97ms → 5.62ms，p90 12.08ms → 6.93ms，`markScreen` 保持约 4.3–4.8ms；`waitScreenSettled` 中位 124.97ms → 111.93ms（测试期间前台窗口有切换，绝对值仅作参考）。最终项目二进制重建后实测 `diffMark` 中位约 7.3ms（受本机负载波动影响）。
- 测试：Rust 单测 52/52；`test/runtime.test.mjs` 61/61；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 908/908；`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,607,552 字节，SHA-256 `E27DCC7FD0BA80896303D4EEA73951C08DAEB70176D83B13F84AED00332AD7D5`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus218`。
- 已知边界：90ms 最小等待、`FRAME_GAP_MS=30`、变化阈值 `max(400, floor(total*0.0015))` 均未改动，稳定判定不放松；SSE2 是 x86_64 基线指令集，不新增运行时依赖；本轮仍未做真机逐项验收。

构建 `focus217`（Phase 8 第十三片：原生编号快照哈希去中转缓冲，输出逐字保持不变——默认直接最快，不做速度/成本档位）：

- 起点：给原生 `snap_json` 补上分段计时后，在 2880×1920 全屏编号快照上实测：`capture` 中位约 5ms、`hashCompute` 约 9ms、`scale` 约 5ms，capture worker 合计约 20ms；同一时段 UIA 扫描约 17–21ms（富控件网页可达 33–51ms）。旧 `compute_hashes` 每帧都先把整屏 RGB 逐像素交换成 BGR 写进 `row` 缓冲，再按 8 字节折叠，属于纯重复搬运。
- `native/openskyd/src/numbered.rs`：`compute_hashes` 去掉 `row` 分配和逐像素 BGR 拷贝，按每 8 个像素（24 字节源 RGB）直接拼出 3 个 BGR 顺序的 little-endian `u64` 折叠；宽度不是 8 像素倍数时走 8 字节字回退和逐字节尾部，保证任意宽度都与旧算法逐字一致；视觉哈希的 48×27 网格 x 范围和步长提到行循环外预计算一次，结果不变。
- 新增 Rust 单测 `optimized_hashes_match_the_row_staged_reference_for_odd_widths`：把旧的 `row` 缓冲实现留作测试参考，覆盖 1/3/5/7/8/11/17/64/320/2880 十种宽度（含 8/24 字节对齐、回退字与尾部路径）断言两个摘要完全相同；Rust 单测 51 项通过。
- `snap_json` 的 `timings` 增加 `capture`、`hashCompute`、`scale`、`worker` 四个分段字段，原有 `prep`、`uia`、`hash`、`render` 保留（`hash` 仍为采集加计算的总耗时），客户端与测试协议不变。
- 同机对比：哈希计算中位约 9ms → 3ms，capture worker 中位约 20ms → 13ms；当 foreground 是 UIA 较重的浏览器页时整体墙钟仍由 UIA 扫描（33–51ms）主导，编号快照墙钟主要受 UIA 波动影响；在 UIA 较轻的应用（记事本/计算器等冷启动主场景）worker 耗时直接决定编号快照下限，哈希和 worker 的下降会直接兑现。本轮未做真机逐项验收。
- 测试：Rust 单测 51/51；`test/runtime.test.mjs` 61/61；`test/phase2-structure.test.mjs` 97/97；`test/native-host.test.mjs` 16/16；`test/hook.test.mjs` 3/3；`npm run test:offline` 908/908；`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；`scripts/bin/openskyd.exe` 重建为 3,606,528 字节，SHA-256 `018E2530C853402ECA76FC6693E8EE0DF0EB5984B52967D703CABE3FCCB4D93D`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus217`。
- 已知边界：哈希输出与旧实现完全相同，跨 host 的 `pixelHash`/`visualHash` 格式和复用判定语义未变；`reuseSample` 仍走原 `settle::adopt_frame` 路径；本轮只优化 GPU/GDI 帧后的 CPU 哈希，不改变 capture、UIA 或渲染链路。

构建 `focus216`（Phase 8 第十二片：打开应用就绪轮询与首帧热路径提速——默认直接最快，不做速度/成本档位）：

- 起点：核对启动链路后确认，真正落在新记事本/计算器热路径上的固定等待只有 `driver-apps-verify.js` 的 90ms 轮询和 `notepad-open-ready.js` 确认空白前的 UIA 扫描；`engine-perform-open.js` 的 220/250ms 等待只在没有 `openVerified` 的通用应用分支，`notepad-open-ready.js` 的 200/100ms quiet 等待只在标题不是空白时才会走到。上一轮估的 0.3–0.5 秒没有那么多，本轮只砍实际命中的部分。
- `runtime/driver-apps-verify.js`：轮询间隔从 90ms 改为 40ms（`POLL_MS = 40`），`openVerified` 新增可选 `wait = delay` 参数便于确定性测试；文件保持 62 行（结构测试要求 <65 行）。
- `runtime/notepad-open-ready.js`：每轮先检查前景标题是否已经是 `无标题` / `Untitled`，是则直接返回空白页，不再为确认空白多扫一次 UIA；标题非空白（恢复旧文档、路径提示、未知对话框）仍按原逻辑读取 UIA 并处理，安全分支不变。
- `runtime/tool-act-run.js`：新增 `coldPlainOpen(steps)`，`lightFirst` 对单独 `open` 步骤也走 plain 首帧；`open` 前用于绑定 guard 的旧屏观察帧从编号快照（约 38ms）换成 plain 快照（约 17ms），open 后的最终回执截图保持不变。
- 测试：`test/runtime.test.mjs` 新增 2 项（`openVerified` 轮询使用 40ms 等待；`prepareNotepadBlank` 空白标题不调用 UIA），并扩展现有 `opensky_act` 组合 open 测试断言 open 前 `annotatedSnap` 的 `light: true`；`test/runtime.test.mjs` 61/61、`npm run test:offline` 908/908、`test/hook.test.mjs` 3/3、`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮仍未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus216`。
- 预期收益：每次新开记事本约省 50–90ms（40ms 轮询平均约省 25ms、空白标题免 UIA 约 20–40ms、open 前旧屏首帧约 20ms）；实际受窗口启动耗时和 UIA 波动影响，本轮未做真机复测。

构建 `focus215`（Phase 8 第十一片：`open` 过渡帧改走轻量 plain 快照——默认直接最快，不做速度/成本档位）：

- 起点：focus214 的组合打开批次里，`open` 阶段仍会走完整 settle 加编号快照（约 120–160ms），但这张只是内部过渡帧，不会返回给模型；确认就绪后马上执行后续键盘，第二步还会拍最终完整编号截图。本轮把这层过渡帧改成轻量 plain 快照。
- `runtime/tool-act-run.js`：把 `OPEN_READY` 规则提到 `runActCall` 前并新增 `isOpenReadyResult(res)`；`runActCall` 新增 `lightFinalWhen` 选项并随 `callOpts` 传给 `startCall`；`runActOpenBatch` 只给 `open` 阶段传 `lightFinalWhen: (res) => isOpenReadyResult(res)`，后续键盘阶段不传，最终仍走完整 settle + 编号快照。
- `runtime/live-call-start.js`、`runtime/live-call-start-batch.js`：透传 `lightFinalWhen`；`runGuardedCall` 在结果非 stale/interrupted/pause 且 `lightFinalWhen(res) === true` 时把该批次并入 `lightSnapshot`，跳过 `waitScreenSettled`、编号 UIA、浏览器提示和快捷键卡片扫描，只做 plain 快照重绑观察。`Opened Notepad with a fresh blank tab.` / `Calculator focused.` 之外的回执（恢复旧文档、启动路径提示、未知对话框、失败）仍走完整 settle + 编号快照，保证停在 `open` 时模型能拿到完整截图。`live-call-start-batch.js` 保持 83 行（结构测试要求 <85 行）。
- 测试：`test/runtime.test.mjs` 新增 1 项（`runGuardedCall` 只在 open 验证就绪时走 light final，未就绪回退完整 settle + numbered + browser/shortcut），并在现有 opensky_act 组合 open 测试中断言 `lightFinalWhen` 只挂在 open 阶段；`test/runtime.test.mjs` 59/59、`npm run test:offline` 906/906、`test/hook.test.mjs` 3/3、`test/native-host.test.mjs` 16/16、`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮仍未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus215`。
- 已知边界：轻量路径只影响 `open notepad` / `open calculator` 组合批次的内部 open 过渡帧；若 open 回执不是已验证就绪状态，仍返回完整编号截图；第二阶段最终截图保持完整 settle + 编号；本轮未做真机复测。

构建 `focus214`（Phase 8 第十片：`open notepad` / `open calculator` 与后续纯键盘步骤同批执行——默认直接最快，不做速度/成本档位）：

- 起点：复查 host 侧编号快照后确认，native `numbered::snap_json` 已经把 capture/hash/resize worker 和 UIA 扫描放在 `std::thread::scope` 里并发执行，JS 侧没有可稳定省 10–15ms 的串行 capture/UIA 可拆；继续压单次耗时就得改 `openskyd.exe`，本轮按约定不动原生层，把优化转向减少模型工具轮数。此前 `opensky_act` 要求 `open` 单独一轮，打开记事本再写内容保存、打开计算器再输入表达式都要多等一次外层模型往返和中间截图。
- `runtime/live-round-plan.js`：新增 `openBatchPrefix(steps)`，只放行 `open notepad` / `open calculator` 开头且后续全部是 `press`/`type`/`waitFor` 的批次；`planRound` 新增 `{ allowOpenBatch: true }` 选项，默认行为不变，桌面/live 旧路线仍拒绝 `open` 后直接输入。`resume notepad`、其他应用，以及 `open` 后带 `click` 等未见界面动作，仍保持单独一轮。
- `runtime/tool-act.js`、`runtime/tool-act-run.js`：`opensky_act` 校验时开启 `allowOpenBatch`；`runPrepared` 对命中 `openBatchPrefix` 的批次改走 `runActOpenBatch`，在同一个桌面锁内先执行 `open` 并读取其回执：只有确认 `Opened Notepad with a fresh blank tab.` 或 `Calculator focused.` 后，才自动继续执行剩余键盘批次；若回执是恢复旧文档、启动路径提示、未知对话框或缺少就绪确认，就停在 `open` 回执让模型先核对界面，绝不盲目输入。两阶段耗时合并进同一条工具回执，最终截图与观察投影保持完整；剩余步骤异常时抛出“open 已执行，剩余步骤失败”的歧义提示。
- `runtime/plugin-contracts-act.js`、`runtime/plugin-contracts-act-instructions.js`：工具描述与系统提示允许 `open notepad/calculator` 加纯键盘步骤同批，给出记事本 7 步（open + type 全部行 + ctrl+shift+s + waitFor 另存为 + ctrl+a + type 完整路径 + enter）和计算器 5 步（open + type 表达式 + enter + type /8 + enter）示例，并保留恢复旧文档、未要求保存、路径提示与关闭确认等安全规则。
- 测试：`test/runtime.test.mjs` 新增 3 项（`openBatchPrefix`/`planRound` 白名单边界；`runActOpenBatch` 确认就绪后继续、未就绪只停 open；`opensky_act` 在同一个桌面锁内跑完两阶段并保留最终投影）；`npm run test:offline` 905/905，`test/hook.test.mjs` 3/3，`test/native-host.test.mjs` 16/16，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；完整 `npm run test:all` 曾因本机前台窗口/鼠标变化触发 native-host 的 native/PowerShell 并发对比用例偶发不一致（908/909），对应 native-host 文件单独复测 16/16 通过，与本次改动无关。全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus214`。
- 已知边界：同批只支持 `open notepad` / `open calculator` 后跟 `press`/`type`/`waitFor`，不支持 `resume notepad`、其他应用或 `open` 后带点击；打开阶段若未确认空白/就绪会停在 open 回执；两阶段仍在一次工具调用内顺序执行，总耗时包含两次快照/稳定等待。

构建 `focus213`（Phase 8 第九片：冷启动纯键盘批次的动作前首帧走轻量快照——默认直接最快，不做速度/成本档位）：

- 起点：focus212 已经压掉中间键盘批次的收尾开销，但刚进入会话、旧观察过期或观察被清空时，`runActCall` 仍会先做一次完整带编号 UIA 的首帧快照。纯 `press/type` 批次只靠它建立观察、校验前台与标题，动作后的最终截图才需要给模型看控件，因此前帧继续走编号快照每批约多花 15ms。
- `runtime/tool-act-run.js`：新增 `coldPlainKeyboard` 白名单判断（`press` 只接受动作、效果、文本、重复/按住和窗口绑定；`type` 只接受动作、效果、文本和窗口绑定）；在缺少 `lastSnap` 或缺少观察，以及旧观察过期被静默刷新时，纯键盘批次调用 `annotatedSnap({signal, light:true})` 做 plain 首帧，其余批次、`browser_ref` 输入、点击/拖拽等指针动作和纯查询刷新路径全部保持完整首帧。
- 复用了 focus212 的帧捕获轻量入口：plain 首帧不带 `numbers`、不触发 UIA 回退、不展示控件也不更新窗口快照缓存，只刷新当前观察 ID、前台和标题；动作完成后的收尾快照仍按原路径走 settle + 编号快照，最后给模型的画面和控件表保持完整。
- 测试：`test/runtime.test.mjs` 新增 1 项（冷启动纯键盘 press/type 含 repeat、window 与过期观察刷新走轻量首帧，click 与 `browser_ref` 输入保留完整首帧）；`npm run test:offline` 902/902、`npm run test:all` 906/906，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus213`。
- 已知边界：轻量首帧只覆盖白名单内的纯键盘动作，带有 `browser_ref` 或其他额外目标字段的 `type` 一律回退到完整编号首帧；旧观察过期时的静默刷新也只在纯键盘批次上生效；本轮改动全部在 JS 侧，native host 未动。

构建 `focus212`（Phase 8 第八片：中间安全键盘早执行批次走轻量快照——默认直接最快，不做速度/成本档位）：

- 起点：focus211 已经把早执行批次数量压下来，但每个早执行批次仍完整跑 `waitScreenSettled` 和带编号 UIA 的全量快照。只读基准显示 plain snap 约 10ms、numbered snap 约 29ms、`waitScreenSettled` 约 121ms；如果一批只是中间批次、后面还有排队的键盘步骤，这套完整收尾并不会展示给模型，纯属每批多花约 140ms。
- `runtime/tool-act-prefetch.js`、`runtime/tool-act.js`、`runtime/tool-act-run.js`：`pump` 给早执行批次传入 `hasQueuedSteps` 回调（队列里有待执行安全步骤且条目未被接管、中断或失败才为真）；`startEarly` 只在纯 `press/type` 批次上把它包成 `lightWhen` 一路传到 `runGuardedCall`，按快照时的实时队列状态判断，而不是启动时拍死。
- `runtime/live-call-start.js`、`runtime/live-call-start-batch.js`、`runtime/live-call-start-refresh.js`：纯键盘早执行批次在收尾时若确认仍有排队的下一步，就跳过稳定等待和编号 UIA，只做一次 plain 截图重新绑定观察 ID、标题和前台，并跳过 `browserHint` 与快捷键卡片扫描，供下一步继续校验；没有排队步骤、最后一批、单步早执行、失败/过期/暂停批次仍走原来的完整 settle + numbered 快照，最后给模型的截图和控件表保持完整、稳定。
- `runtime/live-frames-capture.js`：`annotatedSnap({light:true})` 走 plain snap 请求（不带 `numbers`），观察绑定传空控件表，避免 `bindCapture` 因缺少 `items` 回退到 `guard.refreshItems` 再扫一遍 UIA；跳过 `uiaHints` 文本和窗口快照缓存更新，只刷新当前观察。
- 测试：`test/runtime.test.mjs` 新增 2 项（light snap 请求 plain 帧、不触发 UIA 回退并绑定空控件观察；`runGuardedCall` 中间键盘批次跳过 settle 和编号快照、非轻量批次保留完整步骤、pointer 批次不咨询 light 回调）；`test/act-prefetch.test.mjs` 保持 27 项，补断言单步早执行与最后一批不复用轻量路径、首步在途时排队的中间批次标记轻量、pointer 早执行不请求轻量路径。`npm run test:offline` 901/901、`npm run test:all` 905/905，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus212`。
- 已知边界：轻量路径只覆盖纯 `press/type` 安全前缀，并且只在快照时已有解析完的排队步骤才生效；模型流来得慢、下一批步骤还没到齐时会走完整路径，不会为了省等待而提前结束收尾；跳过中间批次的 settle 只在下一步仍是安全键盘动作时成立，最后一批照常等稳定并编号，若流中断、参数变化或真实调用接管导致排队步骤折回剩余批次，剩余批次仍会重新走完整快照。

构建 `focus211`（Phase 8 第七片：流提交结束后跳过剩余攒批等待 + 批次诊断——默认直接最快，不做速度/成本档位）：

- 起点：focus210 给后续批次加了 15ms 攒批窗口，但收到 DSH `assistant/message` 的 `committed` 结束帧之后不会再有新的参数分片，此时继续等窗口只会白拖；另外 `act-prefetch` 诊断只有步骤数，看不出合并成了几批。
- `runtime/tool-act-prefetch.js`：收到 `committed` 且 `eventType:"assistant/message"` 的结束帧时，给该消息里的预执行记录标记 `streamEnded`。若攒批定时器还挂着且没有在途批次，立即清掉定时器并把队列里的步骤一次发车；若前一批早执行还在途，等它落定后 `pump` 看到 `streamEnded` 直接启动队列，不再进攒批窗口。真实调用先到（`take`）、流中断、参数不一致、执行失败和释放仍会清掉定时器与队列，未启动步骤折回真实调用的剩余批次。`abandoned` 等非提交结束帧仍走原来的中断警告，不标 `streamEnded`。
- 诊断：`runtime/diagnostics.js` 的 `appendDiag` 白名单增加 `batches`；`runtime/tool-act.js` 的 `act-prefetch` 日志新增数字型 `batches`（早执行批次数），未命中记 `batches:0`，仍然只有数字/布尔值，不含参数或窗口文本。
- 测试：`test/act-prefetch.test.mjs` 增至 27 项，新增“提交结束帧跳过剩余攒批窗口”的待发定时器场景和首步在途场景；真实调用接管折回剩余批次用例改为在结束帧前调用，继续覆盖 `take` 清理路径；诊断用例断言 `batches` 为 1/0。`npm run test:offline` 899/899、`npm run test:all` 903/903，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus211`。
- 已知边界：跳过攒批只针对 `committed` 的 `assistant/message` 结束帧，开放流式期间仍按 15ms 窗口攒批；提前发车的队列仍受既有安全键盘前缀白名单和步骤校验约束，`enter`、保存/关闭类键、坐标/区域动作、`repeat/each` 仍不早执行。

构建 `focus210`（Phase 8 第六片：后续早执行批次短攒批窗口——默认直接最快，不做速度/成本档位）：

- 起点：focus209 已经能把队列里的安全步骤合并执行，但上一条早执行批次刚结束时只要有一步在队列里就立刻发车；模型紧接着吐出的下一步只能另起一批，又多一次快照和稳定等待。
- `runtime/tool-act-prefetch.js`：首条早执行批次仍然到达即启动，不加等待；后续批次在已有早执行记录时先等一个 15ms 攒批窗口（`coalesceMs` 默认 15，定时器 `unref`），窗口内陆续到达的安全步骤直接并入同一队列，不重置计时，到点后仍攒成一批启动。真实调用接管（`take`）、流中断、`block-end` 参数不一致、执行失败和插件释放都会清掉攒批定时器与队列，未启动步骤折回真实调用的剩余批次，不会偷偷多跑。`createActTool` 仅增加内部 `deps.prefetchCoalesceMs` 供测试注入较长窗口，生产默认仍是 15ms。
- 测试：`test/act-prefetch.test.mjs` 增至 25 项，新增“攒批窗口内到达的步骤并入待发批次”和“窗口内真实调用接管时排队步骤折回剩余批次”两项；连续键盘前缀等原有计时用例改为等待实际批次状态，避免 Windows 15ms 定时器粒度造成的毛刺。`npm run test:offline` 897/897、`npm run test:all` 901/901，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus210`。
- 已知边界：后续批次固定多等最多 15ms 换合并机会，流已经结束时若真实调用先到，会直接取消等待并把剩余步骤交给真实调用；首步仍然到达即跑，不受窗口影响；早执行范围仍限于连续安全键盘前缀和单独首步 `click`，不扩展到 `enter`、保存/关闭组合键、坐标/区域动作或 `repeat/each`。

构建 `focus209`（Phase 8 第五片：排队安全步骤合并成批早执行——默认直接最快，不做速度/成本档位）：

- 起点：focus208 的连续安全键盘前缀已经能在参数流中提前跑，但每个步骤各走一次 `runPrepared`，每一步都重复一次快照与稳定等待；模型参数流里后几步到达时，前面步骤仍在跑，队列只能一步步消费。
- `runtime/tool-act-prefetch.js`：`pump` 在有早执行批次未结束时只排队不启动；当前批次完成后，把队列里已经到齐的全部安全步骤作为一个批次一次启动（首步仍是到达即启动，后续批次按当前已到达步数成批执行）。流在批次启动前结束、取消、失败或中断时，未启动队列仍然折回真实调用的剩余批次，不额外拆调用；批次记录保存规范化后的 `steps` 数组用于最终校验，失败/中断/超时仍清空队列并保留歧义警告。
- `runtime/tool-act.js`：`startEarly` 接受 `steps` 数组并走一次 `planRound`/`runPrepared`；真实执行把已执行批次展平成步骤列表逐项 `canonicalStep` 校验，早执行命中诊断按实际步骤数记录；多批次合并回执按步骤总数生成标题，失败提示按已执行步骤数计算步号；`screenshot:"none/always"` 和 pointer/region 的 `StaleObservation` 偏移继续按总早执行步数生效。
- 测试：`test/act-prefetch.test.mjs` 增至 23 项，新增“首步在途时到达的两步合并为一次后续批次”用例，并把多步前缀、失败、参数变更、非指针剩余步骤等场景更新为验证批量早执行。`npm run test:offline` 895/895、`npm run test:all` 899/899，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus209`。
- 已知边界：早执行仍只覆盖连续安全键盘前缀和单独首步 `click`，`enter`/保存/关闭类键、坐标/区域动作、`repeat/each` 仍留在流后；批次必须等上一条完成才能启动，因此模型流极快时仍可能只赶上一批；早执行不等外层工具管线，仍依赖 DSH 0.3.x 的 `agent/assistant-stream` 契约。

构建 `focus208`（Phase 8 第四片：连续安全键盘前缀流式预执行 + 早执行命中诊断——默认直接最快，不做速度/成本档位）：

- 起点：focus207 只提前执行 `steps[0]`，而日常键盘批处理（全选 → 删除 → 输入、Ctrl+A → 输入 → 回车前）通常前几步都是安全键盘动作；只做首步时后面几步仍要等整段工具参数流结束。
- `runtime/tool-act-prefetch.js`：`scanEarlySteps` 按 JSON 前缀解析 `steps` 数组里当前所有完整对象；`earlyPrefix` 计算连续安全键盘前缀（`press` 安全键 / 单行 `type`，遇到 `enter`、保存/关闭组合键、带换行文本、pointer/region、`repeat/each` 等立即截断）；首步 `click` 仍兼容 focus207 的单步早执行，但不会向后扩展成多步前缀。`createActPrefetcher` 改为按前缀顺序 `pump`：上一步完成后、且流未结束/未取消/未失败时再启动下一步；流结束得更快时未启动的队列直接折回剩余批次，不额外拆调用；`block-end` 参数变化、取消、失败、流中断和 15 秒无活动超时都会清空队列、中止进行中的动作并保留歧义警告；每收到新参数分片会刷新超时阈值，避免长参数流被误判为孤儿。
- `runtime/tool-act.js`：真实执行按顺序校验已提前跑过的全部前缀步骤（`canonicalStep` 逐项比对），全部命中才复用；单步回执保持原样，多步在流中跑完时合并为一条带最后一步新截图/观察的回执，多步前缀 + 剩余批次也合并成一次工具结果；首步之后任何步骤失败、参数变更、取消或流中断都跳过剩余步骤并提示核对屏幕；`screenshot:"none"` 去掉最终截图与投影，`"always"` 能补回被 auto 省略的帧。新增数值型 `act-prefetch` 诊断：`{type:"act-prefetch", reused, steps, elapsedMs, ms}`，只记录命中与否、提前步数、早执行耗时和真实调用等待耗时，不写参数或窗口文本。
- 测试：`test/act-prefetch.test.mjs` 从 13 项扩到 22 项，新增连续键盘前缀逐分片启动与合并、未启动队列折回剩余批次、前缀截断规则、第二步失败/参数变更、多步流中断警告、命中/未命中诊断无敏感文本、多步前缀 + 剩余提交键合并、多步 `screenshot:"none"` 去图。`npm run test:offline` 894/894、`npm run test:all` 898/898，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus208`。
- 已知边界：连续前缀只覆盖 `press` 安全键和单行 `type`，`enter`/保存/关闭类键、坐标/区域动作、`repeat/each` 等仍留在流后剩余批次；每个提前步骤仍是独立的 `runPrepared` 调用（各带一次截图/稳定等待），收益来自与模型参数流的时间重叠，流很快结束时只复用已经启动的步骤，其余折回一批；首步预执行仍不等外层工具管线，只做本地 `planRound` 校验和白名单；真实流式事件触发仍依赖 DSH 0.3.x 的 `agent/assistant-stream` 契约，未改宿主。

构建 `focus207`（Phase 8 第三片：`opensky_act` 流式首步预执行——默认直接最快，不做速度/成本档位）：

- 起点：日常外层模型直接调用 `opensky_act`，DSH 要等整段工具参数流结束才执行工具；而首步动作通常在参数流前几个 chunk 就完整了。若在流式阶段先做掉安全首步，模型还在生成后续参数或收尾时，桌面动作已经在跑。
- 新增 `runtime/tool-act-prefetch.js`（登记 `runtime/manifest.js`）：`scanEarlyStep` 用轻量 JSON 前缀扫描从原始参数流前缀里提取 `steps[0]`；`earlyEligibility` 只放行低爆炸半径的 `effect:"none"` 首步（安全按键如 tab/escape/方向键/ctrl+a/c/v/x/z/l 等，`type` 非空且不含换行，`click` 限定元素目标或已知 `monitor` 的坐标）；`canonicalStep` 稳定序列化比对早执行与最终参数；`createActPrefetcher` 通过 `ctx.on('agent/assistant-stream')` 跟踪 `tool-call-delta`/`block-end`/`finish`，只预执行同一助手消息里的第一条 tool call，`block-end` 参数与 delta 不一致时取消或中止，流中断/结束异常/15 秒未被真实调用消费时写 `live.log` 并留下 orphan 警告。坐标点击会在 `steps` 之后继续扫描前缀，等 `monitor` 字段到位再启动。
- 修改 `runtime/tool-act.js`：真实 `execute` 按 `callId` 一次性取回预执行结果，绝不重复执行首步；单步直接复用缓存回执（`screenshot:"none"` 去掉图，`screenshot:"always"` 补回被 auto 省略的截图，保持投影）；多步在流结束后只跑剩余步骤，并在首个 pointer/region 动作前截断报 `StaleObservation`，不点击模型没见过的新界面；参数在早执行后变化、调用取消、早执行失败或流中断时都跳过剩余步骤并明确提示“首步可能已执行，先核对屏幕”，下一次 `opensky_act` 强制刷新快照。`runtime/plugin-host.js` 的 `onDispose` 改为多钩子；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus207`。
- 测试：新增 `test/act-prefetch.test.mjs` 13 项（跨分片解析与 monitor 先后顺序、单步早执行复用、多步合并与新截图、pointer 边界、第一条 tool call 限制、流失败 orphan 警告与快照刷新、取消传播、参数变更/校验失败不重跑、早执行失败不重试）。`npm run test:offline` 885/885、`npm run test:all` 889/889，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。
- 已知边界：只预执行第一条 tool call 的低风险 `effect:"none"` 首步，提交/保存/关闭类快捷键、带换行的 `type`、缺少 `monitor` 的坐标点击仍走完整批次；首步预执行不等外层工具管线（只做本地 `planRound` 校验和白名单），且早执行后的剩余批次不再复用新观察做 pointer/region 动作；真实参数流是否触发 `agent/assistant-stream` 仍以 DSH 宿主实现为准（本包按 DSH 0.3.x 事件契约订阅，未改宿主）。

构建 `focus206`（Phase 8 第二片：屏幕稳定等待改为像素容差判定——默认直接最快，不做速度/成本档位）：

- 起点：focus205 只读基线量出活动窗口下 `runner.waitScreenSettled` p50 486.7ms，几乎每次变更都打满 480ms 上限。原因是严格哈希把光标闪烁、转圈、流式文字等小像素变化也当成“未稳定”，窗口只要还在动就一直等到超时。
- 新增 `runtime/live-settle-diff.js`（登记 `runtime/manifest.js`）：`parseSettleSample` 解析 host 返回的 `<hwnd>:{X=...,Y=...,Width=...,Height=...}:<hash>` 拿到采样矩形；`toleranceSettle` 用一次 `settleSample` 取基准并 `markScreen`，等到默认最小等待 90ms 后用 `diffMark` 比较整帧像素差，变化像素不超过 `max(400, 总面积 × 0.15%)` 就视为稳定；还差得多就重设基准，每 30ms 复查一次，直到稳定或 480ms 上限；前后台窗口的 hwnd 或矩形变了会重新取基准，取消信号照旧穿透。
- `runtime/live-hints-settle.js`：仅默认自适应路径（未设 `liveSettleMs`、未设 `DSH_OPENSKY_LIVE_SETTLE`）优先走容差路径；显式配置延迟、缺少 `markScreen/diffMark/foreground` 或采样格式不符时回退原来的严格哈希循环，保持旧行为。容差路径不声明 `_settleSampleReuse`，因为最后一帧来自 `markScreen` 而不是 `settleSample`，后续快照照常重新取帧（约 30ms）。
- 实测：同机只读基准 `node test/bench-phases.mjs`（Windows 11、rust host、2880×1920，前台仍为活动的豆包窗口）：`runner.waitScreenSettled` p50 从 486.7ms 降到 **111.4ms**（min 106.5、p90 127.4、max 131.2），单次变更调用省约 375ms；同轮 `runner.annotatedSnap` p50 29.7ms、`settleSample auto` p50 5.6ms。前台内容变化大时数值会浮动，但不再无条件拖到 480ms。
- 测试：`test/runtime.test.mjs` 新增 5 项（采样格式解析；容差稳定且不复用旧样本；帧间仍有大变化时重设基准再判定；采样中前台切窗口后重新取基准；不支持的输入回退与超时边界）。`npm run test:offline` 872/872、`npm run test:all` 876/876，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；本轮未改 Rust 与 PowerShell host，`scripts/bin/openskyd.exe` 保持 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus206`。
- 已知边界：只有默认自适应路径使用容差判定；`live.settleMs` 或环境变量显式设定时仍按严格哈希等待。大面积动画或窗口切换会继续等到稳定或 480ms 上限；容差路径每次采样要额外做一次 `markScreen` 和 `diffMark` 整帧比较，且最终快照不再复用采样帧。

构建 `focus205`（Phase 8 第一片：全链路分段计时埋点 + 真机只读基线——默认直接最快，不做速度/成本档位）：

- 起点：focus204 之后用户跳过真机复测，要求按“动作执行、观察读取、端到端任务耗时与成功率”三层同口径把 dsh-opensky 做到全面超越 `对话.txt` 里的插件。要优化先得知道时间花在哪：现有 live.log 只有 snapshot 的基础字段，`opensky_act` 只有外层 elapsedMs，没有分段数据；本轮先把微秒级分段计时埋进当前链路，并在本机跑一轮只读基线。
- `driver.js`、`runtime/driver-host-rpc.js`：构造函数初始化 `rpcTrace`，每次 RPC 完成（含失败）追加 `{t,a,ms,ok}`，上限 4000 条；`runtime/driver-capture-snap.js` 的 `snap` 固定向 host 传 `timings: true`，并把 host 返回的 `timings` 透传出来（native 与 PowerShell host 本来就支持 `prep/capture|start/uia/hash/render`）。
- 新增 `runtime/perf-trace.js`（登记 `runtime/manifest.js`）：`snapshotPerf` 汇总 `captureFrame` 的 `prev/acquire/gate/save/bind/ctl` 各段耗时和 host 各段；`createCallTimer` 提供 guarded batch 的 `stepsMs/zoomMs/settleMs/refreshMs/callMs` 分段。`runtime/live-frames-capture.js` 每次 snapshot 诊断事件写 `perf` 并更新 `lastSnapPerf/snapTrace`；`runtime/live-call-start-batch.js` 在只读与常规返回前写 `host.lastCallPerf`；`runtime/tool-act-run.js` 每次 `opensky_act` 结束写 `act-perf` 事件，包含 `totalMs/preMs/callMs/postMs`、`batchMs/stepsMs/zoomMs/settleMs/refreshMs`、一次调用里的两次 snapshot 总耗时与各段、host 各段，以及按 action 聚合的 `rpcCount/rpcMs/rpcMaxMs/rpcBy`。
- `runtime/diagnostics.js`：`appendDiag` 增加限深 2、键名白名单、只收有限数值并保留 1 位小数的 `perf` 清洗，窗口标题、参数、文本等不会进 live.log；`buildId` 更新为 `focus205`。
- 测试：`test/runtime.test.mjs` 新增 3 项（`appendDiag` 只保留数值 `perf` 并丢弃标题/文本；snapshot 诊断带数值 `perf` 与 host timings；`opensky_act` 的 `act-perf` 正确聚合 snapshot/RPC/分段）；`test/fixes-regression.test.mjs` 与 `test/phase2-structure.test.mjs` 补 snap 请求带 `timings:true` 及返回 timings 的断言。`npm run test:offline` 867/867、`npm run test:all` 871/871，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。
- 真机只读基线：新增 `test/bench-phases.mjs`（`node test/bench-phases.mjs`，只读调用，不注入鼠标键盘）；本机 Windows 11、rust host、2880×1920，前台为豆包窗口，同进程多轮取 p50：IPC 回路 `cursor/foreground/activity/window` 0.1–0.2ms，`listwindows` 0.8ms；`state(uia:false)` 4.5ms、`state(uia:true)` 24.3ms、`uia` 15.4ms、`focus` 3.3ms、`settleSample` 8.4ms；`snap plain` 15.7ms、`snap numbered` 29.7ms；`markScreen` 5.1ms、`diffMarkPair` 15.0ms；`runner.annotatedSnap` 41.6ms（一次 snapshot 内 `acquireMs 50.4`、host `uia 20ms/hash 34ms/render 2ms`）；`guard.before(light)` press 4.1ms、click 0.3ms；`ocr 1024` 两次运行 p50 分别为 328.2ms 与 165.8ms；**`runner.waitScreenSettled` p50 486.7ms（min 480.9 / max 493ms，活动窗口下跑满 480ms 上限）**。
- 结论与已知边界：原生层单项和 RPC 都已是毫秒级，当前单次 `opensky_act` 0.4–1.6s 的最大头是等待屏幕稳定（每次变更调用 480ms 上限），其次是模型主动调用 OCR 的百毫秒级耗时；本轮只做观测，不改 settle/OCR 算法。目标窗口是持续更新的聊天窗口，静态应用下 settle 会短一些，但光标闪烁、动画、视频等活跃窗口同样可能打满；`act-perf/snapshot.perf` 要等下一次真实会话写入 live.log 后才能给出 19:08 同款任务的精确拆账。

构建 `focus204`（Phase 7 第三十一片：`open` 后刷新自家输入基线，修掉记事本自按 `Ctrl+N` 引起的假接管；每个 `opensky_act` 回执附带本地时刻与桌面路径——默认直接最快，不做速度/成本档位）：

- 起点：focus203 真机复测（19:08:18–19:09:18，DSH 显示用时 1 分 0 秒，模型自报约 53 秒，21 个回合，较 18:47 的 83.0 秒缩短约 23 秒）。先确认 focus203 的两处修复都生效：单批六步另存一次走完（`waitFor satisfied after 654ms: title matched`，随后 `waitFor rebound: foreground switched to dialog "另存为" (hwnd 2754578)`，`ctrl+a`、路径输入 41 字符、`enter` 全部执行，没有 `WindowTargetLost`）；点“是(Y)”覆盖保存后回执直接写 `Save dialog closed; active Notepad title is "focus196-test.txt - Notepad"`，不再残留 `BlockedByDialog`。不过这轮又冒出两处可省的浪费：
  - **两次假的“你已接管”**：步骤 5（`type` 三行）与步骤 15（`press ctrl+n`）都在调用后 51ms / 76ms 里立刻返回 `Error: Paused · You took control`，而且两次都紧跟在 `open notepad` 之后，模型只好各插一轮 `get_state` 再继续。原因是记事本重开时会恢复旧标签，`open` 分支的 `prepareNotepadBlank` 会自己按一次 `ctrl+n` 开空白页（步骤 4 还顺带清掉了 2 个路径提示）；这次按键重置了系统空闲计时，却没有像普通 `press` 那样走 `guard.ownInput()`，于是下一回合 `Guard.checkTakeover` 拿旧基线比对，把自家按键误判成用户接管。同一批里如果 `open notepad` 后直接跟 `type`，也会被同样拦下。
  - **两次为补信息跑的 `pwsh`**：模型为了拿桌面路径（步骤 17，`Test-Path`/`GetFolderPath('Desktop')`，约 3.9 秒）和收尾汇报耗时（步骤 20，`Get-Date`，约 2.8 秒）分别多开一轮，因为 `opensky_act` 的回执里既没有当前时间，也没有桌面目录。
- `runtime/engine-perform.js`：`perform()` 在 `open` 成功后（且 `guard.ownInput` 存在时）调用 `guard.ownInput()`，把 `open` 过程中插件自己的按键也记成自家输入，刷新接管判断基线；其它动作仍由各自处理器内部记录。
- `runtime/tool-act-run.js`：导入 `folderPath`，每条 `opensky_act` 回执末尾追加一行 `Local time: YYYY-MM-DD HH:mm:ss (UTC+8). Desktop folder: %USERPROFILE%\Desktop.`（取不到桌面路径时只留时刻）。模型可直接用它计算耗时或拼保存路径，不必再开 `pwsh` 查 `Get-Date` / 桌面目录。
- 测试：`test/unit.test.js` 新增 1 项——模拟 `open notepad` 内部在 clock 1500 按下 `ctrl+n`、下一回合在 clock 2500 且系统空闲 1000ms 时检查：断言 `guard.lastOwnAt === 1500` 且 `guard.checkTakeover()` 不抛错（修复前这里以 1180 < 2500 误报接管）；`test/runtime.test.mjs` 的 open 回执用例补断言 `Local time` 与 `Desktop folder` 行。`npm run test:offline` 864/864、`npm run test:all` 868/868，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus204`。
- 已知边界：只在 `open` 成功后刷新输入基线，其它动作仍按原有路径记录；`open notepad` 遇到恢复的旧标签仍要先清提示再按 `Ctrl+N`，因此打开本身需 2–4 秒，这是保证空白页的安全成本；回执里的 `Local time` 是本次调用结束时的本地时间，桌面路径按用户目录或 OneDrive 下的 `Desktop` 是否存在来取，不能覆盖被组策略重定向到别处的桌面；需完全退出 DSH 重启加载 `focus204` 后复测。

构建 `focus203`（Phase 7 第三十片：`waitFor` 重绑定先等 `#32770` 对话框真正显示并稳定、保存完成后清掉过时的 `BlockedByDialog` 反射——默认直接最快，不做速度/成本档位）：

- 起点：focus202 真机复测扩展版验收任务（同一个 5 步验收外加重开记事本、新空白页输入三行并另存桌面 `focus196-test.txt`；18:47:49–18:49:12，总耗时 83.0 秒、21 个回合，文件 18:48:46 落盘且内容正确）。这轮验证了几项 focus201/202 的改动：关记事本时这次真的弹出了保存确认框，模型在同一批里点“不保存”并关掉计算器（`Closed window "计算器" (hwnd 4458270)`，跨应用任务窗口与关窗轮询都生效），没再出现 `TaskWindowChanged` 或 `StaleObservation`。但 focus200 的单批另存六步走到第 4 步被拦下：`waitFor` 标题匹配后返回了对话框，重绑定也打印了 `waitFor rebound`，可紧接着 `press ctrl+a` 报 `WindowTargetLost: target window hwnd 329836 ("另存为") exists but is not visible (hidden)`——真机里 `#32770` 对话框被报告为前台时还处在创建阶段，`driver.window()` 仍是 `visible:false`，尺寸也从初始的 1418×949 变成 1440×960。模型只好再用 `wait | get_state`、重新 `ctrl+a + 路径 + enter`、再点“是(Y)”，多花 3 个回合；随后 `click(id=3)` 的返回里，批次反射还留着一条过时的 `BlockedByDialog：另存为` 与“保存完成”回执互相打架（批次末尾截图刚好抓到正在关闭的另存为框）。
- `runtime/engine-wait-rebind.js`：新增 `settleDialog` 辅助——重绑定前先每 60ms 轮询一次 `driver.foreground()` 与 `driver.window({hwnd})`，直到对话框 `visible !== false && iconic !== true` 且连续两次读到同一 rect（上限 900ms），用稳定后的前景数据安装观察并更新任务窗口；期间焦点转移、窗口消失或超时未稳定都返回 null，退回原来的 fail-closed `StaleObservation`。
- `runtime/tool-act-run.js`：`noteCompletedSave` 在写入“保存已完成”回执时，若 `res.reflection` 仍是 `BlockedByDialog`，把它改写为 `Changed / Continue` 并清空消息，返回文本不再同时出现“直接汇报”和“先处理弹窗”。
- 测试：`test/fixes-regression.test.mjs` 新增 2 项（对话框先隐藏、rect 从预显示值变成最终值时，单批键盘步骤等稳定后才继续且不报过时；对话框始终不可见时重绑定放弃、`ctrl+a` 不执行并走 `StaleObservation`，轮询在约 900ms 内有界）；`test/runtime.test.mjs` 的保存完成用例补上带 `BlockedByDialog` 反射的场景并断言回执里不再残留。`npm run test:offline` 863/863、`npm run test:all` 867/867，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus203`。
- 已知边界：对话框稳定判定是“可见且 60ms 内 rect 不变”，最长等 900ms；弹出即被立即关闭的对话框不会重绑定；覆盖已有文件时仍会停在“确认另存为”，由模型点“是(Y)/Yes”后再汇报；18:47 真机日志里另有约 15 秒花在 `flow_progress`（dsh-flow 的进度工具，没有结构化计划时 7 次 update 均报错）以及两次 `pwsh Get-Date` 记耗时、一次 `pwsh` 取桌面路径，这些不属于 dsh-opensky 回合；需完全退出 DSH 重启加载 `focus203` 后复测单批另存。

构建 `focus202`（Phase 7 第二十九片：关窗回执短暂轮询、记事本恢复标签文案——默认直接最快，不做速度/成本档位）：

- 起点：focus201 真机复测同一条 5 步验收任务（18:33:54–18:34:41）：总耗时 47.3 秒、13 个模型回合（上一版 134.6 秒、26 回合），其中模型等待约 34.9 秒（含最终答复 7.5 秒）、工具 11.6 秒。计算器、记事本输入/拖选替换/清空重输、最大化/还原/移动、关记事本、关计算器都在 13 回合内完成，不再追“不保存”弹窗（按指引如实写“未出现保存确认框”），未再出现 `TaskWindowChanged` 或 `StaleObservation`。唯一白跑的一轮：`window_control close` 关计算器时 180ms 后单次检查窗口仍在，回了 “Sent close … still open”，模型多调一次 `list_windows` 确认（约 1.9 秒模型时间加一次工具往返），实际窗口随后就消失了。
- `runtime/engine-perform-window.js`：`window_control close` 改为先等 180ms、再每 120ms 轮询一次窗口是否已消失，最长约 900ms；已消失回 `Closed window "…" (hwnd …).`，仍存在才回原来的 “still open — inspect for a save/confirm dialog”；真正被确认框挡住的窗口仍走 still open 分支。
- `runtime/notepad-open-ready.js`：新开记事本提示 “restored tabs were left untouched” 改为 “restored old tabs may stay in the tab bar, untouched — keep the new blank tab active.”，对应真机上最大化后标签栏露出旧标签（lex.html / vi.html）让模型停顿确认的情况。
- 测试：`test/window-monitor.test.mjs` 新增 2 项（260ms 后才消失的窗口会被后续轮询确认并回 Closed window；始终不消失的窗口约 900ms 后回 still open 且轮询有界）；`test/runtime.test.mjs` 扩展记事本提示文案断言。`npm run test:offline` 861/861、`npm run test:all` 865/865，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus202`。
- 已知边界：关窗轮询只在窗口对象真正销毁后回 Closed window，若应用关闭时弹确认框，会多等约 0.7 秒才回 still open；记事本单批另存（focus200 的 `waitFor` 重绑定）仍未在真机跑到保存成功；需完全退出 DSH 重启加载 `focus202` 后复测。

构建 `focus201`（Phase 7 第二十八片：跨 `open` 保留多个任务窗口、只读查询自动刷新过期观察、关闭窗口无保存确认框时不追查——默认直接最快，不做速度/成本档位）：

- 起点：用户用一条 5 步验收任务（计算器表达式 → 记事本输入三行/拖选替换/清空重输 → 最大化还原移动 → 关闭记事本点“不保存” → 关闭计算器）真机复测 focus200：总耗时 134.6 秒、26 个模型回合，前 8 个回合在 32 秒内就完成了全部核心操作，后面约 103 秒耗在三件事上——新版记事本（11.2607.14.0，Windows 11 25H2）关闭时直接关掉、不弹“不保存”确认框，模型用 10 个回合反复重开记事本、翻 TabState、查版本、点设置菜单；`window_control close` 关计算器时因第二个 `open notepad` 把任务窗口集合清成只剩记事本而被 `TaskWindowChanged` 拒绝（损失约 9 秒）；收尾时 `pwsh` 之后的一次只读 `list_windows` 又因前台变化报 `StaleObservation` 白跑一回合（约 2.7 秒）。
- `runtime/live-task-window.js` 与 `runtime/tool-act-run.js`：`open` 不再 `resetTaskWindows()` 清空已绑定的任务窗口，而是保留旧窗口、复位关闭标记，新打开的窗口加入集合；`prepareTaskCall` 对含 `open` 的批次直接放行（可从宿主窗口发起），`rememberOpenedTaskWindow` 在全部任务窗口关闭后再次打开应用时复位 `taskWindowsClosed`。同一任务里先开计算器再开记事本后，`window_control` 仍可对计算器的 hwnd 操作/关闭；普通步骤仍要求前台属于任务窗口，外来窗口继续 `TaskWindowChanged`。
- `runtime/tool-act-run.js`：只含 `get_state` / `list_windows` 的查询批次在发送前用 `guard.verifyObservation` 自检，观察已过期或前台已变（刚跑过 PowerShell、窗口刚关闭等）时静默重新取首帧并带新截图返回，不再返回 `Nothing executed / StaleObservation` 让模型多跑一回合；混合批次和改状态批次保持原有 fail-closed。
- `runtime/plugin-contracts-act-instructions.js` 与 `runtime/notepad-open-ready.js`：act 指引补充“同一任务 open 过的多个应用窗口都算任务窗口”“关闭窗口后没有弹保存确认框（新版 Win11 记事本常直接关掉）就按‘未出现保存确认框’如实汇报并继续，不要重开重试、翻设置或查 TabState/版本”“回执已确认成功的动作（Closed window、保存完成、最大化/移动/关闭）直接汇报，完成最后一步后不要再调 PowerShell、list_windows 或 get_state 复核”；记事本空白页提示改为“任务要求保存才走单批另存 6 步，不要求保存就只输入/编辑”。指令文件保持 9 行。
- 测试：`test/runtime.test.mjs` 把 `open` 用例改为断言保留旧任务窗口、新增 1 项只读查询过期观察静默刷新并扩展记事本提示断言；`test/window-monitor.test.mjs` 新增 1 项（计算器 + 记事本多个任务窗口并存、外来前台仍被拒、全部关闭后再次 open 恢复集合）并断言新增指令文案。`npm run test:offline` 859/859、`npm run test:all` 863/863，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus201`。
- 已知边界：多应用任务窗口只在同一次 act 会话（120 秒空闲过期、出错重建）内保留；`open` 批次仍按原有规则单独占一轮；只读自动刷新仅覆盖 `get_state` / `list_windows`，带坐标/控件的只读动作仍要求基于最新截图；新版记事本关闭不弹保存确认框属于系统行为，插件只做到不追查并如实汇报，不能替用户触发该对话框；需完全退出 DSH 重启加载 `focus201` 后用同一验收任务和记事本另存任务复测。

构建 `focus200`（Phase 7 第二十七片：`waitFor` 命中标题后把同批后续键盘步骤重绑定到同进程标准对话框，另存一次 `opensky_act` 做完——默认直接最快，不做速度/成本档位）：

- 起点：focus199 真机复测记事本三行另存已降到 13.47 秒、4 个模型回合、3 次 `opensky_act`：模型等待合计 7.44 秒（56%），工具调用 6.00 秒（`open notepad` 3.89 秒、`type + ctrl+shift+s` 1.36 秒、`ctrl+a + 路径 + 回车` 0.74 秒）。剩下最大的一块是另存被拆成两轮：`waitFor` 等到“另存为”对话框后，前景窗口已变，本批后续键盘步骤会被 `StaleObservation` 拦下，模型只能新起一轮（约 2.2 秒模型等待 + 一次工具往返）再输入路径。
- 新增 `runtime/engine-wait-rebind.js`（登记 `runtime/manifest.js`）：`rebindAfterWaitFor(engine, roundObs, taskTarget, expect, check)` 仅在 `waitFor` 带非空 `expect.title`、成功后前台窗口与批次观察窗口不同、新窗口为 `#32770` 且 pid 与观察 pid 相同的前提下，为对话框安装无 items 的观察（不扫 UIA、不向模型暴露该对话框坐标/token），并把 `taskTarget.hwnd` 更新为对话框 hwnd、追加 `waitFor rebound: ...` 备注；异进程或非对话框窗口返回 null，保持原有 `StaleObservation`。
- `runtime/engine-steps.js`：`waitFor` 成功分支在 `strict` 且 `expect.title` 非空时调用重绑定，用新观察继续执行本批剩余键盘步骤；已有 `interfaceChanged && (pointerAction || regionAction)` 拦截保持不变，重绑定后指针动作仍会被拒。
- `runtime/tool-act-run.js`：`noteCompletedSave` 增加 `steps` 参数，批次内出现过 `Ctrl+Shift+S` 且结束时前台已回到 Notepad 具体文件名窗口，同样追加“保存已完成，直接汇报，不要 PowerShell、read 工具或额外 get_state 复核”回执；批次停在对话框或确认框时不误报。
- `runtime/notepad-open-ready.js`、`runtime/plugin-contracts-act-instructions.js`：空白页提示改为一次 `opensky_act` 6 步（type 全部行 → `press ctrl+shift+s` → `waitFor`（`expect.title` 另存为，英文 Save As；`intervalMs` 80、`timeoutMs` 2500）→ `press ctrl+a` → type 完整路径 → `press enter`），说明 `waitFor` 命中标题后同进程 `#32770` 对话框会把本批后续键盘步骤重绑定；指令文件保持 9 行。
- 测试：`test/fixes-regression.test.mjs` 新增 2 项（`waitFor` 标题命中同进程 `#32770` 后同批继续 `ctrl+a`/输入/回车，不报 `StaleObservation`；异进程 `#32770` 与同进程普通窗口不重绑定且仍报 `StaleObservation`）；`test/runtime.test.mjs` 新增 1 项（单批完成另存结束后追加保存完成回执）并扩展新开记事本提示断言。`npm run test:offline` 857/857、`npm run test:all` 861/861（首次 `test:all` 出现 1 例未复现的偶发失败，其后两次完整运行均为 861/861），`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus200`。
- 已知边界：重绑定依赖 `waitFor` 标题先命中（`timeoutMs` 上限 2500 毫秒），超时则按原逻辑看新截图重新规划；只重绑定同 pid 的 `#32770` 对话框，不放开到同 pid 普通窗口或其他进程；重绑定后不刷新对话框 UIA 控件表，对话框内的定位仍靠键盘动作；覆盖已有文件时仍会停在“确认另存为”确认框，由模型看新截图点“是(Y)/Yes”后汇报；需完全退出 DSH 重启加载 `focus200` 后真机复测。

构建 `focus199`（Phase 7 第二十六片：去掉打开前探查、`Ctrl+Shift+S` 后等待另存对话框、覆盖确认完成回执与禁止 `read` 工具复核——默认直接最快，不做速度/成本档位）：

- 起点：focus198 真机记事本三行另存耗时从 28 秒降到 21 秒（截图显示 21 秒）。日志拆解剩余空转：step1 模型先用 `list_windows + get_state` 探查约 2 秒，实际 `open notepad` 本身会处理全部情况；step3 同批 `type + press ctrl+shift+s` 的截图抢在“另存为”对话框出现之前拍到，模型 step4 再探查时触发 `StaleObservation` 并白耗约 2.5 秒；step5 回车后弹出“确认另存为（要替换它吗?）”，step6 点“是(Y)”后守卫误把过渡中的另存为窗口报成 `BlockedByDialog ("另存为")`，且保存完成回执只识别“另存为”标题、不识别“确认另存为”，模型 step7 又调用 `read` 工具读文件并耗掉约 2.9 秒。
- 新增 `runtime/live-save-dialog.js`（登记 `runtime/manifest.js`）：`waitForSaveAsDialog(host, signal, maxMs = 1200)` 在批次以 `press ctrl+shift+s`（含 `control+shift+s`）结尾或其后只有只读步骤时，短轮询前台窗口，发现 `#32770` 或“另存为 / Save As / Save a Copy / 另存副本”即停止，最多等 1.2 秒；`live-call-start.js` 的 `startCall` 增加可选第 4 参数并传给 `runGuardedCall`，`live-call-start-batch.js` 在动作有变更时调用等待函数，然后才做稳定性采样和截图。其它调用和只读批次行为不变，`live-call-start.js` 52 行、`live-call-start-batch.js` 83 行，均在结构预算内。
- `runtime/tool-act-run.js`：批次尾部 `Ctrl+Shift+S` 时传递 `waitForSaveDialog: true`；另存完成回执标题识别扩展为“确认另存为 / Confirm Save As / 另存为 / Save As / Save a Copy / 另存副本”，识别到保存完成后清掉由关闭过渡产生的 `BlockedByDialog` 提示，并明确要求“不要用 PowerShell、read 工具或额外 get_state 复核”。
- `runtime/notepad-open-ready.js` 与 `runtime/plugin-contracts-act-instructions.js`：新开记事本提示补充“文件已存在时点 是(Y)/Yes，随后直接汇报，不要用 read 工具、PowerShell 或额外 get_state 验证”；`opensky_act` 指引补充“用户要打开/再打开记事本或计算器时首轮直接只发 open，不要先用 list_windows/get_state 探查”。指令文件保持 9 行。
- 测试：`test/runtime.test.mjs` 新增 2 项（`waitForSaveAsDialog` 前台轮询与超时；`opensky_act` 仅在 `Ctrl+Shift+S` 结束批次时请求等待另存对话框），并扩展另存完成用例覆盖“确认另存为”标题与过滤陈旧 `BlockedByDialog` 提示。`npm run test:offline` 854/854、`npm run test:all` 858/858，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus199`。
- 已知边界：另存对话框等待仅针对批次中最后一段 `Ctrl+Shift+S`，若快捷键本身被拦截或超时仍返回当时截图；覆盖已有文件仍由模型确认“是(Y)/Yes”，不自动替用户覆盖；保存完成回执仍按常见中英文窗口标题识别；“文件已存在”验收场景需要重启加载 `focus199` 后再次用现有桌面文件复测实际耗时。

构建 `focus198`（Phase 7 第二十五片：记事本启动旧路径提示自动清理、另存完成回执与去掉批次尾部 `wait + get_state`——默认直接最快，不做速度/成本档位）：

- 起点：focus197 真机复测记事本三行另存仍耗时 28 秒。日志拆解显示 9 个外层模型回合里，记事本启动恢复用户旧未保存标签并连续弹出两条内嵌“系统找不到指定的路径 / 找不到文件”提示，消耗 step2–step5 共 4 个回合约 10 秒；`press enter` 关不掉内嵌提示（需 UIA Invoke）；模型还在 step6/step7 每批尾部自带 `wait + get_state`，并在保存后用 `pwsh` 验证桌面文件（约 3 秒）。
- 新增 `runtime/notepad-open-ready.js`（登记 `runtime/manifest.js`）：新打开或回退打开记事本后，轮询同进程 Notepad 窗口前景与 UIA，识别“系统找不到指定的路径 / 找不到…文件 / The system cannot find…”提示并 Invoke 其 `确定`/`OK` 按钮（最多 10 次），不碰恢复出来的旧文档；遇到未知对话框或其他窗口抢前台立即放弃并返回可观察提示；清完提示后若标题不是空白（`无标题`/`Untitled`）只按一次 `ctrl+n`，确认新前景标题为空白才返回空白页专用提示，否则退回手动确认提示。`runtime/engine-perform-open.js` 调用该辅助函数，仍保持 49 行结构预算。
- `runtime/tool-act-run.js`：记录动作前前景标题；若前一刻是“另存为 / Save As / Save a Copy / 另存副本”对话框、动作后前景回到 Notepad 且标题是具体文件名（非空白），在结果里追加“保存已完成，直接汇报，不要 PowerShell 或额外 get_state 验证”的回执；不改动作结果本身，也不放宽任务窗口或策略。
- `runtime/plugin-contracts-act-instructions.js`、`runtime/plugin-contracts-instructions.js`、`runtime/live-contract.js`：把记事本恢复提示更新为“插件已自动清理并切空白页；若仍看到提示先点确定/OK 再 Ctrl+N”，明确每批末尾不要再加 `wait + get_state`（调用自带最新截图），另存对话框关闭后直接汇报、不要用 PowerShell 重复核对。
- 测试：`test/runtime.test.mjs` 新增 3 项（连续两条旧路径提示自动 Invoke 并 Ctrl+N 到空白页并断言新提示；未知保存对话框拒绝自动操作且不按任何键；另存为对话框关闭后 `opensky_act` 回执提示保存完成）；更新回退提示旧断言。`npm run test:offline` 852/852、`npm run test:all` 856/856，`test/smoke.mjs`、`test/integration.mjs`、`test/live-wiring.mjs` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus198`。
- 已知边界：只自动清理 Notepad 进程内与旧路径/找不到文件提示匹配且带可 Invoke `确定`/`OK` 按钮的提示；未知弹窗、其他应用抢前台或按 Ctrl+N 后仍非空白页会停手并提示人工确认；“另存为”回执按标题识别，中文/英文常见标题之外的保存对话框只走原有提示；需要完全退出 DSH 重启加载 `focus198` 后用记事本三行另存场景复测实际耗时。

构建 `focus197`（Phase 7 第二十四片：`opensky_act` 首轮过期观察自动刷新、跨回合接管基线重基准、任务进程模态对话框放行与批量保存提示——默认直接最快，不做速度/成本档位）：

- 起点：focus196 真机计算器 7 秒完成，但记事本写入并另存桌面耗时 30 秒。日志拆出三段非模型空转：跨回合旧 observation 已过期 35.94 秒，首轮 `opensky_act get_state` 直接返回 `StaleObservation`；上一回合 `Guard.lastOwnAt` 残留，用户刚在 DSH 发消息后首个 `list_windows` 30 毫秒内误报 `Paused · You took control`；记事本“另存为”对话框（类 `#32770`，与 Notepad 同 PID）不在任务窗口表里，截图门控报 `TaskWindowChanged`，模型退回 `opensky_command` 和 PowerShell 逐键，多耗约 11 秒。实际工具执行只有 4–5 秒，其余主要是外层模型谨慎验证和多轮往返。
- `runtime/tool-act-run.js`：首帧判定前先检查 `guard.observation.expiresAt`，过期就自动 `invalidateSnapForFailure()` 并重新 `annotatedSnap()`，同时清掉旧接管基线；不再把过期观察交给步骤执行后返回 `StaleObservation`。
- `runtime/tool-act-session.js`：`finish()` 记录 `lastDoneAt`；复用缓存 session 时若空闲超过 `ACT_IDLE_REBASE_MS`（4 秒），通过 `resetTakeoverState()` 清空 `lastOwnAt`、`lastTakeoverCheckAt`、`ownCursor`、`ownCursorAt`，避免新用户消息的鼠标键盘操作被上一回合基线误判为接管；同一任务连续调用仍保留接管检测。支持注入时钟，便于回归测试。
- `runtime/live-task-window.js`：`taskWindowMatches()` 保留精确 hwnd + pid 匹配，并额外放行任务进程的 `#32770` 标准模态对话框（如“另存为”“打开”），返回对话框 hwnd 作为当前任务窗口；同一 PID 下的普通第二窗口（如另一个 Notepad 文档窗）和其他进程的 `#32770` 仍返回 `TaskWindowChanged` 拒绝。
- `runtime/plugin-contracts-act-instructions.js`：确认记事本空白页后，把 `type` 与 `press ctrl+shift+s` 放进同一批；出现“另存为 / 打开”对话框时同批发 `press ctrl+a` + `type 完整路径` + `press enter`；保存完成后直接汇报，不再用 PowerShell 或额外 `get_state` 反复验证；对话框报错时禁止退回 `opensky_command` 逐键执行。文件保持 9 行，满足 15 行预算。
- 测试：`test/runtime.test.mjs` 新增 2 项（过期观察自动刷新首帧并清接管基线；session 空闲超过 4 秒重置接管基线、连续调用保留基线）；`test/window-monitor.test.mjs` 新增 1 项（同进程 `#32770` 对话框放行，同进程普通窗口及外部进程对话框拒绝）。`npm run test:offline` 849/849、`npm run test:all` 853/853、`smoke`、`integration`、`live-wiring` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`；`runtime/diagnostics.js` 的 `buildId` 更新为 `focus197`。
- 已知边界：4 秒空闲阈值是经验值，同一任务相邻调用间隔超过 4 秒会放弃上一轮接管基线以换取新回合不误报；只放行任务进程的 `#32770` 对话框，不放宽到所有同 PID 窗口；仍需完全退出并重启 DSH 后加载 `focus197` 复测记事本另存与计算器场景。

构建 `focus196`（Phase 7 第二十三片：`opensky_act` 本地批量执行快路径——默认直接最快，不做速度/成本档位）：

- 起点：用户要求 DSH 使用 dsh-opensky 时像豆包直接驱动一样快。动作层已经是原生毫秒级，真正慢在 `opensky_live` 每轮都让内层视觉模型看截图决策（约 0.7–1.5 秒/轮）。本片让 DSH 外层模型直接下发批量动作，由插件在本地校验并执行，不再经过内层模型。
- 新增工具 `opensky_act`（`runtime/tool-act.js`）：外层模型传入 `steps`（复用 desktop 的 1–8 步，`repeat`/`each` 本地展开最多 32 步，每步保留 `effect`）以及 `monitor`、`screenshot`；先做整批校验（含系统快捷键拦截、`open` 单独一轮），再在桌面锁内执行并返回文本结果和最新截图/控件；不创建内层 LLM/快速视觉模型请求，也不启动独立接管浮层。
- 新增 `runtime/tool-act-stack.js`、`runtime/tool-act-session.js`、`runtime/tool-act-run.js`：构建仅供直接执行的 Guard/Engine/LiveRunner 栈；按会话缓存观察结果、UIA diff、任务窗口和本地引擎状态，其他工具动过桌面（`desktopSeq` 变化）后自动失效；首次调用或状态失效时先取首帧截图/控件，随后只读调用复用观察，执行 `open` 会重置任务窗口。
- 新增 `runtime/plugin-contracts-act.js`、`runtime/plugin-contracts-act-instructions.js`：注册工具元数据和输出投影，系统提示把 `opensky_act` 设为桌面操作默认首选，并给出记事本、计算器、批量删除的批量做法；需要逐轮视觉判断、录制工作流或当前模型看不到图片时改用 `opensky_live`。
- `runtime/plugin-host.js` 增加 `desktopSeq`、`onDispose` 与队列包装；`index.js` 注册 `opensky_act`。`runtime/manifest.js` 登记 6 个新模块，`runtime/diagnostics.js` 的 `buildId` 更新为 `focus196`。
- 测试：`test/phase2-structure.test.mjs` 工具集合改为 `opensky_act`、`opensky_command`、`opensky_live`，并补元数据/提示/行数预算断言；`test/integration.mjs` 更新注册与路由断言；`test/runtime.test.mjs` 新增 2 项覆盖 `opensky_act` 校验、桌面锁、取消、首帧截图投影、session 复用、`desktopSeq` 失效和 `open` 重置；`test/live-wiring.mjs` 新增真实 helper 下的 `opensky_act` 冒烟（首帧截图 + 观察复用 + 其他工具后重新取首帧）。`npm run test:offline` 846/846、`npm run test:all` 850/850、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。
- 已知边界：`opensky_act` 目前只依赖 Guard 自身在动作前节流检测用户接管，没有像 `opensky_live` 那样启动独立接管浮层，因此本轮不支持按浮层/Esc 接管（可用 DSH 停止按钮）；`borrow` 低干扰模式尚未真机验证；外层会话模型必须支持工具调用和图片输入，若看不到工具返回的截图会提示改用 `opensky_live`；当前 DSH 仍是旧实例，重启后才能加载 `focus196` 做真实多轮路线验收。

构建 `focus195`（Phase 7 第二十二片：实时模式系统快捷键别名拦截与恢复标签防呆——默认直接最快，不做速度/成本档位）：

- 起点：focus194 的 live 复测实际跑通了回退分支（`open resume notepad` 第 1 轮即成功拉起 Notepad），但 Windows 11 Notepad 启动时恢复了旧的已删除临时标签 `openskyd-win-11900-*.txt`，弹出“系统找不到指定的路径”提示，并带出用户原有的 `*材料4_第6章_仿真指标复算过程.txt` 未保存标签；内层模型点掉提示后被带偏，执行了 Ctrl+Z 并发送 `meta+r`，而 `live-round-plan.js` 的拦截表只写了规范化之前的 `win+r`，`meta+r` 绕过拦截打开了“运行”对话框，最终因 `TaskWindowChanged` 暂停（13 轮、22.4 秒）。
- `runtime/live-round-plan.js`：系统快捷键拦截表改用 `press` 校验后的规范形式 `meta+r`、`meta+l`、`meta+d`（说明里保留 win 写法），`win+r`、`WIN + R`、`meta+r`、`control+alt+del` 等别名都会在整轮执行前被拒绝。
- `runtime/engine-perform-open.js`、`runtime/live-contract.js`、`runtime/plugin-contracts-instructions.js`：新打开或回退打开记事本的提示改成固定动作顺序——遇到旧路径提示先按一次 Enter 关闭，再按一次 Ctrl+N 开空白页并核对，之后才输入；明确禁止对恢复出来的已有文档输入、撤销、保存或关闭，避免再被旧标签带偏。
- 测试：`test/live-round.test.mjs` 新增 8 种别名变体拦截断言（`win+r`、`WIN + R`、`meta+r`、`win+l`、`meta+l`、`win+d`、`meta+d`、`control+alt+del`）；`test/runtime.test.mjs` 更新新打开记事本提示断言。定向测试 44/44；`npm run test:offline` 844/844、`npm run test:all` 848/848、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 单测 50 项与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus195`。
- 已知边界：这次只封住管理员/系统级快捷键别名并强化恢复标签提示，没有在 guard 层强制禁止未输入时按 Ctrl+Z；focus194 的 live 测试里没有发生文字输入，但内层模型确实对恢复出来的标签按了两次 Ctrl+Z，用户原有未保存标签仍保持打开，后续需要用户确认其内容。当前 DSH 仍运行 focus194，重启载入 focus195 后再复测。

构建 `focus194`（Phase 7 第二十一片：`resume notepad` 没有可恢复窗口时自动重新打开记事本——默认直接最快，不做速度/成本档位）：

- 起点：focus193 重启后的 live 复测中，第一轮 `opensky_live` 内层模型选了 `open resume notepad`，但重启后没有 `lastEditor`，也没有现存 Notepad 窗口，`openVerified` 直接报 `Previous Notepad window not identified. Ask the user to select it.`，外层模型只能改走 `opensky_command open notepad`，多绕了一步。
- `runtime/driver-apps-verify.js` 的 `openVerified` 把“没有任何可恢复记事本窗口”和“记事本窗口有歧义或已丢失”拆开：有保存过的 `lastEditor` 但窗口已消失、或没有保存记录但现存多个 Notepad 窗口时，仍按原逻辑报错要求用户选择；`resume notepad` 在既没有 `lastEditor`、现存 Notepad 窗口也为 0 时，回退调用 `openProgram('notepad')` 正常启动新窗口，继续走同一套前台轮询与 `focusapp` 激活校验，并把新窗口写入 `lastEditor`，返回结果带 `fallbackLaunch: true`。
- `runtime/engine-perform-open.js`：收到 `fallbackLaunch` 时按“新打开记事本”提示（先确认当前标签空白，可能恢复旧标签，需要时 Ctrl+N），不会误报成“返回原记事本”；真正返回已有窗口时仍提示 `Notepad focused. Verify document before appending.`。
- `runtime/live-contract.js` 与 `runtime/plugin-contracts-instructions.js` 补一句：`resume notepad` 优先回到现有记事本窗口，没有现存记事本窗口时会自动重新打开。
- 测试：`test/runtime.test.mjs` 新增 3 项，覆盖无窗口回退启动与前台激活、无保存记录时的分流（单窗口复用、多窗口拒绝且不启动）、以及回退与真实返回的提示差异。定向测试 4/4；`npm run test:offline` 844/844、`npm run test:all` 848/848、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 单测 50 项与 `scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus194`。
- 已知边界：回退只处理“完全没有 Notepad 窗口”的情况；现存单个窗口但不是用户原来那个（例如系统恢复出来的旧窗口）仍会被当作唯一窗口复用，需要先核对标签；没有保存过 `lastEditor` 且同时有多个 Notepad 窗口时依然要求用户先选，不猜测；PowerShell 回退主机未改，改动都在 JS 驱动与提示层。
- focus194 的 live 复测（`run-start.build` 为 `focus194`）：`open resume notepad` 第 1 轮按回退分支成功打开了 Notepad，证明回退分支本身可用；但 Notepad 恢复旧临时标签时弹出“系统找不到指定的路径”，内层模型处理弹窗后误操作了恢复出来的用户标签并发送 `meta+r`，整轮 13 轮、22.4 秒后因 `TaskWindowChanged` 暂停。暴露出的快捷键别名绕过和恢复标签防呆已在 focus195 处理。

构建 `focus193`（Phase 7 第二十片：BlockedByDialog 优先按文字或编号点击，坐标只作兜底——默认直接最快，不做速度/成本档位）：

- 起点：focus192 重启后的真实 live 复测中，Notepad 保存弹窗回执已正确带出提示文案和三个按钮坐标，但模型第 2 轮按网格坐标点击没有命中（日志只记录普通 `Clicked`，未走 UIA Invoke），多耗 1 轮；第 3 轮改用新截图里的蓝色编号 18 直接 `invoked "不保存"` 后关闭弹窗。
- `runtime/guard-batch-dialog.js` 的 `dialogOf` 保持 `prompt`、`buttons` 与网格坐标输出不变，`hint` 改成明确要求先按新截图里的精确按钮文字（例如 `text "不保存"`）或蓝色编号点击匹配按钮，网格坐标只作兜底；仍保留“关临时标签选不保存、保留修改选保存、不确定选取消”的引导。
- `runtime/live-contract.js` 与 `runtime/plugin-contracts-instructions.js` 同步改为同一优先级，避免模型拿到坐标就优先走更容易传错的坐标点击。
- 测试：`test/unit.test.js` 更新两处 `BlockedByDialog` 断言，新增对“精确文字/蓝色编号优先、坐标仅兜底”文案的检查。定向测试 2/2、`npm run test:offline` 841/841、`npm run test:all` 845/845、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误；Rust 单测 50 项未改；`scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus193`。
- 真实 live 复测（2026-12-27 22:51，DSH 重启后）：`live.log` 的 `run-start.build` 为 `focus193`。记事本保存弹窗段第 7 轮 `Ctrl+W` 收到 `BlockedByDialog` 回执后，第 8 轮直接 `Clicked 18 (invoked "不保存")` 关闭弹窗，没有再浪费一轮坐标点击；整轮 9 轮、14.9 秒，其中前 4 轮在处理 Notepad 恢复旧临时文件时弹出的“系统找不到指定的路径”提示，临时标签关闭后回到原标签，用户原有的 `*材料4_第6章_仿真指标复算过程.txt` 未保存标签保持原样。
- 已知边界：本片只改回执与契约文案，没有强制拦截坐标点击；若模型仍坚持用坐标且传错，仍可能多耗一轮；纯自绘、没有暴露按钮文本的弹窗还是只能按坐标或截图处理；PowerShell 回退主机未改，本片改动都在 JS guard 与提示层。

构建 `focus192`（Phase 7 第十九片：弹窗拦截回执带可执行按钮与提示文案——默认直接最快，不做速度/成本档位）：

- 复盘 focus191 的真实 live 验收：窗口操作轮被 `BlockedByDialog` 拦下时，截图里实际存在 Notepad 保存弹窗“是否要将更改保存到 238×47+156.txt?”，guard 判定正确，并不是误报；真正的问题是提示只说了“对话框出现，先检查再继续”，模型没识别出弹窗，继续点菜单、拖标题栏，最后切错标签。
- `runtime/guard-batch-dialog.js` 的 `dialogOf` 新增 `prompt`、`buttons`、`hint`：弹窗按钮按“角色 + 名称 + 坐标”与 before 状态做差量提取，不再因为主窗口原本已有“保存”按钮而漏掉弹窗里的同名按钮；每个按钮返回网格中心坐标，`hint` 直接给出提示文案、按钮文字和坐标（如 `保存 (109,441), 不保存 (190,441), 取消 (260,441)`）。回归测试覆盖 Notepad 保存弹窗文案、三按钮坐标，以及主窗口已有“保存”按钮时的区分。
- `runtime/guard-helpers.js` 扩充弹窗词与按钮词：补入 `不保存`、`save`、`don't save` / `don’t save`、`discard`、`放弃`，并识别“是否要保存/删除/退出/覆盖/替换”“确认退出/删除/保存”“discard changes”“unsaved changes”等提示文案。
- `runtime/guard-batch-reflect.js` 的 `BlockedByDialog` 消息在原有前缀前拼上 `dialog.hint`，原句“Inspect the fresh screenshot and handle it explicitly before continuing.”保留，模型看到回执就能按文案/按钮文字/坐标直接点对应按钮。
- `runtime/live-contract.js` 与 `runtime/plugin-contracts-instructions.js` 补充引导：窗口最大化、还原、移动优先用 `window_control`，避免在紧挨标签页的标题栏上双击或拖动导致误关、切错标签；收到 `BlockedByDialog` 时按回执给出的提示文案、按钮文字或网格坐标立即点击对应按钮（关临时标签选“不保存”，保留真实修改选“保存”，不确定选“取消”再观察），不要忽略弹窗或到处乱点。
- 真实 Notepad 复现核对：新建未保存临时标签后按 `Ctrl+W`，UIA 树中新增弹窗窗口、提示文本与“保存/不保存/取消”按钮；点击“不保存”能关闭临时标签并回到原标签。`scripts/bin/openskyd.exe` 未改，仍为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。
- 测试：`npm run test:offline` 841/841（首次运行遇一次已知的原生 parity 瞬态失败，重跑 841/841 通过）、`npm run test:all` 845/845、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；Rust 单测 50 项通过；全目录 10 个 PowerShell 脚本语法 0 错误。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus192`。
- 已知边界：按钮坐标是当前快照的 0–1000 网格中心，最终仍由模型决定点击哪个按钮和用文字还是坐标；若弹窗没有暴露按钮文本（纯自绘弹窗），回执可能只有提示文案，需要结合截图点击；PowerShell 回退主机未改，本片改动都在 JS guard 与提示层。

构建 `focus191`（Phase 7 第十八片：原生鼠标固定等待压缩——默认直接最快，不做速度/成本档位）：

- 用户明确不要 `turbo / balanced / eco` 成本档位，也不为省 token 牺牲速度；键盘 `type` / `press` 提速后，本片继续压缩原生 `click` / `drag` / `scroll` 的固定等待，不新增档位开关。
- `native/openskyd/src/input.rs` 新增 `CLICK_SETTLE_MS = 4`、`CLICK_HOLD_MS = 4`、`CLICK_REPEAT_MS = 20`、`DRAG_SETTLE_MS = 6`、`DRAG_HOLD_MS = 8`、`DRAG_STEP_MS = 4`、`SCROLL_STEP_MS = 2`。`click` 原来是移动后 12ms、按下到抬起 10ms、多击间隔 45ms，现在分别是 4ms / 4ms / 20ms；`drag_path` 原来是移动后 25ms、按下后 40ms、14 步每步 12ms、抬起前 40ms，现在改成 6ms / 8ms / 4ms / 8ms，仍保留 14 步路径和光标恢复；`scroll` 每 120 单位从固定等待 8ms 改为 2ms，并且最后一步不再等待。默认单击本体约 8ms，双击约 36ms，三击本体约 56ms，拖拽本体约 78ms。
- 端到端 A/B 实测（DPI 感知的 WinForms 探针：面板记录 MouseDown/MouseUp/MouseMove，多行 TextBox 记录选区、文本长度和滚动首行）：focus190 基线单击 49.6ms、双击 97.2ms、三击 144.3ms、右键 27.9ms、滚动 600 单位 47–58.7ms、单格滚动 10.5ms、文本框拖选 293.9ms、面板拖拽 287.1–307.0ms；focus191 连续 3 次：单击 22.8–29.2ms、双击 39.0–53.3ms、三击 63.8–65.6ms、右键 11.5–13.8ms、滚动 600 单位 13.3–19.4ms、单格滚动 1.5–2.1ms、文本框拖选 93.6–96.6ms、面板拖拽 92.4–111.6ms，整体快约 1.9–4.2 倍。行为核对 3 次全部一致：单击/双击/三击的左键按下次数分别为 1/2/3，双击能触发系统 `Clicks = 2`，右键按下 1 次；滚动 600 单位后 TextBox 首行从 0 变为 14；拖选得到 14 个字符，随后输入 `Z` 文本长度变化 `-13` 正好等于 `1 - 14`，说明选区真实生效并完成了替换；面板拖拽触发 1 次按下/抬起和 4–5 个移动事件。
- 测试：Rust 单测从 49 增至 50 项，新增 `mouse_timing_stays_fast_but_not_zero`，约束单击/拖拽/滚轮常量取值范围，并断言单击本体 ≤ 10ms、三击本体 ≤ 80ms、拖拽本体 ≤ 120ms、5 格滚轮间隔 ≤ 16ms。`npm run test:offline` 840/840、`npm run test:all` 844/844、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 重建为 3,604,480 字节，SHA-256 `3F82B434B9B5ADEF7FC9E03ED4FEB5387E5475C37581B6B99B124F57846448D1`。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus191`。
- 已知边界：PowerShell 回退主机 `scripts/win-host.ps1` 仍保留旧的鼠标时序，只有原生 host 享受到本片提速；单击总耗时仍有约 15–20ms 的 RPC 调用开销，继续压缩只能合并输入事件或优化 RPC 往返；当前 DSH 仍是旧实例，需完全退出重开 DSH 后才会加载 focus191 的原生 helper（focus182–focus191 的真实 live 验收都待重启后进行）。

构建 `focus190`（Phase 7 第十七片：原生 `press` / 组合键固定等待压缩——默认直接最快，不做速度/成本档位）：

- 用户明确不要 `turbo / balanced / eco` 成本档位，也不为省 token 牺牲速度；本片继续直接优化原生 `press` / 组合键都会走到的 `key_chord_ex`，不新增档位开关。
- `native/openskyd/src/input.rs` 新增 `KEY_CHORD_GAP_MS = 2` 和 `KEY_CHORD_REPEAT_MS = 10`：`key_chord_ex` 原来每次按下、抬起后各休眠 8ms、每次重复之间休眠 50ms，现在统一改为按下/抬起后 2ms、重复之间 10ms；`holdMs` 保持原样，按键松开仍按逆序执行，某个键按下失败时也照常释放已按下的键，避免修饰键卡住。默认按住时间（`holdMs = 0`）下，单键约从每键 16ms 降到 4ms，三键组合约从 48ms 降到 12ms。
- 真实 A/B 实测（同一进程，WinForms 多行文本框探针，同一批 3 次中稳的数值）：`enter` 约 18–19ms → 6–15ms，`ctrl+a` 约 36–40ms → 12–20ms，`ctrl+shift+a` 约 53–55ms → 22–28ms，`enter × 5` 约 293ms → 71–100ms，`enter × 20` 约 1326–1356ms → 317–331ms，`ctrl+a × 10` 约 825–870ms → 203–235ms，整体约快 2–4 倍。组合键行为也做了端到端核对：`ctrl+shift+left` 选区后输入单个字母 5/5 得到预期文本，`shift+left` 两次选区后输入 3/3 得到预期文本，`enter` 重复 5 次输出 5 个换行，按下/抬起顺序和释放状态正常。
- 测试：Rust 单测从 48 增至 49 项，新增 `key_chord_timing_stays_fast_but_not_zero`，约束按下/抬起间隔 1–3ms、重复间隔 5–15ms，并断言 3 键重复 20 次的时间预算不超过 450ms（旧实现约 1910ms）。`npm run test:offline` 840/840、`npm run test:all` 844/844、`npm run smoke`、`npm run test:wiring`、`npm run integration` 均通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 重建为 3,603,456 字节，SHA-256 `3F4EC6C3A3B5530DD85F3D0F9E2DF406BD605ABA759BF08C8645558F303EDCF2`。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus190`。
- 已知边界：PowerShell 回退主机 `scripts/win-host.ps1` 的 `KeyChordEx` 仍保留旧的 8ms/8ms/50ms 时序，只有原生 host 享受到本片提速；`runtime/driver-input.js` 的 `press` RPC 超时估算仍按回退主机的保守预算计算，只影响异常超时上限，不影响正常返回速度；当前 DSH 仍是旧实例，需完全退出重开 DSH 后才会加载 focus190 的原生 helper（focus182–focus190 的真实 live 验收都待重启后进行）。

构建 `focus189`（Phase 7 第十六片：原生批量键盘输入提速——默认直接最快，不做速度/成本档位）：

- 用户明确不要 `turbo / balanced / eco` 成本档位，也不为省 token 牺牲速度；本片直接优化所有 `type` 输入都会走到的原生键盘批量注入，不新增档位开关。
- `native/openskyd/src/input.rs` 把原来的逐字符 `SendInput` 加每字符 2ms 休眠，改为批量发送：`TYPE_CHUNK_INPUTS = 128`（每批最多 64 个 UTF-16 单元，即 128 个按键事件）；普通字符成对生成 `KEYEVENTF_UNICODE` 按下/抬起，`\r\n` 合并为一个 `VK_RETURN` 按下/抬起，单独 `\n` 也转为 `VK_RETURN`；每批之间只休眠 1ms。A/B 实测 128 是这组候选里的最优点：348 字符混合文本约 161–187ms，64 输入约 177–238ms，256 输入约 187–196ms。
- 新增 `key_input`、`unicode_input`、`next_text_inputs` 纯函数；`SendInput` 部分成功时只重试未发送的后缀，不再重复已发送前缀；返回 0（前台线程输入队列暂时满或阻塞）时等待 1ms 重试同一批剩余事件，连续失败最多约 0.5 秒后放弃本批，避免更慢的界面把输入插件无限拖住。
- 测试：Rust 单测从 46 增至 48 项，新增“文本批次把普通字符配对、合并换行并保留代理对”和“批次在事件上限处截断且游标只前进一次”（200 个 `x` 预期切成 128/128/128/16）。另外用真实 WinForms 文本框做端到端实测：348 字符（含中文、CRLF、长串英文、emoji）和“emoji 正好跨批次边界”的 205 字符文本均逐字一致，无丢字、重复或代理对损坏；Rust 单测 48 项、offline 840 项、all 844 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 重建为 3,603,456 字节，SHA-256 `E627E8C61F2278056FDCE57F65A9B5543A66FEC5E073E4CEED7937379F62DC32`。
- 已知边界：`type` 仍按 UTF-16 单元注入 Unicode 事件，不是 IME 输入，中文/emoji 不经过输入法候选；若目标应用本身忙或阻塞输入队列，会由批量失败重试兜底，极端阻塞超过约 0.5 秒时该批可能丢弃；PowerShell 回退主机仍使用旧逐字符实现，不受本片影响。

构建 `focus188`（Phase 7 第十五片：更激进的关键帧省略——连续未变化帧最多省 3 次）：

- `runtime/live-shot-policy.js` 新增 `MAX_AUTO_OMIT_STREAK = 3` 与 `nextAutoOmitStreak(prevSnap, nextSnap, res)`（保留布尔版 `autoOmitUnchanged` 供兼容）：首次自动省图仍要求上一帧确实已展示、同一附件引用且 `repeatImage` 为真、同窗口同标题、无 stale / interrupted / reflection.pause；差别在于之后不再“省略一次就恢复”，同一窗口连续未变化时最多连续省略 3 次，第 4 次相同画面自动恢复附图。只有上一帧的 `imageOmittedReason === 'unchanged'` 且 `omittedStreak` 未到上限才续省；显式 `screenshot:"none"` 不会开启连省，凡画面变化、窗口/标题变化、`screenshot:"always"` 或调用异常都会立即重置并恢复。
- `runtime/live-call-start.js` 在自动省图时把 `omittedStreak` 与 `imageOmittedReason:"unchanged"` 记到当前 `lastSnap` 和工具结果上；`runtime/live-loop-format.js` 回执增加进度，例如 `automatic keyframe omitted the duplicate image (2/3 consecutive unchanged frames skipped)`，仍保留“看屏幕就用只读 `get_state` + `screenshot:"always"` 或 zoom”的提示。自动省图不跳过内部截图、UIA 控件刷新、观察编号更新或任务窗口校验。
- `runtime/live-contract.js`、`runtime/plugin-contracts-instructions.js` 同步说明：`auto` 同一窗口最多连续省略 3 次未变化帧，之后下一次 `auto` 恢复，画面变化或 `always` 立即恢复。`runtime/diagnostics.js` 的 `buildId` 更新为 `focus188`。
- 测试：`test/live.test.mjs` 重写 2 项并新增 1 项——连续 3 次未变化时依次输出 1/3、2/3、3/3 回执且请求副本无整屏图，第 4 次 `auto` 自动恢复附图，`screenshot:"always"` 强制附图；画面从 A 变 B 后连省计数重置并从 1/3 重新开始；`nextAutoOmitStreak` 覆盖上限、显式 `none` 不续省、窗口/标题/引用/`repeatImage`/错误暂停拒绝。`test/window-monitor.test.mjs` 补充说明断言。Rust 单测 46 项（未改 Rust）、offline 840 项、all 844 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。
- 已知边界：仍只省略与上一张已展示截图字节完全相同（或原生复用）的未变化帧，不按 UIA 变化量、OCR 或输入验证结果猜测省图；连省期间模型连续多轮看不到整屏图，但观察编号、UIA 控件提示和任务窗口校验照常更新，随时可传 `screenshot:"always"` 或 `zoom` 强制看图；原生 UIA 变化监听仍待后续。

构建 `focus187`（Phase 7 第十四片：按需抓取指定窗口 / 屏幕区域）：

- 只读 `zoom` 除了继续支持当前 0–1000 网格的 `x,y,w,h`，新增两种目标：传 `hwnd` 时预览该可见普通窗口（可再传窗口内 0–1000 的 `x,y,w,h` 查看局部，省略则整窗预览）；传屏幕像素 `rect: {x,y,w,h}` 时直接抓取任意屏幕区域。两者都只是额外放大预览，不改当前观察编号、全屏网格和 `lastSnap`，也不抢焦点；通过 `zoomTo` 传入会被明确拒绝。预览按目标当前屏幕矩形截取，若该窗口被其他窗口遮挡，遮挡部分会显示屏幕实际内容，不会绕过遮挡读取窗口内容。
- 新建 `runtime/zoom-target.js`（已加入 manifest）：负责 `hwnd`/`rect` 校验归一化、窗口矩形到屏幕像素的局部换算和窗口标题展示；`runtime/command-validate-fields.js` 在基础校验阶段调用它，`runtime/command-validate-zoom.js` 对整窗/矩形预览直接放行并保持原有网格 zoom 行为不变。
- `runtime/engine-zoom.js` 新增目标窗口预览：先通过 `driver.window` 核实窗口存在，拦截 DSH 宿主窗口，按目标应用策略校验（deny / 只允许名单 / 只读等规则照常生效），并拒绝已最小化或隐藏的窗口；之后复用现有 `driver.zoom` 抓取该窗口矩形。`runtime/command-schema.js`、`runtime/live-contract.js`、`runtime/plugin-contracts-instructions.js` 与 `runtime/plugin-step-labels.js` 同步参数说明、指令和步骤标签。
- 测试：`test/window-monitor.test.mjs` 新增 zoom `hwnd`/`rect` 校验与拒绝混用/无效目标的断言；`test/fixes-regression.test.mjs` 新增整窗与窗口内局部预览换算、宿主/最小化/缺失/策略拒绝与显式矩形预览测试。Rust 单测 46 项（未改 Rust）、offline 839 项、all 843 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus186`（Phase 7 第十三片：自动关键帧判定，跳过重复的未变化整屏图）：

- `runtime/live-shot-policy.js` 新增 `autoOmitUnchanged(prevSnap, nextSnap, res)`：只有上一帧确实已展示给模型（`shown` 为真、未被省略）、当前帧与上一帧是同一个附件引用且 `repeatImage` 为真、前后窗口 hwnd 与标题一致、调用正常结束（没有 stale / interrupted / reflection.pause）、且没有激活的 zoom 时，才在默认 `screenshot:"auto"` 下自动省略本轮重复整屏图；`runtime/live-call-start.js` 在截屏后应用该判定并标记 `imageOmittedReason:"unchanged"`，仍会正常刷新观察编号、UIA 控件与任务窗口校验，模型看不到图时下一次 `auto` 调用会自动恢复附图（不会连续多轮无图）。
- `runtime/live-loop.js` 把首帧标记为已展示，`runtime/live-loop-round.js` 在每轮结果后同步更新 `lastSnap.shown` 与 `imageOmitted`，避免同一回合多次工具调用彼此误判“已展示”；`runtime/live-loop-format.js` 对自动省略返回明确回执 `Screen unchanged from the previous screenshot; automatic keyframe omitted ...`，并保留显式 `screenshot:"none"` 文案；显式 `screenshot:"always"`（包括改状态的调用）跳过自动省略，只读 `always` 仍复用当前帧不重截。
- `runtime/live-contract.js` 与 `runtime/plugin-contracts-instructions.js` 同步说明 `auto` 的自动省图行为、`always` 的强制附图语义和恢复方式。自动判定第一版只处理“与上一张已展示截图像素字节完全相同”的保守场景；窗口切换、错误/暂停、带 zoom 或上一轮已省图时一律照常附图。
- 测试：`test/live.test.mjs` 新增 2 项（连续未变化操作下首轮自动省图且下一轮恢复、`screenshot:"always"` 强制附图；`autoOmitUnchanged` 对未展示/已省略/引用变化/窗口或标题变化/错误暂停等条件的拒绝）；`test/window-monitor.test.mjs` 补充 schema 与指令断言。Rust 单测 46 项（未改 Rust）、offline 836 项、all 840 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus185`（Phase 7 第十二片：按需回传关键截图）：

- desktop 顶层参数新增 `screenshot: "auto" | "none" | "always"`（`runtime/live-shot-policy.js` 已加入 manifest）：`auto` 保持默认动作后附带新截图；`none` 仍会在内部截图、更新观察编号和 UIA 控件提示，但本轮工具结果不附整屏图，下一次模型请求也会移除旧全屏图，避免“看了但没回传”的截图继续占上下文；`always` 用在只读调用（`zoom` / `zoomTo` / `get_state` / `list_windows`）上时直接附上当前全图，不重新截图、不改观察编号，模型可随时按需“要一张当前截图”。
- `runtime/live-frames-images.js` 在 `screenshot:"none"` 后清空请求副本中的全屏图（若同一调用带 `zoom` 只保留放大裁图），并记住本轮曾省略截图，下一轮恢复发图时只保留最新图、不把更早的旧图重新塞回上下文；`fastStream` 下保留当前省略帧的 `imageData`，后续复用或 `screenshot:"always"` 不会丢图。只读调用的 `screenshot:"always"` 复用当前帧引用，不额外触发截图或附件存储。
- `runtime/live-contract.js`、`runtime/plugin-contracts-instructions.js` 与 `runtime/live-loop-format.js` 同步说明与回执：没有可见截图时只能按编号、文字或 `browser_ref` 操作，不猜坐标；需要核对文字、对话框或布局时不要传 `none`，可用只读 `get_state` + `screenshot:"always"` 重新取当前图。
- 测试：`test/live.test.mjs` 新增 2 项（`none` 省略当前与历史全屏图且仍刷新帧、`always` 只读重挂当前图且不重新截图、省略后不复活旧图；省略帧在 `fastStream` 下保留可复用字节）；`test/window-monitor.test.mjs` 与 `test/phase2-structure.test.mjs` 补充 schema、指令与参数解析断言。Rust 单测 46 项（未改 Rust）、offline 834 项、all 838 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus184`（Phase 7 第十一片：实时 UIA 控件增量 diff）：

- 新建 `runtime/uia-diff.js`（已加入 manifest）：同一窗口连续截图的控件列表只在第一帧回传完整 UIA 列表；后续帧按稳定控件编号比较上一帧展示行，有变化时输出 `UIA delta (+ added, ~ changed, - removed)`，没变化时只输出 `UIA unchanged: N controls ...`，显著减少每轮重复回传的整棵控件文本。
- 增量行沿用当前观察的编号、名称、角色、坐标、焦点/密码框标记和 token；未变化控件编号与截图蓝标一致，模型可直接按编号或文字点击。窗口切换、标题/矩形/DPI/屏幕区域变化、OCR 提示帧、窗口缓存被丢弃、变化超过 12 项或单轮文本超长时自动回退完整列表；`guard.ocr` 和 token 变化不会误判为控件变化，密码框始终脱敏。
- `runtime/live-frames-capture.js` 改为调用 `uiaControlsFor(...)` 生成控件提示；`live-contract.js` 与插件说明补充 UIA delta/unchanged 的读取与点击规则。
- 测试：`test/window-monitor.test.mjs` 新增 3 项（added/changed/removed 与 unchanged、窗口/几何/DPI/OCR/缓存失效回退及敏感焦点字段、真实 `annotatedSnap` 两轮增量），并扩展 schema/指令断言；`test/live.test.mjs` 两处旧断言改为确认未变化轮次返回 `UIA unchanged`。Rust 单测 46 项（未改 Rust）、offline 832 项、all 836 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus183`（Phase 7 第十片：本地 `repeat` / `each` 批量计划展开）：

- 新建 `runtime/step-groups.js`（已加入 manifest）：桌面调用的顶层步骤支持 `action:"repeat"`（`times` 1–20）和 `action:"each"`（`values` 1–20 个字符串，内层可用 `{item}` 与 1 起始的 `{i}` 占位符）；每个组可包 1–6 个允许的内层动作（click/double_click/right_click/scroll/press/type/setValue/wait/waitFor），在本地展开为最多 32 个平铺步骤；内层未写 `effect` 时继承组的 `effect`，写了则覆盖；禁止嵌套组，也禁止在组内放 open/window_control/zoom/ocr/record 等动作；超过 32、非法 `times`/`values` 或非法内层动作在整批校验阶段直接拒绝，不执行任何步骤。
- 展开发生在现有校验之前：`runtime/command-validate.js` 先展开再逐项走 `validateBaseFields`、waitFor/zoom/范围校验和 zoom≤1 检查，无组的普通调用仍返回原数组；`runtime/live-round-plan.js` 用校验返回的展开步骤继续做系统快捷键拦截、waitFor 钳制、open 后切换窗口限制、任务窗口预检与 Guard 逐动作审批/校验；tool schema、live schema 同步 action enum 和 `times`/`values`/`steps` 字段，live 指令与插件说明补充本地循环用法。
- 测试：`test/live-round.test.mjs` 新增 2 项（`each` + `repeat` 展开后按序进入 `engine.runSteps` 且占位符与 effect 继承/覆盖正确；非法内层动作、嵌套组、超过 32 步、非法 `times`/`values` 校验、组内 blocked shortcut、open 后接组被拦截）；`test/window-monitor.test.mjs` 扩展现有 schema/指令断言。Rust 单测 46 项（未改 Rust）、offline 829 项、all 833 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus182`（Phase 7 第九片：窗口对象复用、按窗口缓存与任务窗口收口）：

- 新建 `runtime/window-objects.js`（已加入 manifest）：按 hwnd + pid + 标题 + 矩形登记窗口对象；`list_windows` / `open` / `window_control` 与实时观察都会更新登记；同一 hwnd 的 pid 变化判定为旧引用失效（`WindowRefStale` / `WINDOW_TARGET_STALE`），标题或矩形变化丢弃该窗口缓存；窗口关闭、移动或前台切到外部窗口时清理缓存，最多保留 6 个窗口快照。
- 实时捕获按窗口缓存最近截图、裁剪矩形、UIA 控件签名与 observation id：在多个窗口之间切换时优先用当前前台窗口自己的 lastSnap 发起 reuse；命中时复用原截图引用、裁剪与编号控件字符串（UIA 签名不同或带 OCR 提示时不复用控件字符串）；快照失败失效时同时清空全部窗口快照缓存。
- 任务窗口收口：`open` 绑定后结果会附加 `Task window bound: hwnd ... pid ...` 提示；live 中 `window_control` 只能操作本任务打开的窗口，外部前台时若整批都是 `window_control` 且目标为本任务窗口（激活 / 最小化 / 还原 / 移动 / 关闭）则放行，混合点击等动作仍以 `TaskWindowChanged` 暂停；任务窗口句柄被其他进程复用时拒绝执行并清理缓存。
- `review: 'all'` 且目标应用 `appPolicies: ask` 时，同一前台窗口刚在 `guard.before` 审批通过的 `window_control` 不再二次确认；审批记录带动作类型并按步清理，直接调用 handler 或不同目标窗口仍各确认一次。
- 测试：新增 5 项（`test/window-monitor.test.mjs` 4 项：窗口对象身份与缓存失效、任务窗口限制与缓存清理、复用 hwnd 拒绝、`review: 'all'` 审批去重；`test/runtime.test.mjs` 1 项：A/B 窗口切换快照复用与标题变化失效）。Rust 单测 46 项（未改 Rust）、offline 827 项、all 831 项、smoke、test:wiring、integration 通过；全目录 10 个 PowerShell 脚本语法 0 错误。`scripts/bin/openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus181`（Phase 7 第八片：补齐 PowerShell 回退窗口 RPC 与 `window_control` 目标应用审批）：

- PowerShell 回退主机补齐 `listwindows` / `windowctl`：`scripts/win-host.ps1` 的 OSK 类新增可见窗口枚举、窗口显示/移动/关闭辅助（`ShowWindow`/`SetWindowPos`/`PostMessageW`）；`scripts/host/windows.ps1` 新增 `Get-VisibleWindowList` 与 `Invoke-WindowControl`，`scripts/host/rpc.ps1` 分发两个动作。过滤、排序和返回字段对齐原生 helper，支持 `activate / minimize / maximize / restore / move / close`，`move` 校验实际矩形误差 ≤2；`runtime/driver-window-base.js` 移除 PowerShell 回退报错，缺少原生 helper 时也能正常枚举并控制窗口。
- `window_control` 目标应用的 `appPolicies: ask` 接入现有审批流：新建 `runtime/guard-window-approval.js`（已加入 manifest），目标策略返回 `ask: true` 时调用 `guard.approve(...)`，审批载荷带目标窗口标题/exe/pid 和 `policyAsk: true`；放行后同步 `ownInput`，避免审批面板的点击/焦点被当成用户接管。拒绝、取消或审批不可用时动作不执行（fail-closed）；deny、allowlist、readonly 和宿主窗口拦截保持原样。
- 测试：`test/window-monitor.test.mjs` 补充目标应用 ask 的批准、拒绝、审批不可用断言；`test/native-host.test.mjs` 新增 PowerShell 与原生真实窗口对照测试（临时记事本窗口的列表字段，以及 move/minimize/restore/maximize/activate/close 交叉验证）。Rust 单测 46 项、offline 822 项、all 826 项通过，smoke、test:wiring、integration 通过。`openskyd.exe` 未改动，仍为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus180`（Phase 7 第七片：原生窗口枚举与控制、本地窗口命令、live 紧凑步骤摘要）：

- 原生 helper `openskyd.exe` 新增 `listwindows` 与 `windowctl` 两个 RPC（现在共 42 个动作）：`listwindows` 枚举可见顶层窗口并返回 hwnd、标题、exe、矩形、是否最小化/前台等信息，支持按标题/应用名过滤；`windowctl` 支持 `activate / minimize / maximize / restore / move / close`，`move` 使用屏幕像素矩形并校验结果，`close` 只发送 WM_CLOSE，不强制结束进程。已在临时记事本窗口上完成移动、最小化、还原、最大化、恢复、激活、关闭的实机端到端验证。
- 新增实时动作 `list_windows`（只读）与 `window_control`（按标题/应用名、`current` 或 hwnd 控制窗口），同步扩展 schema、参数校验、策略与状态失效列表、步骤文案和 live 指令；目标窗口若是 DeepSeek Harness 宿主、命中 denyApps/allowlist/readonly 会直接拒绝，关闭后若窗口仍在会提示检查保存/确认对话框。`driver-window-base.js` 新增 `windows()`/`windowControl()`；缺少原生 helper 而回退 PowerShell 时会明确报错，不静默跳过。
- 新增本地命令：`列出窗口 / 查看所有窗口 / 窗口列表`，`激活窗口 记事本`、`最小化记事本`、`最大化当前窗口`、`还原窗口 记事本`、`关闭记事本`、`关闭当前窗口`、`移动窗口 记事本 100 120 800 600`，以及对应的英文形式（`list windows`、`switch to notepad`、`move window notepad to ...` 等）；`关闭当前标签页`/`close tab` 不会被误识别为关窗口。
- live 操作记录每轮动作前显示紧凑步骤标签（如 `[list_windows+window_control]`），失败时追加截断后的原因；没有步骤/原因的旧记录格式保持不变。
- 测试：Rust 单测 46 项通过（新增窗口枚举过滤与非法控制请求拒绝）；JS 新增窗口校验/本地命令、Engine 窗口处理与目标策略、live 输出摘要 3 项测试，offline 821 项、all 825 项通过。`scripts/bin/openskyd.exe` 更新为 3,626,442 字节，SHA-256 `6E1221248F5F80DB00C98A275B0D7B19201226E902CC19F6F6F0428FCF8A564F`。

构建 `focus179`（Phase 7 第六片：批量删除/清空指引、本地命令按键重复与记事本恢复内容防护）：

- `runtime/command-local.js` 的 `press` 命令支持尾部重复次数：`press ctrl+z repeat 4`、`press shift+down x5`、`press backspace 3` 会解析成带 `repeat` 的 press 步骤（1–20，超出仍按非法命令处理），`opensky_command` 也能一次批量重复按键。
- `runtime/live-contract.js` 与 `runtime/plugin-contracts-instructions.js` 补充删除/替换和记事本防护：清空文本用一个批次 `press ctrl+a` + `press backspace`（或 `delete`）再 `type` 新内容，禁止逐字按 Ctrl+Z/Backspace；键盘输入后 `Ctrl+Z` 可能一次只撤销一个字，只用于已知的单步撤销；连续按键用 `press` 的 `repeat`（1–20）合批；Explorer/列表批量删除用先点首项 + `shift+down` 选范围或 `ctrl+a` 全选，再按一次 `delete`；不要求原样 Unicode 时优先 ASCII（`* / =` 和数字），避免输入法篡改 `× ÷` 或中文。
- `runtime/engine-perform-open.js` 打开记事本提示改为先确认当前标签空白；Notepad 可能恢复上次未保存/旧标签内容，若已有文字按一次 `Ctrl+N` 开空白页并核对，绝不能直接向旧文档输入。`existingEditor` 提示同样要求空白页再输入。
- 测试：`phase2-structure.test.mjs` 增加 `press ... repeat/x/N` 解析与越界拒绝断言；`window-monitor.test.mjs` 增加批量删除、记事本恢复内容和 repeat 提示断言（测试总数保持 offline 818、all 822）。未改 Rust，`scripts/bin/openskyd.exe` 仍为 focus175 构建（3,551,232 字节，SHA-256 `B639FE6F068DA73756E1AFDECA56D4758F021F1936FF0675F1DBF87B67AE812F`）。

构建 `focus178`（Phase 7 第五片：拦截误触系统快捷键、强化计算器合批示例与文本核对指引）：

- `runtime/live-round-plan.js` 新增实时模式系统快捷键拦截：`ctrl+shift+escape`（任务管理器）、`win+r`、`win+l`、`ctrl+alt+delete`、`win+d` 会在执行前整轮拒绝，并提示改用 `open <app>` 或留在任务窗口内；不会像 focus177 重测那样被模型误按后弹出提权任务管理器、导致续跑混乱。普通任务窗口操作和 `alt+f4` 不受影响。
- `runtime/engine-perform-open.js` 计算器打开结果改为明确的单批 JSON 示例：下一轮必须把 `type` 完整表达式和 `press("enter")` 放进同一个批次；`runtime/live-contract.js` 同步要求计算器第二步、第三步分别合批，并新增文本核对指引：直接看 `type` 结果附带的截图，文字太小再用 `zoom`/`ocr`，不要用 `copy_region` 核对文档文字；同时说明系统快捷键会被拦截。
- `runtime/engine-perform-media.js` 的 `copy_region` 返回文案改为“仅复制图片到剪贴板；核对文档文字请用 ocr 或 zoom”，避免模型误以为能拿到文本。
- 现有测试更新并补充断言（offline 818、all 822 不变）：拦截 `ctrl+shift+esc` 归一化后的 `ctrl+shift+escape` 且不暴露可执行 steps，`alt+f4` 仍放行；新提示词进入 `liveInstructions` 与打开结果。未改 Rust 源码，`scripts/bin/openskyd.exe` 仍为 focus175 构建（3,551,232 字节，SHA-256 `B639FE6F068DA73756E1AFDECA56D4758F021F1936FF0675F1DBF87B67AE812F`）。

构建 `focus177`（Phase 7 第四片：计算器/记事本键盘输入提速，减少无效回合）：

- `press` 输入纯算术文本时不再整轮报错：`runtime/command-keys.js` 新增 `isArithmeticLiteral`，`runtime/command-validate-fields.js` 把 `"+"`、`"*"`、`"/8"`、`"238 * 47 + 156"` 等纯算术内容转成 `type` 输入（去掉空白），`bogus+` 这类含字母的非法快捷键仍报 `Unsupported shortcut`，错误提示明确要求一次只传一个按键/组合键并改用 `type` 输入文本或表达式。
- `runtime/engine-perform-open.js` 打开计算器后直接提示下一轮用一个批次发送 `type`（完整表达式）+ `press enter`，不要再逐键发一轮；打开记事本后提示一次性 `type` 全部三行（用 `"\n"` 分隔），空白文档不要按 `Ctrl+N`。
- `runtime/live-contract.js` 与 `runtime/command-schema.js` 的系统指令、工具描述同步补充：计算器使用完整表达式 `238*47+156`（`* / + - .` 直接按字面输入）并和 `enter` 合批；键盘连续操作（输入表达式+回车、`ctrl+a`+改写、连续按键）不要求中途观察时放进同一个桌面调用，避免一轮只做一个动作；记事本一次输入全部行，关闭遇到保存提示点一次“不保存”而不是反复按 `Alt+F4`。
- 现有测试补充断言（offline 818、all 822 不变）：`press "+"`、`"*"`、`"/8"`、带空格算术表达式转为 `type`，`/`、`2`、`=` 仍保持 `press`，`bogus+` 仍拒绝；计算器/批处理提示进入 `liveInstructions`、schema 和打开结果。`smoke`、`live-wiring`、`integration` 通过。本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 focus175 构建（3,551,232 字节，SHA-256 `B639FE6F068DA73756E1AFDECA56D4758F021F1936FF0675F1DBF87B67AE812F`）。

构建 `focus176`（Phase 7 第三片：实时任务窗口绑定、异常前台拦截、动作参数提示与短 waitFor）：

- 新增 `runtime/live-task-window.js` 并加入 `runtime/manifest.js`：实时任务首次 `open` 成功后记录新窗口 HWND；之后每个实时调用的物理动作自动绑定任务窗口并沿用现有 `verifyWindowTarget`/`assertWindowForeground` 校验，不需要模型手写 `window` 参数，也不会把自动绑定写进工作流 trace。截图前同样检查前台窗口；前台切到任务窗口以外的应用时抛出 `Paused · TaskWindowChanged` 并暂停，不再观察或操作“照片”等已有窗口。任务打开的所有窗口都关闭后只允许只读调用，写操作返回 `TaskWindowsClosed` 并提示结束汇报。
- `runtime/engine-perform-open.js` 在 `openVerified` 与普通 `waitForForegroundChange` 成功后记录 `lastOpenedWindow`；`runtime/live-call-start.js`、`runtime/live-call-start-batch.js`、`runtime/live-frames-capture.js`、`runtime/live-loop.js` 接入窗口登记、调用前校验与收尾清理，`live-loop` 失败分类把 `TaskWindowChanged`/`TaskWindowsClosed` 归入暂停。
- 动作校验提示更直白：`press` 缺少 `text` 时直接说明并给出 `"enter"`、`"ctrl+a"`、`"ctrl+l"`、`"alt+f4"` 示例；`waitFor` 缺少或空的 `expect` 提示给出 `{"text":"保存"}`、`{"change":true}` 示例并说明 role 单独无效；实时 schema、声明和系统指令同步强调 `press` 必填 `text`、`waitFor` 必填 `expect`。
- 实时调用中的 `waitFor` 默认超时改为 1500ms，并钳制在 50–2500ms（`LIVE_WAIT_DEFAULT_MS`/`LIVE_WAIT_MAX_MS`）；`waitFor` 条件提前满足仍立即返回，超时后尽快把控制权还给模型重新观察，避免连续两次 5 秒空等。本地命令与工作流的 `Engine.waitFor` 仍保留 50–20000ms 上限。
- 新增 3 项窗口/校验/超时测试（offline 818、all 822），覆盖：任务窗口登记与只读收尾、`prepareTaskCall`/`gateTaskFrame` 对外部前台的拦截、`Engine.runSteps` 的 `taskWindow` 绑定且不污染 trace、`press`/`waitFor` 错误提示与实时 waitFor 默认/上限钳制。`smoke`、`live-wiring`、`integration` 通过。本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 focus175 构建（3,551,232 字节，SHA-256 `B639FE6F068DA73756E1AFDECA56D4758F021F1936FF0675F1DBF87B67AE812F`）。
- 路线图同步：Phase 7 后续加入窗口与任务掌控（原生窗口枚举、激活/最小化/最大化/移动/关闭及本地命令、live 步骤摘要）和内置 CUA 的四项启发（代码模式批量执行、UIA 增量 diff、窗口对象/快照复用、按需只回传关键截图），详见桌面会话交接文档。

构建 `focus175`（Phase 7 第二片：后台填字，仅对空的聚焦输入框使用 ValuePattern）：

- 原生 UIA 扫描为可写字段增加 `valueEmpty` 标记（仅 `settable` 且 ValuePattern 当前值为空时为 true），普通 UIA 与编号快照都输出该字段；观察层只在为 true 时保留，避免给旧测试数据和 PowerShell host 增加噪音。
- `type` 走 OS 路径时，如果 `typeMode` 为 `auto`（默认）、驱动支持 `setValue`、文本非空，且当前聚焦字段是 `edit`/`combobox`、同一窗口的观察项里存在唯一匹配的空 `settable` 字段（有 automationId 时按 automationId 匹配，没有时要求该项 focused），就调用现有 `driver.setValue` 后台写入，不抢焦点、不移动鼠标。成功后清掉旧观察缓存，并把本次输入标记为非键盘路径，避免后面的 Send 点击被改写成 Enter。
- 非空字段、automationId 不一致、多个候选、`setValue` 返回 false 或抛普通错误时都回退原来的分块键盘输入；敏感/密码字段仍由原有 preflight 拒绝。`setValue` 返回 null（原生异步处理中）时不再补键盘输入，避免重复写入。
- 新增 `runtime/engine-perform-type-background.js`，并加入 `runtime/manifest.js`；`config.json` 或 `DSH_OPENSKY_TYPE_MODE` 设为 `keyboard` 或 `off` 可完全关闭后台填字，只走键盘输入。旧 PowerShell host 不返回 `valueEmpty`，自动保持原键盘行为。
- Rust 单测新增空值标记断言（编辑框初始 `value_empty`，写入后重新扫描变为 false），44 项通过；JS 新增 2 项后台填字与回退测试（offline 815、all 819）；`scripts/bin/openskyd.exe` 更新为 3,551,232 字节，SHA-256 `B639FE6F068DA73756E1AFDECA56D4758F021F1936FF0675F1DBF87B67AE812F`。与 `focus174` 二进制同进程交错 A/B 20 轮：编号快照墙钟中位 32.3ms → 33.0ms，UIA 26ms → 26ms，未见明显回退（当轮前台为 DeepSeek Harness，仅 3 个可见控件，空值读取只针对可写字段）。

构建 `focus174`（Phase 7 第一片：原生 UIA 语义点击扩展到 Toggle / SelectionItem / ExpandCollapse 模式）：

- `native/openskyd/src/uia.rs` 的缓存请求新增 `UIA_TogglePatternId`、`UIA_SelectionItemPatternId`、`UIA_ExpandCollapsePatternId`。复选框、开关按钮优先走 `TogglePattern`，单选框、标签页、列表项、树项、数据项优先走 `SelectionItemPattern`，组合框、菜单项、树项和拆分按钮在缺少 `InvokePattern` 时走 `ExpandCollapsePattern`（已展开时点击折叠，否则展开）；按钮等仍优先 `InvokePattern`，无响应的控件沿用指针点击回退。
- 语义点击仍由现有的 `driver.invoke` 路径执行，不新增 JS 动作或配置项；命中语义模式的控件在编号快照的 `invoke` 标记为 true，调用时无需抢焦点或移动鼠标，`borrow` 模式仍会恢复前台；旧 PowerShell host 继续保留原有 `InvokePattern` 行为。
- Rust 单测新增模式选择表和真实 Win32 复选框 `TogglePattern` 断言（44 项通过）；`test/native-host.test.mjs` 的缓存 UIA 端到端测试新增 WinForms 复选框通过 `driver.call('invoke')` 后台勾选并断言 `CheckedChanged` 文本为 `True`（JS 测试总数不变，offline 813、all 817）。`scripts/bin/openskyd.exe` 更新为 3,549,184 字节，SHA-256 `FF69FC6BA076E9566E1215F0FDB03E66EB0EA0024AF467EB8DF4F757443D8374`。
- 同一豆包前台窗口下与 `focus173` 二进制交错 A/B 测量 20 轮：编号快照墙钟中位 38.7ms → 38.4ms，UIA 30ms → 31ms，属于测量噪声（受当轮系统负载影响整体基线比此前高）；本片未改截图、编号或缩放逻辑。

构建 `focus173`（Phase 6 第九十四片：`runtime/live-loop.js` 拆出每轮监控刷新、调用分发与结果消息组装模块）：

- `runtime/live-loop.js` 从 336 行精简到 252 行，只保留 `run` 的初始化、模型流读取、计划调用循环、失败/接管处理与收尾编排；拆出 `runtime/live-loop-round.js`（109 行），提供 `resolveMonitorCount`（按数值显示器请求刷新主机显示器数量并维护 `knownMonitorCount`/`knownMonitorCountAt`）、`dispatchLiveRound`（调用 `dispatchRound`、上报 `call-start` 进度、更新 `latestZoom` 与上一张截图）和 `appendRoundResults`（组装 assistant 工具调用消息、错误/跳过/成功工具结果、回放记录 `recorder.addCall`、帧详情与缩放块以及动作摘要）。
- 拆分保持 `liveLoopMethods = { run }` 的导出、`run` 的调用顺序、监控数量判断、记录器调用时机、消息内容与错误文案不变；24 组 `LiveRunner.run` 场景快照拆分前后逐字节一致（142,389 字节，SHA-256 `8AB2ABBA166F3950929A4C6F1595233034017978F431011EC59E4104C654FC6B`）。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；新增 live-loop-round 结构/行为测试（现共 97 项），覆盖行数/依赖边界、导出键、监控数量刷新、调用分发与进度回调、结果消息与记录器行为；既有 live-loop 结构测试同步检查新模块存在。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 813 项、`npm run test:all` 817 项通过。

构建 `focus172`（Phase 6 第九十三片：`runtime/workflow-replay-actions.js` 拆出窗口确认、输入动作与指针动作模块）：

- `runtime/workflow-replay-actions.js` 从 252 行精简到 77 行，保留 `createReplayActions` 的动作分发与步骤后预期检查；拆出 3 个模块：`runtime/workflow-replay-actions-window.js`（25 行，`createReplayActionWindow` 提供 `confirmWindow`/`ensureStepWindow`/`prepareStepWindow`，承接有预期窗口时的刷新校验与状态变更前的窗口采纳）、`runtime/workflow-replay-actions-input.js`（119 行，`createReplayInputActions` 承接 type/press 的 CDP 字段与 UIA 敏感字段校验/焦点漂移重聚焦/重复与按住钳制，以及 setValue 后台写入、点击+输入回退、清空与点击后窗口复验）、`runtime/workflow-replay-actions-pointer.js`（64 行，`createReplayPointerActions` 承接 click 预览等待、UIA/OCR/CDP/坐标分支、scroll 默认值与 drag 组装）。
- 拆分保持 `createReplayActions` 的导出、`runAction` 的调用顺序、`state.expectedWindow` 判定、map 调用次数、偏差类型与错误文案不变；78 组 `replayRich` 场景快照逐字节一致（36,827 字节，SHA-256 `FD884046B94B00511A3F520DA38ADEC6842ACD564B8EDDB04000950E54224AAC`）。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；新增 action 子模块结构测试（现共 96 项），覆盖行数/依赖边界、导出键、窗口采纳与确认、press 重复与按住钳制、纯坐标点击分发；既有 action 结构测试同步改为检查分发模块与子模块边界。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 812 项、`npm run test:all` 816 项通过。

构建 `focus171`（Phase 6 第九十二片：`runtime/workflow-replay.js` 拆出录制步骤动作与步骤后预期检查模块）：

- `runtime/workflow-replay.js` 从 297 行精简到 74 行，只保留 `replayRich` 的循环编排（等待步骤、取消/检查、偏差记录与结果文案）并继续转出 `replay`；拆出 `runtime/workflow-replay-actions.js`（252 行）：`createReplayActions` 承接录制步骤的动作分支与步骤后预期检查，包括 open 清空预期窗口、状态变更前的窗口确认、type/press 的 CDP 字段与 UIA 敏感字段校验及重复/按住钳制、setValue 后台写入与点击+输入回退/清空、click 预览等待与 UIA/OCR/CDP/坐标分支、scroll/drag、UnsupportedAction 分类以及步骤后 `expect` 的 OCR/视觉回退偏差记录。
- 拆分时把重复的“有预期窗口时刷新窗口并校验、否则采纳录制窗口”逻辑收进 `confirmWindow`/`ensureStepWindow` 两个内部辅助函数，保持原有 `state.expectedWindow` 判定、map 调用次数、偏差类型与错误文案不变。
- 拆分前后 78 组 `replayRich` 场景快照逐字节一致（36,827 字节，SHA-256 `FD884046B94B00511A3F520DA38ADEC6842ACD564B8EDDB04000950E54224AAC`，覆盖空/非法步骤、wait/waitFor、控制取消与检查、窗口标题/句柄采纳与失配、缺失观察失败关闭、CDP/UIA/OCR/坐标点击、预览等待超时、文本/输入/敏感字段拒绝、setValue 后台与点击回退/清空/点击后窗口复验、滚动/拖拽默认值、步骤后预期 OCR/视觉回退与稳定成功、偏差日志写入与失败吞掉）。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；新增 workflow-replay 动作拆分结构测试（现共 95 项），覆盖模块行数、依赖边界、导出键、open/unsupported/scroll/CDP type 分发与步骤后预期检查。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 811 项、`npm run test:all` 815 项通过。

构建 `focus170`（Phase 6 第九十一片：评估 `cdp-session-attach.js` 保留；`runtime/observation.js` 拆成坐标网格、控件映射和截图绑定模块）：

- 评估 `runtime/cdp-session-attach.js`（129 行）后保留：主体是单个 `attachForForeground` 异步流程，连接复用、并发 in-flight 任务、负缓存和 `closeConnection` 状态交织；继续抽候选过滤/几何判断只会转移状态、收益有限。
- `runtime/observation.js` 从 135 行精简到 4 行纯重导出兼容门面，公共导出仍是 `sameSurface`、`toGrid`、`fromGrid`、`mapControls`、`bindCapture`；拆出 3 个模块：`runtime/observation-grid.js`（19 行，`validNum`、`sameSurface`、`toGrid`、`fromGrid` 物理像素/网格坐标换算与钳制）、`runtime/observation-controls.js`（79 行，UIA/宿主行安全脱敏与 `mapControls` 控件 ID、目标窗口、编号补全映射）、`runtime/observation-bind.js`（38 行，`matchesCapture` 窗口指纹匹配与 `bindCapture` 快照采纳/刷新/缓存清理）。
- 坐标换算、控件映射与截图绑定行为保持不变；拆分前后 19 组场景快照（覆盖 surface 数字/字符串/非法值比较、网格越界与四舍五入、fromGrid pointer 边界、畸形/重复/非法 ID、是否编号、跨窗口 target、敏感字段脱敏与 automationId 抑制、角落/小数矩形钳制、adopt/refresh/throw、无观测/同快照/各窗口字段与 rect 失配、无 fg、可选钩子缺失、signal 前后取消）逐字节一致（20,580 字节，SHA-256 `669C1584E24EC313CF0C3A23A9C5486995B143921D687D22BD8CA4D21F1464C5`）。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；新增 observation 拆分结构测试（现共 94 项），覆盖门面/模块行数、依赖边界、导出键/函数身份、坐标换算、敏感控件映射与 bindCapture 采纳/失配清理路径。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 810 项、`npm run test:all` 814 项通过。

构建 `focus169`（Phase 6 第九十片：评估 `cdp-websocket-tiny.js` 保留；`runtime/guard-actions-verify.js` 抽出区域、焦点漂移、缓存清理与结果辅助模块）：

- 评估 `runtime/cdp-websocket-tiny.js`（179 行）：focus114 已抽出帧编码和握手校验，剩下的是与 socket、facade 与 `protocolError` 紧耦合的逐帧状态机；再拆成回调解析器会增加间接层和分片状态分散风险，本轮保留不动。
- `runtime/guard-actions-verify.js` 从 136 行精简到 84 行，保留 `after` 与 `afterMark` 的验证编排；拆出 `runtime/guard-actions-verify-helpers.js`（50 行，`verifyRegionRect` 统一区域选择与输入框焦点 padding/钳制，`focusChangedMidAction` 判定动作期间焦点窗口漂移，`clearObservationCache` 清空 observation/ocr/numbered/numbers，`strayedOutcome` 生成窗口切换中止结果，`windowChangedAfter` 判定动作前后窗口变化）。
- `after`/`afterMark` 的调用顺序、返回结构、焦点漂移中止、mark 丢失降级、缓存清理、区域计算与 outcome 参数保持不变；拆分前后 21 组场景快照（覆盖跳过、mark 委托、正常 changed/无变化/窗口变化、无 before.frame、焦点漂移与同窗口继续、type/press 焦点矩形钳制、check 异常、afterMark 首次变化/阈值/超时/lost mark/窗口变化/异常、窗口变化 meta 保留 null/false/true）逐字节一致（29,170 字节，SHA-256 `E428E5D476D891843A3295CAA4B1E576BB0942D6F34BA98A8068C33D91D281F5`）。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-actions-verify 结构测试同步要求新模块并检查去重后的实现，新增 verify helper 拆分结构测试（现共 93 项），覆盖行数约束、依赖边界、导出键、区域计算、焦点漂移、缓存清理、strayed 结果、窗口变化值和 after/afterMark 调用路径。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 809 项、`npm run test:all` 813 项通过。

构建 `focus168`（Phase 6 第八十九片：评估 `fast-client-responses.js` 保留；`runtime/takeover-helper-core.js` 拆出状态/生命周期与停止轮询模块）：

- 评估 `runtime/fast-client-responses.js`（140 行）：focus126 已拆出请求体、工具块状态和 HTTP 连接，主文件剩下的 108 行 SSE 事件循环与终态处理是连续的生成器语义，继续硬拆会增加回调间接层并放大流式行为风险，本轮保留不动。
- `runtime/takeover-helper-core.js` 从 144 行精简到 9 行方法组合并门面，保留 `takeoverHelperCoreMethods` 导出和全部 11 个原型方法；拆出 2 个模块：`runtime/takeover-helper-state.js`（83 行，`_cleanupFiles`/`_writeState` 状态文件读写与节流、`begin`/`update` 进度与耗时更新、`finishAndStop` 收尾与延迟停止、`stop` 清理进程/IPC 文件）、`runtime/takeover-helper-poll.js`（67 行，`onStop` 订阅与退订、`pollStop` 停止文件去重与回调分发、`wasTakeoverStop`、`readResolution` 一次性读取、`waitForResolution` 轮询与取消）。
- 拆分时补齐了 `waitForResolution` 默认参数引用 `DEFAULT_MESSAGE_WAIT_MS` 的缺失导入：此前省略 `timeoutMs` 会抛 `ReferenceError`，现在按 `takeover-ipc.js` 的默认 6000ms 生效；显式传入超时的调用路径不变。
- 13 组场景快照（覆盖无路径、状态写入 30ms 节流、`begin` 截断与 `update` 阶段强制写入/耗时钳制、停止文件去重/回调异常/默认字段、一次性 resolution 消费、等待超时/取消、`finishAndStop` 立即与延迟停止、`stop` 清理与 kill 异常）拆分前后逐字节一致（14,432 字节，SHA-256 `B20C1B615EBD3BF21A6CA6FDCEA618F089FA359700E2F3D36E34CD4CE26861DC`）。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 takeover 结构测试同步要求新模块，新增 takeover-helper-core 拆分结构测试（现共 92 项），覆盖行数约束、依赖边界、导出键/函数身份、状态更新、停止轮询、默认超时取消、resolution 消费与收尾清理。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 808 项、`npm run test:all` 812 项通过。

构建 `focus167`（Phase 6 第八十八片：`runtime/live-frames-capture.js` 抽出请求构造、guard surface、元数据与 lastSnap 辅助模块）：

- `runtime/live-frames-capture.js` 从 144 行精简到 85 行，保留 `captureFrame` 的 OCR 失效、截图获取、附件保存、观察绑定、控件提示和诊断事件编排；拆出 `runtime/live-frames-capture-state.js`（114 行，`buildCaptureRequest` 处理 monitor 归一化、Set-of-Mark crop、一次性 settle sample 与上一帧复用提示，`sameFrameBytes` 判定 JPEG 字节相等，`normalizeCaptureRect` 归一化裁剪矩形，`applyGuardSurface` 绑定/回退/清理 guard surface，`buildFrameMeta` 生成或继承缩放元数据，`buildLastSnap` 组合 lastSnap 并复制 JPEG）。
- `captureFrame` 的调用顺序、返回值结构、guard 边界/OCR 清理、附件保存、观察绑定、控件/OCR 提示、`runStats` 计数、`lastSnap` 字段与诊断事件保持不变；拆分前后 77 组场景快照（覆盖 monitor 偏好/SOM/复用提示、Settle 采样一次性消费、retry 回退、OCR 清理与 setter 异常、reused/字节相等/JPEG 私有副本、裁剪矩形与 surface 回退、缩放元数据与最小尺寸、CDP/UIA/控件提示、abort 检查点、monitor 计数与 hash 继承）逐字节比对（157,585 字节，SHA-256 `2BCEA3A3F46D134B8E09C83F9136B8979690C5E4FCAAD6425D37AA556351AB1E`）完全一致。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 live-frames-snap 结构测试同步要求新模块，新增 live-frames-capture 拆分结构测试（现共 91 项），覆盖行数约束、依赖边界、导出键、请求构造、JPEG 判等、裁剪/表面绑定、元数据与 lastSnap 组合。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 807 项、`npm run test:all` 811 项通过。

构建 `focus166`（Phase 6 第八十七片：`runtime/guard-observation-state.js` 抽出窗口指纹匹配、焦点来源与最近输入格式化模块）：

- `runtime/guard-observation-state.js` 从 141 行精简到 95 行，保留 `stateInfo` 的只读探测、前台校验、观察过期判断与可操作控件摘要；拆出 `runtime/guard-observation-state-format.js`（80 行，`matchesWindow` 比较前台窗口指纹与可选 rect，`describeFocus` 统一 CDP/UIA/容器/无焦点四类 `Focus:` 文案并返回 `liveEditable`/`liveSensitive` 状态，`formatLastInputLine` 处理最近输入目标的新鲜度、窗口/可编辑/敏感抑制与坐标文案）。
- `stateInfo` 调用顺序、返回结构、窗口/观察/焦点/最近输入/稀疏 UIA 提示/控件列表文案保持不变；拆分前后 119 组场景快照（覆盖各类观察过期与窗口/屏幕/rect 字段差异、CDP 与 UIA 焦点分支、敏感与容器识别、最近输入边界/窗口/抑制条件、稀疏 UIA 提示、控件截断/脱敏/非聚焦项、driver.state verifiedForeground 与回退路径异常）逐字节比对（114,562 字节，SHA-256 `4DDA3BEFE0EB34DA85398C8D1B04DC857AB8058E868B1094062843E8AEBFCAA6`）完全一致。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-observation 结构测试同步要求新模块，新增 guard-observation-state 拆分结构测试（现共 90 项），覆盖行数约束、依赖边界、导出键、窗口指纹比较、焦点分支和最近输入格式化。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 806 项、`npm run test:all` 810 项通过。

构建 `focus165`（Phase 6 第八十六片：`runtime/live-loop.js` 抽出文案格式化与运行收尾/录制模块）：

- `runtime/live-loop.js` 从 414 行精简到 336 行，只保留 `LiveRunner.run` 的会话初始化、回合流式读取、桌面调用编排、截图回灌、失败/接管处理和状态清理；拆出 2 个模块：`runtime/live-loop-format.js`（60 行，`buildInitialUserText` 组装初始用户提示并过滤空项，`buildToolResultParts` 统一工具结果文案、缩放/只读/get_state 摘要、错误与控件/浏览器/快捷键卡片拼接，`summarizeRoundResults` 归一化 round-actions 状态与 reflection/readOnly 字段）、`runtime/live-loop-finalize.js`（65 行，`normalizeLiveArgs` 保留目标校验与时间/轮次钳制及录制判定，`buildLiveRunNotes` 生成超时/轮次/取消/错误/暂停结束说明，`finalizeLiveRecording` 异步保存工作流草稿并生成截断/字段/保存失败提示与诊断事件）。
- `liveLoopMethods.run` 的调用顺序、返回值结构、日志与诊断事件、工作流草稿字段及保存异常处理保持不变；拆分前后用 24 组场景快照（覆盖空/超长目标、参数上下界钳制与非法回退、初始用户文案与无控件/无浏览器/无快捷键卡片分支、富工具结果/缩放/只读 get_state/参数错误、反思暂停、连续两次截图失败、最大轮次、失败暂停、首帧普通错误与驱动断开建议、预取消/中途取消/外部接管、无动作/无数据目录/保存草稿/120 步截断/保存异常录制、数字显示器刷新）逐字节比对（142,389 字节，SHA-256 `A328305B5177F326969F21F7D5623DF6441FEBB2D698F18BBD60225A48247D58`）完全一致。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；新增 live-loop 拆分结构测试（现共 89 项），覆盖行数约束、依赖边界、导出键、参数归一化、初始文案、工具结果组装、回合状态汇总、结束说明与录制保存/截断/异常收尾。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 805 项、`npm run test:all` 809 项通过。

构建 `focus164`（Phase 6 第八十五片：`runtime/workflow-replay.js` 抽出窗口守卫与目标解析/等待模块）：

- `runtime/workflow-replay.js` 从 423 行精简到 297 行，保留 `replayRich` 的步骤编排、动作分支、偏差记录与回放结果文案，并继续转出 `replay`；拆出 2 个模块：`runtime/workflow-replay-window.js`（80 行，`createReplayWindowGuard` 基于共享 `{ expectedWindow, currentStep }` 状态提供 `titleMatches`、`sameWindowSafe`、`ensureRecordedWindow`，覆盖 96 字符长标题前缀匹配、窗口句柄优先、标题回退、缺句柄/观察缺失失败关闭与首次状态变更窗口采纳）、`runtime/workflow-replay-target.js`（64 行，`createReplayTargetResolver` 提供 `runWait` 可中断等待步骤组装与超时/控制异常处理、`resolveClickTarget` CDP/UIA/OCR/坐标目标解析与 OcrFallback/VisualCoordinateFallback 偏差、`verifyResolvedTargetWindow` OCR 目标窗口校验与 expectedWindow 写入）。
- 公共导出保持兼容：`runtime/workflow-replay.js` 继续导出 `replay` 与 `replayRich`；拆分前后用 78 组场景快照（覆盖空/非法步骤、wait/waitFor 参数与超时/控制异常、检查和取消时序、窗口标题/句柄采纳与失配、缺失观察失败关闭、CDP/UIA/OCR/坐标点击、预览等待超时、文本/输入/敏感字段拒绝、setValue 后台与点击回退/清空/点击后窗口复验、滚动/拖拽默认值、步骤后预期 OCR/视觉回退与稳定成功、偏差日志写入与失败吞掉）逐字节比对（36,827 字节）完全一致。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；workflow-replay 结构测试同步要求新模块并检查内部实现已下沉，新增 workflow-replay 窗口守卫/目标解析拆分结构测试（现共 88 项），覆盖行数约束、依赖边界、导出键、窗口匹配与采纳拒绝分支、等待步骤、点击目标解析与 OCR 窗口校验。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 804 项、`npm run test:all` 808 项通过。

构建 `focus163`（Phase 6 第八十四片：`runtime/engine-wait.js` 抽出预期解析、变化检测、稳定性采样与文本匹配模块）：

- `runtime/engine-wait.js` 从 371 行精简到 91 行，只保留 `engineWaitMethods.waitFor` 的轮询编排、短分片等待与结果文案；拆出 4 个模块：`runtime/engine-wait-expect.js`（72 行，`parseWaitExpectation` 负责期望字段解析、超时/间隔钳制、角色与 OCR 匹配、条件标签和区域参数校验，并导出 `snapMonitor`、`regionAbs`、`matchesRegionCapture`、`jpegBytes` 纯辅助）、`runtime/engine-wait-change.js`（111 行，`prepareWaitChange` 采集 mark 与全屏/区域基线，`pollWaitChange` 处理 diffMark 阈值/缺失基线/区域裁剪回退与快照逐字节比较）、`runtime/engine-wait-stable.js`（45 行，`createWaitStable` 维护连续采样状态、`pollWaitStable` 处理 settleSample 轻量采样降级到 snap 快照并校验同一显示器连续两次一致）、`runtime/engine-wait-text.js`（113 行，`createWaitText` 封装 DOM 检查、只读 UIA 探测/刷新回退、OCR 900ms 节流与 disappear 失败关闭判定及明细输出）。
- `engineWaitMethods` 仍只导出 `waitFor`，默认 `check = () => this.check()`、异常传播、每次 `check()` 调用次数与关键分段时机保持不变；拆分前后 61 组场景快照（含期望解析/钳制/条件标签、默认与禁用条件、主副/全部/无效显示器选择、区域基线匹配与裁剪失败、mark/diffMark 成功/阈值/缺失基线/抛错回退、全屏与区域快照空样本/逐字节比较、settleSample 两连采样/空值/非字符串/抛错降级、标题空白折叠与超长截断、UIA 扫描/刷新回退/角色匹配/OCR 角色放宽/OCR 强制刷新与 900ms 节流、DOM 命中/缺失/异常与 disappear 失败关闭、取消检查抛错和默认 check 参数）逐项完全一致。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；engine 结构测试同步要求新模块，新增 engine-wait 拆分结构测试（现共 87 项），覆盖行数约束、依赖边界、导出键、解析/区域辅助、变化回退、稳定采样、文本匹配与 waitFor 主流程。本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 803 项、`npm run test:all` 807 项通过。

构建 `focus162`（Phase 6 第八十三片：`runtime/guard-actions-input.js` 抽出击键前复探与分块保持两个方法模块）：

- `runtime/guard-actions-input.js` 从 92 行精简到 8 行方法组合门面，只保留 `guardActionInputMethods = { recheckBeforeInput, stays }` 的导出顺序；拆出 `runtime/guard-actions-input-recheck.js`（43 行，`recheckBeforeInput` 负责击键前重探焦点、敏感字段断言、窗口句柄归一化与借窗目标校验、安全密码键放宽、字段变化拦截和 `focusBefore` 更新）和 `runtime/guard-actions-input-stay.js`（49 行，`stays` 负责分块间前台窗口核对、焦点复探、敏感/密码字段直接拒绝、字段变化拦截与 `focusBefore` 更新）。
- `recheckBeforeInput`、`stays` 的方法顺序、`guardActionBeforeMethods` 合并结果和 `Guard.prototype` 非枚举安装保持不变；拆分前后 42 组场景快照（含无 focus 驱动回退、探测抛错/空结果、敏感断言、前后窗口句柄空白与缺失、数值句柄 trim 相等、借窗目标匹配/不匹配/无目标、安全键 Tab 与 Shift+Tab、Enter 与 type 字段变化、显式 before 覆盖、sanitize 结果替换，以及 stays 的前台异常/空值/变化、无 focus 驱动、焦点探测失败、敏感与 isPassword 字段、字段变化、成功更新和 sanitize 异常）完全一致。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-actions-before 结构测试同步要求新模块并检查 input 门面不再保留方法实现，新增 guard-actions-input 拆分结构测试（现共 86 项），覆盖行数约束、依赖边界、导出身份与顺序，以及两个方法的关键错误文案和状态更新。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 802 项、`npm run test:all` 806 项通过。

构建 `focus161`（Phase 6 第八十二片：`runtime/guard-actions-preflight.js` 抽出审批与审批后复验模块）：

- `runtime/guard-actions-preflight.js` 从 160 行精简到 92 行，保留 `before` 的前置检查、light 快速路径、UIA map/hit 解析、风险分类、审批决策以及 before-frame/mark 捕获编排；拆出 `runtime/guard-actions-preflight-approval.js`（57 行，`snapshotReviewedTarget` 深拷贝已审前台窗口与字段矩形、`approvalRequest` 构造审批载荷与 kind 回退、`assertApprovalOutcome` 归一化拒绝与不可用错误、`restoreAfterApproval` 处理审批面板关闭后的激活、120ms 延迟、前台恢复、同窗口校验与错误映射）和 `runtime/guard-actions-preflight-recheck.js`（47 行，`recheckObservationAfterApproval` 在 `open` 外按数字标注匹配决定 `NUMBERS_TTL` 并复验观察绑定，`recheckFocusAfterApproval` 在输入动作上重探焦点、拒绝敏感控件并比较已审窗口与字段，保留安全密码键 Tab 的放宽和原有错误文案）。
- `guardActionPreflightMethods.before`、合并后的 `guardActionBeforeMethods` 与 `Guard.prototype` 的非枚举安装保持不变；拆分前后 62 组场景快照（含 light 快速路径、browser 输入清焦点、map 缓存/异常与 click/drag/scroll 分支、审批 denied/rejected/cancelled/timeout/unavailable 及载荷深拷贝、activate 失败与同窗口/前台异常映射、观察 TTL 与 open 跳过、焦点字段/hwnd/敏感键/探测失败/无 driver.focus 分支、审批后时间戳与 frame/mark 回退）完全一致。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-actions-before 结构测试同步要求新模块并检查 preflight 依赖边界，新增 guard-actions-preflight 拆分结构测试（现共 85 项），覆盖行数约束、导出键、深拷贝、审批载荷与结果校验、恢复流程、观察复验、焦点复验及合并后的 `before` 审批链路。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 801 项、`npm run test:all` 805 项通过。

构建 `focus160`（Phase 6 第八十一片：`runtime/guard-batch-reflect.js` 抽出无变化连击状态与纯证据比较模块）：

- `runtime/guard-batch-reflect.js` 从 147 行精简到 90 行，保留 `reflectBatch` 的判定编排与返回结构；拆出 `runtime/guard-batch-streak.js`（22 行，`noteProgress` 清理对应签名并重置反思状态、`recordNoChange` 按 30 秒窗口统计同动作次数与全局连续无变化次数）和 `runtime/guard-batch-evidence.js`（57 行，纯函数 `compareBatchEvidence` 计算控件集增删与焦点/前台/标题变化、`classifyBatchChange` 维护分类优先级与缺失像素证据兜底、`buildBatchEvidence` 组装结构化证据并保留 6 位比例精度）。
- `guardBatchReflectMethods` 的方法顺序、合并后的 `guardBatchMethods` 和 `Guard.prototype` 安装均保持 noteProgress/recordNoChange/reflectBatch 与原有行为不变；拆分前后 29 组场景快照（含单次无变化、同动作连续两次/三次、旧 streak 超窗口重置、阈值边界、像素/UIA/焦点/标题/窗口切换、对话框优先、缺失像素证据、6 位比例、streak 方法直接调用）完全一致。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-batch 结构测试同步要求新模块并检查 reflectBatch 不再保留内部比较逻辑，新增 guard-batch-reflect 拆分结构测试（现共 84 项），覆盖行数约束、依赖边界、导出键、纯比较分类、streak 状态与合并后的 reflectBatch 流程。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 800 项、`npm run test:all` 804 项通过。

构建 `focus159`（Phase 6 第八十片：`runtime/stream-hedge.js` 抽出候选路由打开与首包竞速模块）：

- `runtime/stream-hedge.js` 从 165 行精简到 87 行，只保留 `hedgedStream` 主流程（首包超时竞速、禁用对冲时的直接流、最终续读与 `finally` 收尾）并继续再导出 `abortableRelay`；拆出 2 个模块：`runtime/stream-hedge-candidates.js`（43 行，`hedgeCandidates` 候选列表筛选/回退主路由、`createHedgeOpener` 顺序打开候选并带 `hasMore()` 状态、`onHedge`/`onHedgeError` 回调与同步打开失败回退）、`runtime/stream-hedge-race.js`（52 行，`raceHedgeLegs` 首包竞速循环：主路由/备选失败回收、备选错误上报、继续打开下一个备选、全部死亡时抛出最后错误或返回空）。
- 拆分前后 23 组对冲场景快照（25 个顶层键，含主路由快速返回、主路由超时切备选、无备选时重试主路由、备选异步/同步打开失败后换下一个、所有备选同步失败继续等主路由、主路由失败后备选胜出、全部死亡时错误优先级、`hedgeMs=0` 禁用对冲、回调抛错吞掉、预中止与中途 abort、reasoningEffort 透传）完全一致；`fast-client.js` 继续导出 `hedgedStream` 与 `abortableRelay`，公共导出不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 stream-hedge 结构测试同步检查新模块与 `yield* raceHedgeLegs`，并新增 stream-hedge 候选/竞速拆分结构测试（现共 83 项），覆盖行数约束、依赖边界、候选筛选、打开器顺序与失败回退、竞速获胜和空腿收尾行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 799 项、`npm run test:all` 803 项通过。

构建 `focus158`（Phase 6 第七十九片：`runtime/workflow-recorder.js` 抽出焦点守卫与调用级预期收尾模块）：

- `runtime/workflow-recorder.js` 从 146 行精简到 108 行，保留 `WorkflowRecorder` 构造/`addCall`/`build`、录制上限 `MAX_RECORDED_STEPS` 与 trace 遍历、跳过污染标记、窗口信息归一等编排逻辑；拆出 `runtime/workflow-record-focus.js`（21 行，`focusFieldSensitive` 吸收策略层的敏感焦点判断、`selectorFromFocusField` 从焦点字段生成带 96/24 上限的选择器并拒绝敏感控件），并把调用收尾的预期分配逻辑 `finalizeRecordExpectations` 并入已有的 `runtime/workflow-record-expect.js`（46 → 69 行，早先步骤统一 `stable`，截断或敏感跳过污染时末步 `stable`，否则按调用级快照推导末步预期）。
- 拆分前后 32 组行为场景快照（40 个顶层键，含构造函数归一化、焦点选择器截断与敏感拒绝、`beforeObs`/`afterObs`/entry.focus 三种敏感焦点跳过、setValue 例外、阻断与已执行的跳过污染、120 步截断与尾随无效项、窗口标题/ID 归一化、各动作参数归一化和多步预期分配）完全一致；`workflows.js`、`workflow-dispatch.js`、`workflow-store-draft.js` 的导入路径和公共导出保持不变。
- 新模块 `runtime/workflow-record-focus.js` 已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 workflow-recorder 结构测试同步检查新模块与拆出的 `finalizeRecordExpectations`，并新增 focus 拆分结构测试（现共 82 项），覆盖行数约束、依赖边界、焦点守卫、选择器生成与调用级预期收尾行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 798 项、`npm run test:all` 802 项通过。

构建 `focus157`（Phase 6 第七十八片：`runtime/guard-pointer-policy.js` 拆为目标窗口策略、指针目标断言与观察区域校验模块，保留方法组合并门面）：

- `runtime/guard-pointer-policy.js` 从 145 行精简到 8 行方法组合并门面，按原顺序合并 `checkTargetWindowPolicy`、`assertPointerTargets`、`assertPointerWithinObservation` 三个方法，公共导出仍是 `guardPointerPolicyMethods`；拆出 3 个模块：`runtime/guard-pointer-window.js`（53 行，目标顶层窗口存在/可见/句柄一致校验、`ask` 策略失败关闭与按调用缓存失败）、`runtime/guard-pointer-assert.js`（44 行，非严格本地命令/回放下的视口越界检查、命中窗口验证与后台 UIA 目标窗口检查）、`runtime/guard-pointer-observation.js`（56 行，观察有效指针区域与 Windows RECT 右下开区间边界校验、无 hit-test 旧宿主回退、命中与目标窗口策略校验）。
- 拆分前后方法顺序、函数行为与 63 组快照（含缓存命中去重、边界像素、旧宿主回退、目标窗口 ask 拒绝等 53 个结果场景）完全一致；`guard-pointer-target.js` 继续从门面导入并合并方法，无需改调用方；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 guard-pointer-target 结构测试同步要求新模块，并新增 guard-pointer-policy 拆分结构测试（现共 81 项），覆盖行数约束、依赖边界、方法组合与目标窗口/观察区域校验行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 797 项、`npm run test:all` 801 项通过。

构建 `focus156`（Phase 6 第七十七片：`runtime/policy-identity.js` 拆为应用身份匹配与宿主/安全桌面守卫模块，保留纯重导出兼容门面）：

- `runtime/policy-identity.js` 从 145 行精简到 6 行纯重导出兼容门面，9 个公共导出（`URL_BROWSERS`、`baseName`、`matchToken`、`programAliases`、`patternTokens`、`appDisplayName`、`matchesApp`、`secureWindowReason`、`isHostApp`）保持不变；拆出 2 个模块：`runtime/policy-identity-match.js`（109 行，`details` 身份字段归一化、`baseName`、通配符与别名 token 缓存、`matchToken`、`programAliases`、`patternTokens`、`appDisplayName`、`matchesApp`）、`runtime/policy-identity-guard.js`（40 行，`SECURE_EXES`/`HOST_EXES`/`HOST_STEMS` 常量与 `secureWindowReason`、`isHostApp`）。
- 拆分前后导出键与 342 组应用/模式匹配、18 个浏览器候选、宿主与安全桌面判定样本逐项一致；`policy.js`、`policy-evaluate.js` 继续从 `runtime/policy-identity.js` 导入，无需改调用方；2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 policy 结构测试同步要求新模块，并新增 policy-identity 拆分结构测试（现共 80 项），覆盖行数约束、依赖边界、重导出引用、匹配与守卫行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 796 项、`npm run test:all` 800 项通过。

构建 `focus155`（Phase 6 第七十六片：`runtime/fast-client-openai.js` 拆为 SSE 事件解析与 DSH 分片流模块，保留客户端门面）：

- `runtime/fast-client-openai.js` 从 155 行精简到 44 行，保留 `FastOpenAIClient` 构造器、`preconnect`、`bodyFor` 与按原顺序委托的 `events`/`stream` 方法；拆出 2 个模块：`runtime/fast-client-openai-events.js`（46 行，`streamOpenAIEvents` 打开 chat/completions 流式请求、增量解析 SSE 并产出 reasoning/text/tool/usage/finish/error/done 事件与取消传播）、`runtime/fast-client-openai-stream.js`（81 行，`FINISH_KINDS` 映射、`streamOpenAIChunks` 的块增量输出、未知 finish_reason 失败关闭、空流/截断流错误分类与 abort/重试标记）。
- 拆分前后 9 组 SSE 场景（正常推理+文本+工具、并行工具索引、空流、截断流、未知/大写/过滤 finish_reason、网关错误、无 [DONE] 结束）的 events 序列、stream 分片、onFirstByte/onFirstChunk 计数与错误 retryWithDsh 标记逐项一致；`fast-client.js`、`fast-client-factory.js` 继续从 `runtime/fast-client-openai.js` 导入 `FastOpenAIClient`；2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 fast-client-openai 结构测试同步改查新模块导入边界，并新增拆分结构测试（现共 79 项），覆盖行数约束、依赖边界、模块导出、分片转换、错误分类与 abort 传播。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 795 项、`npm run test:all` 799 项通过。

构建 `focus154`（Phase 6 第七十五片：`runtime/driver-host-process.js` 把子进程事件接线拆到独立模块，保留 lifecycle 方法组门面）：

- `runtime/driver-host-process.js` 从 146 行精简到 95 行，仍导出 `driverHostProcessMethods`（`clearBorrowAbortTimer`、`cancelShortcutScan`、`start`、`stop`）；拆出 `runtime/driver-host-process-wire.js`（56 行，`wireHostProcess(driver, child)` 负责子进程 `error`/stdin `error` 处理、stderr 尾部缓冲、stdout JSON-lines 分发与 `exit` 时取消标记及 pending 拒绝）。
- `start()` 仍按原顺序解析启动、spawn、设置 `this.child`、接线并执行 `info({ fresh: true })` 握手；启动、stdout 响应、stderr、退出与停止的合成生命周期快照与拆分前完全一致；新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；原有 driver-host 结构测试同步改查新模块导入边界，并新增 driver-host-process 拆分结构测试（现共 78 项）。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 794 项、`npm run test:all` 798 项通过。

构建 `focus153`（Phase 6 第七十四片：`runtime/shortcut-cache-dynamic.js` 拆为扫描入口、结果合并与生命周期模块，保留方法组兼容门面）：

- `runtime/shortcut-cache-dynamic.js` 从 158 行精简到 10 行方法组兼容门面，按原顺序合并 9 个方法（`get`、`needsDynamicScan`、`beginDynamicScan`、`endDynamicScan`、`mergeDynamic`、`runStarted`、`runEnded`、`clear`、`dispose`），公共导出仍是 `shortcutCacheDynamicMethods`；拆出 3 个模块：`runtime/shortcut-cache-dynamic-entry.js`（75 行，`get` 卡片创建/标题刷新/注册表合并、`needsDynamicScan`、`beginDynamicScan` 去重与失败退避、`endDynamicScan` 释放并记录失败时间）、`runtime/shortcut-cache-dynamic-merge.js`（51 行，`mergeDynamic` 按静态键去重、过滤扫描结果、限制动态上限并持久化注册表）、`runtime/shortcut-cache-dynamic-lifecycle.js`（35 行，`runStarted`/`runEnded` 活跃运行计数与会话停止延迟清理定时器、`clear` 清空状态并删除缓存文件、`dispose` 刷写注册表并注销退出监听）。
- 拆分前后导出键、9 个方法顺序与函数源码完全一致；`app-shortcuts.js` 继续从门面导入并以非枚举属性安装到原型；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-cache-dynamic 拆分结构测试（现共 77 项），覆盖行数约束、依赖边界、方法顺序、动态扫描占位/合并/退避与生命周期行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 793 项、`npm run test:all` 797 项通过。

构建 `focus152`（Phase 6 第七十三片：`runtime/shortcut-registry-shared.js` 拆为注册表结构常量、数据存取与前置校验模块，保留纯重导出兼容门面）：

- `runtime/shortcut-registry-shared.js` 从 156 行精简到 7 行纯重导出兼容门面，15 个公共导出（5 个常量、5 个文本清理函数、`fingerprintApp`、3 个文件/数据辅助函数、`checkShortcutPreconditions`）保持不变；拆出 3 个模块：`runtime/shortcut-registry-schema.js`（42 行，注册表常量与 `normalizeIntentKey`、`cleanIntentDisplay`、`cleanChord`、`cleanScannedChord`、`cleanUse`）、`runtime/shortcut-registry-storage.js`（55 行，`fingerprintApp`、`emptyData`、`emptyOverrides`、`writeJsonFile`）、`runtime/shortcut-registry-preconditions.js`（64 行，`checkShortcutPreconditions` 的快捷键合法性、IME、应用类别、焦点/密码字段与危险快捷键校验）。
- 拆分前后导出键、函数源码与 20 余组清理/指纹/前置校验样本完全一致；`shortcut-registry.js` 与各内部模块继续从门面导入，无需改调用方；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-registry-shared 拆分结构测试（现共 76 项），覆盖行数约束、依赖边界、纯重导出与各模块行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 792 项、`npm run test:all` 796 项通过。

构建 `focus151`（Phase 6 第七十二片：`runtime/live-frames-text.js` 拆为图片裁剪、控件/OCR 与显示器标签模块，保留方法组兼容门面）：

- `runtime/live-frames-text.js` 从 164 行精简到 10 行兼容门面，按原顺序合并 4 个方法（`pruneOldImages`、`formatControls`、`withOcrHint`、`formatMonitorLine`），公共导出仍是 `liveFrameTextMethods`；拆出 3 个模块：`runtime/live-frames-images.js`（37 行，`pruneOldImages` 按保留数量和重复图预算裁剪请求副本、补回完整截图引用并清理失效图片缓存）、`runtime/live-frames-controls.js`（109 行，`formatControls` 保留显式编号与顺序补号、敏感字段脱敏与聚焦提示、控件去重和截断，`withOcrHint` 在 UIA 控件较少时追加缓存 OCR 文本）、`runtime/live-frames-monitor.js`（22 行，`formatMonitorLine` 生成显示器、捕获区域、裁剪与 0–1000 网格说明）。
- 拆分前后导出键、方法顺序、函数源码与 9 组格式化/裁剪行为完全一致；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-frames-text 拆分结构测试（现共 75 项），覆盖行数约束、依赖边界、方法组引用、敏感控件脱敏、OCR 去重与图片裁剪。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 791 项、`npm run test:all` 795 项通过。

构建 `focus150`（Phase 6 第七十一片：`runtime/shortcut-packs.js` 拆为共享辅助、应用类别、Office 类别与通用包模块，保留按类别索引的兼容门面）：

- `runtime/shortcut-packs.js` 从 166 行精简到 23 行兼容门面，仍导出 `SHORTCUT_PACKS`（11 个类别及原键顺序）与 `curatedPack(category)`；拆出 4 个模块：`runtime/shortcut-packs-common.js`（21 行，`pack` 行归一化与 `commonEdit` 8 个通用编辑意图）、`runtime/shortcut-packs-apps.js`（94 行，browser、editor、explorer、notepad、terminal、chat、system 七类快捷方式包）、`runtime/shortcut-packs-office.js`（39 行，word、excel、powerpoint 三类快捷方式包）、`runtime/shortcut-packs-generic.js`（14 行，generic 回退包）。
- 拆分前后导出键、11 个类别键顺序、全部快捷方式条目与 `curatedPack` 查询结果完全一致；4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-packs 拆分结构测试（现共 74 项），覆盖行数约束、依赖与导出、类别顺序、公共辅助、Office 条目与通用回退。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 790 项、`npm run test:all` 794 项通过。

构建 `focus149`（Phase 6 第七十片：`runtime/plugin-contracts.js` 拆为系统指令、命令契约、实时输出与实时元数据模块，保留纯重导出兼容门面）：

- `runtime/plugin-contracts.js` 从 174 行精简到 5 行纯重导出兼容门面，5 个公共导出（`instructions`、`commandOutput`、`liveOutput`、`commandToolMeta`、`liveToolMeta`）保持不变；拆出 4 个模块：`runtime/plugin-contracts-instructions.js`（10 行，系统指令模板与 `maxSteps` 注入）、`runtime/plugin-contracts-command.js`（51 行，`commandOutput` 输出 schema/渲染器与 `commandToolMeta`）、`runtime/plugin-contracts-live-output.js`（94 行，`liveOutput` 输出 schema 与文本渲染器）、`runtime/plugin-contracts-live-meta.js`（18 行，`liveToolMeta` 工具元数据与参数 schema）。
- 拆分前后导出键、指令文本、工具元数据、输出 schema 与 3 组命令渲染/6 组实时渲染结果完全一致；`test/review-fixes.test.mjs` 的 live output schema 静态断言改为读取新模块；4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 plugin-contracts 拆分结构测试（现共 73 项），覆盖行数约束、依赖与导出、元数据、命令与实时输出渲染。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 789 项、`npm run test:all` 793 项通过。

构建 `focus148`（Phase 6 第六十九片：`runtime/live-call-start.js` 拆为监视器解析、守卫批次与快照刷新模块，保留轻薄调用门面）：

- `runtime/live-call-start.js` 从 176 行精简到 44 行门面，保留 `liveCallStartMethods.startCall` 的调用生命周期（`busy`/`baseline` 挂起与恢复、绑定观察 ID、`currentObsId` 更新、`takeBaseline` 后调度快捷扫描）；拆出 3 个模块：`runtime/live-call-start-monitor.js`（36 行，`resolveCallMonitor` 解析参数、按需 `driver.info({ fresh: true })` 刷新显示器计数、归一化 monitor 并判断 `monitorChanged`）、`runtime/live-call-start-batch.js`（77 行，`runGuardedCall` 在 `engine.exclusive` 内执行步骤、保存 zoom 帧、判定只读快路径、settle 轮询、调用快照刷新并组装返回结果）、`runtime/live-call-start-refresh.js`（42 行，`refreshCallSnapshot` 负责 OCR 缓存保留策略、`annotatedSnap`/`browserHint` 调用与异常时 fail-closed 失效清理）。
- 核对新旧导出键、方法签名与 `test/phase2-structure.test.mjs` 原 live-call-start 断言更新为门面/子模块边界；新增 live-call-start 拆分结构测试（现共 72 项），覆盖行数约束、依赖与导出、监视器刷新/参数归一化、OCR 保留策略、异常失效清理与只读批次快路径；43 组针对 `startCall` 的差分场景返回值、异常、调用序列与状态一致。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 788 项、`npm run test:all` 792 项通过。

构建 `focus147`（Phase 6 第六十八片：`runtime/engine-perform-type.js` 拆为浏览器输入通道、焦点校验与系统分块输入模块，保留轻薄分发门面）：

- `runtime/engine-perform-type.js` 从 178 行精简到 21 行分发门面，只保留 `engineTypeHandlers.type(step, check, ctx, target, driver)`，按原顺序调用浏览器标签字段、浏览器 ref、活动浏览器输入和系统输入路径；拆出 3 个模块：`runtime/engine-perform-type-browser.js`（80 行，`typeBrowserByText` 按标签解析可编辑字段、`typeBrowserByRef` 按已记录 ref 键入、`tryTypeActiveBrowser` 活动页面输入通道与拒绝/失效错误直通，并维护 `_lastTypeBrowser`、`_lastTraceItem` 与输入记录）、`runtime/engine-perform-type-focus.js`（39 行，`verifyTypeFocus` 在借用前复用或探测焦点、失败关闭并拒绝密码/敏感字段）、`runtime/engine-perform-type-os.js`（62 行，`typeTextChunks` 借用内输入前复检、40 字符分块并避免切断 UTF-16 代理对、每块后检查接管，`recordTypedInput` 用最终焦点记录输入位置、窗口与敏感标记）。
- `runtime/engine-perform-input.js` 继续从 `runtime/engine-perform-type.js` 导入 `engineTypeHandlers`；拆出前后 28 组差分场景的返回值、异常文案/错误码与状态记录一致；`test/fixes-regression.test.mjs` 两处 engine 源码拼接清单已加入 3 个新模块，`test/phase2-structure.test.mjs` 原有 engine-perform-input 断言更新为检查轻薄门面并新增 engine-perform-type 拆分结构测试（现共 71 项），覆盖行数约束、依赖边界、浏览器标签/ref/活动通道、焦点失败关闭、最终输入记录和代理对分块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 787 项、`npm run test:all` 791 项通过。

构建 `focus146`（Phase 6 第六十七片：`runtime/driver-capture.js` 拆为标记对比、截图录制与帧文件方法模块，保留轻薄门面）：

- `runtime/driver-capture.js` 从 185 行精简到 10 行方法组门面，按原顺序合并 12 个方法（`markScreen`、`diffMark`、`diffMarkPair`、`snap`、`crop`、`zoom`、`record`、`captureFrame`、`pruneFrames`、`jpegFor`、`compare`、`clipboardImage`）；拆出 3 个模块：`runtime/driver-capture-mark.js`（35 行，`markScreen` 区域/显示器标记截图参数归一化、`diffMark` 与 `diffMarkPair` 的 `nomark` 处理和变更比例计算）、`runtime/driver-capture-snap.js`（78 行，`snap` 的内存 JPEG 快照与编号控件前 60 项裁剪映射、`crop`、`zoom` 放大截图、`record` 按秒数计算超时的 GIF 录制）、`runtime/driver-capture-frames.js`（77 行，`captureFrame` 帧文件命名与裁剪、`pruneFrames` 按时间戳与序号分组保留最近 40 帧并清理失效 JPEG 缓存、`jpegFor` 的 1440 边长 JPEG 缓存、`compare` 像素差异与 `clipboardImage`）。
- `driver.js` 继续从 `runtime/driver-capture.js` 导入 `driverCaptureMethods` 并以非枚举属性安装到原型；拆分前后 12 个方法的键顺序和函数源码完全一致；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 driver-capture 拆分结构测试（现共 70 项），覆盖行数约束、依赖边界、方法顺序与合并、快照参数裁剪、缩放/录制参数、帧裁剪与 JPEG 缓存行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 786 项、`npm run test:all` 790 项通过。

构建 `focus145`（Phase 6 第六十六片：`runtime/workflow-compile.js` 拆为形状辅助、步骤编译、输入解析与输入绑定模块，保留纯重导出）：

- `runtime/workflow-compile.js` 从 187 行精简到 4 行纯重导出，9 个公共导出（`bind`、`bindRich`、`compile`、`fieldsOf`、`isRich`、`norm`、`normName`、`parseJson`、`validName`）保持不变；拆出 4 个模块：`runtime/workflow-compile-shape.js`（22 行，`parseJson`、`norm`、`isRich`、`normName`、`validName`、`fieldsOf`）、`runtime/workflow-compile-steps.js`（29 行，`compile` 将本地命令行编译为步骤并提取小写占位符字段，校验步数/类型/长度/未知命令/占位符格式）、`runtime/workflow-compile-inputs.js`（59 行，`parseNamedInputs` 仅按已知字段名切分逗号命名输入，`parseInputs` 处理单字段位置值/命名值、多字段命名值、JSON 输入及数量/类型/非空/长度校验）、`runtime/workflow-compile-bind.js`（82 行，`bind` 回填文本、恢复非枚举 `CURSOR_TARGET` 标记并校验控件名长度；`bindRich` 回填录制步骤，在原文本被变量替换后将匹配的 `text`/`title` 预期降级为 `stable`，含单字符独立词匹配规则）。
- `workflows.js`、`runtime/workflow-dispatch.js`、`runtime/workflow-commands.js`、`runtime/workflow-recorder.js`、`runtime/workflow-store-file.js`、`runtime/workflow-store-draft.js` 继续从 `runtime/workflow-compile.js` 引用；拆分前后 9 个公共导出的键与函数源码一致；4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 workflow-compile 拆分结构测试（现共 69 项），覆盖行数约束、依赖边界、编译/占位符、命名与 JSON 输入、单字段逗号保留、光标目标标记恢复及预期降级规则。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 785 项、`npm run test:all` 789 项通过。

构建 `focus144`（Phase 6 第六十五片：`runtime/shortcut-registry-core.js` 拆为构造器安装门面、缓存存储方法与动态条目方法）：

- `runtime/shortcut-registry-core.js` 从 187 行精简到 35 行，只保留 `ShortcutRegistryCore` 构造器（路径默认值、初始数据、加载）和按原顺序用 `Object.defineProperty` 把方法组安装到原型上的循环；拆出 2 个模块：`runtime/shortcut-registry-core-storage.js`（73 行，`load` 对注册表与覆盖文件做版本/结构校验和损坏回退、`prune` 按 TTL 清理过期应用、`persistCache`/`persistOverrides` 写盘并更新 `savedAt`、`flush` 与 `clearCache`）、`runtime/shortcut-registry-core-dynamic.js`（93 行，`fingerprint`、`getApp` 签名变化时失效旧动态项、`appEntry` 创建/更新条目、`dynamicFor` 新鲜度过滤与副本返回、`mergeDynamic` 限额/去重/角色与来源截断并持久化）。
- `ShortcutRegistryCore` 的 11 个原型方法顺序、非枚举且可写可配置的属性描述符和函数源码与拆分前逐项一致，`ShortcutRegistryOverrides`、`ShortcutRegistryEntries` 与 `ShortcutRegistry` 的继承链不变；2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-registry-core 拆分结构测试（现共 68 项），覆盖行数约束、依赖边界、方法分组安装顺序、加载损坏回退、TTL 清理、动态合并去重/限额与指纹失效。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 784 项、`npm run test:all` 788 项通过。

构建 `focus143`（Phase 6 第六十四片：`runtime/workflow-store.js` 拆为跨进程锁、原子文件存取与草稿保存模块，保留薄门面）：

- `runtime/workflow-store.js` 从 200 行精简到 4 行纯重导出，公共导出仍是 `acquireWorkflowLock`、`withWorkflowLock`、`save`、`load`、`saveWorkflowDraft`、`saveWorkflowDraftAsync` 六个；拆出 3 个模块：`runtime/workflow-store-lock.js`（103 行，锁等待/过期常量、经独立 `.reap` 锁串行化的陈旧锁清理、带令牌校验的 `tryAcquireWorkflowLock`、同步与异步重试获取、`withWorkflowLockSync` 与事件循环友好的 `withWorkflowLock`）、`runtime/workflow-store-file.js`（22 行，`save` 写唯一临时文件后原子 rename 并清理残留、`load` 缺失返回空对象并校验顶层结构）、`runtime/workflow-store-draft.js`（82 行，`draftSlug` 与 `uniqueName` 命名去重、`buildSavedWorkflow` 克隆步骤并生成字段元数据、`isRecordedWorkflow` 校验与同步/异步加锁草稿保存）。
- `workflows.js`、`runtime/workflow-dispatch.js`、`runtime/workflow-commands.js` 继续从 `runtime/workflow-store.js` 引用，公共导出的函数源码与拆分前逐项一致；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 workflow-store 拆分结构测试（现共 67 项），覆盖行数约束、依赖边界、公共导出等价、锁获取释放、原子存取、草稿命名去重与非法草稿拒绝。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 783 项、`npm run test:all` 787 项通过。

构建 `focus142`（Phase 6 第六十三片：`runtime/engine-core.js` 拆为借用生命周期、运行时辅助、窗口目标校验与步骤判定模块，保留薄门面）：

- `runtime/engine-core.js` 从 204 行精简到 15 行门面，按原顺序组合 16 个原型方法并继续再导出 `engineStaticMethods`，唯一导出仍是 `engineCoreMethods`、`engineStaticMethods`；拆出 4 个模块：`runtime/engine-core-borrow.js`（28 行，`withBorrow` 的低干扰借用模式、`borrowBegin`/`borrowEnd` 恢复、取消中止清理与激活失败提示）、`runtime/engine-core-runtime.js`（65 行，`videosDir`、`markPx` 覆盖层屏幕坐标映射、`exclusive` 批处理串行锁、`check` 中止检查、`browserAttached` 及屏幕观察 ID 匹配、`toPx` 像素换算）、`runtime/engine-core-window.js`（62 行，`windowTargetError` 的 `WINDOW_TARGET_STALE` 错误码、`verifyWindowTarget` 的窗口查询/前台身份回退/隐藏最小化/前台变化校验、`assertWindowForeground` 动作前前台复核）、`runtime/engine-core-steps.js`（49 行，`isMutating`/`isSpatialPointer`/`isTransitionTrigger`/`hasLaterSpatial` 步骤形态判断，以及静态 `windowActions` 与会话发送类标签判断 `isSendLike`）。
- `engine.js` 继续从 `runtime/engine-core.js` 导入 `engineCoreMethods` 与 `engineStaticMethods`，16 个原型方法与 2 个静态方法保持原有非枚举安装方式；拆分前后逐项比对方法键顺序与函数源码完全一致；`test/fixes-regression.test.mjs` 两处 engine 源码拼接清单已加入 4 个新模块，`test/phase2-structure.test.mjs` 新增 engine-core 拆分结构测试（现共 66 项），覆盖行数约束、依赖下沉、门面组合顺序、借用恢复/中止、窗口目标校验、步骤判定与静态标签匹配。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 782 项、`npm run test:all` 786 项通过。

构建 `focus141`（Phase 6 第六十二片：`runtime/command-validate.js` 拆为通用字段、waitFor、zoom 与数值范围校验，保留轻薄编排门面）：

- `runtime/command-validate.js` 从 206 行精简到 24 行编排门面，唯一公共导出仍是 `validate(steps, { allowInternalItem })`，保持整批先校验后返回、步骤顺序与错误文案不变；拆出 4 个模块：`runtime/command-validate-fields.js`（117 行，动作合法性含 step 编号错误、内部 `item` 拒绝、text 类型/长度与数字转字符串、open 的 URL/路径/AUMID/应用名、press 归一化、effect、scroll/record/wait 范围、`id`/`token`/`browser_ref`/`browser_text` 互斥与格式、点击目标要求、window 绑定与 `normalizeWindowTarget`）、`runtime/command-validate-wait.js`（40 行，waitFor 的 `expect` 对象/布尔字段/文本长度/change 区域/`timeoutMs`/`intervalMs` 校验）、`runtime/command-validate-zoom.js`（29 行，zoom 中心点与区域归一化、四舍五入后夹紧到 1000 网格、zoomTo 的文本或编号目标要求）、`runtime/command-validate-ranges.js`（17 行，repeat/hold 范围、drag 坐标、位置与区域边界检查）。
- `commands.js` 继续从 `runtime/command-validate.js` 导出 `validate`；拆分前后用 6142 组定向加随机输入（含 `allowInternalItem` 两种模式）做差分比对，返回值、错误文案与输入原地修改一致；4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 command-validate 拆分结构测试（现共 65 项），覆盖行数约束、依赖下沉、调用顺序、错误 step 编号与各分支行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 781 项、`npm run test:all` 785 项通过。

构建 `focus140`（Phase 6 第六十一片：`runtime/plugin-host.js` 拆为审批助手、快捷方式工件与 pending 快照模块）：

- `runtime/plugin-host.js` 从 215 行精简到 122 行，保留驱动生命周期（`ensureDriver` 单飞启动、防已销毁竞争、启动失败清理）、全局桌面锁、预热、销毁与 `makeApprover` 委托；拆出 3 个模块：`runtime/plugin-approval.js`（61 行，`createApprover` 的 `DSH_OPENSKY_APPROVAL` panel/dsh/auto 路径、本地确认面板详情的控件/坐标/窗口/风险/效果描述与 DSH approval 回退），`runtime/plugin-shortcuts.js`（41 行，`createShortcutHost` 的持久化 `ShortcutRegistry`、会话级 `AppShortcutCache` 切换时释放旧缓存/flush 旧注册表、稳定 `LaunchShortcutIndex` 与销毁释放），`runtime/plugin-pending.js`（20 行，`createPendingStore` 的每会话一次性 pending 快照、定时器清理与 `get/set/clear/clearAll`）。
- `index.js`、`tool-command.js`、`tool-live.js` 继续从 `runtime/plugin-host.js` 导入 `createPluginHost` 并使用原 host 方法名；`test/review-fixes.test.mjs` 的 prewarm 必须经过 `withDesktopLock`、销毁后重查与 `ensureDriver` 先查 `disposed` 再 spawn 的静态断言保持不变并通过。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 plugin-host 拆分结构测试（现共 64 项），覆盖行数约束、依赖下沉、pending 会话隔离与清理、快捷方式工件复用与销毁、审批 `allowed-once` 映射与无 approval 服务回退、mock 驱动下 `ensureDriver` 复用和 `dispose` 停止。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 780 项、`npm run test:all` 784 项通过。

构建 `focus139`（Phase 6 第六十片：`runtime/engine-perform-pointer.js` 拆为打开、点击、指针运动与有序门面）：

- `runtime/engine-perform-pointer.js` 从 218 行精简到 14 行有序门面，按原分发顺序组合 `open`、`move`、`click`、`double_click`、`right_click`、`drag`、`scroll` 七个指针/窗口动作；拆出 3 个模块：`runtime/engine-perform-open.js`（40 行，`appLabels`/`cap` 标签回退、Notepad/Calculator `openVerified` 前台校验分支与 `openProgram` + 前台变化等待），`runtime/engine-perform-click.js`（116 行，`click`/`double_click`/`right_click` 的浏览器 ref 点击、坐标点击 UIA InvokePattern 优先与明确无操作回退、指针点击与输入框 `noteLastInput` 记录），`runtime/engine-perform-motion.js`（67 行，`move`、`drag` 坐标归一化/校验与 `scroll` 的 CDP 优先、歧义不重发、原生滚轮锚点回退）。
- `engine-perform.js` 继续从 `runtime/engine-perform-pointer.js` 导入 `enginePointerHandlers`；`test/fixes-regression.test.mjs` 的两处 engine 源码拼接清单同步加入 3 个新模块，保留坐标点击 UIA 仅使用观测前台窗口控件与守卫指针目标校验的静态断言。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 engine-perform-pointer 拆分结构测试（现共 63 项），覆盖行数约束、依赖下沉、门面顺序与引用一致性、UIA Invoke 点击、move/drag/scroll 与 calculator 打开分支。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 779 项、`npm run test:all` 783 项通过。

构建 `focus138`（Phase 6 第五十九片：`runtime/action-ir.js` 拆为步骤映射、快捷方式语法、命令解析、渲染与兼容门面）：

- `runtime/action-ir.js` 从 231 行精简到 5 行纯重导出兼容门面，公共导出仍是 `ACTION_IR_VERSION`、`IR_OPS`、`toIR`、`fromIR`、`compileShortcutStep`、`looksLikeChord`、`parseActionCommand`、`isActionIRSyntax`、`irToStep`、`summarizeIR` 十项；拆出 4 个模块：`runtime/action-ir-steps.js`（58 行，legacy/IR 动作名映射、`IR_OPS`、`toIR` 启动标记转 IR、`fromIR` 反向还原与 `compileShortcutStep`）、`runtime/action-ir-shortcuts.js`（64 行，具名按键表、`looksLikeChord` 组合键判定、`parseShortcutControl` 的 list/resolve/forget/learn 子命令解析与作用域/焦点标记/尾段和弦提取）、`runtime/action-ir-parse.js`（73 行，`parseActionCommand` 的快捷方式/find/switch/wait/click/press/open 新语法解析、legacy 路径让位与 `isActionIRSyntax`）、`runtime/action-ir-render.js`（40 行，`irToStep` 的 wait/click/press/open 转步骤、`.lnk`/AUMID 启动标记与 `summarizeIR` 摘要）。
- `engine-action-ir.js`、`engine-command-builtin.js`、`engine-command-local.js` 继续从 `runtime/action-ir.js` 导入原函数；legacy `local()` 优先、数字点击让位、带引号/路径/URL 打开拒绝、无 registry 短路与启动快捷方式 round-trip 行为保持不变。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 action-ir 拆分结构测试（现共 62 项），覆盖行数约束、依赖下沉、十项兼容导出、IR 双向映射、组合键/快捷方式子命令、命令解析与渲染摘要。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 778 项、`npm run test:all` 782 项通过。

构建 `focus137`（Phase 6 第五十八片：`runtime/fast-client-config.js` 拆为 patch 解析、路由凭据解析、消息整形与兼容门面）：

- `runtime/fast-client-config.js` 从 228 行精简到 4 行纯重导出兼容门面，公共导出仍是 `parseProviderFromPatch`、`profileDirs`、`findProviderConfig`、`readCredentialMap`、`resolveApiKey`、`toOpenAIMessages` 六个函数；拆出 3 个模块：`runtime/fast-client-patch.js`（84 行，`stripQuotes` 引号/行内注释解析、缩进计算与 `parseProviderFromPatch` 的 `llm-pi-ai` provider 路由字段抽取）、`runtime/fast-client-credentials.js`（70 行，`profileDirs` 启动 profile 发现、`findProviderConfig` 环境变量覆盖与 patch/base 配置读取、`readCredentialMap` 凭据文件读取、`resolveApiKey` 凭据服务/环境变量/凭据文件回退）、`runtime/fast-client-messages.js`（60 行，`toOpenAIMessages` 的 system/user/assistant/tool 映射、工具调用参数序列化、缺失截图占位符与工具截图延后合并）。
- 同时移除旧 `fast-client-config.js` 顶部未导出、未使用且缺少 `http`/`https` 导入的重复 `agents`/`agentFor` 死代码；keep-alive 连接实际由 `runtime/fast-client-transport.js` 的 `agentFor` 提供，不影响任何调用路径。
- `fast-client.js`、`fast-client-factory.js` 与 `fast-client-openai-body.js` 继续从 `runtime/fast-client-config.js` 导入原函数；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 fast-client-config 拆分结构测试（现共 61 项），覆盖行数约束、兼容导出、YAML 引号/注释解析、凭据读取与解析回退、环境变量覆盖、消息整形和占位符。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 777 项、`npm run test:all` 781 项通过。

构建 `focus136`（Phase 6 第五十七片：`runtime/fast-client-openai.js` 拆为请求体构造、工具调用索引、HTTP 连接与客户端事件循环模块）：

- `runtime/fast-client-openai.js` 从 230 行精简到 155 行，保留 `FastOpenAIClient` 构造器、`preconnect`、`bodyFor` 委托、SSE 事件解析与 DSH 分片流转换；拆出 3 个模块：`runtime/fast-client-openai-body.js`（18 行，`buildOpenAIBody` 的消息映射、工具 schema、`tool_choice` 与 `reasoning_effort` 装配）、`runtime/fast-client-openai-tools.js`（48 行，`createOpenAIToolState` 的显式/缺省工具索引分配、`call_id` 身份映射、无身份增量跟随当前工具与非法索引兜底）、`runtime/fast-client-openai-wire.js`（31 行，`openChatStream` 的 HTTP/HTTPS 请求打开、abort 处理与跨分块 UTF-8 网关错误体解码）。
- `fast-client.js`、`fast-client-factory.js` 继续从 `runtime/fast-client-openai.js` 导入 `FastOpenAIClient`；请求体、并行工具调用索引、未知 finish_reason 失败关闭、空流/截断流错误分类与取消传播行为保持不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 fast-client-openai 拆分结构测试（现共 60 项），覆盖模块行数约束、依赖下沉、请求体映射、工具索引绑定与非法索引兜底、客户端委托和事件循环导出。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 776 项、`npm run test:all` 780 项通过。

构建 `focus135`（Phase 6 第五十六片：`runtime/tool-live.js` 继续拆为锁前准备、锁内桌面栈与 borrow 清理模块）：

- `runtime/tool-live.js` 从 248 行精简到 119 行，保留 `createLiveTool` 的参数入口、桌面锁编排、HUD 生命周期、结果整形与投影；拆出 3 个模块：`runtime/tool-live-prepare.js`（81 行，目标校验、取消早退、配置与模型路由解析、推理强度、直连传输选择、图片模型校验、快速流构建与取消检查）、`runtime/tool-live-stack.js`（66 行，锁内创建 Guard、BrowserCDP、Engine、LiveRunner，并装配 HUD 日志、快捷方式缓存、浏览器通道与直连传输标签）、`runtime/tool-live-borrow.js`（18 行，borrow 模式下运行结束释放桌面，或停止/接管/取消时重置 borrow 状态）。
- `index.js` 继续从 `runtime/tool-live.js` 导入 `createLiveTool`；工具行为保持不变：取消提前返回、模型校验先于全局桌面锁、锁内启动 helper、HUD 接管/暂停/错误收尾、borrow 释放/重置与结果投影顺序不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 tool-live 编排拆分结构测试（现共 59 项），覆盖模块行数约束、门面依赖与私有类/清理逻辑下沉、取消早退、锁内桌面栈装配与 borrow 释放/重置分支；`test/review-fixes.test.mjs` 的模型校验顺序断言改为检查 prepare 模块内 `assertImageModel` 先于 `buildFastStream`、主流程中 `prepareLiveCall` 先于 `withDesktopLock` 与 `ensureDriver`，borrow 清理静态断言同步纳入 tool-live-borrow 模块；`test/fixes-regression.test.mjs` 的 borrowReset 静态拼接同步纳入该模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 775 项、`npm run test:all` 779 项通过。

构建 `focus134`（Phase 6 第五十五片：`runtime/driver-apps.js` 拆为应用目录、路径助手、启动路由与前台校验模块）：

- `runtime/driver-apps.js` 从 233 行精简到 8 行门面，按原顺序组合 `openVerified`、`openProgram` 两个 `WindowsDriver` 应用方法；拆出 4 个模块：`runtime/driver-apps-catalog.js`（25 行，Edge/Word/Excel/VS Code/WhatsApp/Teams/豆包 启动项与 Shell 已知文件夹映射）、`runtime/driver-apps-paths.js`（42 行，`folderPath` 的用户目录/OneDrive 候选解析与 `doubaoPath` 的标准安装目录、开始菜单快捷方式探测）、`runtime/driver-apps-open.js`（114 行，`spawnDetached`、通过环境变量传递目标的 `cmd start` 安全打开、AUMID/URL/路径/文件夹/应用目录/通用程序的启动路由与引号控制字符拒绝）、`runtime/driver-apps-verify.js`（59 行，`openVerified` 的已有窗口判定、Notepad 恢复、3 秒前台轮询、受保护桌面拒绝、焦点切换与陈旧观察处理）。
- `driver.js` 继续从 `runtime/driver-apps.js` 导入 `driverAppMethods`；2 个原型方法的名称和顺序保持不变，`winApps`/`SHELL_FOLDERS` 只留在 catalog 模块，文件系统路径探测只留在 paths 模块，`spawn` 与命令/程序导入只留在 open 模块，`delay` 只留在 verify 模块。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 driver-apps 拆分结构测试（现共 58 项），覆盖模块行数约束、门面依赖与私有函数下沉、应用目录与 Shell 映射、未知文件夹和豆包路径探测、启动路由拒绝无效程序/带引号 URL、受保护桌面拒绝。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 774 项、`npm run test:all` 778 项通过。

构建 `focus133`（Phase 6 第五十四片：`runtime/cdp-actions.js` 拆为 ref 查找、点击几何、键入与焦点探测模块）：

- `runtime/cdp-actions.js` 从 229 行精简到 12 行门面，按原顺序组合 9 个 `BrowserCDP` 动作方法；拆出 4 个模块：`runtime/cdp-actions-refs.js`（45 行，`resolveRef` 的 ref 校验、观察绑定与陈旧观察拒绝，`findRefByText` 的角色过滤、可编辑控件筛选和按钮/链接优先排序）、`runtime/cdp-actions-click.js`（76 行，`_refRect` 的滚动与可见交集中心计算、`_viewport` 尺寸读取、`clickRef` 的鼠标事件分发与歧义输入标记、`clickByText` 的按文本点击）、`runtime/cdp-actions-type.js`（93 行，`typeRef` 的单任务聚焦/敏感检查/替换输入、`typeActive` 的活动元素检查、光标选区保留写入与失败分类）、`runtime/cdp-actions-focus.js`（34 行，`activeFocus` 的只读 DOM 焦点探测与密码字段标签隐藏）。
- `browser-cdp.js` 继续从 `runtime/cdp-actions.js` 导入 `cdpActionMethods`；9 个原型方法名称和顺序保持不变，`REF_RE`/`normText` 只留在 refs 模块，点击几何与键入分别只引入所需依赖，`DOM_SENSITIVE_HELPER` 独立留在 focus 模块。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-actions 拆分结构测试（现共 57 项），覆盖模块行数约束、依赖导入、分组导出与合并顺序、ref 校验与可编辑字段查找、点击与视口默认值、键入歧义标记和焦点探测；`test/browser-cdp.test.mjs` 的滚动/可见交集静态断言同步纳入 cdp-actions-click 模块，phase2 的 cdp-dom 脚本使用断言同步纳入 type/focus 模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 773 项、`npm run test:all` 777 项通过。

构建 `focus132`（Phase 6 第五十三片：`runtime/cdp-input.js` 拆为快捷键发送、已验证滚动与页面查询模块）：

- `runtime/cdp-input.js` 从 236 行精简到 10 行门面，按原顺序组合 7 个 `BrowserCDP` 方法；拆出 3 个模块：`runtime/cdp-input-shortcut.js`（109 行，`supportsShortcut` 的浏览器快捷键能力判断、`pressShortcut` 的按键事件分发、逐次页面键守卫、密码框拒绝、歧义输入标记与守卫状态复检）、`runtime/cdp-input-scroll.js`（109 行，`_scrollOffset` 的可滚动祖先偏移求和、`scrollBy` 的滚轮分发、偏移轮询与未验证滚动标记）、`runtime/cdp-input-page.js`（30 行，`pageText`、`pageInfo` 与 `hasText` 的页面文本查询和出现/消失判断）。
- `browser-cdp.js` 继续从 `runtime/cdp-input.js` 导入 `cdpInputMethods`；7 个原型方法的名称和顺序保持不变，`node:crypto`、快捷键归一化、密码安全键判断和页面守卫脚本只留在 shortcut 模块，滚动上限与文本归一化分别留在 scroll 和 page 模块。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-input 拆分结构测试（现共 56 项），覆盖模块行数约束、依赖导入、分组导出与合并顺序、快捷键能力判断、无基线偏移时禁止滚轮分发以及页面文本与存在性查询，并把 shortcut 模块纳入 cdp-dom 脚本使用断言。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 772 项、`npm run test:all` 776 项通过。

构建 `focus131`（Phase 6 第五十二片：`runtime/live-call.js` 拆为观察快照、受 Guard 保护的桌面调用与陈旧观察恢复模块）：

- `runtime/live-call.js` 从 256 行精简到 10 行门面，按原顺序组合 `observationSnapshot`、`startCall`、`recoverCall` 三个 `LiveRunner` 方法；拆出 3 个模块：`runtime/live-call-snapshot.js`（53 行，工作流记录用的 UIA 观察快照、敏感控件与焦点字段名称脱敏、自动化 ID 省略）、`runtime/live-call-start.js`（176 行，监视器参数刷新与归一化、引擎独占调用、缩放帧存储、只读批次判定、屏幕稳定等待、新快照/提示/快捷方式卡片收集与活动基线恢复）、`runtime/live-call-recover.js`（30 行，陈旧观察后的稳定采样、新截图与提示补发、失败时快照失效）。
- `live.js` 继续从 `runtime/live-call.js` 导入 `liveCallMethods`；3 个原型方法名称和顺序保持不变，`isSensitiveControl`/`safeControlName` 只留在 snapshot 模块，`parseArgs`/`normalizeMonitorArg` 只留在 start 模块。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-call 拆分结构测试（现共 55 项），覆盖模块行数约束、导出集合与合并顺序、敏感快照脱敏、受保护批次执行与只读恢复提示。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 771 项、`npm run test:all` 775 项通过。

构建 `focus130`（Phase 6 第五十一片：`runtime/live-hints.js` 拆为浏览器提示、控件提示、屏幕稳定采样、用户接管检测与快捷方式扫描模块）：

- `runtime/live-hints.js` 从 264 行精简到 14 行门面，按原顺序组合 9 个 `LiveRunner` 提示与辅助方法；拆出 5 个模块：`runtime/live-hints-browser.js`（51 行，`formatBrowserHint` 的页面控件去重与密码框标注、`browserHint` 的按需 CDP 观察）、`runtime/live-hints-controls.js`（49 行，`controlsHint` 复用 Guard 控件缓存或直接 UIA 采样并转 0–1000 网格）、`runtime/live-hints-settle.js`（64 行，`waitScreenSettled` 的轻量采样、截图回退和稳定帧复用标记）、`runtime/live-hints-takeover.js`（22 行，`takeBaseline` 与 `tookOver` 的空闲时间接管判断）、`runtime/live-hints-shortcuts.js`（84 行，`shortcutCardFor`、`domShortcutCandidates` 与 `scheduleShortcutScan` 的后台扫描预约、合并和诊断）。
- `live.js` 继续从 `runtime/live-hints.js` 导入 `liveHintMethods`；`formatBrowserHint`、`browserHint`、`controlsHint`、`waitScreenSettled`、`takeBaseline`、`tookOver`、`shortcutCardFor`、`domShortcutCandidates`、`scheduleShortcutScan` 9 个原型方法的名称和顺序保持不变，`node:timers/promises` 延迟导入只留在 settle 模块。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-hints 拆分结构测试（现共 54 项），覆盖模块行数约束、分组导出与合并顺序、浏览器提示去重和密码框标注、控件提示输出、跳过稳定采样、接管判断以及静态卡片与禁用状态快捷方式候选。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 770 项、`npm run test:all` 774 项通过。

构建 `focus129`（Phase 6 第五十片：`runtime/engine-perform-input.js` 拆为按键、键入与后台 setValue 三个处理器模块）：

- `runtime/engine-perform-input.js` 从 276 行精简到 10 行门面，只按原顺序组合 `press`、`type`、`setValue` 三个处理器；拆出 3 个模块：`runtime/engine-perform-press.js`（66 行，浏览器页面快捷键直通、敏感字段按键保护、焦点探测失败拒绝、借用内输入前复检与 OS 按键回退）、`runtime/engine-perform-type.js`（178 行，按标签查找浏览器字段、按 ref 键入、活动浏览器输入通道、焦点校验与 40 字符分块键入）、`runtime/engine-perform-set-value.js`（38 行，敏感控件拒绝、UIA ValuePattern 后台填值与输入记录）。
- `engine-perform.js` 继续从 `runtime/engine-perform-input.js` 导入 `engineInputHandlers`；合并后的处理器名称与顺序保持 `press`、`type`、`setValue`，`isSafePasswordKey` 只留在 press 模块、`isSensitiveControl` 只留在 setValue 模块，键入与填值行为保持不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增输入处理器拆分结构测试（现共 53 项），覆盖模块行数约束、导出集合与合并顺序、浏览器快捷键直通、禁用浏览器通道时按标签键入拒绝，以及 setValue 的敏感控件拒绝、借用选项和输入记录；`test/fixes-regression.test.mjs` 的 engine 模块静态拼接清单同步纳入新模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 769 项、`npm run test:all` 773 项通过。

构建 `focus128`（Phase 6 第四十九片：`runtime/stream-hedge.js` 拆为可中止转发、对冲候选运行时与对冲流编排模块）：

- `runtime/stream-hedge.js` 从 277 行精简到 165 行，保留 `hedgedStream` 的签名、首包对冲和备用路由回退主流程，并继续再导出 `abortableRelay`；拆出 2 个模块：`runtime/stream-abort-relay.js`（44 行，`abortableRelay` 的 abort 竞态、迭代器校验与不等待的 `return()` 清理）、`runtime/stream-hedge-runtime.js`（88 行，`createHedgeRuntime` 的每候选 AbortController、外部 signal 竞态与监听清理、`open`/`advance`/`close`/`wait`/`throwIfAborted`/`finish`）。
- `fast-client.js` 继续从 `runtime/stream-hedge.js` 导入 `abortableRelay` 与 `hedgedStream`；首包超时、无替代路由时重试主路由、多个 alternate 失败回退、候选流关闭与监听器移除行为保持不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 stream-hedge 拆分结构测试（现共 52 项），覆盖依赖与模块行数约束、导出集合、`abortableRelay` 转发与不可迭代报错、候选打开/推进/关闭回收与中止检查。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 768 项、`npm run test:all` 772 项通过。

构建 `focus127`（Phase 6 第四十八片：`runtime/driver-host.js` 拆为进程生命周期、取消/中止与 RPC 三组方法模块）：

- `runtime/driver-host.js` 从 278 行精简到 10 行，只按原方法顺序组合 10 个 host 方法；拆出 3 个模块：`runtime/driver-host-process.js`（146 行，`clearBorrowAbortTimer`、`cancelShortcutScan`、`start` 的启动参数解析、stdout JSON-lines 分发、stderr 捕获与退出/错误清理、`stop`）、`runtime/driver-host-cancel.js`（80 行，`abortHost` 与 `cancelPending` 的 pending 拒绝、借用清理宽限期和定时器 abort）、`runtime/driver-host-rpc.js`（57 行，`call` 的超时重启/写入失败处理、`info` 的 4 秒缓存、`capabilities` 与 `bounds`）。
- `driver.js` 继续从 `runtime/driver-host.js` 导入 `driverHostMethods`；10 个原型方法名称和顺序保持不变（`clearBorrowAbortTimer`、`cancelShortcutScan`、`start`、`stop`、`abortHost`、`cancelPending`、`call`、`info`、`capabilities`、`bounds`），host 启动、取消宽限和 RPC 缓存语义不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 driver-host 拆分结构测试（现共 51 项），覆盖依赖与模块行数约束、分组及合并导出顺序、取消扫描、pending 拒绝与中止、RPC 拒绝与 info 缓存。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 767 项、`npm run test:all` 771 项通过。

构建 `focus126`（Phase 6 第四十七片：评估 `shortcut-profiles.js` 后保持纯静态数据不动；`runtime/fast-client-responses.js` 拆为请求体构造、工具块状态、HTTP 连接与客户端流模块）：

- 先评估 `runtime/shortcut-profiles.js`（286 行）：内容是常驻快捷键提示、各应用快捷键卡片与缓存常量，属于纯静态数据，没有控制流和外部依赖；再按主题拆文件只会增加导入和碎片，不会降低审查难度，因此保留不动。
- `runtime/fast-client-responses.js` 从 285 行精简到 140 行，保留 `ResponsesClient` 构造器、`preconnect`、`bodyFor` 委托与 `stream` 的 SSE 事件循环和终态处理；拆出 3 个模块：`runtime/fast-client-responses-body.js`（65 行，`buildResponsesBody` 的系统提示、用户截图、工具调用与 `function_call_output` 顺序、工具 schema、reasoning 参数）、`runtime/fast-client-responses-tools.js`（71 行，`createResponsesToolState` 的工具块身份键绑定、索引分配、未闭合工具集合与并行工具缺身份保护）、`runtime/fast-client-responses-wire.js`（31 行，`openResponsesStream` 的 HTTP/HTTPS 请求打开、abort 处理与跨分块 UTF-8 网关错误体解码）。
- `fast-client.js`、`fast-client-factory.js` 继续从 `runtime/fast-client-responses.js` 导入 `ResponsesClient`；消息映射、工具截图顺序、工具调用身份合并、`response.incomplete` 终态与错误重试标记行为保持不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 fast-client-responses 拆分结构测试（现共 50 项），覆盖依赖与模块行数约束、导出集合、请求体映射、reasoning 省略、工具块身份合并与并行工具缺身份抛错。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 766 项、`npm run test:all` 770 项通过。

构建 `focus125`（Phase 6 第四十六片：`runtime/launch-shortcuts.js` 拆为快捷方式元数据、`.lnk` 解析、扫描与查询索引模块）：

- `runtime/launch-shortcuts.js` 从 288 行精简到 5 行，只再导出原有 7 个 API；拆出 4 个模块：`runtime/launch-shortcut-common.js`（37 行，`LAUNCH_SHORTCUT` 标记、`markLaunchShortcut`、内置 `AUMID_APPS` 表与 `normalizeLookupName` 名称归一化）、`runtime/launch-shortcut-lnk.js`（100 行，纯 Node 的 Shell Link 解析器 `parseLnk` 与 UTF-16/GBK 字符串读取辅助）、`runtime/launch-shortcut-scan.js`（80 行，开始菜单/桌面/任务栏固定项目录生成、递归 `.lnk` 扫描与去重）、`runtime/launch-shortcut-index.js`（74 行，`LaunchShortcutIndex` 的延迟扫描、名称索引、失效与 AUMID 回退解析）。
- `action-ir.js`、`command-validate.js`、`cost-evaluate.js`、`plugin-host.js` 继续从 `runtime/launch-shortcuts.js` 导入，快捷方式标记、`.lnk` 解析、扫描结果与 AUMID 查询行为保持不变。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 launch-shortcuts 拆分结构测试（现共 49 项），覆盖依赖与模块行数约束、导出集合、名称归一化、标记属性不可枚举、无效 `.lnk` 返回 null 与 AUMID 解析。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 765 项、`npm run test:all` 769 项通过。

构建 `focus124`（Phase 6 第四十五片：`runtime/fast-client-gemini.js` 拆为消息转换、SSE 事件、DSH 流适配与客户端门面模块）：

- `runtime/fast-client-gemini.js` 从 288 行精简到 49 行，保留 `GoogleGenerativeAIClient` 构造器、`preconnect`、`bodyFor` 与 `events`/`stream` 委托方法，并继续导出 `toGeminiContents`；拆出 3 个模块：`runtime/fast-client-gemini-messages.js`（82 行，`sanitizeGeminiSchema` 与 `toGeminiContents` 的 schema 裁剪和消息转换）、`runtime/fast-client-gemini-events.js`（81 行，HTTP 请求打开、SSE 事件映射与 thought signature 缓存）、`runtime/fast-client-gemini-stream.js`（90 行，`GEMINI_FINISH_KINDS` 映射、DSH 块增量与中止/重试分类）。
- `fast-client.js` 继续从 `runtime\fast-client-gemini.js` 再导出 `toGeminiContents` 与 `GoogleGenerativeAIClient`；消息转换、thought signature 回传、finishReason 映射和异常处理行为保持不变。
- 3 个新模块已加入 `runtime\manifest.js` 的 `REQUIRED_PATHS`；`test\phase2-structure.test.mjs` 新增 fast-client-gemini 拆分结构测试（现共 48 项），覆盖依赖与模块行数约束、导出集合、消息转换、schema 裁剪和客户端方法集合。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 764 项、`npm run test:all` 768 项通过。

构建 `focus123`（Phase 6 第四十四片：`runtime/engine-commands.js` 拆为内置识别、上下文探测、快捷方式控制、Action IR 与本地快速路径模块）：

- `runtime/engine-commands.js` 从 292 行精简到 14 行，只组合 `engineCommandMethods` 并再导出原有 `CLICK_NUMBER_RE`/`isBuiltinCommand`；拆出 5 个模块：`runtime/engine-command-builtin.js`（22 行，`SHOW_NUMBERS_RE`/`CLICK_NUMBER_RE`/`isBuiltinCommand` 的无副作用识别）、`runtime/engine-command-context.js`（27 行，`currentApp`/`currentFocusField`）、`runtime/engine-shortcut-control.js`（66 行，`runShortcutControl` 的 list/resolve/learn/forget）、`runtime/engine-action-ir.js`（97 行，`runActionIR` 的快捷方式触发、编号搜索、窗口切换与通用步骤）、`runtime/engine-command-local.js`（92 行，`runCommand` 的显示/点击编号、工作流回放、本地动作与 Action IR 回退）。
- `engine.js` 继续从 `runtime\engine-commands.js` 导入 `engineCommandMethods` 并再导出 `CLICK_NUMBER_RE`/`isBuiltinCommand`；`Engine.prototype` 的命令方法名称、顺序与原命令行为保持不变。
- 5 个新模块已加入 `runtime\manifest.js` 的 `REQUIRED_PATHS`；`test\phase2-structure.test.mjs` 新增 engine-commands 拆分结构测试（现共 47 项），覆盖依赖与模块行数约束、导出集合、内置识别、上下文探测与空命令行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 763 项、`npm run test:all` 767 项通过。

构建 `focus122`（Phase 6 第四十三片：`runtime/driver-window.js` 拆为基础窗口状态、快捷键扫描、UIA 动作与 borrow 协议模块）：

- `runtime/driver-window.js` 从 298 行精简到 13 行，只保留 `driverWindowMethods` 的按序组合；拆出 4 个模块：`runtime/driver-window-base.js`（71 行，`cursor`/`foreground`/`windowAt`/`state`/`window`/`waitForForegroundChange`/`focus`/`uia`）、`runtime/driver-shortcuts.js`（98 行，`shortcuts` 的一次性 helper/native 扫描、超时与 JSON 行解析）、`runtime/driver-uia-actions.js`（69 行，`invoke`/`setValue` 的 UIA 调用、borrow 计数与错误降级判定）、`runtime/driver-borrow.js`（67 行，`borrowBegin`/`borrowEnd`/`borrowRelease`/`borrowReset`）。
- `driver.js` 仍从 `runtime\driver-window.js` 导入 `driverWindowMethods`，15 个窗口相关原型方法名称、顺序与行为保持不变；快捷键扫描仍按 host 选择走 `openskyd.exe --shortcuts` 或 `win-host.ps1 -Shortcuts`。
- 4 个新模块已加入 `runtime\manifest.js` 的 `REQUIRED_PATHS`；`test\phase2-structure.test.mjs` 新增 driver-window 拆分结构测试（现共 46 项），覆盖依赖与模块行数约束、导出方法集合与顺序、空窗口校验、前台变化等待和 UIA invoke 参数。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 762 项、`npm run test:all` 766 项通过。

构建 `focus121`（Phase 6 第四十二片：`runtime/plugin-config.js` 拆为设置、路由、模型、标签与中止绑定模块）：

- `runtime/plugin-config.js` 从 300 行精简到 6 行，只再导出原有 13 个 API；拆出 5 个模块：`runtime/plugin-config-settings.js`（83 行，`loadSettings` 与 `readConfig`/`readLiveConfig` 的审批、执行模式、浏览器与 HUD 配置归一化）、`runtime/plugin-live-route.js`（106 行，`DEFAULT_SLOW_LIVE_ROUTES`/`resolveLiveRoute`/`resolveLiveTransport`/`resolveHedgeRoutes`）、`runtime/plugin-live-model.js`（59 行，`liveReasoningEffort`/`getAttachmentStore`/`modelSupportsImage`/`assertImageModel`）、`runtime/plugin-step-labels.js`（33 行，`stepLabel`/`describeProposalZh`）、`runtime/plugin-abort.js`（19 行，`bindDriverAbort`）。
- `index.js`、`plugin-host.js`、`tool-command.js`、`tool-live.js` 和 `live-transport.js` 的导入路径不变；`readConfig` 的配置归一化、live 路由优先级、图像能力/中止校验、步骤标签语义均保持不变。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 plugin-config 拆分结构测试（现共 45 项），覆盖依赖与模块行数约束、导出集合、路由/图像能力/标签与中止绑定行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 761 项、`npm run test:all` 765 项通过。

构建 `focus120`（Phase 6 第四十一片：`runtime/memory.js` 拆为标签、摘要、轮次、消息装配与 `RoundHistory` 历史门面）：

- `runtime/memory.js` 从 401 行精简到 3 行，只再导出 `extractGoalConstraints`、`compactStepLabel` 与 `RoundHistory`；拆出 5 个模块：`runtime/memory-labels.js`（57 行，`MEMORY_IMAGE_WEIGHT`/`clipText`/目标约束提取/步骤标签）、`runtime/memory-summary.js`（122 行，`buildMemorySummary`/`mergeMemoryRecords`/`applyMemorySummary` 的确定性进度与失败摘要）、`runtime/memory-round.js`（68 行，`recordMemoryRound` 的单轮结果记录）、`runtime/memory-messages.js`（91 行，`prepareMemoryMessages` 的工作轮次与摘要预算装配）、`runtime/memory-history.js`（86 行，`RoundHistory` 构造器、`createMemory`、消息权重与方法转发）。
- `live.js` 对 `compactStepLabel`/`extractGoalConstraints` 的再导出、`RoundHistory.prototype` 的 8 个方法以及分层记忆的截断、摘要、按字符预算裁剪和敏感输入计数行为保持不变。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 memory 拆分结构测试（现共 44 项），覆盖依赖与模块行数约束、导出集合、方法集合及目标/敏感标签行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 760 项、`npm run test:all` 764 项通过。

构建 `focus119`（Phase 6 第四十片：`runtime/workflow-recorder.js` 抽出目标匹配、预期推导与动作归一化辅助模块）：

- `runtime/workflow-recorder.js` 从 341 行精简到 146 行，保留 `WorkflowRecorder` 类、录制上限 `MAX_RECORDED_STEPS`、可录制动作集合、敏感焦点判断与焦点字段选择器；拆出 3 个模块：`runtime/workflow-record-match.js`（97 行，`CLICK_ACTIONS`/`meaningfulName`/`sensitiveItem`/`obsItems`/`findRecordItem`/`selectorFromItem` 的目标筛选与选择器构建）、`runtime/workflow-record-expect.js`（46 行，`deriveExpect` 的标题/新控件/输入文本预期推导）、`runtime/workflow-record-step.js`（67 行，`applyRecordedAction` 的 click/type/press/open/scroll/drag 参数与坐标归一化）。
- `workflows.js` 继续再导出 `WorkflowRecorder`，`workflow-dispatch.js`/`workflow-store.js` 继续从 `workflow-recorder.js` 导入 `MAX_RECORDED_STEPS`；导出集合与录制步骤生成、敏感目标过滤、预期推导行为保持不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 workflow-recorder 拆分结构测试（现共 43 项），覆盖依赖与模块行数约束、导出集合、点击坐标录制与 `stable` 预期行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 759 项、`npm run test:all` 763 项通过。

构建 `focus118`（Phase 6 第三十九片：`runtime/guard-observation.js` 拆为截屏映射、UIA 扫描与状态摘要三组模块）：

- `runtime/guard-observation.js` 从 344 行精简到 16 行，只做方法组合导出；拆出 3 个模块：`runtime/guard-observation-capture.js`（85 行，`regionPx`/`freshFrame`/`peekFrame`/`map` 的变化区域、截屏帧与 UIA 地图入口）、`runtime/guard-observation-items.js`（118 行，`refreshItems`/`installObservation`/`attachSnapshot`/`scanItems` 的 UIA 扫描缓存、观察安装与只读探测）、`runtime/guard-observation-state.js`（141 行，`stateInfo` 的只读窗口/焦点/可操作控件摘要）。
- `guardObservationMethods` 仍按 `regionPx`、`freshFrame`、`peekFrame`、`map`、`refreshItems`、`installObservation`、`attachSnapshot`、`scanItems`、`stateInfo` 顺序导出 9 个方法；`Guard.prototype` 方法集合、观察 id/token 生成与状态摘要输出保持不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-observation 拆分结构测试（现共 42 项），覆盖依赖与模块行数约束、方法键顺序、滚动区域计算与观察安装行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 758 项、`npm run test:all` 762 项通过。

构建 `focus117`（Phase 6 第三十八片：`runtime/guard-pointer-lookup.js` 拆为 OCR 与元素查找两组模块）：

- `runtime/guard-pointer-lookup.js` 从 173 行精简到 13 行，只做方法组合导出；拆出 2 个模块：`runtime/guard-pointer-ocr.js`（74 行，`refreshOcr`/`ocrHint` 的 OCR 刷新、缓存与窗口证明校验）、`runtime/guard-pointer-elements.js`（106 行，`adoptSnapshot`/`resolveId`/`hit`/`hitInvokable`/`findLabel` 的编号快照、id 解析、命中测试与标签搜索）。
- `guardPointerLookupMethods` 仍按 `refreshOcr`、`adoptSnapshot`、`resolveId`、`ocrHint`、`hit`、`hitInvokable`、`findLabel` 顺序导出 7 个方法；`Guard.prototype` 方法集合与 OCR/编号/UIA 查找行为保持不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-pointer-lookup 拆分结构测试（现共 41 项），覆盖依赖与模块行数约束、方法键顺序及 OCR 提示/命中/标签/编号解析行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 757 项、`npm run test:all` 761 项通过。

构建 `focus116`（Phase 6 第三十七片：`runtime/cdp-session-attach.js` 抽出页面列表与缓存复用校验模块）：

- `runtime/cdp-session-attach.js` 从 181 行精简到 129 行，只保留前台目标匹配、并发连接共享与目标可见性/窗口几何消歧；拆出 2 个模块：`runtime/cdp-session-pages.js`（24 行，`diag` 与 `listPages` 的页面缓存/超时中止/过滤）、`runtime/cdp-session-reuse.js`（42 行，`reuseAttachedForeground` 的可见性复核与同窗口标题复用）。
- `cdpSessionAttachMethods` 仍导出 `diag`/`listPages`/`attachForForeground` 三个方法且顺序不变；连接缓存复用、不可用负缓存、并发 attach 共享与关闭连接行为保持不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-session-attach 拆分结构测试（现共 40 项），覆盖依赖与模块行数约束、方法键集合及顺序、可见页面复用与隐藏页面关闭连接行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 756 项、`npm run test:all` 760 项通过。

构建 `focus115`（Phase 6 第三十六片：`runtime/guard-actions-verify.js` 抽出结果分类模块）：

- `runtime/guard-actions-verify.js` 从 205 行精简到 136 行，保留 `after`/`afterMark` 的屏幕 diff 与 mark 轮询流程；拆出 `runtime/guard-actions-outcome.js`（74 行，`outcome` 的窗口变化、可见变化、连续无变化计数、切换策略与暂停人工分类）。
- `Guard.prototype` 上的方法集合与顺序保持兼容（`guardActionVerifyMethods` 仍导出 `after`/`afterMark`/`outcome` 三个方法）；窗口变化/可见变化/重复无变化升级暂停判定行为均不变。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-actions-verify 拆分结构测试（现共 39 项），覆盖依赖与约束、方法键集合、窗口变化/可见变化/单次无变化/重复切换策略/三次暂停分类行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 755 项、`npm run test:all` 759 项通过。

构建 `focus114`（Phase 6 第三十五片：`runtime/cdp-websocket-tiny.js` 抽出帧编码与握手校验辅助模块）：

- `runtime/cdp-websocket-tiny.js` 从 227 行精简到 179 行，保留连接建立、升级头限制、帧解析与分片状态机；拆出 2 个模块：`runtime/cdp-websocket-wire.js`（24 行，`buildWsFrame` 的 RFC6455 客户端掩码帧编码）、`runtime/cdp-websocket-handshake.js`（37 行，`buildUpgradeRequest` 与 `parseUpgradeResponse` 的升级请求构造、101 状态与 `Sec-WebSocket-Accept` 校验）。
- RFC6455 回退行为保持不变：握手协议/头键值校验、64 KiB 握手头上限、64 MiB 消息与分片累计上限、控制帧/保留 opcode 拒绝、ping/pong/close 处理与分片重组均不变；`review-fixes` 的静态断言直接通过。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-websocket-tiny 拆分结构测试（现共 38 项），覆盖依赖与源码约束、短/中帧编码与掩码解码、升级请求内容、合法/非法升级响应校验。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 754 项、`npm run test:all` 758 项通过。

构建 `focus113`（Phase 6 第三十四片：`runtime/shortcut-registry-entries.js` 抽出条目构建与短语解析辅助模块）：

- `runtime/shortcut-registry-entries.js` 从 202 行精简到 48 行，保留 `ShortcutRegistryEntries` 的 `entriesFor`/`resolve` 委托、`recordResult` 与 `composeSemanticHint`；拆出 2 个模块：`runtime/shortcut-registry-build.js`（82 行，`buildRegistryEntries` 的内置包/用户覆盖/动态扫描/统计合并）、`runtime/shortcut-registry-resolve.js`（87 行，`resolveShortcut` 与 `duplicatesByChord` 的字面按键、排序匹配与歧义分组）。
- 公共类继承链与 `ShortcutRegistryEntries.prototype` 方法集合保持不变；内置/用户/动态分层与优先级、字面按键解析、同义短语歧义候选、统计回写与语义提示卡行为均不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-registry-entries 拆分结构测试（现共 37 项），覆盖依赖与委托约束、辅助函数导出、字面按键、意图匹配与歧义去重、条目构建基本行为；`test/shortcut-phase1.test.mjs` 原有断言直接通过。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 753 项、`npm run test:all` 757 项通过。

构建 `focus112`（Phase 6 第三十三片：`runtime/live-frames-snap.js` 抽出 `captureFrame` 方法模块）：

- `runtime/live-frames-snap.js` 从 214 行精简到 77 行，保留 `diag`/`snapRef`/`invalidateSnapForFailure`/`annotatedSnap`/`saveFrame` 并合并捕获方法；拆出 `runtime/live-frames-capture.js`（144 行，`captureFrame` 的快照请求、观察绑定与 `lastSnap` 更新）。
- `LiveRunner.prototype` 上的方法集合与顺序保持兼容（`liveFrameSnapMethods` 仍导出 6 个方法）；OCR 失效、Settle 采样复用、UIA/SoM 请求复用、保存重试、表面边界与 `lastSnap` 更新行为均不变。
- 新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-frames-snap 拆分结构测试（现共 36 项），覆盖模块依赖、facade 约束、方法键集合与顺序。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 752 项、`npm run test:all` 756 项通过。

构建 `focus111`（Phase 6 第三十二片：`runtime/tool-live.js` 抽出结果整形与 HUD/接管生命周期辅助模块）：

- `runtime/tool-live.js` 从 333 行精简到 248 行，保留 `createLiveTool` 的路由校验、桌面锁内编排、borrow 清理与工具定义；拆出 2 个模块：`runtime/tool-live-result.js`（54 行，`cancelledLiveValue`/`cancelledLiveOutcome`/`buildLiveResult`/`takeLiveProjection` 的取消结果、输出整形与图片投影）、`runtime/tool-live-hud.js`（80 行，`startLiveHud`/`collectTakeoverResolution`/`failLiveHud`/`finishLiveHud`/`disposeLiveHud` 的 HUD 启动、进度转发、接管消息收集与结束清理）。
- 工具行为保持不变：取消提前返回、路由与图片模型校验顺序、锁内启动 helper、HUD 接管/暂停/错误收尾、borrow 释放/重置与结果投影行为均一致；静态断言仍通过（`assertImageModel < withDesktopLock < ensureDriver`，borrow 清理仍在 `tool-live.js`）。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 tool-live 拆分结构测试（现共 35 项），覆盖依赖与源码约束、取消结果字段、无图/有图结果整形与错误/草稿保留、投影读取与错误丢弃、接管消息/结束清理行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 751 项、`npm run test:all` 755 项通过。

构建 `focus110`（Phase 6 第三十一片：`runtime/guard-actions-before.js` 按执行前/审批流程与输入连续性拆成方法组）：

- `runtime/guard-actions-before.js` 从 245 行精简到 5 行，只合并两组方法并导出 `guardActionBeforeMethods`；拆出 2 个模块：`runtime/guard-actions-preflight.js`（160 行，`before` 的前置检查、审批面板焦点/观察复验与 before-frame 捕获）、`runtime/guard-actions-input.js`（92 行，`recheckBeforeInput`、`stays` 的按键前复检与分块输入连续性校验）。
- `Guard.prototype` 上的方法集合与顺序保持兼容；light 快速路径、审批面板回收焦点、观察 TTL/NUMBERS_TTL 复验、敏感输入拒绝、按键前/输入中窗口与焦点变化暂停行为均不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-actions-before 拆分结构测试（现共 34 项），覆盖 facade 行数、两组与合并方法集合、before 快速路径、recheckBeforeInput 焦点探测失败拒绝、stays 无状态空操作与前台变化暂停、`Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 750 项、`npm run test:all` 754 项通过。

构建 `focus109`（Phase 6 第三十片：`runtime/guard-pointer-target.js` 按 token/落点、目标窗口策略、观察验证拆成方法组）：

- `runtime/guard-pointer-target.js` 从 253 行精简到 6 行，只合并三组方法并导出 `guardPointerTargetMethods`；拆出 3 个模块：`runtime/guard-pointer-token.js`（41 行，`resolveToken`/`pointerPointsForStep`）、`runtime/guard-pointer-policy.js`（145 行，`checkTargetWindowPolicy`/`assertPointerTargets`/`assertPointerWithinObservation`）、`runtime/guard-pointer-verify.js`（81 行，`verifyObservation`）。
- `Guard.prototype` 上的方法集合与顺序保持兼容；元素 token 解析与过期/未知拒绝、drag/scroll/click 落点推导、目标窗口策略与缓存、观察内指针/窗口边界校验、观察 TTL/窗口身份/描述符一致性验证行为均不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-pointer-target 拆分结构测试（现共 33 项），覆盖 facade 行数、三组与合并方法集合、token 解析与过期/未知拒绝、落点推导、观察验证成功/标题变化/过期拒绝、目标窗口策略拒绝与放行、`Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 749 项、`npm run test:all` 753 项通过。

构建 `focus108`（Phase 6 第二十九片：`runtime/guard-batch-state.js` 按控制采集、签名/几何、对话框/过渡拆成方法组）：

- `runtime/guard-batch-state.js` 从 266 行精简到 6 行，只合并三组方法并导出 `guardBatchStateMethods`；拆出 3 个模块：`runtime/guard-batch-controls.js`（130 行，`controlsFromRaw`/`controlsFromGrid`/`focusOf`/`captureBatchState`）、`runtime/guard-batch-signatures.js`（91 行，`batchSignature`/`batchTargetRect`/`diffBatchState`）、`runtime/guard-batch-dialog.js`（59 行，`dialogOf`/`probeTransition`）。
- `Guard.prototype` 上的方法集合保持兼容；控制归一化与焦点摘要、批次前后状态采集、动作签名与目标区域、像素 diff、对话框识别与过渡探测行为均不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-batch-state 拆分结构测试（现共 32 项），覆盖 facade 行数、三组与合并方法集合、focusOf/控件归一化、签名与目标区域、对话框识别、空过渡探测与 `Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 748 项、`npm run test:all` 752 项通过。

构建 `focus107`（Phase 6 第二十八片：`runtime/guard-actions-after.js` 按对比与验证拆成方法组）：

- `runtime/guard-actions-after.js` 从 270 行精简到 5 行，只合并两组方法并导出 `guardActionAfterMethods`；拆出 2 个模块：`runtime/guard-actions-compare.js`（78 行，`sameApprovedWindow`/`sameFocusField`/`shouldVerify`/`signature`）、`runtime/guard-actions-verify.js`（205 行，`after`/`afterMark`/`outcome`）。
- `Guard.prototype` 上的方法集合保持兼容；审批窗口/焦点对比、可见变化判定、动作签名、屏幕 diff 验证与结果分类行为均不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-actions-after 拆分结构测试（现共 31 项），覆盖 facade 行数、两组与合并方法集合、窗口/焦点比较、验证范围与签名、changed/nochange/repeat/pause 结果分类与 `Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 747 项、`npm run test:all` 751 项通过。

构建 `focus106`（Phase 6 第二十七片：`runtime/cdp-session.js` 按页面附着、CDP RPC 与观察缓存拆成方法组）：

- `runtime/cdp-session.js` 从 293 行精简到 6 行，只合并三组方法并导出 `cdpSessionMethods`；拆出 3 个模块：`runtime/cdp-session-attach.js`（181 行，`diag`/`listPages`/`attachForForeground`）、`runtime/cdp-session-rpc.js`（31 行，`cdp`/`rawEvaluate`/`evaluate`/`closeConnection`）、`runtime/cdp-session-observe.js`（85 行，`invalidate`/`observe`/`current`/`shortcutCandidates`/`ensureObserved`/`close`）。
- `BrowserCDP.prototype` 上的方法集合保持兼容；页面列表缓存与前台页附着、CDP 请求与求值、DOM 观察缓存/失效/快捷方式候选行为均不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-session 拆分结构测试（现共 30 项），覆盖 facade 行数、三组与合并方法集合、日志/连接关闭、RPC 未附加拒绝与发送、观察缓存当前值与快捷方式候选、关闭行为与 `BrowserCDP.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 746 项、`npm run test:all` 750 项通过。

构建 `focus105`（Phase 6 第二十六片：`runtime/cdp-websocket.js` 按原生适配、RFC6455 回退与连接包装拆分）：

- `runtime/cdp-websocket.js` 从 343 行精简到 10 行，只保留 `openWebSocket` 选择和 `CDPConnection` 转出；拆出 3 个模块：`runtime/cdp-websocket-native.js`（54 行，`wrapNativeWebSocket`）、`runtime/cdp-websocket-tiny.js`（227 行，`buildWsFrame` 与 `tinyWebSocket` RFC6455 回退实现）、`runtime/cdp-websocket-connection.js`（54 行，`CDPConnection`）。
- 原 `openWebSocket` 与 `CDPConnection` 公共导出保持不变；原生 WebSocket 优先、回退握手与帧解析、连接请求/超时/关闭行为均不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cdp-websocket 拆分结构测试（现共 29 项），覆盖 facade 行数、子模块导出、连接收发/关闭行为与静态头帧上限断言位置；`test/review-fixes.test.mjs` 的静态源码断言改读 `runtime/cdp-websocket-tiny.js`。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 745 项、`npm run test:all` 749 项通过。

构建 `focus104`（Phase 6 第二十五片：`runtime/live-frames.js` 按截图捕获与文本格式化拆成方法组）：

- `runtime/live-frames.js` 从 367 行精简到 4 行，只合并两组方法并导出 `liveFrameMethods`；拆出 2 个模块：`runtime/live-frames-text.js`（164 行，`pruneOldImages`/`formatControls`/`withOcrHint`/`formatMonitorLine`）、`runtime/live-frames-snap.js`（214 行，`diag`/`snapRef`/`invalidateSnapForFailure`/`annotatedSnap`/`saveFrame`/`captureFrame`）。
- `LiveRunner.prototype` 上的方法集合保持兼容；旧图裁剪、UIA/OCR 控件压缩与敏感字段脱敏、OCR 提示、显示器标签、截图失败失效、快照保存与帧捕获行为均不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-frames 拆分结构测试（现共 28 项），覆盖 facade 行数、两组方法集合、合并方法集合、控件格式化、OCR 提示透传、显示器标签、截图失败清理与 `LiveRunner.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 744 项、`npm run test:all` 748 项通过。

构建 `focus103`（Phase 6 第二十四片：`runtime/guard-pointer.js` 按目标解析/策略与观察查找拆成方法组）：

- `runtime/guard-pointer.js` 从 423 行精简到 4 行，只合并两组方法并导出 `guardPointerMethods`；拆出 2 个模块：`runtime/guard-pointer-target.js`（253 行，`resolveToken`/`pointerPointsForStep`/`checkTargetWindowPolicy`/`assertPointerTargets`/`assertPointerWithinObservation`/`verifyObservation`）、`runtime/guard-pointer-lookup.js`（173 行，`refreshOcr`/`adoptSnapshot`/`resolveId`/`ocrHint`/`hit`/`hitInvokable`/`findLabel`）。
- `Guard.prototype` 上的方法集合保持兼容；元素 token 解析与过期校验、指针目标窗口策略、观察一致性验证、OCR 刷新与提示、编号快照采纳、UIA/OCR 标签查找行为均不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-pointer 拆分结构测试（现共 27 项），覆盖 facade 行数、两组方法集合、合并方法集合、token 解析与过期/未知拒绝、指针落点推导、`hit`/`hitInvokable`/`findLabel`/`resolveId`/`ocrHint` 与 `Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 743 项、`npm run test:all` 747 项通过。

构建 `focus102`（Phase 6 第二十三片：`runtime/guard-batch.js` 按编号浮层、批状态采集/过渡探测、反射对比拆成方法组）：

- `runtime/guard-batch.js` 从 435 行精简到 5 行，只合并三组方法并导出 `guardBatchMethods`；拆出 3 个模块：`runtime/guard-batch-numbers.js`（33 行，`showNumbers` 与 `numberStep`）、`runtime/guard-batch-state.js`（266 行，`controlsFromRaw`/`controlsFromGrid`/`focusOf`/`captureBatchState`/`batchSignature`/`batchTargetRect`/`diffBatchState`/`dialogOf`/`probeTransition`）、`runtime/guard-batch-reflect.js`（140 行，`noteProgress`/`recordNoChange`/`reflectBatch`）。
- `Guard.prototype` 上的方法集合保持兼容；编号选择与过期/换屏校验、采集状态回退、目标区域与像素 diff、对话框识别、连续无变化计数与反射消息/evidence 结构均不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-batch 拆分结构测试（现共 26 项），覆盖 facade 行数、三组方法集合、合并方法集合、编号解析与过期/换屏拒绝、批次签名、对话框识别、focus 归一化与 `Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 742 项、`npm run test:all` 746 项通过。

构建 `focus101`（Phase 6 第二十二片：`runtime/shortcut-registry.js` 按共享规则、核心持久化、用户覆盖、分层解析拆成四层）：

- `runtime/shortcut-registry.js` 从 580 行精简到 10 行，只保留公共导出转发与 `export class ShortcutRegistry extends ShortcutRegistryEntries {}`；原实现拆到 4 个模块：`runtime/shortcut-registry-shared.js`（140 行，常量、意图/键清理、应用指纹、注册表/覆盖文件读写工具与 `checkShortcutPreconditions`）、`runtime/shortcut-registry-core.js`（175 行，`ShortcutRegistryCore` 的构造、加载、过期清理、持久化、指纹缓存与动态快捷键合并）、`runtime/shortcut-registry-overrides.js`（77 行，`ShortcutRegistryOverrides extends ShortcutRegistryCore` 的应用键、设置/忘记覆盖、全局+局部合并与统计）、`runtime/shortcut-registry-entries.js`（202 行，`ShortcutRegistryEntries extends ShortcutRegistryOverrides` 的分层条目、短语解析与语义提示卡）。
- 公共导出保持兼容：`REGISTRY_VERSION`、`DEFAULT_REGISTRY_TTL_MS`、`REGISTRY_FILE`、`OVERRIDES_FILE`、`MAX_ENTRIES_PER_APP`、`normalizeIntentKey`、`fingerprintApp`、`checkShortcutPreconditions`、`ShortcutRegistry` 与 `SHORTCUT_PACKS` 全部继续从 `runtime/shortcut-registry.js` 导出；覆盖持久化、分层优先级（用户覆盖 > 内置包 > 动态扫描 > 原始按键）、歧义候选、字面按键与指纹失效行为不变。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcut-registry 拆分结构测试（现共 25 项），覆盖 facade 行数、导出同一性、类继承链、各层原型方法与基本解析/清理行为；`test/shortcut-phase1.test.mjs` 未改测试文件，全部原有断言直接通过。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 741 项、`npm run test:all` 745 项通过。

构建 `focus100`（Phase 6 第二十一片：`runtime/guard-actions.js` 按执行前/执行后拆成方法组）：

- `runtime/guard-actions.js` 从 512 行精简到 4 行，只合并两组方法并导出 `guardActionMethods`；拆出 2 个模块：`runtime/guard-actions-before.js`（245 行，`before`、`recheckBeforeInput`、`stays` 的前置检查、审批面板回收焦点/输入连续性校验）、`runtime/guard-actions-after.js`（270 行，`sameApprovedWindow`、`sameFocusField`、`shouldVerify`、`signature`、`after`、`afterMark`、`outcome` 的窗口/焦点对比、像素验证与结果分类）。
- `Guard.prototype` 上的方法集合与顺序保持兼容；审批面板前后焦点校验、敏感输入拒绝、mark/frame 二选一验证、无变化次数升级暂停与窗口变化处理逻辑不变；删除了原文件里未使用的 `cost` 导入，行为无影响。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 guard-actions 拆分结构测试（现共 24 项），覆盖 facade 行数、两组方法名、合并后的方法集合、`shouldVerify`/`sameApprovedWindow`/`sameFocusField`/`signature` 行为与 `Guard.prototype` 安装结果。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 740 项、`npm run test:all` 744 项通过。

构建 `focus99`（Phase 6 第二十片：`runtime/workflow-replay.js` 拆出共享辅助与经典回放模块）：

- 先评估 `runtime/engine-steps.js`（710 行）与 `runtime/workflow-replay.js`（572 行）：`engine-steps.js` 的 `runSteps` 是单个大方法，大量局部状态闭环互相引用，硬拆容易引入行为回归，暂留后续单独评估；本轮先切 `workflow-replay.js` 中边界清楚的共享辅助和经典回放。
- `runtime/workflow-replay.js` 从 572 行精简到 419 行，只保留 `replayRich` 录制工作流回放，并从经典模块转出 `replay`；拆出 2 个模块：`runtime/workflow-replay-helpers.js`（94 行，`norm`、可中断等待 `waitInterruptible`、`waitFailed` 与 `findRichItem` UIA/OCR 目标查找）、`runtime/workflow-replay-basic.js`（65 行，经典工作流 `replay` 循环、窗口一致性校验与标签/坐标点击）。
- 公共导出保持兼容：`runtime/workflow-replay.js` 继续导出 `replay` 与 `replayRich`；经典回放、录制工作流的窗口安全、等待超时判定、UIA/OCR 选择优先级、敏感字段拒绝、坐标/浏览器回退与偏差记录行为不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 workflow replay 拆分结构测试（现共 23 项）；相关测试没有对 `workflow-replay.js` 的源码正则断言，无需迁移静态断言。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 739 项、`npm run test:all` 743 项通过。

构建 `focus98`（Phase 6 第十九片：评估 `guard.js` 后拆分 `runtime/engine-perform.js` 动作处理器）：

- 先评估根目录仅剩的大文件 `guard.js`（229 行）：它已是构造函数、surface/reset/takeover 等少量自有方法和 5 组 prototype 方法注册，继续切只会把门面变得更碎，本轮保持不动。
- 把 `runtime/engine-perform.js` 从 581 行精简到 34 行，只保留 `aimPoint` 与 `perform` 分发器（空原型处理器表，未知动作仍抛 `Unsupported action`）；原 `perform` 的 13 个动作分支拆到 3 个处理器模块：`runtime/engine-perform-pointer.js`（210 行，`open`/`move`/`click`/`double_click`/`right_click`/`drag`/`scroll`）、`runtime/engine-perform-input.js`（273 行，`press`/`type`/`setValue`）、`runtime/engine-perform-media.js`（77 行，`copy_region`/`record`/`ocr`）。
- `Engine.perform` 的调用约定、动作结果、敏感字段拒绝、浏览器 CDP 与原生回退顺序、UIA Invoke 边界和目标窗口校验保持不变；3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`。
- `test/phase2-structure.test.mjs` 新增 engine-perform 拆分结构测试（现共 22 项）；`test/fixes-regression.test.mjs` 中两处读取 engine 源码的静态断言扩展为同时读取 3 个新处理器模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 738 项、`npm run test:all` 742 项通过。

构建 `focus97`（Phase 6 第十八片：`shortcuts.js` 拆分为短语映射与解析模块）：

- `shortcuts.js` 从 77 行精简到 2 行，只保留公共导出转发；原实现拆到 2 个模块：`runtime/shortcut-phrases.js`（46 行，`keys`/`navigation` 短语映射表）、`runtime/shortcut-parse.js`（33 行，`shortcut()` 短语解析、`CURSOR_TARGET` 与 `markCursorTarget`）。
- 公共导出保持兼容：`shortcuts.js` 继续导出 `CURSOR_TARGET`、`markCursorTarget` 与 `shortcut`；快捷键、标签页、方向键、滚动幅度、右键/双击与截图的解析结果不变，未知短语仍返回 `undefined`。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 shortcuts 拆分结构测试（现共 21 项）；相关行为测试没有对 `shortcuts.js` 的源码正则断言，无需迁移静态断言。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 737 项、`npm run test:all` 741 项通过。

构建 `focus96`（Phase 6 第十七片：`ui.js` 拆分为 PowerShell 进程、覆盖层与审批面板模块）：

- `ui.js` 从 123 行精简到 4 行，只保留公共导出转发；原实现拆到 3 个模块：`runtime/ui-powershell.js`（46 行，`powershellPath`、payload 编码、脚本参数与带超时的自检子进程）、`runtime/ui-overlay.js`（24 行，`showOverlay` 与 `overlaySelftest`）、`runtime/ui-approval.js`（50 行，`askPanel` 审批面板、中止处理、JS 侧 watchdog 与 `approvalSelftest`）。
- 公共导出保持兼容：`ui.js` 继续导出 `powershellPath`、`showOverlay`、`overlaySelftest`、`askPanel` 与 `approvalSelftest`；脚本路径、覆盖层 fire-and-forget 行为、审批面板返回值（allowed/denied/timeout/cancelled/error）与超时和中止逻辑不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 ui 拆分结构测试（现共 20 项）；`test/review-fixes.test.mjs` 中 askPanel watchdog 与自检超时断言改为读取 `runtime/ui-approval.js`、`runtime/ui-powershell.js`。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 736 项、`npm run test:all` 740 项通过。

构建 `focus95`（Phase 6 第十六片：`workflows.js` 拆分为工作流管理命令与运行时编排模块）：

- `workflows.js` 从 131 行精简到 11 行，只保留公共导出转发；原实现拆到 2 个模块：`runtime/workflow-commands.js`（82 行，`request`/`managesWorkflows`/`isWorkflow` 命令识别、`listWorkflows`、`renameWorkflow`、`editWorkflowInput`、`saveWorkflow` 与 `deleteWorkflow` 管理命令处理）、`runtime/workflow-dispatch.js`（50 行，`workflow()` 参数解析、加锁读写、路由管理命令与调用 `workflow-replay` 回放）。
- 公共导出保持兼容：`workflows.js` 继续导出 `compile`、`WorkflowRecorder`、`acquireWorkflowLock`、`saveWorkflowDraft`、`saveWorkflowDraftAsync`、`managesWorkflows`、`isWorkflow` 与 `workflow`；工作流保存/删除/重命名/输入变量编辑、draft 草稿处理与录制工作流回放行为不变。
- 2 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 更新 workflows 拆分结构测试并新增管理命令/派发拆分测试（现共 19 项），覆盖 facade 行数、公共导出、命令识别、列表格式化与保存/列表/删除流程；原有 workflows 静态断言已改为读取 `runtime/workflow-dispatch.js` 的回放导入。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 735 项、`npm run test:all` 739 项通过。

构建 `focus94`（Phase 6 第十五片：`cost.js` 拆分为名称模式、按键/应用分类与风险判定模块）：

- `cost.js` 从 131 行精简到 5 行，只保留公共导出转发；原实现拆到 3 个模块：`runtime/cost-patterns.js`（61 行，`declared`/`order`/`effects`、多语言按钮词表、`named` 风险名称匹配与无害词例外）、`runtime/cost-keys.js`（44 行，终端/通讯/邮件/文件管理器归类、`submits`、`key` 快捷键风险判断与 `isOpenPath`）、`runtime/cost-evaluate.js`（30 行，`cost` 风险归并和 `needsHand` 判定）。
- 公共导出保持兼容：`cost.js` 继续导出 `effects`、`named`、`isOpenPath`、`cost` 与 `needsHand`；点击/输入/快捷键/打开路径的风险判断顺序和需要人工确认的规则不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 cost 拆分结构测试（现共 18 项）；相关行为测试没有对 `cost.js` 的源码正则断言，无需迁移静态断言。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 734 项、`npm run test:all` 738 项通过。

构建 `focus93`（Phase 6 第十四片：`setup.js` 拆分为安装探测、校验与清单提交模块）：

- `setup.js` 从 171 行精简到 90 行，保留命令行入口、平台/Node 版本检查与安装/禁用流程编排；原实现拆到 3 个模块：`runtime/setup-profile.js`（55 行，BOM JSON 解析、`isProfileDir`、`findProfileDir`、`loadProfileConfig` 与配置格式校验）、`runtime/setup-verify.js`（43 行，`assertRequiredFiles`、`probeDesktopDriver` 桌面驱动探测与临时目录清理、`verifyInstalled` 已安装文件递归比对）、`runtime/setup-manifest.js`（19 行，`commitManifest` 并发变更检查、原子替换与临时文件清理）。
- 安装、禁用、自检行为保持不变：profile 发现优先级、`dsh.profile.bundles` 和 `dependencies` 处理、驱动探测失败提示、已安装版本/文件一致性检查、保持原始 manifest 字节不变与并发保护均沿用原逻辑。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 setup 拆分结构测试（现共 17 项）；`test/review-fixes.test.mjs` 中关于临时 manifest 写入与 scratch 目录清理的源码断言改为同时读取 `runtime/setup-manifest.js`、`runtime/setup-verify.js`。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 733 项、`npm run test:all` 737 项通过。

构建 `focus92`（Phase 6 第十三片：`live-round.js` 拆分为轮次读取/规划/派发模块）：

- `live-round.js` 从 197 行精简到 6 行，只保留公共导出转发；原实现拆到 3 个模块：`runtime/live-round-read.js`（109 行，`contentEvents` 与 `readReply` 流式读取、用量/预览提取和 finish 原因校验）、`runtime/live-round-plan.js`（46 行，`parseArgs` 与 `planRound` 参数解析、重复/无效调用隔离和连续窗口切换保护）、`runtime/live-round-dispatch.js`（43 行，`stopAfter` 停止判定与 `dispatchRound` 逐调用派发、恢复和失败中断）。
- 公共导出保持兼容：`live-round.js` 继续导出 `readReply`、`parseArgs`、`planRound`、`stopAfter` 与 `dispatchRound`；流读取与中止语义、校验失败不暴露可执行步骤、已完成调用结果保留和失败后停止派发行为不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live-round 拆分结构测试（现共 16 项），覆盖 facade 行数、模块存在与 manifest 登记、公共导出以及流读取、参数解析、规划校验与派发基本行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 732 项、`npm run test:all` 736 项通过。

构建 `focus91`（Phase 6 第十二片：`policy.js` 拆分为策略模块）：

- `policy.js` 从 375 行精简到 14 行，只保留公共导出转发；原实现拆到 4 个模块：`runtime/policy-config.js`（42 行，`APP_MODES`、`OBSERVE_ACTIONS`、配置列表/映射清洗与 `normalizeSecurityConfig`）、`runtime/policy-sensitive.js`（67 行，密码/敏感控件与焦点字段识别、`safeControlName`、`normalizeChord`、`isSafePasswordKey`）、`runtime/policy-identity.js`（145 行，应用身份匹配、通配符缓存、宿主/安全桌面判断）、`runtime/policy-evaluate.js`（123 行，`open` 目标解析、`modeForApp` 与 `evaluatePolicy`）。
- 公共导出保持兼容：`policy.js` 继续导出 `APP_MODES`、`OBSERVE_ACTIONS`、`SENSITIVE_FIELD_MESSAGE`、`normalizeSecurityConfig`、`appDisplayName`、`matchesApp`、`secureWindowReason`、`isHostApp`、`isSensitiveControl`、`isSensitiveFocusField`、`safeControlName`、`normalizeChord`、`isSafePasswordKey`、`modeForApp` 与 `evaluatePolicy`；策略判定、敏感字段保护与默认浏览器 fail-closed 行为不变。
- 4 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 policy 拆分结构测试（现共 15 项）；`test/review-fixes.test.mjs` 中“无 `matchValue` 死代码”的源码断言改为读取 `policy.js` 与 4 个策略模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 731 项、`npm run test:all` 735 项通过。

构建 `focus90`（Phase 6 第十一片：`takeover.js` 拆分为接管辅助模块）：

- `takeover.js` 从 415 行精简到 64 行，只保留常量/方法转发、`TakeoverHelper` 构造函数与不可枚举原型方法安装；原实现拆到 5 个模块：`runtime/takeover-ipc.js`（54 行，IPC 路径/编码/原子 JSON 读写、默认常量与 `activeHelpers` 注册表）、`runtime/takeover-progress.js`（62 行，`applyProgress` 进度到 HUD 状态转换）、`runtime/takeover-helper-core.js`（144 行，状态写入、`begin`/`update`/`onStop`/`pollStop`/`wasTakeoverStop`/`readResolution`/`waitForResolution`/`finishAndStop`/`stop`）、`runtime/takeover-helper-start.js`（92 行，`start()` 启动与替换 helper 进程）、`runtime/takeover-selftest.js`（30 行，`takeoverSelftest` 离屏渲染自检）。
- 公共导出保持兼容：`takeover.js` 继续导出 `DEFAULT_MESSAGE_WAIT_MS`、`DEFAULT_HOTKEY`、`takeoverPaths`、`applyProgress`、`TakeoverHelper` 与 `takeoverSelftest`；`TakeoverHelper` 的 12 个原型方法仍以不可枚举属性安装，IPC 文件、进程生命周期与 HUD 进度行为不变。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 takeover 拆分结构测试（现共 14 项），覆盖 facade 行数、模块存在与 manifest 登记、公共导出、原型方法不可枚举与进度/helper 基本行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 730 项、`npm run test:all` 734 项通过。

构建 `focus89`（Phase 6 第十片：`fast-client.js` 拆分为协议客户端模块）：

- `fast-client.js` 从 547 行精简到 13 行，只保留公共导出转发；原实现拆到 3 个模块：`runtime/fast-client-openai.js`（230 行，`FastOpenAIClient` 请求体、SSE 事件解析、工具调用索引兜底与 DSH 分片流转换）、`runtime/fast-client-responses.js`（285 行，`ResponsesClient` 请求体、Responses SSE 事件解析、工具块身份绑定与终态处理）、`runtime/fast-client-factory.js`（27 行，`createFastClient` 按路由协议选择客户端）。
- 公共导出保持兼容：`fast-client.js` 继续导出 `parseProviderFromPatch`、`profileDirs`、`findProviderConfig`、`readCredentialMap`、`resolveApiKey`、`toOpenAIMessages`、`sseData`、`toGeminiContents`、`GoogleGenerativeAIClient`、`abortableRelay`、`hedgedStream`、`FastOpenAIClient`、`ResponsesClient` 与 `createFastClient`；各协议客户端请求与流式行为不变。
- 3 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 fast-client 拆分结构测试（现共 13 项），覆盖 facade 行数、模块存在与 manifest 登记、公共导出与请求体/工厂基本行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 729 项、`npm run test:all` 733 项通过。

构建 `focus88`（Phase 6 第九片：`commands.js` 拆分为命令模块）：

- `commands.js` 从 584 行精简到 11 行，只保留公共导出转发；原实现拆到 7 个模块：`runtime/command-catalog.js`（50 行，可打开目录/应用清单、`appNames`、别名表与 `appName`）、`runtime/command-keys.js`（53 行，快捷键语法、键位别名与 `normalizeShortcut`/`chordOnly`）、`runtime/command-phrases.js`（40 行，`phrases.json` 多语言快捷短语加载、归一化与 `quickCommand`）、`runtime/command-local.js`（110 行，`withoutCommandPrefix`、`chineseCommands`、`local`、`navigation` 与 `LocalCommands`）、`runtime/command-schema.js`（81 行，`actions`、`maxSteps` 与 desktop 工具 schema）、`runtime/command-window.js`（58 行，`normalizeWindowTarget`）、`runtime/command-validate.js`（206 行，`validate` 批量步骤校验）。
- 公共导出保持兼容：`commands.js` 继续导出 `folders`、`windowsApps`、`programs`、`appNames`、`appName`、`normalizeShortcut`、`chordOnly`、`quickCommand`、`withoutCommandPrefix`、`chineseCommands`、`local`、`navigation`、`LocalCommands`、`actions`、`maxSteps`、`tool`、`normalizeWindowTarget` 与 `validate`；本地命令、短语查询、窗口目标归一化与步骤校验行为不变。
- 7 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 commands 拆分结构测试（现共 12 项），覆盖 facade 行数、模块存在与 manifest 登记、公共导出与本地命令/校验基本行为；原有测试没有对 `commands.js` 的源码正则断言，行为测试无需迁移。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 728 项、`npm run test:all` 732 项通过。

构建 `focus87`（Phase 6 第八片：`app-shortcuts.js` 拆分为 runtime 模块）：

- `app-shortcuts.js` 从 712 行精简到 44 行，只保留公共导出、`AppShortcutCache` 构造函数与不可枚举原型方法安装；原实现拆到 5 个模块：`runtime/shortcut-profiles.js`（286 行，常驻快捷键卡片、TTL/动态上限、`K`/`card` 辅助与缓存版本 `SHORTCUT_PROFILES_VERSION='6'`）、`runtime/shortcut-classify.js`（67 行，应用分类与卡片描述）、`runtime/shortcut-normalize.js`（80 行，扫描快捷键/说明/来源归一化与去重键）、`runtime/shortcut-cache-core.js`（114 行，缓存读写、卡片拼装与持久化注册表合并）、`runtime/shortcut-cache-dynamic.js`（158 行，`get()`、动态扫描占用/完成/合并、运行计数、清理与销毁）。
- 公共导出保持兼容：`app-shortcuts.js` 继续导出 `SHORTCUT_CACHE_TTL_MS`、`MAX_DYNAMIC_SHORTCUTS`、`RESIDENT_SHORTCUTS`、`classifyApp`、`describeShortcutCard` 与 `AppShortcutCache`；`AppShortcutCache` 的 14 个实例方法仍以不可枚举原型属性安装，缓存版本校验、动态快捷键合并、5 分钟停止清理与进程退出清理行为不变。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 app-shortcuts 拆分结构测试，覆盖 facade 行数、公共导出、原型方法不可枚举与缓存基本行为；原有行为测试无需迁移。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 727 项、`npm run test:all` 731 项通过。

构建 `focus86`（Phase 6 第七片：`index.js` 拆分为插件模块）：

- `index.js` 从 910 行精简到 45 行，只保留插件名称/注入声明、`apply`/`registerPlugin` 注册入口、公共导出与 `systemPrompt` 注册；原实现拆到 5 个模块：`runtime/plugin-contracts.js`（174 行，系统指令、工具元数据与 schema、输出渲染器）、`runtime/plugin-host.js`（215 行，驱动生命周期、会话 pending 快照、快捷方式缓存、桌面锁、审批、预热与销毁）、`runtime/tool-command.js`（120 行，`opensky_command` 执行路径）、`runtime/live-transport.js`（106 行，直连网关传输、hedge 与 DSH 回退）、`runtime/tool-live.js`（336 行，`opensky_live` 路由校验、锁内执行、HUD/接管和结果投影）。
- 公共导出保持兼容：`index.js` 继续导出 `name`、`inject`、`apply`、`registerPlugin`、`effects` 以及原有 `plugin-config` 函数；`registerPlugin` 的工具注册顺序、参数校验、驱动启动/预热/销毁和审批行为不变。
- 5 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 index 拆分结构测试；`test/review-fixes.test.mjs` 与 `test/fixes-regression.test.mjs` 中原本读取 `index.js` 的静态断言改为读取对应拆分模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 726 项、`npm run test:all` 730 项通过。

构建 `focus85`（Phase 6 第六片：`browser-cdp.js` 拆分为 runtime 模块）：

- `browser-cdp.js` 从 1,295 行精简到 72 行，只保留公共导出、构造函数、`active` getter 和方法安装；原实现拆到 6 个模块：`runtime/cdp-core.js`（34 行，常量与页面目标匹配）、`runtime/cdp-websocket.js`（343 行，WebSocket 传输与 `CDPConnection`）、`runtime/cdp-keys.js`（112 行，快捷键映射与 DOM 快捷方式提示归一化）、`runtime/cdp-session.js`（293 行，页面列表/附着、CDP RPC、观察缓存与连接关闭）、`runtime/cdp-actions.js`（238 行，ref 解析、点击/输入与焦点探测）、`runtime/cdp-input.js`（243 行，快捷键发送、滚动与页面文本查询）。
- 公共导出保持兼容：`browser-cdp.js` 继续导出 `BrowserCDP`、`DEFAULT_ENDPOINT`、`BROWSER_SCROLL_LIMIT`、`browserTitleHint`、`matchPageTarget`、`buildKeyDef`、`isBrowserChromeChord`、`normalizeDomShortcutCandidates`、`openWebSocket`；实例方法以不可枚举原型属性安装到 `BrowserCDP.prototype`，`active` 仍为不可枚举 getter，行为不变。
- 6 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 browser-cdp 拆分结构测试；`test/browser-cdp.test.mjs` 和 `test/review-fixes.test.mjs` 的源码静态断言改为读取拆分后的模块文件。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 725 项、`npm run test:all` 729 项通过。

构建 `focus84`（Phase 6 第五片：`live.js` 拆分为 runtime 方法模块）：

- `live.js` 从 1,519 行精简到 105 行，只保留构造函数、公共导出和方法安装；原 `LiveRunner` 的方法拆到 5 个方法模块：`runtime/live-frames.js`（377 行，快照、附件存储、控件与 OCR 提示、监视器描述、失效处理）、`runtime/live-hints.js`（264 行，浏览器/UIA 提示、稳定采样、接管检测、快捷方式扫描）、`runtime/live-call.js`（256 行，观察快照、受 Guard 保护的桌面调用与陈旧观察恢复）、`runtime/live-reply.js`（46 行，模型请求构造）、`runtime/live-loop.js`（414 行，实时主循环与工作流录制保存）。
- 顶层工具声明和纯函数拆到 `runtime/live-contract.js`（116 行，desktop 参数/声明、系统指令、监视器参数校验、步骤结果格式化）；`live.js` 继续导出全部原有符号，实例方法以不可枚举原型属性安装到 `LiveRunner.prototype`，行为不变。
- 6 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 live 拆分结构回归测试，`test/fixes-regression.test.mjs` 中 drag 文档静态断言改为同时读取 `live.js` 与 `runtime/live-contract.js`。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 724 项、`npm run test:all` 728 项通过。

构建 `focus83`（Phase 6 第四片：`engine.js` 拆分为 runtime 方法模块）：

- `engine.js` 从 2,239 行精简到 54 行，只保留构造函数、原型/静态方法安装和公共导出；原 `Engine` 的方法按职责拆到 6 个模块：`runtime/engine-core.js`（205 行，borrow 生命周期、坐标映射、浏览器附着/观察匹配、窗口目标校验、步骤形态判断与静态 `windowActions`/`isSendLike`）、`runtime/engine-wait.js`（372 行，条件等待 `waitFor`，覆盖 UIA/标题/屏幕变化/稳定/OCR 轮询）、`runtime/engine-zoom.js`（73 行，只读 `zoom`/`zoomTo`）、`runtime/engine-steps.js`（720 行，`runSteps` 批量执行、观察绑定、陈旧检查、目标策略、执行/校验与批量反思）、`runtime/engine-perform.js`（585 行，`aimPoint` 与 `perform` 的单步执行，覆盖 open/点击/键盘/滚动/剪贴板/录制/OCR）、`runtime/engine-commands.js`（293 行，本地命令快速路径与 Action IR/快捷方式注册表桥接）。
- 公共导出保持兼容：`engine.js` 继续导出 `Engine`、`isBuiltinCommand`、`CLICK_NUMBER_RE`；实例方法以不可枚举原型属性安装到 `Engine.prototype`，`windowActions` 和 `isSendLike` 以不可枚举静态属性安装到 `Engine`，行为不变。
- 6 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 engine 拆分结构回归测试，校验 facade 体积、manifest 声明、导出兼容、实例/静态方法属性；`test/fixes-regression.test.mjs` 中两处 engine 静态断言改为同时读取 `engine.js` 与 6 个模块。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 723 项、`npm run test:all` 727 项通过。

构建 `focus82`（Phase 6 第三片：`driver.js` 拆分为 runtime 方法模块）：

- `driver.js` 从 1,169 行精简到 66 行，只保留构造函数、原型方法安装和公共导出；原 `WindowsDriver` 的 50 个方法按职责拆到 6 个模块：`runtime/driver-launch.js`（64 行，host 启动选择、虚拟键映射与原生二进制定位）、`runtime/driver-host.js`（279 行，启动/停止、RPC 调用与取消/借用清理）、`runtime/driver-window.js`（299 行，光标/前台/窗口校验、状态、聚焦、UIA 扫描、快捷键扫描与 borrow 协议）、`runtime/driver-input.js`（101 行，OCR、鼠标、滚轮、按键、拖拽、活动采样、激活、输入与暂停）、`runtime/driver-capture.js`（185 行，编号截图、标记对比、snap/crop/zoom、录制、帧裁剪、JPEG 编码与剪贴板图像）、`runtime/driver-apps.js`（234 行，Shell 文件夹、进程启动与打开应用/程序验证）。
- 公共导出保持兼容：`driver.js` 继续导出 `WindowsDriver`、`resolveHostLaunch`、`virtualKeys`、`delay`；各方法组以不可枚举原型属性安装到 `WindowsDriver.prototype`，行为不变，`resolveHostLaunch` 从 `runtime/driver-launch.js` 重导出。
- 6 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增 driver 拆分结构回归测试，校验 facade 体积、manifest 声明、导出兼容、原型方法存在且不可枚举，以及 `resolveHostLaunch`、`virtualKeys` 的基础行为。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 722 项、`npm run test:all` 726 项通过。

构建 `focus81`（Phase 6 第二片：`workflows.js` 拆分为 runtime 模块）：

- `workflows.js` 从 842 行精简到 131 行，只保留工作流文本入口和 `workflow()` 命令编排；实现拆到 3 个模块：`runtime/workflow-compile.js`（187 行，命令编译与输入绑定）、`runtime/workflow-recorder.js`（341 行，录制、选择器/预期推导与敏感目标过滤）、`runtime/workflow-store.js`（200 行，锁、原子存取与草稿保存）。
- 公共导出保持兼容：`workflows.js` 继续导出 `compile`、`WorkflowRecorder`、`saveWorkflowDraft`、`saveWorkflowDraftAsync`、`acquireWorkflowLock`、`workflow` 等全部原有接口；3 个模块已加入 `runtime/manifest.js`。
- 更新 `test/review-fixes.test.mjs` 的静态检查覆盖录制模块，`test/phase2-structure.test.mjs` 新增 workflows 拆分结构回归测试。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 721 项、`npm run test:all` 725 项通过。

构建 `focus80`（Phase 6 第一片：`guard.js` 拆分为 runtime 方法模块）：

- `guard.js` 从 2,144 行精简到 229 行，只保留构造函数、生命周期和坐标转换等入口代码；原 `Guard` 类的方法按职责迁到 5 个模块：`runtime/guard-observation.js`（344 行，观察面/扫描/状态摘要）、`runtime/guard-pointer.js`（437 行，token/目标校验/OCR 与标签定位）、`runtime/guard-batch.js`（454 行，编号与批量反射）、`runtime/guard-policy.js`（119 行，分类与审批策略）、`runtime/guard-actions.js`（525 行，before/after 生命周期）。
- 共享常量与纯函数迁到 `runtime/guard-helpers.js`（127 行）；`guard.js` 继续重导出 `NUMBERS_TTL` 与 `normalizeLabel`，各方法组以不可枚举原型属性安装到 `Guard.prototype`，对外 API 和行为保持不变。
- 6 个新模块已加入 `runtime/manifest.js` 的 `REQUIRED_PATHS`；`test/phase2-structure.test.mjs` 新增结构回归测试，校验 facade 体积、manifest 声明、公共导出和原型方法属性。
- 本轮未改 Rust 源码，`scripts/bin/openskyd.exe` 保持 `focus79` 版本（3,541,504 字节，SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`npm run test:offline` 720 项、`npm run test:all` 724 项通过。

构建 `focus79`（Phase 5 第三片：UIA 批量缓存路径追平 PowerShell）：

- 分段剖析确认小树 UIA 的主要开销是 per-element 缓存路径的 25 次 walker 往返（约 24–32ms）；PowerShell 的 `ScanUia` 在同一豆包窗口上 11/11 次批量缓存请求全部成功，最终仍使用缓存。
- 根因是 Windows UIA 在节点没有子节点时 `GetCachedChildren()` 返回 `S_OK` + 空指针，windows-rs 将其暴露为 `Err(HRESULT 0)`，原生旧逻辑据此判定“批量缓存失败”并回退到逐元素路径；.NET 的 `CachedChildren` 则把它当成空集合，缓存继续有效。
- `uia.rs` 修复为：`GetCachedChildren()` 返回成功码但空数组时视为空缓存子节点并保持缓存；小树/非小树统一采用与 PowerShell 一致的 `cacheKids`/`helpKids` 规则（根节点小树启用 HelpText 子缓存，`helpKids` 仅用于小树 pane/window），批量请求真正失败时才回退到逐元素 live walker + `BuildUpdatedCache` 路径。
- 同机交替 A/B（豆包窗口 132230、11 次中位）：`uia` 由 `focus78` 的 62.1ms 降到 42.0ms（约 32%），PowerShell 同轮 41.9ms；编号快照由 73.6ms 降到 69.0ms（PowerShell 52.8ms），收益主要来自 UIA 扫描本身。
- 多窗口固定 `hwnd` 回归：豆包、Edge、QQ、DevSidecar 与 PowerShell 条目一致；最小化的 Tk 去水印窗口仍为既有差异（原生 5 项、PowerShell 0 项），与 `focus77`/`focus78` 基线一致。
- `scripts/bin/openskyd.exe` 更新为 3,541,504 字节（SHA-256 `376C6E007FE8DEFA1896E1EE7328AFE6A83A842651AD3776727CA582F5884AF7`）；`cargo test` 43 项通过；`test/native-host.test.mjs` 15 项、`npm run test:offline` 719 项、`npm run test:all` 723 项全部通过；`test/smoke.mjs`、`test/live-wiring.mjs`、`test/integration.mjs` 与全部 `.ps1` 语法检查通过。

构建 `focus78`（Phase 5 第二片：编号快照渲染链路提速）：

- 编号快照把缩放移进抓屏工作线程，与 UIA 扫描并发执行（原先要等抓屏哈希与 UIA 都结束才做 `resize_rgb`）；沿用原生抓屏的哈希结果和缓存帧逻辑。
- `encode_jpeg` 优先走 GDI+ 内存流编码（`GdipSaveImageToStream` + `CreateStreamOnHGlobal`），保持请求的 `quality` 参数并保留纯 Rust `jpeg-encoder` 作为回退；`Cargo.toml` 增加 `Win32_System_Com_StructuredStorage` feature。
- 新增 Rust 单测 `gdiplus_jpeg_encoder_produces_valid_jpeg` 校验 GDI+ JPEG 头尾标记及质量参数确实影响输出体积。
- 同机交替 A/B（豆包前台、900 边、质量 68、整屏、11 次中位）：编号快照总耗时由 `focus77` 的 84.8ms 降到 70.4ms（约 17%，本轮机器偏慢；`render` 中位 22→8ms），PowerShell 同轮 49.1ms；`encode_jpeg` 输出质量与 PowerShell 接近（64.6KB vs 64.2KB）。UIA 未改，仍保持 `focus77` 的 live-walker + 缓存属性路径。
- 多窗口固定 `hwnd` 回归：豆包（132230）、Edge（67482）、QQ（67128）、DevSidecar（66894）的 UIA 条目名称/角色/几何/invoke/settable 与 PowerShell 一致；豆包、Edge、QQ 前台的编号快照条目与缩略尺寸一致，仅两个编码器产生的 JPEG 字节数不同。最小化的 Tk 去水印窗口仍为既有差异（原生返回 5 个屏外边栏项、PowerShell 返回 0 项），与 `focus77` 基线一致，本片未改动非小树路径。
- `scripts/bin/openskyd.exe` 更新为 3,540,992 字节（SHA-256 `C7D0577B2A564A466F947DC118E142A068A50930B0B940E5A831A637535CD2D0`）；`cargo test` 43 项通过；`test/native-host.test.mjs` 15 项、`npm run test:offline` 719 项、`npm run test:all` 723 项全部通过；`test/smoke.mjs`、`test/live-wiring.mjs`、`test/integration.mjs` 与全部 `.ps1` 语法检查通过。

构建 `focus77`（Phase 5 第一片：原生 UIA 与编号快照提速）：

- Chromium/Electron 小树 UIA 扫描把遍历与属性读取分开：walker 的 `GetFirstChildElement`/`GetNextSiblingElement` 继续在 live 元素上走，显示字段从每个元素的 `BuildUpdatedCache` 缓存副本读取，避免在缓存元素上调用 walker 带来的额外开销；非小树和 PowerShell 基线的 bulk/walker 缓存路径保持不变。
- 移除本轮验证为负收益的 bulk 批量缓存（根节点约 8.7ms 只换回 2 个一级子节点，二级 pane 的 `GetCachedChildren()` 返回 S_OK/null 后全局失缓存）、`FindAllBuildCache` 全量探测（482 项约 216.7ms、DFS 顺序且混入不可见项）与临时调试代码。
- 同机固定豆包窗口 `uia` 热态 9 次中位：原生由 `focus76` 的 30.3ms 降到 21.6ms（约 29%），PowerShell 为 16.5ms；带编号 `snap`（900 边、质量 68、整屏）原生中位 36.1ms，PowerShell 31.5ms。两者返回的条目名称、角色、几何与 `invoke`/`settable` 完全一致。
- `scripts/bin/openskyd.exe` 更新为 3,522,048 字节（SHA-256 `4EE6DF848886994C0B857038C5AEDF66C7DE125F6C817AF1D68CB661E63F4D09`）；`cargo test` 42 项通过；`test/native-host.test.mjs` 15 项、`npm run test:offline` 719 项、`npm run test:all` 723 项全部通过；`test/smoke.mjs`、`test/live-wiring.mjs`、`test/integration.mjs` 与全部 `.ps1` 语法检查通过。

构建 `focus76`（原生与 PowerShell 基线 parity 收尾）：

- 对齐缓存属性语义：`uia.rs` 的 `element_item_and_role` 在 cached 模式下不再对 Name/ControlType 之外字段逐项回退 live，仅 ControlType 缺失时回退 live，cached offscreen/rect 读取失败按 PowerShell `child.Cached` 行为跳过；`focus_state.rs` 的聚焦字段同样只在 rect 无效或 role/class 为空时回退 live。该修正针对 Word 等 provider 在 cached 属性缺失时混入 live 值导致 toolbar/pane 文本不一致的问题。
- 非小树 UIA 遍历不再跳过 button/checkbox 等叶子角色入队，保持与 `ScanUia` 相同的缓存开关时机；Chromium/Electron 小树继续走 per-element `BuildUpdatedCache` 快速路径。
- Tk 的 `TkChild` pane 在原始 UIA COM 中报告 `IsKeyboardFocusable=true`，PowerShell 基线的 .NET 客户端报告 false；`focus_state.rs` 对该组合做了限定归一化并新增单元测试 `tk_child_pane_keyboard_focusable_matches_powershell_client`。
- `scripts/bin/openskyd.exe` 更新为 3,522,048 字节（SHA-256 `3E4D59E7826B5EF1DFD4AE308176DB4D69470F005F692346A7FBDB031028D8A0`）；`cargo test` 42 项通过；`test/native-host.test.mjs` 15 项、`npm run test:offline` 719 项、`npm run test:all` 723 项全部通过；`test/smoke.mjs`、`test/live-wiring.mjs`、`test/integration.mjs` 与全部 `.ps1` 语法检查通过。

构建 `focus75`（Phase 4：原生 host 默认切换、DXGI 抓屏、UIA 缓存与并发编号快照）：

- 默认 host 切换：`resolveHostLaunch` 与 `WindowsDriver` 默认改为 `auto`；Windows 上存在 `scripts/bin/openskyd.exe` 时自动使用原生 host，二进制缺失或非 Windows 回退 PowerShell。`DSH_OPENSKY_HOST` 支持 `auto`/`rust`/`native`/`powershell`（显式 `powershell` 强制旧 host），`DSH_OPENSKY_NATIVE_BIN` 可指定自定义二进制。`shortcuts` 默认走 `openskyd.exe --shortcuts` 单次模式，显式 PowerShell 或缺失二进制回退 `win-host.ps1 -Shortcuts`。
- 新增 `native/openskyd/src/dxgi.rs`：通过 DXGI Desktop Duplication 抓取主屏帧并复用 staging texture，支持 BGRA→RGB 复制与 area-box 缩小到目标尺寸；按行多线程缩放，帧序号未变化时复用同尺寸缩放缓存，DXGI 失败/重置自动回退 GDI BitBlt 并做 100 ms 冷却。`capture.rs` 的 `snap`/`zoom` 直通缩放、`box_downscale` 并行化。
- UIA 优化：线程本地缓存 `IUIAutomation`、ControlView walker 与缓存请求；Chromium/Electron 小树跳过根节点的批量子节点缓存（实测根批量约 8–12 ms 只换回 2 个子节点，随后子节点批量仍会失败），直接 live walker + 每元素 `BuildUpdatedCache`；非小树保留 bulk/walker build-cache，失败后回退纯 live；缓存属性/模式优先并保留逐字段 live 回退；按钮等叶子节点不再入队；`invoke`/`setvalue` 优先使用缓存句柄模式。`focus_state.rs` 的聚焦字段属性与 PowerShell `Get-FocusCache` 对齐，使用缓存读取（几何无效时回退 live）。编号快照的抓屏/哈希与 UIA 扫描并发执行。
- 实测（2880×1920，豆包窗口“代码审查 - 豆包”前台，同进程交替 7 次取中位数；冷启动为 4 次新进程启动中位数，均使用最终二进制）：冷启动原生 68.7 ms vs PowerShell 1024.8 ms；`foreground` 0.2 vs 0.8 ms；`info(fresh)` 0.3 vs 1.1 ms；整屏 `snap` 12.7 vs 11.8 ms；`zoom` 12.5 vs 10.0 ms；带编号 `snap` 43.3 vs 23.5 ms；`state` 35.2 vs 23.6 ms；`uia` 31.2 vs 19.2 ms；`ocr` 103.3 vs 118.5 ms。原生在冷启动、只读元数据与 OCR 上更快，抓屏/放大接近，UIA 与编号快照仍是下一阶段性能重点。
- `scripts/bin/openskyd.exe` 更新为 3,523,584 字节（SHA-256 `6BF6D68A62F4DE3522CE7EDFFA560D6D44DF482F10DD039041627931380E1FC1`）；`cargo test` 41 项通过；`test/native-host.test.mjs` 增至 15 项（新增缓存 UIA 句柄真实 `invoke`/`setvalue` 回归）；离线测试 719 项、`test:all` 723 项全部通过；`test/smoke.mjs`、`test/live-wiring.mjs`、`test/integration.mjs` 与全部 `.ps1` 语法检查通过。

构建 `focus74`（Phase 3 第九片：原生 `record`、`ocr`、`clipboard`，原生动作覆盖全部 RPC 动作）：

- 新增 `native/openskyd/src/record.rs`：按 PowerShell `RecordGif` 规则实现原生主屏 GIF 录屏，按 `fps` 固定节拍抓帧并缩放到 `maxEdge`，使用同样的 216 色立方体 + 40 级灰阶调色板与 24bpp 量化，按位打包输出带 NETSCAPE 循环扩展的 GIF89a；`seconds` 最小 1、`fps` 限制 1–10、延时按 2 位小数 centisecond 四舍六入五成双，返回 `{info:"N frames WxH"}`。
- 新增 `native/openskyd/src/ocr.rs`：通过 `windows` crate 直接调用 `Windows.Media.Ocr`（`StorageFile` → `IRandomAccessStream` → `BitmapDecoder` → `SoftwareBitmap` → `OcrEngine::RecognizeAsync`，线程本地缓存 OCR 引擎并在需要时回退 `zh-Hans-CN`/`en-US`），支持 `maxEdge` 夹紧 320–2000、`rect`（数组/`left,top`/`x,y` 对象）与 `monitor` 解析；按 PowerShell 规则合并单词矩形、拼接单字中文、截断 80 字符与 80 行，坐标换算回桌面像素并返回 `{lines,screen,scaled}`。
- 新增 `native/openskyd/src/clipboard.rs`：用 GDI+ 读取 PNG 并按 `max(1,w)/max(1,h)` 与越界校验裁剪，组装 24bpp BI_RGB 自底向上、4 字节行对齐的 `CF_DIB`，通过 `GlobalAlloc` + `SetClipboardData` 写入剪贴板（打开失败带重试，发布成功不释放内存）；越界返回明确错误，与 PowerShell 的失败路径一致。
- 实测：原生 `record` 与 PowerShell 的 GIF 帧数、尺寸、调色板、延时与 `{info}` 完全一致，原生输出可被 GDI+ 正常解码为 2 帧；原生 `ocr` 在 700×500 区域识别出与 PowerShell 相同的 12 行文本及坐标（中文拼接、数字与缩放一致）；原生 `clipboard` 回读为 6×5 图像且裁剪像素与源图一致，越界请求与 PowerShell 同样报错。
- `native/openskyd/Cargo.toml` 增加 `windows` 的 `Foundation`、`Foundation_Collections`、`Globalization`、`Graphics_Imaging`、`Media_Ocr`、`Storage`、`Storage_Streams` 与 `Win32_System_DataExchange` 特性；`scripts/bin/openskyd.exe` 更新为 3,258,368 字节（SHA-256 `FDD0E9FA3F71AA23B4EE6ED3DCDA3D0F2115B435E7B55FAD4E1689CD32CE822D`）；`capabilities.actions` 增加 `record`、`ocr`、`clipboard`；`test/native-host.test.mjs` 增至 14 项（新增 GIF 结构/GDI+ 解码与 PowerShell 元数据对照、屏幕 OCR 与 PowerShell 文本坐标对照、剪贴板像素回读与越界错误对照），Rust 单元测试增至 39 项。离线测试 717 项、`test:all` 721 项全部通过。
- 至此 PowerShell host 的所有 RPC 动作都有原生实现；默认 host 仍为 `powershell`，下一阶段进入 Phase 4 的默认切换与实测性能对比。

构建 `focus73`（Phase 3 第八片：原生 `capture`、`jpeg`、`compare` 与 `warm`）：

- `capture.rs` 扩展 GDI+ 动态 API：新增 `GdipCreateBitmapFromScan0`、`GdipBitmapLockBits`、`GdipBitmapUnlockBits` 及 PNG/JPEG 读取辅助，实现原生 `capture`（按 `rect`、`monitor` 或主屏抓取并保存 PNG）、`jpeg`（GDI+ 解码后按 `maxEdge` 缩放并写 JPEG，返回 `{size}`）和 `compare`（对两张 PNG/JPEG 按 24bpp RGB 逐像素比较，通道差 >12 计数；尺寸不符返回 `mismatch:true/1/1`，空裁剪区返回 `0/0`）。
- 新增 `warm.rs`：原生 `warm` 预热前台/显示器解析、整屏抓图、有界 UIA 扫描与 settle 采样，并在返回前强制失效 settle 帧，避免预热画面被后续 `reuseSample` 误采用；始终返回 `true`。
- 实测原生 `capture` 输出的 PNG 与 PowerShell host 抓取同一 64×48 区域逐像素一致（`compare` 报 `changed:0`），`jpeg` 尺寸与 PowerShell 一致，`compare` 在合成图、裁剪区、尺寸不符和越界矩形上与 PowerShell host 返回值完全相同。
- `scripts/bin/openskyd.exe` 更新为 2,718,720 字节（SHA-256 `B3100B0CDDA25FB2ECB95FA58A49B9D98BDDACC4B913364EE3CD27B2FB7866FB`）；`capabilities.actions` 增加 `capture`、`jpeg`、`compare`、`warm`；`test/native-host.test.mjs` 增至 11 项，Rust 单元测试增至 33 项。离线测试 714 项、`test:all` 718 项全部通过。
- 至此仍需 PowerShell host 的动作只剩 `record`、`ocr`、`clipboard`。

构建 `focus72`（Phase 3 第七片：原生 `window`、`crop`、`settleSample` 与默认浏览器识别）：

- 新增 `native/openskyd/src/window_ops.rs`：移植 `window` 动作的完整目标解析（空目标、无效句柄、按句柄查询、按 PID/标题子串查找），`FindWindow` 采用可见窗口、标题非空、PID 过滤和面积评分（前台窗口加权、最小化减权），返回字段与 PowerShell host 的 `Get-WindowInfoForHandle` 一致，并保留 `pid-mismatch` / `title-mismatch` 的降级结构。
- 新增 `native/openskyd/src/settle.rs`：原生 `settleSample` 按 PowerShell 的 480×320 网格与 FNV-1a 采样（BGR 字节序、16 位十六进制）输出 `<hwnd>:{X=..,Y=..,Width=..,Height=..}:<hash>`，支持 `crop`/显式 `monitor` 的捕获区域归一化；同时实现 5 秒 TTL 的 settle 帧保留与 `snap(reuseSample:true)` 接管：校验前台窗口身份（句柄、PID、窗口类、矩形、DPI）一致且捕获区域落在 settle 帧内时直接复用画面，否则回退实时抓屏。
- `native/openskyd/src/capture.rs` 增加 `crop`：通过系统 `gdiplus.dll` 的平面 API 动态加载实现 PNG 读取、24bpp RGB 区域裁剪与 PNG 保存，越界坐标按 PowerShell 规则夹紧并返回 `{size:"<w>x<h>"}`。
- `native/openskyd/src/win.rs` 增加默认浏览器识别：读取 `UrlAssociations\http`（回退 `https`）的 `ProgId`，再从 `HKCR` / `HKLM\SOFTWARE\Classes` / `HKCU\Software\Classes` 的 `shell\open\command` 解析可执行文件名，失败按 ProgId 回退已知浏览器，并实现成功 5 秒 / 失败 1 秒缓存；所有原生 `foreground`/`state`/编号快照路径统一带出 `defaultBrowser`。
- `scripts/bin/openskyd.exe` 重新构建（Windows x64 release），`capabilities.actions` 新增 `window`、`crop`、`settleSample`；`test/native-host.test.mjs` 增至 10 项，新增默认浏览器、`window` 各分支、`crop` 像素级对照（与 PowerShell 输出 `changed=0`）、`settleSample` 形状/矩形对照与 `reuseSample` 编号快照验证；Rust 单元测试增至 32 项。离线测试 713 项、`test:all` 717 项全部通过。
- 已知余项：`capture`/`record`/`ocr`/`clipboard`/`jpeg`/`compare`/`warm` 仍走 PowerShell host；原生 `crop` 依赖系统 GDI+，缺少该组件时返回明确错误而不回退。
- `scripts/bin/openskyd.exe` 更新为 2,700,800 字节。

构建 `focus71`（Phase 3 第六片：原生 `state`、`focus`、`appwindows`、`focusapp` 与内存 `mark`/`diffmark`）：

- 新增 `native/openskyd/src/focus_state.rs`：原生实现 `state`、`focus`、`appwindows`、`focusapp`、`mark`、`diffmark`、`diffmark2` 七个 RPC 动作，补齐实时循环依赖的窗口/焦点/批量反射热路径。
- `state` 按 PowerShell host 语义固定当前前台窗口：在 `mark:true` 时先用工作线程异步抓取 `markRect`/指定显示器/主屏参考帧，同时执行焦点字段探测与有界 UIA 扫描（`maxNodes` 默认 320、`maxItems` 默认 64、160 ms 预算，返回与 `uia` 相同的 `iid` 句柄），最后发布 mark 矩形；`verifyForeground:true` 时追加扫描后的 `verifiedForeground`。异步抓帧失败会回退同步抓帧。
- `focus` 与 `state.focus.field` 移植 `Get-FocusedFieldInfo`：前台/焦点 HWND 所属进程不一致时 fail-closed 返回 `null`；优先从焦点 HWND 建元素，回退全局焦点元素，ControlView 下钻最多 6 层；Chromium/Electron 额外做一次获取键盘焦点后代探测；输出 `id/name/role/className/automationId/sensitive/isPassword/editable/containerOnly/isKeyboardFocusable/hasKeyboardFocus/nativeHwnd/rect`，密码字段按原规则脱敏并截断到 96 字符。
- `appwindows` 用单次 `EnumWindows` 枚举可见且未 cloaked 的窗口，按进程 exe 名与窗口类筛选 Notepad 或计算器（含 `ApplicationFrameHost` 托管计算器的子窗口检查），支持 `includeForeground`；`focusapp` 依次校验目标仍属于应用列表且 PID 一致（否则 `lost`）、来源窗口/PID 仍是当前前台（否则 `changed`），再调用原生 `ForceForeground` 返回 `activated` 或 `pending`。
- `mark`/`diffmark`/`diffmark2` 在进程内保存抓帧，重抓同一矩形后按逐通道差值大于 12 计数；支持 `nomark`、尺寸变化 `mismatch`、显式无效矩形返回 `{changed:0,total:1}`、`diffmark2` 单次抓屏同时给出整帧与目标区域变化量。
- 修复原生 UIA 句柄池在 JSON-lines 进程正常退出时的释放阻塞：主循环结束后不逐个 `Release` 跨进程 Chromium/Electron 元素引用，避免 `uia`/`state` 已输出响应后进程仍挂住不退出。
- `test/native-host.test.mjs` 增至 9 项：新增原生与 PowerShell 的 `state`/`focus`/`appwindows`/`focusapp` 结构对照，以及无 mark 返回、`markScreen`、`diffMark`/`diffMarkPair`、`state(mark:true)` 与无效矩形路径断言。Rust 单元测试增至 30 项（新增逐像素 diff 阈值/区域裁剪、无效矩形、应用窗口与 `focusapp` 丢失目标测试）。离线测试 712 项、`test:all` 716 项全部通过。
- 已知差异：原生 `foreground.defaultBrowser` 仍返回空字符串（默认浏览器注册表识别与缓存留到 Phase 4 默认切换前补齐）；原生 `state` 的 UIA 走实时 ControlView，与 PowerShell 的缓存请求在复杂第三方应用上可能多/少个别节点或 `invoke` 可用性判断不同，测试按“原生条目必须能映射到 PowerShell 条目”校验。
- `scripts/bin/openskyd.exe` 更新为 2,638,336 字节（release，Windows x64）。

构建 `focus70`（Phase 3 第五片：原生快捷方式扫描 `shortcuts` 与 `--shortcuts` 单次模式）：

- 新增 `native/openskyd/src/shortcuts.rs`：用原生 UIA COM 移植 PowerShell host 的有界菜单/功能区快捷键遍历（`ControlViewWalker`、`ExpandCollapsePattern` 展开并在正常/提前返回时回收折叠、弹窗菜单与同进程顶层窗口扫描、节点/条目/时间预算、`stale` 语义与前台校验），以及 MSAA `IAccessible` 扫描通道（`AccessibleObjectFromWindow`、`AccessibleChildren`，含 `VT_DISPATCH` 子对象到 `IAccessible` 的转换、隐藏状态过滤、名称制表符后缀回退、角色白名单与 72/48 字符截断）。
- 快捷键文本归一化、去重身份、帮助文本组合键识别与 PowerShell 规则一致；原生 `shortcuts` RPC 与 `openskyd.exe --shortcuts` 单次模式（读一行 JSON 规格、输出一个裸结果对象后退出）均可用。
- `driver.shortcuts` 在 `DSH_OPENSKY_HOST=rust` 且 `openskyd.exe` 存在时改走 `openskyd.exe --shortcuts`，缺失二进制或默认 PowerShell host 时保持 `win-host.ps1 -Shortcuts` 回退；`driver.shortcuts` 的返回结构与调用方（`live.js`/`app-shortcuts.js`/快捷方式注册表）不变。`.lnk`/AUMID 启动项仍由纯 Node 的 `runtime/launch-shortcuts.js` 扫描，不经过 PowerShell。
- `test/native-host.test.mjs` 增至 8 项：新增非前台窗口 `stale` 短路、`--shortcuts` 单次输出结构、rust host 选择原生单次模式、缺失二进制回退 PowerShell 的断言；Rust 单元测试增至 26 项（新增 Accel 文本归一化、快捷键身份排序、MSAA 名称/角色清理、帮助文本组合键、请求边界与 `stale` 不触发扫描等）。离线测试 711 项、`test:all` 715 项全部通过。
- 临时 WinForms 窗体实测（双按钮含 `Save (Ctrl+S)` / `Open (Ctrl+O)`）：原生 `--shortcuts` 进程总耗时约 0.11–0.15s，内部扫描 60–99ms，单次正确返回两项；带菜单的对照窗体与 PowerShell host 的节点预算和截断结果一致（同为 403 节点、`truncated=true`），PowerShell 同场景进程耗时约 1.3–1.6s。
- 已知余项：尚未取得“只暴露 MSAA 而不暴露 UIA 快捷键”的真实旧式应用样本；原生 MSAA 遍历节点数与 PowerShell 对照一致，字段归一化与过滤由单测覆盖。
- `native/openskyd/Cargo.toml` 的 `windows` 特性增加 `Win32_System_Ole`（`SAFEARRAY` 运行时 ID 读取与 `IDispatch` 转换）；`scripts/bin/openskyd.exe` 更新为 2,509,312 字节。

构建 `focus69`（Phase 3 第四片：原生 UIA 句柄、`invoke`/`setvalue` 与鼠标键盘输入）：

- `native/openskyd/src/uia.rs` 增加线程本地 UIA 句柄池：扫描或编号快照时为 `invoke`/`settable` 项登记 `iid`（数字字符串，超过 512 个淘汰最旧，1 秒节流清理 60 秒前句柄）；`invoke` 走 `IUIAutomationInvokePattern`，`setvalue` 走 `IUIAutomationValuePattern`，保留陈旧句柄提示、无模式降级、敏感字段拒绝（`SensitiveFieldRefused`）与 `borrow` 下前后台恢复语义。
- 新增 `native/openskyd/src/input.rs`：按 PowerShell host 行为实现 `move`、`click`、`scroll`、`press`、`drag`、`type`、`activate` 与 `borrow_begin`/`borrow_end`/`borrow_release`/`borrow_reset`；鼠标键盘用 `SendInput` 原始 `INPUT` 结构（键盘含扩展键标记、Unicode 字符、按重复/按住执行，中途按下失败时也会释放已按下的键），并移植低干扰借还状态机（用户前台/光标记忆、弹窗或新窗口保留、取消时只重置不抢回焦点）。
- `uia` 动作与带编号 `snap` 的控件项现在带可用 `iid`；运行在 `DSH_OPENSKY_HOST=rust` 下时，观察层会直接走原生 UIA Invoke/SetValue，不再强制降级坐标点击。
- `test/native-host.test.mjs` 增加原生句柄注册、陈旧句柄报错、`driver.invoke`/`setValue` 降级返回值、全部输入动作 dry-run 与借还空态检查；Rust 单元测试增至 20 项，其中用临时 Win32 窗体真实触发按钮 `Invoke` 与编辑框 `SetValue`、校验敏感拒绝和移除句柄后的陈旧报错；另含 `INPUT` 结构尺寸、输入 dry-run、借还重置测试。离线测试 709 项、`test:all` 713 项全部通过。
- 为避免测试阶段干扰用户前台窗口，鼠标/键盘的真实 `SendInput` 路径只做结构布局与 dry-run 协议验证，不移动光标、不注入按键；真实 UIA `Invoke`/`SetValue` 已由临时窗体端到端断言。
- `native/openskyd/Cargo.toml` 的 `windows` 特性增加 `Win32_UI_WindowsAndMessaging`、`Win32_System_LibraryLoader`、`Win32_Graphics_Gdi`；`scripts/bin/openskyd.exe` 更新为 2,335,744 字节。

构建 `focus68`（Phase 3 第三片：原生 UIA 控件观察与带编号 `snap`）：

- `native/openskyd/src/uia.rs` 用 `windows` crate 的 UI Automation COM 接口实现原生控件观察：`uia` 动作支持 `hwnd`/`maxNodes`/`maxItems`/`budgetMs`，按 ControlView 广度优先遍历（深度上限 6，默认 400 节点、48 项、350 ms），返回 `name`、`role`、`focused`、`x/y/w/h`、`invoke`、`settable`、`sensitive`、`isPassword`、`automationId`；敏感字段识别与 PowerShell host 的 `SensitiveIdRe`/`SensitiveLabelRe` 对齐，显示名做空白折叠、截断与密码字段脱敏。
- `native/openskyd/src/numbered.rs` 补齐 `snap numbers:true`：支持 `crop` 的 `auto`/`window`/`full`、显式 `monitor` 多窗口扫描（`EnumWindows` 按 Z 序遮挡扣减、最多 8 个窗口）、可见性与面积过滤、同标签同格去重、`prevItems` 稳定编号、`itemsSig`（SHA-1）、`visualHash`/`pixelHash`（FNV）、`reuse`/`unchanged` 复用判断，以及带编号角标的 JPEG 输出；响应字段与 PowerShell host 对齐。
- `native/openskyd/src/win.rs` 增加 `frame_rect`（DWM 扩展边框）、`windows_in_rect`、`point_visible_from_window` 与 `foreground_hwnd`。
- `native/openskyd/Cargo.toml` 增加 `windows = "0.58"`（Foundation/System_Com/UI_Accessibility）与 `sha1 = "0.10"`；`scripts/bin/openskyd.exe` 更新为 2,220,544 字节。Rust 单元测试增至 16 项。
- 原生 `uia` 动作与带编号 `snap` 暂不保存 UIA 元素句柄，`uia` 项 `iid` 为 `null`、编号项 `iid` 为空串；`runtime/observation.js` 会把 `invoke`/`settable` 视为不可用并回退坐标点击，`invoke`/`setValue` 原生句柄留到下一片输入迁移。
- `test/native-host.test.mjs` 增加原生 `uia` 字段校验、带编号 `snap` 的图像/哈希/编号/来源校验，以及与 PowerShell host 在相同前景窗口下的 `capture`/`scaled`/`monitor`/JPEG 尺寸与编号项形状对比。离线测试 708 项、`test:all` 712 项全部通过。
- 真机主屏 2880×1920（`maxEdge=512, quality=60, numbers=true, crop=full`）实测：首次带编号快照 PowerShell 约 348 ms、原生约 185 ms；连续重复带编号快照 PowerShell 中位约 26 ms（20–34 ms），原生中位约 148 ms（136–153 ms）；`uia` 热态中位 PowerShell 约 20 ms、原生约 45 ms。PowerShell 领先来自元素缓存与抓屏帧复用，原生缓存、UIA 批量读取和并发抓屏留到 Phase 4。

构建 `focus67`（Phase 3 第二片：原生 `snap` / `zoom` 截图热路径）：

- `native/openskyd/src/capture.rs` 新增原生截图与缩放：`snap` 支持非编号的整屏/指定显示器/矩形区域抓取，`zoom` 支持任意桌面矩形放大；用 GDI 顶向下 32bpp DIB 一次 `BitBlt` 取像素，缩小用区域平均、放大用双线性插值，经 `jpeg-encoder` 编码后由内置 base64 编码输出。
- `snap` 响应字段与 PowerShell host 对齐：`jpeg`、`bytes`、`capture{x,y,w,h,mode}`、`screen`、`monitor`、`monitors`、`virtualScreen`、`scaled{width,height}`、`foreground`，并支持 `timings{prep,capture,render}`；`zoom` 返回 `{jpeg,width,height,bytes}`，缩放上限 4 倍、`maxEdge` 与 `quality` 默认值同 host。`snap numbers:true` 暂时明确报未实现错误，带编号截图仍需 PowerShell host，待 UIA 控件迁移后再补齐。
- `native/openskyd/Cargo.toml` 增加 `jpeg-encoder = "0.6"`；`scripts/bin/openskyd.exe` 更新为 1,731,584 字节。
- `test/native-host.test.mjs` 增加原生 `snap`/`zoom` 的 JPEG 结构与尺寸校验、`numbers:true` 拒绝、整屏抓取，以及原生与 PowerShell host 的 `capture`/`scaled`/`monitor`/JPEG 尺寸一致性对比；Rust 侧单元测试增至 8 项（base64 向量、缩放、真机小区域抓取、编号 `snap` 拒绝与 `zoom` 放大）。离线测试 708 项、`test:all` 712 项全部通过。
- 真机主屏 2880×1920 缩到 1024 宽 JPEG 的实测：首次全屏快照 PowerShell 约 371 ms、原生约 128 ms（其中抓屏 82 ms、缩放与编码 39 ms）；连续重复快照 PowerShell 因复用缓存约 10–28 ms，原生仍约 85–125 ms。原生帧复用缓存与 JPEG 编码优化留到 Phase 4。

构建 `focus66`（Phase 3 第一片：`openskyd.exe` 原生 RPC 骨架与只读真机闭环）：

- 新增 Rust 原生 sidecar 工程 `native/openskyd/`（`Cargo.toml`、`src/main.rs`、`src/win.rs`、`build.ps1`），按 Windows x64 GNU 目标编译，产物为 `scripts/bin/openskyd.exe`；只支持 Windows 10/11 x64，不提供 ARM64。
- `openskyd.exe` 使用与 `scripts/win-host.ps1` 相同的 JSON-lines 协议，首批实现 `capabilities`、`info`、`cursor`、`foreground`、`windowat`、`activity` 六个只读动作；`info` 的屏幕、主屏、虚拟屏、显示器列表和光标几何与 PowerShell host 对齐，前台窗口字段保持相同结构。本片 `foreground.defaultBrowser` 先返回空字符串，默认浏览器注册表识别留到后续原生动作迁移。
- `driver.js` 增加 `resolveHostLaunch` 与 `hostKind`：设置 `DSH_OPENSKY_HOST=rust` 时优先启动 `scripts/bin/openskyd.exe`，二进制缺失或指定路径不存在时自动回退到旧 PowerShell host；默认仍走 PowerShell，待 Phase 4 原生动作覆盖完整后再切换默认。可用 `DSH_OPENSKY_NATIVE_BIN` 指定其他二进制路径。
- 新增 `test/native-host.test.mjs`，覆盖启动选择与缺失回退、JSON-lines 协议错误处理、原生驱动的真机只读动作，以及原生 `info` 与 PowerShell host 的几何一致性；Rust 侧另有 4 项单元测试覆盖能力声明、错误响应和显示器读取。离线测试 707 项、`test:all` 711 项全部通过。

构建 `focus65`（Phase 2：JS 与 host 拆分瘦身）：

- 直接模型客户端 `fast-client.js`（1418 行）拆为四个内聚模块：`runtime/fast-client-config.js`（路由与凭据解析、消息整形）、`runtime/fast-client-transport.js`（keep-alive 连接、SSE 解析）、`runtime/fast-client-gemini.js`（Gemini 客户端）和 `runtime/stream-hedge.js`（可中止转发与首包对冲）；`fast-client.js` 保留公共导出与 `createFastClient`，降至 547 行。
- `workflows.js` 的经典/富录制回放逻辑拆到 `runtime/workflow-replay.js`，主文件保留工作流解析、录制与持久化锁，1412 行降至 842 行。
- `browser-cdp.js` 的页面内 DOM 辅助脚本（敏感字段判断、可编辑输入、快捷键守卫、观察表达式）拆到 `runtime/cdp-dom-scripts.js`，传输与操作逻辑留在主文件，1731 行降至 1295 行。
- `index.js` 的配置读取、live 路由选择、模型能力校验与中止绑定拆到 `runtime/plugin-config.js` 并由入口继续导出原 API，主文件保留工具注册与调度，1194 行降至 910 行。
- `scripts/win-host.ps1` 保留 `OSK` C# 原生核心，PowerShell 编排按职责拆到 `scripts/host/shortcuts.ps1`、`capture.ps1`、`windows.ps1`、`rpc.ps1`，由主脚本按固定顺序点源加载；5205 行降至 3629 行，为 Phase 3 的 Rust `openskyd.exe` 替换划清边界。
- 同步 `runtime/manifest.js` 的必需文件清单与安装校验；静态回归测试改为按原始加载顺序拼接 host 源码，避免拆文件后断言与实现脱节。
- 补充 `test/phase2-structure.test.mjs` 验证拆分模块已在安装清单中、host 加载顺序正确且公共导出未丢失；离线测试 703 项、`test:all` 707 项全部通过。

构建 `focus64`（动态快捷方式源补齐：MSAA 与 DOM）：

- `scripts/win-host.ps1` 新增 MSAA/`IAccessible` 快捷方式扫描：以独立节点数与时间上限遍历前台窗口的菜单、按钮、标签页等辅助对象，读取 `accKeyboardShortcut`；已关闭的 MSAA 菜单项仍保留其快捷键，但不主动展开界面；与 UIA 扫描合并去重时优先保留 UIA 记录。
- `browser-cdp.js` 的 DOM 观察新增 `aria-keyshortcuts` 与标题/`aria-label` 末尾括号快捷键提示采集，限制元素数与长度；`normalizeDomShortcutCandidates` 只接受带显式修饰键或功能键的合法组合，拒绝单字符和无修饰键的普通按键，避免误触发。`shortcutCandidates()` 只读取当前匹配前台窗口的已有 CDP 观察，不额外发起页面求值。
- 动态扫描结果在会话缓存与 `shortcut-registry.json` 中保留来源（`uia`/`msaa`/`dom`）；同组合键按 UIA、MSAA、DOM 顺序去重，来源随注册表持久化并在重启后恢复。
- 补充 `browser-cdp.test.mjs`、`live.test.mjs`、`shortcut-phase1.test.mjs` 的 DOM 规范化、观察采集、多源合并与来源持久化测试；离线测试 700 项、`test:all` 704 项全部通过。

构建 `focus63`（Phase 0+1：快捷方式注册表与 Action IR）：

- 新增 `runtime/shortcut-packs.js`、`runtime/shortcut-registry.js`：按应用类别（浏览器、编辑器、资源管理器、记事本、Office、终端、聊天、系统、通用）内置语义快捷方式包；解析优先级为用户覆盖 > 内置包 > 持久化 UIA 扫描；支持 `shortcut list`、`shortcut resolve <意图>`、`shortcut learn [global] <意图> <快捷键>`、`shortcut forget [global] <意图>`。用户覆盖写入 `shortcut-overrides.json`，UIA 扫描写入 `shortcut-registry.json`，与 5 分钟会话缓存 `app-shortcuts.cache.json` 分离；可执行文件大小/修改时间、版本、语言或窗口类变化时自动失效。
- 新增 `runtime/launch-shortcuts.js`：纯 Node 解析开始菜单、桌面、任务栏固定项的 `.lnk`（Shell Link 头、LinkInfo、StringData）并索引文件名、快捷方式显示名与目标可执行文件名，内置常见 UWP AUMID 映射；`open <快捷方式名>` 可打开 `.lnk` 或受信任的 `shell:AppsFolder` 目标，内部 Symbol 标记避免被误判为 `run` 审批。
- 新增 `runtime/action-ir.js`：统一 Action IR 与新本地命令 `press <语义意图>`、`click <控件名称>`、`find <控件文字>`、`switch <窗口标题>`、`wait <500ms/2s>`；保留旧 `local()` 路径优先，新增 `shortcut intents` 语义卡随应用卡注入实时模式，单次最多 10 条。
- 快捷键前置条件检查覆盖密码框、可编辑文本框、IME 组合输入、应用不匹配与危险组合键；语义快捷键执行前校验，执行结果记录到注册表统计。
- 补充 `test/shortcut-phase1.test.mjs`（10 组契约/golden/边界测试），覆盖注册表分层与持久化、指纹失效、前置条件、`.lnk` 解析与扫描、AUMID、Action IR 往返与命令表、缓存水合与引擎本地命令。离线测试 694 项、`test:all` 698 项全部通过。

## 2.1.3 改动

构建 `focus62`：

- 兼容 DeepSeek Harness 0.3.0-rc.5：`package.json` 补充 `engines.dsh: >=0.2.2-rc.1 <0.4.0-0`、`dsh.manifestVersion: 1` 和 `dsh.bundle.platforms: ["win32"]`，与 DSH 0.3.0-rc.5 的版本和平台检查一致；本机在 DSH 0.3.0-rc.5 下完成兼容性校验、配置组合与安装自检。
- 新增清单元数据回归测试；离线测试 684 项、`test:all` 688 项全部通过。

构建 `focus61`：

- 修复代码审查发现的低优先级接口问题：`snap` 改用 `$null -ne $rendered.error` 判断失败回退，避免空错误消息时跳过回退；`ReadNumberedItemArrays` 对非 `NumberedOutItem` 输入改用严格 `Convert.ToInt32`，异常输入与旧 PowerShell 转换一样抛错；`SnapPendingJpegCore` 与 `SnapJpegMarkedOut` 的 `bytes` 统一为原始 JPEG 字节数，不再混用 base64 长度。
- 新增 `SnapJpegMarkedOut` 实机回归测试：实际执行正常渲染与回退绘制，校验 JPEG 头和原始字节数，并验证异常条目输入会抛错；该测试在无本地 Windows 桌面的环境自动跳过。离线测试 683 项、`test:all` 687 项全部通过。

构建 `focus60`：

- 编号快照热路径直接调用 C# `OSK.ScanNumberedItemsSingle`：单窗口且没有额外窗口时跳过 `Get-NumberedItems` 的 PowerShell 包装和数组参数处理；多窗口分支仍走原函数。同进程交替实测 `Get-NumberedItems 30` 约 13.55ms → 直接调用约 12.52ms，单次省约 1ms。
- 快照编号绘制与渲染组装移到 C# `OSK.SnapPendingJpegOut` / `SnapJpegMarkedOut`：新增 `SnapJpegResult`，在 C# 内读取条目坐标并复用 `SnapPendingJpegCore`，PowerShell 的 `snap` 分支不再分配 5 个 `int[]`、循环拷贝，也不再拆分 `"w,h,base64"` 大字符串；原 `SnapPendingJpeg` / `SnapJpegMarked` 签名保留，`warm` 和已有调用不受影响。
- 本机真实编号快照 15 次中位：`timings.render` 约 4ms → 3ms，返回 JPEG 长度与字段结构保持一致；host 总耗时约 23ms（受前台动画影响会有波动）。离线测试 682 项、`test:all` 686 项全部通过。

构建 `focus59`：

- 显示器选择与截图矩形计算移入 C#：新增 `MonitorSelection`/`CaptureRectInfo`、`ResolveMonitorSpec` 和 `GetCaptureRect`，保留原 PowerShell 薄包装；`Resolve-MonitorSpec` 捕获 `MethodInvocationException` 并抛出内部异常文本，未知显示器索引等错误信息与旧实现逐字一致。`null`/空值、`auto`/`foreground`/`fg`、`primary`/`main`、`all`/`virtual`/`desktop`、数字索引、显示名和 `displayN` 等输入的输出均已与旧实现比对一致。
- UIA 扫描编排移入 C# `OSK.ScanUiaItems`：冷启动预算、句柄裁剪与登记、缓存遍历为空时的无缓存回退递归都在 C# 内完成，`Uia-Items` 只保留一行转发；实测相对直接 `ScanUia` 的包装开销由约 0.6ms 降到 0.1ms 以内，首次冷扫描不受预算限制的语义保持不变。
- 单窗口编号控件路径移入 C# `OSK.ScanNumberedItemsSingle`：自动扫描上限下的扫描、可见性筛选、去重编号以及命中上限后的 64 项重扫都在一次 C# 调用内完成，`Get-NumberedItems` 在单窗口且未显式指定 `ScanCap` 时直接走该路径；多窗口、显式 `ScanCap` 和预热路径保持原逻辑。同进程交替实测 `Get-NumberedItems 30` 中位约 13.42ms → 13.15ms，单次少约 0.27ms。
- 本机 Windows PowerShell 5.1 同进程交替实测：`Resolve-MonitorSpec auto` 约 0.32ms → 0.20ms，`Get-CaptureRect auto` 约 0.31ms → 0.23ms；三项合计单次编号快照减少约 1ms。离线测试 681 项、`test:all` 685 项全部通过。

构建 `focus58`：

- UIA 控件句柄的登记、过期满 60 秒/硬上限 512 裁剪和查找移入 C#：新增 `UiaHandleEntry` 与静态句柄表，`PruneUiaHandles()` 按 `uiaSeq - 512` 保留最新 512 个句柄并最多每秒清理一次过期项，`RegisterUiaItems()` 在 C# 内分配递增 `iid`、保存元素引用和敏感标记，`FindUiaHandle()`/`RemoveUiaHandle()` 供 `invoke`/`setvalue` 使用。`Uia-Items` 不再在 PowerShell 里遍历 `$scan.items`、创建 `ArrayList`、逐条写 `$script:uiaEls` 或复制整张键表。
- 句柄编号规则、512 上限裁剪、60 秒 TTL 清理、`invoke` 失败后删除句柄以及敏感字段标记保持不变；`uia` RPC 返回的 `iid` 与 JSON 字段不变。
- 本机 Windows PowerShell 5.1 稳态（句柄数达到 512 上限）同进程交替实测：旧版 PowerShell 裁剪一次约 0.96ms，C# `PruneUiaHandles` 约 0.10ms；4 条目登记约 0.04ms → 0.008ms；`Uia-Items` 含扫描中位约 15.02ms → 13.67ms，单次少约 1.35ms。句柄注册/查找/删除与超过 512 后旧编号淘汰均已验证。离线测试 680 项、`test:all` 684 项全部通过。

构建 `focus57`：

- 快照准备阶段的前台窗口信息和显示器列表移入 C#：新增 `ForegroundInfo` 与 `GetForegroundInfo(string defaultBrowser)`，在 C# 内一次性读取前台句柄、标题、类名、PID、进程路径、输入桌面、窗口矩形和 DPI，返回字段名、顺序和类型与原对象一致。`Get-ForegroundInfo` 保留默认浏览器 TTL 逻辑，但缓存有效时在脚本内联判断，不再每次调用 `Get-DefaultBrowserExe`。新增 `MonitorInfo`/`MonitorRect` 与 `MonitorList()`，`Get-MonitorList` 保留一行转发，`Resolve-MonitorSpec` 直接调用 `[OSK]::MonitorList()`。
- `snap`/`warm` 热路径直接调用 `[OSK]::ItemSignature(...)`，不再经过 `Get-ItemsSignature` 包装；包装函数保留兼容。多显示器、安全桌面、默认浏览器和各返回字段语义不变。
- 本机 Windows PowerShell 5.1 同进程交替实测：`Get-ForegroundInfo` 约 1.63ms → 0.75ms，`Resolve-MonitorSpec auto` 约 1.58ms → 0.85ms，`Get-MonitorList` 约 0.60ms → 0.31ms，3 条目签名包装调用约 0.38ms → 0.04ms；一次编号快照的准备阶段合计少约 1.9–2.0ms。真实驱动 `snap(numbers:true)` 返回的 foreground/monitor 字段与原实现一致，传入 `prevItems` 后编号保持 `1:最小化|2:恢复|3:关闭`，`settleSample` 正常。离线测试 679 项、`test:all` 683 项全部通过。

构建 `focus56`：

- `Assign-StableIds` 的匹配与编号循环从 Windows PowerShell 5.1 移入 C# `OSK.AssignStableIds`：当前条目直接读 `NumberedOutItem`，请求里经 JSON 反序列化的 `prevItems`（`PSObject`/`PSCustomObject`）通过 `PSObject.Properties` 读取，同时兼容字典和单个对象参数。为此 `win-host.ps1` 的 C# 编译引用增加 `System.Core` 与 Windows PowerShell 自带的 `System.Management.Automation`。
- 保留原有全部编号语义：中心坐标仍是 `x + w/2`、`y + h/2` 的 double；匹配键为 `小写名|role|round(cx/8)|round(cy/8)`；同一匹配键优先最早未占用项，否则取同名同角色且 L1 中心距离 ≤32 的最近项；`id` 仅在 1–60 内有效、已占用 id 跳过、剩余项按最低空闲 id 顺序补齐、`prev` 为空时顺序编号。`snap` 与 `warm` 热路径直接调用 `[OSK]::AssignStableIds`，PowerShell 的 `Assign-StableIds` 保留一行转发供现有调用方兼容。
- 本机 Windows PowerShell 5.1 实测 30 条目稳定编号（带 JSON `prevItems`）：旧 PowerShell 实现约 1.10ms/次，C# 路径含调用与数组包装约 0.35ms/次（纯 C# 约 0.17ms）；4 条目含包装约 0.06ms/次。200 组随机输入（空 `prev`、重复/同名项、负坐标、`id` 为 0/越界/重复、`PSObject` `prev`）新旧编号逐项一致；真实驱动连续编号快照在传入 `prevItems` 后保持 `1:最小化|2:恢复|3:关闭` 不变。离线测试 678 项、`test:all` 682 项全部通过。

构建 `focus55`：

- 编号快照的逐条预筛、`PointVisibleFromWindow` 可见性检查和多窗口归属标记从 `Get-NumberedItems` 的 PowerShell 循环移入 C# `OSK.FilterVisibleItems`：单窗口且句柄非零时仍按空名/超长名、宽高小于 8、面积超过画面 80%、中心越界过滤，中心半宽取整保持银行家舍入；可见性中心仍按 `x + w/2`、`y + h/2` 取整，查询失败按不可见跳过；多窗口仍逐窗口写 `SetTargetWindow`，顺序和重扫条件不变。PowerShell 只负责把返回列表 `AddRange` 到 `$raw`。
- `Get-ItemsSignature` 的字符串拼接和 UTF-8 SHA1 从 PowerShell 移入 C# `OSK.ItemSignature`，沿用同一条目格式（`id|name小写|role|x,y,w,h|focused/invoke/settable/sensitive|automationId;`）、小写十六进制输出和异常时返回 `err:<guid>` 的回退；C# 侧复用静态 SHA1 实例，PowerShell 侧的 `$script:sigSha` 和 `$sb` 循环删除。
- 本机 Windows PowerShell 5.1 实测：4 条目单窗口预筛加可见性循环约 0.56ms/次，C# 版本约 0.05ms/次；30 条目签名旧 PowerShell 约 0.36ms/次，C# 约 0.03ms/次。200 组随机条目签名与旧实现逐字一致，真实前台窗口的过滤结果、可见性与多窗口归属和旧循环一致；真实驱动编号快照字段不变。离线测试 677 项、`test:all` 681 项全部通过。

构建 `focus54`：

- 编号快照的候选过滤、名称加位置去重、`maxItems` 截断和 16 字段输出对象组装从 Windows PowerShell 5.1 循环移入 C# `OSK.BuildNumberedItems`，返回 `NumberedOutItem` 列表；单窗口预筛标记、空名/超长名/过小/超过画面 80%/中心越界过滤、重复项优先保留 `invoke` 的替换顺序、`automationId` 空值转空串以及 `window` 缺省回退语义均保持不变。多窗口归属改由 `UiaOutItem` 私有字段配合 `SetTargetWindow`/`TargetWindowOr` 保存，不再用 PowerShell `Add-Member` 给每个控件附加属性，也不改变 `uia` RPC 的 JSON 字段。
- 合成 30 个条目循环：旧 PowerShell 过滤、去重、对象组装约 2.314ms/次，C# 实现约 0.055ms/次，约少 2.26ms；300 组随机输入（空名、超长名、负坐标、奇偶宽高、重复项、多窗口归属、`maxItems` 边界）的新旧输出 JSON 逐字一致。真实驱动编号快照返回条目字段不变；前台豆包窗口 25 次 wall 中位约 22.89ms（`uia` 14ms、`render` 3ms，受前台动画影响会有波动）。离线测试 676 项、`test:all` 680 项全部通过。

构建 `focus53`：

- `Uia-Items` 的 COM 句柄过期清理不再每次扫描都遍历整张 `$script:uiaEls` 键快照：保留 512 上限检查，60 秒过期扫描改为最多每秒执行一次（用 `$script:uiaCleanupAt` 记录上次扫描时间）；句柄保留窗口仍以 60 秒为界、最多多留不到 1 秒，超过 512 上限时仍当次立即裁剪。
- Windows PowerShell 5.1 对 100 个句柄循环 500 次：每轮全量过期扫描约 0.287ms，改为按秒跳过清理分支约 0.041ms，单次 UIA 扫描少约 0.25ms 固定开销。离线测试 675 项、`test:all` 679 项全部通过。

构建 `focus52`：

- 主机主循环返回响应时，如果 `result.jpeg` 是超过 2048 字符的大段 base64 字符串，先临时替换为占位符 `__OSK_JPEG__` 再做 `ConvertTo-Json -Depth 8 -Compress`，序列化完成后恢复原属性并用 `String.Replace` 拼回原文；base64 字符集不含下划线，占位符不会碰撞也不需要额外的 JSON 转义，异常时通过 `finally` 恢复原值。这样避免 `ConvertTo-Json` 逐字符扫描几十 KB 的 base64，所有带大 `jpeg` 字段的 `snap`/`zoom` 响应都受益。
- 本机 Windows PowerShell 5.1 构造同结构响应（104,800 字符 base64 JPEG）40 次：完整 `ConvertTo-Json` 中位约 1.15ms（平均 2.12ms），占位符方式中位约 0.43ms（平均 0.84ms）；真实驱动返回的 `jpeg` 仍可正常解码为 JPEG（`ff d8` 开头）。离线测试 675 项、`test:all` 679 项全部通过。

构建 `focus51`：

- `SnapJpegRect` 和 `ZoomJpeg` 的缩小路径改为直接从 DXGI staging 纹理做面积平均下采样，写入复用缩放缓冲区后编码 JPEG，不再先把整屏 BGRA 转成 24 位 DIB 再缩放；新增 `BoxScaleBgra24`（`#if UNSAFE`，非 UNSAFE 构建、DXGI 不可用或矩形不在主屏时返回 `false`，回退原来的 `CaptureSync` + `MakeScaled`），采样区间和输出像素与 DIB 路径一致，`SnapJpegMarked` 的编号绘制路径保持不变。
- 本机 2880×1920 实测（同进程交替开关直接路径，各 25 次）：`SnapJpegRect` 中位约 11.28ms → 8.74ms（平均 11.38 → 7.93ms），`ZoomJpeg(200,200,1600,1200,1024,88)` 中位约 9.61ms → 7.49ms；真实驱动普通 `snap(maxEdge:1024, quality:68, numbers:false)` 25 次 wall 中位约 15.73ms → 15.21ms（IPC 与控制开销占比较大，收益主要在主机侧），编号快照路径不变（中位 28.61ms、UIA 17ms、render 3ms）。离线测试 674 项、`test:all` 678 项全部通过。

构建 `focus50`：

- `Assign-StableIds` 改用类型化数组和头尾索引链保存上一轮条目，去掉每次快照都要创建的 `ArrayList`、`PSCustomObject` 和逐桶数组列表，并补上空上一轮列表时的直接编号快路径；匹配键、距离阈值和编号分配顺序保持不变。同时把 `Uia-Items`、`Get-NumberedItems`、`Get-MonitorList` 里频繁创建的 `ArrayList` 改为直接构造，`Get-ItemsSignature` 的 `StringBuilder` 同样处理，减少 Windows PowerShell 5.1 中 `New-Object` 的固定开销。
- Chromium/Electron 窗口（`Chrome_WidgetWin`、`Chrome_RenderWidgetHost`、`Electron`）的 `pane`/`window` 父节点改用包含 `HelpText` 的缓存子节点请求，未命名子控件直接读缓存名称，不再逐个调用 live `HelpText`；原生桌面、任务栏及其他父节点仍用不含 `HelpText` 的轻量缓存请求和原有 live 回退，旧提供程序清空缓存时仍走 `-NoCache` 兜底。补充对应回归断言。
- 本机前台 Doubao 窗口（14 节点小树）实测：本轮修改前 PowerShell 侧 `Get-NumberedItems` 中位约 20.57ms、`Assign-StableIds` 中位约 2.24ms，修改后分别约 16.33ms、0.55ms，单次编号快照的 UIA 准备少约 5.9ms；真实驱动 `snap(..., numbers:true)` 20 次 wall 中位 28.59ms、host `timings.uia` 中位 16ms、`render` 中位 3ms。离线测试 674 项、`test:all` 678 项全部通过。

构建 `focus49`：

- `DxgiGrabber.TryRefresh` 和 `DibFrame.Refresh` 增加 `out bool reused` 重载，明确告诉调用方这次是否直接复用了上次拷好的 DIB（桌面没有新帧且目标缓冲区、截取矩形都未变）。`SettleSample` 命中这条路径时直接返回上一次的采样哈希，只刷新采样时间和可采纳标记，不再重复跑 153k 个采样点的 FNV 哈希循环；目标帧重建、刷新异常或任何会修改帧像素的路径都会让缓存失效（画编号等写入仍通过 `ForgetCopied` 让下一次刷新重新拷贝并重算）。
- 本机 2880×1920 全屏连续 100 次 `SettleSample`：98 次命中无新帧复用，平均约 0.044ms、中位约 0.034ms；`focus48` 同路径约 1.2–1.4ms，单次无新帧采样少约 1.2ms 的固定开销，真正收到新桌面帧时仍按原逻辑重算哈希。补充 `reused` 传参与哈希缓存相关的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus48`：

- DXGI staging 纹理到 24 位 DIB 的像素转换改为按行带分块并行：面积达到 262144 像素且高度至少 64 行时，最多拆成 8 个行带交给 `Parallel.For`，每个线程只读映射后的 staging 内存并写入互不重叠的目标行；小裁剪区域仍走原来的单线程循环，避免并行调度开销反而拖慢短截图。`#else` 的托管回退实现保持不变，像素转换公式和尾部列处理与原实现一致。
- 本机 2880×1920 全屏连续 100 次 `SettleSample` 实测：串行版本收到真正新桌面帧时平均约 12.65ms（25 次新帧），并行版本平均约 9.28ms（13 次新帧），新帧路径少约 3.4ms；无新帧命中 DXGI 复用的样本平均约 1.2–1.4ms。补充并行阈值、行带调用和转换循环的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus47`：

- DXGI 抓取的虚表函数委托按函数指针缓存到 `VtCache<T>`，不再每次抓取通过 `Marshal.GetDelegateForFunctionPointer` 重新创建 `AcquireNextFrame`、`ReleaseFrame`、`Map`、`Unmap`、`CopyResource` 等委托对象；调用点仍保持 `Fn<T>(obj, slot)` 的写法，所有访问都在 `dxSync` 锁内。
- JPEG 编码改为复用同一个 `MemoryStream`（每次 `SetLength(0)`，按需扩容），不再每张快照新建一个约 87KB、刚好越过 LOH 阈值的流对象，避免渲染路径反复产生大对象并触发额外的 GC。`SnapJpegRect`、`ZoomJpeg`、`SnapPendingJpeg`、`SnapJpegMarked` 都走同一复用流，调用前已完成编码并拷出/转成 base64，不会串数据。
- 本机验证 `SnapJpegRect` 30 次中位约 17.3ms（其中无新帧命中 DXGI 复用的样本约 7.3ms），`ZoomJpeg` 返回的 800×600 JPEG 可正常解码；补充虚表委托缓存和 JPEG 流复用的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus46`：

- DXGI 桌面复制连续两次拿到同一帧时（`AcquireNextFrame` 返回 `WAIT_TIMEOUT`，表示桌面没有新画面），如果目标还是同一个只读抓取缓冲区、截取矩形也没变，就直接复用上次已经拷好的 DIB，不再 `Map` 整个 staging 纹理并重新拷贝转换 16MB 像素。窗口、尺寸或桌面帧序号变化时照常拷贝；仅允许 `SnapJpegRect`、`ZoomJpeg`、`SaveCapturePng`、`SettleSample`、`SnapStart` 这些只读路径使用这个捷径，`SnapJpegMarked` 和需要对抓取帧直接画编号的路径会强制重新抓取，并在 `DibFrame.CopyFrom`、BitBlt 回退和 `Dispose` 时清除缓存记录，避免把画过编号或覆写过的缓冲区当新画面复用。
- 本机 2880×1920 全屏 30 次 `SettleSample` 中位约 1.26ms：其中 21 次命中无新帧捷径，平均约 1.41ms；5 次真正收到新桌面帧，平均约 9.75ms，命中捷径时采样哈希与上一帧一致。普通 `SnapJpegRect` 在新帧路径约 17ms，命中无新帧捷径的样本约 8.2ms。补充无新帧跳过、只读路径标记、画编号失效和刷新参数相关的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus45`：

- 普通截图（`SnapJpegRect`）、放大裁剪（`ZoomJpeg`）、OCR 截图保存（`SaveCapturePng`）和编号兜底截图（`SnapJpegMarked`）改用同步复用的抓取帧 `CaptureSync`：同一尺寸重复截图只调用 `Refresh` 重新抓取，不再每次都新建并释放整屏 DIB 缓冲区（2880×1920 约 16MB）。主机 RPC 串行执行，这块缓存与后台快照线程的 `snapBuf`、`preScaleBuf` 分开，不互相覆盖；尺寸变化时自动释放重建。本机 2880×1920 → 1024×683 的 `SnapJpegRect(..., 1024, 68)` 连续 30 次中位约 23.2ms → 16.5ms。
- 补充同步抓取帧复用及调用点的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus44`：

- `SettleSample` 的采样哈希在 `#if UNSAFE` 下改为直接从 DIB 指针读取网格采样点，不再先把 320 条整行（约 2.7MB）逐行 `Marshal.Copy` 到托管缓冲；`#else` 保留原来的托管路径。用当前捕获帧校验，新路径与旧算法的采样哈希完全一致（`OldSettleHash` 对比结果相同）。
- 本机 2880×1920 全屏实测：改动前 `SettleSample` 中位约 10.1ms、裸 `DibFrame.Refresh` 约 7.3ms；改动后 `SettleSample` 中位约 7.2ms（机器空闲时约 4.8ms，与裸 `Refresh` 的 5.0ms 基本持平），哈希采样本身的额外开销基本消失。
- 补充 `SettleSample` 指针路径与托管回退路径的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus43`：

- UIA 扫描里，按钮、复选框、单选框、编辑框、超链接、图片、进度条、滚动条、分隔条这类叶子角色改用 `TreeWalker.ControlViewWalker` 逐个取子节点，不再为每个节点单独发一次整批 `CachedChildren` 请求；容器角色和 Chromium 小树仍走原来的缓存子节点捷径。子节点仍然完整遍历，不会丢控件。
- 本机直接调用 `ScanUia(hwnd, 300, 40, 1000, true)` 的 31 次中位数：Arke 约 15.3ms → 11.2ms，桌面约 50.4ms → 45.1ms，豆包约 17.1ms → 15.2ms，任务栏约 50.7ms → 52.3ms（在波动范围内）。四个窗口的条目数、名称、坐标和 `invoke` / `settable` / `sensitive` / `automationId` 摘要与改动前一致。
- 补充叶子角色走 ControlView 遍历的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus42`：

- 后台抓取线程里哈希和缩略图预缩放改为并发执行：`SnapStart` 与 `SnapAdoptSample` 先用 `Task.Run` 启动预缩放，同时继续计算哈希，最后等待预缩放完成后才发布帧；原来两者串行，预缩放和哈希各约 3ms，现在并行可少等一轮。
- `BoxScale24` 的 `#if UNSAFE` 路径不再按分块把源行 `Marshal.Copy` 到托管缓冲，而是直接从 DIB 指针读取像素做面积平均，`#else` 保留原来的托管回退实现。本机 2880×1920 → 1024×683 的 `PreScaleInto` 中位数约 9.15ms → 2.84ms；合成帧（127×33、64×40、13×7）输出 SHA-256 与旧实现逐字节一致。`ComputeHashes` 的指针化试验因没有可测收益已回退为原来复用线程缓冲的实现。
- 补充并发预缩放和指针缩放路径的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus41`：

- UIA 缓存请求不再为每个节点预取 `HelpText`，只在控件 `Name` 为空时按需实时读取 `child.Current.HelpText` 作为回退显示名。桌面和任务栏的 UIA 提供程序缓存 `HelpText` 开销很高；本机同进程 `ScanUia(hwnd, 300, 40, 1000, true)` 实测中位数：桌面约 84.6ms → 55.1ms，任务栏约 59.1ms → 49.1ms，Arke 约 17.6ms → 15.9ms，豆包约 15.9ms → 15.8ms。四个窗口修改前后的条目数、名称、坐标、`invoke` / `settable` / `sensitive` / `automationId` 摘要一致；缓存扫描与关闭缓存扫描的结果摘要也一致。
- 补充缓存请求不含 `HelpTextProperty`、缓存路径回退为实时读取 `HelpText` 的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus40`：

- 快照默认抓取路径（`SnapStart`）也把缩略图缩放提前到后台抓取线程：抓取与哈希完成后，线程在 UIA 扫描进行期间直接按 `maxEdge` 预缩放到专用预缩放缓冲区，`SnapPendingJpeg` 只需要画编号、编码 JPEG 和拼响应。此前只有复用 settle 样本的路径会预缩放，普通 `snap` 在 UIA 扫描结束后才做 `BoxScale24`；本机全屏 2880×1920 → 1024×683 编号快照实测中位总耗时约 33.7ms → 28.1ms，其中 `render` 阶段约 9ms → 3ms（机器负载有波动，仅作本机观察）。
- 预缩放结果放进独立的 `preScaleBuf`，不再与同步路径的 `scaleDstBuf` 共用；这样超时后的回退渲染不会和迟到的后台缩放线程同时写同一块缓冲区。`SnapStart` 增加可选 `maxEdge` 参数，`warm` 路径不传时维持原行为。补充预缩放线程、缓冲区和调用参数的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus39`：

- UIA 条目的显示名归一化、敏感字段识别与脱敏、坐标取整和结果字段组装全部移入 C# `ScanUia`：直接返回 `UiaOutItem` 列表，PowerShell 的 `Uia-Items` 只登记可操作控件的 COM 句柄、补 `iid` 并收集结果。此前独立测量 PowerShell 格式化环节在 4 条（豆包）约 1.4ms、36–40 条（桌面/Arke）约 3.4–4.2ms，这部分不再经过 PowerShell 解释器逐字段处理；`uia` RPC 返回的字段、`invoke` / `settable` / `sensitive` / `automationId` 语义以及敏感字段脱敏结果保持不变。
- 敏感字段正则统一放在 C# `OSK.IsSensitiveField`，PowerShell 的 `Test-SensitiveField` 改为转发调用，供 UIA 条目和焦点字段报告共用一份规则，避免两处正则漂移。补充 C# 格式化、脱敏字段和 PowerShell 句柄登记相关的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus38`：

- UIA Pattern 能力探测改用 `TryGetCachedPattern` / `TryGetCurrentPattern`：元素没有对应 Pattern 时直接返回 `false`，不再靠 `GetCachedPattern` 抛异常再捕获。没有 `InvokePattern` 的按钮和面板条目较多的窗口（如 Arke、任务栏）每次扫描少掉一批异常开销；支持哪些 Pattern 及 `invoke` / `setvalue` 的判定结果不变。
- 补充 Pattern 探测实现的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus37`：

- 把 UIA 条目的 `InvokePattern` / `ValuePattern` 能力探测移入 C# `ScanUia`：遍历元素时直接按角色和是否可编辑调用 `GetCachedPattern` 或 `GetCurrentPattern` 并记录 `canInvoke` / `canSet`，PowerShell 侧只读取字段并继续对敏感输入框屏蔽 `settable`，减少逐条跨层方法调用和角色正则匹配；`invoke` / `setvalue` 自身的执行逻辑不变。
- `Get-NumberedItems` 单窗口路径不再在候选阶段重复做预筛已经完成的名称长度、尺寸、面积和包围盒检查；多窗口交错路径仍保留完整过滤。补充 C# Pattern 探测、敏感字段屏蔽、名称复用和单窗口预筛复用的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus36`：

- 快照编号列表的 UIA 扫描改为按目标条数取初始上限：`Get-NumberedItems` 默认扫描 `min(64, max(12, maxItems + 10))` 条，当前 30 条编号快照首批只扫 40 条，避免为了填充可能被过滤的候选而总是遍历 64 个控件；若首轮命中上限且过滤后的结果不足 `maxItems`，再自动按原上限 64 重扫一次，返回结果与原逻辑保持一致。`uia` RPC 的 `maxItems` 语义未变。
- 实测同机桌面窗口 UIA 扫描：`maxItems=64` 时中位约 80ms，`maxItems=40` 约 58ms，`maxItems=30` 约 48ms；桌面编号快照此前 UIA 阶段约 83ms（其中多扫了 34 个未进入前 30 条的列表项），本次先扫 40 条即可填满 30 条编号。补充初始上限计算、命中上限标记与不足时回退重扫的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus35`：

- UIA 缓存子节点从仅 Chromium/Electron 扩展到所有带缓存扫描的窗口：按节点角色决定取子方式，`pane`、`button`、`image`、`text` 等小容器走 `GetUpdatedCache(Children)` + `CachedChildren`，`list`、`tree`、`table`、`document`、`datagrid`、`listitem`、`treeitem`、`dataitem`、`menu`、`menubar`、`toolbar` 仍逐个走带节点数、条目数和时间预算的 walker；Chromium/Electron 保持原来的整棵缓存子节点路径。角色未知或缓存读取失败时回退 walker / `Current`，枚举顺序和 `maxItems`、`maxNodes`、`budgetMs`、深度限制不变。
- 同机实测任务栏 `Shell_TrayWnd`（29 节点/25 条目）C# `ScanUia` 热态约 36–43ms（修改前约 55–68ms），Arke 窗口（65 节点/64 条目）约 19–25ms，豆包窗口约 8.5–9.5ms，桌面（64 条目，`list` 仍走 walker）约 65–89ms；各窗口条目数与 `-NoCache` 一致。任务栏前台编号快照中位约 57ms（修改前约 78ms）。补充角色筛选、缓存子节点开关和 `NoCache` 回退相关的回归断言，离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus34`：

- DXGI staging 像素转换增加 `/unsafe` 指针路径（`#if UNSAFE`）：直接在映射缓冲和 DIB 之间按 4 像素打包写入，省去逐行 `Marshal.Copy` 与托管缓冲中转；`powershell-type-cache.ps1` 的 `-Unsafe` 通过 CodeDom 编译 `/unsafe /define:UNSAFE` 的缓存 DLL，编译失败时自动回退到原托管打包分支，其他 helper 不受影响。
- 合成缓冲 2880×1920 转换从约 10.8ms 降到 3.9ms，`SettleSample` 整屏热态从约 9ms 降到 4.4–7.3ms，800×600 裁剪约 1ms；800×600、801/802/803×600、65×67 等尺寸与 GDI 抓取结果一致（SHA-256 校验）。离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus33`：

- Chromium/Electron 窗口的 UIA 扫描改用 `GetUpdatedCache(Children)` + `CachedChildren` 一次取回直接子节点，减少逐节点的 `GetFirstChild` / `GetNextSibling` 跨进程调用；原生列表、树等窗口继续走带 `maxNodes` 和预算限制的 BFS walker，避免一次拉取大列表。
- 缓存读取失败时仍置 `cacheAvailable = false` 并回退到实时 walker / `Current` 读取；新增缓存子节点路径及回退逻辑的回归断言。实测豆包窗口（14 节点）C# `ScanUia` 热态约 12–17ms（原 walker 路径约 19–26ms），UIA RPC 热态中位约 19.5ms。离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus32`：

- DXGI 抓屏的 BGRA→24bpp 像素转换改为按行读入托管 int 缓冲，每 4 个像素打包成 3 个 32 位字写入 DIB，宽度不是 4 的倍数时单独处理尾像素。2880×1920、800×600、801/802/803×600、65×67 等尺寸下与 GDI 抓取结果逐字节 SHA-256 一致。
- `SettleSample` 整屏热态从 14–16ms 降到约 9ms，800×600 裁剪约 1–2ms；抓屏线程占用下降后，桌面 30 控件快照实测中位约 106ms。新增打包转换与尾像素路径的源码级回归断言。离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus31`：

- DXGI 抓屏从仅支持主屏完整矩形扩展到主屏内任意裁剪区域：duplication 和 staging 仍按主屏物理尺寸创建，按请求区域的偏移从映射后的 staging 行缓冲直接裁剪输出 24bpp DIB；跨出主屏、包含负坐标或小于 64px 的裁剪仍走 GDI BitBlt。800×600 裁剪区域实测与 GDI 输出 SHA-256 完全一致，热态捕获从约 15ms 降到 2ms。
- 补充 DXGI 裁剪范围判断、主屏分辨率变化重建与偏移拷贝的源码级回归断言。离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus30`：

- UIA 控件树遍历整体移入 `win-host.ps1` 的 C# 侧（`[OSK]::ScanUia`）：用 `CacheRequest` 批量读取属性，缓存不可用时退回实时读取；保留深度、节点数、元素数与时间预算，空缓存结果自动 `-NoCache` 重扫，角色归一化和 display-name 过滤也在 C# 完成，PowerShell 只负责敏感字段脱敏、句柄缓存与结果格式化。
- 主屏整屏抓取新增 DXGI Desktop Duplication 加速（`DxgiGrabber`），仅在目标为主屏完整物理矩形时启用；跳过 `LastPresentTime == 0` 的指针帧并保留上次有效的 staging 画面，分辨率或主屏变化时重建 duplication，访问丢失、映射失败或任何异常都会自动回退 GDI BitBlt。`DXGI_OUTPUT_DESC` 改用原始 96 字节缓冲按偏移读取，规避嵌套类型中 `ByValTStr` 封送导致字段全零、无法匹配输出显示器的问题。
- 实测 `SettleSample` 热态从 57–68ms 降到 14–16ms；豆包窗口前台（3 个控件）快照中位 59ms（`uia` 22–37ms、`hash` 0–1ms），桌面 30 个控件时中位 138ms，DXGI 使 `hash` 阶段降到 0–1ms，剩余耗时主要在 UIA。新增 C# UIA walker、DXGI 回退/指针帧/描述符读取的源码级回归断言。离线测试 673 项、`test:all` 677 项全部通过。

构建 `focus28`：

- UIA 元素角色按 `ControlType.Id` 缓存，不再对每个访问到的控件重复执行 `ProgrammaticName` 正则替换和小写转换。
- 单窗口编号扫描在调用 `PointVisibleFromWindow` 之前先按名称、尺寸和捕获区域粗筛，无名、过小或越界的控件不再触发逐点窗口命中测试；多窗口路径仍保持原有交错顺序。
- 新增对应的源码级回归断言。离线测试 671 项、`test:all` 675 项全部通过。

构建 `focus27`：

- `win-host.ps1` 将 `settleSample` 与 `snap` 的裁剪/显式显示器归一化合并到共享的 `Resolve-CaptureRequest`，两处始终计算同一捕获区域，避免后续规则漂移。
- 快照哈希复用每线程的行缓冲与 48×27 网格临时数组，不再每次快照重新分配；预缩放 worker 在调用共享缩放缓冲前检查 `snapGen`，已被超时清理作废的旧任务会跳过预缩放。离线测试 670 项、`test:all` 674 项全部通过。

构建 `focus26`：

- 绝对路径与 UNC 路径的 `open` 审批后不再套用截图观察的 8 秒 TTL；审批面板停留超过 8 秒仍可正常打开，其他坐标类动作的观察过期规则保持不变。
- `win-host.ps1` 复用 `settleSample` 画面时校验前台窗口身份（句柄、PID、窗口类、矩形与 DPI）仍与采样时一致，避免切窗后把旧截图和新窗口控件拼在一起；并补充对应回归测试。离线测试 669 项、`test:all` 673 项全部通过。

构建 `focus25`：

- 内置 WebSocket 解析器在读取负载前等待完整帧长度，修复 focus24 清理掩码逻辑时误删长度检查导致跨 TCP 分片帧被截断、后续帧边界错位的问题。
- 浏览器按键守卫状态在守卫记录缺失（页面跳转、刷新或定时清理）时返回空状态，按 `ambiguousInput` 处理而不是当作已验证通过。
- 审批后观察复核沿用批次的标题变化策略；同一批次前一步 `type` 修改窗口标题后，已经批准的后续步骤不再被误判为 `StaleObservation`。
- `hedgedStream()` 在备用线路同步打开失败时记录失败并继续尝试下一个备用线路；全部备用线路都失败时继续等待主线路，不再中止主线路或放弃回退。
- `appPolicies` 归一化使用无原型对象，`__proto__` 等键不再被静默丢弃。
- 记忆上下文裁剪会永久记住初始截图已移出窗口，后续轮次不会重新挂回；摘要后二次裁剪会同步刷新“保留轮数”提示文字。

构建 `focus24`：

- 审批面板关闭后重新核对完整窗口身份（句柄、进程、窗口类、标题、可执行文件、位置尺寸与 DPI）、观察状态与 TTL，并比较审批前后的焦点控件；同一句柄被复用、窗口移动、焦点换字段或观察过期都会拒绝执行。
- OS 输入复检与分块输入检查在缺少前台/焦点窗口句柄时按敏感输入拒绝；借用模式只允许切换到已绑定的目标窗口，没有目标窗口时不再放行窗口切换。
- 浏览器 `pressShortcut` 要求页面按键守卫安装成功并返回匹配的守卫 ID，否则不发送按键；按键后守卫状态缺失或格式异常按 `ambiguousInput` 处理，不再回退到 OS 键盘通道。
- 策略评估访问内置程序别名表时改用自有属性检查，`constructor`、`toString`、`__proto__` 等原型链名称不再让 `evaluatePolicy()` 抛异常。
- `win-host.ps1` 的 `MarkStart()` 检查线程池入队结果；入队失败时立即标记完成并唤醒等待者，不再让 `MarkFinish()` 空等 8 秒。
- 记忆窗口因预算裁剪少于配置的轮数时，同步移除 `groups` 中已被裁掉的旧轮次，避免这些轮次下轮重新进入窗口。
- 内置 WebSocket 解析器拒绝服务端掩码帧、没有起始帧的续帧以及分片尚未结束时的数据帧，正常分片消息仍可正常拼装。
- OS 输入结束后记录 `guard.focusBefore` 中的最终焦点控件与窗口；最终焦点没有控件信息时不再回退到借用前的旧字段名称或坐标。

构建 `focus23`：

- OS 输入在 `withBorrow()` 内、第一块文本或首次按键发送前重新探测前台窗口与焦点控件：`guard.before()` 之后焦点若在审批、截图或借窗期间切入密码/敏感字段，会在任何输入发出前拒绝；同一窗口内焦点控件变化也会暂停。
- 浏览器 `typeRef` 改为单次页面任务内完成聚焦、最终敏感字段/焦点校验与替换/清空，不再先清空再单独发送 `Input.insertText`/Backspace；焦点被页面重定向到密码框时原字段也不会被清空。
- `typeActive` 保留现有光标与选区，在中间位置或选中文本时按预期插入/替换；页面侧 `execCommand` 失败的手动回退只处理文本输入并遵守 `maxlength`，不再对 number/date 等无选区 API 的控件盲目赋值。
- `pressShortcut` 在探测同一次页面任务中安装临时 `keydown` 捕获守卫：若焦点在实际按键派发前切到密码/其他控件，浏览器侧阻止该键事件并在之后拒绝，不再只依赖探测与 `Input.dispatchKeyEvent` 之间的窗口。
- `scripts/win-host.ps1` 的 `SnapStart` 检查 `ThreadPool.QueueUserWorkItem` 返回值；排队失败时恢复 `pWorkerBusy` 并通知等待方，避免后续截图永久报 “previous screen capture is still running”。
- `tinyWebSocket` 按 RFC 6455 拒绝超过 125 字节、未 FIN 或未知 opcode 的控制帧和保留 opcode，避免异常 ping/close/pong 缓冲或回显膨胀。
- `hedgedStream.open()` 在候选 `client.stream()`/`Symbol.asyncIterator` 同步抛错时立即中止候选信号并移除源 abort 监听，修复失败候选的监听泄漏。

构建 `focus22`：

- OS 分块输入 `guard.stays()` 现在同时复核前台窗口与焦点控件：同一窗口内焦点切换到密码/敏感字段、其他控件或无法探测时立即停止后续分块输入。
- `win-host.ps1` 默认浏览器读取改为 5 秒 TTL（未知结果 1 秒后重试），优先读取 http 关联并回落到 https；默认浏览器切换或首次读取失败后，URL 策略与实际打开程序及时保持一致。
- 浏览器 `typeActive` 将最终焦点/敏感字段检查与文本插入合并到同一次 `Runtime.evaluate`（页面侧 `execCommand('insertText')` + DOM 回退），消除检查与 `Input.insertText` 两次 CDP 调用间的焦点切换竞态；整次页面执行失败按 `ambiguousInput` 处理，避免重复输入。
- 模型流新增 `abortableRelay()`：直接流和 DSH 回退流都通过可取消竞速中继，取消时立即调用底层 `return()` 并退出中继；不响应 `signal` 的适配器不再阻塞中继清理。
- `win-host.ps1` 截图增加 `pWorkerBusy` 单工作线程保护：旧捕获卡住时拒绝继续排队新的全屏捕获线程，避免挂起线程与 DIB 缓冲累积。

构建 `focus21`：

- URL `open` 的应用策略改用真实默认浏览器：`win-host.ps1` 从注册表读取默认浏览器可执行文件并随前台信息返回，`policy.js` 仅在默认浏览器已知时按其匹配 `allowedApps`/`denyApps`；无法检测时对拒绝列表按 fail-closed 处理、对特定浏览器允许列表保持严格。`guard.js` 缓存最近的默认浏览器供跨窗口策略检查复用。
- `engine.js` 的敏感字段按键校验与 `guard.assertSensitiveInput()` 对齐：`Tab`/`Escape`/方向键等安全导航键不再被无条件拒绝，其他按键仍返回 `SENSITIVE_FIELD_REFUSED`。
- 模型流取消时主动关闭迭代器：`readReply()` 用可取消的 `next()` 竞速并在 `finally` 调用 `iterator.return()`；`hedgedStream()` 增加源信号中止竞速，即使适配器忽略 `signal` 也会退出并关闭所有已打开的候选流。
- `driver.pruneFrames()` 改为按帧基名成组保留最新 40 帧，PNG/JPEG 同步保留或删除，并清理指向缺失文件的 `jpegCache` 条目；`jpegFor()` 命中缓存前检查 JPEG 文件仍存在。
- `browser-cdp.js` 的 `tinyWebSocket` 增加 64 KiB 握手头上限和 64 MiB 分片累计上限，超限时中止连接。
- `fast-client.js` 的 SSE 解析增加 1 MiB 单行/缓冲上限，异常超长响应直接抛错而不是无界占用内存。

构建 `focus20`：

- 修正部分超出屏幕边界的控件坐标：`mapControls()` 直接使用真实中心点的网格坐标，不再用裁剪后矩形中点导致点击偏移。
- 浏览器 CDP 附加时，即使只有一个标题匹配候选也检查 `document.visibilityState`，拒绝隐藏/预渲染标签页；单候选测试桩缺少几何字段时仍兼容。`tinyWebSocket` 握手现在校验 `Sec-WebSocket-Accept`，避免把本地普通 HTTP 服务误认为 DevTools 端点。
- 通过浏览器 CDP 输入（`browserRef`/`browserText`/`typeActive`）之后，紧接的“发送/搜索”点击不再被转换成系统级 `press enter`，仍走浏览器点击；纯系统键盘输入保持原行为。
- `opensky_live` 输出 schema 补上 `stats` 字段（`frames/reused/requestImages/tokens/usageRounds`），与 `LiveRunner` 返回值一致。
- 移除 `afterMark()` 中依赖 `before.frame` 的不可达回退（mark 成功时 `before.frame` 恒为 null）；mark 丢失时直接标记未验证。
- `win-host.ps1`：`SnapWait()` 超时后缓存超时状态，`SnapPendingJpeg` 不再重复等待第二个 8 秒而拖过快照超时；`state` 请求的 `MarkStart` 流程用 `try/finally` 保证异常时也会调用 `MarkFinish()`。
- `ui.js`：`askPanel()` 增加 JS 侧 watchdog（面板超时 + 5 秒宽限），selftest 增加有界超时，避免 PowerShell 进程异常挂起。
- `driver.pruneFrames()` 按 `(timestamp, seq)` 数值元组倒序保留最新 40 帧，修复同毫秒超过 9 帧时字典序错乱。
- 清理重复/死代码：`policy.js` 删除未调用的 `matchValue()`，新增共享的 `isSensitiveFocusField()` 供工作流回放复用；`commands.js` 合并重复的文本长度校验；`index.js` 简化冗余三元表达式；`cost.js` 注释与 Enter/Space 在未知应用中显式 `effect:'none'` 的既有例外保持一致。
- 结构级项（静态 DIB 缓冲常驻、巨型模块拆分）不在此次做一次性重写，避免高风险回归。

构建 `focus19`：

- 代码审查问题集中修复：工作流锁新增异步等待路径（实时录制与工作流管理命令不再用 `Atomics.wait` 阻塞事件循环）；`driver.call()` 的 RPC `id`/`action` 字段不再被调用参数覆盖；`setup.js` 改用共享安装清单并安全清理临时目录；安装不再复制 `test/` 目录，升级时会清除旧版本遗留的 `test/` 目录（不影响 vendor 中的自定义文件）。
- 快照与标记采集的完成等待改用线程池 + `Monitor`，不再每次分配 `Thread`/`ManualResetEvent`；`SnapPendingClear` 递增采集代次，晚到线程不会在清理后继续发布 DIB；`SettleSample` 复用列偏移数组；JPEG 编码复用质量参数缓存并按缩放尺寸预估 `MemoryStream` 容量。
- 快照链路保留宿主已编码的 `jpegBase64`，fastStream 不再把 JPEG Base64→Buffer→Base64 往返编码；SSE 流式解析改为单次 `JSON.parse`；安全策略复用已归一化配置并缓存通配符正则与别名展开；`Assign-StableIds` 改为按精确键与名称/角色分桶匹配，保持原有编号与并列规则；UI Automation 句柄缓存增加 512 个上限，签名计算失败返回唯一错误标记，避免碰撞后错误复用旧控件。
- `driver.pruneFrames()` 直接按文件名顺序裁剪，去掉逐文件 `statSync`；`waitFor` 回退路径不在热轮询中复制已是 `Buffer` 的截图；工作流步骤改用 `structuredClone()`；`readJson()` 去掉多余的 `existsSync` 检查；清理死导入 `normalizeLabel` 与重复的 `powershellPath()` 实现。

构建 `focus18`：

- 编号标记绘制提取为共享的 `DrawNumbered` helper，`SnapPendingJpeg` 与 `SnapJpegMarked` 不再各维护一份循环；`BoxScale24` 复用列边界数组 `boxX0/boxX1`，去掉每次缩放时的临时 `int[]` 分配。

构建 `focus17`：

- `SettleSample` 预计算采样列偏移，去掉内层每个采样点的整数除法；`takeover.ps1` 仅在状态文件时间戳/长度变化时重新解析 JSON，同时保留每秒计时签名刷新；`approval.ps1` 倒计时只在显示秒数变化时更新文字。

构建 `focus16`：

- 像素对比 `DiffBmpRegion` 合并单线程/并行重复循环为 `DiffRows`，行缓冲改为线程本地复用，减少等待轮询时的 GC 分配；`Get-ItemsSignature` 复用 SHA1 实例并改用 `String.Replace`；Node 侧 fastStream 图片数据在已是 `Buffer` 时直接转 Base64，避免多余拷贝；快照帧仍保留私有副本，防止调用方复用缓冲区污染比较结果。takeover HUD 的字体、画刷、画笔和 StringFormat 改为进程内复用，重绘不再反复创建 GDI+ 对象，selftest 渲染结果保持字节一致。`Get-NumberedItems` 复用已归一化的控件名称，筛选阶段和输出阶段不再重复做正则空白折叠。

构建 `focus15`：

- `Assign-StableIds` 预计算上一轮条目的匹配键与中心点，去掉 O(n²) 匹配循环中的重复字符串格式化和小写转换，稳定编号结果不变；同时删除宿主中已无调用方的旧 C# helper（`CapturePrimary`、`SnapPendingReady`、`SnapPendingHash`、`SnapPendingExactHash`），减少维护面。

构建 `focus14`：

- 快照标记数组改为一次分配 `int[]` 并按索引填充，去掉 5 个 `List<int>` 和重复 `ToArray()` 拷贝，失败回退路径也复用同一组数组；行为不变，代码路径更短。

构建 `focus13`：

- 编号标记绘制缓存并复用 `Font`/`Pen`/`Brush`/`StringFormat`，避免每次快照重复创建 GDI+ 资源；JPEG 的 Base64 编码直接使用内存流缓冲区，去掉整帧数组拷贝。
- 清理已不再使用的 `StretchBlt` 声明，并保持 2.1.3 的 `focus12` 全部优化；热态编号快照仍约 63–79 ms，渲染阶段约 7 ms。

构建 `focus12`：

- 画面稳定采样 `settleSample` 改用可复用的 24bpp DIB 直接 `BitBlt` 整屏，再在 C# 内按固定网格采样计算哈希，替代 `StretchBlt` 缩小到 32bpp 的路径；首次分配后不再重建缓冲，热态由约 63–81 ms 降至约 52–68 ms。
- 快照视觉指纹的 48×27 网格数组改为单次分配并复用，减少每帧临时对象；编号徽章宽度按字号缓存，避免每次快照重复 `MeasureString`。
- `zoom` 在大区域缩小或 1:1 时复用 DIB 并行缩放路径，整屏缩小到 1024 宽实测约 49–50 ms；小区域放大仍保留高质量双三次插值。
- 实测（2880×1920）：热态编号快照约 57–89 ms（中位约 68 ms），`mark` 约 50–64 ms，`diffmark` 约 52–82 ms，`settleSample` 约 52–68 ms，`state` 约 29–33 ms（带标记约 62–70 ms）；离线测试、接管测试与冒烟测试全部通过。

## 2.1.2 改动

构建 `focus11`：

- 屏幕采集改为直接 `BitBlt` 到 24bpp DIB，快照、标记与差分共享捕获缓冲；画面稳定采样改用持久 32bpp DIB 并复用标记/差分缓冲，减少重复分配。
- 快照缩放改为分块拷贝 + 并行面积平均并复用源/目标缓冲区，拷贝与缩放在多个核心上并行完成，不再整帧拷贝，也不再每次分配大对象触发 GC 停顿；精确指纹改为并行分块混合，粗略网格指纹保持不变。
- 快照指纹在后台捕获线程内预计算，与前台 UIA 控件扫描并行；UIA 扫描增加时间预算（进程内首次扫描不限制以完成预热），慢速或卡死的第三方 UIA 提供程序不再长时间阻塞实时循环；启动时预热线程池，消除首次并行差分/缩放的冷启动。
- 聚焦字段属性优先通过 Win32 焦点窗口句柄直接获取，跳过全局跨进程 `FocusedElement` 查询，失败时自动回退；原始截图、录制 GIF 与 OCR 截图统一复用 DIB 捕获和并行缩放，去掉 `CopyFromScreen` 与 GDI+ 缩放路径；未缩放时直接复用捕获缓冲，不再额外拷贝。
- 实测（2880×1920）：热态单次编号快照约 60–90 ms（原约 300–400 ms），`mark` 约 50–70 ms，`diffmark` 约 63–97 ms，`settleSample` 约 63–81 ms，`state` 约 35–40 ms（带标记约 64–70 ms）；离线测试 595 项全部通过。

构建 `focus10`：

- 快照指纹计算合并为单次逐行遍历：精确指纹改用 `ulong[]` 缓冲批量混合，粗略 48×27 网格指纹直接复用同一行缓冲采样，屏幕像素不再被读取两遍，单次快照的哈希阶段更短；网格累加按单元格分开保存，任意尺寸（含高度小于 27 的小裁剪）结果与旧算法逐位一致。
- 屏幕标注覆盖层改为覆盖整个虚拟桌面（全部显示器），标签与方框按虚拟屏幕边界校正，标记落在副屏或负坐标显示器上也能正确显示（单屏时与之前一致）。

构建 `focus9`：

- 桌面控件扫描改用 UIA 缓存请求批量读取名称、类型、位置和可操作模式，减少跨进程逐个属性查询；缓存结果为空时自动退回实时读取。
- 聚焦字段的属性同样走缓存读取，缓存缺少类型或类名时回退实时读取；`GetUpdatedCache` 不可用或缓存几何为空时自动改用实时属性。
- 批量反思的“操作前画面”改为后台线程与焦点/控件扫描并行截取，不再串行等待截图；聚焦字段属性与 JPEG 编码器查找也改为一次读取或复用。
- 截图校验的精确指纹改为 64 位分块混合计算，替换逐字节/逐像素循环；`win-host.ps1` 的 `snap` 新增可选 `timings:true` 分段耗时输出（默认不返回，不影响调用方）。

构建 `focus8`：

- 实时模式每步不再重复拍取未被使用的对比基线，批量反思的整屏与目标区域对比合并为一次截图（每批约省 70–150 ms）。
- 截图校验改为一次内存扫描同时计算粗略与精确指纹，去掉逐像素 GDI+ 读取。

## 2.1.1 改动

- Windows 合并读取前台窗口、焦点与控件，扫描后复核窗口，避免切窗后沿用旧焦点。
- 优化画面稳定等待，精简长任务历史，记录模型请求图片数量。
- 安装时先暂存再替换，增加配置冲突检查和失败回退。

## 2.1.0 改动

- 实时引擎读完模型回复，再校验整轮调用。一轮中有无效调用时，其他调用也不执行；连续三轮返回纠错信息，第四轮仍无效则停止。空回复、截断、冲突的结束信号不再当作成功。
- 每张截图绑定当前窗口、控件编号和坐标范围。截图失效、窗口改变或动作中断时，跳过该轮余下调用，保留已执行调用的结果。多屏负坐标和网格最右、最下边界统一换算。
- 会话统一处理超时、取消和接管。排队任务取消不会中止占用桌面的任务；接管后旧模型回复不能再派发动作，也不会主动把焦点切回原窗口。
- 仅讨论项目或排查代码时，工具说明不再要求模型自动操作电脑。新增的 `live.log` 诊断记录保留动作名、计数、耗时和状态，排除任务原文、动作参数、模型思考和回答。旧日志不会因升级自动清除。DSH 会话、截图、工作流与诊断日志分别保存。

## 工具和工作流

| 工具 | 用法 |
| --- | --- |
| `opensky_command` | 固定命令，如 `list workflows`、`show numbers`、`scroll down`。不启动实时模型循环。未匹配返回 `matched:false`。 |
| `opensky_live` | 必填 `goal`。默认 120 秒、20 轮，可设 `maxSeconds`（5–120）和 `maxRounds`（1–20）。返回停止原因、执行记录和可用的末帧截图。 |

常用单步命令可以直接交给 `opensky_command`，无需启动视觉模型：

| 目的 | 中文 | 英文 |
| --- | --- | --- |
| 打开记事本 | 打开记事本 | `open notepad` |
| 调出计算器 | 打开计算器 | `open calc` |
| 返回记事本 | 返回记事本 | `resume notepad` |
| 打开开始菜单/桌面快捷方式 | 打开微信 | `open 微信`（需能解析到 `.lnk` 或内置 AUMID） |
| 按语义按快捷键 | — | `press save`、`press address bar`、`press 查找` |
| 查找并发编号控件 | 查找 保存 | `find 保存`（随后 `click N`） |
| 切到指定窗口 | — | `switch 微信`、`switch to Chrome` |
| 等待 | 等待 500 毫秒 | `wait 500ms`、`wait 2s` |
| 按控件名称点击 | 点击 保存 | `click 保存` |
| 列/查/学/忘快捷方式 | — | `shortcut list`、`shortcut resolve save`、`shortcut learn global 发票 ctrl+alt+i`、`shortcut forget save` |

语义快捷方式按应用自动提供：应用卡片会附加一行 `Shortcut intents: save=ctrl+s; ...`，内部模型可直接用 `press <意图>` 调用；`shortcut learn` 可把界面里扫描不到或冲突的按键绑定到自定义意图（`--not-text` / `--not-password` 可标记焦点限制）。用户覆盖和扫描结果分别保存在数据目录的 `shortcut-overrides.json` 与 `shortcut-registry.json`，旧会话缓存清理不会删除它们。启动快捷方式默认扫描当前用户/公共开始菜单、桌面与任务栏固定项；可用 `DSH_OPENSKY_START_MENU_DIRS`（分号分隔）覆盖扫描目录。

返回命令按窗口和进程核对，不保证恢复同一标签页。切回后先核对文档再输入。窗口不明确时请手动选择目标窗口。若截图保存或桌面驱动报错，先检查已完成的步骤，避免重复输入或提交。

每个内部 `desktop` 调用包含 1–8 个顶层步骤，或使用 `repeat`/`each` 本地组展开为最多 32 个受护栏校验的动作。网格坐标 0–1000 相对于当前截图。可用 `monitor` 选 `auto`、`primary`、`all` 或从 1 开始的屏幕序号。先用只读调用切换画面，再根据新截图定位。对指定窗口的点击和输入可带 `window` 限制（例如 `{"title":"记事本"}`）。窗口失去前台后应重新观察。

drag 拖动使用同一张截图上的绝对网格坐标：起点 `(x,y)`、终点 `(w,h)`，不是相对位移。

明确要求录制操作时，`opensky_live` 可传 `record:true` 和可选 `workflowName`。工作流会保存动作和必要的输入内容。通过 `opensky_command` 管理，例如：

```text
list workflows
name workflow <草稿名> search
set workflow search input 2 query
run workflow search with query=示例
```

步骤号须对应可变的输入步骤。回放会实际执行操作；界面布局变化时先检查目标窗口。工作流录制与 `record <秒>` 的主屏 GIF 录屏是两种功能。

## 响应速度与模型用量

默认直接使用均衡配置。动作后先在本机检查画面变化，再生成正式截图；等待期间可以取消。每轮保留最新两张不同的图片，最近四轮文字以外的历史逐步转为本地摘要。放大细节时保留全图作为坐标参照。默认不因首字慢而并行发起第二次模型请求；连接在输出前失败时仍可能重试。

| 需要 | 做法 |
| --- | --- |
| 降低图片用量 | 默认 `screenshot: "auto"` 会在画面与上一张已展示截图完全相同时自动省掉重复整屏图（同一窗口连续未变化时最多连省 3 次，结果会提示自动关键帧省略和 `1/3`…`3/3` 进度，第 4 次自动恢复附图；画面变化或传 `screenshot: "always"` 立即恢复）；也可以在每次 `desktop` 调用顶层传 `screenshot: "none"`，跳过本轮工具结果和下一轮历史里的整屏图（仍更新观察编号和控件列表）；需要强制看图时用 `screenshot: "always"`（只读 `get_state` / `list_windows` / `zoom` 直接复用当前帧不重截，改状态调用则跳过自动省图）。也可以继续在 `config.json` 的 `live` 下设置 `"keepImages": 1`（可选范围 1–10）；默认值 2 在相邻截图完全相同时只发送当前图。 |
| 小字看不清 | 先让模型放大目标区域；`zoom` 还可以用 `hwnd` 只读预览其他可见窗口（或窗口内局部），用 `rect` 预览精确屏幕矩形，不改当前网格也不抢焦点；仍看不清时可将 `live.snapMaxEdge` 从 900 调至 1200。 |
| 界面动画较慢 | 设置 `live.settleMs` 为 150 或 250，指定检查前的等待毫秒数。`0` 会跳过检测。 |
| 网关偶发长时间无响应 | 确认能接受额外模型费用再将 `live.hedgeMs` 从 0 调为 6000。仅对直连有效。 |
| 固定重复任务 | 优先明确说“执行本地命令 list workflows”等；已录好的工作流回放无需逐轮调用视觉模型。 |

实时结果显示新画面、复用次数和模型请求累计带图数（含历史图和放大图）。例如同一张图用于三次模型请求，累计计三张。`live.log` 的 `run-end` 中分别对应 `frames`、`reused` 和 `requestImages`。若模型接口提供用量，会显示已回报轮次的 Token 合计和覆盖比例，不包含外层对话或未回报的请求。`live.log` 中 `round-model` 为模型等待时间，`round-actions` 从动作调度开始计时，含执行和画面验证。

`waitFor stable` 优先使用轻量采样，失败时回退到普通截图。稳定只表示连续采样看起来相同，不能证明提交或保存成功。长文本任务会将工具调用参数计入历史预算。

图片数量、像素、文本字符数都不等于服务商的实际计费 token。降低历史图片数也可能减少前缀缓存命中。不同模型请以服务商的用量记录为准。

## 配置

默认数据目录为 `%USERPROFILE%\.dsh\plugin-data\dsh-opensky`，可用 `DSH_OPENSKY_DATA` 修改。配置文件是该目录下的 `config.json`。修改后重启 DSH。插件包内的 `config.example.json` 仅供参考，不会覆盖现有设置，可以直接作为起点，无需填写示例服务商或模型名。

**未指定时默认采用 `review: "matters"`，重要操作需要确认。** 升级前若显式设置了 `review: "never"` 或 `autoApprove: true`，仍按原设置执行。首次试用如果希望改动前先确认，可将以下字段合并到已有配置中：

```json
{
  "review": "all",
  "mode": "borrow",
  "hud": { "enabled": true, "escStops": true },
  "live": { "mode": "session" }
}
```

- `review`：`all` 确认改动类动作，`matters` 重点确认敏感操作，`hand` 更宽松。应用限制、密码框输入拦截和安全桌面限制独立于审批设置。
- `open` 打开盘符绝对路径或 UNC 共享路径时始终要求确认，包括快捷方式、文档和目录，即使设置了 `review: "never"`。应用名和 HTTP(S) 地址仍按原策略处理。
- `mode`：`borrow` 尽量在正常结束时归还光标和前台窗口，`local` 不自动恢复。两者都使用真实桌面，不能当作隔离沙箱。
- `live.mode`：`session` 优先用会话模型；`auto` 可结合 `slowRoutes` 与 `fallback` 选择视觉模型；`fixed` 需要设置 `live.provider` 和 `live.model`。若会话模型只接收文字，请配置 `live.fallback` 的 `provider` 和 `model`，使用 DSH 已声明支持图片的模型。
- `security`：`allowedApps`、`denyApps` 和 `appPolicies` 可限制操作的应用。`browser.enabled` 可关闭可选的浏览器调试通道；插件不会自动打开浏览器调试端口。
- `typeMode`：默认为 `auto`，`type` 目标为空且聚焦的 UIA 可写输入框时优先用 ValuePattern 后台填字，失败回退键盘；设为 `keyboard` 或 `off` 完全关闭后台填字。

环境变量需要在启动 DSH 的环境中设置。常用选项：

| 变量 | 用途 |
| --- | --- |
| `DSH_OPENSKY_TRANSPORT=dsh` | 强制使用 DSH 的模型流。默认优先尝试已配置的直连通道。 |
| `DSH_OPENSKY_REVIEW=matters` | 覆盖文件里的审批模式。 |
| `DSH_OPENSKY_TYPE_MODE=keyboard` | 关闭 `type` 的空字段后台 ValuePattern 填字，始终走键盘输入；默认 `auto`，也可设为 `off`。 |
| `DSH_OPENSKY_DYNAMIC_SHORTCUTS=0` | 关闭动态快捷方式扫描（UIA/MSAA/DOM）。 |
| `DSH_OPENSKY_SOM=0` | 关闭截图上的控件编号。 |
| `DSH_OPENSKY_CROP=full` | 关闭自动窗口裁剪，查看所选屏幕全图。 |
| `DSH_OPENSKY_CDP=0` | 关闭浏览器 DOM 通道，使用系统控件和截图。 |
| `DSH_OPENSKY_STEP_VERIFY=1` | 开启实时模式逐步画面校验，耗时会增加。 |
| `DSH_OPENSKY_HUD=0` | 关闭接管浮层和对应的全局停止热键。 |
| `DSH_OPENSKY_HOST=auto` | host 选择。默认 `auto`：Windows 上存在 `openskyd.exe` 时使用 Rust 原生 host（全部 RPC 动作），二进制缺失或非 Windows 自动回退 PowerShell。显式 `rust`/`native` 要求原生（缺失仍回退），显式 `powershell` 强制旧 PowerShell host。 |
| `DSH_OPENSKY_NATIVE_BIN=<路径>` | 指定自定义 `openskyd.exe` 路径；默认 `auto`/`rust`/`native` 时生效，显式 `powershell` 时不使用。 |

## 排查与验证

找不到插件时，先核对安装输出和 `DSH_PROFILE_DIR`，重启 DSH。若只有实时模式失败，检查视觉模型配置，再尝试 `DSH_OPENSKY_TRANSPORT=dsh`。遇到 `StaleObservation` 表示原截图已不适合继续定位；根据新画面重新判断，避免重复提交。排查时可查看数据目录中的 `live.log`，以及工作流回放的 `workflow-deviations.log`。

在源码目录可运行：

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:offline` | 模拟驱动、本机回环网关、执行策略、过期画面、取消、工作流等，不运行全局键盘注入测试。 |
| `npm run test:native` | 原生 `openskyd.exe` 默认 host 与启动回退、只读真机动作、`uia` 字段/句柄与缓存句柄真实 `invoke`/`setvalue`、`snap`/`zoom` JPEG 校验、带编号 `snap`、输入 dry-run、`shortcuts` 非前台短路与 `--shortcuts` 单次模式、`state`/`focus`/`appwindows`/`focusapp`/`mark`/`diffmark` 行为、`window`/`crop`/`settleSample`/`reuseSample`、默认浏览器识别、`capture`/`jpeg`/`compare`/`warm`、`record`/`ocr`/`clipboard`，及与 PowerShell host 的几何、截图尺寸/像素、`state`/`focus` 结构、应用窗口列表、裁剪与比对一致性检查。 |
| `npm run smoke` | 真实 Windows 驱动的屏幕和控件读取、裁剪、录屏，使用临时目录。 |
| `npm run test:wiring` | 模拟 DSH 服务和模型，真实 Windows 驱动；只读验证工具注册、图像附件、模型回退和多轮回执。 |
| `npm run test:takeover` | 接管消息和 Windows 浮层渲染自测。 |

`test:hook`、`test:keyboard`、`test:all` 包含实际键盘钩子测试，应在专用交互桌面运行。模拟模型测试不验证外部服务可用性，也不能证明模型在特定应用里一定选对目标。

维护入口：`index.js` 注册 DSH 工具；`live.js` 协调会话；`live-round.js` 处理流、校验和派发；`runtime/` 负责会话生命周期、截图绑定、轮次记忆、快捷方式注册表与拆分模块（直接客户端、回放、CDP 页面脚本）；`guard.js` 与 `engine.js` 检查和执行动作；`driver.js` 默认对接 `scripts/bin/openskyd.exe`（缺失时回退 `scripts/win-host.ps1` 及 `scripts/host/` 编排模块）；`native/openskyd/` 为 Rust 原生 host，用 `native/openskyd/build.ps1` 重新生成 `scripts/bin/openskyd.exe`。

[项目仓库](https://github.com/3209290369/dsh-opensky) · [MIT 许可](LICENSE) · [第三方声明](THIRD-PARTY-NOTICES.md)

