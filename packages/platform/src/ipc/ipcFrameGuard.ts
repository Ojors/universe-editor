/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Universe Editor Authors. All rights reserved.
 *  Frame-size guard for the JSON IPC envelope.
 *
 *  Why this exists: `defaultCodec.decode` is `JSON.parse(TextDecoder().decode(data))`,
 *  so a single inbound frame costs several times its wire size before anything in the
 *  app can react — the decoded string, the parse tree, and (for `$u8` payloads) the
 *  base64 text plus the rebuilt bytes all coexist. A renderer already holding gigabytes
 *  of live strings dies inside that one allocation, which is exactly what the crash
 *  dumps show: `parse ← decode`, `ran out of reservation`, 3.8GB of live lo_space.
 *
 *  So the frame size is treated as a first-class bound rather than a diagnostic: frames
 *  above the limit are refused, and every frame that crosses the warn line is counted
 *  so the next crash report can name the payload instead of guessing.
 *--------------------------------------------------------------------------------------------*/

const KIB = 1024
const MIB = 1024 * KIB

/**
 * Frames at or above this are counted and reported but still delivered. Set just above
 * the largest legitimate frame the app produces (ACP agent stdout is capped at 16MB by
 * `MAX_STDOUT_LINE_BYTES`, the workspace listing peaks around 8MB) yet below the
 * image-bearing prompt envelope (~34MB), so an oversized-by-design payload shows up in
 * the log rather than silently costing ~3.5× its size on decode.
 */
export const IPC_FRAME_WARN_BYTES = 32 * MIB

/**
 * Frames above this are refused. The default-config worst case is ~35MB, so this leaves
 * 3.6× headroom while keeping the worst decode peak (~3.5 × 128MB) inside what a 4GB
 * heap can absorb. Refusing is deliberately louder than dying: the sender degrades to an
 * `IPC_FRAME_TOO_LARGE` error response, so callers get a rejected promise instead of a
 * promise that never settles.
 */
export const IPC_FRAME_MAX_BYTES = 128 * MIB

export const IPC_FRAME_TOO_LARGE_CODE = 'IPC_FRAME_TOO_LARGE'
/** The frame never got built: the runtime ran out of memory mid-encode/decode. */
export const IPC_FRAME_ALLOCATION_FAILED_CODE = 'IPC_FRAME_ALLOCATION_FAILED'
/** The peer handed us something that is not a byte array at all. */
export const IPC_INVALID_FRAME_CODE = 'IPC_INVALID_FRAME'
/** The transport itself refused to take a well-formed frame. */
export const IPC_SEND_FAILED_CODE = 'IPC_SEND_FAILED'

/**
 * Every code the IPC layer degrades on rather than throwing at the caller. The renderer's
 * `isBenignError` branches on this set, so a new code has to be added here to be swallowed.
 */
export type IpcFrameErrorCode =
  | typeof IPC_FRAME_TOO_LARGE_CODE
  | typeof IPC_FRAME_ALLOCATION_FAILED_CODE
  | typeof IPC_INVALID_FRAME_CODE
  | typeof IPC_SEND_FAILED_CODE

export type IpcFrameVerdict = 'ok' | 'warn' | 'oversized'

/** Single decision point for frame size — pure, so codec, senders and tests agree. */
export function classifyIpcFrame(bytes: number): IpcFrameVerdict {
  if (bytes > IPC_FRAME_MAX_BYTES) return 'oversized'
  if (bytes >= IPC_FRAME_WARN_BYTES) return 'warn'
  return 'ok'
}

/**
 * Throws when the frame is over the limit. The one assertion every codec calls in both
 * directions, which is what makes the bound hold no matter which codec is in play — the
 * JSON one, the extension host's newline codec, or the remote tunnel's binary one.
 *
 * Returns normally rather than returning a verdict on purpose: the caller's next act is
 * always to build or parse the payload, and a boolean nobody checks is no guard at all.
 */
export function assertIpcFrameWithinLimit(bytes: number): void {
  if (bytes > IPC_FRAME_MAX_BYTES) throw new IpcFrameTooLargeError(bytes)
}

