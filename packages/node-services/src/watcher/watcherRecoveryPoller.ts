/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Recovery poller for suspended watcher subscriptions. WatcherProcessClient arms
 *  one of these when a root disappears (ENOENT/ENOTDIR) and resubscribes once the
 *  path is a directory again. `fs.watchFile` only fires its listener when the
 *  stat result changes, which is exactly the missing → present transition; zeroed
 *  ctime/ino is Node's sentinel for "stat failed".
 *
 *  Deliberately not recursive and non-persistent: one watchFile handle per
 *  suspended root, and it never keeps the process alive.
 *--------------------------------------------------------------------------------------------*/

import { unwatchFile, watchFile, type Stats } from 'node:fs'
import type { IDisposable } from '@universe-editor/platform'

export const RECOVERY_POLL_INTERVAL_MS = 5_000

export type RecoveryPollerFactory = (path: string, onAppear: () => void) => IDisposable

/** Test seam: the two node:fs calls, swappable without touching real timers. */
export interface RecoveryPollerFs {
  watchFile(
    path: string,
    options: { persistent: boolean; interval: number },
    listener: (curr: Stats, prev: Stats) => void,
  ): void
  unwatchFile(path: string, listener: (curr: Stats, prev: Stats) => void): void
}

const nodeFs: RecoveryPollerFs = { watchFile, unwatchFile }

function isMissingStats(stats: Stats): boolean {
  return stats.ctimeMs === 0 && stats.ino === 0
}

export function createFsRecoveryPoller(
  path: string,
  onAppear: () => void,
  fs: RecoveryPollerFs = nodeFs,
): IDisposable {
  let wasMissing = true
  const listener = (curr: Stats, prev: Stats): void => {
    const missing = isMissingStats(curr)
    // ENOTDIR surfaces as a path that exists but is not a directory, so require
    // a directory (not just existence) before declaring the root usable again.
    const appeared =
      !missing && curr.isDirectory() && (wasMissing || !prev.isDirectory() || isMissingStats(prev))
    wasMissing = missing
    if (appeared) onAppear()
  }
  fs.watchFile(path, { persistent: false, interval: RECOVERY_POLL_INTERVAL_MS }, listener)
  return {
    dispose: () => fs.unwatchFile(path, listener),
  }
}
