import { describe, expect, it } from 'vitest'
import {
  DEFAULT_AUTO_SAVE_DELAY_MS,
  MIN_AUTO_SAVE_DELAY_MS,
  parseAutoSaveDelay,
  parseAutoSaveMode,
} from '../autoSaveSettings.js'

describe('parseAutoSaveMode', () => {
  it('keeps the supported modes', () => {
    expect(parseAutoSaveMode('off')).toBe('off')
    expect(parseAutoSaveMode('afterDelay')).toBe('afterDelay')
    expect(parseAutoSaveMode('onFocusChange')).toBe('onFocusChange')
  })

  it('falls back to off for missing or unknown values', () => {
    expect(parseAutoSaveMode(undefined)).toBe('off')
    expect(parseAutoSaveMode(null)).toBe('off')
    expect(parseAutoSaveMode('AfterDelay')).toBe('off')
    expect(parseAutoSaveMode(42)).toBe('off')
  })
})

describe('parseAutoSaveDelay', () => {
  it('defaults a non-numeric value', () => {
    expect(parseAutoSaveDelay(undefined)).toBe(DEFAULT_AUTO_SAVE_DELAY_MS)
    expect(parseAutoSaveDelay('100')).toBe(DEFAULT_AUTO_SAVE_DELAY_MS)
    expect(parseAutoSaveDelay(Number.NaN)).toBe(DEFAULT_AUTO_SAVE_DELAY_MS)
    expect(parseAutoSaveDelay(Number.POSITIVE_INFINITY)).toBe(DEFAULT_AUTO_SAVE_DELAY_MS)
  })

  it('clamps to the schema minimum and floors fractions', () => {
    expect(parseAutoSaveDelay(99)).toBe(MIN_AUTO_SAVE_DELAY_MS)
    expect(parseAutoSaveDelay(100)).toBe(100)
    expect(parseAutoSaveDelay(100.9)).toBe(100)
    expect(parseAutoSaveDelay(250)).toBe(250)
  })

  it('clamps above the setTimeout ceiling', () => {
    expect(parseAutoSaveDelay(2_147_483_648)).toBe(2_147_483_647)
  })
})
