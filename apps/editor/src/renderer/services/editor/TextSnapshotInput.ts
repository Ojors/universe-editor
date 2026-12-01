/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  TextSnapshotInput — a read-only, in-memory tab showing a text version that has
 *  no working-tree file (a file added by a historical git commit, a Swarm
 *  revision, …). Used so "pure additions" open as one pane instead of a diff
 *  whose left side is blank.
 *
 *  Mirrors SchemaViewerInput's plumbing: the resource is a virtual scheme, the
 *  model is acquired from MonacoModelRegistry, and the buffer is never dirty.
 *  Transient by design (no serialize) — a restored window drops the tab.
 *--------------------------------------------------------------------------------------------*/

import { EditorInput, URI } from '@universe-editor/platform'
import { languageForResource } from '../../workbench/files/resourceLanguage.js'
import { MonacoModelRegistry } from '../../workbench/editor/monaco/MonacoModelRegistry.js'
import type { monaco } from '../../workbench/editor/monaco/MonacoLoader.js'
import { applyMinimalTextEdit } from './minimalModelEdit.js'

export class TextSnapshotInput extends EditorInput {
  static readonly TYPE_ID = 'textSnapshot'

  private readonly _resource: URI
  private _title: string
  private _content: string
  private _modelRefAcquired = false

  constructor(title: string, content: string, fileName: string, key: string) {
    super()
    this._title = title
    this._content = content
    // Keep the real basename in the path so languageForResource infers the
    // language, and carry the caller's key in the query so two snapshots of the
    // same file (different commits) never share a Monaco model.
    const normalized = fileName.replace(/\\/g, '/').replace(/^\/+/, '')
    this._resource = URI.from({ scheme: 'text-snapshot', path: `/${normalized}`, query: key })
  }

  override get typeId(): string {
    return TextSnapshotInput.TYPE_ID
  }

  override get resource(): URI {
    return this._resource
  }

  override get id(): string {
    return `textSnapshot:${this._resource.query}`
  }

  override getName(): string {
    return this._title
  }

  /** The tab icon comes from the real basename even though the identity is virtual. */
  getFileIconResource(): URI {
    return URI.from({ scheme: 'file', path: this._resource.path })
  }

  get language(): string {
    return languageForResource(this._resource)
  }

  get isReadonly(): boolean {
    return true
  }

  get isResolved(): boolean {
    return true
  }

  async resolve(): Promise<string> {
    return this._content
  }

  async resolveModel(): Promise<monaco.editor.ITextModel> {
    if (this._modelRefAcquired) {
      const existing = MonacoModelRegistry.peek(this._resource)
      if (existing) return existing
      this._modelRefAcquired = false
    }
    const model = MonacoModelRegistry.acquire(this._resource, this._content)
    this._modelRefAcquired = true
    return model
  }

  peekModel(): monaco.editor.ITextModel | undefined {
    if (!this._modelRefAcquired) return undefined
    return MonacoModelRegistry.peek(this._resource)
  }

  /** Refresh title/content when the workbench reuses this tab for a new open. */
  update(title: string, content: string): void {
    const titleChanged = title !== this._title
    const contentChanged = content !== this._content
    if (!titleChanged && !contentChanged) return
    this._title = title
    this._content = content
    if (titleChanged) this._onDidChangeLabel.fire()
    const model = this.peekModel()
    if (contentChanged && model && !model.isDisposed()) {
      applyMinimalTextEdit(model, this._content)
    }
  }

  override updateFrom(other: EditorInput): void {
    if (other instanceof TextSnapshotInput) {
      this.update(other._title, other._content)
    }
  }

  /** Read-only: nothing to persist, report success so save flows are no-ops. */
  override async save(): Promise<boolean> {
    return true
  }

  /** Read-only: dirty state never updates. */
  updateDirtyFromModel(): void {}

  override dispose(): void {
    if (this._modelRefAcquired) {
      MonacoModelRegistry.release(this._resource)
      this._modelRefAcquired = false
    }
    super.dispose()
  }
}
