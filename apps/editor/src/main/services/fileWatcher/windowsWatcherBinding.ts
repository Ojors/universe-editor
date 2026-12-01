import { createRequire } from 'node:module'
import { isAbsolute } from 'node:path'
import type { subscribe } from '@parcel/watcher'

const require = createRequire(import.meta.url)

export function loadWindowsWatcher(addonPath: string, load: (id: string) => unknown = require) {
  if (!isAbsolute(addonPath)) throw new Error('Windows watcher addon path must be absolute')
  const version = (load('@parcel/watcher/package.json') as { version?: string }).version
  if (version !== '2.6.0') throw new Error(`Windows watcher wrapper version mismatch: ${version}`)
  const binding = load(addonPath) as { universeWindowsWatcher?: number }
  if (binding.universeWindowsWatcher !== 1) {
    throw new Error('Windows watcher binary does not contain the subscription lifetime fix')
  }
  const { createWrapper } = load('@parcel/watcher/wrapper.js') as {
    createWrapper(binding: unknown): { subscribe: typeof subscribe }
  }
  return createWrapper(binding)
}
