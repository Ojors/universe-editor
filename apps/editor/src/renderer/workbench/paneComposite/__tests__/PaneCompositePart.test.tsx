/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Part-level location drop target.
 *
 *  A part whose location has no container left (e.g. the Secondary Side Bar
 *  after its last container was dragged into the Primary Side Bar) renders no
 *  tabs to drop onto. Without a part-level target the container could never be
 *  dragged back — dropping it on the empty part did nothing at all.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import {
  ContextKeyService,
  IContextKeyService,
  ILayoutService,
  IViewDescriptorService,
  IViewsService,
  InstantiationService,
  NullLogger,
  ServiceCollection,
  ViewContainerLocation,
  ViewContainerRegistry,
  ViewRegistry,
  observableValue,
  type ILoggerService,
  type IStorageService,
  type IWorkspaceService,
} from '@universe-editor/platform'
import { ViewDescriptorService } from '../../../services/views/ViewDescriptorService.js'
import { ViewsService } from '../../../services/views/ViewsService.js'
import { ServicesContext } from '../../useService.js'
import { PaneCompositePart } from '../PaneCompositePart.js'
import { secondarySideBarConfig, sideBarConfig } from '../paneCompositeConfigs.js'
import { VIEW_DRAG_MIME, viewDragData } from '../../dnd/viewDragData.js'

function makeStorage(): IStorageService {
  return {
    _serviceBrand: undefined,
    get: vi.fn().mockResolvedValue(undefined),
    set: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    onDidChangeWorkspaceScope: () => ({ dispose: () => {} }),
  } as unknown as IStorageService
}

const disposables: Array<{ dispose: () => void }> = []

let idSeq = 0

function registerContainer(location: ViewContainerLocation, label = 'Container') {
  const id = `test.paneComposite.${idSeq++}`
  disposables.push(
    ViewContainerRegistry.registerViewContainer({
      id,
      label,
      icon: 'output',
      order: 0,
      location,
    }),
  )
  disposables.push(
    ViewRegistry.registerView({
      id: `${id}.main`,
      name: `${label} view`,
      containerId: id,
      componentKey: `${id}.main`,
      order: 1,
    }),
  )
  return id
}

function addView(containerId: string, suffix: string) {
  const id = `${containerId}.${suffix}`
  disposables.push(
    ViewRegistry.registerView({ id, name: suffix, containerId, componentKey: id, order: 2 }),
  )
  return id
}

function dataTransfer(): { dataTransfer: { types: string[]; dropEffect: string } } {
  return { dataTransfer: { types: [VIEW_DRAG_MIME], dropEffect: '' } }
}

function setup(config: typeof sideBarConfig) {
  const contextKeyService = new ContextKeyService()
  disposables.push(contextKeyService)
  const viewDescriptorService = new ViewDescriptorService(
    makeStorage(),
    { current: {} } as unknown as IWorkspaceService,
    contextKeyService,
    { createLogger: () => new NullLogger() } as unknown as ILoggerService,
  )
  const viewsService = new ViewsService(
    makeStorage(),
    { current: {} } as unknown as IWorkspaceService,
    viewDescriptorService,
  )

  const services = new ServiceCollection()
  services.set(IContextKeyService, contextKeyService)
  services.set(IViewDescriptorService, viewDescriptorService)
  services.set(IViewsService, viewsService)
  services.set(ILayoutService, {
    _serviceBrand: undefined,
    focusView: vi.fn(() => Promise.resolve(true)),
    getVisible: () => true,
    setVisible: () => {},
    toggleVisible: () => {},
    panelMaximized: observableValue<boolean>('test.panelMaximized', false),
    setPanelMaximized: () => {},
    togglePanelMaximized: () => {},
  } as never)

  render(
    <ServicesContext.Provider value={new InstantiationService(services)}>
      <PaneCompositePart part={undefined} config={config} />
    </ServicesContext.Provider>,
  )
  return { viewDescriptorService }
}

afterEach(() => {
  cleanup()
  viewDragData.clear()
  while (disposables.length) disposables.pop()?.dispose()
})

