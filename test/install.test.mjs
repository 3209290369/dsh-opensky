import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { updateProfile, pointsTo } from '../runtime/install.js'

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'opensky-install-'))
  t.after(() => fs.rmSync(root, { recursive: true, maxRetries: 2 }))
  const here = join(root, 'src'), vendor = join(root, 'vendor', 'plugin')
  const link = join(root, 'node_modules', 'plugin')
  for (const path of [here, vendor, join(root, 'node_modules')]) fs.mkdirSync(path, { recursive: true })
  fs.writeFileSync(join(here, 'main'), 'new')
  fs.writeFileSync(join(vendor, 'main'), 'old')
  fs.writeFileSync(join(vendor, 'custom'), 'keep')
  return { root, vendor, link, here, entries: ['main'], check() {
    assert.equal(pointsTo(link, vendor), true)
    assert.equal(fs.readFileSync(join(link, 'main'), 'utf8'), 'new')
  }, commit() {} }
}

for (const step of ['check', 'commit']) test(`installer rolls back files and previous junction after ${step} failure`, t => {
  const ctx = fixture(t)
  fs.symlinkSync(ctx.here, ctx.link, 'junction')
  assert.throws(() => updateProfile({ ...ctx, [step]() { throw Error('injected failure') } }), /injected failure/)
  assert.equal(pointsTo(ctx.link, ctx.here), true)
  assert.equal(fs.readFileSync(join(ctx.vendor, 'main'), 'utf8'), 'old')
  assert.equal(fs.readFileSync(join(ctx.vendor, 'custom'), 'utf8'), 'keep')
  updateProfile(ctx)
  assert.equal(fs.readFileSync(join(ctx.link, 'custom'), 'utf8'), 'keep')
  updateProfile({ ...ctx, here: ctx.vendor })
})
test('installer refuses nested links and leaves outside contents alone', t => {
  const ctx = fixture(t)
  fs.symlinkSync(ctx.here, join(ctx.vendor, 'nested'), 'junction')
  assert.throws(() => updateProfile(ctx), /特殊文件/)
  assert.equal(fs.readFileSync(join(ctx.here, 'main'), 'utf8'), 'new')
  assert.equal(fs.readFileSync(join(ctx.vendor, 'main'), 'utf8'), 'old')
})

test('installer prunes obsolete package test directory but keeps unrelated files', t => {
  const ctx = fixture(t)
  fs.mkdirSync(join(ctx.vendor, 'test'))
  fs.writeFileSync(join(ctx.vendor, 'test', 'old.test.mjs'), 'stale')
  updateProfile({ ...ctx, prune: ['test', '../outside'] })
  assert.equal(fs.existsSync(join(ctx.link, 'test')), false)
  assert.equal(fs.readFileSync(join(ctx.link, 'custom'), 'utf8'), 'keep')
})

test('concurrent installer cannot remove the lock or the previous version', t => {
  const ctx = fixture(t)
  const lock = join(ctx.root, '.dsh-opensky-install')
  fs.mkdirSync(lock)
  assert.throws(() => updateProfile(ctx), /中断/)
  assert.ok(fs.existsSync(lock))
  assert.equal(fs.readFileSync(join(ctx.vendor, 'main'), 'utf8'), 'old')
})

test('package manifest declares DSH 0.4 compatibility metadata', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines.node, '>=20')
  assert.equal(pkg.engines.dsh, '>=0.2.2-rc.1 <0.5.0-0')
  assert.equal(pkg.dsh.manifestVersion, 1)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.deepEqual(pkg.dsh.bundle.platforms, ['win32'])
  assert.equal(pkg.version, '2.1.5')
  assert.equal(pkg.files.includes('native/'), false, 'package files must not pull in native/openskyd/target build artifacts')
  assert.ok(pkg.files.includes('native/openskyd/src/'))
  assert.ok(pkg.files.includes('scripts/'))
})
