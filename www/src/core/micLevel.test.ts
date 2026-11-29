import { describe, it, expect } from 'vitest'
import { gateFor, isIPadNav, IPAD_QUIET_DB } from './micLevel.ts'

describe('micLevel', () => {
  it('leaves the gate alone on devices with a normal input level', () => {
    for (const r of [.010, .005, .002]) expect(gateFor(r, 0)).toBe(r)
  })
  it('lowers every sensitivity step by the same number of dB on an iPad', () => {
    for (const r of [.010, .005, .002]) expect(20 * Math.log10(r / gateFor(r, IPAD_QUIET_DB))).toBeCloseTo(12, 9)
  })
  it('each step on an iPad hears what the same step hears on a phone, 2 dB less (measured gap 14 dB, corrected 12)', () => {
    const MEASURED_GAP_DB = 20 * Math.log10(.010 / .002) // 아이패드 '높음' ≈ 폰 '낮음' — 두 문턱의 차이
    expect(MEASURED_GAP_DB).toBeCloseTo(14, 0)
    for (const r of [.010, .005, .002]) {
      const ipadInPhoneDb = 20 * Math.log10(gateFor(r, IPAD_QUIET_DB)) + MEASURED_GAP_DB // 아이패드 문턱을 폰 입력 크기로 옮긴 값
      expect(ipadInPhoneDb - 20 * Math.log10(r)).toBeCloseTo(MEASURED_GAP_DB - 12, 9) // ≈ +2 dB: 덜 고친 쪽(먼 말소리를 더 들이지 않게)
    }
  })
  it('tells an iPad from a Mac and a phone', () => {
    expect(isIPadNav({ platform: 'MacIntel', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15' })).toBe(true)
    expect(isIPadNav({ platform: 'iPad', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)' })).toBe(true)
    expect(isIPadNav({ platform: 'MacIntel', maxTouchPoints: 0, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15' })).toBe(false)
    expect(isIPadNav({ platform: 'iPhone', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' })).toBe(false)
    expect(isIPadNav({ platform: 'Linux armv81', maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (Linux; Android 16; SM-S931N) Chrome/142' })).toBe(false)
  })
})
