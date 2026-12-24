// Single source of truth for what setup.js installs and verifies. Keeping this
// list in one module prevents the install copy, required-file check and
// self-check from drifting apart when a source file is added.
export const INSTALL_FILES = [
  'index.js', 'commands.js', 'shortcuts.js', 'app-shortcuts.js', 'cost.js', 'policy.js',
  'guard.js', 'driver.js', 'engine.js', 'browser-cdp.js', 'workflows.js', 'ui.js', 'live.js',
  'live-round.js', 'takeover.js', 'fast-client.js', 'phrases.json', 'cordis.patch.yml',
  'package.json', 'README.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'config.example.json',
  'setup.js', 'install.cmd', 'check.cmd',
]

// Tests are part of the development/release archive, not the runtime vendor
// install; excluding them keeps setup copies and checks smaller and faster.
export const INSTALL_DIRS = ['scripts', 'runtime']

export const REQUIRED_PATHS = [
  ...INSTALL_FILES,
  ...INSTALL_DIRS,
  'runtime/install.js', 'runtime/capture.js', 'runtime/session.js', 'runtime/diagnostics.js',
  'runtime/memory.js', 'runtime/observation.js', 'runtime/manifest.js',
  'scripts/win-host.ps1', 'scripts/overlay.ps1', 'scripts/approval.ps1', 'scripts/takeover.ps1',
  'scripts/powershell-type-cache.ps1',
]