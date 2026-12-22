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

test('concurrent installer cannot remove the lock or the previous version', t => {
  const ctx = fixture(t)
  const lock = join(ctx.root, '.dsh-opensky-install')
  fs.mkdirSync(lock)
  assert.throws(() => updateProfile(ctx), /中断/)
  assert.ok(fs.existsSync(lock))
  assert.equal(fs.readFileSync(join(ctx.vendor, 'main'), 'utf8'), 'old')
})
