import { describe, test, expect } from 'vitest'
import { createAnalyzer } from './analyzer.ts'
import { DEFAULT_TRACKER, type TrackerParams } from './tracker.ts'
import { keepInTrace, buildSegments } from '../trace.ts'

const sr = 44100, N = 4096
const tone = (f: number, harm = 4) => Float32Array.from({ length: N }, (_, i) => { let s = 0; for (let h = 1; h <= harm; h++) s += Math.sin(2 * Math.PI * f * h * i / sr) / h; return 0.3 * s })

/** 같은 창을 여러 번 넣어 트래커가 음이름을 확정하게 한 뒤(첫 시작 — 고르지 않은 소리면 coldAcquireFrames 까지) 마지막 프레임 */
function settle(refHz: number, playedHz: number) {
  const an = createAnalyzer({ sampleRate: sr, windowSize: N }); an.setSettings({ refHz, tolCents: 15, rmsMin: .008 })
  let f = an.process(tone(playedHz)); for (let i = 0; i < DEFAULT_TRACKER.coldAcquireFrames + 2; i++) f = an.process(tone(playedHz)); return f
}

describe('double bass below E1 — 5-string B0, C extension, a loose E string', () => {
  // 2.5.7 까지 hzMin 40: 38.9 Hz(60 ¢ 낮은 E1)는 YIN 탐색 끝의 포물선이 범위 밖으로 외삽돼 도♯1·도1 이 매 프레임 튀었고, B0·C1 은 아무것도 안 떴다
  const bass = (hz: number, sec = 1.5, fundDb = -12): Float32Array => { // 베이스는 기본음이 약하고 배음이 많다
    const x = new Float32Array(Math.round(sec * sr)); let ph = 0
    for (let i = 0; i < x.length; i++) { ph += 2 * Math.PI * hz / sr; let s = 0; for (let h = 1; h <= 24; h++) s += (h === 1 ? 10 ** (fundDb / 20) : 1 / h ** 0.9) * Math.sin(ph * h + h * 0.4); x[i] = 0.08 * s * Math.min(1, i / (0.1 * sr)) }
    return x
  }
  const read = (hz: number, refHz = 440) => {
    const a = createAnalyzer({ sampleRate: sr, windowSize: N }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz, tolCents: 10 })
    const x = bass(hz), midis: number[] = [], cents: number[] = []; let first = -1
    for (let end = N; end <= x.length; end += 1024) { const f = a.process(x.subarray(end - N, end)); if (f.hz > 0) { if (first < 0) first = end / sr; midis.push(f.midi); cents.push(f.cents) } }
    return { first, midis, cents }
  }
  test.each([['B0 (5-string)', 30.87, 23], ['C1 (extension)', 32.70, 24], ['E♭1 (loose E string, −100 ¢)', 38.89, 27], ['E1 −60 ¢ (reads E♭1 +40)', 41.2 * 2 ** (-60 / 1200), 27]])('%s reads its own note, steadily, within 0.5 s of a first start', (_, hz, midi) => {
    const r = read(hz)
    expect(r.first).toBeGreaterThan(0); expect(r.first).toBeLessThan(0.5) // 첫 시작: 깨끗하고 고르면 6 프레임, 아니면 18 프레임(≈ 0.45 s) — 낮은 음은 어택이 더 걸린다
    expect(r.midis.filter(m => m === midi).length / r.midis.length, `note ${midi} in every frame (${new Set(r.midis).size} different notes seen)`).toBeGreaterThan(0.98)
    const late = r.cents.slice(10); expect(Math.max(...late) - Math.min(...late), 'the number does not jump around').toBeLessThan(8)
  })
})

describe('analyzer: reference pitch (refHz) correction', () => {
  // 트래커 격자가 A=440 에 묶여 있으면 |오프셋| > 50 ¢ (바로크 415, 466) 에서 이웃 반음으로 라벨링된다 — 기준음을 따라가는지
  test.each([[442, 442], [440, 440], [432, 432], [425, 425], [415, 415], [466, 466], [410, 410]])('at refHz=%i that frequency reads A4 at 0 ¢', (ref, hz) => {
    const f = settle(ref, hz)
    expect(f.midi).toBe(69); expect(Math.abs(f.cents)).toBeLessThanOrEqual(2); expect(f.inTune).toBe(true)
    expect(Math.abs(1200 * Math.log2(f.hz / hz))).toBeLessThan(3) // 표시 주파수는 실제 값으로 되돌려진다
  })
  test('at refHz=415 an A string at 440 reads near A♯4 (+2 ¢), not A4 +102 ¢', () => {
    const f = settle(415, 440)
    expect(f.midi).toBe(70); expect(Math.abs(f.cents)).toBeLessThanOrEqual(3)
  })
  test('at refHz=442, 440 reads A4 −8 ¢ (in tune at ±15)', () => {
    const f = settle(442, 440)
    expect(f.midi).toBe(69); expect(Math.round(f.cents)).toBe(-8); expect(f.inTune).toBe(true)
  })
  test('cello C2 (65.4 Hz) is C2 regardless of refHz', () => {
    for (const ref of [415, 442, 466]) { const f = settle(ref, 65.41 * ref / 440); expect(f.midi).toBe(36) }
  })
})

describe('turning the A = drum while a note sounds', () => {
  // 2.5.7 까지: 트래커 상태가 440 정규화 공간에 있고 refK 만 즉시 바뀌어, 440 Hz 를 켠 채 442 로 돌리면 그 프레임에 "라4 0 ¢ 442.0 Hz" 가 뜨고
  // 숫자·초록·Hz 가 0.3~0.9 s 에 걸쳐 제자리로 미끄러졌다
  const sr48 = 48000, N48 = 4096, HOP = 1024
  const held = (hz: number, sec: number): Float32Array => { const x = new Float32Array(Math.round(sec * sr48)); let ph = 0; for (let i = 0; i < x.length; i++) { ph += 2 * Math.PI * hz / sr48; let s = 0; for (let h = 1; h <= 10; h++) s += Math.sin(ph * h + h) / h; x[i] = 0.1 * s * Math.min(1, i / (0.05 * sr48)) } return x }
  test.each([[440, 442, 69, -8], [440, 415, 70, 2], [440, 466, 68, 1], [442, 440, 69, 8]])('%i Hz held, A = → %i: the very next frame reads %s at %i ¢ with the Hz unchanged', (hz, ref, midi, cents) => {
    const a = createAnalyzer({ sampleRate: sr48, windowSize: N48 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 440, tolCents: 10 })
    const x = held(hz, 2); let end = N48
    for (; end / sr48 < 1; end += HOP) a.process(x.subarray(end - N48, end))
    a.setSettings({ refHz: ref })
    const f = a.process(x.subarray(end - N48, end))
    expect(f.midi).toBe(midi); expect(Math.abs(f.readCents - cents)).toBeLessThanOrEqual(1); expect(Math.abs(f.hz - hz)).toBeLessThan(1)
    expect(f.inTune).toBe(Math.abs(cents) <= 10)
  })
  test('dragging the drum 440 → 443 in 1 Hz steps every 100 ms: the Hz readout never follows the drum', () => {
    const a = createAnalyzer({ sampleRate: sr48, windowSize: N48 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 440, tolCents: 10 })
    const x = held(440, 3); let end = N48, ref = 440, k = 0
    for (; end + HOP <= x.length; end += HOP) {
      if (end / sr48 > 1 && ref < 443 && ++k % 5 === 0) { ref++; a.setSettings({ refHz: ref }) }
      const f = a.process(x.subarray(end - N48, end))
      if (end / sr48 > 0.5) { expect(Math.abs(f.hz - 440), `t=${(end / sr48).toFixed(2)} ref ${ref}`).toBeLessThan(1); expect(f.midi).toBe(69) }
    }
    expect(ref).toBe(443)
  })
})

