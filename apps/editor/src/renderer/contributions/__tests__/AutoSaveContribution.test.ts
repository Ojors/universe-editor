/*---------------------------------------------------------------------------------------------
 *  Tests for AutoSaveContribution — `files.autoSave` afterDelay / onFocusChange.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Emitter,
  URI,
  type EditorInput,
  type IConfigurationChangeEvent,
  type IConfigurationService,
  type IEditorGroupsService,
  type IFileService as IFileServiceType,
} from '@universe-editor/platform'
import type { monaco } from '../../workbench/editor/monaco/MonacoLoader.js'
import { AutoSaveContribution } from '../AutoSaveContribution.js'
import { MonacoModelRegistry } from '../../workbench/editor/monaco/MonacoModelRegistry.js'
import { FileEditorRegistry } from '../../services/editor/FileEditorRegistry.js'
import { DiffEditorRegistry } from '../../services/editor/DiffEditorRegistry.js'
import { FileEditorInput } from '../../services/editor/FileEditorInput.js'
import { DiffEditorInput } from '../../services/editor/DiffEditorInput.js'
import { UntitledEditorInput } from '../../services/editor/UntitledEditorInput.js'
import { SaveParticipant } from '../../services/extensions/SaveParticipant.js'
import { AUTO_SAVE_DELAY_KEY, AUTO_SAVE_MODE_KEY } from '../../services/editor/autoSaveSettings.js'

function makeFs(initial: Record<string, string> = {}): IFileServiceType & {
  store: Record<string, string>
  writes: Array<{ path: string; content: string }>
} {
  const store = { ...initial }
  const writes: Array<{ path: string; content: string }> = []
  return {
    _serviceBrand: undefined,
    store,
    writes,
    async readFile() {
      throw new Error('not implemented')
    },
    async readFileHead() {
      throw new Error('not implemented')
    },
    async readFileText(resource: URI) {
      const v = store[resource.toString()]
      if (v === undefined) throw new Error('ENOENT')
      return v
    },
    async writeFile(resource: URI, content: Uint8Array | string) {
      const text = typeof content === 'string' ? content : new TextDecoder().decode(content)
      store[resource.toString()] = text
      writes.push({ path: resource.toString(), content: text })
    },
    async exists() {
      return false
    },
    async stat() {
      throw new Error('not implemented')
    },
    async list() {
      return []
    },
    async createDirectory() {},
    async delete() {},
    async rename() {},
    async copy() {},
    async listRecursive() {
      return []
    },
  } as IFileServiceType & {
    store: Record<string, string>
    writes: Array<{ path: string; content: string }>
  }
}

class FakeConfig {
  private readonly _values = new Map<string, unknown>()
  private readonly _onDidChange = new Emitter<IConfigurationChangeEvent>()
  readonly onDidChangeConfiguration = this._onDidChange.event

  constructor(values: Record<string, unknown>) {
    for (const [key, value] of Object.entries(values)) this._values.set(key, value)
  }

  get<T>(key: string, defaultValue?: T): T | undefined {
    return (this._values.has(key) ? this._values.get(key) : defaultValue) as T | undefined
  }

  set(key: string, value: unknown): void {
    this._values.set(key, value)
    this._onDidChange.fire({ keys: [key], affectsConfiguration: (k) => k === key })
  }

  dispose(): void {
    this._onDidChange.dispose()
  }
}

interface TestGroups {
  readonly group: { editors: EditorInput[] }
  readonly groups: Array<{ editors: EditorInput[] }>
}

function makeGroups(): TestGroups {
  const group = { editors: [] as EditorInput[] }
  return { group, groups: [group] }
}

function makeFakeEditor(): {
  editor: monaco.editor.IStandaloneCodeEditor
  blur: () => void
} {
  let listener: (() => void) | undefined
  const editor = {
    onDidBlurEditorText: (cb: () => void) => {
      listener = cb
      return {
        dispose: () => {
          if (listener === cb) listener = undefined
        },
      }
    },
  } as unknown as monaco.editor.IStandaloneCodeEditor
  return { editor, blur: () => listener?.() }
}

describe('AutoSaveContribution', () => {
  let fs: ReturnType<typeof makeFs>
  let config: FakeConfig
  let groups: TestGroups
  let contribution: AutoSaveContribution

  beforeEach(() => {
    vi.useFakeTimers()
    MonacoModelRegistry._resetForTests()
    FileEditorRegistry._resetForTests()
    DiffEditorRegistry._resetForTests()
    fs = makeFs()
    config = new FakeConfig({ [AUTO_SAVE_MODE_KEY]: 'afterDelay', [AUTO_SAVE_DELAY_KEY]: 100 })
    groups = makeGroups()
    contribution = createContribution()
  })

  afterEach(() => {
    contribution.dispose()
    config.dispose()
    vi.restoreAllMocks()
    MonacoModelRegistry._resetForTests()
    FileEditorRegistry._resetForTests()
    DiffEditorRegistry._resetForTests()
    vi.useRealTimers()
  })

  function createContribution(): AutoSaveContribution {
    return new AutoSaveContribution(
      config as unknown as IConfigurationService,
      groups as unknown as IEditorGroupsService,
    )
  }

  async function makeFileInput(
    uri: URI,
  ): Promise<{ input: FileEditorInput; model: monaco.editor.ITextModel }> {
    const input = new FileEditorInput(uri, fs)
    const model = await input.resolveModel()
    return { input, model }
  }

  it('saves a model acquired after construction, once and with the latest text', async () => {
    const uri = URI.file('/ws/late.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)
    const participate = vi.spyOn(SaveParticipant, 'participate')

    model.setValue('a')
    await vi.advanceTimersByTimeAsync(60)
    model.setValue('ab')
    await vi.advanceTimersByTimeAsync(60)
    expect(fs.writes).toEqual([])

    await vi.advanceTimersByTimeAsync(40)
    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'ab' }])
    expect(participate).toHaveBeenCalledWith(model, 2)
    expect(input.isDirty).toBe(false)
  })

  it('binds models that existed before construction', async () => {
    const uri = URI.file('/ws/early.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    contribution.dispose()
    contribution = createContribution()
    groups.group.editors.push(input)

    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(100)
    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
  })

  it('does not save while autoSave is off', async () => {
    config.set(AUTO_SAVE_MODE_KEY, 'off')
    const uri = URI.file('/ws/off.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)

    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(500)
    expect(fs.writes).toEqual([])
  })

  it('cancels a pending save when autoSave is turned off', async () => {
    const uri = URI.file('/ws/cancel.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)

    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(50)
    config.set(AUTO_SAVE_MODE_KEY, 'off')
    await vi.advanceTimersByTimeAsync(500)
    expect(fs.writes).toEqual([])
  })

  it('saves already-dirty files after enabling afterDelay', async () => {
    config.set(AUTO_SAVE_MODE_KEY, 'off')
    const uri = URI.file('/ws/enable.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)
    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(500)
    expect(fs.writes).toEqual([])

    config.set(AUTO_SAVE_MODE_KEY, 'afterDelay')
    await vi.advanceTimersByTimeAsync(99)
    expect(fs.writes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
  })

  it('reschedules with the new delay when files.autoSaveDelay changes', async () => {
    config.set(AUTO_SAVE_DELAY_KEY, 1000)
    const uri = URI.file('/ws/delay.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)

    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(50)
    config.set(AUTO_SAVE_DELAY_KEY, 100)
    await vi.advanceTimersByTimeAsync(99)
    expect(fs.writes).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
  })

  it('leaves pending timers alone for unrelated configuration keys', async () => {
    const uri = URI.file('/ws/unrelated.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)

    model.setValue('changed')
    await vi.advanceTimersByTimeAsync(50)
    config.set('editor.fontSize', 14)
    await vi.advanceTimersByTimeAsync(50)
    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
  })

  it('skips read-only file editors and untitled buffers', async () => {
    const uri = URI.file('/ws/readonly.txt')
    fs.store[uri.toString()] = 'base'
    const readonlyInput = await makeFileInput(uri)
    readonlyInput.input.markReadonly()
    groups.group.editors.push(readonlyInput.input)

    const untitled = new UntitledEditorInput('Untitled-test', 'base')
    const untitledModel = await untitled.resolveModel()
    groups.group.editors.push(untitled)
    const untitledSave = vi.spyOn(untitled, 'save')

    readonlyInput.model.setValue('changed')
    untitledModel.setValue('changed')
    await vi.advanceTimersByTimeAsync(500)

    expect(fs.writes).toEqual([])
    expect(untitledSave).not.toHaveBeenCalled()
    untitled.dispose()
  })

  it('saves once when two file editors share the model', async () => {
    const uri = URI.file('/ws/shared.txt')
    fs.store[uri.toString()] = 'base'
    const first = await makeFileInput(uri)
    const second = await makeFileInput(uri)
    groups.group.editors.push(first.input, second.input)

    first.model.setValue('changed')
    await vi.advanceTimersByTimeAsync(100)

    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
    expect(first.input.isDirty).toBe(false)
    expect(second.input.isDirty).toBe(false)
  })

  it('auto-saves an editable diff with reason 2', async () => {
    const uri = URI.file('/ws/live.txt')
    fs.store[uri.toString()] = 'disk'
    const diff = new DiffEditorInput(uri, 'head', 'disk', undefined, undefined, true, fs)
    const model = diff.acquireModifiedModel()
    await vi.advanceTimersByTimeAsync(0)
    groups.group.editors.push(diff)
    const participate = vi.spyOn(SaveParticipant, 'participate')

    model.setValue('edited')
    await vi.advanceTimersByTimeAsync(100)

    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'edited' }])
    expect(participate).toHaveBeenCalledWith(model, 2)
    expect(diff.isDirty).toBe(false)
    diff.dispose()
  })

  it('does not auto-save snapshot diffs', async () => {
    const uri = URI.file('/ws/snapshot.txt')
    fs.store[uri.toString()] = 'disk'
    const diff = new DiffEditorInput(uri, 'head', 'disk', undefined, undefined, false, fs)
    const model = MonacoModelRegistry.acquire(uri, 'disk')
    groups.group.editors.push(diff)

    model.setValue('edited')
    await vi.advanceTimersByTimeAsync(500)

    expect(fs.writes).toEqual([])
    diff.dispose()
  })

  it('saves on text blur in onFocusChange mode with reason 3', async () => {
    config.set(AUTO_SAVE_MODE_KEY, 'onFocusChange')
    const uri = URI.file('/ws/focus.txt')
    fs.store[uri.toString()] = 'base'
    const { input, model } = await makeFileInput(uri)
    groups.group.editors.push(input)
    const fake = makeFakeEditor()
    FileEditorRegistry.register(input, fake.editor)
    const participate = vi.spyOn(SaveParticipant, 'participate')

    model.setValue('changed')
    fake.blur()
    await vi.advanceTimersByTimeAsync(0)

    expect(fs.writes).toEqual([{ path: uri.toString(), content: 'changed' }])
    expect(participate).toHaveBeenCalledWith(model, 3)
  })

  it('does not save on blur when the editor is clean or autoSave is off', async () => {
    config.set(AUTO_SAVE_MODE_KEY, 'onFocusChange')
    const uri = URI.file('/ws/focus-clean.txt')
    fs.store[uri.toString()] = 'base'
    const { input } = await makeFileInput(uri)
    groups.group.editors.push(input)
    const fake = makeFakeEditor()
    FileEditorRegistry.register(input, fake.editor)

    fake.blur()
    await vi.advanceTimersByTimeAsync(0)
    expect(fs.writes).toEqual([])

    config.set(AUTO_SAVE_MODE_KEY, 'off')
    fake.blur()
    await vi.advanceTimersByTimeAsync(0)
    expect(fs.writes).toEqual([])
  })

  it('stops saving after dispose and when the model is disposed', async () => {
    const firstUri = URI.file('/ws/dispose-contribution.txt')
    fs.store[firstUri.toString()] = 'base'
    const first = await makeFileInput(firstUri)
    groups.group.editors.push(first.input)
    first.model.setValue('changed')
    contribution.dispose()
    await vi.advanceTimersByTimeAsync(500)
    expect(fs.writes).toEqual([])

    contribution = createContribution()
    const secondUri = URI.file('/ws/dispose-model.txt')
    fs.store[secondUri.toString()] = 'base'
    const second = await makeFileInput(secondUri)
    groups.group.editors.push(second.input)
    second.model.setValue('changed')
    second.model.dispose()
    await vi.advanceTimersByTimeAsync(500)
    expect(fs.writes).toEqual([])
    second.input.dispose()
  })
})
