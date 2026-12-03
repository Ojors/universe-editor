/*---------------------------------------------------------------------------------------------
 *  AutoSaveContribution — runs `files.autoSave` in afterDelay / onFocusChange mode.
 *
 *  Content events come from the shared Monaco models rather than EditorInput's dirty
 *  event: dirty only flips once, so it cannot reset a debounce timer on every keystroke.
 *  Timers are keyed by the Monaco model URI and re-resolve a live input when they fire,
 *  so closing a tab between scheduling and saving never writes through a disposed input.
 *--------------------------------------------------------------------------------------------*/

import {
  Disposable,
  DisposableStore,
  IConfigurationService,
  IEditorGroupsService,
  ThrottledDelayer,
  markAsSingleton,
  type EditorInput,
  type IConfigurationChangeEvent,
  type IWorkbenchContribution,
} from '@universe-editor/platform'
import { MonacoModelRegistry } from '../workbench/editor/monaco/MonacoModelRegistry.js'
import type { monaco } from '../workbench/editor/monaco/MonacoLoader.js'
import { FileEditorRegistry } from '../services/editor/FileEditorRegistry.js'
import { DiffEditorRegistry } from '../services/editor/DiffEditorRegistry.js'
import { FileEditorInput } from '../services/editor/FileEditorInput.js'
import { DiffEditorInput } from '../services/editor/DiffEditorInput.js'
import {
  AUTO_SAVE_DELAY_KEY,
  AUTO_SAVE_MODE_KEY,
  parseAutoSaveDelay,
  parseAutoSaveMode,
  type AutoSaveMode,
} from '../services/editor/autoSaveSettings.js'
import type { SaveReason } from '../services/extensions/SaveParticipant.js'

type SavableInput = FileEditorInput | DiffEditorInput

interface ModelBinding {
  readonly model: monaco.editor.ITextModel
  readonly store: DisposableStore
}

interface FocusBinding {
  readonly input: EditorInput
  readonly subscription: { dispose(): void }
}

export class AutoSaveContribution extends Disposable implements IWorkbenchContribution {
  private _mode: AutoSaveMode
  private _delay: number
  private readonly _modelBindings = new Map<string, ModelBinding>()
  private readonly _timers = new Map<string, ThrottledDelayer<void>>()
  private readonly _focusBindings = new Map<monaco.editor.ICodeEditor, FocusBinding>()

  constructor(
    @IConfigurationService private readonly _config: IConfigurationService,
    @IEditorGroupsService private readonly _groups: IEditorGroupsService,
  ) {
    super()
    this._mode = parseAutoSaveMode(_config.get(AUTO_SAVE_MODE_KEY))
    this._delay = parseAutoSaveDelay(_config.get(AUTO_SAVE_DELAY_KEY))

    this._register(_config.onDidChangeConfiguration((event) => this._onConfigurationChanged(event)))

    for (const model of MonacoModelRegistry.models()) this._bindModel(model)
    this._register(
      MonacoModelRegistry.onDidAddModel(() => {
        for (const model of MonacoModelRegistry.models()) this._bindModel(model)
      }),
    )

    const reconcile = (): void => this._reconcileFocusBindings()
    this._register(FileEditorRegistry.onDidChange(reconcile))
    this._register(DiffEditorRegistry.onDidChange(reconcile))
    this._reconcileFocusBindings()
  }

  private _bindModel(model: monaco.editor.ITextModel): void {
    if (model.isDisposed()) return
    const key = model.uri.toString()
    const existing = this._modelBindings.get(key)
    if (existing?.model === model) return
    existing?.store.dispose()

    // Lives as long as the model (an open editor keeps it alive through teardown
    // leak snapshots); singleton-rooted like other service-lifetime subscriptions.
    const store = markAsSingleton(new DisposableStore())
    store.add(model.onDidChangeContent(() => this._onModelContent(model)))
    store.add(model.onWillDispose(() => this._forgetModel(key, model)))
    this._modelBindings.set(key, { model, store })
  }

  private _forgetModel(key: string, model: monaco.editor.ITextModel): void {
    const binding = this._modelBindings.get(key)
    if (binding?.model !== model) return
    binding.store.dispose()
    this._modelBindings.delete(key)
    this._cancelTimer(key)
  }

  private _onModelContent(model: monaco.editor.ITextModel): void {
    if (this._mode !== 'afterDelay') return
    const key = model.uri.toString()
    this._schedule(key, this._delay, () => this._saveByKey(key, 2))
  }

  private _schedule(key: string, delay: number, task: () => Promise<void>): void {
    let timer = this._timers.get(key)
    if (!timer) {
      timer = new ThrottledDelayer<void>(delay)
      this._timers.set(key, timer)
    }
    // A retrigger/cancel rejects the superseded promise by design; only the last run matters.
    void timer.trigger(task, delay).catch(() => {})
  }