describe('spectral match penalty', () => {
  /** 두 음이 겹친 신호 — 가상 기본음이 생기는 상황을 합성으로 재현 */
  function doubleStop(sr: number, n: number, f1: number, f2: number): Float32Array {
    const x = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const t = i / sr
      // 각 음은 기본음 + 배음 몇 개 (현악기처럼)
      for (const [f, a] of [[f1, .5], [f2, .5]] as const)
        for (let k = 1; k <= 5; k++) x[i] = x[i]! + a / k * Math.sin(2 * Math.PI * f * k * t)
    }
    return x
  }

  test('doesn’t show an unplayed lower note in a double stop', () => {
    const sr = 48000, N = 4096
    const a = createAnalyzer({ sampleRate: sr })
    a.setSettings({ rmsMin: .014, smoothing: .14, refHz: 440, tolCents: 15 })
    // A4(440) + E5(659.26) — 완전5도. 가상 기본음은 약 220 Hz 자리에 생길 수 있다.
    const x = doubleStop(sr, sr, 440, 659.26)
    const shown: number[] = []
    for (let end = N; end <= x.length; end += 1024) shown.push(a.process(x.subarray(end - N, end)).hz)
    const last = shown.slice(-10).filter(h => h > 0)
    // 표시된 값이 있다면 실제로 연주한 두 음 중 하나여야 한다 (그 아래 옥타브가 아니라)
    for (const h of last) expect(h).toBeGreaterThan(400)
  })

  test('the playing detector isn’t affected by the penalty — for single notes and double stops', () => {
    const sr = 48000, N = 4096
    // 페널티가 감지기 경로에 새면 이 값이 달라진다. 두 신호 모두에서 연주로 판정되어야 한다.
    for (const x of [
      Float32Array.from({ length: sr }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 440 * i / sr) + 0.2 * Math.sin(2 * Math.PI * 880 * i / sr)),
      doubleStop(sr, sr, 440, 659.26),
    ]) {
      const a = createAnalyzer({ sampleRate: sr })
      a.setSettings({ rmsMin: .014, smoothing: .14, refHz: 440, tolCents: 15 })
      let playingFrames = 0, total = 0
      for (let end = N; end <= x.length; end += 1024) { total++; if (a.process(x.subarray(end - N, end)).playing) playingFrames++ }
      expect(playingFrames / total).toBeGreaterThan(0.6) // 연주 중인 신호는 연주로 잡혀야 한다
    }
  })

  test('normal single notes aren’t penalized', () => {
    const sr = 48000, N = 4096
    const a = createAnalyzer({ sampleRate: sr })
    a.setSettings({ rmsMin: .014, smoothing: .14, refHz: 440, tolCents: 15 })
    const x = Float32Array.from({ length: sr }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 440 * i / sr) + 0.15 * Math.sin(2 * Math.PI * 880 * i / sr))
    let last = -1
    for (let end = N; end <= x.length; end += 1024) last = a.process(x.subarray(end - N, end)).hz
    expect(Math.abs(1200 * Math.log2(last / 440))).toBeLessThan(5)
  })
})

