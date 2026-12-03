/*---------------------------------------------------------------------------------------------
 *  Chat link hints (@p1).
 *
 *  The vimium-style `f` / `F` link hints used to be preview-only. The chat
 *  timeline is a Markdown reading surface too, and it is a Vim `list` surface
 *  (printable keys are swallowed), so it needs both paths covered:
 *   - Vim disabled → the global `workbench.action.markdownPreview.linkHints`
 *     Action2, gated on `markdownLinkHintsAvailable`;
 *   - Vim enabled  → the per-surface `f` keymap (`list.showLinkHints`).
 *  Activating a label is a synthetic click on the real `<a href>`, so the file
 *  link opens through the same pipeline as a pointer click.
 *--------------------------------------------------------------------------------------------*/

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Page } from '@playwright/test'
import { mkTempDir } from '@universe-editor/e2e-harness'
import { test, expect } from '../../fixtures/sharedApp.js'
import { setVimEnabled } from '../../pages/vimHelpers.js'

const ECHO_AGENT_PATH = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'src',
  'test-fixtures',
  'echoAgent.cjs',
)
const POLL = { timeout: 15000 }

function writeLinkedTarget(): string {
  const dir = mkTempDir('universe-editor-e2e-chat-links-')
  const fsPath = join(dir, 'target.md')
  writeFileSync(fsPath, '# Target\n\nbody\n')
  return pathToFileURL(fsPath).toString()
}

async function startEchoSession(page: Page): Promise<void> {
  await page.evaluate(([id, p]) => window.__E2E__!.installAcpEchoAgent(id, p), [
    'echo',
    ECHO_AGENT_PATH,
  ] as const)
  await page.evaluate(() => {
    void window.__E2E__!.runCommand('workbench.action.agent.newSession')
  })
  await expect
    .poll(() => page.evaluate(() => window.__E2E__!.getActiveEditorTypeId()), POLL)
    .toBe('acp.session')
  await expect(page.getByTestId('acp-prompt-drop-host')).toBeVisible({ timeout: 10000 })
}

/**
 * Focus the timeline scroll container directly. Clicking a card would risk
 * landing on one of the links under test (the prompt contains a file URL),
 * which would open the target and replace the active chat tab.
 */
async function focusTimeline(page: Page): Promise<void> {
  const timeline = page.locator('[data-testid="acp-timeline"]')
  await expect(timeline).toBeVisible(POLL)
  await page.evaluate(() => {
    // The timeline list is a direct child of the tabIndex={-1} scroll container.
    const el = document.querySelector('[data-testid="acp-timeline"]')?.parentElement
    if (el instanceof HTMLElement) el.focus()
  })
  await expect
    .poll(
      () => page.evaluate(() => window.__E2E__!.getContextKey('markdownLinkHintsAvailable')),
      POLL,
    )
    .toBe(true)
}

/**
 * Press the real `f` until hints render. Re-press only while still hidden: once
 * visible, `f` would be consumed as a filter character.
 */
