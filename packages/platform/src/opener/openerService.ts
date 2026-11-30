/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Inspired by VSCode's IOpenerService (platform/opener/common/opener.ts).
 *
 *  A single entry point for "open this target" — a web address, a file URI (with
 *  an optional line/column encoded in the fragment), or a `command:` URI. The
 *  service delegates to registered openers in newest-first order; the first that
 *  reports it handled the target wins. The concrete openers (external / command /
 *  file) live in the renderer, since locating a position needs the editor stack.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../base/lifecycle.js'
import { URI } from '../base/uri.js'
import { createDecorator } from '../di/instantiation.js'

/** A text selection, 1-based (matching Monaco's line/column convention). */
export interface ITextEditorSelection {
  readonly startLineNumber: number
  readonly startColumn: number
  readonly endLineNumber?: number
  readonly endColumn?: number
}

export interface IOpenerOptions {
  /** Open the editor to the side of the currently active one. */
  readonly openToSide?: boolean
  /** Open the editor in an auxiliary window instead of the active group. */
  readonly openInNewWindow?: boolean
  /**
   * Allow `command:` URIs to run. `true` permits any command; an array is a
   * whitelist of allowed command ids; falsy (the default) blocks all commands.
   * Mirrors VSCode's markdown `isTrusted` gate — untrusted content (e.g. AI
   * output) must never execute arbitrary commands.
   */
  readonly allowCommands?: boolean | readonly string[]
  /** The open was triggered by a user gesture (click/keyboard) rather than API. */
  readonly fromUserGesture?: boolean
}

export interface IOpener {
  /** Return `true` when this opener handled the target, `false` to pass it on. */
  open(target: URI | string, options?: IOpenerOptions): Promise<boolean>
}

export interface IOpenerService {
  readonly _serviceBrand: undefined

  /** Register a participant that can handle open(). Newest-registered runs first. */
  registerOpener(opener: IOpener): IDisposable

  /**
   * Open a resource: a web address, a document URI (line/column encoded in the
   * fragment as `#L{line},{col}`), or a `command:` URI. Resolves to whether some
   * opener handled it.
   */
  open(target: URI | string, options?: IOpenerOptions): Promise<boolean>
}

export const IOpenerService = createDecorator<IOpenerService>('openerService')

/**
 * Encode a selection into the URI fragment as `startLine,startCol[-endLine[,endCol]]`
 * (1-based). Callers MUST run {@link extractSelection} to strip it again before
 * handing the URI to anything selection-unaware.
 */
export function withSelection(uri: URI, selection: ITextEditorSelection): URI {
  const end = selection.endLineNumber
    ? `-${selection.endLineNumber}${selection.endColumn ? `,${selection.endColumn}` : ''}`
    : ''
  return uri.with({ fragment: `${selection.startLineNumber},${selection.startColumn}${end}` })
}

// Whole-fragment match: a heading anchor (`section`, `2026`) or trailing junk
// (`L12abc`) must not be mistaken for a line location.
const SELECTION_FRAGMENT_RE = /^L?(\d+)(?:,(\d+))?(?:-L?(\d+)(?:,(\d+))?)?$/

/**
 * Parse a pure selection fragment (1-based, `L` prefix optional):
 *   `73`   `L73`   `73,84`   `73-83`   `L73,84-L83,52`
 * Returns `undefined` unless the whole fragment is a valid location with
 * positive line/column values and a non-decreasing end line.
 */
export function parseSelectionFragment(fragment: string): ITextEditorSelection | undefined {
  const match = SELECTION_FRAGMENT_RE.exec(fragment)
  if (!match) return undefined
  const startLineNumber = parseInt(match[1]!, 10)
  const startColumn = match[2] ? parseInt(match[2], 10) : 1
  const endLineNumber = match[3] ? parseInt(match[3], 10) : undefined
  const endColumn = match[4] ? parseInt(match[4], 10) : undefined
  if (startLineNumber < 1 || startColumn < 1) return undefined
  if (endLineNumber !== undefined && endLineNumber < startLineNumber) return undefined
  if (endColumn !== undefined && endColumn < 1) return undefined
  return {
    startLineNumber,
    startColumn,
    ...(endLineNumber !== undefined ? { endLineNumber } : {}),
    ...(endLineNumber !== undefined ? { endColumn: endColumn ?? 1 } : {}),
  }
}

/**
 * Pull a selection out of a URI fragment (see {@link parseSelectionFragment}).
 * Returns the parsed selection (if any) and the URI with the fragment stripped
 * only when the fragment was a location; non-location fragments are preserved.
 */
export function extractSelection(uri: URI): {
  selection: ITextEditorSelection | undefined
  uri: URI
} {
  const selection = parseSelectionFragment(uri.fragment)
  return selection === undefined
    ? { selection: undefined, uri }
    : { selection, uri: uri.with({ fragment: '' }) }
}
