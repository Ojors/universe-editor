/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Renderer-side Electron implementation of IMessagePassingProtocol.
 *  Wraps the thin `window.ipc` bridge exposed by the preload script.
 *--------------------------------------------------------------------------------------------*/

import {
  Emitter,
  IpcInvalidFrameError,
  type Event,
  type IMessagePassingProtocol,
} from '@universe-editor/platform'
import { describeFrameValue, toFrameBytes } from '../../shared/ipc/frameBytes.js'
import type { IpcBridge } from '../../preload/index.js'

export class RendererElectronProtocol implements IMessagePassingProtocol {
  private readonly _emitter = new Emitter<Uint8Array>()
  readonly onMessage: Event<Uint8Array> = this._emitter.event
  private _detach: (() => void) | undefined

  constructor(private readonly _bridge: IpcBridge) {
    this._detach = _bridge.onMessage((data) => this._emitter.fire(data))
  }

  send(data: Uint8Array): void {
    // Normalise on the renderer side too: `ChannelClient._send` can degrade a throw from
    // here into a rejected request plus a recorded frame, whereas a `TypeError` raised
    // inside the preload would reach the global error handler with none of that context.
    const bytes = toFrameBytes(data)
    if (!bytes) throw new IpcInvalidFrameError(describeFrameValue(data))
    this._bridge.send(bytes)
  }

  disconnect(): void {
    this._detach?.()
    this._detach = undefined
    this._emitter.dispose()
  }
}
