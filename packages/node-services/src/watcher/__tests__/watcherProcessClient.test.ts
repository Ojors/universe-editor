/*---------------------------------------------------------------------------------------------
 *  Tests for packages/node-services/src/watcher/watcherProcessClient.ts
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Stats } from 'node:fs'
import {
  DisposableTracker,
  Emitter,
  setDisposableTracker,
  type HostPlatform,
  type IDisposable,
  type WatcherHostRequest,
  type WatcherHostResponse,
} from '@universe-editor/platform'
import { WatcherProcessClient, type IWatcherTransport } from '../watcherProcessClient.js'
import { createFsRecoveryPoller } from '../watcherRecoveryPoller.js'

class FakeTransport implements IWatcherTransport {
  readonly posted: WatcherHostRequest[] = []
  killed = false
  /** Auto-ack every request on a microtask unless a test flips this off. */
  autoAck = true
  private readonly _onMessage = new Emitter<WatcherHostResponse>()
  readonly onMessage = this._onMessage.event
  private readonly _onExit = new Emitter<number | undefined>()
  readonly onExit = this._onExit.event

  post(msg: WatcherHostRequest): void {
    this.posted.push(msg)
    if (this.autoAck) {
      queueMicrotask(() => this._onMessage.fire({ kind: 'ack', seq: msg.seq }))
    }
  }

  kill(): void {
    this.killed = true
  }

  emitMessage(msg: WatcherHostResponse): void {
    this._onMessage.fire(msg)
  }

  emitExit(code?: number): void {
    this._onExit.fire(code)
  }
}

class FakeRecoveryPoller implements IDisposable {
  disposed = false
  constructor(
    readonly path: string,
    private readonly _onAppear: () => void,
  ) {}

  fire(): void {
    if (!this.disposed) this._onAppear()
  }

  dispose(): void {
    this.disposed = true
  }
}

type Outcome = 'pending' | 'resolved' | 'rejected'

function track(p: Promise<void>): () => Outcome {
  let state: Outcome = 'pending'
  p.then(
    () => {
      state = 'resolved'
    },
    () => {
      state = 'rejected'
    },
  )
  return () => state
}

function lastPosted(transport: FakeTransport): WatcherHostRequest {
  const msg = transport.posted.at(-1)
  if (!msg) throw new Error('nothing was posted')
  return msg
}

function ackLast(transport: FakeTransport, error?: string): void {
  const { seq } = lastPosted(transport)
  transport.emitMessage(error === undefined ? { kind: 'ack', seq } : { kind: 'ack', seq, error })
}

function subscribeCount(transport: FakeTransport): number {
  return transport.posted.filter((m) => m.kind === 'subscribe').length
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve()
}