describe('PaneCompositePart — location drop target', () => {
  it('shows a drop hint and relocates a container dropped on an empty part', () => {
    const containerId = registerContainer(ViewContainerLocation.SideBar, 'Sessions')
    const { viewDescriptorService } = setup(secondarySideBarConfig)

    expect(screen.getByText('Drag a view or view container here')).toBeTruthy()

    const part = screen.getByTestId('part-secondarysidebar')
    viewDragData.set({ kind: 'container', id: containerId })
    fireEvent.dragOver(part, dataTransfer())
    fireEvent.drop(part, dataTransfer())

    expect(viewDescriptorService.getViewContainerLocation(containerId)).toBe(
      ViewContainerLocation.SecondarySideBar,
    )
    // The dropped container becomes the location's active one, not whatever
    // seeding would have picked.
    expect(
      screen.getByTestId('part-secondarysidebar').getAttribute('data-active-view-container'),
    ).toBe(containerId)
  })

  it('relocates a single view dropped on an empty part into a generated container', () => {
    const containerId = registerContainer(ViewContainerLocation.SideBar, 'Sessions')
    const { viewDescriptorService } = setup(secondarySideBarConfig)

    const part = screen.getByTestId('part-secondarysidebar')
    viewDragData.set({ kind: 'view', id: `${containerId}.main` })
    fireEvent.dragOver(part, dataTransfer())
    fireEvent.drop(part, dataTransfer())

    expect(viewDescriptorService.getViewLocationById(`${containerId}.main`)).toBe(
      ViewContainerLocation.SecondarySideBar,
    )
  })

  it('ignores a drag already homed at this location', () => {
    const containerId = registerContainer(ViewContainerLocation.SideBar, 'Sessions')
    const { viewDescriptorService } = setup(sideBarConfig)

    const part = screen.getByTestId('part-sidebar')
    viewDragData.set({ kind: 'container', id: containerId })
    fireEvent.dragOver(part, dataTransfer())
    fireEvent.drop(part, dataTransfer())

    expect(viewDescriptorService.getViewContainerLocation(containerId)).toBe(
      ViewContainerLocation.SideBar,
    )
  })

  it('splits a view sharing its container into its own container from the tab strip', () => {
    const containerId = registerContainer(ViewContainerLocation.SecondarySideBar, 'Sessions')
    const mcpId = addView(containerId, 'mcp')
    const { viewDescriptorService } = setup(secondarySideBarConfig)

    const tabStrip = screen.getByRole('tablist')
    viewDragData.set({ kind: 'view', id: mcpId })
    fireEvent.dragOver(tabStrip, dataTransfer())
    fireEvent.drop(tabStrip, dataTransfer())

    const newContainer = viewDescriptorService.getViewContainerByViewId(mcpId)?.id
    expect(newContainer).not.toBe(containerId)
    expect(viewDescriptorService.getViewLocationById(mcpId)).toBe(
      ViewContainerLocation.SecondarySideBar,
    )
    expect(
      screen.getByTestId('part-secondarysidebar').getAttribute('data-active-view-container'),
    ).toBe(newContainer)
  })

  it('does not split a view dropped onto its own container body', () => {
    const containerId = registerContainer(ViewContainerLocation.SecondarySideBar, 'Sessions')
    const mcpId = addView(containerId, 'mcp')
    const { viewDescriptorService } = setup(secondarySideBarConfig)

    const body = document.querySelector(`[data-container-drop="${containerId}"]`)!
    viewDragData.set({ kind: 'view', id: mcpId })
    fireEvent.dragOver(body, dataTransfer())
    fireEvent.drop(body, dataTransfer())

    expect(viewDescriptorService.getViewContainerByViewId(mcpId)?.id).toBe(containerId)
  })

  it('does not regenerate the container of a sole view dropped on the tab strip', () => {
    const containerId = registerContainer(ViewContainerLocation.SecondarySideBar, 'Sessions')
    const { viewDescriptorService } = setup(secondarySideBarConfig)

    const tabStrip = screen.getByRole('tablist')
    viewDragData.set({ kind: 'view', id: `${containerId}.main` })
    fireEvent.dragOver(tabStrip, dataTransfer())
    fireEvent.drop(tabStrip, dataTransfer())

    expect(viewDescriptorService.getViewContainerByViewId(`${containerId}.main`)?.id).toBe(
      containerId,
    )
  })
})
