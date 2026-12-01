/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  WatcherProcessClient — app-singleton owner of the watcher utility process.
 *  Per-window FileWatcherMainService instances register their desired
 *  subscription here (one id each); this client lazily spawns the process,
 *  matches request acks, fans events back out by id, and — the whole point —
 *  restarts the process and replays every desired subscription when the native
 *  watcher crashes, so a watcher.node fault never takes the main process down.
 *
 *  A subscription whose root disappears (ENOENT/ENOTDIR at subscribe time, a
 *  runtime watch-error, or a delete event for the root itself) is not treated as
 *  a permanent failure: the desired entry stays, the caller's watch() promise
 *  stays pending, and a poller watches for the root to become a directory again
 *  before resubscribing and firing onDidRestart so the tree rescans.
 *
 *  Restart storms are fused: more than MAX_RESTARTS exits within
 *  RESTART_WINDOW_MS marks the client broken; watching then degrades to the
 *  existing "watch failed → no auto-refresh" behaviour instead of looping.
 *
 *  Electron-free by design (the utilityProcess transport is injected) so node
 *  unit tests can drive it with an in-memory transport.
 *--------------------------------------------------------------------------------------------*/

import {
  arePathsEqual,
  createDecorator,
  createNamedLogger,
  DeferredPromise,
  Emitter,
  ILoggerService,
  normalizePlatform,
  type Event,
  type HostPlatform,
  type IDisposable,
  type ILogger,
  type WatcherErrorResponse,
  type WatcherEventsResponse,
  type WatcherHostRequest,
  type WatcherHostResponse,
} from '@universe-editor/platform'
import { createFsRecoveryPoller, type RecoveryPollerFactory } from './watcherRecoveryPoller.js'

/** Transport to one live watcher host process. Recreated on every (re)start. */
export interface IWatcherTransport {
  post(msg: WatcherHostRequest): void
  readonly onMessage: Event<WatcherHostResponse>
  /** Fires once when the host process exits, crashed or not. */
  readonly onExit: Event<number | undefined>
  kill(): void
}

export type WatcherTransportFactory = () => IWatcherTransport

export interface WatcherProcessClientOptions {
  /**
   * Where `allocateId()` draws from. Clients that share one server-side watcher
   * (every remote client on a connection tunnels into the same host) must use
   * the same process-wide sequence; their private counters would both start at
   * 1, so the second subscriber would silently replace the first.
   */
  readonly allocateId?: () => number
  /** Path identity for root-delete detection; defaults to the local platform. */
  readonly platform?: HostPlatform
  /** Test seam; defaults to fs.watchFile polling every 5s. */
  readonly createRecoveryPoller?: RecoveryPollerFactory
}

const RESTART_DELAY_MS = 300
const RESTART_WINDOW_MS = 60_000
const MAX_RESTARTS = 3
const RECOVERABLE_PATH_ERROR = /\bENOENT\b|\bENOTDIR\b/

interface SuspendedSubscription {
  /** Unique per suspension, so a late resume can tell it landed on a stale entry. */
  readonly token: object
  /** Caller-facing watch() promises kept pending until recovery (or abort). */
  readonly waiters: DeferredPromise<void>[]
  resumeInFlight: boolean
  poller: IDisposable | null
  pollerDir: string | null
  /** Bumped on every arm/disarm so a disposed poller's callback is ignored. */
  pollerGeneration: number
}

function isRecoverablePathError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return RECOVERABLE_PATH_ERROR.test(message)
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

export const IWatcherProcessService = createDecorator<WatcherProcessClient>('watcherProcess')

export class WatcherProcessClient implements IDisposable {
  declare readonly _serviceBrand: undefined

  private readonly _logger: ILogger
  private readonly _ownsLogger: boolean

  private readonly _onFileEvents = new Emitter<WatcherEventsResponse>()
  readonly onFileEvents: Event<WatcherEventsResponse> = this._onFileEvents.event

  private readonly _onWatchError = new Emitter<WatcherErrorResponse>()
  readonly onWatchError: Event<WatcherErrorResponse> = this._onWatchError.event

  /**
   * Fires after a crash-restart finished replaying subscriptions, and after a
   * suspended subscription resubscribed successfully. Both leave a gap in the
   * event stream, so listeners must re-read what they show.
   */
  private readonly _onDidRestart = new Emitter<void>()
  readonly onDidRestart: Event<void> = this._onDidRestart.event