describe('WatcherProcessClient', () => {
  let transports: FakeTransport[]
  let pollers: FakeRecoveryPoller[]
  let client: WatcherProcessClient

  const newClient = (options: { platform?: HostPlatform; transport?: FakeTransport } = {}) => {
    let pendingTransport = options.transport
    return new WatcherProcessClient(
      () => {
        // A supplied transport is the *first* spawn only; later restarts need
        // distinct instances so assertions can tell them apart.
        const t = pendingTransport ?? new FakeTransport()
        pendingTransport = undefined
        transports.push(t)
        return t
      },
      undefined,
      {
        platform: options.platform ?? 'linux',
        createRecoveryPoller: (path, onAppear) => {
          const poller = new FakeRecoveryPoller(path, onAppear)
          pollers.push(poller)
          return poller
        },
      },
    )
  }

  /** Replace the default client (used when a test needs a pre-made transport). */
  const replaceClient = (options: { platform?: HostPlatform; transport?: FakeTransport } = {}) => {
    client.dispose()
    client = newClient(options)
    return client
  }

  beforeEach(() => {
    vi.useFakeTimers()
    transports = []
    pollers = []
    client = newClient()
  })

  afterEach(() => {
    client.dispose()
    vi.useRealTimers()
  })

  it('sends subscribe and resolves on ack', async () => {
    await client.watch(1, '/ws', ['**/node_modules'])
    expect(transports.length).toBe(1)
    expect(transports[0]!.posted).toEqual([
      { kind: 'subscribe', seq: 0, id: 1, dir: '/ws', ignore: ['**/node_modules'] },
    ])
  })

  it('delegates id allocation to an injected allocator while the default stays per-client', () => {
    let next = 10
    const shared = new WatcherProcessClient(() => new FakeTransport(), undefined, {
      allocateId: () => next++,
    })
    try {
      expect([shared.allocateId(), shared.allocateId()]).toEqual([10, 11])
      expect([client.allocateId(), client.allocateId()]).toEqual([1, 2])
    } finally {
      shared.dispose()
    }
  })

  it('rejects the watch when the host acks with a non-recoverable error', async () => {
    // First watch creates the transport, so autoAck can be flipped off for the next one.
    await client.watch(1, '/ok', [])
    transports[0]!.autoAck = false
    const p = client.watch(2, '/denied', [])
    ackLast(transports[0]!, 'EACCES: permission denied')
    await expect(p).rejects.toThrow('EACCES')
  })

  it('routes events and watch errors by id', async () => {
    await client.watch(1, '/ws', [])
    const events: number[] = []
    const errors: number[] = []
    client.onFileEvents((m) => events.push(m.id))
    client.onWatchError((m) => errors.push(m.id))
    transports[0]!.emitMessage({
      kind: 'events',
      id: 1,
      events: [{ path: '/ws/a', type: 'create' }],
    })
    transports[0]!.emitMessage({ kind: 'watch-error', id: 7, error: 'boom' })
    expect(events).toEqual([1])
    expect(errors).toEqual([7])
  })

  it('restarts after a crash and replays desired subscriptions', async () => {
    await client.watch(1, '/ws-a', ['x'])
    await client.watch(2, '/ws-b', [])
    let restarted = 0
    client.onDidRestart(() => restarted++)

    transports[0]!.emitExit(1)
    await vi.advanceTimersByTimeAsync(400)

    expect(transports.length).toBe(2)
    const replayed = transports[1]!.posted.filter((m) => m.kind === 'subscribe')
    expect(replayed.map((m) => (m as { dir: string }).dir).sort()).toEqual(['/ws-a', '/ws-b'])
    expect(restarted).toBe(1)
  })

  it('replay uses the latest desired dir when a watch raced the restart delay', async () => {
    await client.watch(1, '/old', [])
    transports[0]!.emitExit(1)
    // Before the restart timer fires, the window switches folders.
    await client.watch(1, '/new', [])
    await vi.advanceTimersByTimeAsync(400)

    const subs = transports
      .slice(1)
      .flatMap((t) => t.posted)
      .filter((m) => m.kind === 'subscribe') as { dir: string }[]
    expect(subs.length).toBeGreaterThan(0)
    expect(subs.every((m) => m.dir === '/new')).toBe(true)
  })

  it('does not restart when nothing is desired anymore', async () => {
    await client.watch(1, '/ws', [])
    await client.unwatch(1)
    transports[0]!.emitExit(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(transports.length).toBe(1)
  })

  it('fuses after too many crashes inside the window and rejects further watches', async () => {
    await client.watch(1, '/ws', [])
    for (let i = 0; i < 4; i++) {
      transports[transports.length - 1]!.emitExit(1)
      await vi.advanceTimersByTimeAsync(400)
    }
    // 3 restarts allowed; the 4th exit trips the fuse without a new transport.
    expect(transports.length).toBe(4)
    await expect(client.watch(2, '/other', [])).rejects.toThrow(/broken/)
    expect(transports.length).toBe(4)
  })

  it('recovers restart budget once crashes fall outside the window', async () => {
    await client.watch(1, '/ws', [])
    for (let i = 0; i < 3; i++) {
      transports[transports.length - 1]!.emitExit(1)
      await vi.advanceTimersByTimeAsync(400)
    }
    expect(transports.length).toBe(4)
    // Advance past the rolling window: the next crash is the only one counted.
    await vi.advanceTimersByTimeAsync(61_000)
    transports[transports.length - 1]!.emitExit(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(transports.length).toBe(5)
  })

  it('dispose kills the transport and suppresses restarts', async () => {
    await client.watch(1, '/ws', [])
    client.dispose()
    expect(transports[0]!.killed).toBe(true)
    transports[0]!.emitExit(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(transports.length).toBe(1)
  })

  it('rejects in-flight requests when the host exits', async () => {
    transports.length = 0
    const t = new FakeTransport()
    t.autoAck = false
    const localClient = new WatcherProcessClient(() => {
      transports.push(t)
      return t
    })
    const p = localClient.watch(1, '/ws', [])
    t.emitExit(1)
    await expect(p).rejects.toThrow(/exited/)
    localClient.dispose()
  })

  it('ignores a stale exit from an already-replaced transport', async () => {
    await client.watch(1, '/ws', [])
    transports[0]!.emitExit(1)
    await vi.advanceTimersByTimeAsync(400)
    expect(transports.length).toBe(2)
    // The dead transport fires exit again (e.g. duplicated close signals).
    transports[0]!.emitExit(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(transports.length).toBe(2)
  })

  describe('suspended subscriptions', () => {
    const startSuspended = async (path = '/missing') => {
      const transport = new FakeTransport()
      transport.autoAck = false
      replaceClient({ transport })
      const p = client.watch(1, path, ['x'])
      const outcome = track(p)
      ackLast(
        transport,
        `Error: ENOENT: no such file or directory, watch '${path}'\n    at Object.subscribe`,
      )
      await flush()
      return { transport, p, outcome }
    }

    it('keeps the caller pending and polls the root after a missing-path error', async () => {
      const { transport, outcome } = await startSuspended()

      expect(outcome()).toBe('pending')
      expect(pollers).toHaveLength(1)
      expect(pollers[0]!.path).toBe('/missing')
      expect(subscribeCount(transport)).toBe(1)
    })

    it('resubscribes and fires onDidRestart once the root appears', async () => {
      const { transport, p, outcome } = await startSuspended()
      let restarted = 0
      client.onDidRestart(() => restarted++)

      transport.autoAck = true
      pollers[0]!.fire()
      await flush()
      await p

      expect(subscribeCount(transport)).toBe(2)
      const resubscribe = transport.posted.at(-1) as { id: number; dir: string }
      expect(resubscribe).toMatchObject({ kind: 'subscribe', id: 1, dir: '/missing' })
      expect(outcome()).toBe('resolved')
      expect(pollers[0]!.disposed).toBe(true)
      expect(restarted).toBe(1)
    })

    it('stops polling and rejects the pending watch on unwatch', async () => {
      const { transport, p, outcome } = await startSuspended()

      transport.autoAck = true
      await client.unwatch(1)
      await expect(p).rejects.toThrow(/unwatch/)

      expect(outcome()).toBe('rejected')
      expect(pollers[0]!.disposed).toBe(true)
      expect(transport.posted.some((m) => m.kind === 'unsubscribe')).toBe(true)
      // Desired is gone: a later host exit must not spawn a restart.
      transport.emitExit(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(transports.length).toBe(1)
    })

    it('unwatch still clears a suspension when the host transport is already gone', async () => {
      const { transport, p } = await startSuspended()

      transport.emitExit(1) // drops the transport immediately
      await client.unwatch(1)
      await expect(p).rejects.toThrow(/unwatch/)

      expect(pollers[0]!.disposed).toBe(true)
      await vi.advanceTimersByTimeAsync(400)
      expect(transports.length).toBe(1)
    })

    it('dispose rejects pending watches and disposes pollers', async () => {
      const { p, outcome } = await startSuspended()

      client.dispose()
      await expect(p).rejects.toThrow(/disposed/)

      expect(outcome()).toBe('rejected')
      expect(pollers[0]!.disposed).toBe(true)
    })

    it('keeps the suspension pending across a host crash and replay skips it', async () => {
      const { p, outcome } = await startSuspended()

      transports[0]!.emitExit(1)
      await vi.advanceTimersByTimeAsync(400)
      // The replayed desired set contains only the suspended id, so replay has
      // nothing to subscribe and does not spawn a replacement host.
      expect(transports.length).toBe(1)
      expect(outcome()).toBe('pending')

      pollers[0]!.fire()
      await flush()
      // The recovery subscribe lazily spawns the replacement host.
      expect(transports.length).toBe(2)
      expect(subscribeCount(transports[1]!)).toBe(1)
      await p
      expect(outcome()).toBe('resolved')
    })

    it('suspends on a runtime watch-error carrying ENOENT', async () => {
      await client.watch(1, '/ws', [])
      const errors: string[] = []
      client.onWatchError((m) => errors.push(m.error))
      const transport = transports[0]!

      transport.emitMessage({ kind: 'watch-error', id: 1, error: 'ENOENT: root vanished' })
      await flush()

      expect(errors).toEqual(['ENOENT: root vanished'])
      expect(pollers).toHaveLength(1)
      expect(pollers[0]!.path).toBe('/ws')
      expect(transport.posted.some((m) => m.kind === 'unsubscribe')).toBe(false)
    })

    it('does not suspend on a non-path runtime watch-error', async () => {
      await client.watch(1, '/ws', [])
      transports[0]!.emitMessage({ kind: 'watch-error', id: 1, error: 'EPERM: denied' })
      await flush()
      expect(pollers).toHaveLength(0)
    })

    it('suspends when a delete event names the watched root', async () => {
      await client.watch(1, '/ws', [])
      const events: number[] = []
      client.onFileEvents((m) => events.push(m.id))

      transports[0]!.emitMessage({
        kind: 'events',
        id: 1,
        events: [{ path: '/ws', type: 'delete' }],
      })
      await flush()

      expect(events).toEqual([1])
      expect(pollers).toHaveLength(1)
      expect(pollers[0]!.path).toBe('/ws')
    })

    it('ignores delete events for paths below the watched root', async () => {
      await client.watch(1, '/ws', [])
      transports[0]!.emitMessage({
        kind: 'events',
        id: 1,
        events: [{ path: '/ws/a', type: 'delete' }],
      })
      await flush()
      expect(pollers).toHaveLength(0)
    })

    it('compares root paths with the configured platform', async () => {
      replaceClient({ platform: 'win32', transport: new FakeTransport() })
      await client.watch(1, 'C:\\WS', [])
      transports[0]!.emitMessage({
        kind: 'events',
        id: 1,
        events: [{ path: 'c:/ws', type: 'delete' }],
      })
      await flush()
      expect(pollers).toHaveLength(1)

      await client.watch(2, 'D:\\WS', [])
      transports[0]!.emitMessage({
        kind: 'events',
        id: 2,
        events: [{ path: 'C:\\WS2', type: 'delete' }],
      })
      await flush()
      expect(pollers).toHaveLength(1)
    })

    it('joins an existing suspension for the same dir without resubscribing', async () => {
      const { transport, p, outcome } = await startSuspended()

      let secondOutcome: Outcome = 'pending'
      const second = client.watch(1, '/missing', ['x']).then(
        () => {
          secondOutcome = 'resolved'
        },
        () => {
          secondOutcome = 'rejected'
        },
      )
      await flush()
      expect(subscribeCount(transport)).toBe(1)
      expect(pollers).toHaveLength(1)

      transport.autoAck = true
      pollers[0]!.fire()
      await Promise.all([p, second])

      expect(outcome()).toBe('resolved')
      expect(secondOutcome).toBe('resolved')
    })

    it('tries a new dir immediately when the target changes while suspended', async () => {
      const { transport, p, outcome } = await startSuspended('/old')

      let secondOutcome: Outcome = 'pending'
      const second = client.watch(1, '/new', ['x']).then(
        () => {
          secondOutcome = 'resolved'
        },
        () => {
          secondOutcome = 'rejected'
        },
      )
      await flush()

      // Poller follows the new target and a subscribe is attempted right away.
      expect(pollers).toHaveLength(2)
      expect(pollers[0]!.disposed).toBe(true)
      expect(pollers[1]!.path).toBe('/new')
      expect(subscribeCount(transport)).toBe(2)
      expect((transport.posted.at(-1) as { dir: string }).dir).toBe('/new')
      expect(outcome()).toBe('pending')

      ackLast(transport)
      await Promise.all([p, second])
      expect(outcome()).toBe('resolved')
      expect(secondOutcome).toBe('resolved')
      expect(pollers[0]!.disposed).toBe(true)
    })

    it('re-arms the poller when recovery is still missing', async () => {
      const { transport, p, outcome } = await startSuspended()

      pollers[0]!.fire()
      await flush()
      expect(subscribeCount(transport)).toBe(2)
      ackLast(transport, 'ENOENT: still missing')
      await flush()

      expect(outcome()).toBe('pending')
      expect(pollers).toHaveLength(2)
      expect(pollers[0]!.disposed).toBe(true)
      expect(pollers[1]!.path).toBe('/missing')

      transport.autoAck = true
      pollers[1]!.fire()
      await flush()
      await p
      expect(outcome()).toBe('resolved')
    })

    it('rejects the pending watch when recovery fails for a non-path reason', async () => {
      const { transport, p } = await startSuspended()

      pollers[0]!.fire()
      await flush()
      ackLast(transport, 'EACCES: permission denied')
      await expect(p).rejects.toThrow(/EACCES/)

      expect(pollers).toHaveLength(1)
      expect(pollers[0]!.disposed).toBe(true)
    })

    it('keeps polling when the host dies during recovery', async () => {
      const { transport, p, outcome } = await startSuspended()

      pollers[0]!.fire()
      await flush()
      transport.emitExit(1)
      await flush()

      expect(outcome()).toBe('pending')
      expect(pollers).toHaveLength(2)
      expect(pollers[0]!.disposed).toBe(true)

      pollers[1]!.fire()
      await flush()
      expect(transports.length).toBe(2)
      expect(subscribeCount(transports[1]!)).toBe(1)
      await p
      expect(outcome()).toBe('resolved')
    })

    it('settles suspended watches as broken once the crash fuse trips', async () => {
      const { transport, outcome } = await startSuspended()
      // Keep one healthy desire so every exit schedules a replay/restart.
      transport.autoAck = true
      void client.watch(2, '/healthy', []).catch(() => {})
      await flush()

      for (let i = 0; i < 4; i++) {
        transports[transports.length - 1]!.emitExit(1)
        await vi.advanceTimersByTimeAsync(400)
      }

      await flush()
      expect(outcome()).toBe('rejected')
      expect(pollers[0]!.disposed).toBe(true)
      await expect(client.watch(3, '/other', [])).rejects.toThrow(/broken/)
    })
  })
})

describe('createFsRecoveryPoller', () => {
  const stats = (kind: 'missing' | 'file' | 'dir'): Stats =>
    ({
      ctimeMs: kind === 'missing' ? 0 : 1,
      ino: kind === 'missing' ? 0 : 1,
      isDirectory: () => kind === 'dir',
    }) as unknown as Stats

  it('fires only when the path becomes a directory', () => {
    let listener: ((curr: Stats, prev: Stats) => void) | undefined
    const unwatch = vi.fn()
    const appear = vi.fn()
    const poller = createFsRecoveryPoller('/root', appear, {
      watchFile: (_path, _options, cb) => {
        listener = cb
      },
      unwatchFile: unwatch,
    })

    listener!(stats('missing'), stats('missing'))
    listener!(stats('file'), stats('missing'))
    listener!(stats('dir'), stats('file'))
    listener!(stats('dir'), stats('dir'))

    expect(appear).toHaveBeenCalledTimes(1)
    poller.dispose()
    expect(unwatch).toHaveBeenCalledTimes(1)
  })
})

describe('WatcherProcessClient logger ownership', () => {
  it('disposes its fallback logger on dispose (no leak)', () => {
    const tracker = new DisposableTracker()
    setDisposableTracker(tracker)
    try {
      const c = new WatcherProcessClient(() => new FakeTransport())
      c.dispose()
    } finally {
      const report = tracker.computeLeakingDisposables()
      setDisposableTracker(null)
      expect(report).toBeUndefined()
    }
  })
})
