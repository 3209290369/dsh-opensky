// WindowsDriver openProgram: URL, path, folder, catalog and generic program launch routing.
import { spawn } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { folders, programs, windowsApps } from '../commands.js'
import { isOpenPath } from '../cost.js'
import { winApps, SHELL_FOLDERS } from './driver-apps-catalog.js'
import { folderPath, doubaoPath } from './driver-apps-paths.js'

function spawnDetached(file, args, spawnImpl = spawn, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(file, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false, ...options })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}

export const driverOpenMethods = {
  async openProgram(name) {
    const launch = (file, args) => spawnDetached(file, args, this.spawnImpl)
    // Pass the target through an environment variable instead of embedding it
    // in the `cmd /c` text. cmd expands `%VAR%` inside quotes, and Node's CRT
    // argument quoting mangles manual quotes around `&`/spaces; keeping the
    // command line constant and reading the value from the environment makes
    // URLs such as `?a=1&b=2` and `%20` / `%PATH%` survive verbatim.
    const shellOpen = (target) => spawnDetached(
      'cmd.exe',
      ['/d', '/v:off', '/c', 'start "" "%DSH_OPENSKY_OPEN_TARGET%"'],
      this.spawnImpl,
      {
        windowsVerbatimArguments: true,
        env: { ...process.env, DSH_OPENSKY_OPEN_TARGET: target },
      },
    )
    // URL, trusted packaged-app AUMID and absolute paths are opened directly.
    if (/^shell:AppsFolder\\[A-Za-z0-9_.!\-]+$/i.test(name)) {
      await shellOpen(name)
      return
    }
    if (/^https?:\/\//i.test(name)) {
      // Defense in depth: this goes through the shell as a quoted argument.
      if (/[\u0000-\u001f\u007f"]/.test(name)) throw Error('Refusing to open a URL containing quotes or control characters.')
      await shellOpen(name)
      return
    }
    if (isOpenPath(name)) {
      if (/[\u0000-\u001f\u007f"]/.test(name)) throw Error('Refusing to open a path containing quotes or control characters.')
      if (!existsSync(name)) throw Error('That path does not exist: ' + name)
      let isDir = false
      let stat = null
      try { stat = statSync(name); isDir = stat.isDirectory() } catch {}
      // CreateProcess can only launch executables directly. Launching a folder,
      // document (.txt/.pdf/.docx/...) or shortcut with spawn(file) fails with
      // ENOENT/EINVAL, so hand those to the shell exactly like a double-click.
      if (!isDir && stat?.isFile() && /\.(?:exe|com)$/i.test(name)) await launch(name, [])
      else if (isDir) await launch('explorer.exe', [name])
      else await shellOpen(name)
      return
    }
    if (name === 'browser') {
      await shellOpen('https://www.google.com')
      return
    }
    if (name === 'doubao') {
      const exe = process.env.DOUBAO_PATH || doubaoPath()
      if (!exe) throw Error('豆包 (Doubao) was not found on this computer. Open https://www.doubao.com/chat/ in the browser instead.')
      if (exe.toLowerCase().endsWith('.lnk')) {
        if (/[\u0000-\u001f\u007f"]/.test(exe)) throw Error('Refusing to open a shortcut path containing quotes or control characters.')
        await shellOpen(exe)
      }
      else await launch(exe, [])
      return
    }
    if (folders.includes(name)) {
      const dir = folderPath(name)
      // OneDrive / policy-redirected known folders (Desktop, Documents…) may
      // not live under %USERPROFILE%\<Name>. Fall back to the Explorer shell
      // namespace so "open desktop/documents" still works instead of failing.
      if (dir && existsSync(dir)) await launch('explorer.exe', [dir])
      else if (SHELL_FOLDERS[name]) await launch('explorer.exe', [SHELL_FOLDERS[name]])
      else throw Error('Could not open the ' + name + ' folder.')
      return
    }
    if (windowsApps.includes(name)) {
      const app = winApps[name]
      if (app.start) {
        await shellOpen(app.start)
        return
      }
      if (app.appId) {
        await launch('explorer.exe', ['shell:AppsFolder\\' + app.appId])
        return
      }
      const roots = new Set([process.env.ProgramFiles, process.env.ProgramW6432, process.env['ProgramFiles(x86)']].filter(Boolean))
      const candidates = []
      for (const root of roots) for (const rel of app.paths || []) candidates.push(join(root, ...rel.split('/')))
      if (app.user && process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, ...app.user.split('/')))
      const file = candidates.find((p) => existsSync(p))
      if (!file) throw Error(name[0].toUpperCase() + name.slice(1) + ' was not found in a standard Windows installation.')
      await launch(file, [])
      return
    }
    const target = programs[name]?.[1]
    if (!target) throw Error('Unsupported app')
    if (/^[a-z]+:/i.test(target) && !target.endsWith('.exe')) {
      await shellOpen(target)
      return
    }
    await shellOpen(target)
  },
}
