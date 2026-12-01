/*---------------------------------------------------------------------------------------------
 *  Tests for IPC degradation when the frame cannot be built, is not a frame, or the
 *  transport refuses it.
 *
 *  The size-limit paths are covered in ipcFrameGate.test.ts; what is covered here is the
 *  family the 0.25.0 diagnostic package showed: an exhausted-heap `TextEncoder`, a `$u8`
 *  payload whose rebuild dies inside the reviver, a `null` that crossed the bridge, and a
 *  transport that throws. None of them may surface as an uncaught error, and all of them
 *  must leave a label behind in the frame ring.
 *--------------------------------------------------------------------------------------------*/

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChannelClient,
  ChannelServer,
  createChannelFromObject,
  defaultCodec,
  InMemoryMessagePassingProtocol,
  type IMessagePassingProtocol,
  type IpcCodec,
} from '../../ipc/ipc.js'
import { Event } from '../../base/event.js'
import {
  IPC_FRAME_ALLOCATION_FAILED_CODE,
  IPC_SEND_FAILED_CODE,
  IpcFrameAllocationError,
  IpcInvalidFrameError,
  ipcFrameStats,
  resetIpcFrameDiagnosticsForTests,
  snapshotIpcFrames,
} from '../../ipc/ipcFrameGuard.js'

const flushMicrotasks = async (n = 5): Promise<void> => {
  for (let i = 0; i < n; i++) await Promise.resolve()
}

/** A transport whose `send` always throws, with no inbound traffic. */
class FailingProtocol implements IMessagePassingProtocol {
  readonly onMessage = Event.None
  send(): void {
    throw new Error('transport gone')
  }
}

const ALLOC = '__force_allocation_failure__'

/** Refuses with an allocation error for any message carrying the marker. */
const allocationCodec: IpcCodec = {
  encode(msg) {
    if (JSON.stringify(msg).includes(ALLOC)) throw new IpcFrameAllocationError('encode', 0)
    return defaultCodec.encode(msg)
  },
  decode: (data) => defaultCodec.decode(data),
}

/** A custom codec that raises a bare `RangeError`, as a non-JSON codec would. */
const rangeCodec: IpcCodec = {
  encode() {
    throw new RangeError('Invalid string length')
  },
  decode: (data) => defaultCodec.decode(data),
}

beforeEach(() => resetIpcFrameDiagnosticsForTests())
afterEach(() => vi.unstubAllGlobals())

describe('inbound frames that are not frames', () => {
  it('names the shape instead of dereferencing null', () => {
    expect(() => defaultCodec.decode(null as unknown as Uint8Array)).toThrow(IpcInvalidFrameError)
    expect(() => defaultCodec.decode({ buffer: 'nope' } as unknown as Uint8Array)).toThrow(
      /not a byte array: Object\(Object\)/,
    )
  })

  it('drops a null frame at the transport boundary and keeps serving', async () => {
    const [clientProto, serverProto] = InMemoryMessagePassingProtocol.createPair()
    const server = new ChannelServer(serverProto)
    const client = new ChannelClient(clientProto)
    server.registerChannel('math', createChannelFromObject({ add: (a) => (a as number) + 1 }))

    serverProto.send(null as unknown as Uint8Array)
    await flushMicrotasks()
    expect(snapshotIpcFrames().at(-1)).toMatchObject({ direction: 'in', type: 'invalid-frame' })

    await expect(client.getChannel('math').call('add', 1)).resolves.toBe(2)

    client.dispose()
    server.dispose()
  })
})

describe('allocation failure on decode', () => {
  it('drops a frame whose $u8 payload cannot be rebuilt and records the stage', async () => {
    // Build the frame while `atob` still works, then make the rebuild fail.
    const frame = defaultCodec.encode({
      type: 'event',
      channel: 'file',
      event: 'changed',
      data: new Uint8Array([1, 2, 3]),
    })
    const [clientProto, serverProto] = InMemoryMessagePassingProtocol.createPair()
    const client = new ChannelClient(clientProto)

    vi.stubGlobal('atob', () => {
      throw new RangeError('Array buffer allocation failed')
    })
    serverProto.send(frame)
    await flushMicrotasks()

    expect(ipcFrameStats()).toMatchObject({ allocationFailures: 1, oversized: 0 })
    expect(snapshotIpcFrames().at(-1)).toMatchObject({
      direction: 'in',
      type: 'allocation-failed:parse',
    })

    client.dispose()
  })

  it('drops a frame whose text cannot be decoded', async () => {
    const [clientProto, serverProto] = InMemoryMessagePassingProtocol.createPair()
    const client = new ChannelClient(clientProto)
    vi.stubGlobal(
      'TextDecoder',
      class {
        decode(): string {
          throw new RangeError('Array buffer allocation failed')
        }
      },
    )

    serverProto.send(defaultCodec.encode({ type: 'cancel', id: 1 }))
    await flushMicrotasks()

    expect(snapshotIpcFrames().at(-1)).toMatchObject({ type: 'allocation-failed:decode' })
    client.dispose()
  })
})

