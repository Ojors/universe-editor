/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Prefix matching for a multi-character flash label. Labels are prefix-free,
 *  so the first label equal to the typed text is the only possible pick.
 *--------------------------------------------------------------------------------------------*/

import type { FlashTarget } from './flashTypes.js'

export function flashLabelMatches(targets: readonly FlashTarget[], typed: string): FlashTarget[] {
  if (typed.length === 0) return [...targets]
  return targets.filter((target) => target.label.startsWith(typed))
}

/** The picked target, or null while the typed text is still a prefix. */
export function completeFlashLabel(
  targets: readonly FlashTarget[],
  typed: string,
): FlashTarget | null {
  if (typed.length === 0) return null
  const matches = flashLabelMatches(targets, typed)
  const only = matches.length === 1 ? matches[0] : undefined
  return only !== undefined && only.label === typed ? only : null
}
