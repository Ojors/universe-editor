/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Unified Part that hosts a ViewContainer location (SideBar / SecondarySideBar /
 *  Panel). The three areas share one data flow — read the active container for
 *  the location, resolve its views — and differ only along the axes captured in
 *  PaneCompositeConfig (header form, content form). Mirrors VSCode's
 *  AbstractPaneCompositePart, but as a declarative React component.
 *
 *  The whole part doubles as the drop target for its *location*: dropping a
 *  view or a whole container anywhere on it relocates the drag to here. That is
 *  what keeps an emptied part (e.g. the Secondary Side Bar after its last
 *  container was dragged away) usable — an empty part has no tab strip to drop
 *  onto, and without the part-level target the moved container could never be
 *  dragged back. More specific targets (tabs, view panes, container merge zones)
 *  handle their own drops first and call preventDefault; the part only claims
 *  what nothing else wanted.
 *--------------------------------------------------------------------------------------------*/

import { createElement, useState, type ComponentType, type DragEvent, type ReactNode } from 'react'
import { IViewsService, localize } from '@universe-editor/platform'
import type { IPart } from '@universe-editor/platform'
import { isElementLike } from '@universe-editor/workbench-ui'
import { useService, useObservable } from '../useService.js'
import { usePartContainer } from '../usePartContainer.js'
import { useViewDescriptors } from '../dnd/useViewDescriptors.js'
import { dragContainsView, viewDragData, type ViewDragPayload } from '../dnd/viewDragData.js'
import { applyViewDrop } from '../dnd/applyViewDrop.js'
import { ViewPaneContainer } from '../sidebar/ViewPaneContainer.js'
import {
  ViewComponentRegistry,
  type IViewComponentProps,
} from '../../services/views/ViewComponentRegistry.js'
import { PaneCompositeHeader } from './PaneCompositeHeader.js'
import { TiledViews } from './TiledViews.js'
import type { PaneCompositeConfig } from './paneCompositeConfigs.js'
import styles from './PaneComposite.module.css'

const resolveViewComponent = (
  componentKey: string,
): ComponentType<IViewComponentProps> | undefined => ViewComponentRegistry.get(componentKey)

interface Props {
  part?: IPart | undefined
  config: PaneCompositeConfig
}

export function PaneCompositePart({ part, config }: Props) {
  const viewsService = useService(IViewsService)
  const viewDescriptors = useViewDescriptors()
  const activeByLocation = useObservable(viewsService.activeContainerByLocation)
  const activeId = activeByLocation[config.location]
  const activeContainer = activeId ? viewDescriptors.getViewContainerById(activeId) : undefined
  const containerRef = usePartContainer<HTMLElement>(part)
  const [locationDropActive, setLocationDropActive] = useState(false)

  const views = activeContainer ? viewDescriptors.getViewsByContainer(activeContainer.id) : []
  const onlyView = views.length === 1 ? views[0] : undefined

  const dropPayload = (e: DragEvent): ViewDragPayload | undefined =>
    dragContainsView(e.dataTransfer) ? viewDragData.get() : undefined

  // Already homed here: moving it onto its own location is a no-op, so don't
  // claim the drop (or paint the highlight) for it. The exception is a view
  // sharing its container, dropped outside a container body (tab strip, header
  // toolbar): that splits it out into a container of its own, like dropping on
  // the ActivityBar's empty area does for the Primary Side Bar.
  const payloadLivesHere = (payload: ViewDragPayload, e: DragEvent): boolean => {
    if (payload.kind === 'container') {
      return viewDescriptors.getViewContainerLocation(payload.id) === config.location
    }
    if (viewDescriptors.getViewLocationById(payload.id) !== config.location) return false
    const home = viewDescriptors.getViewContainerByViewId(payload.id)
    const shared = home !== undefined && viewDescriptors.getViewsByContainer(home.id).length > 1
    const overContainerBody =
      isElementLike(e.target) && e.target.closest('[data-container-drop]') !== null
    return !shared || overContainerBody
  }

  const onLocationDragOver = (e: DragEvent) => {
    // A nested target (tab / view pane / merge zone) already accepted this drag.
    const payload = e.defaultPrevented ? undefined : dropPayload(e)
    if (!payload || payloadLivesHere(payload, e)) {
      setLocationDropActive(false)
      return
    }
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    setLocationDropActive(true)
  }

  const onLocationDrop = (e: DragEvent) => {
    setLocationDropActive(false)
    // A nested target (tab / view pane / merge zone) already claimed this drop.
    if (e.defaultPrevented) return
    const payload = dropPayload(e)
    if (!payload || payloadLivesHere(payload, e)) return
    e.preventDefault()
    applyViewDrop(viewDescriptors, payload, { kind: 'location', location: config.location })
    // Land on what the user actually dragged: seeding would otherwise pick the
    // location's first container (the drag target is appended at the end).
    const containerId =
      payload.kind === 'container'
        ? payload.id
        : viewDescriptors.getViewContainerByViewId(payload.id)?.id
    if (containerId !== undefined) viewsService.openViewContainer(containerId)
  }

  const rootProps: Record<string, unknown> = {
    ref: containerRef,
    className: [
      config.rootTag === 'aside' ? styles['sidebar'] : styles['panel'],
      locationDropActive ? styles['locationDrop'] : '',
    ]
      .filter(Boolean)
      .join(' '),
    'data-testid': config.testId,
    'data-active-view-container': activeContainer?.id ?? '',
    tabIndex: -1,
    onDragOver: onLocationDragOver,
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setLocationDropActive(false)
    },
    onDrop: onLocationDrop,
  }
  if (config.exposeActiveView) rootProps['data-active-view'] = onlyView?.id

  const emptyBody: ReactNode = (
    <div className={styles['emptyDropZone']}>
      <p className={styles['empty']}>
        {localize('viewContainer.dropHint', 'Drag a view or view container here')}
      </p>
    </div>
  )

  // Text-label header has nothing to show without an active container, so the
  // root keeps just the drop hint (preserves SideBar's prior empty behavior
  // while still offering a drop target). The tabs header is always rendered so
  // its tab strip remains visible.
  if (!activeContainer && config.header === 'label') {
    return createElement(config.rootTag, rootProps, emptyBody)
  }

  const header = (
    <PaneCompositeHeader
      mode={config.header}
      location={config.location}
      partId={config.partId}
      activeContainer={activeContainer}
      onlyView={onlyView}
    />
  )

  const content: ReactNode = !activeContainer ? (
    emptyBody
  ) : config.content === 'stack' || views.length > 1 ? (
    // Tiles stack every view at full height, so a container that gained a
    // second view (e.g. Terminal merged into Output) would hide all but the
    // first: multi-view containers need the collapsible pane stack.
    <div className={styles['views']}>
      <ViewPaneContainer
        containerId={activeContainer.id}
        views={views}
        resolve={resolveViewComponent}
        {...(config.emptyMessage ? { emptyMessage: config.emptyMessage } : {})}
      />
    </div>
  ) : (
    <TiledViews views={views} resolve={resolveViewComponent} />
  )

  return createElement(config.rootTag, rootProps, header, content)
}