describe('one note, bowed again and again, reads as one unbroken line', () => {
  const sr = 48000, N = 4096, HOP = 1024
  /** 한 음을 활로 여러 번 긋는 소리: 활마다 짧은 틈(−30 dB) → 어택(소음 섞인 흔들리는 음정, 세기 올라감) → 지속. 5.5 Hz 비브라토 ±5 ¢. 잡음은 시드 고정 */
  function bowed(hz: number, strokeS: number, gapS: number, strokes = 6, seed = 9, ATT = 0.08, ATT_NOISE_DB = -10): Float32Array {
    const WOB = 40, LEAD = 0.4
    const randn = () => { let u = 0, v = 0; while (!u) u = (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32; while (!v) v = (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32; return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }
    const x = new Float32Array(Math.round((LEAD + strokes * strokeS) * sr)); let ph = 0, hp = 0, hpIn = 0
    for (let i = 0; i < x.length; i++) {
      const t = i / sr; if (t < LEAD) continue
      const u = (t - LEAD) % strokeS, gap = u < gapS, att = !gap && u < gapS + ATT, k = att ? (u - gapS) / ATT : 1
      const amp = gap ? 10 ** (-30 / 20) : att ? 0.3 + 0.7 * k : 1
      const f = hz * 2 ** ((5 * Math.sin(2 * Math.PI * 5.5 * t) + (att ? WOB * (1 - k) * randn() * 0.3 : 0)) / 1200)
      ph += 2 * Math.PI * f / sr; let s = 0; for (let h = 1; h <= 16; h++) { if (f * h > sr * .45) break; s += h ** -1.1 * (h % 2 ? 1 : .79) * Math.sin(ph * h) }
      const r = randn(), y = .95 * (hp + r - hpIn); hpIn = r; hp = y // 1차 하이패스 백색잡음 = 활 소음
      const noiseDb = att ? ATT_NOISE_DB * (1 - k) + -30 * k : -30
      x[i] = (s * .35 + y * 10 ** (noiseDb / 20) * 0.3) * amp
    }
    return x
  }
  const expectMidi = (hz: number) => Math.round(69 + 12 * Math.log2(hz / 440))

  // 2.4.6 까지: 활을 바꾸는 순간의 거친 한 프레임이 옥타브로 튀면 '안정성 게이트' 가 네 프레임을 비웠고, 트레이스가 거기서 끊겼다 — 테스터의 "라~ 라~ 라~ 가 자꾸 끊긴다"
  const cases: Array<[string, number, number, number, number, number]> = []
  for (const seed of [9, 21, 33]) {
    for (const [name, hz] of [['G3', 196], ['A4', 440], ['A2', 110], ['E5', 659.26]] as const) cases.push([`${name}, 40 ms between strokes, 80 ms attack, noise seed ${seed}`, hz, 0.04, seed, 0.08, -10])
    for (const [name, hz] of [['G3', 196], ['D3', 146.83]] as const) cases.push([`${name}, 50 ms between strokes, 100 ms rougher attack, noise seed ${seed}`, hz, 0.05, seed, 0.10, -8])
    for (const [name, hz] of [['G3', 196], ['A4', 440]] as const) cases.push([`${name}, 250 ms between strokes (lifted bow), noise seed ${seed}`, hz, 0.25, seed, 0.08, -10])
  }
  test.each(cases)('%s: the note never goes to "--", never changes, and the trace is one line', (_, hz, gap, seed, att, attNoiseDb) => {
    const x = bowed(hz, 0.5, gap, 6, seed, att, attNoiseDb)
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .20, refHz: 440, tolCents: 15 })
    const cents: Array<number | null> = [], midi: Array<number | null> = []; let shown = false
    for (let end = N; end <= x.length; end += HOP) {
      const f = a.process(x.subarray(end - N, end))
      if (!shown) { if (f.hz <= 0) { expect(end / sr, 'the first stroke shows within 0.45 s (a first start)').toBeLessThan(0.4 + 0.45); continue } shown = true } // 첫 활의 음이름이 뜬 뒤부터
      expect(f.hz, `t=${(end / sr).toFixed(2)} s shows a note`).toBeGreaterThan(0)
      expect(f.midi, `t=${(end / sr).toFixed(2)} s is still the same note`).toBe(expectMidi(hz))
      const keep = keepInTrace(f.hz, f.held); cents.push(keep ? f.cents : null); midi.push(keep ? f.midi : null)
    }
    expect(cents.length).toBeGreaterThan(100)
    expect(cents.filter(c => c === null).length, 'no empty frame in the trace').toBe(0)
    const { segs, breaks } = buildSegments(cents, midi) // 선분 [i, i+1] 의 목록 — 빠진 프레임 없이 끝까지 이어져야 한다
    expect(segs.length, 'a line piece between every pair of frames').toBe(cents.length - 1); expect(breaks).toBe(0)
    for (let i = 1; i < segs.length; i++) expect(segs[i]![0], `line continues at frame ${segs[i]![0]}`).toBe(segs[i - 1]![1])
  })

  test('after the last stroke the note lingers about half a second, then "--"', () => {
    const x = bowed(440, 0.5, 0.04, 2), a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .20, refHz: 440, tolCents: 15 })
    const tail = new Float32Array(sr), all = new Float32Array(x.length + tail.length); all.set(x) // 1 s of silence after the sound
    let lastShown = -1, soundEnd = x.length / sr
    for (let end = N; end <= all.length; end += HOP) if (a.process(all.subarray(end - N, end)).hz > 0) lastShown = end / sr
    const linger = lastShown - soundEnd
    expect(linger).toBeGreaterThan(0.35); expect(linger).toBeLessThan(0.65)
  })
})

describe('short detached notes straight after a rest (spiccato, staccato) show from the first or second note', () => {
  // 쉬었다가 스피카토로 음계를 시작하면 음마다 유효 프레임이 4~5 개뿐이고 다음 음은 음높이가 달라 처음부터 다시 센다 —
  // 시작 조건이 7 프레임이면 16분음표 100~125 bpm 음계가 끝까지 안 떴다(합성 15 장면 중 3). 6 프레임은 둘째 음에서 띄운다
  const sr = 48000, N = 4096, HOP = 1024
  /** 음계 8 음: 활이 닿은 soundS 동안 소리, 떼면 현 울림이 ringDb 에서 ringS 로 사라지며 gapS 뒤 다음 음. 앞 0.6 s 무음(배경 −55 dBFS) */
  function spiccato(soundS: number, gapS: number, ringDb: number, ringS: number): Float32Array {
    const midis = [69, 71, 73, 74, 76, 78, 80, 81], per = Math.round((soundS + gapS) * sr), lead = Math.round(0.6 * sr)
    const x = new Float32Array(lead + per * midis.length + Math.round(0.3 * sr)); let seed = 11
    for (let i = 0; i < x.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[i] = (seed / 2 ** 32 - 0.5) * 0.004 }
    midis.forEach((m, k) => {
      const hz = 442 * 2 ** ((m - 69) / 12), s0 = lead + k * per, g0 = Math.round(soundS * sr); let ph = 0
      for (let i = 0; i < per; i++) {
        const t = i / sr; ph += 2 * Math.PI * hz / sr; let v = 0; for (let h = 1; h <= 12; h++) v += Math.sin(ph * h + h * 0.7) / h ** 1.1
        const env = i < g0 ? Math.min(1, t / 0.015, (soundS - t) / 0.01) : 10 ** (ringDb / 20) * Math.exp(-((i - g0) / sr) / ringS)
        x[s0 + i] = x[s0 + i]! + 0.15 * v * Math.max(0, env)
      }
    })
    return x
  }
  /** 연습하던 긴 음(레4, 1.3 s — warmNoteFrames 를 넘는다) — 그 뒤의 쉼(spiccato 의 앞 0.6 s)은 '연주하다 쉰 것' 이다 */
  function heldNote(sec = 1.3): Float32Array {
    const x = new Float32Array(Math.round(sec * sr)), hz = 442 * 2 ** (-7 / 12); let ph = 0
    for (let i = 0; i < x.length; i++) { ph += 2 * Math.PI * hz / sr; let v = 0; for (let h = 1; h <= 12; h++) v += Math.sin(ph * h + h * 0.7) / h ** 1.1; x[i] = 0.15 * v * Math.min(1, i / (0.02 * sr), (x.length - i) / (0.01 * sr)) }
    return x
  }
  const cat = (...xs: Float32Array[]): Float32Array => { const y = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of xs) { y.set(x, o); o += x.length } return y }
  /** 음계의 몇 번째 음에서 처음 뜨는가(안 뜨면 99). played: 그 앞에 연습하던 음이 있었다(연주 중 쉼). 아니면 켠 뒤 첫 시작 */
  function firstNote(x: Float32Array, soundS: number, gapS: number, tracker?: Partial<TrackerParams>, played = true): number {
    const pre = played ? heldNote() : new Float32Array(0), y = cat(pre, x), t0 = pre.length / sr + 0.6
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200, tracker }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 442, tolCents: 15 })
    for (let end = N; end <= y.length; end += HOP) if (a.process(y.subarray(end - N, end)).hz > 0 && end / sr > t0) return Math.floor((end / sr - t0) / (soundS + gapS)) + 1
    return 99
  }
  test.each([
    ['16ths at 100 bpm, stopped notes (little ring)', 0.1, 0.05, -18, 0.15],
    ['16ths at 125 bpm, open-ish strings (ring)', 0.08, 0.04, -10, 0.3],
    ['8ths at 150 bpm with gaps', 0.1, 0.1, -40, 0.05],
  ])('%s: a note is on the screen by the second note (seven frames show these late or never)', (_, sound, gap, ringDb, ringS) => {
    const x = spiccato(sound, gap, ringDb, ringS)
    expect(firstNote(x, sound, gap)).toBeLessThanOrEqual(2)
    expect(firstNote(x, sound, gap, { acquireFrames: 3, acquireCents: 20, acquireGap: 0 })).toBe(1) // 2.5.6 조건: 첫 음부터
  })
  test('the fastest stopped spiccato (16ths at 125 bpm, little ring) still shows inside the passage', () => {
    expect(firstNote(spiccato(0.08, 0.04, -18, 0.15), 0.08, 0.04)).toBeLessThanOrEqual(6) // 여섯째 음(0.7 s)까지는 뜬다 — 7 프레임이면 끝까지 안 뜬다
  })
  test('with seven frames the fast scales show late or not at all — the reason the rule is six', () => {
    expect(firstNote(spiccato(0.1, 0.05, -18, 0.15), 0.1, 0.05, { acquireFrames: 7 })).toBeGreaterThan(2)
    expect(firstNote(spiccato(0.08, 0.04, -10, 0.3), 0.08, 0.04, { acquireFrames: 7 })).toBeGreaterThan(2)
    expect(firstNote(spiccato(0.08, 0.04, -18, 0.15), 0.08, 0.04, { acquireFrames: 7 })).toBeGreaterThan(8)
  })
  // 첫 시작(켠 뒤 · 연주한 음 없이 30 s): 깨끗하고 고른 음은 연주 중과 같이 6 프레임, 아니면 0.45 s 이어져야 뜬다 — 켜 두기만 한 곳의 말소리 음절이 뜨지 않게.
  // 그 대가로 깨끗하지 않은 짧은 음만 이어지는 패시지로 바로 시작하면 이어지는 음이 나올 때까지 비어 있다
  // 깨끗하고 고른 음이면 첫 시작도 연주 중과 같다. 고르지 않거나 덜 깨끗하면(시끄러운 곳) 0.45 s 이어지는 음까지 빈다 — coldSteadyCents −1 로 흉내 낸다
  test('a first start with clean short detached notes shows by the second note, as while playing; notes that are not clean stay blank until one lasts', () => {
    expect(firstNote(spiccato(0.1, 0.05, -18, 0.15), 0.1, 0.05, undefined, false)).toBeLessThanOrEqual(2)
    const NOT_CLEAN = { coldSteadyCents: -1 }
    expect(firstNote(spiccato(0.1, 0.05, -18, 0.15), 0.1, 0.05, NOT_CLEAN, false)).toBe(99)
    const pass = spiccato(0.1, 0.05, -18, 0.15), k = firstNote(cat(pass, heldNote()), 0.1, 0.05, NOT_CLEAN, false)
    const heldFrom = Math.floor((pass.length / sr - 0.6) / 0.15) + 1 // 패시지 뒤(울림 0.3 s 포함) 이어지는 음이 시작하는 칸
    expect(k, 'shows on the held note after the passage').toBeGreaterThanOrEqual(heldFrom); expect(k).toBeLessThan(heldFrom + 4)
  })
})

