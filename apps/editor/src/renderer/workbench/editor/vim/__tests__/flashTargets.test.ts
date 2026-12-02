/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest'
import { collectFlashTargets } from '../flash/flashTargets.js'
import { completeFlashLabel, flashLabelMatches } from '../flash/flashLabelState.js'
import type { FlashEditorSource, FlashTarget } from '../flash/flashTypes.js'
import type { VimRange } from '../vimTypes.js'

function source(lines: readonly string[], ranges?: readonly VimRange[]): FlashEditorSource {
  return {
    getModel: () => ({
      getLineCount: () => lines.length,
      getLineContent: (line) => lines[line - 1] ?? '',
      getValueInRange: () => '',
      getEOL: () => '\n',
    }),
    getVisibleRanges: () =>
      ranges ?? [
        {
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: lines.length,
          endColumn: (lines[lines.length - 1] ?? '').length + 1,
        },
      ],
  }
}

const search = (
  pattern: string,
  extra: Partial<{ caseSensitive: boolean; wholeWord: boolean }> = {},
) => ({ type: 'search' as const, pattern, caseSensitive: true, wholeWord: false, ...extra })

describe('collectFlashTargets — search', () => {
  it('collects every visible match with 1-based columns', () => {
    const targets = collectFlashTargets({
      editors: [source(['foo foo', 'xx foo'])],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo'),
    })
    expect(targets.map((t) => [t.line, t.column, t.landingColumn])).toEqual([
      [1, 1, 1],
      [1, 5, 5],
      [2, 4, 4],
    ])
  })

  it('honours case sensitivity and whole-word matching', () => {
    const insensitive = collectFlashTargets({
      editors: [source(['Foo foo'])],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo', { caseSensitive: false }),
    })
    expect(insensitive).toHaveLength(2)

    const wholeWord = collectFlashTargets({
      editors: [source(['foo fooBar foo'])],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo', { wholeWord: true }),
    })
    expect(wholeWord.map((t) => t.column)).toEqual([1, 12])
  })

  it('only scans visible ranges and clamps matches at the edges', () => {
    const targets = collectFlashTargets({
      editors: [
        source(
          ['foo foo foo'],
          [{ startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 12 }],
        ),
      ],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo'),
    })
    expect(targets.map((t) => t.column)).toEqual([5, 9])
  })

  it('deduplicates word-wrap ranges that cover the same match', () => {
    const ranges: VimRange[] = [
      { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 8 },
      { startLineNumber: 1, startColumn: 5, endLineNumber: 1, endColumn: 8 },
    ]
    const targets = collectFlashTargets({
      editors: [source(['foo foo'], ranges)],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo'),
    })
    expect(targets.map((t) => t.column)).toEqual([1, 5])
  })
})

describe('collectFlashTargets — find', () => {
  it('labels forward f matches on the origin line and skips the cursor position', () => {
    const targets = collectFlashTargets({
      editors: [source(['xxaxxa', 'axxa'])],
      origin: { line: 1, column: 2 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: { type: 'find', motion: 'f', char: 'a' },
    })
    expect(targets.map((t) => [t.line, t.column, t.landingColumn])).toEqual([
      [1, 3, 3],
      [1, 6, 6],
    ])
  })

  it('lands before the match for t and skips the adjacent no-op', () => {
    const targets = collectFlashTargets({
      editors: [source(['xxaxxa'])],
      origin: { line: 1, column: 2 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: { type: 'find', motion: 't', char: 'a' },
    })
    expect(targets.map((t) => [t.column, t.landingColumn])).toEqual([[6, 5]])
  })

  it('labels backward F matches only and lands on the match', () => {
    const targets = collectFlashTargets({
      editors: [source(['axxaxx'])],
      origin: { line: 1, column: 5 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: { type: 'find', motion: 'F', char: 'a' },
    })
    expect(targets.map((t) => t.column)).toEqual([1, 4])
  })

  it('lands after the match for T and skips the adjacent no-op', () => {
    const targets = collectFlashTargets({
      editors: [source(['axxaxx'])],
      origin: { line: 1, column: 5 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: { type: 'find', motion: 'T', char: 'a' },
    })
    expect(targets.map((t) => [t.column, t.landingColumn])).toEqual([[1, 2]])
  })
})

describe('collectFlashTargets — scope and labels', () => {
  it('stops at the source editor when crossSplit is off', () => {
    const targets = collectFlashTargets({
      editors: [source(['foo']), source(['foo'])],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo'),
    })
    expect(targets.map((t) => t.editorIndex)).toEqual([0])
  })

  it('uses later editors when crossSplit is on', () => {
    const targets = collectFlashTargets({
      editors: [source(['foo']), source(['foo'])],
      origin: { line: 1, column: 1 },
      crossSplit: true,
      maxTargets: 100,
      labelChars: 'abc',
      kind: search('foo'),
    })
    expect(targets.map((t) => t.editorIndex)).toEqual([0, 1])
  })

  it('assigns unique prefix-free labels', () => {
    const targets = collectFlashTargets({
      editors: [source(['a a a a a a a a a a a a'])],
      origin: { line: 1, column: 1 },
      crossSplit: false,
      maxTargets: 100,
      labelChars: 'ab',
      kind: search('a'),
    })
    expect(new Set(targets.map((t) => t.label)).size).toBe(targets.length)
    for (const a of targets) {
      for (const b of targets) {
        if (a === b) continue
        expect(b.label.startsWith(a.label)).toBe(false)
      }
    }
  })

  it('keeps the nearest source targets when maxTargets truncates', () => {
    const targets = collectFlashTargets({
      editors: [source(['a a a a a a'])],
      origin: { line: 1, column: 9 },
      crossSplit: false,
      maxTargets: 2,
      labelChars: 'abc',
      kind: search('a'),
    })
    expect(targets.map((t) => t.column)).toEqual([7, 9])
  })
})

describe('flash label state', () => {
  const targets: FlashTarget[] = [
    { editorIndex: 0, line: 1, column: 1, length: 1, landingColumn: 1, label: 'aa' },
    { editorIndex: 0, line: 2, column: 1, length: 1, landingColumn: 1, label: 'ab' },
    { editorIndex: 0, line: 3, column: 1, length: 1, landingColumn: 1, label: 'b' },
  ]

  it('narrows by prefix and completes only on an exact label', () => {
    expect(flashLabelMatches(targets, '').map((t) => t.label)).toEqual(['aa', 'ab', 'b'])
    expect(flashLabelMatches(targets, 'a').map((t) => t.label)).toEqual(['aa', 'ab'])
    expect(completeFlashLabel(targets, 'a')).toBeNull()
    expect(completeFlashLabel(targets, 'aa')?.label).toBe('aa')
    expect(completeFlashLabel(targets, 'ab')?.label).toBe('ab')
    expect(completeFlashLabel(targets, 'b')?.label).toBe('b')
    expect(completeFlashLabel(targets, '')).toBeNull()
    expect(completeFlashLabel(targets, 'z')).toBeNull()
  })
})
