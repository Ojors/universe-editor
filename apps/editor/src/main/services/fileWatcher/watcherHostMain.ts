/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Entry point of the watcher utility process (its own electron-vite main
 *  input, forked via `utilityProcess.fork` by watcherUtilityTransport). Bridges
 *  `process.parentPort` to the transport-agnostic WatcherHost.
 *--------------------------------------------------------------------------------------------*/

import { WatcherHost } from '@universe-editor/node-services'
import type { WatcherHostRequest } from '@universe-editor/platform'
import { loadWindowsWatcher } from './windowsWatcherBinding.js'

// `process.parentPort` only exists inside an Electron utility process.
const parentPort = (
  process as unknown as {
    parentPort: {
      postMessage(message: unknown): void
      on(event: 'message', listener: (e: { data: unknown }) => void): void
    }
  }
).parentPort

const watcher =
  process.platform === 'win32' && process.arch === 'x64'
    ? loadWindowsWatcher(process.argv[2] ?? '')
    : undefined
if (watcher) console.info('已加载修复版 Windows Parcel Watcher（2.6.0）')
const host = new WatcherHost((msg) => parentPort.postMessage(msg), watcher)

parentPort.on('message', (e) => {
  void host.handle(e.data as WatcherHostRequest)
})
