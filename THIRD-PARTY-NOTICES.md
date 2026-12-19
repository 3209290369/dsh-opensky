# Third-party notices / 第三方声明

`dsh-opensky` is an independent, unofficial community plugin for DeepSeek Harness (DSH).
It is **not affiliated with, sponsored or endorsed by** the authors of Opensky or of any
application it can operate. App names and trademarks belong to their respective owners.

本插件是 DeepSeek Harness（DSH）的独立第三方社区插件，与 Opensky 原作者及其他被操作应用的厂商
**没有关联、合作或背书关系**。文中出现的应用名称与商标归各自所有者所有。

---

## Opensky 0.9.2 (MIT)

Parts of this plugin are derived from or adapted from Opensky 0.9.2:

- `cost.js` — port of Opensky's risk/cost classification (`app/controls/cost.js` semantics)
- `guard.js` — adapted from Opensky's `app/controls/guard.js` and `review.js`
- `commands.js`, `shortcuts.js`, `phrases.json`, `engine.js`, `live.js` — re-implemented
  from the behavior and tool semantics observed in Opensky 0.9.2 (0–1000 grid steps,
  effect declarations, review decisions, live-loop structure, local fast-path commands)

Project: https://github.com/saadkamal/opensky

```
MIT License

Copyright (c) 2026 Saad Kamal and Opensky contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

The MIT license permits use, modification, redistribution and commercial use provided
that the copyright notice and permission notice above are kept in all copies or
substantial portions. It does not grant any right to use the original authors' names
or trademarks for endorsement.

MIT 许可允许使用、修改、二次开发、再发布与商用，前提是保留上述版权与许可声明；不包含使用原作者名义背书或商标的权利。

---

## DeepSeek Harness (DSH)

This plugin runs inside DSH and only uses the plugin APIs exposed by DSH
(`tools`, `systemPrompt`, `ctx.get('llm')`, `ctx.get('attachments')`, `ctx.get('credentials')`).
DSH itself is not bundled or redistributed here.

## Runtime dependencies

None. `dsh-opensky` has **no npm dependencies**: it uses only Node.js built-in modules
and Windows' built-in PowerShell 5.1 (`powershell.exe`) with `System.Windows.Forms` /
`UIAutomationClient`. No Opensky or Electron binaries are included.