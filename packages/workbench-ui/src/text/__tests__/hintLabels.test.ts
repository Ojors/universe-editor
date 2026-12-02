/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest'
import { DEFAULT_HINT_CHARS, generateHintLabels, sanitizeHintChars } from '../hintLabels.js'

describe('generateHintLabels', () => {
  it('returns nothing for non-positive counts', () => {
    expect(generateHintLabels(0)).toEqual([])
    expect(generateHintLabels(-3)).toEqual([])
  })

  it('uses single chars while they suffice', () => {
    expect(generateHintLabels(3, 'abc')).toEqual(['a', 'b', 'c'])
  })

  it('gives a single link a non-empty one-char label', () => {
    expect(generateHintLabels(1, 'abc')).toEqual(['a'])
    expect(generateHintLabels(1)).toEqual(['a'])
  })

  it('matches vimium spread: two chars, three links', () => {
    expect(generateHintLabels(3, 'ab')).toEqual(['aa', 'b', 'ab'])
  })

  it('produces exactly `count` labels', () => {
    for (const n of [1, 5, 9, 10, 50, 81, 82, 200]) {
      expect(generateHintLabels(n)).toHaveLength(n)
    }
  })

  it('produces unique labels', () => {
    const labels = generateHintLabels(200)
    expect(new Set(labels).size).toBe(labels.length)
  })

  it('is prefix-free: no label is a prefix of another', () => {
    const labels = generateHintLabels(200)
    for (const a of labels) {
      for (const b of labels) {
        if (a === b) continue
        expect(b.startsWith(a)).toBe(false)
      }
    }
  })

  it('only uses characters from the charset', () => {
    const labels = generateHintLabels(100)
    const allowed = new Set(DEFAULT_HINT_CHARS)
    for (const label of labels) {
      for (const ch of label) expect(allowed.has(ch)).toBe(true)
    }
  })

  it('falls back to the default charset when given fewer than two chars', () => {
    expect(generateHintLabels(3, '')).toEqual(generateHintLabels(3))
    expect(generateHintLabels(3, 'x')).toEqual(generateHintLabels(3))
  })

  it('keeps astral characters whole', () => {
    const labels = generateHintLabels(5, '😀😁')
    expect(labels).toHaveLength(5)
    for (const label of labels) {
      expect(Array.from(label).every((ch) => ch === '😀' || ch === '😁')).toBe(true)
    }
  })
})

describe('sanitizeHintChars', () => {
  it('keeps a usable charset as-is', () => {
    expect(sanitizeHintChars('abc')).toBe('abc')
  })

  it('removes duplicates and whitespace', () => {
    expect(sanitizeHintChars('a a\tb c')).toBe('abc')
  })

  it('falls back to the home row for missing or too-small charsets', () => {
    expect(sanitizeHintChars(undefined)).toBe(DEFAULT_HINT_CHARS)
    expect(sanitizeHintChars('')).toBe(DEFAULT_HINT_CHARS)
    expect(sanitizeHintChars('  ')).toBe(DEFAULT_HINT_CHARS)
    expect(sanitizeHintChars('a a')).toBe(DEFAULT_HINT_CHARS)
  })
})
