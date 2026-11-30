/*---------------------------------------------------------------------------------------------
 *  Vim multi-cursor (@p1).
 *
 *  Guards the boundary between Monaco's native multi-selection and the Vim core:
 *  `gb` adds the next match, native chords (`Ctrl+Shift+L`, the add-cursor chord)
 *  are left to the editor in Normal but swallowed in Visual, `Ctrl+D` stays Vim's
 *  half-page unless the setting opts in, and one Normal command edits every
 *  cursor in a single undo group.
 *--------------------------------------------------------------------------------------------*/

import type { Page } from '@playwright/test'
import { test, expect } from '../../fixtures/sharedApp.js'
import {
  cursor,
  firstVisibleLine,
  openTextEditor,
  setVimConfig,
  setVimEnabled,
  statusText,
  text,
} from '../../pages/vimHelpers.js'

const selectionCount = (page: Page) =>
  page.evaluate(() => window.__E2E__!.getActiveEditorSelectionCount())

/**
 * Monaco binds Add Cursor Below to Shift+Alt+Down on Linux (Ctrl+Alt+Down is the
 * Windows primary, Cmd+Alt+Down the macOS one), so the native chord is per-platform.
 */
const addCursorBelowKey =
  process.platform === 'linux'
    ? 'Shift+Alt+ArrowDown'
    : process.platform === 'darwin'
      ? 'Meta+Alt+ArrowDown'
      : 'Control+Alt+ArrowDown'

test.describe('vim multi-cursor', () => {
  test.beforeEach(async ({ workbench }) => {
    await workbench.waitForRestored()
    await workbench.waitForBootstrapFocusSettled()
  })

  test('gb adds the next match and c edits every selection @p1', async ({ page, workbench }) => {
    test.slow()
    await openTextEditor(page, workbench, 'foo foo foo\n')
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press('g')
    await page.keyboard.press('b')
    // The first add-next invocation only selects the word under the cursor.
    await expect.poll(() => selectionCount(page)).toBe(1)
    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await expect.poll(() => selectionCount(page)).toBe(2)
    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await expect.poll(() => selectionCount(page)).toBe(3)

    await page.keyboard.press('c')
    await expect.poll(() => statusText(page)).toBe('INSERT')
    await page.keyboard.type('X')
    await page.keyboard.press('Escape')
    await expect.poll(() => text(page)).toBe('X X X\n')
    await expect.poll(() => statusText(page)).toBe('NORMAL')

    // Monaco types each Insert session as its own undo element (the same split
    // as single-cursor `cw`), so the deletion needs a second undo.
    await page.keyboard.press('u')
    await expect.poll(() => text(page)).toBe('  \n')
    await page.keyboard.press('u')
    await expect.poll(() => text(page)).toBe('foo foo foo\n')
  })

  test('the native add-cursor chord adds a cursor; j and x act on every cursor @p1', async ({
    page,
    workbench,
  }) => {
    test.slow()
    await openTextEditor(page, workbench, 'abc\ndef\nghi\n')
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press(addCursorBelowKey)
    await expect.poll(() => selectionCount(page)).toBe(2)

    await page.keyboard.press('j')
    await expect.poll(() => cursor(page)).toEqual({ lineNumber: 2, column: 1 })
    await page.keyboard.press('x')
    await expect.poll(() => text(page)).toBe('abc\nef\nhi\n')

    await page.keyboard.press('u')
    await expect.poll(() => text(page)).toBe('abc\ndef\nghi\n')
  })

  test('Ctrl+Shift+L selects every occurrence and c replaces them @p1', async ({
    page,
    workbench,
  }) => {
    test.slow()
    await openTextEditor(page, workbench, 'foo bar foo baz foo\n')
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press('Control+Shift+L')
    await expect.poll(() => selectionCount(page)).toBe(3)

    await page.keyboard.press('c')
    await expect.poll(() => statusText(page)).toBe('INSERT')
    await page.keyboard.type('X')
    await page.keyboard.press('Escape')
    await expect.poll(() => text(page)).toBe('X bar X baz X\n')
  })

  test('Ctrl+D keeps scrolling a half page by default @p1', async ({ page, workbench }) => {
    test.slow()
    const body = Array.from({ length: 200 }, (_, index) => `line ${index + 1}`).join('\n') + '\n'
    await openTextEditor(page, workbench, body)
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    // A mid-buffer cursor keeps the viewport from being pulled back by the
    // scroll's revealCursor flag, so the half-page move is observable.
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(100, 1))

    const before = await firstVisibleLine(page)
    await page.keyboard.press('Control+d')
    await expect.poll(() => selectionCount(page)).toBe(1)
    await expect.poll(() => firstVisibleLine(page)).toBeGreaterThan(before ?? 0)
  })

  test('Visual swallows native multi-cursor chords @p1', async ({ page, workbench }) => {
    test.slow()
    await openTextEditor(page, workbench, 'alpha\nbravo\ncharlie\n')
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press('v')
    await expect.poll(() => statusText(page)).toBe('VISUAL')
    // Windows' chord: the Visual guard only matches Ctrl+Alt+arrows, and on Linux
    // Ctrl+Alt+Down is unbound, so this stays the Windows key.
    await page.keyboard.press('Control+Alt+ArrowDown')
    await expect.poll(() => selectionCount(page)).toBe(1)
    await expect.poll(() => statusText(page)).toBe('VISUAL')

    await page.keyboard.press('Escape')
    await expect.poll(() => statusText(page)).toBe('NORMAL')
  })

  test('Esc collapses multiple cursors to the primary one @p1', async ({ page, workbench }) => {
    test.slow()
    await openTextEditor(page, workbench, 'foo foo foo\n')
    await setVimEnabled(page, true)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await page.keyboard.press('g')
    await page.keyboard.press('b')
    await expect.poll(() => selectionCount(page)).toBe(3)

    await page.keyboard.press('Escape')
    await expect.poll(() => selectionCount(page)).toBe(1)
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    expect(await text(page)).toBe('foo foo foo\n')
  })

  test('vim.multiCursor.ctrlD=addNext opts Ctrl+D in to add-next @p1', async ({
    page,
    workbench,
  }) => {
    test.slow()
    await openTextEditor(page, workbench, 'foo foo foo\nfoo again\n')
    await setVimEnabled(page, true)
    await setVimConfig(page, 'vim.multiCursor.ctrlD', 'addNext')
    await expect.poll(() => statusText(page)).toBe('NORMAL')
    await page.evaluate(() => window.__E2E__!.setActiveEditorCursor(1, 1))

    await page.keyboard.press('Control+d')
    // `addSelectionToNextFindMatch` first selects the word under the cursor.
    await expect
      .poll(() =>
        page.evaluate(() => {
          const selection = window.__E2E__!.getActiveEditorSelection()
          return selection === undefined
            ? false
            : selection.startLineNumber !== selection.endLineNumber ||
                selection.startColumn !== selection.endColumn
        }),
      )
      .toBe(true)
    await expect.poll(() => selectionCount(page)).toBe(1)
    await page.keyboard.press('Control+d')
    await expect.poll(() => selectionCount(page)).toBe(2)
    await page.keyboard.press('Control+d')
    await expect.poll(() => selectionCount(page)).toBe(3)
  })
})
