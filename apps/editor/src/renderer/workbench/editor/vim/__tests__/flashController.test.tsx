/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *
 *  Controller-level flash flows: the prompt owns pattern keys, direct sessions own
 *  label keys, and each mode falls back to the original behavior when flash does
 *  not apply.
 *--------------------------------------------------------------------------------------------*/

import { beforeEach, describe, expect, it } from 'vitest'
import { createTextEditor, createVimHarness } from './fakeVimEditor.js'
import { resetVimSessionForTests } from '../vimSession.js'
import type { FlashEditorEntry } from '../flash/flashHost.js'

function flashOptions(): {
  flash: { getEditors: () => readonly FlashEditorEntry[] }
} {
  return { flash: { getEditors: () => [] } }
}

function makeVisible(editor: { getContainerDomNode(): HTMLElement }): void {
  Object.defineProperty(editor.getContainerDomNode(), 'getBoundingClientRect', {
    value: () => ({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300 }),
  })
}

function patternInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('.vim-flash-input')
  if (input === null) throw new Error('flash prompt input is missing')
  return input
}

function searchInput(container: HTMLElement): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>('.vim-search-input')
  if (input === null) throw new Error('search input is missing')
  return input
}

function typeInto(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function press(target: EventTarget, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

describe('flash in the Vim controller', () => {
  beforeEach(() => resetVimSessionForTests())

  it('jumps to the picked s target', () => {
    const { fake, keys } = createVimHarness(['foo bar foo', 'baz foo'], {
      controller: flashOptions(),
    })
    keys('s')
    const input = patternInput(fake.editor.getContainerDomNode())
    typeInto(input, 'foo')
    press(input, 'Tab')
    press(input, 'd')

    expect(fake.cursor()).toEqual({ line: 1, column: 9 })
    expect(input.isConnected).toBe(false)
    expect(fake.decorationCollections().at(-1)?.clearCalls).toBe(1)
  })

  it('applies an operator from the cursor to the picked match', () => {
    const { fake, keys } = createVimHarness(['a b c d e', 'x'], {
      controller: flashOptions(),
    })
    keys('dr')
    const input = patternInput(fake.editor.getContainerDomNode())
    typeInto(input, 'e')
    press(input, 'Tab')
    press(input, 'a')

    expect(fake.lines()).toEqual(['', 'x'])
  })

  it('labels f when several matches are visible and leaves ; repeatable', () => {
    const { fake, keys } = createVimHarness(['a x a x a'], { controller: flashOptions() })
    keys('fa')
    keys('s')

    expect(fake.cursor()).toEqual({ line: 1, column: 9 })
    keys(';')
    expect(fake.cursor()).toEqual({ line: 1, column: 9 })
  })

  it('records f even when the label session is cancelled, so ; still repeats it', () => {
    const { fake, keys } = createVimHarness(['a x a x a'], { controller: flashOptions() })
    keys('fa')
    keys('<Esc>')
    keys(';')

    expect(fake.cursor()).toEqual({ line: 1, column: 5 })
  })

  it('Enter picks the nearest target in the motion direction', () => {
    const { fake, keys } = createVimHarness(['axxaxxa'], { controller: flashOptions() })
    keys('$')
    keys('Fa')
    keys('<CR>')

    expect(fake.cursor()).toEqual({ line: 1, column: 4 })
  })

  it('labels * word matches and records the search', () => {
    const { fake, keys } = createVimHarness(['foo foo foo'], { controller: flashOptions() })
    keys('*')
    keys('s')

    expect(fake.cursor()).toEqual({ line: 1, column: 9 })
  })

  it('jumps into another visible split', () => {
    const second = createTextEditor(['foo foo'], document)
    makeVisible(second.editor)
    const options = {
      flash: {
        getEditors: (): readonly FlashEditorEntry[] => [{ editor: second.editor }],
      },
    }
    const { fake, keys } = createVimHarness(['foo'], { controller: options })
    makeVisible(fake.editor)
    keys('s')
    const input = patternInput(fake.editor.getContainerDomNode())
    typeInto(input, 'foo')
    press(input, 'Tab')
    press(input, 's')

    expect(second.cursor()).toEqual({ line: 1, column: 5 })
    expect(fake.cursor()).toEqual({ line: 1, column: 1 })
  })

  it('enters the label stage from the search box and commits the pick', () => {
    const { fake, keys } = createVimHarness(['foo foo'], { controller: flashOptions() })
    keys('/')
    const input = searchInput(fake.editor.getContainerDomNode())
    typeInto(input, 'foo')
    press(input, 'Tab')
    press(input, 's')

    expect(fake.cursor()).toEqual({ line: 1, column: 5 })
    expect((input.closest('.vim-search-widget') as HTMLElement | null)?.hidden).toBe(true)

    // The picked pattern becomes the last search, so `n` keeps walking matches.
    keys('n')
    expect(fake.cursor()).toEqual({ line: 1, column: 1 })
  })

  it('ignores an invalid label in the search box instead of dropping the session', () => {
    const { fake, keys } = createVimHarness(['foo foo'], { controller: flashOptions() })
    keys('/')
    const input = searchInput(fake.editor.getContainerDomNode())
    typeInto(input, 'foo')
    press(input, 'Tab')
    press(input, 'z')
    press(input, 's')

    expect(fake.cursor()).toEqual({ line: 1, column: 5 })
  })

  it('clears match decorations and the overlay when a session is cancelled', () => {
    const { fake, keys } = createVimHarness(['foo foo foo'], { controller: flashOptions() })
    keys('s')
    const container = fake.editor.getContainerDomNode()
    const input = patternInput(container)
    typeInto(input, 'foo')
    press(input, 'Tab')

    const collection = fake.decorationCollections().at(-1)
    expect(collection).toBeDefined()
    expect(collection!.setCalls.length).toBeGreaterThan(0)
    expect(collection!.clearCalls).toBe(0)

    press(input, 'Escape')

    expect(collection!.clearCalls).toBe(1)
    expect(container.querySelector('.vim-flash-overlay')).toBeNull()
  })

  it('covers each match with its label', () => {
    const { fake, keys } = createVimHarness(['foo foo', 'foo foo'], {
      controller: flashOptions(),
    })
    keys('s')
    const container = fake.editor.getContainerDomNode()
    const input = patternInput(container)
    typeInto(input, 'foo')
    press(input, 'Tab')

    // Fake geometry: top = (line - 1) * 20, height = 20, left = (column - 1) * 8.
    const labels = [...container.querySelectorAll<HTMLElement>('.vim-flash-label')]
    expect(labels.map((label) => label.style.top)).toEqual(['0px', '0px', '20px', '20px'])
    expect(labels.map((label) => label.style.height)).toEqual(['20px', '20px', '20px', '20px'])
    expect(labels.map((label) => label.style.left)).toEqual(['0px', '32px', '0px', '32px'])
  })

  it('anchors t labels to the matched character, not the landing cell', () => {
    const { fake, keys } = createVimHarness(['xa xa xa'], { controller: flashOptions() })
    keys('ta')

    const labels = [
      ...fake.editor.getContainerDomNode().querySelectorAll<HTMLElement>('.vim-flash-label'),
    ]
    expect(labels).toHaveLength(2)
    expect(labels.map((label) => label.style.left)).toEqual(['32px', '56px'])
  })
})
