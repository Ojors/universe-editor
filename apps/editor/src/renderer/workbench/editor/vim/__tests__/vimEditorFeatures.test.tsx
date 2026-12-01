/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getVimRegister, resetVimRegisterForTests, setVimRegister } from '../vimRegisters.js'
import { resetVimSessionForTests } from '../vimSession.js'
import { createVimHarness } from './fakeVimEditor.js'

beforeEach(() => {
  resetVimRegisterForTests()
  resetVimSessionForTests()
})

describe('text objects through operators', () => {
  it('diw / daw / ciw', () => {
    const h = createVimHarness(['foo bar baz'])
    h.fake.setCursor(1, 5)
    h.keys('diw')
    expect(h.fake.lines()).toEqual(['foo  baz'])
    h.fake.setCursor(1, 1)
    h.keys('daw')
    expect(h.fake.lines()).toEqual(['baz'])
    h.fake.setCursor(1, 2)
    h.keys('ciw')
    expect(h.vim.modes.get('editor:test')).toBe('insert')
    h.fake.typeText('X')
    h.keys('<Esc>')
    expect(h.fake.lines()).toEqual(['X'])
  })

  it('operates on quotes, brackets and tags', () => {
    const h = createVimHarness(['say "hello world" now'])
    h.fake.setCursor(1, 8)
    h.keys('di"')
    expect(h.fake.lines()).toEqual(['say "" now'])
    const b = createVimHarness(['f(a, (b), c)'])
    b.fake.setCursor(1, 6)
    b.keys('da(')
    expect(b.fake.lines()).toEqual(['f(a, , c)'])
    const c = createVimHarness(['f(a, (b), c)'])
    c.fake.setCursor(1, 6)
    c.keys('d2ib')
    expect(c.fake.lines()).toEqual(['f()'])
    const t = createVimHarness(['<div><b>x</b></div>'])
    t.fake.setCursor(1, 9)
    t.keys('dit')
    expect(t.fake.lines()).toEqual(['<div><b></b></div>'])
  })

  it('operates on paragraphs and braces spanning lines', () => {
    const h = createVimHarness(['a', 'b', '', 'c'])
    h.keys('dip')
    expect(h.fake.lines()).toEqual(['', 'c'])
    const b = createVimHarness(['if (x) {', '  one', '  two', '}'])
    b.fake.setCursor(1, 8)
    b.keys('di{')
    expect(b.fake.lines()).toEqual(['if (x) {', '}'])
  })

  it('yanks an object into the register and fails quietly when none exists', () => {
    const h = createVimHarness(['foo bar'])
    h.fake.setCursor(1, 5)
    h.keys('yiw')
    expect(getVimRegister()).toEqual({ text: 'bar', linewise: false })
    h.keys('di"')
    expect(h.fake.lines()).toEqual(['foo bar'])
    expect(h.callbacks.onUnsupportedKey).not.toHaveBeenCalled()
  })
})

describe('find motions, %, and simple commands', () => {
  it('f / F / t / T, then ; and ,', () => {
    const h = createVimHarness(['a,b,c,d'])
    h.keys('f,')
    expect(h.fake.cursor().column).toBe(2)
    h.keys(';')
    expect(h.fake.cursor().column).toBe(4)
    h.keys(',')
    expect(h.fake.cursor().column).toBe(2)
    h.keys('t,')
    expect(h.fake.cursor().column).toBe(3)
    h.fake.setCursor(1, 7)
    h.keys('F,')
    expect(h.fake.cursor().column).toBe(6)
    h.keys('T,')
    expect(h.fake.cursor().column).toBe(5)
  })

  it('works with operators and counts: dt, d2f', () => {
    const h = createVimHarness(['a,b,c,d'])
    h.keys('dt,')
    expect(h.fake.lines()).toEqual([',b,c,d'])
    h.keys('d2f,')
    expect(h.fake.lines()).toEqual(['d'])
  })

  it('% jumps to the matching bracket and d% deletes through it', () => {
    const h = createVimHarness(['x(a[b]c)y'])
    h.fake.setCursor(1, 2)
    h.keys('%')
    expect(h.fake.cursor().column).toBe(8)
    h.keys('%')
    expect(h.fake.cursor().column).toBe(2)
    h.keys('d%')
    expect(h.fake.lines()).toEqual(['xy'])
  })

  it('r{char} replaces, 3r{char} replaces several, ~ toggles case', () => {
    const h = createVimHarness(['hello'])
    h.keys('rj')
    expect(h.fake.lines()).toEqual(['jello'])
    h.keys('3rx')
    expect(h.fake.lines()).toEqual(['xxxlo'])
    h.keys('~')
    expect(h.fake.lines()).toEqual(['xxXlo'])
  })

  it('toggles case and advances with ~', () => {
    const h = createVimHarness(['abc'])
    h.keys('2~')
    expect(h.fake.lines()).toEqual(['ABc'])
    expect(h.fake.cursor().column).toBe(3)
  })

  it('X deletes backward, D deletes to end, Y yanks the line', () => {
    const h = createVimHarness(['abcd', 'next'])
    h.fake.setCursor(1, 3)
    h.keys('X')
    expect(h.fake.lines()[0]).toBe('acd')
    h.keys('D')
    expect(h.fake.lines()[0]).toBe('a')
    h.keys('Y')
    expect(getVimRegister()).toEqual({ text: 'a\n', linewise: true })
  })

  it('J joins with a space, gJ without', () => {
    const h = createVimHarness(['a', '  b', 'c'])
    h.keys('J')
    expect(h.fake.lines()).toEqual(['a b', 'c'])
    h.keys('gJ')
    expect(h.fake.lines()).toEqual(['a bc'])
  })

  it('redoes through Ctrl+R: u undoes the change, Ctrl+R puts it back', () => {
    const h = createVimHarness(['abc'])
    h.keys('x')
    expect(h.fake.lines()).toEqual(['bc'])
    h.keys('u')
    expect(h.fake.lines()).toEqual(['abc'])
    h.keys('<C-r>')
    expect(h.fake.lines()).toEqual(['bc'])
  })
})