/**
 * Fast pre-check on the JSON text before it is handed to `TextEncoder`. UTF-8 never
 * encodes a UTF-16 code unit into fewer than one byte, so a string longer than the byte
 * limit cannot possibly fit — refusing here saves allocating the oversized buffer only to
 * throw it away. Deliberately not `length * 3`: that would refuse the large ASCII/base64
 * frames the encoder handles just fine.
 */
export function assertJsonTextWithinFrameLimit(codeUnits: number): void {
  if (codeUnits > IPC_FRAME_MAX_BYTES) throw new IpcFrameTooLargeError(codeUnits)
}

export type IpcFrameErrorReason = 'oversize' | 'allocation'

/**
 * Carries `code` so it survives the wire as a structured `WireError`: the receiving
 * side branches on identity rather than the human message.
 */
export class IpcFrameTooLargeError extends Error {
  readonly code: IpcFrameErrorCode = IPC_FRAME_TOO_LARGE_CODE
  readonly reason: IpcFrameErrorReason = 'oversize'
  constructor(
    readonly bytes: number,
    readonly limit: number = IPC_FRAME_MAX_BYTES,
  ) {
    super(`IPC frame of ${bytes} bytes exceeds the ${limit}-byte limit`)
    this.name = 'IpcFrameTooLargeError'
  }
}

/** Where in the codec the process ran out of memory. */
export type IpcAllocationStage = 'stringify' | 'encode' | 'decode' | 'parse'

/**
 * A frame that was legal by design but could not be materialised because the process is
 * out of memory. Extending {@link IpcFrameTooLargeError} is deliberate: every existing
 * degradation path already treats "this frame cannot be delivered" the same way, and a
 * second `instanceof` branch at each of them would be a chance to miss one.
 */
export class IpcFrameAllocationError extends IpcFrameTooLargeError {
  override readonly code: IpcFrameErrorCode = IPC_FRAME_ALLOCATION_FAILED_CODE
  override readonly reason: IpcFrameErrorReason = 'allocation'
  constructor(
    readonly stage: IpcAllocationStage,
    bytes: number,
  ) {
    super(bytes)
    this.name = 'IpcFrameAllocationError'
    this.message = `IPC frame of ${bytes} bytes could not be allocated during ${stage}`
  }
}

/** Something that is not a byte array reached the codec. Carries a shape, never the payload. */
export class IpcInvalidFrameError extends Error {
  readonly code = IPC_INVALID_FRAME_CODE
  constructor(readonly detail: string) {
    super(`IPC frame is not a byte array: ${detail}`)
    this.name = 'IpcInvalidFrameError'
  }
}

/** The transport threw while accepting an already-encoded frame. */
export class IpcSendError extends Error {
  readonly code = IPC_SEND_FAILED_CODE
  constructor(readonly detail: string) {
    super(`IPC transport refused to send a frame: ${detail}`)
    this.name = 'IpcSendError'
  }
}

// Matches the allocation failures V8 / Blink surface as ordinary `TypeError`s:
// `TextEncoder.encode` → "Failed to execute 'encode' on 'TextEncoder': Failed to allocate
// buffer.", `new Uint8Array` → "Invalid array length", V8 → "out of memory".
const ALLOCATION_MESSAGE =
  /failed to allocate buffer|allocation failed|invalid (?:array|string|typed array) length|out of memory/i

/**
 * Whether `err` means "we ran out of memory building/parsing this frame" rather than "the
 * peer sent something wrong". `SyntaxError` is excluded on purpose: `JSON.parse` embeds
 * the offending payload in its message, and a malformed frame is a protocol bug that must
 * stay loud. `InvalidCharacterError` (bad base64 via `atob`) is likewise *not* an
 * allocation failure — it is a corrupt frame.
 */
export function isIpcAllocationFailure(err: unknown): boolean {
  if (err instanceof IpcFrameAllocationError) return true
  if (err instanceof SyntaxError) return false
  if (err instanceof RangeError) return true
  return err instanceof Error && ALLOCATION_MESSAGE.test(err.message)
}

/**
 * Shape-only description of a value that should have been a frame: type, constructor name
 * and length when it has one. Never inspects the payload, so it is safe to log while the
 * heap is under pressure.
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

export interface IpcFrameRecord {
  readonly ts: number
  readonly direction: 'in' | 'out'
  readonly bytes: number
  /**
   * Message kind, or `'unparsed'` / `'invalid-frame'` when the frame was refused before
   * decoding, `'allocation-failed:<stage>'` when it could not be built, and
   * `'send-failed:<kind>'` when the transport threw it back.
   */
  readonly type: string
  readonly channel: string
  /** Command / event name within the channel; empty when unknown. */
  readonly name: string
  /** Request id, or `0` for frames that carry none (events, unparsed). */
  readonly id: number
}

