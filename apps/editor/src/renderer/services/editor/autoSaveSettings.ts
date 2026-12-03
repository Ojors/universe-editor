/*---------------------------------------------------------------------------------------------
 *  Parse `files.autoSave` / `files.autoSaveDelay` into the values the auto-save
 *  contribution runs on. Kept pure so the JSON edge cases are unit-testable.
 *--------------------------------------------------------------------------------------------*/

export const AUTO_SAVE_MODE_KEY = 'files.autoSave'
export const AUTO_SAVE_DELAY_KEY = 'files.autoSaveDelay'
export const DEFAULT_AUTO_SAVE_DELAY_MS = 1000
export const MIN_AUTO_SAVE_DELAY_MS = 100

const MAX_AUTO_SAVE_DELAY_MS = 2_147_483_647

export type AutoSaveMode = 'off' | 'afterDelay' | 'onFocusChange'

export function parseAutoSaveMode(value: unknown): AutoSaveMode {
  return value === 'afterDelay' || value === 'onFocusChange' ? value : 'off'
}

export function parseAutoSaveDelay(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_AUTO_SAVE_DELAY_MS
  return Math.min(MAX_AUTO_SAVE_DELAY_MS, Math.max(MIN_AUTO_SAVE_DELAY_MS, Math.floor(value)))
}