describe('nothing is played — the tuner shows nothing', () => {
  // 바깥에서 그냥 켜 두면 주변 소리에 음이 틱틱 떴다. 말소리 음절·새소리·딸깍은 짧거나 피치가 미끄러진다 —
  // 같은 음으로 여러 프레임 이어질 때만 새로 띄운다 (2.5.1 은 3 프레임, 2.5.7 은 6 프레임)
  const sr = 48000, N = 4096, HOP = 1024
  /** 야외 20 s: 분홍+갈색 배경 −45/−40 dBFS, 사건(멀리서 말소리 음절·새·딸깍·차·바람) 최대 −24 dBFS, 시드 고정 */
  function ambient(seedIn: number, sec = 20): Float32Array {
    let seed = seedIn; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const randn = () => { let u = 0, v = 0; while (!u) u = rnd(); while (!v) v = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) }
    const n = Math.round(sec * sr), x = new Float32Array(n), db = (d: number) => 10 ** (d / 20)
    { let b0 = 0, b1 = 0, b2 = 0, br = 0; for (let i = 0; i < n; i++) { const w = randn(); b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520; br = 0.997 * br + w * 0.08; x[i] = (b0 + b1 + b2) * 0.25 * db(-45) * 3 + br * db(-40) * 0.5 } }
    const add = (t0: number, dur: number, fn: (t: number, u: number) => number) => { const s = Math.round(t0 * sr), m = Math.round(dur * sr); for (let i = 0; i < m && s + i < n; i++) x[s + i] = x[s + i]! + fn(i / sr, i / m) }
    for (let t = 1; t < sec - 1;) {
      const k = rnd(), lvl = -24 - rnd() * 12
      if (k < 0.35) { const f0 = 100 + rnd() * 160, dur = 0.08 + rnd() * 0.17, glide = (rnd() - .5) * .6; let ph = rnd() * 6
        add(t, dur, (_, u) => { ph += 2 * Math.PI * f0 * (1 + glide * u) / sr; let s = 0; for (let h = 1; h <= 12; h++) s += Math.sin(ph * h) / h * (h === 2 || h === 3 ? 1.5 : 1); return s * db(lvl) * 0.3 * Math.sin(Math.PI * u) }); t += dur + 0.05 + rnd() * 0.4 }
      else if (k < 0.55) { const f0 = 2000 + rnd() * 2000, dur = 0.03 + rnd() * 0.05; let ph = 0; add(t, dur, (_, u) => { ph += 2 * Math.PI * f0 * (1 + 0.3 * u) / sr; return Math.sin(ph) * db(lvl) * Math.sin(Math.PI * u) }); t += dur + 0.1 + rnd() * 0.6 }
      else if (k < 0.7) { const dur = 0.02 + rnd() * 0.03; add(t, dur, (_, u) => randn() * db(lvl) * Math.exp(-u * 6)); t += dur + 0.2 + rnd() * 1.0 }
      else if (k < 0.82) { const dur = 2 + rnd() * 2; let b = 0; add(t, dur, (_, u) => { b = 0.99 * b + randn() * 0.14; return b * db(lvl - 6) * Math.sin(Math.PI * u) }); t += dur + rnd() * 1.5 }
      else { const dur = 1 + rnd() * 2; let b = 0; add(t, dur, (_, u) => { b = 0.998 * b + randn() * 0.06; return b * db(lvl) * Math.sin(Math.PI * u) }); t += dur + rnd() * 2 }
    }
    return x
  }
  test.each([[1], [2], [3]])('20 s of outdoor ambience (seed %i): no note, no playing time', seed => {
    const x = ambient(seed), a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 442, tolCents: 15 })
    let shown = 0, playing = 0
    for (let end = N; end <= x.length; end += HOP) { const f = a.process(x.subarray(end - N, end)); if (f.hz > 0) shown++; if (f.playing) playing++ }
    expect(shown, 'frames with a note').toBe(0); expect(playing, 'frames counted as playing').toBe(0)
  }, 20000)
  test('a note that starts over the same ambience still shows within 0.55 s (a first start)', () => {
    const x = ambient(1, 6), f0 = 442 * Math.pow(2, -14 / 12); let ph = 0 // G3
    for (let i = Math.round(3 * sr); i < x.length; i++) { const t = i / sr - 3; ph += 2 * Math.PI * f0 * 2 ** (5 * Math.sin(2 * Math.PI * 5.3 * t) / 1200) / sr; let s = 0; for (let h = 1; h <= 12; h++) s += Math.sin(ph * h + h) / h; x[i] = x[i]! + 0.1 * s * Math.min(1, t / 0.08) }
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 442, tolCents: 15 })
    let first = -1
    for (let end = N; end <= x.length; end += HOP) { const f = a.process(x.subarray(end - N, end)); if (f.hz > 0 && first < 0) { first = end / sr - 3; expect(f.midi).toBe(55) } }
    expect(first).toBeGreaterThan(0); expect(first).toBeLessThan(0.55) // 켠 뒤 첫 시작: 비브라토가 있는 이 음은 18 프레임(≈ 0.45 s) — 깨끗하고 고르면 6 프레임
  })
  /** 조용한 방에서 가까이 말한 모음 하나: 0.5 s 무음 → 모음(f0, 프레임당 glide st/s 로 미끄러짐, 포먼트 700/1200 Hz) → 무음 */
  function vowel(dur: number, f0: number, glide: number): Float32Array {
    const n = Math.round((dur + 1) * sr), x = new Float32Array(n), s0 = Math.round(0.5 * sr), m = Math.round(dur * sr), ramp = 0.015 * sr
    let seed = 7, ph = 0; for (let i = 0; i < n; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[i] = (seed / 2 ** 32 - 0.5) * 2e-4 }
    const amp = (hz: number) => 1 / (1 + ((hz - 700) / 150) ** 2) + 0.6 / (1 + ((hz - 1200) / 200) ** 2) + 0.05
    for (let i = 0; i < m; i++) {
      const t = i / sr, f = f0 * 2 ** (glide * t / 12); ph += 2 * Math.PI * f / sr
      let s = 0; for (let h = 1; h * f < 4000; h++) s += Math.sin(ph * h) * amp(h * f)
      x[s0 + i] = x[s0 + i]! + 0.06 * s * Math.min(1, i / ramp, (m - i) / ramp)
    }
    return x
  }
  function shownFrames(x: Float32Array, tracker?: Partial<TrackerParams>): number {
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200, tracker }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 442, tolCents: 15 })
    let shown = 0; for (let end = N; end <= x.length; end += HOP) if (a.process(x.subarray(end - N, end)).hz > 0) shown++
    return shown
  }
  test.each([[0.06, 0], [0.08, 0], [0.06, 4], [0.08, -4]])('a lone spoken vowel of %s s (gliding %s st/s) after silence shows nothing', (dur, glide) => {
    for (const f0 of [120, 210]) {
      expect(shownFrames(vowel(dur, f0, glide), { acquireFrames: 3, acquireCents: 20, acquireGap: 0, coldAcquireFrames: 3, coldAcquireOutliers: 0, coldAcquireGap: 0 }), `2.5.6 rule, f0 ${f0}`).toBeGreaterThan(0) // 재현: 예전 조건에선 떴다
      expect(shownFrames(vowel(dur, f0, glide)), `f0 ${f0}`).toBe(0)
    }
  })
  // 첫 시작: 고르고 깨끗한 0.3 s(뜯은 현처럼)는 6 프레임에 뜨고, 1 st/s 로 미끄러지는 소리(말하듯, 6 프레임에 ±5 ¢ 를 넘는다)는 0.45 s 를 넘겨야 뜬다
  test('a held note (or a long sung vowel) of 0.3 s shows while playing; at a first start a steady one does too, a gliding one has to last about 0.45 s', () => {
    expect(shownFrames(vowel(0.3, 210, 1), { coldAcquireFrames: DEFAULT_TRACKER.acquireFrames })).toBeGreaterThan(0)
    expect(shownFrames(vowel(0.3, 210, 0))).toBeGreaterThan(0)
    expect(shownFrames(vowel(0.3, 210, 1))).toBe(0)
    expect(shownFrames(vowel(0.5, 210, 1))).toBeGreaterThan(0)
  })
  // 켜 두기만 한 곳(첫 시작): 음절 하나 길이(0.15~0.2 s)의 말소리는 안 뜬다. 연주하다 쉰 뒤의 시작 조건(6 프레임)이었다면 떴을 소리다
  /** 개방현을 손가락으로 뜯은 소리: 배음마다 감쇠(높을수록 빨리, 기본음 τ), 뜯는 자리 0.18, 뜯은 직후 +8 ¢ 에서 50 ms 에 내려옴. 뜯은 직후 50 ms 의 RMS = db dBFS */
  function pluck(hz: number, tau: number, db: number): Float32Array {
    const n = Math.round(1.5 * sr), x = new Float32Array(n), s0 = Math.round(0.3 * sr); let ph = 0
    for (let i = 0; i < n - s0; i++) {
      const t = i / sr; ph += 2 * Math.PI * hz * 2 ** (8 * Math.exp(-t / 0.05) / 1200) / sr; let v = 0
      for (let h = 1; h <= 20 && hz * h < sr * 0.45; h++) v += Math.abs(Math.sin(Math.PI * h * 0.18)) / h * Math.exp(-t * (1 + 0.5 * (h - 1)) / tau) * Math.sin(ph * h)
      x[s0 + i] = v * Math.min(1, t / 0.002)
    }
    let e = 0; for (let i = s0; i < s0 + 0.05 * sr; i++) e += x[i]! ** 2
    const g = 10 ** (db / 20) / Math.sqrt(e / (0.05 * sr)); let seed = 7
    for (let i = 0; i < n; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[i] = x[i]! * g + (seed / 2 ** 32 - 0.5) * 2e-4 }
    return x
  }
  // 피치카토로 조율: 여리고 짧게 뜯은 미 현은 유효 프레임이 7 개뿐이다 — 첫 시작에 0.45 s 를 요구하면(2.9.10 처음 패치) 안 뜨고, 고름 기준이 ±4 ¢ 여도 안 뜬다
  test('at a first start a soft, short pluck of the E string shows as in 2.9.9 (tuning by pizzicato)', () => {
    const x = pluck(659.3, 0.1, -32)
    expect(shownFrames(x), 'now').toBeGreaterThan(0)
    expect(shownFrames(x, { coldAcquireFrames: DEFAULT_TRACKER.acquireFrames }), 'six frames as in 2.9.9').toBeGreaterThan(0)
    expect(shownFrames(x, { coldSteadyCents: -1 }), 'only the 0.45 s path').toBe(0)
    expect(shownFrames(x, { coldSteadyCents: 4 }), '±4 ¢').toBe(0)
    for (const [hz, tau] of [[440, 0.2], [293.7, 0.25], [196, 0.3]] as const) expect(shownFrames(pluck(hz, tau, -32)), `${hz} Hz`).toBeGreaterThan(0)
  })
  // 깨끗하고 완전히 고른 소리(뜯은 현 · 삐 소리)는 첫 시작에도 연주 중처럼 뜬다. 말소리는 그렇게 고르지 않다(실제 대화 · 낭독 16 분에서 확인)
  test('at a first start a perfectly steady, clean tone of 0.15 s (a pluck, a beep) shows as while playing', () => {
    expect(shownFrames(vowel(0.15, 210, 0))).toBeGreaterThan(0)
  })
  test.each([[0.15, 2], [0.2, 2], [0.2, 4], [0.2, -4]])('at a first start a spoken syllable of %s s (gliding %s st/s) shows nothing', (dur, glide) => {
    for (const f0 of [120, 210]) {
      expect(shownFrames(vowel(dur, f0, glide), { coldAcquireFrames: DEFAULT_TRACKER.acquireFrames }), `six-frame start, f0 ${f0}`).toBeGreaterThan(0)
      expect(shownFrames(vowel(dur, f0, glide)), `f0 ${f0}`).toBe(0)
    }
  })
  // 연주 시간: 감지기는 이어지는 말소리 음절도 연주로 본다. 첫 시작에는 화면이 그 소리를 띄우지 않으니 타이머도 세지 않는다 — 화면에 음이 떠야 센다
  const cat = (...xs: Float32Array[]): Float32Array => { const y = new Float32Array(xs.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of xs) { y.set(x, o); o += x.length } return y }
  /** 말소리 마디 여럿: 0.3 s 씩 흔들리는(±15 ¢, 6 Hz) 소리, 마디마다 음높이가 다르고(150~240 Hz) 사이 0.6 s. 감지기는 마디마다 연주로 보고, 첫 시작의 화면은 띄우지 않는다 */
  function talk(n: number): Float32Array {
    const F0 = [210, 165, 240, 185, 150], x = new Float32Array(Math.round(n * 0.9 * sr)); let seed = 3
    for (let i = 0; i < x.length; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; x[i] = (seed / 2 ** 32 - 0.5) * 2e-4 }
    for (let k = 0; k < n; k++) {
      const s0 = Math.round(k * 0.9 * sr), m = Math.round(0.3 * sr), f0 = F0[k % 5]!; let ph = 0
      for (let i = 0; i < m; i++) { const t = i / sr; ph += 2 * Math.PI * f0 * 2 ** (15 * Math.sin(2 * Math.PI * 6 * t) / 1200) / sr; let v = 0; for (let h = 1; h <= 8; h++) v += Math.sin(ph * h + h) / h; x[s0 + i] = x[s0 + i]! + 0.08 * v * Math.min(1, i / (0.02 * sr), (m - i) / (0.03 * sr)) }
    }
    return x
  }
  /** 라4 개방현 1.5 s(연주한 음) 뒤 1 s 쉼 */
  function bowed(): Float32Array { const x = new Float32Array(Math.round(2.5 * sr)); let ph = 0; for (let i = 0; i < 1.5 * sr; i++) { ph += 2 * Math.PI * 442 / sr; let s = 0; for (let h = 1; h <= 10; h++) s += Math.sin(ph * h + h) / h; x[i] = 0.1 * s * Math.min(1, i / (0.06 * sr), (1.5 * sr - i) / (0.08 * sr)) } return x }
  function count(x: Float32Array, from = 0) {
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 442, tolCents: 15 })
    let shown = 0, playing = 0, playingBlank = 0, firstShown = -1, firstPlaying = -1
    for (let end = N; end <= x.length; end += HOP) {
      const f = a.process(x.subarray(end - N, end)); if (end < from) continue
      if (f.hz > 0) { shown++; if (firstShown < 0) firstShown = end }
      if (f.playing) { playing++; if (firstPlaying < 0) firstPlaying = end; if (f.hz <= 0) playingBlank++ }
    }
    return { shown, playing, playingBlank, firstShown, firstPlaying }
  }
  test('talk near an idle tuner (a first start) adds no playing time; after a played note the same talk shows and counts as before', () => {
    const cold = count(talk(10))
    expect(cold.shown, 'frames with a note').toBe(0); expect(cold.playing, 'frames counted as playing').toBe(0)
    const pre = bowed(), warm = count(cat(pre, talk(10)), pre.length)
    expect(warm.shown, 'shows while playing').toBeGreaterThan(150); expect(warm.playing, 'counts while playing').toBeGreaterThan(150)
  })
  test('at a first start a played note counts from when it shows, and the tuner is never blank while it counts', () => {
    const x = cat(new Float32Array(sr), bowed()), r = count(x)
    expect(r.firstPlaying, 'counts from the frame the note shows').toBe(r.firstShown)
    expect(r.playingBlank, 'counted with a blank screen').toBe(0)
    expect(r.playing, 'counted frames (1.5 s note ≈ 70)').toBeGreaterThan(60)
  })
})

