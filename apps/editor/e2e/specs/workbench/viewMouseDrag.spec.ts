/*---------------------------------------------------------------------------------------------
 *  View 鼠标拖放回归（@p1）：用真实鼠标手势而非 __E2E__ 探针驱动，守护两个只在真实
 *  DOM 里才暴露的问题：
 *   1. ViewPane 标题几乎整块是折叠 <button>，Chromium 不会从 button 子元素发起祖先
 *      draggable 的拖动 —— 拖标题重排 view 毫无反应。
 *   2. Panel 把 Terminal 合并进 Output 后，平铺内容区把两个 view 都按满高叠放，
 *      只剩第一个可见。
 *   3. 与兄弟 view 共处一个容器的 view，拖到本位置的标签栏空白处应拆出独立容器
 *      （此前「已在本位置」一律被忽略，只能拖进已有容器）。
 *--------------------------------------------------------------------------------------------*/

import type { Locator, Page } from '@playwright/test'
import { test, expect } from '../../fixtures/sharedApp.js'

async function mouseDrag(page: Page, from: Locator, to: Locator, toX: number, toY: number) {
  const fb = (await from.boundingBox())!
  const tb = (await to.boundingBox())!
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2)
  await page.mouse.down()
  await page.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2 - 20, { steps: 5 })
  await page.mouse.move(tb.x + tb.width * toX, tb.y + tb.height * toY, { steps: 10 })
  await page.mouse.up()
}

test.describe('@p1 view mouse drag', () => {
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => window.__E2E__!.resetViewLocations())
  })

  test('dragging a view pane title reorders the views @regression', async ({ page, workbench }) => {
    await workbench.waitForRestored()
    await workbench.runCommand('workbench.view.scm')
    const container = 'workbench.view.scm'
    const [first, second] = await page.evaluate(
      (id) => window.__E2E__!.getViewIdsByContainer(id),
      container,
    )
    const title = (id: string) => page.locator(`[data-view-pane="${id!}"] button[aria-expanded]`)
    await expect(title(second!)).toBeVisible({ timeout: 5000 })

    // Upper half of the first pane's header → insert before it.
    await mouseDrag(page, title(second!), title(first!), 0.5, 0.2)

    await expect
      .poll(() => page.evaluate((id) => window.__E2E__!.getViewIdsByContainer(id), container))
      .toEqual([second, first])
  })

  test('terminal merged into output keeps both views visible in the panel @regression', async ({
    page,
    workbench,
  }) => {
    await workbench.waitForRestored()
    await workbench.runCommand('workbench.action.toggleOutput')
    await workbench.runCommand('workbench.action.terminal.toggleTerminal')
    const terminalTab = page.getByTestId('view-container-tab-workbench.view.terminal')
    const outputTab = page.getByTestId('view-container-tab-workbench.view.output')
    await expect(terminalTab).toBeVisible({ timeout: 5000 })
    await expect(outputTab).toBeVisible()

    // Tab centre = merge.
    await mouseDrag(page, terminalTab, outputTab, 0.5, 0.5)

    await expect
      .poll(() =>
        page.evaluate(() =>
          window.__E2E__!.getViewContainerByViewId('workbench.view.terminal.main'),
        ),
      )
      .toBe('workbench.view.output')
    const panel = page.getByTestId('part-panel')
    for (const viewId of ['workbench.view.output.main', 'workbench.view.terminal.main']) {
      const pane = panel.locator(`[data-view-pane="${viewId}"]`)
      await expect(pane).toBeVisible()
      await expect.poll(async () => (await pane.boundingBox())?.height ?? 0).toBeGreaterThan(20)
    }
  })

  test('dragging a shared view onto its own tab strip splits it into a new container @regression', async ({
    page,
    workbench,
  }) => {
    await workbench.waitForRestored()
    await page.evaluate(() => window.__E2E__!.runCommand('workbench.action.agent.openView'))
    const container = 'workbench.view.sessions'
    const mcp = 'workbench.view.sessions.mcp'
    const title = page.locator(`[data-view-pane="${mcp}"] button[aria-expanded]`)
    await expect(title).toBeVisible({ timeout: 5000 })
    const tabStrip = page.getByTestId('part-secondarysidebar').getByRole('tablist')

    // Right end of the strip: past the last tab, before the toolbar.
    await mouseDrag(page, title, tabStrip, 0.6, 0.5)

    await expect
      .poll(() => page.evaluate((id) => window.__E2E__!.getViewContainerByViewId(id), mcp))
      .not.toBe(container)
    const newContainer = await page.evaluate(
      (id) => window.__E2E__!.getViewContainerByViewId(id),
      mcp,
    )
    await expect(page.getByTestId(`view-container-tab-${newContainer!}`)).toBeVisible()
  })
})
