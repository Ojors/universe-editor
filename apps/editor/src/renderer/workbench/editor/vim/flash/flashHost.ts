/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Flash host: keeps one label overlay per participating editor, follows
 *  scroll/layout changes, and focuses the editor a picked target belongs to.
 *  Editors from another workbench document (auxiliary windows) stay out of a
 *  session in v1.
 *--------------------------------------------------------------------------------------------*/

import { createFlashOverlay, type FlashOverlay } from './flashOverlay.js'
import type { FlashTarget } from './flashTypes.js'
import type { VimEditor } from '../vimTypes.js'

export interface FlashEditorEntry {
  readonly editor: VimEditor
  readonly groupId?: number
}

export interface FlashHostOptions {
  readonly source: VimEditor
  readonly getEditors: () => readonly FlashEditorEntry[]
  readonly onViewportChange: () => void
  /** Test seam; production filters connected, non-zero-size editors in the same document. */
  readonly isVisible?: (editor: VimEditor) => boolean
}

export interface FlashHost {
  entries(): readonly FlashEditorEntry[]
  render(targets: readonly FlashTarget[], typed: string): void
  clear(): void
  dispose(): void
}

const VIEWPORT_DEBOUNCE_MS = 40

export function createFlashHost(options: FlashHostOptions): FlashHost {
  const entries = resolveEntries()
  const overlays = new Map<number, FlashOverlay>()
  const subscriptions: { dispose(): void }[] = []
  let viewportTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  function scheduleViewportChange(): void {
    if (disposed || viewportTimer !== null) return
    viewportTimer = setTimeout(() => {
      viewportTimer = null
      if (!disposed) options.onViewportChange()
    }, VIEWPORT_DEBOUNCE_MS)
  }

  for (const { editor } of entries) {
    const onScroll = editor.onDidScrollChange?.(scheduleViewportChange)
    if (onScroll !== undefined) subscriptions.push(onScroll)
    const onLayout = editor.onDidLayoutChange?.(scheduleViewportChange)
    if (onLayout !== undefined) subscriptions.push(onLayout)
  }

  function resolveEntries(): readonly FlashEditorEntry[] {
    const sourceDocument = options.source.getContainerDomNode().ownerDocument
    const visible =
      options.isVisible ?? ((editor: VimEditor) => isEditorVisible(editor, sourceDocument))
    const result: FlashEditorEntry[] = [{ editor: options.source }]
    const seen = new Set<VimEditor>([options.source])
    for (const entry of options.getEditors()) {
      if (seen.has(entry.editor)) continue
      seen.add(entry.editor)
      if (!visible(entry.editor)) continue
      result.push(entry)
    }
    return result
  }

  function render(targets: readonly FlashTarget[], typed: string): void {
    if (disposed) return
    const used = new Set<number>()
    for (const target of targets) used.add(target.editorIndex)
    for (const [index, overlay] of overlays) {
      if (used.has(index)) continue
      overlay.dispose()
      overlays.delete(index)
    }
    for (const index of used) {
      const entry = entries[index]
      if (entry === undefined) continue
      let overlay = overlays.get(index)
      if (overlay === undefined) {
        overlay = createFlashOverlay(entry.editor)
        overlays.set(index, overlay)
      }
      overlay.render(
        targets.filter((target) => target.editorIndex === index),
        typed,
      )
    }
  }

  function clear(): void {
    for (const overlay of overlays.values()) overlay.dispose()
    overlays.clear()
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    if (viewportTimer !== null) {
      clearTimeout(viewportTimer)
      viewportTimer = null
    }
    for (const subscription of subscriptions) subscription.dispose()
    subscriptions.length = 0
    clear()
  }

  return { entries: () => entries, render, clear, dispose }
}

function isEditorVisible(editor: VimEditor, document: Document): boolean {
  const node = editor.getContainerDomNode()
  if (!node.isConnected || node.ownerDocument !== document) return false
  const rect = node.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}