describe('the number and the green are calm; the line stays live', () => {
  // 비브라토 ±15 ¢ 에서 숫자가 초당 43 번, 허용 경계(+14 ¢)에서 초록이 초당 9 번 바뀌었다 (2.5.2). 숫자와 초록은 0.37 s 평균으로 읽고, 선은 매 프레임 그대로
  const sr = 48000, N = 4096, HOP = 1024
  function frames(centsAt: (t: number) => number, sec: number, tol = 15, tracker: Partial<typeof DEFAULT_TRACKER> = {}) {
    const n = Math.round(sec * sr), x = new Float32Array(n); let ph = 0
    for (let i = 0; i < n; i++) { const t = i / sr; ph += 2 * Math.PI * 440 * Math.pow(2, centsAt(t) / 1200) / sr; let s = 0; for (let h = 1; h <= 10; h++) s += Math.sin(ph * h + h) / h; x[i] = 0.12 * s * Math.min(1, t / 0.08) }
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200, tracker }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 440, tolCents: tol })
    const out: Array<{ t: number; read: number; cents: number; inTune: boolean }> = []
    for (let end = N; end <= n; end += HOP) { const f = a.process(x.subarray(end - N, end)); if (f.hz > 0) out.push({ t: end / sr, read: f.readCents, cents: f.cents, inTune: f.inTune }) }
    return out
  }
  /** 음이 뜬 뒤 읽는 값(0.37 s 평균)이 찰 때까지는 보지 않는다 */
  const settled = (o: ReturnType<typeof frames>) => o.filter(f => f.t > o[0]!.t + 0.44)
  const changesPerS = (o: ReturnType<typeof frames>, k: 'read' | 'inTune') => { const s = settled(o); let c = 0; for (let i = 1; i < s.length; i++) if (s[i]![k] !== s[i - 1]![k]) c++; return c / (s.length * HOP / sr) }
  test.each([[5.5], [4.5], [6.5]])('vibrato ±15 ¢ at %s Hz: the number barely moves, the line still swings', hz => {
    const o = frames(t => 15 * Math.sin(2 * Math.PI * hz * t), 4)
    expect(changesPerS(o, 'read')).toBeLessThan(1)
    const late = settled(o); expect(Math.max(...late.map(f => Math.abs(f.read)))).toBeLessThanOrEqual(2)
    expect(Math.max(...late.map(f => f.cents)) - Math.min(...late.map(f => f.cents))).toBeGreaterThan(4) // 선은 비브라토를 보여 준다
  })
  test('+14 ¢ with ±6 ¢ vibrato at a ±15 tolerance: green stays on, number and green agree', () => {
    const o = frames(t => 14 + 6 * Math.sin(2 * Math.PI * 5.5 * t), 4)
    expect(changesPerS(o, 'inTune')).toBe(0); expect(settled(o).every(f => f.inTune && Math.abs(f.read) <= 15)).toBe(true)
  })
  test.each([[8], [-8], [12], [-12]])('%s ¢ with ±6 ¢ vibrato at the default ±10: green stays on inside and off outside, never flickers', c => {
    const o = frames(t => c + 6 * Math.sin(2 * Math.PI * 5.5 * t), 4, 10), late = settled(o)
    expect(changesPerS(o, 'inTune')).toBe(0); expect(late.every(f => f.inTune === Math.abs(c) <= 10 && f.inTune === Math.abs(f.read) <= 10)).toBe(true)
  })
  test('turning a peg from −30 to 0 ¢ over 2 s: the number follows within 7 ¢ and reads 0 within 0.45 s after stopping', () => {
    const o = frames(t => t < 0.5 ? -30 : t < 2.5 ? -30 + 15 * (t - 0.5) : 0, 4)
    for (const f of o) if (f.t > 0.9 && f.t < 2.5) expect(Math.abs(f.read - (-30 + 15 * (f.t - 0.5)))).toBeLessThanOrEqual(7)
    const zero = o.find(f => f.t >= 2.5 && f.read === 0); expect(zero).toBeDefined(); expect(zero!.t - 2.5).toBeLessThan(0.45)
    expect(o.filter(f => f.t > 3.2).every(f => f.read === 0 && f.inTune)).toBe(true)
  })
  test('a bow change — the pitch 35 ¢ flat for 60 ms — moves neither the line nor the number; without the hold the line sags and creeps back', () => {
    const blip = (t: number) => (t >= 2 && t < 2.06 ? -35 : 0)
    const o = frames(blip, 3.2).filter(f => f.t > 1)
    expect(Math.max(...o.map(f => Math.abs(f.cents)))).toBeLessThan(1.5); expect(o.every(f => f.read === 0)).toBe(true)
    const old = frames(blip, 3.2, 15, { holdCents: Infinity }).filter(f => f.t > 1)
    expect(Math.min(...old.map(f => f.cents))).toBeLessThan(-6); expect(old.filter(f => f.cents < -2).length).toBeGreaterThan(8) // 0.17 s 넘게 끌려가 있다
  })
  test('a 25 ¢ step: the number is within 3 ¢ when the line arrives (0.4 s) and exact within 0.75 s', () => {
    const o = frames(t => t < 1.5 ? 0 : 25, 3)
    const near = o.find(f => f.t >= 1.5 && Math.abs(f.read - 25) <= 3), exact = o.find(f => f.t >= 1.5 && Math.abs(f.read - 25) <= 1)
    expect(near!.t - 1.5).toBeLessThan(0.45); expect(exact!.t - 1.5).toBeLessThan(0.75)
  })
})