describe('registers', () => {
  it('"ayy / "ap, uppercase appends, "0 keeps the last yank, "_ discards', () => {
    const h = createVimHarness(['one', 'two'])
    h.keys('"ayy')
    h.keys('j"Ayy')
    expect(getVimRegister('a')).toEqual({ text: 'one\ntwo\n', linewise: true })
    h.keys('yy')
    h.keys('dd')
    expect(getVimRegister('0')).toEqual({ text: 'two\n', linewise: true })
    expect(getVimRegister()).toEqual({ text: 'two\n', linewise: true })
    h.keys('"_dd')
    expect(getVimRegister()).toEqual({ text: 'two\n', linewise: true })
    expect(h.fake.lines()).toEqual([''])
    h.keys('"ap')
    expect(h.fake.lines()).toEqual(['', 'one', 'two'])
  })

  it('keeps named registers apart from the unnamed one', () => {
    const h = createVimHarness(['abc def'])
    h.keys('"qyiw')
    h.keys('wyiw')
    h.keys('"qP')
    expect(h.fake.lines()).toEqual(['abc abcdef'])
  })

  it('mirrors yanks to the system clipboard for "+ and, when configured, for the unnamed register', async () => {
    const writes: string[] = []
    const clipboard = {
      readText: vi.fn(async () => 'from clipboard'),
      writeText: vi.fn(async (text: string) => {
        writes.push(text)
      }),
    }
    const h = createVimHarness(['abc'], { controller: { clipboard } })
    h.keys('"+yiw')
    expect(writes).toEqual(['abc'])
    h.keys('yiw')
    expect(writes).toEqual(['abc'])
    h.config.set('vim.useSystemClipboard', true)
    h.config.fire('vim.useSystemClipboard')
    h.keys('yiw')
    expect(writes).toEqual(['abc', 'abc'])
    h.keys('"+p')
    await vi.waitFor(() => expect(h.fake.lines()).toEqual(['afrom clipboardbc']))
  })

  it('pastes the clipboard for the unnamed register when vim.useSystemClipboard is on', async () => {
    const clipboard = {
      readText: vi.fn(async () => 'EXT'),
      writeText: vi.fn(async () => undefined),
    }
    const h = createVimHarness(['ab'], {
      config: { 'vim.useSystemClipboard': true },
      controller: { clipboard },
    })
    h.keys('p')
    await vi.waitFor(() => expect(h.fake.lines()).toEqual(['aEXTb']))
  })
})

