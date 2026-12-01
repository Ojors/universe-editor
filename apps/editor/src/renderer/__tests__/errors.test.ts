import { describe, expect, it } from 'vitest'
import {
  EXPECTED_COMMAND_FAILURE_NAME,
  markExpectedCommandFailure,
} from '@universe-editor/extensions-common'
import {
  IPC_FRAME_ALLOCATION_FAILED_CODE,
  IPC_FRAME_TOO_LARGE_CODE,
  IPC_INVALID_FRAME_CODE,
  IPC_SEND_FAILED_CODE,
} from '@universe-editor/platform'
import { isBenignError } from '../errors.js'

const tagged = (props: { name?: string; code?: string }): Error =>
  Object.assign(new Error('frame failure'), props)

describe('isBenignError', () => {
  it('flags the Monaco diff-worker mid-flight dispose error (Error object)', () => {
    expect(isBenignError(new Error('no diff result available'))).toBe(true)
  })

  it('flags it as a bare string too', () => {
    expect(isBenignError('Error: no diff result available')).toBe(true)
  })

  it('flags the ResizeObserver loop warning', () => {
    expect(isBenignError('ResizeObserver loop completed with undelivered notifications.')).toBe(
      true,
    )
  })

  it('flags an expected command failure as benign (no Output auto-reveal)', () => {
    expect(isBenignError(markExpectedCommandFailure(new Error('timed out after 30000ms')))).toBe(
      true,
    )
    expect(isBenignError(`${EXPECTED_COMMAND_FAILURE_NAME}: timed out`)).toBe(true)
  })

  it('flags the degraded frame-lifecycle failures as benign', () => {
    // The guard already recorded the frame (with channel/name), and reporting it over IPC
    // is itself one more encode on an exhausted heap.
    expect(isBenignError(tagged({ code: IPC_FRAME_ALLOCATION_FAILED_CODE }))).toBe(true)
    expect(isBenignError(tagged({ code: IPC_INVALID_FRAME_CODE }))).toBe(true)
    expect(isBenignError(tagged({ code: IPC_SEND_FAILED_CODE }))).toBe(true)
    // Wire-revived errors carry only the name, and a duplicate platform module instance
    // breaks `instanceof`, so the name has to be enough on its own.
    expect(isBenignError(tagged({ name: 'IpcFrameAllocationError' }))).toBe(true)
    expect(isBenignError(tagged({ name: 'IpcInvalidFrameError' }))).toBe(true)
    expect(isBenignError(tagged({ name: 'IpcSendError' }))).toBe(true)
  })

  it('keeps a genuine oversize refusal loud', () => {
    expect(
      isBenignError(tagged({ name: 'IpcFrameTooLargeError', code: IPC_FRAME_TOO_LARGE_CODE })),
    ).toBe(false)
    expect(isBenignError(new RangeError('Array buffer allocation failed'))).toBe(false)
  })

  it('does not flag genuine errors', () => {
    expect(isBenignError(new Error('TypeError: cannot read property x of undefined'))).toBe(false)
    expect(isBenignError('some other failure')).toBe(false)
    expect(isBenignError(undefined)).toBe(false)
    expect(isBenignError(null)).toBe(false)
  })
})
