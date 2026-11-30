/*---------------------------------------------------------------------------------------------
 *  Tests for packages/platform/src/opener/openerService.ts
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest'
import { URI } from '../../base/uri.js'
import {
  extractSelection,
  parseSelectionFragment,
  withSelection,
} from '../../opener/openerService.js'

describe('withSelection', () => {
  const file = URI.file('/some/file.ts')

  it('encodes a single position', () => {
    expect(withSelection(file, { startLineNumber: 73, startColumn: 84 }).fragment).toBe('73,84')
  })

  it('encodes a range', () => {
    expect(
      withSelection(file, {
        startLineNumber: 73,
        startColumn: 84,
        endLineNumber: 83,
        endColumn: 52,
      }).fragment,
    ).toBe('73,84-83,52')
  })

  it('omits the end column when absent', () => {
    expect(
      withSelection(file, { startLineNumber: 73, startColumn: 84, endLineNumber: 83 }).fragment,
    ).toBe('73,84-83')
  })
})

describe('extractSelection', () => {
  const base = URI.file('/some/file.ts')

  it('parses line only', () => {
    const { selection, uri } = extractSelection(base.with({ fragment: '73' }))
    expect(selection).toEqual({ startLineNumber: 73, startColumn: 1 })
    expect(uri.fragment).toBe('')
  })

  it('parses an L-prefixed line', () => {
    expect(extractSelection(base.with({ fragment: 'L73' })).selection).toEqual({
      startLineNumber: 73,
      startColumn: 1,
    })
  })

  it('parses line and column', () => {
    expect(extractSelection(base.with({ fragment: '73,84' })).selection).toEqual({
      startLineNumber: 73,
      startColumn: 84,
    })
  })

  it('parses a full range', () => {
    expect(extractSelection(base.with({ fragment: 'L73,84-L83,52' })).selection).toEqual({
      startLineNumber: 73,
      startColumn: 84,
      endLineNumber: 83,
      endColumn: 52,
    })
  })

  it('defaults the end column to 1 when only the end line is given', () => {
    expect(extractSelection(base.with({ fragment: '73-83' })).selection).toEqual({
      startLineNumber: 73,
      startColumn: 1,
      endLineNumber: 83,
      endColumn: 1,
    })
  })

  it('returns no selection and the untouched URI for a non-position fragment', () => {
    const uri = base.with({ fragment: 'section-heading' })
    const result = extractSelection(uri)
    expect(result.selection).toBeUndefined()
    expect(result.uri.fragment).toBe('section-heading')
  })

  it('round-trips with withSelection', () => {
    const selection = { startLineNumber: 10, startColumn: 5, endLineNumber: 12, endColumn: 3 }
    expect(extractSelection(withSelection(base, selection)).selection).toEqual(selection)
  })

  it('does not truncate a fragment with trailing junk', () => {
    const uri = base.with({ fragment: 'L12abc' })
    const result = extractSelection(uri)
    expect(result.selection).toBeUndefined()
    expect(result.uri.fragment).toBe('L12abc')
  })
})

describe('parseSelectionFragment', () => {
  it('parses the accepted forms', () => {
    expect(parseSelectionFragment('73')).toEqual({ startLineNumber: 73, startColumn: 1 })
    expect(parseSelectionFragment('L73')).toEqual({ startLineNumber: 73, startColumn: 1 })
    expect(parseSelectionFragment('73,84')).toEqual({ startLineNumber: 73, startColumn: 84 })
    expect(parseSelectionFragment('73-83')).toEqual({
      startLineNumber: 73,
      startColumn: 1,
      endLineNumber: 83,
      endColumn: 1,
    })
    expect(parseSelectionFragment('L73,84-L83,52')).toEqual({
      startLineNumber: 73,
      startColumn: 84,
      endLineNumber: 83,
      endColumn: 52,
    })
  })

  it('rejects non-locations and invalid ranges', () => {
    expect(parseSelectionFragment('section-heading')).toBeUndefined()
    expect(parseSelectionFragment('2026')).toEqual({ startLineNumber: 2026, startColumn: 1 })
    expect(parseSelectionFragment('L1abc')).toBeUndefined()
    expect(parseSelectionFragment('L0')).toBeUndefined()
    expect(parseSelectionFragment('0,1')).toBeUndefined()
    expect(parseSelectionFragment('L9-3')).toBeUndefined()
    expect(parseSelectionFragment('L12,0')).toBeUndefined()
    expect(parseSelectionFragment('')).toBeUndefined()
  })
})