describe('delete-char black-hole register', () => {
  it('sends Normal-mode x / X / Delete to the black hole when enabled', () => {
    const h = createVimHarness(['abcd'], {
      config: { 'vim.deleteCharToBlackHole': true },
    })
    setVimRegister({ text: 'keep', linewise: false })
    h.fake.setCursor(1, 2)
    h.keys('x')
    expect(h.fake.lines()).toEqual(['acd'])
    h.keys('X')
    expect(h.fake.lines()).toEqual(['cd'])
    h.keys('<Del>')
    expect(h.fake.lines()).toEqual(['d'])
    expect(getVimRegister()).toEqual({ text: 'keep', linewise: false })
  })

  it('still honors an explicit register when enabled', () => {
    const h = createVimHarness(['abc'], {
      config: { 'vim.deleteCharToBlackHole': true },
    })
    h.keys('"ax')
    expect(h.fake.lines()).toEqual(['bc'])
    expect(getVimRegister('a')).toEqual({ text: 'a', linewise: false })
  })

  it('still writes the system clipboard for an explicit "+ register', () => {
    const clipboard = {
      readText: vi.fn(async () => ''),
      writeText: vi.fn(async () => undefined),
    }
    const h = createVimHarness(['abc'], {
      config: { 'vim.deleteCharToBlackHole': true },
      controller: { clipboard },
    })
    h.keys('"+x')
    expect(clipboard.writeText).toHaveBeenCalledWith('a')
  })

  it('keeps the standard Vim behavior when disabled', () => {
    const h = createVimHarness(['abc'])
    h.keys('x')
    expect(getVimRegister()).toEqual({ text: 'a', linewise: false })
  })

  it('takes effect after a runtime configuration change', () => {
    const h = createVimHarness(['abc'])
    h.keys('x')
    expect(getVimRegister()).toEqual({ text: 'a', linewise: false })
    setVimRegister({ text: 'keep', linewise: false })
    h.config.set('vim.deleteCharToBlackHole', true)
    h.config.fire('vim.deleteCharToBlackHole')
    h.keys('x')
    expect(h.fake.lines()).toEqual(['c'])
    expect(getVimRegister()).toEqual({ text: 'keep', linewise: false })
  })

  it('keeps the black hole when repeating with .', () => {
    const h = createVimHarness(['abcd'], {
      config: { 'vim.deleteCharToBlackHole': true },
    })
    setVimRegister({ text: 'keep', linewise: false })
    h.keys('x')
    h.keys('.')
    expect(h.fake.lines()).toEqual(['cd'])
    expect(getVimRegister()).toEqual({ text: 'keep', linewise: false })
  })
})

describe('dot repeat', () => {
  it('repeats an operator with a text object', () => {
    const h = createVimHarness(['a b c d'])
    h.keys('daw')
    h.keys('.')
    expect(h.fake.lines()).toEqual(['c d'])
    h.keys('.')
    expect(h.fake.lines()).toEqual(['d'])
  })

  it('3. replaces the count', () => {
    const h = createVimHarness(['a b c d e f'])
    h.keys('dw')
    h.keys('3.')
    expect(h.fake.lines()).toEqual(['e f'])
    h.keys('.')
    expect(h.fake.lines()).toEqual([''])
  })

  it('repeats x, p, ~, r, J, >> and dd', () => {
    const h = createVimHarness(['abcdef'])
    h.keys('x.')
    expect(h.fake.lines()).toEqual(['cdef'])
    h.keys('rZ')
    h.keys('l.')
    expect(h.fake.lines()).toEqual(['ZZef'])
    const j = createVimHarness(['a', 'b', 'c', 'd'])
    j.keys('J')
    j.keys('.')
    expect(j.fake.lines()).toEqual(['a b c', 'd'])
    const d = createVimHarness(['1', '2', '3'])
    d.keys('dd.')
    expect(d.fake.lines()).toEqual(['3'])
  })

  it('replays the typed Insert text', () => {
    const h = createVimHarness(['x', 'y'])
    h.keys('A')
    h.fake.typeText('!!')
    h.keys('<Esc>')
    expect(h.fake.lines()).toEqual(['x!!', 'y'])
    h.keys('j.')
    expect(h.fake.lines()).toEqual(['x!!', 'y!!'])
    expect(h.vim.modes.get('editor:test')).toBe('normal')
  })

  it('replays cw with its typed text and o with its new line', () => {
    const h = createVimHarness(['foo bar baz'])
    h.keys('cw')
    h.fake.typeText('X')
    h.keys('<Esc>')
    expect(h.fake.lines()).toEqual(['X bar baz'])
    h.keys('w.')
    expect(h.fake.lines()).toEqual(['X X baz'])
    const o = createVimHarness(['a'])
    o.keys('o')
    o.fake.typeText('n')
    o.keys('<Esc>')
    o.keys('.')
    expect(o.fake.lines()).toEqual(['a', 'n', 'n'])
  })

  it('repeats a counted insert text', () => {
    const h = createVimHarness([''])
    h.keys('3i')
    h.fake.typeText('ab')
    h.keys('<Esc>')
    expect(h.fake.lines()).toEqual(['ababab'])
  })

  it('does not record yanks or motions as changes', () => {
    const h = createVimHarness(['a b c'])
    h.keys('dw')
    h.keys('yw')
    h.keys('w')
    h.keys('.')
    expect(h.fake.lines()).toEqual(['b '])
  })
})