describe('allocation failure on encode', () => {
  it('rejects the caller when the encoder cannot allocate its buffer', async () => {
    const [clientProto] = InMemoryMessagePassingProtocol.createPair()
    const client = new ChannelClient(clientProto)
    vi.stubGlobal(
      'TextEncoder',
      class {
        encode(): Uint8Array {
          throw new TypeError(
            "Failed to execute 'encode' on 'TextEncoder': Failed to allocate buffer.",
          )
        }
      },
    )

    await expect(client.getChannel('big').call('get')).rejects.toMatchObject({
      name: 'IpcFrameAllocationError',
      code: IPC_FRAME_ALLOCATION_FAILED_CODE,
    })
    expect(ipcFrameStats().allocationFailures).toBe(1)
    expect(snapshotIpcFrames().at(-1)).toMatchObject({
      direction: 'out',
      type: 'allocation-failed:encode',
      channel: 'big',
      name: 'get',
    })

    client.dispose()
  })

  it('wraps a bare RangeError from a custom codec instead of letting it escape', async () => {
    const [clientProto] = InMemoryMessagePassingProtocol.createPair()
    const client = new ChannelClient(clientProto, true, rangeCodec)

    await expect(client.getChannel('big').call('get')).rejects.toBeInstanceOf(
      IpcFrameAllocationError,
    )
    expect(ipcFrameStats().allocationFailures).toBe(1)

    client.dispose()
  })

  it('answers with a degraded response the caller can act on', async () => {
    const [clientProto, serverProto] = InMemoryMessagePassingProtocol.createPair()
    const server = new ChannelServer(serverProto, true, allocationCodec)
    const client = new ChannelClient(clientProto, true, allocationCodec)
    server.registerChannel('big', createChannelFromObject({ get: () => ({ blob: ALLOC }) }))

    await expect(client.getChannel('big').call('get')).rejects.toMatchObject({
      name: 'IpcFrameAllocationError',
      code: IPC_FRAME_ALLOCATION_FAILED_CODE,
      message: expect.stringContaining('out of memory at the encode stage'),
    })

    client.dispose()
    server.dispose()
  })

  it('keeps a circular payload loud', () => {
    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    let caught: unknown
    try {
      defaultCodec.encode({ type: 'event', channel: 'x', event: 'e', data: circular })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(TypeError)
    expect(caught).not.toBeInstanceOf(IpcFrameAllocationError)
  })

  it('keeps malformed JSON loud', () => {
    expect(() => defaultCodec.decode(new TextEncoder().encode('{not json'))).toThrow(SyntaxError)
  })
})

describe('transport send failure', () => {
  it('rejects the pending request instead of leaving it hanging', async () => {
    const client = new ChannelClient(new FailingProtocol())

    await expect(client.getChannel('fileService').call('readFile')).rejects.toMatchObject({
      name: 'IpcSendError',
      code: IPC_SEND_FAILED_CODE,
    })
    expect(ipcFrameStats().sendFailures).toBe(1)
    expect(snapshotIpcFrames().at(-1)).toMatchObject({
      direction: 'out',
      type: 'send-failed:request',
      channel: 'fileService',
      name: 'readFile',
    })

    client.dispose()
  })

  it('swallows the failure for frames with no caller waiting', () => {
    const client = new ChannelClient(new FailingProtocol())
    expect(() => client.getChannel('feed').listen('update')(() => {})).not.toThrow()
    expect(ipcFrameStats().sendFailures).toBe(1)
    client.dispose()
  })

  it('does not turn a failed response send into an unhandled rejection', async () => {
    const server = new ChannelServer(new FailingProtocol())
    server.registerChannel('math', createChannelFromObject({ add: (a) => (a as number) + 1 }))

    expect(() =>
      server.handleMessage({ type: 'request', id: 1, channel: 'math', command: 'add', arg: 1 }),
    ).not.toThrow()
    await flushMicrotasks(10)

    expect(ipcFrameStats().sendFailures).toBe(1)
    expect(snapshotIpcFrames().at(-1)).toMatchObject({
      direction: 'out',
      type: 'send-failed:response',
      channel: 'math',
      name: 'add',
      id: 1,
    })

    server.dispose()
  })
})