  private async _saveByKey(key: string, reason: SaveReason): Promise<void> {
    if (reason === 2 && this._mode !== 'afterDelay') return
    if (reason === 3 && this._mode !== 'onFocusChange') return
    const target = this._findSaveTarget(key)
    if (!target) return
    try {
      await target.save(reason)
    } catch (err) {
      console.error('[auto-save] save failed:', err)
    }
  }

  private _findSaveTarget(key: string): SavableInput | undefined {
    let diffTarget: DiffEditorInput | undefined
    for (const group of this._groups.groups) {
      for (const input of group.editors) {
        if (input instanceof FileEditorInput) {
          if (input.isReadonly) continue
          const model = MonacoModelRegistry.peek(input.resource)
          if (!model || model.uri.toString() !== key) continue
          input.updateDirtyFromModel(model)
          // A FileEditorInput walks the full save pipeline (BOM, mtime, pending buffer),
          // so it wins over a diff sharing the same model.
          if (input.isDirty) return input
        } else if (input instanceof DiffEditorInput) {
          if (!input.modifiedEditable) continue
          if (input.peekModifiedModel()?.uri.toString() !== key) continue
          if (input.isDirty) diffTarget = input
        }
      }
    }
    return diffTarget
  }

  private _dirtyModelKey(input: EditorInput): string | undefined {
    if (input instanceof FileEditorInput) {
      if (input.isReadonly) return undefined
      const model = MonacoModelRegistry.peek(input.resource)
      if (!model) return undefined
      // Background tabs do not run FileEditor's content listener, so refresh here.
      input.updateDirtyFromModel(model)
      return input.isDirty ? model.uri.toString() : undefined
    }
    if (input instanceof DiffEditorInput) {
      if (!input.modifiedEditable || !input.isDirty) return undefined
      return input.peekModifiedModel()?.uri.toString()
    }
    return undefined
  }

  private _onConfigurationChanged(event: IConfigurationChangeEvent): void {
    if (
      !event.affectsConfiguration(AUTO_SAVE_MODE_KEY) &&
      !event.affectsConfiguration(AUTO_SAVE_DELAY_KEY)
    ) {
      return
    }
    this._mode = parseAutoSaveMode(this._config.get(AUTO_SAVE_MODE_KEY))
    this._delay = parseAutoSaveDelay(this._config.get(AUTO_SAVE_DELAY_KEY))
    this._cancelAllTimers()
    if (this._mode === 'afterDelay') this._scheduleDirtyInputs()
  }

  private _scheduleDirtyInputs(): void {
    const scheduled = new Set<string>()
    for (const group of this._groups.groups) {
      for (const input of group.editors) {
        const key = this._dirtyModelKey(input)
        if (!key || scheduled.has(key)) continue
        scheduled.add(key)
        this._schedule(key, this._delay, () => this._saveByKey(key, 2))
      }
    }
  }

  private _reconcileFocusBindings(): void {
    const live = new Map<monaco.editor.ICodeEditor, EditorInput>()
    for (const entry of FileEditorRegistry.entries()) live.set(entry.editor, entry.input)
    for (const entry of DiffEditorRegistry.entries()) {
      live.set(entry.editor.getModifiedEditor(), entry.input)
    }

    for (const [editor, binding] of this._focusBindings) {
      if (live.get(editor) === binding.input) continue
      binding.subscription.dispose()
      this._focusBindings.delete(editor)
    }

    for (const [editor, input] of live) {
      if (this._focusBindings.has(editor)) continue
      try {
        const subscription = editor.onDidBlurEditorText(() => this._onEditorBlur(input))
        this._focusBindings.set(editor, { input, subscription })
      } catch {
        // The editor may be mid-dispose; the next registry event reconciles again.
      }
    }
  }

  private _onEditorBlur(input: EditorInput): void {
    if (this._mode !== 'onFocusChange') return
    const key = this._dirtyModelKey(input)
    if (!key) return
    this._schedule(key, 0, () => this._saveByKey(key, 3))
  }

  private _cancelTimer(key: string): void {
    const timer = this._timers.get(key)
    if (!timer) return
    this._timers.delete(key)
    timer.cancel()
    timer.dispose()
  }

  private _cancelAllTimers(): void {
    for (const key of [...this._timers.keys()]) this._cancelTimer(key)
  }

  override dispose(): void {
    for (const binding of this._modelBindings.values()) binding.store.dispose()
    this._modelBindings.clear()
    this._cancelAllTimers()
    for (const binding of this._focusBindings.values()) binding.subscription.dispose()
    this._focusBindings.clear()
    super.dispose()
  }
}
