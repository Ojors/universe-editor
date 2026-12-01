/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Concurrency / overflow decisions for trigger runs. This class only tracks slots and
 *  queues; it never executes anything. Callers start the returned items themselves.
 *--------------------------------------------------------------------------------------------*/

import { TRIGGER_DEFAULTS, type TriggerOverflow } from './types.js'

export interface RunQueueItem {
  readonly runId: string
  readonly triggerKey: string
  /** Workspace comparison key; absent = no workspace-wide cap applies. */
  readonly workspaceKey?: string
}

export interface RunQueueOptions {
  readonly concurrency: number
  readonly overflow: TriggerOverflow
  readonly queueLimit?: number
}

export type RunQueueEnqueueResult<T extends RunQueueItem> =
  | { readonly status: 'started'; readonly item: T }
  | { readonly status: 'queued'; readonly item: T }
  | { readonly status: 'dropped'; readonly item: T }
  | { readonly status: 'dropped-oldest'; readonly item: T; readonly dropped: T }

export interface RunQueueStats {
  readonly running: number
  readonly queued: number
}

interface QueuedEntry<T extends RunQueueItem> {
  readonly item: T
  readonly options: RunQueueOptions
}

interface TriggerQueue<T extends RunQueueItem> {
  readonly items: QueuedEntry<T>[]
}

interface RunningEntry {
  readonly triggerKey: string
  /** Explicitly `string | undefined` so exactOptionalPropertyTypes is not involved. */
  readonly workspaceKey: string | undefined
}

function normalizeConcurrency(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.max(1, Math.floor(value))
}

export class RunQueue<T extends RunQueueItem = RunQueueItem> {
  private readonly _running = new Map<string, RunningEntry>()
  private readonly _queues = new Map<string, TriggerQueue<T>>()
  private readonly _workspaceLimits = new Map<string, number>()
  private _globalLimit: number

  constructor(globalLimit: number = TRIGGER_DEFAULTS.maxConcurrentRuns) {
    this._globalLimit = Math.max(0, Math.floor(globalLimit))
  }

  enqueue(item: T, options: RunQueueOptions): RunQueueEnqueueResult<T> {
    const concurrency = normalizeConcurrency(options.concurrency)
    if (this._canStart(item, concurrency)) {
      this._markRunning(item)
      return { status: 'started', item }
    }
    if (options.overflow === 'drop') return { status: 'dropped', item }

    const queueLimit = Math.max(0, Math.floor(options.queueLimit ?? TRIGGER_DEFAULTS.queueLimit))
    if (queueLimit === 0) return { status: 'dropped', item }
    const queue = this._queues.get(item.triggerKey) ?? { items: [] }
    this._queues.set(item.triggerKey, queue)
    if (queue.items.length >= queueLimit) {
      const dropped = queue.items.shift()
      queue.items.push({ item, options })
      if (dropped === undefined) return { status: 'queued', item }
      return { status: 'dropped-oldest', item, dropped: dropped.item }
    }
    queue.items.push({ item, options })
    return { status: 'queued', item }
  }

  /** Frees the run's slot and returns every item that may start now. */
  complete(runId: string): T[] {
    this._running.delete(runId)
    return this._drain()
  }

  /** Clears queued (not running) items; returns how many were discarded. */
  clear(triggerKey?: string): number {
    if (triggerKey !== undefined) {
      const queue = this._queues.get(triggerKey)
      if (queue === undefined) return 0
      const cleared = queue.items.length
      queue.items.length = 0
      return cleared
    }
    let cleared = 0
    for (const queue of this._queues.values()) {
      cleared += queue.items.length
      queue.items.length = 0
    }
    return cleared
  }

  /**
   * Removes queued (not running) items matching `predicate` and returns them in
   * queue order. Pausing a trigger uses this to drop automatic events while
   * keeping explicit manual runs.
   */
  remove(triggerKey: string, predicate: (item: T) => boolean): T[] {
    const queue = this._queues.get(triggerKey)
    if (queue === undefined) return []
    const removed: T[] = []
    for (let index = queue.items.length - 1; index >= 0; index--) {
      const entry = queue.items[index]
      if (entry === undefined || !predicate(entry.item)) continue
      queue.items.splice(index, 1)
      removed.push(entry.item)
    }
    if (queue.items.length === 0) this._queues.delete(triggerKey)
    return removed.reverse()
  }

  setGlobalLimit(limit: number): T[] {
    this._globalLimit = Math.max(0, Math.floor(limit))
    return this._drain()
  }

  /**
   * Sets (or clears with `undefined`) one workspace's cap and returns every item
   * that may start now. Running runs are never stopped by a lowered cap.
   */
  setWorkspaceLimit(workspaceKey: string, limit: number | undefined): T[] {
    if (limit === undefined) this._workspaceLimits.delete(workspaceKey)
    else this._workspaceLimits.set(workspaceKey, Math.max(0, Math.floor(limit)))
    return this._drain()
  }

  /** Per-trigger stats; without `triggerKey`, totals across all triggers. */
  stats(triggerKey?: string): RunQueueStats {
    if (triggerKey !== undefined) {
      return { running: this._runningFor(triggerKey), queued: this._queuedFor(triggerKey) }
    }
    let queued = 0
    for (const queue of this._queues.values()) queued += queue.items.length
    return { running: this._running.size, queued }
  }

  private _runningFor(triggerKey: string): number {
    let count = 0
    for (const entry of this._running.values()) {
      if (entry.triggerKey === triggerKey) count++
    }
    return count
  }

  private _runningForWorkspace(workspaceKey: string): number {
    let count = 0
    for (const entry of this._running.values()) {
      if (entry.workspaceKey === workspaceKey) count++
    }
    return count
  }

  private _queuedFor(triggerKey: string): number {
    return this._queues.get(triggerKey)?.items.length ?? 0
  }

  private _canStart(item: T, concurrency: number): boolean {
    if (this._running.size >= this._globalLimit) return false
    if (this._runningFor(item.triggerKey) >= concurrency) return false
    const workspaceKey = item.workspaceKey
    if (workspaceKey === undefined) return true
    const limit = this._workspaceLimits.get(workspaceKey)
    return limit === undefined || this._runningForWorkspace(workspaceKey) < limit
  }

  private _markRunning(item: T): void {
    this._running.set(item.runId, {
      triggerKey: item.triggerKey,
      workspaceKey: item.workspaceKey,
    })
  }

  private _drain(): T[] {
    const started: T[] = []
    for (const queue of this._queues.values()) {
      while (queue.items.length > 0) {
        const next = queue.items[0]
        if (next === undefined || !this._canStart(next.item, next.options.concurrency)) break
        queue.items.shift()
        this._markRunning(next.item)
        started.push(next.item)
      }
    }
    return started
  }
}
