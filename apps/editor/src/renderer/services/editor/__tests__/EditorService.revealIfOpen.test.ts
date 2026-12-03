/*---------------------------------------------------------------------------------------------
 *  Tests for workbench.editor.revealIfOpen / IOpenEditorServiceOptions.revealIfOpened.
 *--------------------------------------------------------------------------------------------*/

import { describe, expect, it, vi } from 'vitest'
import {
  GroupDirection,
  IFileService,
  InstantiationService,
  ServiceCollection,
  URI,
  type IConfigurationService,
  type IFileService as IFileServiceType,
} from '@universe-editor/platform'
import { EditorService } from '../EditorService.js'
import { EditorGroupsService } from '../EditorGroupsService.js'
import { FileEditorInput } from '../FileEditorInput.js'
import type { IWindowFocusService } from '../../windows/windowFocusService.js'

const REVEAL_SETTING = 'workbench.editor.revealIfOpen'

function makeFs(): IFileServiceType {
  return {
    _serviceBrand: undefined,
    async readFile() {
      return new Uint8Array()
    },
    async readFileText() {
      return 'hello'
    },
    async writeFile() {},
    async exists() {
      return true
    },
    async stat() {
      return { mtime: 1 } as Awaited<ReturnType<IFileServiceType['stat']>>
    },
    async list() {
      return []
    },
    async createDirectory() {},
    async delete() {},
    async rename() {},
  } as unknown as IFileServiceType
}

type FakeConfig = Pick<IConfigurationService, 'get'> & { setReveal(value: boolean): void }

function makeConfig(revealIfOpen: boolean): FakeConfig {
  let value = revealIfOpen
  return {
    get<T>(key: string, defaultValue?: T): T | undefined {
      return key === REVEAL_SETTING ? (value as T) : defaultValue
    },
    setReveal(next: boolean) {
      value = next
    },
  }
}

function makeWindowFocus(): IWindowFocusService {
  return {
    _serviceBrand: undefined,
    focusWindow: vi.fn(),
    focusGroup: vi.fn(),
    focusMainWindow: vi.fn(),
  } as unknown as IWindowFocusService
}

function makeEnv(config?: Pick<IConfigurationService, 'get'>, windowFocus?: IWindowFocusService) {
  const services = new ServiceCollection()
  services.set(IFileService, makeFs())
  const inst = new InstantiationService(services)
  const groupsService = new EditorGroupsService()
  const editorService = new EditorService(
    groupsService,
    undefined,
    undefined,
    undefined,
    config,
    windowFocus,
  )
  return { inst, groupsService, editorService }
}

function setupTwoGroups(
  inst: InstantiationService,
  groupsService: EditorGroupsService,
  editorService: EditorService,
) {
  const left = groupsService.activeGroup
  const leftInput = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
  editorService.openEditor(leftInput, { pinned: true })
  const right = groupsService.addGroup(left, GroupDirection.Right)
  groupsService.activateGroup(right)
  return { left, leftInput, right }
}

