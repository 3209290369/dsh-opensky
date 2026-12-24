# dsh-opensky 2.1.3

北辰中转站：https://beichenapi.com/register?aff=ZCS8UAQ6LFQJ

适用于 DeepSeek Harness（DSH）桌面版的 Windows 桌面操作插件。可以让会话模型看屏幕、识别控件、操作鼠标键盘，也能用本地命令完成固定动作或回放工作流。

要求 Windows 10/11 x64、Node.js 20 及以上、系统 Windows PowerShell 5.1，以及 DSH 0.2.2-rc.1 至 0.3.x（当前已在 DSH 0.3.0-rc.5 验证）。插件只注册在 Windows 平台，不会在 macOS/Linux 的 DSH 上被错误启用。

## 安装或升级（含同版本更新）

1. 确认电脑是 Windows 10/11 x64，已安装 Node.js 20 或以上版本，保留系统 Windows PowerShell 5.1。先启动一次 DeepSeek Harness（DSH）桌面版，然后退出。
2. **完整解压 `.tar.gz`**（若得到 `.tar` 文件，请再解压一次）。打开解压后的目录，双击 **`install.cmd`**，等待“安装完成”。无需 `npm install`、单独购买插件密钥或手动修改配置。
3. 重启 DSH，选择支持**图片输入和工具调用**的模型。先试“只看屏幕，告诉我当前窗口，不要操作”。若会话模型只能处理文字，本地命令仍可用，实时模式需另选视觉模型。

本包构建标识为 `focus62`。同版本更新也需要运行 `install.cmd`，完全退出并重新打开 DSH。安装与自检显示的是解压包构建标识，自检通过才表示已安装代码与该包一致；新任务的 `live.log` 中 `run-start.build` 应为 `focus62`。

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
| `opensky_live` | 必填 `goal`。默认 90 秒、20 轮，可设 `maxSeconds`（5–120）和 `maxRounds`（1–20）。返回停止原因、执行记录和可用的末帧截图。 |

常用单步命令可以直接交给 `opensky_command`，无需启动视觉模型：

| 目的 | 中文 | 英文 |
| --- | --- | --- |
| 打开记事本 | 打开记事本 | `open notepad` |
| 调出计算器 | 打开计算器 | `open calc` |
| 返回记事本 | 返回记事本 | `resume notepad` |

返回命令按窗口和进程核对，不保证恢复同一标签页。切回后先核对文档再输入。窗口不明确时请手动选择目标窗口。若截图保存或桌面驱动报错，先检查已完成的步骤，避免重复输入或提交。

每个内部 `desktop` 调用包含 1–8 步。网格坐标 0–1000 相对于当前截图。可用 `monitor` 选 `auto`、`primary`、`all` 或从 1 开始的屏幕序号。先用只读调用切换画面，再根据新截图定位。对指定窗口的点击和输入可带 `window` 限制（例如 `{"title":"记事本"}`）。窗口失去前台后应重新观察。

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
| 降低图片用量 | 在 `config.json` 的 `live` 下设置 `"keepImages": 1`。可选范围 1–10。默认值 2 在相邻截图完全相同时只发送当前图；仍会更新窗口信息和观察编号。查看放大图时仍可能有两张图。 |
| 小字看不清 | 先让模型放大目标区域；仍看不清时可将 `live.snapMaxEdge` 从 900 调至 1200。 |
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

环境变量需要在启动 DSH 的环境中设置。常用选项：

| 变量 | 用途 |
| --- | --- |
| `DSH_OPENSKY_TRANSPORT=dsh` | 强制使用 DSH 的模型流。默认优先尝试已配置的直连通道。 |
| `DSH_OPENSKY_REVIEW=matters` | 覆盖文件里的审批模式。 |
| `DSH_OPENSKY_DYNAMIC_SHORTCUTS=0` | 关闭动态菜单快捷键扫描。 |
| `DSH_OPENSKY_SOM=0` | 关闭截图上的控件编号。 |
| `DSH_OPENSKY_CROP=full` | 关闭自动窗口裁剪，查看所选屏幕全图。 |
| `DSH_OPENSKY_CDP=0` | 关闭浏览器 DOM 通道，使用系统控件和截图。 |
| `DSH_OPENSKY_STEP_VERIFY=1` | 开启实时模式逐步画面校验，耗时会增加。 |
| `DSH_OPENSKY_HUD=0` | 关闭接管浮层和对应的全局停止热键。 |

## 排查与验证

找不到插件时，先核对安装输出和 `DSH_PROFILE_DIR`，重启 DSH。若只有实时模式失败，检查视觉模型配置，再尝试 `DSH_OPENSKY_TRANSPORT=dsh`。遇到 `StaleObservation` 表示原截图已不适合继续定位；根据新画面重新判断，避免重复提交。排查时可查看数据目录中的 `live.log`，以及工作流回放的 `workflow-deviations.log`。

在源码目录可运行：

| 命令 | 覆盖范围 |
| --- | --- |
| `npm run test:offline` | 模拟驱动、本机回环网关、执行策略、过期画面、取消、工作流等，不运行全局键盘注入测试。 |
| `npm run smoke` | 真实 Windows 驱动的屏幕和控件读取、裁剪、录屏，使用临时目录。 |
| `npm run test:wiring` | 模拟 DSH 服务和模型，真实 Windows 驱动；只读验证工具注册、图像附件、模型回退和多轮回执。 |
| `npm run test:takeover` | 接管消息和 Windows 浮层渲染自测。 |

`test:hook`、`test:keyboard`、`test:all` 包含实际键盘钩子测试，应在专用交互桌面运行。模拟模型测试不验证外部服务可用性，也不能证明模型在特定应用里一定选对目标。

维护入口：`index.js` 注册 DSH 工具；`live.js` 协调会话；`live-round.js` 处理流、校验和派发；`runtime/` 负责会话生命周期、截图绑定、轮次记忆和诊断；`guard.js` 与 `engine.js` 检查和执行动作；`driver.js` 对接 `scripts/win-host.ps1`。

[项目仓库](https://github.com/3209290369/dsh-opensky) · [MIT 许可](LICENSE) · [第三方声明](THIRD-PARTY-NOTICES.md)