async function showLinkHints(page: Page, key: 'f' | 'Shift+F' = 'f'): Promise<void> {
  await page.bringToFront()
  await expect
    .poll(
      async () => {
        if (
          await page.evaluate(() =>
            window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible'),
          )
        ) {
          return true
        }
        await page.keyboard.press(key)
        return page.evaluate(() => window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible'))
      },
      { timeout: 8000 },
    )
    .toBe(true)
}

interface ChatMetrics {
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly distance: number
  readonly width: number
  readonly timelineHeight: number
  readonly virtualized: boolean
}

function readChatMetrics(page: Page): Promise<ChatMetrics | null> {
  return page.evaluate(() => {
    const timeline = document.querySelector<HTMLElement>('[data-testid="acp-timeline"]')
    const scroller = timeline?.parentElement
    if (!timeline || !scroller) return null
    return {
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      distance: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
      width: scroller.getBoundingClientRect().width,
      timelineHeight: timeline.getBoundingClientRect().height,
      virtualized: scroller.dataset['virtualized'] === 'true',
    }
  })
}

/** Wait until the chat's box, content height and scroll offset stop moving. */
async function waitForChatLayoutSettled(page: Page): Promise<void> {
  await expect
    .poll(
      async () => {
        const a = await readChatMetrics(page)
        await page.waitForTimeout(200)
        const b = await readChatMetrics(page)
        if (!a || !b) return false
        return (
          Math.abs(a.scrollHeight - b.scrollHeight) < 1 &&
          Math.abs(a.clientHeight - b.clientHeight) < 1 &&
          Math.abs(a.width - b.width) < 1 &&
          Math.abs(a.scrollTop - b.scrollTop) < 1
        )
      },
      { timeout: 10_000 },
    )
    .toBe(true)
}

test.describe('@p1 chat link hints', () => {
  test('f surfaces hints over chat Markdown links and follows them', async ({
    page,
    workbench,
  }) => {
    test.setTimeout(120_000)
    await workbench.waitForRestored()
    await workbench.waitForBootstrapFocusSettled()

    const targetUri = writeLinkedTarget()
    await startEchoSession(page)
    await page.evaluate((uri) => window.__E2E__!.sendAcpPrompt(`see ${uri} please`), targetUri)
    await expect
      .poll(() => page.evaluate(() => window.__E2E__!.getAcpMessages().length), POLL)
      .toBe(2)

    await test.step('Vim disabled: the global action surfaces and dismisses hints', async () => {
      await focusTimeline(page)
      await showLinkHints(page)
      await expect(page.locator('[data-testid="md-link-hint"]').first()).toBeVisible()

      await page.keyboard.press('Escape')
      await expect
        .poll(() =>
          page.evaluate(() => window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible')),
        )
        .toBe(false)
    })

    await test.step('Vim enabled: the list surface routes f and the label opens the link', async () => {
      await setVimEnabled(page, true)
      await focusTimeline(page)
      // The timeline registered its own `list:chat:<sessionId>` surface.
      await expect
        .poll(() => page.evaluate(() => window.__E2E__!.getContextKey('vimSurfaceId')), POLL)
        .toMatch(/^list:chat:/)

      await showLinkHints(page)
      const label = await page.evaluate(
        () =>
          document.querySelector('[data-testid="md-link-hint"]')?.getAttribute('data-link-label') ??
          '',
      )
      expect(label.length).toBeGreaterThan(0)

      await expect
        .poll(
          async () => {
            if (
              await page.evaluate(() =>
                window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible'),
              )
            ) {
              await page.keyboard.press(label[0]!)
            }
            return page.evaluate(() => window.__E2E__!.getActiveEditorUri())
          },
          { timeout: 8000 },
        )
        .toContain('target.md')

      // Hints must be gone after activation.
      await expect
        .poll(() =>
          page.evaluate(() => window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible')),
        )
        .toBe(false)
    })
  })
})

test.describe('@regression chat link hints — side open reflow', () => {
  // Regression: opening the link in a group beside the chat halves the chat's
  // column. Wrapped lines double, so the timeline grows without any new content.
  // The content ResizeObserver used to treat that as async content growth and
  // re-pin the view to the bottom, pinning the last message's sticky header to
  // the top — the "Ctrl+Alt+I-like jump" reported after Shift+F.
  test('Shift+F opens the link beside the chat without re-pinning the timeline', async ({
    page,
    workbench,
  }) => {
    test.setTimeout(120_000)
    await workbench.waitForRestored()
    await workbench.waitForBootstrapFocusSettled()

    // The bug needs the virtualized path: `overflow-anchor: none` keeps the
    // width change from firing a scroll event that would clear `stuck` first.
    await page.evaluate(() =>
      window.__E2E__!.updateConfigValue('workbench.chat.virtualizationThreshold', 0),
    )

    const targetUri = writeLinkedTarget()
    await startEchoSession(page)
    // One long paragraph: the echo reply is the only timeline slot (the first
    // user message lives in the sticky bar outside the scroll container), and
    // at half width it is taller than the chat viewport.
    const prose = 'The quick brown fox jumps over the lazy dog. '.repeat(100)
    await page.evaluate(
      ([uri, text]) => window.__E2E__!.sendAcpPrompt(`${text}see ${uri} please`),
      [targetUri, prose] as const,
    )
    await expect
      .poll(() => page.evaluate(() => window.__E2E__!.getAcpMessages().length), POLL)
      .toBe(2)

    await expect.poll(async () => (await readChatMetrics(page))?.virtualized).toBe(true)
    await waitForChatLayoutSettled(page)
    const before = await readChatMetrics(page)
    expect(before).not.toBeNull()
    expect(before!.timelineHeight).toBeGreaterThan(100)

    const chatGroup = await workbench.getActiveGroupId()

    // The user is pinned to the bottom (and therefore "stuck") when they press F.
    await page.evaluate(() => {
      const scroller = document.querySelector('[data-testid="acp-timeline"]')?.parentElement
      if (scroller instanceof HTMLElement) {
        scroller.scrollTop = scroller.scrollHeight
        scroller.dispatchEvent(new Event('scroll'))
      }
    })
    await expect.poll(async () => (await readChatMetrics(page))!.distance).toBeLessThan(30)
    const armed = await readChatMetrics(page)
    expect(armed).not.toBeNull()

    await setVimEnabled(page, true)
    await focusTimeline(page)
    await expect
      .poll(() => page.evaluate(() => window.__E2E__!.getContextKey('vimSurfaceId')), POLL)
      .toMatch(/^list:chat:/)

    await showLinkHints(page, 'Shift+F')
    await expect(page.locator('[data-testid="md-link-hint"]')).toHaveCount(1)
    const label = await page.evaluate(
      () =>
        document.querySelector('[data-testid="md-link-hint"]')?.getAttribute('data-link-label') ??
        '',
    )
    expect(label.length).toBeGreaterThan(0)

    await expect
      .poll(
        async () => {
          if (
            await page.evaluate(() =>
              window.__E2E__!.getContextKey('markdownPreviewLinkHintsVisible'),
            )
          ) {
            await page.keyboard.press(label[0]!)
          }
          return page.evaluate(() => window.__E2E__!.getActiveEditorUri())
        },
        { timeout: 8000 },
      )
      .toContain('target.md')

    // Beside the chat, not over it.
    await expect.poll(() => workbench.getEditorGroupCount(), { timeout: 10_000 }).toBe(2)
    expect(await workbench.getActiveGroupId()).not.toBe(chatGroup)
    expect(await page.evaluate(() => window.__E2E__!.getActiveEditorTypeId())).toBe('file')

    await waitForChatLayoutSettled(page)
    const after = await readChatMetrics(page)
    expect(after).not.toBeNull()
    // The column really narrowed, and the same text now overflows the viewport.
    expect(after!.width).toBeLessThan(before!.width * 0.8)
    expect(after!.timelineHeight).toBeGreaterThan(after!.clientHeight)

    // Pressing the hint label (`a` for a single link) used to fall through to the
    // timeline's bare-`a` scroll-to-top binding: the view jumped to the start
    // before the link even opened. Keep the pre-split offset.
    expect(Math.abs(after!.scrollTop - armed!.scrollTop)).toBeLessThanOrEqual(40)

    // The regression itself: the reflow must not re-pin either. Two samples
    // 300ms apart absorb the deferred virtualizer measurement and the bottom-pin
    // RAF window.
    await expect
      .poll(
        async () => {
          const a = await readChatMetrics(page)
          await page.waitForTimeout(300)
          const b = await readChatMetrics(page)
          if (!a || !b) return false
          return a.distance > 100 && b.distance > 100
        },
        { timeout: 8000 },
      )
      .toBe(true)
  })
})
