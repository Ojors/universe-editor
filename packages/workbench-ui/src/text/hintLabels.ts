/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Vim-style hint labels: a breadth-first expansion of a k-ary prefix tree
 *  (k = charset length). A queue holds candidate labels and an `offset` cursor
 *  marks how many have been expanded into internal nodes. An expanded label
 *  becomes a prefix of its children, so it is never handed out as a leaf — no
 *  label is a prefix of another (unambiguous incremental matching). Labels are
 *  built reversed then sorted+reversed back so short labels spread evenly.
 *
 *  Shared by the markdown link hints and the Vim flash label jump.
 *--------------------------------------------------------------------------------------------*/

/** Home-row keys: fast to type, no finger leaves the base position. */
export const DEFAULT_HINT_CHARS = 'asdfghjkl'

/**
 * Generate `count` prefix-free hint labels from `chars`. Pure; the result is
 * stable for stable inputs. Returns an empty array for `count <= 0`.
 */
export function generateHintLabels(count: number, chars: string = DEFAULT_HINT_CHARS): string[] {
  if (count <= 0) return []
  const charset = Array.from(chars).length > 1 ? chars : DEFAULT_HINT_CHARS
  const hints: string[] = ['']
  let offset = 0
  // Expand until enough leaves remain in the queue (queue length minus the
  // already-expanded prefixes before `offset`). The `length === 1` guard forces
  // the first expansion even for a single link, so it never gets the empty label.
  while (hints.length - offset < count || hints.length === 1) {
    const prefix = hints[offset++] ?? ''
    for (const ch of charset) hints.push(ch + prefix)
  }
  const leaves = hints.slice(offset, offset + count)
  leaves.sort()
  return leaves.map((s) => reverse(s))
}

/**
 * Normalize a user-provided charset: strip whitespace and duplicates, and fall
 * back to the home row when fewer than two usable characters remain.
 */
export function sanitizeHintChars(chars: string | undefined): string {
  if (chars === undefined) return DEFAULT_HINT_CHARS
  const seen = new Set<string>()
  let out = ''
  for (const ch of chars) {
    if (/\s/.test(ch) || seen.has(ch)) continue
    seen.add(ch)
    out += ch
  }
  return Array.from(out).length > 1 ? out : DEFAULT_HINT_CHARS
}

function reverse(s: string): string {
  // Code points, not UTF-16 units: an astral charset must not split into lone surrogates.
  return Array.from(s).reverse().join('')
}
