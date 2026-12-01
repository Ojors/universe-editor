import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFile, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { mkTempDir } from '../../../scripts/lib/temp-root.mjs'

const isTarget = process.platform === 'win32' && process.arch === 'x64'
const addonPath = join(import.meta.dirname, '../build/Release/watcher.node')

async function eventually(check, label) {
  const deadline = Date.now() + 5000
  do {
    if (check()) return
    await delay(10)
  } while (Date.now() < deadline)
  assert.fail(typeof label === 'function' ? label() : label)
}

async function verifyWatcher() {
  const require = createRequire(import.meta.url)
  const binding = require(addonPath)
  assert.equal(binding.universeWindowsWatcher, 1)
  const { createWrapper } = require('@parcel/watcher/wrapper.js')
  const watcher = createWrapper(binding)
  const root = mkTempDir('ue-watcher-')
  const nested = join(root, 'nested')
  const another = join(root, 'another')
  const ignored = join(root, 'ignored')
  const events = []
  const errors = []
  const stops = []
  const subscribe = async (path, ignore = []) => {
    const sub = await watcher.subscribe(
      path,
      (error, changes) => (error ? errors.push(error) : events.push(...changes)),
      { backend: 'windows', ignore },
    )
    const stop = async () => {
      stops.splice(stops.indexOf(stop), 1)
      await sub.unsubscribe()
    }
    stops.push(stop)
    return stop
  }
  function waitEvent(path, type) {
    return eventually(
      () => events.some((event) => event.path === path && event.type === type),
      () =>
        `没有收到 ${type}：${path}；错误 ${errors.map(String).join(', ')}；` +
        `原生资源 ${JSON.stringify(binding.universeWatcherResources())}`,
    )
  }
  function waitIdle() {
    return eventually(
      () => Object.values(binding.universeWatcherResources()).every((count) => count === 0),
      () => `未释放原生监听资源：${JSON.stringify(binding.universeWatcherResources())}`,
    )
  }

  try {
    await mkdir(nested)
    await mkdir(another)
    await mkdir(ignored)
    const stopRoot = await subscribe(root, ['**/ignored/**'])
    const stopAnother = await subscribe(another)
    const original = join(nested, 'first.txt')
    const moved = join(nested, 'second.txt')
    await writeFile(join(ignored, 'ignored.txt'), 'ignored')
    await writeFile(original, 'first')
    await waitEvent(original, 'create')
    await appendFile(original, ' updated')
    await waitEvent(original, 'update')
    await rename(original, moved)
    await waitEvent(original, 'delete')
    await waitEvent(moved, 'create')
    assert.ok(!events.some((event) => event.path === join(ignored, 'ignored.txt')))
    await stopRoot()

    const batch = Array.from({ length: 20 }, (_, i) => join(another, `batch-${i}.txt`))
    await Promise.all(batch.map((path) => writeFile(path, 'batch')))
    await Promise.all(batch.map((path) => waitEvent(path, 'create')))
    await stopAnother()
    await waitIdle()

    await assert.rejects(subscribe(join(root, 'missing')), /Invalid handle/)
    await assert.rejects(subscribe(moved), /Not a directory/)
    await waitIdle()

    const current = join(nested, 'changing.txt')
    let stopCurrent = await subscribe(nested)
    for (let i = 0; i < 256; i++) {
      await writeFile(current, 'write before closing')
      const [, replacement] = await Promise.all([stopCurrent(), subscribe(nested)])
      stopCurrent = replacement
      await rm(current)
    }
    await stopCurrent()
    await waitIdle()

    const stop = await subscribe(nested)
    const reopened = join(nested, 'reopened.txt')
    await writeFile(reopened, 'works after closing the last watch')
    await waitEvent(reopened, 'create')
    await rm(nested, { recursive: true })
    await waitEvent(nested, 'delete')
    await eventually(() => {
      const { directories, reads } = binding.universeWatcherResources()
      return directories === 0 && reads === 0
    }, '删除根目录后未释放目录句柄或异步读')
    await stop()
    await waitIdle()
    assert.deepEqual(errors, [])
  } finally {
    await Promise.allSettled(stops.slice().map((stop) => stop()))
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv.includes('--watcher-child')) {
  await verifyWatcher()
} else {
  test('Windows 目录监听：事件正确，最后一次退订后 I/O 和句柄归零', { skip: !isTarget }, () => {
    const result = spawnSync(process.execPath, [import.meta.filename, '--watcher-child'], {
      encoding: 'utf8',
      timeout: 45_000,
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr || result.stdout || `signal=${result.signal}`)
  })
}