describe('scales: a slurred semitone step reads the new note\'s own offset', () => {
  // 다장조의 미→파·시→도·도→시 반음 슬러. 이전 음이 방 울림·남겨 둔 손가락으로 −6~−10 dB 에서 0.12 s 에 걸쳐 사라진다.
  // 이전 음에서 이어진 평활·평균이 남으면 새 음 숫자가 0.2 s 뒤에도 이전 음 쪽으로 3~13 ¢ 끌려 있다(8분음표 80 이면 음 끝까지)
  const sr = 48000, N = 4096, HOP = 1024
  function slur(m0: number, c0: number, m1: number, c1: number, ring: number) {
    const t0 = 0.6, n = Math.round((t0 + 0.375) * sr), x = new Float32Array(n)
    const f = (m: number, c: number) => 440 * Math.pow(2, (m - 69 + c / 100) / 12)
    let ph = 0, ph0 = 0
    for (let i = 0; i < n; i++) {
      const t = i / sr, g = t < t0 ? 0 : Math.min(1, (t - t0) / 0.01)
      ph += 2 * Math.PI * (f(m0, c0) + (f(m1, c1) - f(m0, c0)) * g) / sr; ph0 += 2 * Math.PI * f(m0, c0) / sr
      let s = 0, r = 0; for (let h = 1; h <= 10; h++) { s += Math.sin(ph * h + h) / h; r += Math.sin(ph0 * h + 2 * h) / h }
      x[i] = 0.12 * Math.min(1, t / 0.06) * s + (t >= t0 ? 0.12 * ring * Math.exp(-(t - t0) / 0.12) * r : 0)
    }
    const a = createAnalyzer({ sampleRate: sr, windowSize: N, hzMin: 40, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 440, tolCents: 10 })
    const out: Array<{ t: number; midi: number; read: number }> = []
    for (let e = N; e <= n; e += HOP) { const fr = a.process(x.subarray(e - N, e)); out.push({ t: e / sr - t0, midi: fr.midi, read: fr.readCents }) }
    return out
  }
  test.each([[64, 14, 65, -11, .5], [71, 8, 72, -2, .5], [76, 0, 77, -15, .5], [84, 2, 83, 5, .3]])('%s %s ¢ → %s %s ¢ (ring %s): from 0.2 s after the change the number is the new note\'s within 2 ¢', (m0, c0, m1, c1, ring) => {
    const late = slur(m0, c0, m1, c1, ring).filter(f => f.t >= 0.2)
    expect(late.length).toBeGreaterThan(5)
    for (const f of late) { expect(f.midi).toBe(m1); expect(Math.abs(f.read - c1), `t=${f.t.toFixed(3)} read=${f.read}`).toBeLessThanOrEqual(2) }
  })
})

