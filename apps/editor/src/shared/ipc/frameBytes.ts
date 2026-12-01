/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Normalise whatever crosses the contextBridge into a byte frame, for both directions.
 *
 *  Why this exists: the preload bridge is a realm boundary. Electron's structured clone
 *  hands a `Uint8Array` over on the inbound path but a `{ buffer, byteOffset, byteLength }`
 *  clone on others, and a renderer whose heap is already exhausted has been observed
 *  passing `null` through it. `Buffer.from(<that>)` then throws "The first argument must
 *  be one of type string, Buffer, ArrayBuffer, Array, or Array-like Object" — a per-frame
 *  `TypeError` that names neither the frame nor the cause. Making both directions agree on
 *  what a frame *is* turns that into one recorded, dropped frame.
 *
 *  Deliberately dependency-free (no `@universe-editor/platform` import): this module is
 *  bundled into the preload script, which must not drag the platform barrel along.
 *--------------------------------------------------------------------------------------------*/

/** Upper bound for the rarely-used array-like path; real frames come in as views. */
const MAX_ARRAY_LIKE_BYTES = 64 * 1024 * 1024

/**
 * `Uint8Array` view of `value`, or `undefined` when it is not a byte frame.
 *
 * A `Buffer` is returned as a view over exactly its own range — the underlying 8KB Node
 * pool is never sent, which is what a naive `new Uint8Array(buf.buffer)` would do.
 */
export function toFrameBytes(value: unknown): Uint8Array | undefined {
  // `ArrayBuffer.isView` first: it is cross-realm safe, while `instanceof` is false for a
  // view created in the other world.
  if (ArrayBuffer.isView(value)) {
    if ((value as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT !== 1) return undefined
    return viewOf(value.buffer, value.byteOffset, value.byteLength)
  }
  const tag = Object.prototype.toString.call(value)
  if (tag === '[object ArrayBuffer]' || tag === '[object SharedArrayBuffer]') {
    return viewOf(value as ArrayBufferLike, 0, undefined)
  }
  return fromCloneShape(value) ?? fromArrayLike(value)
}

/** Constructing a view over a detached buffer throws; a frame we cannot build is not a frame. */
function viewOf(
  buffer: ArrayBufferLike,
  byteOffset: number,
  byteLength: number | undefined,
): Uint8Array | undefined {
  try {
    return byteLength === undefined
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer, byteOffset, byteLength)
  } catch {
    return undefined
  }
}

function fromCloneShape(value: unknown): Uint8Array | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const shape = value as { buffer?: unknown; byteOffset?: unknown; byteLength?: unknown }
  // `buffer === value` would recurse forever on a self-referential impostor.
  if (shape.buffer === undefined || shape.buffer === value) return undefined
  const base = toFrameBytes(shape.buffer)
  if (!base) return undefined
  const offset = typeof shape.byteOffset === 'number' ? shape.byteOffset : 0
  const length = typeof shape.byteLength === 'number' ? shape.byteLength : base.byteLength - offset
  if (!Number.isInteger(offset) || !Number.isInteger(length)) return undefined
  if (offset < 0 || length < 0 || offset + length > base.byteLength) return undefined
  return base.subarray(offset, offset + length)
}

function fromArrayLike(value: unknown): Uint8Array | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const length = (value as { length?: unknown }).length
  if (typeof length !== 'number' || !Number.isInteger(length) || length < 0) return undefined
  // Check before allocating: a bogus `length` is exactly how an array-like turns into an
  // allocation the caller cannot afford.
  if (length > MAX_ARRAY_LIKE_BYTES) return undefined
  const bytes = new Uint8Array(length)
  const source = value as Record<number, unknown>
  for (let i = 0; i < length; i++) {
    const byte = source[i]
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) {
      return undefined
    }
    bytes[i] = byte
  }
  return bytes
}

/**
 * Shape-only description of a value that should have been a frame: type, constructor name
 * and declared length. Never inspects the payload, so it is safe to build while the heap
 * is under pressure and safe to put in a log.
 */
export function describeFrameValue(value: unknown): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  const type = typeof value
  if (type !== 'object' && type !== 'function') return type
  const tag = Object.prototype.toString.call(value).slice(8, -1)
  const ctor = (value as { constructor?: unknown }).constructor
  const ctorName =
    typeof ctor === 'function' && typeof (ctor as { name?: unknown }).name === 'string'
      ? (ctor as { name: string }).name
      : '?'
  const byteLength = (value as { byteLength?: unknown }).byteLength
  const length = (value as { length?: unknown }).length
  const size =
    typeof byteLength === 'number'
      ? ` byteLength=${byteLength}`
      : typeof length === 'number'
        ? ` length=${length}`
        : ''
  return `${tag}(${ctorName})${size}`
}

/**
 * `toFrameBytes`, or a thrown error naming the shape that arrived. Tagged with the same
 * `name` / `code` the platform's `IpcInvalidFrameError` carries so classification does not
 * depend on which side of the bridge noticed first.
 */
export function requireFrameBytes(value: unknown): Uint8Array {
  const bytes = toFrameBytes(value)
  if (bytes) return bytes
  const error = new Error(
    `IPC frame is not a byte array: ${describeFrameValue(value)}`,
  ) as Error & {
    code?: string
  }
  error.name = 'IpcInvalidFrameError'
  error.code = 'IPC_INVALID_FRAME'
  throw error
}
