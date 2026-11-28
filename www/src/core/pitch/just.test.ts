import { describe, test, expect } from 'vitest'
import { justOffset } from './just.ts'

const D = 2 // 드론 레

describe('where "in tune" sits over a drone', () => {
  test('no drone: equal temperament everywhere', () => {
    for (let m = 40; m < 100; m++) expect(justOffset(m, -1)).toBe(0)
  })
  test('thirds and sixths above the drone sit at their just place', () => {
    expect(justOffset(66, D)).toBeCloseTo(-13.69, 2) // 파♯4 = 장3
    expect(justOffset(65, D)).toBeCloseTo(15.64, 2) //  파4 = 단3
    expect(justOffset(71, D)).toBeCloseTo(-15.64, 2) // 시4 = 장6
    expect(justOffset(70, D)).toBeCloseTo(13.69, 2) //  시♭4 = 단6
  })
  test('fourth and fifth are pure (2 cents off equal temperament), unison and octave stay', () => {
    expect(justOffset(69, D)).toBeCloseTo(1.96, 2) //  라4 = 5도
    expect(justOffset(67, D)).toBeCloseTo(-1.96, 2) // 솔4 = 4도
    expect(justOffset(62, D)).toBe(0); expect(justOffset(74, D)).toBe(0)
  })
  test('seconds, sevenths and the tritone keep equal temperament — no beatless place against a drone', () => {
    for (const m of [63, 64, 68, 72, 73]) expect(justOffset(m, D)).toBe(0) // 미♭ 미 솔♯ 도 도♯
  })
  test('the same interval in any octave, below the drone too', () => {
    for (const m of [42, 54, 66, 78, 90]) expect(justOffset(m, D)).toBeCloseTo(-13.69, 2)
    expect(justOffset(57, D)).toBeCloseTo(1.96, 2) // 라3 — 드론 아래의 5도도 같은 음이름이면 같은 자리
  })
})