describe('right after a note change the number reads the new note, not a mix with the old one still ringing', () => {
  const sr48 = 48000, W = 4096
  /** 활로 켜는 음 + 끝난 뒤 ring s 동안 울림(줄·방) — 다음 음이 시작돼도 앞 음이 남아 있다 */
  function slur(notes: Array<{ hz: number; dur: number }>, ring: number): Float32Array {
    const T = notes.reduce((s, x) => s + x.dur, 0), n = Math.round((T + 0.5) * sr48), x = new Float32Array(n)
    let t0 = 0
    for (const nt of notes) {
      const a0 = Math.round(t0 * sr48); let ph = 0
      for (let i = a0; i < n; i++) {
        const t = (i - a0) / sr48, env = Math.min(1, t / 0.03) * (t < nt.dur ? 1 : Math.exp(-(t - nt.dur) / ring))
        if (t > nt.dur && env < 1e-4) break
        ph += 2 * Math.PI * nt.hz / sr48
        let s = 0; for (let h = 1; h <= 8; h++) s += Math.sin(ph * h) * Math.pow(h, -1.1) * (h % 2 ? 1 : 0.79)
        x[i]! += 0.25 * s * env
      }
      t0 += nt.dur
    }
    return x
  }
  test('E4 → F4 played 30 cents sharp over the ringing E: no green in the first frames, the first number within 20 cents', () => {
    const x = slur([{ hz: 440 * Math.pow(2, -5 / 12), dur: 0.8 }, { hz: 440 * Math.pow(2, (-4 + 0.3) / 12), dur: 0.8 }], 0.15)
    const a = createAnalyzer({ sampleRate: sr48, windowSize: W, hzMin: 29, hzMax: 4200 }); a.setSettings({ rmsMin: .005, smoothing: .2, refHz: 440, tolCents: 10 })
    const F = []; for (let e = W; e <= x.length; e += 1024) F.push(a.process(x.subarray(e - W, e)))
    const i0 = F.findIndex(f => f.hz > 0 && f.midi === 65)
    expect(i0).toBeGreaterThan(0)
    expect(F.slice(i0, i0 + 2).some(f => f.inTune)).toBe(false) // 2.5.8 까지: 3 ¢ · 10 ¢ 초록
    expect(Math.abs(F[i0]!.readCents - 30)).toBeLessThanOrEqual(20)
  })
})

