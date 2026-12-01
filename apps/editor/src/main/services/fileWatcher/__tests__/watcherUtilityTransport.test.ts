/*---------------------------------------------------------------------------------------------
 *  Tests for the watcher utility transport's process-role registration:
 *  the registry handle must come down on kill() synchronously — on the main
 *  process shutdown path the child's 'exit' event never gets dispatched
 *  before `process.on('exit')` leak reporting runs.
 *--------------------------------------------------------------------------------------------*/

import { EventEmitter } from 'node:events'
import { join, resolve } from 'node:path'
import { app, utilityProcess } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

class FakeUtilityProcess extends EventEmitter {
  pid: number | undefined = 4321
  killed = false
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  postMessage = vi.fn()
  kill(): void {
    this.killed = true
  }
}

let lastChild: FakeUtilityProcess

vi.mock('electron', () => ({
  app: { isPackaged: false },
  utilityProcess: {
    fork: vi.fn(() => {
      lastChild = new FakeUtilityProcess()
      return lastChild
    }),
  },
}))

vi.mock('../../../repoPaths.js', () => ({
  resolveFromRepo: (relativePath: string) => resolve('checkout', relativePath),
}))

const { createWatcherUtilityTransportFactory } = await import('../watcherUtilityTransport.js')
const { processRoleRegistry } = await import('../../process/processRoleRegistry.js')
const mockedApp = app as { isPackaged: boolean }

function spawnTransport() {
  const factory = createWatcherUtilityTransportFactory('/fake/watcherHost.js', {
    info: () => {},
    warn: () => {},
  } as never)
  const transport = factory()
  lastChild.emit('spawn')
  return transport
}

describe('watcherUtilityTransport', () => {
  afterEach(() => {
    // Drain any registration a failed assertion left behind.
    if (processRoleRegistry.snapshot().has(4321)) lastChild.emit('exit', 0)
    mockedApp.isPackaged = false
    vi.restoreAllMocks()
  })

  it('registers the child pid once spawned', () => {
    const transport = spawnTransport()
    expect(processRoleRegistry.snapshot().get(4321)).toEqual({
      role: 'utility',
      label: 'file-watcher',
    })
    transport.kill()
  })

  it('unregisters synchronously on kill (shutdown path cannot await child exit)', () => {
    const transport = spawnTransport()
    transport.kill()
    expect(lastChild.killed).toBe(true)
    expect(processRoleRegistry.snapshot().has(4321)).toBe(false)
  })

  it('unregisters on child exit', () => {
    spawnTransport()
    lastChild.emit('exit', 0)
    expect(processRoleRegistry.snapshot().has(4321)).toBe(false)
  })

  it('tolerates exit after kill (idempotent dispose)', () => {
    const transport = spawnTransport()
    transport.kill()
    expect(() => lastChild.emit('exit', 0)).not.toThrow()
    expect(processRoleRegistry.snapshot().has(4321)).toBe(false)
  })

  it('passes the built addon to the Windows x64 development host', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(process, 'arch', 'get').mockReturnValue('x64')
    spawnTransport().kill()
    expect(vi.mocked(utilityProcess.fork).mock.lastCall?.[1]).toEqual([
      resolve('checkout', 'packages/parcel-watcher-win32/build/Release/watcher.node'),
    ])
  })

  it('passes the staged addon to the Windows x64 packaged host', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.spyOn(process, 'arch', 'get').mockReturnValue('x64')
    const resources = resolve('resources')
    const original = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
    mockedApp.isPackaged = true
    try {
      spawnTransport().kill()
      expect(vi.mocked(utilityProcess.fork).mock.lastCall?.[1]).toEqual([
        join(resources, 'parcel-watcher', 'watcher.node'),
      ])
    } finally {
      if (original) Object.defineProperty(process, 'resourcesPath', original)
      else Reflect.deleteProperty(process, 'resourcesPath')
    }
  })

  it.each([
    ['win32', 'arm64'],
    ['linux', 'x64'],
    ['darwin', 'x64'],
  ] as const)('leaves the default backend alone on %s %s', (platform, arch) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    vi.spyOn(process, 'arch', 'get').mockReturnValue(arch)
    spawnTransport().kill()
    expect(vi.mocked(utilityProcess.fork).mock.lastCall?.[1]).toEqual([])
  })
})