  private readonly _desired = new Map<number, { dir: string; ignore: readonly string[] }>()
  private readonly _pending = new Map<number, DeferredPromise<void>>()
  private readonly _suspended = new Map<number, SuspendedSubscription>()
  private readonly _platform: HostPlatform
  private readonly _createRecoveryPoller: RecoveryPollerFactory
  private _transport: IWatcherTransport | null = null
  private _transportDisposables: IDisposable[] = []
  private _restartTimer: NodeJS.Timeout | null = null
  private _restartTimes: number[] = []
  private _exitGeneration = 0
  private _seq = 0
  private _idCounter = 1
  private readonly _allocateId: (() => number) | undefined
  private _broken = false
  private _disposed = false

  constructor(
    private readonly _createTransport: WatcherTransportFactory,
    @ILoggerService loggerService?: ILoggerService,
    options?: WatcherProcessClientOptions,
  ) {
    this._allocateId = options?.allocateId
    this._platform = options?.platform ?? normalizePlatform(process.platform)
    this._createRecoveryPoller = options?.createRecoveryPoller ?? createFsRecoveryPoller
    // Only the no-service fallback (NullLogger) is owned by this client; a
    // logger from ILoggerService is cached/owned by the service.
    this._ownsLogger = loggerService === undefined
    this._logger = createNamedLogger(loggerService, { id: 'fileWatcher', name: 'File Watcher' })
  }

  /** One stable id per FileWatcherMainService instance. */
  allocateId(): number {
    return this._allocateId ? this._allocateId() : this._idCounter++
  }

  async watch(id: number, dir: string, ignore: readonly string[]): Promise<void> {
    const previous = this._desired.get(id)
    this._desired.set(id, { dir, ignore })
    if (this._broken) throw new Error('watcher host is broken (crash loop); watching disabled')

    const suspended = this._suspended.get(id)
    if (suspended && previous !== undefined && previous.dir === dir) {
      // Same target retried while suspended: join the existing suspension
      // instead of piling subscriptions onto a root that is still missing.
      const waiter = new DeferredPromise<void>()
      suspended.waiters.push(waiter)
      this._armPoller(id, suspended)
      return waiter.p
    }
    // A different target supersedes the suspended one: poll the new path and
    // try it immediately rather than waiting a full poll interval.
    if (suspended) this._armPoller(id, suspended)

    const exitGeneration = this._exitGeneration
    try {
      await this._request({ kind: 'subscribe', seq: this._nextSeq(), id, dir, ignore })
      // A runtime error can suspend an id between the request and its ack; a
      // successful ack means the current target is watched, so settle it.
      this._completeSuspensionIfCurrent(id, dir)
    } catch (err) {
      if (
        isRecoverablePathError(err) &&
        this._transport !== null &&
        !this._disposed &&
        !this._broken &&
        this._desired.get(id)?.dir === dir
      ) {
        return this._suspend(id)
      }
      if (exitGeneration !== this._exitGeneration) throw err
      this._abortSuspension(id, toError(err))
      throw err
    }
  }

  async unwatch(id: number): Promise<void> {
    // The poller can outlive the transport (host exit while suspended), so
    // settle it before the early return below.
    this._abortSuspension(id, new Error('watch was cancelled by unwatch'))
    this._desired.delete(id)
    // Nothing to tear down unless a host is actually running.
    if (!this._transport || this._broken) return
    await this._request({ kind: 'unsubscribe', seq: this._nextSeq(), id })
  }

  private _nextSeq(): number {
    return this._seq++
  }

  private _request(msg: WatcherHostRequest): Promise<void> {
    const transport = this._ensureTransport()
    const pending = new DeferredPromise<void>()
    this._pending.set(msg.seq, pending)
    transport.post(msg)
    return pending.p
  }

  private _ensureTransport(): IWatcherTransport {
    if (this._transport) return this._transport
    const transport = this._createTransport()
    this._transport = transport
    this._transportDisposables.push(
      transport.onMessage((msg) => this._onHostMessage(msg)),
      transport.onExit((code) => this._onHostExit(transport, code)),
    )
    return transport
  }