export interface IpcFrameSizeInfo {
  readonly bytes: number
  readonly direction: 'in' | 'out'
  readonly type: string
  readonly channel: string
  readonly name: string
  readonly id: number
  /**
   * Repeats of this same target folded away since the previous report. Absent on the
   * first report; the durable counter holds the true total either way.
   */
  readonly suppressed?: number
}

export interface IpcFrameOversizedInfo extends IpcFrameSizeInfo {
  readonly limit: number
}

export interface IpcFrameDiagnosticsOptions {
  readonly onOversized?: (info: IpcFrameOversizedInfo) => void
  readonly onWarn?: (info: IpcFrameSizeInfo) => void
}

let diagnostics: IpcFrameDiagnosticsOptions | undefined

function now(): number {
  return clock()
}
let clock: () => number = Date.now

/**
 * Wire the process-side sinks (logger + telemetry). `packages/platform` is Node-only and
 * cannot reach Electron's log paths, so each embedder installs its own sink at startup.
 * Not installing one is safe: frames are still classified, counted and recorded.
 */
export function setIpcFrameDiagnostics(options: IpcFrameDiagnosticsOptions | undefined): void {
  diagnostics = options
}

/**
 * A systematic oversize — one huge file read on a loop, a channel that always returns
 * too much — would otherwise emit a line per call and bury its own signal: the crash
 * package this guard came from contained 225 copies of a single message. Repeats of the
 * same target inside the window are counted and reported once, with the multiplier, when
 * the window turns over. The durable counter keeps the true total, so folding loses no
 * information, only noise.
 */
const ALERT_FOLD_WINDOW_MS = 1000

type AlertFold = { key: string; since: number; suppressed: number }

function createAlertFold(): AlertFold {
  return { key: '', since: 0, suppressed: 0 }
}

// One fold per alert tier. Sharing a single fold would let an inbound refusal reset an
// outbound warn's window (or vice versa), so a steady oversize plus a burst of large
// sends would report neither correctly.
const refusedFold = createAlertFold()
const warnFold = createAlertFold()

/** `undefined` = stay quiet; otherwise how many occurrences were folded since last time. */
function admitAlert(fold: AlertFold, key: string): number | undefined {
  const at = now()
  if (key !== fold.key) {
    fold.key = key
    fold.since = at
    fold.suppressed = 0
    return 0
  }
  if (at - fold.since >= ALERT_FOLD_WINDOW_MS) {
    const suppressed = fold.suppressed
    fold.since = at
    fold.suppressed = 0
    return suppressed
  }
  fold.suppressed++
  return undefined
}

// Preallocated ring over *every* frame. Recording runs on the hot path, so it must not
// allocate — `push`/`shift` would churn garbage precisely while the heap is under
// pressure. 64 slots is the tail a crash report is read for; sizes are kept both here
// and in the durable counters below because a burst of small frames can evict the tail.
const RING_SIZE = 64
// Mutable twin of IpcFrameRecord: the public shape is readonly, the slots are rewritten
// in place so recording never allocates.
type MutableFrameRecord = {
  ts: number
  direction: 'in' | 'out'
  bytes: number
  type: string
  channel: string
  name: string
  id: number
}
const ring: MutableFrameRecord[] = []
let ringCursor = 0
let ringFilled = 0

for (let i = 0; i < RING_SIZE; i++) {
  ring.push({ ts: 0, direction: 'in', bytes: 0, type: '', channel: '', name: '', id: 0 })
}

// Durable scalars, immune to ring eviction. The interesting question after a crash is
// usually "what is the largest thing this process ever put on the wire", which a tail
// window cannot answer once traffic resumes.
let framesSeen = 0
let warnedFrames = 0
let oversizedFrames = 0
let allocationFailures = 0
let sendFailures = 0
let largestBytes = 0
let largestLabel = ''

