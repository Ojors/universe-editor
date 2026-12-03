/*---------------------------------------------------------------------------------------------
 *  Chat file link Alt+click with the target already open elsewhere (@regression).
 *
 *  用户实测必现 bug：左组是 session（含文档 A 的链接）、右组已打开 A 时，Alt+点击
 *  聊天里的 A 链接，A 没有开进新窗口，反而落进了左侧聊天组；右组没有 A 时行为正常。
 *  根因：链接带 `:line` 时调用方新建一个 FileEditorInput 走 `mode: 'open'`，而辅助窗口
 *  的「已打开」守卫按 id（`contains` → `matches`）判断，把同 id 的新实例误认成右组里
 *  已挂载的那个实例并拒绝打开；调用方回退默认路径，落进 mousedown 刚激活的聊天组。
 *
 *  这守的是真实产物里的整条接缝：点击修饰键解析（Alt → newWindow）→ 带行号的新实例
 *  分支 → 辅助窗口创建。改前预期：辅助窗口 poll 超时，聊天左组被塞入 target.md。
 *--------------------------------------------------------------------------------------------*/

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect } from '../../fixtures/electronApp.js'
import { auxWindows } from '../../pages/auxiliaryWindow.js'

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

test.use({
  workspaceSeeder: {
    seed(dir) {
      // At least two lines: the link carries `:2`, and the selection reveal must
      // have a line to land on.
      writeFileSync(join(dir, 'target.md'), '# Target\n\nbody\n')
    },
  },
})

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

async function groupEditorUris(page: Page, groupId: string): Promise<readonly string[]> {
  return page.evaluate((id) => window.__E2E__!.getEditorGroupEditorUris(id), groupId)
}

test.describe('chat link Alt+click with the target already open in another group', () => {
  test('opens a new auxiliary window instead of the chat group @regression', async ({
    page,
    workbench,
    launchWorkspace,
  }) => {
    test.slow()
    if (!launchWorkspace) throw new Error('workspaceSeeder must provide launchWorkspace')
    await workbench.waitForRestored()
    await workbench.waitForBootstrapFocusSettled()
    await startEchoSession(page)

    const chatGroupId = await workbench.getActiveGroupId()
    if (!chatGroupId) throw new Error('expected the chat session to own a group')

    // Put the target in a group of its own, to the right of the chat.
    await page.evaluate(
      (p) => window.__E2E__!.openFileUri(p, { pinned: true }),
      launchWorkspace.file('target.md'),
    )
    await expect
      .poll(() => page.evaluate(() => window.__E2E__!.getActiveEditorTypeId()))
      .toBe('file')
    await workbench.runCommand('workbench.action.moveEditorToRightGroup')
    await expect.poll(() => workbench.getEditorGroupCount()).toBe(2)

    const rightGroupId = await page.evaluate(
      (chatId) =>
        Array.from(document.querySelectorAll<HTMLElement>('[data-group-id]'))
          .map((el) => el.dataset['groupId']!)
          .find((id) => id !== chatId),
      chatGroupId,
    )
    if (!rightGroupId) throw new Error('expected a second editor group beside the chat')
    await expect
      .poll(async () =>
        (await groupEditorUris(page, rightGroupId)).some((u) => u.includes('target.md')),
      )
      .toBe(true)
    expect((await groupEditorUris(page, chatGroupId)).some((u) => u.includes('target.md'))).toBe(
      false,
    )

    // The line suffix must be in the href: for markdown targets the label-based
    // line recovery is deliberately off, so `target.md:2` is what selects the
    // fresh-instance branch that hit the id-based guard.
    await page.evaluate(() => window.__E2E__!.sendAcpPrompt('please open [A-LINK](target.md:2)'))
    await expect
      .poll(() => page.evaluate(() => window.__E2E__!.getAcpMessages().length), POLL)
      .toBe(2)

    // The assistant message is the `acp-markdown` surface; the user echo lives
    // in the plain-text card, whose linkifier renders the same label.
    const link = page.getByTestId('acp-markdown').getByRole('link', { name: 'A-LINK' })
    await expect(link).toBeVisible({ timeout: 10000 })
    await link.click({ modifiers: ['Alt'] })

    await expect
      .poll(async () => (await auxWindows(page))[0]?.groups.flatMap((g) => g.editorUris) ?? [], {
        timeout: 30000,
      })
      .toContainEqual(expect.stringContaining('target.md'))
    // The click's mousedown activated the chat group; the target must not have
    // been opened there, and the right group keeps its copy.
    expect((await groupEditorUris(page, chatGroupId)).some((u) => u.includes('target.md'))).toBe(
      false,
    )
    expect((await groupEditorUris(page, rightGroupId)).some((u) => u.includes('target.md'))).toBe(
      true,
    )
  })
})
