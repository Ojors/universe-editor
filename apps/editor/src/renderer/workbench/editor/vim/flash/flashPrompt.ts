/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  The flash pattern box: a real input, so IME composition works, hosted as a
 *  self-positioned Monaco overlay widget at the bottom of the editor. Text focus
 *  leaves Monaco while it is open, which is what keeps the Vim core from eating
 *  the pattern keystrokes.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '@universe-editor/platform'
import type { monaco } from '../../monaco/MonacoLoader.js'
import type { VimEditor } from '../vimTypes.js'

export interface FlashPromptHandlers {
  onInput(value: string): void
  onKeyDown(event: KeyboardEvent): void
  onBlur(): void
}

export interface FlashPrompt {
  readonly input: HTMLInputElement
  setPrefix(text: string): void
  setHint(text: string): void
  setValue(value: string): void
  show(): void
  hide(): void
  focus(): void
  dispose(): void
}

export function createFlashPrompt(editor: VimEditor, handlers: FlashPromptHandlers): FlashPrompt {
  const doc = editor.getContainerDomNode().ownerDocument
  const node = doc.createElement('div')
  node.className = 'vim-flash-prompt'
  node.hidden = true

  const prefix = doc.createElement('span')
  prefix.className = 'vim-flash-prefix'
  const input = doc.createElement('input')
  input.className = 'vim-flash-input'
  input.type = 'text'
  input.spellcheck = false
  input.autocomplete = 'off'
  input.setAttribute('aria-label', localize('vim.flash.ariaLabel', 'Flash pattern'))
  const hint = doc.createElement('span')
  hint.className = 'vim-flash-hint'
  hint.setAttribute('role', 'status')
  hint.setAttribute('aria-live', 'polite')
  node.append(prefix, input, hint)

  let composing = false
  input.addEventListener('compositionstart', () => {
    composing = true
  })
  input.addEventListener('compositionend', () => {
    composing = false
    handlers.onInput(input.value)
  })
  input.addEventListener('input', (event) => {
    if (composing || (event as InputEvent).isComposing === true) return
    handlers.onInput(input.value)
  })
  input.addEventListener('keydown', (event) => {
    if (event.isComposing || event.keyCode === 229) return
    handlers.onKeyDown(event)
  })
  input.addEventListener('blur', () => {
    if (!disposed) handlers.onBlur()
  })

  const overlay: monaco.editor.IOverlayWidget = {
    getId: () => 'vim-flash-prompt',
    getDomNode: () => node,
    getPosition: () => null,
  }

  let added = false
  let disposed = false

  return {
    input,
    setPrefix(text) {
      prefix.textContent = text
    },
    setHint(text) {
      hint.textContent = text
      hint.title = text
    },
    setValue(value) {
      input.value = value
      input.setSelectionRange(value.length, value.length)
    },
    show() {
      if (disposed) return
      if (!added) {
        editor.addOverlayWidget(overlay)
        added = true
      }
      node.hidden = false
    },
    hide() {
      node.hidden = true
    },
    focus() {
      input.focus()
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (!added) return
      added = false
      try {
        editor.removeOverlayWidget(overlay)
      } catch {
        /* editor already disposed */
      }
    },
  }
}