function recordRing(
  direction: 'in' | 'out',
  bytes: number,
  type: string,
  channel: string,
  name: string,
  id: number,
): void {
  const slot = ring[ringCursor]
  if (slot) {
    slot.ts = Date.now()
    slot.direction = direction
    slot.bytes = bytes
    slot.type = type
    slot.channel = channel
    slot.name = name
    slot.id = id
  }
  ringCursor = (ringCursor + 1) % RING_SIZE
  if (ringFilled < RING_SIZE) ringFilled++
}

/**
 * File one frame: ring slot, durable counters, and the sinks when it crosses a line.
 *
 * Positional args and no object literal on the steady path on purpose — this runs once
 * per message, and allocating per frame is exactly the garbage the heap does not need
 * while it is already under pressure. The info objects the sinks receive are built only
 * on the rare tiers, where the allocation cannot matter.
 */
export function reportIpcFrame(
  direction: 'in' | 'out',
  bytes: number,
  type: string,
  channel: string,
  name: string,
  id = 0,
): void {
  framesSeen++
  // Tracked for every frame, not just the flagged ones: "what is the largest frame this
  // process ever sent" is the question worth answering after a crash, and a 31MiB frame
  // that stayed under the warn line is still the answer.
  if (bytes > largestBytes) {
    largestBytes = bytes
    largestLabel = labelFor(direction, type, channel, name, id)
  }
  const verdict = classifyIpcFrame(bytes)
  if (verdict !== 'ok') {
    if (verdict === 'oversized') {
      oversizedFrames++
      const suppressed = admitAlert(refusedFold, `${direction}|${channel}|${name}`)
      if (suppressed !== undefined) {
        diagnostics?.onOversized?.({
          bytes,
          direction,
          type,
          channel,
          name,
          id,
          limit: IPC_FRAME_MAX_BYTES,
          ...(suppressed > 0 ? { suppressed } : {}),
        })
      }
    } else {
      warnedFrames++
      if (direction === 'out') {
        // Outbound warns come from a send loop by construction (the renderer is the
        // receiver of every one of them), so they fold like refusals. Inbound warns keep
        // reporting per frame.
        const suppressed = admitAlert(warnFold, `${direction}|${channel}|${name}`)
        if (suppressed !== undefined) {
          diagnostics?.onWarn?.({
            bytes,
            direction,
            type,
            channel,
            name,
            id,
            ...(suppressed > 0 ? { suppressed } : {}),
          })
        }
      } else {
        diagnostics?.onWarn?.({ bytes, direction, type, channel, name, id })
      }
    }
  }
  recordRing(direction, bytes, type, channel, name, id)
}

/**
 * A frame that never existed on the wire: encoding or decoding it ran out of memory.
 *
 * Recorded in the ring and counted, but deliberately *not* fed through the size tiers —
 * the byte count of a frame that could not be built says nothing about the frame limit —
 * and never through the sinks, which is one of the paths the "report an error over IPC"
 * loop itself travels. The original payload label is kept in the ring so the next
 * diagnostic package names the culprit instead of a bare `RangeError`.
 */
export function reportIpcAllocationFailure(
  direction: 'in' | 'out',
  bytes: number,
  stage: IpcAllocationStage,
  channel: string,
  name: string,
  id = 0,
): void {
  allocationFailures++
  recordRing(direction, bytes, `allocation-failed:${stage}`, channel, name, id)
}

/** A frame that was encoded but the transport threw it back. */
export function reportIpcSendFailure(
  direction: 'in' | 'out',
  bytes: number,
  type: string,
  channel: string,
  name: string,
  id = 0,
): void {
  sendFailures++
  recordRing(direction, bytes, `send-failed:${type}`, channel, name, id)
}

/**
 * `channel.name #id`, degrading through `channel.name` / `channel`, and prefixed with the
 * message kind. Frames that answer a request carry no channel on the wire, so for those
 * the kind plus the request id is all there is unless the sender knows better (see the
 * client-side label lookup in `ipc.ts`).
 */
export function frameTarget(type: string, channel: string, name: string, id: number): string {
  const base = name.length > 0 ? `${channel}.${name}` : channel
  // `Number.isFinite` rather than `id <= 0`: the id comes off the wire, and a malformed
  // frame would otherwise print `#undefined` on the one line that has to stay greppable.
  if (!Number.isFinite(id) || id <= 0) return base.length > 0 ? `${type} ${base}` : type
  return base.length > 0 ? `${type} ${base} #${id}` : `${type} #${id}`
}