describe('over a drone, thirds and sixths are in tune at their just place', () => {
  const D4 = 440 * 2 ** (-7 / 12) // 드론 레(기준음 440)
  const hold = (justRoot: number, hz: number, frames = DEFAULT_TRACKER.coldAcquireFrames + 12) => {
    const a = createAnalyzer({ sampleRate: sr, windowSize: N }); a.setSettings({ refHz: 440, tolCents: 10, rmsMin: .008, justRoot })
    let f = a.process(tone(hz)); for (let i = 0; i < frames; i++) f = a.process(tone(hz)); return { a, f }
  }
  test('F♯4 a just major third above D reads 0 and green with the drone, −14 without it', () => {
    const just = D4 * 5 / 4
    const on = hold(2, just).f; expect(on.midi).toBe(66); expect(Math.abs(on.readCents)).toBeLessThanOrEqual(1); expect(on.inTune).toBe(true); expect(Math.abs(on.cents)).toBeLessThan(2)
    const off = hold(-1, just).f; expect(off.midi).toBe(66); expect(off.readCents).toBe(-14); expect(off.inTune).toBe(false)
  })
  test('the equal-tempered F♯4 reads +14 over the drone — it beats against the D', () => {
    const f = hold(2, 440 * 2 ** (-3 / 12)).f
    expect(f.midi).toBe(66); expect(f.readCents).toBe(14); expect(f.inTune).toBe(false)
  })
  test('a minor sixth and a fifth too; the leading tone keeps equal temperament', () => {
    expect(hold(2, D4 * 8 / 5).f.readCents).toBe(0) // 시♭4
    expect(hold(2, D4 * 3 / 2).f.readCents).toBe(0) // 라4
    expect(hold(2, 440 * 2 ** (4 / 12)).f.readCents).toBe(0) // 도♯5 (평균율) = 0, 순정 장7 이면 −12 가 됐을 자리
  })
  test('the Hz shown is the real frequency either way', () => {
    const just = D4 * 5 / 4, f = hold(2, just).f
    expect(Math.abs(1200 * Math.log2(f.hz / just))).toBeLessThan(3)
  })
  test('starting the drone while the note sounds moves the number at once, not over the averaging window', () => {
    const { a } = hold(-1, 440 * 2 ** (-3 / 12)) // 평균율 파♯4 = 0
    a.setSettings({ justRoot: 2 })
    const f = a.process(tone(440 * 2 ** (-3 / 12))); expect(f.readCents).toBe(14)
    a.setSettings({ justRoot: -1 })
    expect(a.process(tone(440 * 2 ** (-3 / 12))).readCents).toBe(0)
  })
  test('changing the drone note while the note sounds: a just F♯4 over D reads 0, over E (a second) it reads its equal-tempered −14 at once', () => {
    const { a } = hold(2, D4 * 5 / 4)
    a.setSettings({ justRoot: 4 })
    expect(a.process(tone(D4 * 5 / 4)).readCents).toBe(-14)
  })
  test('the A = drum and the drone changed in one go move the number once', () => {
    const { a } = hold(-1, 440 * 2 ** (-3 / 12)) // 평균율 파♯4 = 0
    a.setSettings({ refHz: 440 * 2 ** (-10 / 1200), justRoot: 2 }) // 기준음 10 ¢ 낮춤 → +10, 드론 레 → 장3 자리에서 +13.7 더
    expect(Math.abs(a.process(tone(440 * 2 ** (-3 / 12))).readCents - 23.7)).toBeLessThanOrEqual(1)
  })
  test('a note below the drone: A3 a pure fourth under D4 reads 0', () => {
    expect(hold(2, D4 * 3 / 4).f.readCents).toBe(0)
  })
  test('turning the A = drum across a note boundary over a drone keeps the number on the new note\'s just place', () => {
    // 평균율 미4 = 0 (드론 레 위 장2 — 평균율), 기준음을 크게 내려 라벨이 파4(단3 +15.6 자리)로 넘어가면 바로 그 자리 기준
    const e4 = 440 * 2 ** (-5 / 12), { a } = hold(2, e4)
    a.setSettings({ refHz: 440 * 2 ** (-1 / 12) * 2 ** (10 / 1200) }) // 90 ¢ 낮춘 기준음: 소리는 그대로, 이름은 파4 −10 ¢(평균율)
    const f = a.process(tone(e4)); expect(f.midi).toBe(65); expect(Math.abs(f.readCents - (-10 - 15.64))).toBeLessThanOrEqual(1)
  })
})