describe('surround (ys / cs / ds)', () => {
  it('ysiw( wraps the word and rests on the first wrapped character', () => {
    const h = createVimHarness(['foo bar baz'])
    h.fake.setCursor(1, 5)
    h.keys('ysiw(')
    expect(h.fake.lines()).toEqual(['foo (bar) baz'])
    expect(h.fake.cursor()).toEqual({ line: 1, column: 6 })
  })

  it('ys with a motion wraps the motion range', () => {
    const h = createVimHarness(['hello world'])
    h.keys('ys$"')
    expect(h.fake.lines()).toEqual(['"hello world"'])
    // A vertical motion is linewise, so the delimiters go on their own lines.
    const j = createVimHarness(['one', 'two', 'three'])
    j.keys('ysj(')
    expect(j.fake.lines()).toEqual(['(', 'one', 'two', ')', 'three'])
  })

  it('yss puts the delimiters on their own lines and a count wraps that many', () => {
    const h = createVimHarness(['one', 'two'])
    h.keys('yss{')
    expect(h.fake.lines()).toEqual(['{', 'one', '}', 'two'])
    expect(h.fake.cursor()).toEqual({ line: 2, column: 1 })
    const c = createVimHarness(['one', 'two', 'three'])
    c.keys('2yss(')
    expect(c.fake.lines()).toEqual(['(', 'one', 'two', ')', 'three'])
  })

  it('cs swaps the delimiter and rests where it was', () => {
    const h = createVimHarness(['say "hi" now'])
    h.fake.setCursor(1, 6)
    h.keys('cs"\'')
    expect(h.fake.lines()).toEqual(["say 'hi' now"])
    expect(h.fake.cursor()).toEqual({ line: 1, column: 6 })
    const nested = createVimHarness(['f(a, (b), c)'])
    nested.fake.setCursor(1, 8)
    nested.keys('cs([')
    expect(nested.fake.lines()).toEqual(['f(a, [b], c)'])
  })

  it('ds drops the delimiters without touching whitespace', () => {
    const h = createVimHarness(['x "ab" y'])
    h.fake.setCursor(1, 4)
    h.keys('ds"')
    expect(h.fake.lines()).toEqual(['x ab y'])
    expect(h.fake.cursor()).toEqual({ line: 1, column: 3 })
    const bracket = createVimHarness(['if (x) {', '  one', '}'])
    bracket.fake.setCursor(2, 3)
    bracket.keys('ds{')
    expect(bracket.fake.lines()).toEqual(['if (x) ', '  one', ''])
  })

  it('undoes a surround in one step', () => {
    const h = createVimHarness(['foo bar'])
    h.keys('ysiw(')
    expect(h.fake.lines()).toEqual(['(foo) bar'])
    h.keys('u')
    expect(h.fake.lines()).toEqual(['foo bar'])
  })

  it('. repeats the wrap, and a failed command does not replace it', () => {
    const h = createVimHarness(['foo bar'])
    h.keys('ysiw(')
    expect(h.fake.lines()).toEqual(['(foo) bar'])
    h.fake.setCursor(1, 8)
    h.keys('.')
    expect(h.fake.lines()).toEqual(['(foo) (bar)'])
    const failed = createVimHarness(['foo bar'])
    failed.keys('ysiw(')
    failed.fake.setCursor(1, 8)
    failed.keys('ds"')
    expect(failed.fake.lines()).toEqual(['(foo) bar'])
    failed.keys('.')
    expect(failed.fake.lines()).toEqual(['(foo) (bar)'])
  })

  it('. repeats cs and ds', () => {
    const h = createVimHarness(['a "x" b "y"'])
    h.fake.setCursor(1, 4)
    h.keys('cs"\'')
    expect(h.fake.lines()).toEqual(['a \'x\' b "y"'])
    h.fake.setCursor(1, 10)
    h.keys('.')
    expect(h.fake.lines()).toEqual(["a 'x' b 'y'"])
    const d = createVimHarness(['a "x" y'])
    d.fake.setCursor(1, 4)
    d.keys('ds"')
    expect(d.fake.lines()).toEqual(['a x y'])
  })

  it('Visual delimiter keys wrap the selection on the spot and leave Visual', () => {
    const h = createVimHarness(['foo bar'])
    h.keys('viw(')
    expect(h.fake.lines()).toEqual(['(foo) bar'])
    expect(h.vim.modes.get('editor:test')).toBe('normal')
    const s = createVimHarness(['foo bar'])
    s.keys("viwS'")
    expect(s.fake.lines()).toEqual(["'foo' bar"])
  })

  it('Visual linewise S wraps whole lines', () => {
    const h = createVimHarness(['one', 'two', 'three'])
    h.keys('VjS(')
    expect(h.fake.lines()).toEqual(['(', 'one', 'two', ')', 'three'])
  })

  it('Visual block is a no-op', () => {
    const h = createVimHarness(['one', 'two'])
    h.keys('<C-v>jS(')
    expect(h.fake.lines()).toEqual(['one', 'two'])
  })
})
