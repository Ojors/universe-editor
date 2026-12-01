import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { mkTempDir } from '@universe-editor/temp-root'
import { loadWindowsWatcher } from '../windowsWatcherBinding.js'

const addonPath = resolve('watcher.node')

function fakeLoader(identity = 1, version = '2.6.0') {
  const binding = { universeWindowsWatcher: identity }
  const watcher = { subscribe: vi.fn() }
  const createWrapper = vi.fn(() => watcher)
  const load = vi.fn((id: string) => {
    switch (id) {
      case '@parcel/watcher/package.json':
        return { version }
      case addonPath:
        return binding
      case '@parcel/watcher/wrapper.js':
        return { createWrapper }
      default:
        throw new Error(`unexpected require: ${id}`)
    }
  })
  return { binding, watcher, createWrapper, load }
}

describe('Windows watcher binding', () => {
  it('wraps the explicit patched binding without loading the prebuilt entry point', () => {
    const { binding, watcher, createWrapper, load } = fakeLoader()
    expect(loadWindowsWatcher(addonPath, load)).toBe(watcher)
    expect(createWrapper).toHaveBeenCalledWith(binding)
    expect(load.mock.calls.map(([id]) => id)).toEqual([
      '@parcel/watcher/package.json',
      addonPath,
      '@parcel/watcher/wrapper.js',
    ])
  })

  it('rejects a version mismatch without attempting to load the binding', () => {
    const { load } = fakeLoader(1, '2.5.6')
    expect(() => loadWindowsWatcher(addonPath, load)).toThrow('wrapper version mismatch')
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('rejects an unpatched binding without falling back', () => {
    const { load, createWrapper } = fakeLoader(0)
    expect(() => loadWindowsWatcher(addonPath, load)).toThrow('subscription lifetime fix')
    expect(createWrapper).not.toHaveBeenCalled()
  })

  it('rejects a relative path before invoking the loader', () => {
    const { load } = fakeLoader()
    expect(() => loadWindowsWatcher('watcher.node', load)).toThrow('must be absolute')
    expect(load).not.toHaveBeenCalled()
  })

  it('fails if the explicit binding is missing', () => {
    const root = mkTempDir('ue-watcher-loader-')
    try {
      expect(() => loadWindowsWatcher(join(root, 'missing.node'))).toThrow(/missing\.node/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
