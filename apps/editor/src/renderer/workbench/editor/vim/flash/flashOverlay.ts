/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Per-editor flash label layer. Labels live in an absolutely positioned DOM
 *  overlay so they never join the text layout (Monaco's injected text would
 *  reflow the line). Match highlighting uses a decorations collection.
 *--------------------------------------------------------------------------------------------*/

import type { VimEditor } from '../vimTypes.js'
import type { FlashTarget } from './flashTypes.js'
import './vimFlash.css'

export interface FlashOverlay {
  render(targets: readonly FlashTarget[], typed: string): void
  clear(): void
  dispose(): void
}

export function createFlashOverlay(editor: VimEditor): FlashOverlay {
  const containerNode = editor.getContainerDomNode()
  const doc = containerNode.ownerDocument
  const container = doc.createElement('div')
  container.className = 'vim-flash-overlay'
  container.setAttribute('aria-hidden', 'true')
  containerNode.appendChild(container)
  const decorations = editor.createDecorationsCollection()
  let disposed = false

  function render(targets: readonly FlashTarget[], typed: string): void {
    if (disposed) return
    container.replaceChildren()
    const nextDecorations: {
      range: {
        startLineNumber: number
        startColumn: number
        endLineNumber: number
        endColumn: number
      }
      options: { inlineClassName: string }
    }[] = []
    for (const target of targets) {
      if (target.length > 0) {
        nextDecorations.push({
          range: {
            startLineNumber: target.line,
            startColumn: target.column,
            endLineNumber: target.line,
            endColumn: target.column + target.length,
          },
          options: { inlineClassName: 'vim-flash-match' },
        })
      }
      const position = editor.getScrolledVisiblePosition?.({
        lineNumber: target.line,
        column: target.column,
      })
      if (position === null || position === undefined) continue
      const label = doc.createElement('span')
      label.className = 'vim-flash-label'
      label.dataset.flashLabel = target.label
      if (typed.length > 0 && target.label.startsWith(typed)) {
        const prefix = doc.createElement('span')
        prefix.className = 'vim-flash-label-prefix'
        prefix.textContent = typed
        label.append(prefix, target.label.slice(typed.length))
      } else {
        label.textContent = target.label
      }
      // Cover the match itself: the line box from getScrolledVisiblePosition is
      // exactly where the glyphs sit, so no offset or flip is needed.
      label.style.left = `${position.left}px`
      label.style.top = `${position.top}px`
      label.style.height = `${position.height}px`
      container.appendChild(label)
    }
    try {
      decorations.set(nextDecorations)
    } catch {
      /* editor already disposed */
    }
  }

  // Dispose must still release the decoration after flipping `disposed`; the
  // public clear() is guarded so it stays a no-op once torn down.
  function clearRendered(): void {
    container.replaceChildren()
    try {
      decorations.clear()
    } catch {
      /* editor already disposed */
    }
  }

  function clear(): void {
    if (disposed) return
    clearRendered()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    clearRendered()
    try {
      container.remove()
    } catch {
      /* document already torn down */
    }
  }

  return { render, clear, dispose }
}
