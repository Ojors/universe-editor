/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Caps Lock normalization for Vim tokens: lock state must not change commands.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it } from 'vitest'
import {
  normalizeCapsLockKey,
  vimKeyToken,
  type VimKeyEventLike,
} from '../keybinding/vim/vimTypes.js'

function event(
  key: string,
  modifiers: Partial<Pick<VimKeyEventLike, 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey'>> = {},
  capsLock = false,
): VimKeyEventLike {
  return {
    key,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    ...modifiers,
    getModifierState: (state) => state === 'CapsLock' && capsLock,
  }
}

describe('normalizeCapsLockKey', () => {
  it('flips only ASCII letters while Caps Lock is on', () => {
    expect(normalizeCapsLockKey('J', true)).toBe('j')
    expect(normalizeCapsLockKey('j', true)).toBe('J')
    expect(normalizeCapsLockKey('J', false)).toBe('J')
    expect(normalizeCapsLockKey(';', true)).toBe(';')
    expect(normalizeCapsLockKey('Escape', true)).toBe('Escape')
    expect(normalizeCapsLockKey('å', true)).toBe('å')
  })
})

describe('vimKeyToken and Caps Lock', () => {
  it('treats Caps Lock as no shift for printable letters', () => {
    // CapsLock on, j pressed: event.key is 'J' with shiftKey false.
    expect(vimKeyToken(event('J', {}, true))).toBe('j')
    // CapsLock + Shift + j: event.key is 'j' with shiftKey true.
    expect(vimKeyToken(event('j', { shiftKey: true }, true))).toBe('J')
  })

  it('keeps case-sensitive keymaps when Caps Lock is off', () => {
    expect(vimKeyToken(event('j'))).toBe('j')
    expect(vimKeyToken(event('J'))).toBe('J')
    expect(vimKeyToken(event('G', { shiftKey: true }))).toBe('G')
  })

  it('leaves special keys, non-letters and modified chords alone', () => {
    expect(vimKeyToken(event('Escape', {}, true))).toBe('escape')
    expect(vimKeyToken(event(';', {}, true))).toBe(';')
    expect(vimKeyToken(event('J', { ctrlKey: true }, true))).toBe('ctrl+j')
    expect(vimKeyToken(event('J', { ctrlKey: true, shiftKey: true }, true))).toBe('ctrl+shift+j')
  })

  it('still works for events without getModifierState', () => {
    expect(
      vimKeyToken({ key: 'J', ctrlKey: false, altKey: false, metaKey: false, shiftKey: false }),
    ).toBe('J')
  })
})