function labelFor(
  direction: string,
  type: string,
  channel: string,
  name: string,
  id: number,
): string {
  return `${direction} ${frameTarget(type, channel, name, id)}`
}

export interface IpcFrameStats {
  readonly seen: number
  readonly warned: number
  readonly oversized: number
  /** Frames the process ran out of memory building; counted apart from `oversized`. */
  readonly allocationFailures: number
  /** Encoded frames the transport refused to take. */
  readonly sendFailures: number
  readonly largestBytes: number
  readonly largestLabel: string
}

export function ipcFrameStats(): IpcFrameStats {
  return {
    seen: framesSeen,
    warned: warnedFrames,
    oversized: oversizedFrames,
    allocationFailures,
    sendFailures,
    largestBytes,
    largestLabel,
  }
}

/** Oldest-first snapshot of the recent tail. */
export function snapshotIpcFrames(): readonly IpcFrameRecord[] {
  if (ringFilled === 0) return []
  const start = ringFilled < RING_SIZE ? 0 : ringCursor
  const out: IpcFrameRecord[] = []
  for (let i = 0; i < ringFilled; i++) {
    const slot = ring[(start + i) % RING_SIZE]
    if (slot) out.push({ ...slot })
  }
  return out
}

/**
 * One-line description of an alert, shared by every process's sink so main and renderer
 * logs read the same. Kept here rather than in each embedder because the wording is part
 * of what a future reader greps for, and two copies would drift.
 */
export function formatIpcFrameAlert(info: IpcFrameSizeInfo | IpcFrameOversizedInfo): string {
  const where = ` (${frameTarget(info.type, info.channel, info.name, info.id)})`
  const size = `${(info.bytes / MIB).toFixed(1)}MB`
  const folded = info.suppressed ? `, +${info.suppressed} more folded` : ''
  if ('limit' in info) {
    return `refused ${info.direction}bound ipc frame ${size}, over the ${(info.limit / MIB).toFixed(0)}MB limit${where}${folded}`
  }
  return `large ${info.direction}bound ipc frame ${size}${where}${folded}`
}

/** Human-readable dump for a crash report: the durable summary, then the recent tail. */
export function formatIpcFrames(limit = 24): string {
  const stats = ipcFrameStats()
  const headline =
    `ipc frames seen=${stats.seen} warned>=${Math.round(IPC_FRAME_WARN_BYTES / MIB)}MiB=${stats.warned} ` +
    `oversized=${stats.oversized} allocationFailed=${stats.allocationFailures} ` +
    `sendFailed=${stats.sendFailures} largest=${Math.round(stats.largestBytes / KIB)}KiB` +
    (stats.largestLabel.length > 0 ? ` (${stats.largestLabel})` : '')
  const frames = snapshotIpcFrames()
  const shown = limit > 0 ? frames.slice(Math.max(0, frames.length - limit)) : frames
  if (shown.length === 0) return `${headline}\nno ipc frames recorded`
  const lines = shown.map((f) => {
    const target = frameTarget(f.type, f.channel, f.name, f.id)
    return `  ${new Date(f.ts).toISOString()} ${f.direction} ${Math.round(f.bytes / KIB)}KiB ${target}`
  })
  return `${headline}\n${lines.join('\n')}`
}

/** Test seam: drop the ring, the counters, the fold windows and the installed sinks. */
export function resetIpcFrameDiagnosticsForTests(nowOverride?: () => number): void {
  diagnostics = undefined
  clock = nowOverride ?? Date.now
  refusedFold.key = ''
  refusedFold.since = 0
  refusedFold.suppressed = 0
  warnFold.key = ''
  warnFold.since = 0
  warnFold.suppressed = 0
  ringCursor = 0
  ringFilled = 0
  framesSeen = 0
  warnedFrames = 0
  oversizedFrames = 0
  allocationFailures = 0
  sendFailures = 0
  largestBytes = 0
  largestLabel = ''
  for (const slot of ring) {
    slot.ts = 0
    slot.direction = 'in'
    slot.bytes = 0
    slot.type = ''
    slot.channel = ''
    slot.name = ''
    slot.id = 0
  }
}
