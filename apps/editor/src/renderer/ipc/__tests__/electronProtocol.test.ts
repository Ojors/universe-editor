import { describe, expect, it } from 'vitest'
import { IpcInvalidFrameError } from '@universe-editor/platform'
import type { IpcBridge } from '../../../preload/index.js'
import { RendererElectronProtocol } from '../electronProtocol.js'

const bridgeWith = (sent: Uint8Array[]): IpcBridge =>
  ({
    send: (data: Uint8Array) => sent.push(data),
    onMessage: () => () => {},
  }) as unknown as IpcBridge

describe('RendererElectronProtocol', () => {
  it('forwards frame bytes unchanged', () => {
    const sent: Uint8Array[] = []
    const protocol = new RendererElectronProtocol(bridgeWith(sent))

    protocol.send(Uint8Array.from([1, 2, 3]))

    expect(sent).toHaveLength(1)
    expect(Array.from(sent[0] ?? [])).toEqual([1, 2, 3])
  })

  it('raises a named error instead of handing a non-frame to the bridge', () => {
    const sent: Uint8Array[] = []
    const protocol = new RendererElectronProtocol(bridgeWith(sent))

    expect(() => protocol.send(null as unknown as Uint8Array)).toThrow(IpcInvalidFrameError)
    expect(sent).toHaveLength(0)
  })
})