describe('EditorService revealIfOpen', () => {
  it('默认关闭：其它组已打开的文件仍在落点组重复打开', () => {
    const { inst, groupsService, editorService } = makeEnv()
    const { left, leftInput, right } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true })

    expect(opened).toBe(duplicate)
    expect(right.editors).toContain(duplicate)
    expect(left.editors).toEqual([leftInput])
    expect(leftInput.isDisposed).toBe(false)
    expect(groupsService.activeGroup).toBe(right)

    leftInput.dispose()
    duplicate.dispose()
  })

  it('配置开启：跨组 reveal 已有实例，不重复打开', () => {
    const windowFocus = makeWindowFocus()
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true), windowFocus)
    const { left, leftInput, right } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true })

    expect(opened).toBe(leftInput)
    expect(duplicate.isDisposed).toBe(true)
    expect(right.editors).toHaveLength(0)
    expect(left.activeEditor).toBe(leftInput)
    expect(groupsService.activeGroup).toBe(left)
    expect(groupsService.openTargetGroup).toBe(left)
    expect(windowFocus.focusGroup).toHaveBeenCalledWith(left)

    leftInput.dispose()
  })

  it('优先 reveal 到该 editor 为 active 的组，而不是 MRU 更近的后台标签', () => {
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true))
    const groupA = groupsService.activeGroup
    const inputA = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
    groupA.openEditor(inputA, { activate: true, pinned: true })

    const groupC = groupsService.addGroup(groupA, GroupDirection.Right)
    const inputC = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
    groupC.openEditor(inputC, { activate: true, pinned: true })
    const otherC = inst.createInstance(FileEditorInput, URI.file('/ws/other.ts'))
    groupC.openEditor(otherC, { activate: true, pinned: true })

    const groupB = groupsService.addGroup(groupC, GroupDirection.Right)
    groupsService.activateGroup(groupB)

    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
    const opened = editorService.openEditor(duplicate, { pinned: true })

    expect(opened).toBe(inputA)
    expect(groupsService.activeGroup).toBe(groupA)
    expect(groupC.activeEditor).toBe(otherC)

    inputA.dispose()
    inputC.dispose()
    otherC.dispose()
  })

  it('revealIfOpened: true 覆盖配置 false', () => {
    const { inst, groupsService, editorService } = makeEnv(makeConfig(false))
    const { left, leftInput } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true, revealIfOpened: true })

    expect(opened).toBe(leftInput)
    expect(groupsService.activeGroup).toBe(left)
    expect(duplicate.isDisposed).toBe(true)

    leftInput.dispose()
  })

  it('revealIfOpened: false 覆盖配置 true', () => {
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true))
    const { left, leftInput, right } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true, revealIfOpened: false })

    expect(opened).toBe(duplicate)
    expect(right.editors).toContain(duplicate)
    expect(left.editors).toEqual([leftInput])
    expect(groupsService.activeGroup).toBe(right)

    leftInput.dispose()
    duplicate.dispose()
  })

  it('activate: false 时不做跨组 reveal（后台打开）', () => {
    const windowFocus = makeWindowFocus()
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true), windowFocus)
    const { left, leftInput, right } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true, activate: false })

    expect(opened).toBe(duplicate)
    expect(right.editors).toContain(duplicate)
    expect(left.editors).toEqual([leftInput])
    expect(windowFocus.focusGroup).not.toHaveBeenCalled()

    leftInput.dispose()
    duplicate.dispose()
  })

  it('preserveFocus: true 仍 reveal，但不请求窗口聚焦', () => {
    const windowFocus = makeWindowFocus()
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true), windowFocus)
    const { left, leftInput } = setupTwoGroups(inst, groupsService, editorService)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true, preserveFocus: true })

    expect(opened).toBe(leftInput)
    expect(left.activeEditor).toBe(leftInput)
    expect(groupsService.activeGroup).toBe(left)
    expect(windowFocus.focusGroup).not.toHaveBeenCalled()

    leftInput.dispose()
  })

  it('锁定组中的已打开编辑器可以被 reveal', () => {
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true))
    const { left, leftInput } = setupTwoGroups(inst, groupsService, editorService)
    left.lock(true)
    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))

    const opened = editorService.openEditor(duplicate, { pinned: true })

    expect(opened).toBe(leftInput)
    expect(groupsService.activeGroup).toBe(left)
    expect(left.activeEditor).toBe(leftInput)

    leftInput.dispose()
  })

  it('跨辅助窗口 reveal 并请求窗口聚焦', () => {
    const windowFocus = makeWindowFocus()
    const { inst, groupsService, editorService } = makeEnv(makeConfig(true), windowFocus)
    const input = inst.createInstance(FileEditorInput, URI.file('/ws/aux.ts'))
    const aux = groupsService.createAuxiliaryPart({ activate: false })
    aux.activeGroup.openEditor(input, { activate: true, pinned: true })

    const duplicate = inst.createInstance(FileEditorInput, URI.file('/ws/aux.ts'))
    const opened = editorService.openEditor(duplicate, { pinned: true })

    expect(opened).toBe(input)
    expect(aux.activeGroup.activeEditor).toBe(input)
    expect(groupsService.openTargetGroup).toBe(aux.activeGroup)
    expect(windowFocus.focusGroup).toHaveBeenCalledWith(aux.activeGroup)

    input.dispose()
  })

  it('每次 openEditor 实时读取配置（热更新）', () => {
    const config = makeConfig(false)
    const { inst, groupsService, editorService } = makeEnv(config)
    const { left, leftInput, right } = setupTwoGroups(inst, groupsService, editorService)

    config.setReveal(true)
    const first = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
    expect(editorService.openEditor(first, { pinned: true })).toBe(leftInput)
    expect(groupsService.activeGroup).toBe(left)

    config.setReveal(false)
    groupsService.activateGroup(right)
    const second = inst.createInstance(FileEditorInput, URI.file('/ws/a.ts'))
    const opened = editorService.openEditor(second, { pinned: true })
    expect(opened).toBe(second)
    expect(right.editors).toContain(second)

    leftInput.dispose()
    second.dispose()
  })
})