  private _onHostMessage(msg: WatcherHostResponse): void {
    switch (msg.kind) {
      case 'ack': {
        const pending = this._pending.get(msg.seq)
        if (!pending) return
        this._pending.delete(msg.seq)
        if (msg.error !== undefined) pending.error(new Error(msg.error))
        else pending.complete()
        break
      }
      case 'events': {
        this._onFileEvents.fire(msg)
        const desired = this._desired.get(msg.id)
        if (
          desired &&
          msg.events.some(
            (event) =>
              event.type === 'delete' && arePathsEqual(event.path, desired.dir, this._platform),
          )
        ) {
          this._ensureSuspended(msg.id)
        }
        break
      }
      case 'watch-error':
        this._onWatchError.fire(msg)
        if (isRecoverablePathError(msg.error)) this._ensureSuspended(msg.id)
        break
    }
  }

  private _suspend(id: number): Promise<void> {
    let suspended = this._suspended.get(id)
    if (!suspended) {
      suspended = this._createSuspendedSubscription()
      this._suspended.set(id, suspended)
      this._logger.warn(`watch suspended ${this._desired.get(id)?.dir ?? id}; polling for recovery`)
    }
    const waiter = new DeferredPromise<void>()
    suspended.waiters.push(waiter)
    this._armPoller(id, suspended)
    return waiter.p
  }

  /** Suspension with no caller promise (runtime error / root delete). Idempotent. */
  private _ensureSuspended(id: number): void {
    if (this._disposed || this._broken || this._suspended.has(id)) return
    if (!this._desired.has(id)) return
    const suspended = this._createSuspendedSubscription()
    this._suspended.set(id, suspended)
    this._logger.warn(`watch suspended ${this._desired.get(id)?.dir ?? id}; polling for recovery`)
    this._armPoller(id, suspended)
  }

  private _createSuspendedSubscription(): SuspendedSubscription {
    return {
      token: {},
      waiters: [],
      resumeInFlight: false,
      poller: null,
      pollerDir: null,
      pollerGeneration: 0,
    }
  }

  private _armPoller(id: number, suspended: SuspendedSubscription): void {
    if (this._disposed || this._broken || suspended.resumeInFlight) return
    const desired = this._desired.get(id)
    if (!desired) return
    if (suspended.poller !== null && suspended.pollerDir === desired.dir) return
    this._disposePoller(suspended)
    const generation = suspended.pollerGeneration
    try {
      suspended.poller = this._createRecoveryPoller(desired.dir, () =>
        this._onRootAppeared(id, suspended.token, generation),
      )
      suspended.pollerDir = desired.dir
    } catch (err) {
      suspended.poller = null
      suspended.pollerDir = null
      this._logger.warn(`failed to poll watcher root ${desired.dir}`, toError(err).message)
    }
  }

  private _disposePoller(suspended: SuspendedSubscription): void {
    const poller = suspended.poller
    suspended.poller = null
    suspended.pollerDir = null
    suspended.pollerGeneration++
    poller?.dispose()
  }

  private _onRootAppeared(id: number, token: object, generation: number): void {
    const suspended = this._suspended.get(id)
    if (!suspended || suspended.token !== token) return
    if (suspended.pollerGeneration !== generation || suspended.resumeInFlight) return
    this._disposePoller(suspended)
    void this._resume(id, token).catch((err) =>
      this._logger.warn('watcher recovery failed', toError(err).message),
    )
  }

  private async _resume(id: number, token: object): Promise<void> {
    let suspended = this._suspended.get(id)
    if (!suspended || suspended.token !== token || suspended.resumeInFlight) return
    if (this._disposed || this._broken) return

    const target = this._desired.get(id)
    if (!target) {
      this._abortSuspension(id, new Error('watch was cancelled before recovery'))
      return
    }

    suspended.resumeInFlight = true
    const exitGeneration = this._exitGeneration
    try {
      await this._request({
        kind: 'subscribe',
        seq: this._nextSeq(),
        id,
        dir: target.dir,
        ignore: target.ignore,
      })
      suspended = this._suspended.get(id)
      if (!suspended || suspended.token !== token) return
      suspended.resumeInFlight = false
      if (this._isCurrentTarget(id, target.dir)) this._completeSuspension(id, true)
      else this._armPoller(id, suspended)
    } catch (err) {
      suspended = this._suspended.get(id)
      if (!suspended || suspended.token !== token) return
      suspended.resumeInFlight = false
      if (exitGeneration !== this._exitGeneration) {
        // The host died mid-resume; the crash-restart loop owns the transport
        // now, but the root is still missing so keep polling for it.
        this._armPoller(id, suspended)
        return
      }
      if (isRecoverablePathError(err) || !this._isCurrentTarget(id, target.dir)) {
        this._armPoller(id, suspended)
        return
      }
      this._abortSuspension(id, toError(err))
    }
  }

