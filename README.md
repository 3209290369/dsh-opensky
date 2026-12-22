# dsh-opensky 2.1.1

北辰中转站：https://beichenapi.com/register?aff=ZCS8UAQ6LFQJ

适用于 DeepSeek Harness（DSH）桌面版的 Windows 桌面操作插件。可以让会话模型看屏幕、识别控件、操作鼠标键盘，也能用本地命令完成固定动作或回放工作流。

## 安装或升级（含同版本更新）

1. 确认电脑是 Windows 10/11 x64，已安装 Node.js 20 或以上版本，保留系统 Windows PowerShell 5.1。先启动一次 DeepSeek Harness（DSH）桌面版，然后退出。
2. **完整解压 `.tar.gz`**（若得到 `.tar` 文件，请再解压一次）。打开解压后的目录，双击 **`install.cmd`**，等待“安装完成”。无需 `npm install`、单独购买插件密钥或手动修改配置。
3. 重启 DSH，选择支持**图片输入和工具调用**的模型。先试“只看屏幕，告诉我当前窗口，不要操作”。若会话模型只能处理文字，本地命令仍可用，实时模式需另选视觉模型。

本包构建标识为 `focus7`。同版本更新也需要运行 `install.cmd`，完全退出并重新打开 DSH。安装与自检显示的是解压包构建标识，自检通过才表示已安装代码与该包一致；新任务的 `live.log` 中 `run-start.build` 应为 `focus7`。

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

