import { describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { describeFrameValue, requireFrameBytes, toFrameBytes } from '../frameBytes.js'

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values)

describe('toFrameBytes', () => {
  it('returns the payload of a Buffer, not its 8KB pool', () => {
    // Small Buffers are carved out of a shared pool; sending `value.buffer` wholesale is
    // how a 3-byte frame turns into kilobytes of foreign bytes.
    const buf = Buffer.from([1, 2, 3, 4]).subarray(1, 3)
    const frame = toFrameBytes(buf)
    expect(frame && Array.from(frame)).toEqual([2, 3])
    expect(frame?.byteLength).toBe(2)
  })

  it('accepts a Uint8Array, an ArrayBuffer and the structured-clone shape', () => {
    expect(toFrameBytes(bytes(1, 2))).toEqual(bytes(1, 2))

    const buffer = new ArrayBuffer(4)
    new Uint8Array(buffer).set([9, 8, 7, 6])
    expect(toFrameBytes(buffer)).toEqual(bytes(9, 8, 7, 6))

    expect(toFrameBytes({ buffer, byteOffset: 1, byteLength: 2 })).toEqual(bytes(8, 7))
    expect(toFrameBytes({ buffer })).toEqual(bytes(9, 8, 7, 6))
  })

  it('accepts a byte-valued array-like', () => {
    expect(toFrameBytes({ length: 3, 0: 0, 1: 127, 2: 255 })).toEqual(bytes(0, 127, 255))
  })

  it('rejects values that are not byte frames', () => {
    expect(toFrameBytes(null)).toBeUndefined()
    expect(toFrameBytes(undefined)).toBeUndefined()
    expect(toFrameBytes('abc')).toBeUndefined()
    expect(toFrameBytes({})).toBeUndefined()
    expect(toFrameBytes(new DataView(new ArrayBuffer(4)))).toBeUndefined()
    expect(toFrameBytes(new Int32Array(2))).toBeUndefined()
  })

  it('rejects malformed clone shapes and array-likes instead of guessing', () => {
    const buffer = new ArrayBuffer(4)
    expect(toFrameBytes({ buffer, byteOffset: 3, byteLength: 4 })).toBeUndefined()
    expect(toFrameBytes({ buffer, byteOffset: -1 })).toBeUndefined()
    expect(toFrameBytes({ length: -1 })).toBeUndefined()
    expect(toFrameBytes({ length: 1.5 })).toBeUndefined()
    expect(toFrameBytes({ length: 2, 0: 1, 1: 300 })).toBeUndefined()
    expect(toFrameBytes({ length: 2, 0: 1, 1: '2' })).toBeUndefined()
  })

  it('refuses an absurd array-like length before allocating it', () => {
    expect(toFrameBytes({ length: 64 * 1024 * 1024 + 1 })).toBeUndefined()
  })

  it('accepts frames created in another realm', () => {
    // The contextBridge is a realm boundary; `instanceof` is false across it while
    // `ArrayBuffer.isView` still holds.
    const foreign = runInNewContext('new Uint8Array([5, 6, 7])') as Uint8Array
    expect(Array.from(toFrameBytes(foreign) ?? [])).toEqual([5, 6, 7])

    const foreignBuffer = runInNewContext('new Uint8Array([4, 5]).buffer') as ArrayBuffer
    expect(Array.from(toFrameBytes(foreignBuffer) ?? [])).toEqual([4, 5])
  })
})

describe('describeFrameValue', () => {
  it('describes the shape without touching the payload', () => {
    const secret = { token: 'super-secret' }
    const description = describeFrameValue(secret)
    expect(description).toContain('Object')
    expect(description).not.toContain('super-secret')
    expect(describeFrameValue(null)).toBe('null')
    expect(describeFrameValue('abc')).toBe('string')
  })
})

describe('requireFrameBytes', () => {
  it('passes a frame through and tags the error for a non-frame', () => {
    expect(requireFrameBytes(bytes(1))).toEqual(bytes(1))
    try {
      requireFrameBytes({ buffer: 'nope' })
      expect.unreachable('should have thrown')
    } catch (err) {
      const error = err as Error & { code?: string }
      expect(error.name).toBe('IpcInvalidFrameError')
      expect(error.code).toBe('IPC_INVALID_FRAME')
    }
  })
})