  private _isCurrentTarget(id: number, dir: string): boolean {
    return this._desired.get(id)?.dir === dir
  }

  private _completeSuspensionIfCurrent(id: number, dir: string): void {
    if (!this._isCurrentTarget(id, dir)) return
    this._completeSuspension(id, true)
  }

  private _completeSuspension(id: number, fireRestart: boolean): void {
    const suspended = this._suspended.get(id)
    if (!suspended) return
    this._suspended.delete(id)
    this._disposePoller(suspended)
    for (const waiter of suspended.waiters) waiter.complete()
    if (fireRestart && !this._disposed) this._onDidRestart.fire()
  }

  private _abortSuspension(id: number, err: Error): void {
    const suspended = this._suspended.get(id)
    if (!suspended) return
    this._suspended.delete(id)
    this._disposePoller(suspended)
    for (const waiter of suspended.waiters) waiter.error(err)
  }

  private _abortAllSuspensions(err: Error): void {
    for (const id of Array.from(this._suspended.keys())) this._abortSuspension(id, err)
  }

  private _onHostExit(transport: IWatcherTransport, code: number | undefined): void {
    // A stale exit from a transport we already replaced must not tear down the
    // live one (kill() during restart can race the new spawn).
    if (this._transport !== transport) return
    this._exitGeneration++
    this._dropTransport()
    for (const pending of this._pending.values()) {
      pending.error(new Error(`watcher host exited (code=${code ?? 'unknown'})`))
    }
    this._pending.clear()
    if (this._disposed || this._desired.size === 0) return

    const now = Date.now()
    this._restartTimes = this._restartTimes.filter((t) => now - t < RESTART_WINDOW_MS)
    this._restartTimes.push(now)
    if (this._restartTimes.length > MAX_RESTARTS) {
      this._broken = true
      this._logger.error(
        `watcher host crashed ${this._restartTimes.length} times within ${RESTART_WINDOW_MS}ms; giving up (watching disabled until app restart)`,
      )
      this._abortAllSuspensions(new Error('watcher host is broken (crash loop); watching disabled'))
      return
    }

    this._logger.warn(
      `watcher host exited (code=${code ?? 'unknown'}); restarting and replaying ${this._desired.size} subscription(s)`,
    )
    this._restartTimer = setTimeout(() => {
      this._restartTimer = null
      void this._replay()
    }, RESTART_DELAY_MS)
  }

  private async _replay(): Promise<void> {
    if (this._disposed || this._broken) return
    // Re-read the live desired entry per id: a watch() racing the replay must
    // win, and the host's same-id replace semantics keep duplicates harmless.
    for (const id of Array.from(this._desired.keys())) {
      // Suspended subscriptions are recovered by their own poller; replaying
      // them would just fail against the same missing root.
      if (this._suspended.has(id)) continue
      const entry = this._desired.get(id)
      if (!entry) continue
      try {
        await this._request({
          kind: 'subscribe',
          seq: this._nextSeq(),
          id,
          dir: entry.dir,
          ignore: entry.ignore,
        })
      } catch (err) {
        this._logger.warn(
          `replay watch failed ${entry.dir}`,
          err instanceof Error ? err.message : String(err),
        )
      }
    }
    if (!this._disposed && !this._broken) this._onDidRestart.fire()
  }

  private _dropTransport(): void {
    for (const d of this._transportDisposables) d.dispose()
    this._transportDisposables = []
    this._transport = null
  }

  dispose(): void {
    this._disposed = true
    if (this._restartTimer) {
      clearTimeout(this._restartTimer)
      this._restartTimer = null
    }
    this._abortAllSuspensions(new Error('watcher client disposed'))
    const transport = this._transport
    this._dropTransport()
    transport?.kill()
    for (const pending of this._pending.values()) {
      pending.error(new Error('watcher client disposed'))
    }
    this._pending.clear()
    this._onFileEvents.dispose()
    this._onWatchError.dispose()
    this._onDidRestart.dispose()
    if (this._ownsLogger) this._logger.dispose()
  }
}
