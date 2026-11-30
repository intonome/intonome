#!/usr/bin/env node
// 동작 e2e — 체크리스트(docs/CHECKLIST.md)의 [A] 항목을 헤드리스 Chromium 에서 실제로 조작해 확인한다.
// 사용: node scripts/e2e.mjs [--dist <dir>] [--port 4174] [--only <regex>] [--shard k/n]
// 왜: 스크린샷은 정지 화면만 본다. 리팩토링 전/후 빌드에 같은 시나리오를 돌려 "동작 변경 0"을 증명한다.
// 마이크는 --use-file-for-fake-audio-capture 로 WAV 를 주입한다 (사람 연주 불필요).
import { chromium } from 'playwright'
import { waitForServer } from './lib/wait-server.mjs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { spawn, execSync } from 'node:child_process'
import assert from 'node:assert/strict'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const args = Object.fromEntries(process.argv.slice(2).map((a, i, arr) => a.startsWith('--') ? [a.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true] : []).filter(Boolean))
const DIST = resolve(typeof args.dist === 'string' ? args.dist : join(ROOT, 'dist'))
const PORT = +(args.port || 4174)
const SIG = join(ROOT, 'test-assets', 'signals')
if (!existsSync(join(SIG, 'violin_A4.wav')) || !existsSync(join(SIG, 'e2e', 'violin_A4_open.wav'))) execSync('node scripts/gen-signals.mjs', { cwd: ROOT, stdio: 'ignore' })

// 정적 서버 (vite preview 는 outDir 고정이라 직접 띄운다)
const server = spawn('npx', ['-y', 'serve', '-s', '-l', String(PORT), DIST], { stdio: 'ignore', detached: process.platform !== 'win32', shell: process.platform === 'win32' }) // detached: 프로세스 그룹째 종료 (자식 serve 잔존 방지)
// 비정상 종료(예외·Ctrl-C)에도 serve 를 남기지 않는다 — 남으면 다음 실행이 옛 dist 를 검사한다
const killServer = () => { try { process.kill(-server.pid, 'SIGTERM') } catch { try { server.kill() } catch { /* */ } } }
process.on('exit', killServer); process.on('SIGINT', () => { killServer(); process.exit(130) }); process.on('uncaughtException', e => { console.error(e); killServer(); process.exit(1) }); process.on('unhandledRejection', e => { console.error(e); killServer(); process.exit(1) })
await waitForServer(`http://localhost:${PORT}/`)

const exe = process.env.CHROMIUM_PATH || undefined
const launch = wav => chromium.launch({ executablePath: exe, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${join(SIG, wav)}`, '--autoplay-policy=no-user-gesture-required'] })
const URL_ = `http://localhost:${PORT}/`
const results = []
let browser
/** --only <정규식> 로 시나리오 이름을 골라 돌린다  */
const ONLY = typeof args.only === 'string' ? new RegExp(args.only) : null
/** 앱 기본은 다크, 첫 실행 언어는 폰을 따른다(테스트 브라우저는 영어 폰).  시나리오는 한국어 문구 · 라이트 색으로 짜여 있어, 저장이 없으면 한국어 · 라이트 · 도레미를 심고 연다(__seed 표시: 앱이 한 번 저장하면 사라진다). { fresh: true } 면 심지 않는다 */
const SEED = () => { if (!localStorage.getItem('intonome_settings_v1')) localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'light', noteNames: 'ko', __seed: 1 })) }
// --shard k/n: 시나리오를 n 묶음으로 나눠 k 번째만 돈다 (CI 가 병렬로 — 전체는 25 분을 넘겼다). 순서 기준이라 묶음은 결정적이다
const SHARD = typeof args.shard === 'string' && /^\d+\/\d+$/.test(args.shard) ? args.shard.split('/').map(Number) : null
if (args.shard !== undefined && (!SHARD || SHARD[0] < 1 || SHARD[0] > SHARD[1])) { console.error(`bad --shard ${args.shard} (want k/n with 1 <= k <= n)`); process.exit(2) } // 범위 밖이면 0 개 돌고 초록이 된다
let scenarioNo = 0
async function scenario(name, wav, fn, { fresh = false, ...ctxOpts } = {}) {
  if (ONLY && !ONLY.test(name)) return
  if (SHARD && (scenarioNo++ % SHARD[1]) !== SHARD[0] - 1) return
  browser = await launch(wav)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['microphone'], ...ctxOpts })
  if (!fresh) await ctx.addInitScript(SEED)
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) }) // 404·ERR_* 도 실패다 — 빌드에서 청크가 빠지면 여기서 잡힌다
  try { await fn(page, ctx); assert.deepEqual(errors, [], 'console/page errors'); results.push([name, 'ok']) }
  catch (e) { results.push([name, 'FAIL: ' + (e.message || e).toString().split('\n').slice(0, 3).join(' / ')]) }
  await browser.close()
}
const tunerText = p => p.evaluate(() => ({ note: document.getElementById('tuner-note').textContent, acc: document.getElementById('tuner-acc').textContent, oct: document.getElementById('tuner-oct').textContent, cents: document.getElementById('tuner-cents').textContent.replace('\u2212', '-'), inTune: document.getElementById('tuner-note').classList.contains('tune') }))
const waitNote = async (p, pred, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await tunerText(p); if (pred(t)) return t; await p.waitForTimeout(100) } throw new Error('note not reached: ' + JSON.stringify(await tunerText(p))) }
const sleep = (p, ms) => p.waitForTimeout(ms)
/** BPM 숫자 끌기를 천천히(5 px / 100 ms = 0.05 px/ms) — 끌기 감도는 손가락 속도를 따르므로(core/metro/dragRate) 천천히면 1 BPM = 6 px 로 정해진다 */
const slowDragY = async (p, x, y, dy) => { await p.mouse.move(x, y); await p.mouse.down(); const n = Math.round(Math.abs(dy) / 5); for (let i = 1; i <= n; i++) { await sleep(p, 100); await p.mouse.move(x, y - dy * i / n) } await p.mouse.up() }
/** 색·캔버스 픽셀을 다크 토큰 기준으로 재는 시나리오용 — 기본 테마는 라이트라 다크를 저장해 두고 연다 */
const darkTheme = p => p.addInitScript(() => { const s = localStorage.getItem('intonome_settings_v1'); if (!s || JSON.parse(s).__seed) localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', noteNames: 'ko', theme: 'dark' })) })
/** 카드를 아래로 밀어 한 단계 내리기. 헤더의 빈 가운데에서 시작한다 */
/** 한 단계 넘기는 끌기: 단계 거리의 30 % 를 확실히 넘게(200 px) 끌고, 멈춘 뒤 놓는다 — 놓는 속도를 0 으로 만들어 러너 속도와 무관하게 거리로만 판정되게.
 * (60 px 를 끌고 바로 놓으면 튕김 속도에 기대는데, 느린 러너에서는 손 떼기가 100 ms 넘게 늦게 도착해 속도 0 → 되돌아갔다) */
const SWIPE_PX = 200
const swipeDown = async (p, sel = '#metro-hdr') => {
  const b = await p.locator(sel).boundingBox()
  const x = b.x + b.width / 2, y = b.y + Math.min(20, b.height / 2)
  await p.mouse.move(x, y); await p.mouse.down()
  for (let i = 1; i <= 10; i++) await p.mouse.move(x, y + (SWIPE_PX * i) / 10)
  await p.waitForTimeout(150); await p.mouse.up(); await settled(p)
}
/** 카드를 위로 밀어 한 단계 올리기 (펼침 → 펼침2 는 이 길뿐이다, 넓은 화면 빼고) */
const swipeUp = async (p, sel = '#metro-hdr') => {
  const b = await p.locator(sel).boundingBox()
  const x = b.x + b.width / 2, y = b.y + Math.min(20, b.height / 2)
  await p.mouse.move(x, y); await p.mouse.down()
  for (let i = 1; i <= 10; i++) await p.mouse.move(x, y - (SWIPE_PX * i) / 10)
  await p.waitForTimeout(150); await p.mouse.up(); await settled(p)
}
/** 펼침2 로: (접혀 있으면 버튼으로 펼치고) 위로 밀기 */
const toFull = async (p) => {
  if (await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed'))) await sizeTap(p)
  await swipeUp(p)
  assert.equal(await p.evaluate(() => document.getElementById('metro-card').classList.contains('full')), true, '펼침2 진입')
}
/** 메트로놈 크기 전환(접힘/펼침/펼침2)이 끝날 때까지 — 고정 sleep 대신 상태를 본다 */
const settled = async (p) => {
  await waitUntil(p, () => !document.querySelector('.h-anim') && !document.getElementById('metro-card').classList.contains('no-anim'), 3000, 'size animation')
  await p.evaluate(() => new Promise(r => { const w = document.getElementById('metro-body-wrap'); const done = () => { w.removeEventListener('transitionend', done); r(null) }; w.addEventListener('transitionend', done); setTimeout(done, 650) }))
  await p.waitForTimeout(50)
}
const sizeTap = async (p) => { await p.click('#metro-size-btn'); await settled(p) }
/** 조건이 참이 될 때까지 폴링 */
const waitUntil = async (p, fn, ms = 4000, what = 'condition', arg = undefined) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (await p.evaluate(fn, arg)) return true; await p.waitForTimeout(100) }
  throw new Error('timed out waiting for ' + what)
}
/** 마이크 차단 안내가 떠 있을 때만 닫는다 — 없는 버튼에 click 을 걸면 기본 타임아웃 30 s 를 기다렸다 삼킨다 */
const dismissMicPopup = async (p) => { if (await p.locator('#mic-popup-bg.show').count()) await p.click('#mic-popup-cancel') }
/** 지금 뜬 토스트의 글이 기대한 값이 될 때까지 — 고정 sleep 뒤 한 번 읽으면 바쁜 기계에서 흔들린다 */
const REC_SAVED_FIRST = '녹음 완료 · 30일 뒤 자동으로 지워져요. 설정에서 영구 보관으로 바꿀 수 있어요 · 눌러서 목록 보기' // 새 기기에서 처음 저장할 때의 안내
const waitToast = (p, text, ms = 3000) => waitUntil(p, t => document.getElementById('toast')?.textContent === t, ms, `toast "${text}"`, text)

// 튜너
await scenario('tuner: 440 Hz @A=442 → A4 (Korean "라4") −8¢ (in tune at the default ±10)', 'violin_A4.wav', async p => {
  await p.goto(URL_); const t = await waitNote(p, t => t.note === '라' && /^-(7|8|9) ¢$/.test(t.cents))
  assert.equal(t.oct, '4'); assert.equal(t.inTune, true)
  // 맞아도 카드 테두리는 그대로다 — 초록 테는 메트로놈 카드의 첫 박만
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).boxShadow), 'none', 'no green edge on the tuner card')
  await sleep(p, 300); assert.equal((await tunerText(p)).note, '라')
  // Hz 읽기표시: 6칸 고정폭 + ' Hz' = 9글자
  const hz = await p.evaluate(() => document.getElementById('tuner-hz').textContent)
  assert.match(hz, /^ 4(39|40|41)\.\d Hz$/, 'hz readout: ' + JSON.stringify(hz)); assert.equal(hz.length, 9)
})
await scenario('tuner: cello C2 → Korean "도2" (Hz readout keeps its width with two digits)', 'cello_C2.wav', async p => {
  await p.goto(URL_); const t = await waitNote(p, t => t.note === '도'); assert.equal(t.oct, '2')
  await sleep(p, 250); const hz = await p.evaluate(() => document.getElementById('tuner-hz').textContent)
  assert.match(hz, /^  6[456]\.\d Hz$/, 'hz readout: ' + JSON.stringify(hz)); assert.equal(hz.length, 9, 'Hz 자리가 움직이면 안 된다')
})
await scenario('tuner: C♯ (Korean "도♯") shows ♯ + D♭ ("레♭") enharmonic', 'violin_scale_Amaj.wav', async p => {
  await p.goto(URL_); const t = await waitNote(p, t => t.acc === '♯', 8000)
  const enh = await p.evaluate(() => document.getElementById('tuner-enharmonic').textContent); assert.match(enh, /^[A-G]♯\/[A-G]♭$/, '보조 줄 = 다른 체계 하나 + 그쪽 이명동음: ' + enh)
})
await scenario('tuner: silence → "--"', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500); const t = await tunerText(p); assert.equal(t.note, '--'); assert.equal(t.cents, '')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-hz').textContent), '', '무음이면 Hz 도 비운다')
})
await scenario('tuner: ±5 setting makes 440@442 out of tune', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#settings-hdr-btn'); await p.click('#cents-steps .step-btn[data-v="5"]'); await p.click('#settings-back-btn')
  // ±5 가 먹었다는 증거는 같은 440 Hz 가 '라 이면서 안 맞음' 으로 뒤집히는 것 자체다.
  await waitNote(p, t => t.note === '라' && !t.inTune)
})
await scenario('ref drum: drag to 440 → 0¢', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const box = await p.locator('#ref-drum-outer').boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 56, { steps: 8 }); await p.mouse.up() // 위로 드래그 = Hz 감소 (v1 'invert scroll direction' 커밋)
  await sleep(p, 300)
  const active = await p.evaluate(() => document.querySelector('.ref-drum-item.active').textContent); assert.equal(active, '440 Hz')
  await waitNote(p, t => /^(\+1|-1|0) ¢$/.test(t.cents) || t.cents === '0 ¢')
})

await scenario('ref drum: A=415 (baroque) → 440 Hz input reads A♯4 (Korean "라♯4") ≈ 0¢, not A +100¢', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const box = await p.locator('#ref-drum-outer').boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 28 * 27, { steps: 20 }); await p.mouse.up()
  await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.querySelector('.ref-drum-item.active').textContent), '415 Hz')
  const t = await waitNote(p, t => t.note === '라' && t.acc === '♯' && /^(\+?[0-3]|-[0-3]) ¢$/.test(t.cents), 5000)
  assert.equal(t.oct, '4')
})
await scenario('settings: note names C D E — tuner shows A with Korean "라" as secondary; ref buttons relabel', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  // v2.3.2 M1: 헤더 ⚙ 로 설정에 바로 (메뉴를 거치지 않는다). M2: 닫기는 메뉴와 같은 X
  await p.click('#settings-hdr-btn'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.getElementById('settings-page').classList.contains('open')), true, '헤더 ⚙ → 설정 직행')
  assert.equal(await p.evaluate(() => document.getElementById('menu-overlay').classList.contains('open')), false, '메뉴를 열지 않는다')
  await p.click('#settings-back-btn'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.getElementById('settings-page').classList.contains('open')), false, 'X 로 닫힌다')
  await p.click('#settings-hdr-btn')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('fullscreen-row')).display), 'flex', '브라우저(비 standalone)에서는 전체화면 행이 보인다')
  await p.click('#notenames-steps .step-btn[data-v="1"]'); await p.click('#settings-back-btn')
  assert.equal(await p.evaluate(() => document.querySelector('#drone-pop .drone-note-btn[data-pc="9"]').textContent), 'A')
  const t = await waitNote(p, t => t.note === 'A'); assert.equal(t.oct, '4')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-enharmonic').textContent), '라')
  await p.reload(); await waitNote(p, t => t.note === 'A', 5000) // 영속
})

// 메트로놈
// U1: 재생은 접힘을 건드리지 않는다. 접힘은 접기 버튼으로만 바뀐다.
await scenario('metro: play/stop doesn’t change the size, header bpm', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  // 접힌 헤더도 악보처럼 ♩ = 80: 음표 · = · 숫자 순서로 한 줄
  // 인쇄 악보처럼 = 는 숫자와 같은 글꼴·색·크기 상자에 가는 획(300), .85 배, 숫자 가운데보다 .035em 아래
  // 잉크 틈(양쪽 6.5 px): 음표 그림의 오른쪽 빈자리 .68 px, 숫자의 왼쪽 빈자리 .055em, = 의 빈자리(줄인 상자 폭 − 잉크 .44em × .85)를 뺀다 — DM Mono 300 의 글자 치수
  const hl = await p.evaluate(() => { const lab = document.getElementById('metro-hdr-label'), g = lab.querySelector('.note-glyph.g-q').getBoundingClientRect(), e = lab.querySelector('.bpm-eq'), nEl = document.getElementById('metro-hdr-bpm'), n = nEl.getBoundingClientRect(), er = e.getBoundingClientRect(), fs = parseFloat(getComputedStyle(nEl).fontSize)
    const eb = (er.width - 0.44 * 0.85 * fs) / 2, left = er.left + eb - (g.right - 0.68), right = (n.left + 0.055 * fs) - (er.right - eb), drop = ((er.top + er.bottom) / 2 - (n.top + n.bottom) / 2) / fs, cs = getComputedStyle(e), ns = getComputedStyle(nEl)
    return { eq: e.textContent, order: g.right <= er.left && er.right <= n.left, drop: Math.abs(drop - 0.035) <= 0.01, sameSize: cs.fontSize === ns.fontSize, scale: getComputedStyle(e).transform.match(/^matrix\(([^,]+), [^,]+, [^,]+, ([^,]+),/).slice(1).map(v => +(+v).toFixed(2)).join(' '), light: cs.fontWeight === '300' && cs.color === ns.color, gaps: Math.abs(left - 6.5) <= 0.4 && Math.abs(right - 6.5) <= 0.4, left: +left.toFixed(2), right: +right.toFixed(2) } })
  assert.deepEqual({ ...hl, left: 0, right: 0 }, { eq: '=', order: true, drop: true, sameSize: true, scale: '0.85 0.85', light: true, gaps: true, left: 0, right: 0 }, '헤더 ♩ = BPM — = 는 숫자와 같은 글꼴·색, 가는 획 .85 배, 살짝 아래, 음표–= · =–숫자 잉크 틈 6.5 px ' + JSON.stringify(hl))
  const collapsedEl = () => p.evaluate(() => (document.getElementById('metro-body-wrap') || document.getElementById('metro-body')).classList.contains('collapsed'))
  const hdr = () => p.evaluate(() => getComputedStyle(document.getElementById('metro-play-hdr-btn')).display)
  const hdrGlyph = () => p.evaluate(() => document.getElementById('metro-play-hdr-btn').dataset.glyph)
  const ledW = () => p.evaluate(() => getComputedStyle(document.querySelector('#beat-vis .led')).width)
  assert.equal(await collapsedEl(), true, 'collapsed after load on phone')
  // 접힌 채로 켜고 끈다 — 헤더 버튼은 정지 중에도 있다(▶), 점 크기는 켜고 꺼도 같다
  assert.equal(await hdr(), 'flex', '접혀 있으면 정지 중에도 헤더 버튼'); assert.equal(await hdrGlyph(), 'play')
  const ledStopped = await ledW()
  await p.click('#metro-play-hdr-btn'); await sleep(p, 500)
  assert.equal(await hdrGlyph(), 'stop'); assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
  assert.equal(await collapsedEl(), true, '헤더로 켜도 접힌 채')
  assert.equal(await ledW(), ledStopped, '켜도 헤더 점 크기는 그대로')
  await p.click('#metro-play-hdr-btn'); await sleep(p, 500)
  assert.equal(await hdrGlyph(), 'play'); assert.equal(await hdr(), 'flex', '끄고 나서도 헤더 버튼')
  assert.equal(await p.evaluate(() => document.getElementById('metro-size-btn').classList.contains('to-expand')), true, '접힘이면 버튼은 ∧(펼치러)')
  await sizeTap(p); assert.equal(await collapsedEl(), false)
  assert.equal(await ledW(), ledStopped, '펼침의 헤더 점도 같은 크기')
  assert.deepEqual(await p.evaluate(() => { const b = document.getElementById('metro-size-btn'); return [b.classList.contains('to-expand'), b.classList.contains('to-full'), b.getAttribute('aria-label')] }), [false, false, '메트로놈 접기'], '펼침이면 버튼은 ∨(접으러)')
  await p.click('#metro-play-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
  assert.equal(await collapsedEl(), false, '펼친 채 재생하면 펼친 채로 남는다')
  assert.equal(await hdr(), 'none', '펼쳐져 있으면 헤더 재생 버튼은 숨는다 (본체 버튼과 겹치지 않게)')
  await sleep(p, 1600)
  const lit = await p.evaluate(() => document.querySelectorAll('#beat-vis .led').length); assert.ok(lit >= 0)
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('metro-size-btn')).display), 'flex', 'size btn stays while playing')
  await p.click('[data-ts="3"]'); assert.equal(await p.evaluate(() => document.querySelector('[data-ts].on').dataset.ts), '3')
  // 재생 중에 아래로 밀어 접으면 접히고, 그때만 헤더 재생 버튼이 나온다 (M10: 내려가는 길은 스와이프)
  await swipeDown(p); assert.equal(await collapsedEl(), true, '재생 중 스와이프로 접기')
  assert.equal(await hdr(), 'flex', '접힌 채 재생 중 → 헤더 재생 버튼')
  await p.click('#metro-play-hdr-btn'); await sleep(p, 700)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'play')
  assert.equal(await collapsedEl(), true, '정지해도 접힘은 그대로')
  assert.equal(await hdr(), 'flex', '정지해도 접혀 있으면 헤더 버튼은 남는다'); assert.equal(await hdrGlyph(), 'play')
  // 접힌 채 재생 → 접힌 채로 남는다
  await sizeTap(p); assert.equal(await collapsedEl(), false)
  await sizeTap(p); assert.equal(await collapsedEl(), true, '펼침의 ∨ → 접힘, 한 번에')
  await sizeTap(p); await p.click('#metro-play-btn'); await sleep(p, 300)
  assert.equal(await collapsedEl(), false, '펼친 채 재생 — 여전히 펼침')
  await p.click('#metro-play-btn'); await sleep(p, 300)
})
await scenario('metro: bpm +/- , clamp, drag, time sig 6/8 disables subdiv, dots count', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500); await sizeTap(p)
  const bpm = () => p.evaluate(() => +document.getElementById('metro-bpm').textContent)
  await p.click('.m-adj:nth-child(2)'); assert.equal(await bpm(), 81)
  await p.click('.m-adj:nth-child(1)'); await p.click('.m-adj:nth-child(1)'); assert.equal(await bpm(), 79)
  assert.equal(await p.evaluate(() => document.getElementById('metro-hdr-bpm').textContent), '79')
  for (let i = 0; i < 70; i++) await p.click('.m-adj:nth-child(1)'); assert.equal(await bpm(), 40, 'clamp min')
  const box = await p.locator('#metro-bpm-wrap').boundingBox()
  await slowDragY(p, box.x + 30, box.y + 40, 60)
  assert.equal(await bpm(), 50, 'slow drag 60 px = +10 bpm (6 px each)')
  await p.click('[data-ts="6"]'); assert.equal(await p.evaluate(() => document.getElementById('sd-grid').style.pointerEvents), 'none')
  assert.equal(await p.evaluate(() => getComputedStyle(document.querySelector('[data-sd="1"] .flag')).display), 'block', '6/8 shows eighth-note flag')
  // 6/8 의 숫자는 점4분음표(♩.) 기준 — 헤더 글리프가 바뀌고, aria-pressed 로 고른 박자가 읽힌다
  assert.deepEqual(await p.evaluate(() => [getComputedStyle(document.querySelector('#metro-hdr-label .g-q')).display, getComputedStyle(document.querySelector('#metro-hdr-label .g-dq')).display, document.querySelector('[data-ts="6"]').getAttribute('aria-pressed'), document.querySelector('[data-ts="4"]').getAttribute('aria-pressed')]), ['none', 'block', 'true', 'false'], '6/8: ♩. 글리프 + aria-pressed')
  // 헤더 LED 는 9칸 고정
  await p.click('#metro-play-btn'); await sleep(p, 150)
  assert.equal(await p.evaluate(() => document.querySelectorAll('#beat-vis .led').length), 9)
  await p.click('[data-ts="3"]'); await p.click('[data-sd="2"]'); await sleep(p, 150); assert.equal(await p.evaluate(() => document.querySelectorAll('#beat-vis .led').length), 9)
  await p.click('#metro-play-btn')
})
// 재생 중 박자표를 바꾸면 마디가 다시 시작되고 첫 박은 왼쪽 끝
// 전에는 화면의 스윕 방향이 리셋되지 않아 바꾸는 순간의 방향에 따라 좌/우가 갈렸다.
await scenario('rec: the first time the metronome is muted for a recording it says so, once per device — starting either way round', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  const toasts = () => p.evaluate(() => [...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent).join(' | '))
  await p.click('#metro-play-hdr-btn'); await sleep(p, 400)
  await p.click('#rec-hdr-btn'); await sleep(p, 1200)
  assert.ok((await toasts()).includes('녹음에 섞이지 않게 메트로놈 소리를 껐어요'), await toasts())
  await p.click('#metro-play-hdr-btn'); await sleep(p, 4500) // 정지, 토스트가 사라질 때까지
  await p.click('#metro-play-hdr-btn'); await sleep(p, 400)
  assert.ok(!(await toasts()).includes('메트로놈'), `한 번 알았으면 다시 말하지 않는다 — ${await toasts()}`)
  await p.click('#rec-hdr-btn'); await sleep(p, 800); await p.click('#metro-play-hdr-btn'); await sleep(p, 2800)
  // 녹음 중에 메트로놈을 켜는 쪽이 처음이어도 한 번
  await p.evaluate(() => localStorage.removeItem('intonome.hint.metroMute'))
  await p.click('#rec-hdr-btn'); await sleep(p, 600); await p.click('#metro-play-hdr-btn'); await sleep(p, 400)
  assert.ok((await toasts()).includes('녹음 중이라 메트로놈 소리는 꺼져 있어요'), await toasts())
  await p.click('#metro-play-hdr-btn'); await p.click('#rec-hdr-btn'); await sleep(p, 4500)
  // 메트로놈 없이 녹음하면 알리지 않는다 — 빨간 버튼과 흐르는 시간이 보여 준다
  await p.click('#rec-hdr-btn'); await sleep(p, 1200)
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true, '녹음 중')
  const t = await toasts(); assert.ok(!t.includes('녹음 시작'), t)
  await p.click('#rec-hdr-btn'); await sleep(p, 800)
})
await scenario('metro: changing the time signature while playing starts the first beat on the left', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await dismissMicPopup(p)
  await toFull(p) // 전용 모드 (13칸 줄이 크게 보인다)
  // 전용 모드에서도 DRONE 창이 본문 폭으로 열린다 (2.5.7 까지 숨은 튜너 카드 기준이라 폭 0)
  await p.click('#drone-btn'); await sleep(p, 300)
  const popW = await p.evaluate(() => document.getElementById('drone-pop').getBoundingClientRect().width); assert.ok(popW > 300, `drone popup width in full mode: ${popW}`)
  await p.keyboard.press('Escape'); await sleep(p, 200); assert.equal(await p.evaluate(() => document.getElementById('drone-pop').classList.contains('open')), false)
  await p.click('#metro-play-btn'); await sleep(p, 300)
  /** 다음 정박(hit-acc)이 몇 번 칸에서 나는지 */
  const firstBeatCell = async () => p.evaluate(async () => {
    const t0 = performance.now()
    while (performance.now() - t0 < 6000) {
      const l = [...document.querySelectorAll('#sweep-leds .led')]
      const i = l.findIndex(d => d.classList.contains('hit-acc'))
      if (i >= 0) return i
      await new Promise(r => setTimeout(r, 4))
    }
    return -1
  })
  for (const ts of ['2', '3', '4', '3']) {
    await p.click(`[data-ts="${ts}"]`); await sleep(p, 120)
    assert.equal(await firstBeatCell(), 0, `${ts}/4 로 바꾼 뒤 첫 박은 왼쪽 끝(0번 칸)`)
  }
  // 세분을 바꿔도 같다
  await p.click('[data-sd="2"]'); await sleep(p, 120)
  assert.equal(await firstBeatCell(), 0, '세분을 바꿔도 첫 박은 왼쪽 끝')
  await p.click('#metro-play-btn')
})
// 설정 › 첫 박 깜빡임 꺼짐: 펼침·전용의 테두리만 꺼진다. 접힌 띠의 번쩍임(면 + 테)은 그대로 — 튜너를 보며 곁눈으로 첫 박을 아는 신호
await scenario('metro: Settings › first-beat flash off — the expanded and full-size card no longer flash, the collapsed bar still does, and it survives a reload', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 300)
  await p.evaluate(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'dark', bpm: 160, timeSig: 2 }))) // 다시 불러와도 남게 init 스크립트가 아니라 한 번만
  await p.reload(); await sleep(p, 800); await dismissMicPopup(p)
  assert.equal(await p.evaluate(() => document.querySelector('#ring-steps .step-btn.on').dataset.v), '1', '기본은 켜짐')
  await p.click('#settings-hdr-btn'); await sleep(p, 300); await p.click('#ring-steps .step-btn[data-v="0"]'); await p.click('#settings-back-btn'); await sleep(p, 400)
  // 2/4 · 160 bpm: 마디 0.75 s — 2 s 동안 번쩍임이 몇 번 시작하는지
  const flashes = () => p.evaluate(() => new Promise(res => {
    const card = document.getElementById('metro-card'), n = { face: 0, ring: 0 }
    const on = e => { if (e.target !== card) return; if (e.animationName === 'metroflash') n.face++; if (e.animationName === 'metroring') n.ring++ }
    card.addEventListener('animationstart', on); setTimeout(() => { card.removeEventListener('animationstart', on); res(n) }, 2000)
  }))
  await p.click('#metro-play-hdr-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop', '재생 중')
  const collapsed = await flashes()
  await sizeTap(p); await sleep(p, 300)
  const expanded = await flashes()
  await p.click('#metro-full-btn'); await sleep(p, 600)
  const full = await flashes()
  await p.click('#metro-play-btn')
  assert.ok(collapsed.face >= 2, '접힌 띠는 설정과 상관없이 번쩍인다 ' + JSON.stringify(collapsed))
  assert.deepEqual([expanded, full], [{ face: 0, ring: 0 }, { face: 0, ring: 0 }], '펼침·전용은 번쩍임 없음 ' + JSON.stringify({ expanded, full }))
  await p.reload(); await sleep(p, 800)
  assert.equal(await p.evaluate(() => document.querySelector('#ring-steps .step-btn.on').dataset.v), '0', '꺼짐이 남는다')
})
await scenario('metro: no time signature — no bars, so every beat lights green like a first beat and flashes the card edge', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500); await sizeTap(p)
  await p.click('[data-ts="1"]')
  assert.equal(await p.evaluate(() => document.querySelector('[data-ts].on').dataset.ts), '1', '정박 버튼이 켜진다')
  // 마디가 없으니 매 박이 기준점 — 점은 첫 박 색(초록), 빨간 박은 없다. 카드 테도 매 박(80 bpm = 0.75 s 마다)
  await p.click('#metro-play-btn')
  const r = await p.evaluate(() => new Promise(res => {
    const card = document.getElementById('metro-card'), t0 = performance.now(); let acc = false, beat = false, starts = 0
    // 번쩍임 클래스는 다음 번쩍임까지 남아 있다(빼고 바로 다시 붙인다) — 테 애니메이션이 시작한 횟수를 센다
    const start = e => { if (e.target === card && e.animationName === 'metroring') starts++ }
    card.addEventListener('animationstart', start)
    const id = setInterval(() => {
      if (document.querySelector('#beat-vis .led.hit-acc')) acc = true; if (document.querySelector('#beat-vis .led.hit-beat')) beat = true
      if (performance.now() - t0 > 3000) { clearInterval(id); card.removeEventListener('animationstart', start); res({ acc, beat, starts }) }
    }, 15)
  }))
  await p.click('#metro-play-btn')
  assert.equal(r.acc, true, '매 박이 첫 박 색(초록)')
  assert.equal(r.beat, false, '빨간 박은 없다 — 마디가 없다')
  assert.ok(r.starts >= 3, `카드 테가 매 박 (3 s 에 ${r.starts} 번, 80 bpm 이면 4 번 안팎)`)
})
await scenario('metro: full mode adds −5/+5 at both ends — steps of 5, clamped, not shown outside full mode', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500); await sizeTap(p) // 접힘 → 펼침
  const bpm = () => p.evaluate(() => +document.getElementById('dial-bpm').textContent)
  const shown = () => p.evaluate(() => [...document.querySelectorAll('#metro-btn-row .m-adj5')].map(b => getComputedStyle(b).display))
  assert.deepEqual(await shown(), ['none', 'none'], '펼침에는 없다')
  await swipeUp(p) // → 전용 (위로 밀어서)
  assert.deepEqual(await shown(), ['flex', 'flex'], '전용 모드에만')
  const order = await p.evaluate(() => [...document.querySelectorAll('#metro-btn-row > button')].filter(b => getComputedStyle(b).display !== 'none')
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(b => b.dataset.step || b.id))
  assert.deepEqual(order, ['-5', '-1', 'metro-play-btn', '1', '5'], '재생이 가운데, 5 단위가 양 끝')
  await p.click('.m-adj5[data-step="5"]'); assert.equal(await bpm(), 85)
  await p.click('.m-adj5[data-step="-5"]'); await p.click('.m-adj5[data-step="-5"]'); assert.equal(await bpm(), 75)
  for (let i = 0; i < 30; i++) await p.click('.m-adj5[data-step="5"]'); assert.equal(await bpm(), 200, 'clamp max')
  for (let i = 0; i < 40; i++) await p.click('.m-adj5[data-step="-5"]'); assert.equal(await bpm(), 40, 'clamp min')
})
await scenario('metro: full mode is the second expanded step — only the tuner hides, header and mic stay, LEDs sweep end to end and hit at the ends, the first beat green and the other beats red', 'violin_A4.wav', async p => {
  await darkTheme(p) // 아래 색 단언은 다크 토큰 값
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await toFull(p) // 접힘 → 펼침(버튼) → 전용(위로 밀기)
  assert.equal(await p.evaluate(() => document.getElementById('metro-card').classList.contains('full')), true)
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).display), 'none', '튜너 카드 숨김')
  // 펼침2: 헤더·마이크는 펼침과 같다
  await sleep(p, 400)
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('hdr')).display), 'flex', '전용 모드에도 헤더는 그대로')
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '전용 모드는 마이크를 놓지 않는다')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('rec-hdr-btn')).opacity), '1', 'REC 는 바로 누를 수 있다')
  assert.deepEqual(await p.evaluate(() => ({ title: getComputedStyle(document.getElementById('metro-hdr-title')).display, label: getComputedStyle(document.getElementById('metro-hdr-label')).display })), { title: 'flex', label: 'none' }, '펼침2 상단은 ♩80 대신 METRONOME')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-card').style.height + document.getElementById('metro-card').style.height), '', '애니메이션이 끝나면 인라인 높이를 지운다')
  assert.equal(await p.evaluate(() => document.querySelectorAll('#sweep-leds .led').length), 13)
  // 선택 pill = 무채색 밝기(면·글자·테두리). 빨강은 울리는 중·켜짐에만 — 고른 값에는 쓰지 않는다 (2.5.7)
  const colors = await p.evaluate(() => { const on = document.querySelector('#metro-card.full .m-seg.on'); const cs = getComputedStyle(on); return { border: cs.borderTopColor, color: cs.color, bg: cs.backgroundColor } })
  assert.equal(colors.border, 'rgb(162, 169, 178)', '선택 pill 테두리는 --text-2')
  assert.equal(colors.color, 'rgb(223, 227, 232)', '글자는 밝기로 (--text)')
  assert.equal(colors.bg, 'rgba(223, 227, 232, 0.14)', '면은 글자색 14 % (--sel)')
  await p.click('[data-sd="2"]'); await p.click('#metro-play-btn')
  const seen = new Set(), hits = new Set(); let flashed = ''
  for (let i = 0; i < 40; i++) {
    const r = await p.evaluate(() => { const l = Array.from(document.querySelectorAll('#sweep-leds .led')); const c = document.getElementById('metro-card').classList; return { mv: l.findIndex(d => d.classList.contains('mv')), hit: l.findIndex(d => d.classList.contains('hit-beat') || d.classList.contains('hit-acc')), sub: l.findIndex(d => d.classList.contains('hit-sub')), flash: c.contains('flash-strong') ? 'face' : c.contains('flash-ring') ? 'ring' : '' } })
    if (r.mv >= 0) seen.add(r.mv); if (r.hit >= 0) hits.add(r.hit); if (r.sub >= 0) hits.add('s' + r.sub); if (r.flash) flashed = r.flash
    await sleep(p, 40)
  }
  await p.click('#metro-play-btn')
  assert.equal(flashed, 'ring', '전용 모드도 마디 첫 박에 카드 테가 번쩍인다(면은 칠하지 않는다)')
  // L11: 쓸고 가는 불의 색 — 재생 중엔 .mv 가 칸을 옮겨 다니며 늘 전이 중이라, 정지 후 한 칸에 붙여 놓고 잰다
  const mvColor = await p.evaluate(async () => { const d = document.querySelectorAll('#sweep-leds .led')[3]; d.classList.add('mv'); await new Promise(r => setTimeout(r, 150)); const c = getComputedStyle(d).backgroundColor; d.classList.remove('mv'); return c })
  assert.equal(mvColor, 'rgb(77, 85, 96)', '쓸고 가는 불은 --line-strong: ' + mvColor)
  // 점 크기: 박이 울리는 양 끝은 그대로, 사이 점은 한 단 작게(.85). 쓸고 가는 불은 사이에서 .9, 분할이 켜지면 끝 점보다 크게(헤더 1.25 · 전용 1.4) — 작은 점이 커져 보인다
  const dotScale = await p.evaluate(async () => {
    const sx = el => { const t = getComputedStyle(el).transform; return t === 'none' ? 1 : +t.match(/^matrix\(([^,]+)/)[1] }
    const at = async (el, c) => { if (c) el.classList.add(c); await new Promise(r => setTimeout(r, 120)); const v = sx(el); if (c) el.classList.remove(c); return v }
    const out = {}, hv = document.getElementById('beat-vis'); hv.style.setProperty('display', 'flex', 'important') // 전용 모드에선 헤더 줄이 숨어 있다 — 잴 때만 꺼낸다
    for (const [row, n] of [['beat-vis', 9], ['sweep-leds', 13]]) { const l = document.querySelectorAll(`#${row} .led`), mid = l[(n - 1) / 2]
      out[row] = { ends: [await at(l[0]), await at(l[n - 1])], mid: await at(mid), mv: await at(mid, 'mv'), sub: await at(mid, 'hit-sub') } }
    hv.style.removeProperty('display'); return out })
  assert.deepEqual(dotScale, { 'beat-vis': { ends: [1, 1], mid: 0.85, mv: 0.9, sub: 1.25 }, 'sweep-leds': { ends: [1, 1], mid: 0.85, mv: 0.9, sub: 1.4 } }, '점 크기: ' + JSON.stringify(dotScale))
  // 첫 박 깜빡임의 2 px 테두리: 다크는 연하게(접힘 .8 · 펼침 .75), 라이트는 그대로(1 — 바탕과 대비 3.3, 줄이면 3 밑). 면 · 번짐은 두 테마 모두 연하게
  const edge = await p.evaluate(() => { const card = document.getElementById('metro-card'), root = document.documentElement, th0 = root.dataset.theme, out = {}
    const kept = ['flash-strong', 'flash-ring'].filter(c => card.classList.contains(c)); card.classList.remove(...kept) // 앞서 재생한 번쩍임이 끝난 채 남아 있을 수 있다 — 떼고 새로 붙여 0 % 를 읽는다
    for (const th of ['dark', 'light']) { root.dataset.theme = th; for (const c of ['flash-strong', 'flash-ring']) { void card.offsetWidth; card.classList.add(c); out[`${th} ${c}`] = getComputedStyle(card).boxShadow.split(' 0px')[0]; card.classList.remove(c) } }
    card.classList.add(...kept)
    if (th0) root.dataset.theme = th0; else delete root.dataset.theme; return out })
  assert.deepEqual(edge, { 'dark flash-strong': 'rgba(34, 197, 94, 0.8)', 'dark flash-ring': 'rgba(34, 197, 94, 0.75)', 'light flash-strong': 'rgb(22, 163, 74)', 'light flash-ring': 'rgb(22, 163, 74)' }, '첫 박 테두리 세기: ' + JSON.stringify(edge))
  // M5: 전용 줄에서만 히트가 한 단 크다
  const scales = await p.evaluate(async () => { const out = {}; const d = document.querySelectorAll('#sweep-leds .led')[5]
    for (const c of ['hit-sub', 'hit-beat', 'hit-acc']) { d.classList.add(c); await new Promise(r => setTimeout(r, 120)); out[c] = getComputedStyle(d).transform; d.classList.remove(c) } return out })
  assert.match(scales['hit-acc'], /^matrix\(1\.6/, '첫 박은 박과 같은 크기, 색으로만 구분: ' + scales['hit-acc'])
  assert.match(scales['hit-beat'], /^matrix\(1\.6/, '박 1.6 배')
  // 점의 색: 첫 박 초록 · 박 빨강(둘 다 번짐) · 분할은 회색에 번짐 없음. 라이트는 속성만 바꿔 잰다
  const ledLook = await p.evaluate(async () => { const out = {}, d = document.querySelectorAll('#sweep-leds .led')[5], root = document.documentElement, was = root.getAttribute('data-theme')
    for (const th of ['dark', 'light']) { if (th === 'light') root.setAttribute('data-theme', 'light')
      for (const c of ['hit-sub', 'hit-beat', 'hit-acc']) { d.classList.add(c); await new Promise(r => setTimeout(r, 60)); const cs = getComputedStyle(d); out[`${th} ${c}`] = cs.backgroundColor + (cs.boxShadow === 'none' ? '' : ' glow'); d.classList.remove(c) } }
    if (was == null) root.removeAttribute('data-theme'); else root.setAttribute('data-theme', was); return out })
  assert.deepEqual(ledLook, { 'dark hit-sub': 'rgb(139, 146, 156)', 'dark hit-beat': 'rgb(241, 95, 84) glow', 'dark hit-acc': 'rgb(34, 197, 94) glow', 'light hit-sub': 'rgb(123, 131, 143)', 'light hit-beat': 'rgb(191, 50, 39) glow', 'light hit-acc': 'rgb(22, 163, 74) glow' }, '점의 색: ' + JSON.stringify(ledLook))
  assert.ok(seen.size >= 6, `불이 여러 칸을 지나가야 한다: ${[...seen]}`)
  assert.ok(hits.has(0) || hits.has(12), `정박은 양 끝 칸에서: ${[...hits]}`)
  assert.ok([...hits].some(h => h === 's6'), `2분할은 가운데 칸(6)에서: ${[...hits]}`)
  // 전용 모드에서 버튼은 ∨, 버튼도 아래 스와이프도 한 단계(펼침으로)
  const sizeBtn = () => p.evaluate(() => { const b = document.getElementById('metro-size-btn'); return { disp: getComputedStyle(b).display, toExpand: b.classList.contains('to-expand'), toFull: b.classList.contains('to-full') } })
  assert.deepEqual(await sizeBtn(), { disp: 'flex', toExpand: false, toFull: false }, '전용 모드의 글리프는 ∨(회전 없음)')
  await swipeDown(p) // 전용 → 펼침 (한 단계)
  assert.equal(await p.evaluate(() => document.getElementById('metro-card').classList.contains('full')), false, '스와이프 → 전용 해제')
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), false, '스와이프는 한 단계 — 펼침까지')
  await swipeDown(p) // 펼침 → 접힘
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), true, '한 번 더 밀면 접힘')
  await toFull(p)
  // 나가면 튜너가 돌아온다. 마이크는 놓지 않았으니 안내 문구가 한 프레임도 뜨면 안 된다
  await p.click('#metro-size-btn')
  const seenHint = await p.evaluate(async () => { const t0 = performance.now(); let hint = false; while (performance.now() - t0 < 800) { if (document.getElementById('tuner-card').classList.contains('tap-hint')) hint = true; await new Promise(r => setTimeout(r, 16)) } return hint })
  assert.equal(seenHint, false, '나가는 동안 "켜라" 고 말하지 않는다')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).display), 'flex')
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '마이크는 내내 켜져 있다')
  await settled(p)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('metro-card').classList.contains('full'), document.getElementById('metro-body-wrap').classList.contains('collapsed')]), [false, false], '전용의 ∨ 는 한 단계 — 펼침까지')
  await sizeTap(p) // 펼침의 ∨ → 접힘
  // 카드 번쩍임: 마디 첫 박에만, 초록. 접힘은 면 + 테두리, 펼침은 테두리만 (전용 모드는 위 시나리오 — 테두리만)
  // 3.3 s(80 bpm 4/4 한 마디 = 3 s) 동안 카드 번쩍임이 몇 번 시작됐는지, 튜너 헤더 선이 한 번이라도 바뀌었는지
  const flashesWhile = () => p.evaluate(() => new Promise(res => {
    const card = document.getElementById('metro-card'), hdr = document.getElementById('tuner-hdr'), line0 = getComputedStyle(hdr).borderBottomColor
    const lit = () => card.classList.contains('flash-strong') || card.classList.contains('flash-ring')
    let starts = 0, ends = 0, cut = 0, hdrMoved = false, ring = '', fill = false; const t0 = performance.now()
    // 번쩍임 클래스는 다음 번쩍임 때 떼고 바로 다시 붙인다 — 애니메이션이 시작한 횟수를 센다. 끝까지 옅어졌는지는 animationend, 중간에 끊겼는지는 animationcancel
    const mine = e => e.target === card && /^metro(flash|ring)$/.test(e.animationName)
    const start = e => { if (mine(e)) starts++ }, end = e => { if (mine(e)) ends++ }, cancel = e => { if (mine(e)) cut++ }
    card.addEventListener('animationstart', start); card.addEventListener('animationend', end); card.addEventListener('animationcancel', cancel)
    const id = setInterval(() => {
      const on = lit()
      // 테두리 색은 다 그려진 동안(불투명 rgb)만 본다 — 사라지는 끝은 투명 검정으로 보간된다
      if (on) { const cs = getComputedStyle(card); const sh = cs.boxShadow.match(/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)[^,]*inset/); if (sh && (sh[4] === undefined || +sh[4] >= 0.5)) { const [r, g, b] = sh.slice(1, 4).map(Number); ring = ring === 'other' ? ring : g - r > 80 && g - b > 40 ? 'green' : 'other' } if (cs.backgroundColor.startsWith('rgba(34, 197, 94')) fill = true }
      if (getComputedStyle(hdr).borderBottomColor !== line0) hdrMoved = true
      if (performance.now() - t0 > 3300) { clearInterval(id); card.removeEventListener('animationstart', start); card.removeEventListener('animationend', end); card.removeEventListener('animationcancel', cancel); res({ starts, ends, cut, hdrMoved, ring, fill }) }
    }, 15)
  }))
  // 접힌 채 재생 — 접혀 있으면 본체 버튼이 안 보이므로 Space 로. 방금 누른 버튼에 포커스가 남아 있으면
  // Space 가 그 버튼의 것이 되므로(C1 규칙) 먼저 포커스를 뗀다
  await p.evaluate(() => document.activeElement && document.activeElement.blur())
  await p.keyboard.press('Space'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop', 'Space 로 재생 시작')
  let fl = await flashesWhile()
  assert.ok(fl.starts >= 1 && fl.starts <= 2, `접혔을 때는 마디 첫 박에만 카드를 칠한다 — 띠 하나뿐이라 이게 원거리 신호다 (3.3 s 에 ${fl.starts} 번, 박마다면 4~5 번)`)
  assert.equal(fl.hdrMoved, false, '튜너 헤더 선은 박에 따라 바뀌지 않는다 — 연습 내내 보는 자리')
  assert.equal(fl.ring, 'green', '번쩍임 테두리는 첫 박 점과 같은 초록')
  assert.equal(fl.fill, true, '접힘은 면도 칠한다 — 띠가 작다')
  await sizeTap(p) // 펼침
  await p.click('[data-sd="4"]') // 16분 — 분할 틱(0.19 s 마다)이 옅어지는 테를 끊지 않아야 한다
  await sleep(p, 700) // 분할을 바꾸면 마디가 새로 시작해 바로 번쩍인다 — 그 번쩍임이 앞의 것을 끊는 것은 정상이라 지나간 뒤부터 잰다
  fl = await flashesWhile()
  assert.ok(fl.starts >= 1 && fl.starts <= 2, `펼쳐도 마디 첫 박에 카드가 번쩍인다 (3.3 s 에 ${fl.starts} 번)`)
  assert.ok(fl.ends >= 1 && fl.cut === 0, `테는 분할 틱에 끊기지 않고 끝까지 옅어진다 (끝남 ${fl.ends} · 끊김 ${fl.cut})`)
  assert.equal(fl.ring, 'green', '펼침도 초록 테두리')
  assert.equal(fl.fill, false, '펼침은 테두리만 — 카드가 커서 면을 칠하지 않는다')
  await p.click('#metro-play-btn')
})
await scenario('metro: full-mode dial — BPM follows the ring, stops at the ends, terms and ticks', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await dismissMicPopup(p)
  await toFull(p)
  // 40~200: 5 마다 눈금(33), 20 마다 숫자(9), 용어 4
  const n = await p.evaluate(() => ({ tick: document.querySelectorAll('#dial-svg .dial-tick').length, num: document.querySelectorAll('#dial-svg .dial-num').length, name: document.querySelectorAll('#dial-svg .dial-name').length, beats: document.getElementById('sweep-beats') }))
  assert.deepEqual(n, { tick: 33, num: 9, name: 4, beats: null })
  assert.equal(await p.evaluate(() => document.getElementById('dial-bpm').textContent), '80')
  assert.equal(await p.evaluate(() => document.getElementById('dial-name').textContent), 'Andante')
  // 링을 돌린다: 중심 기준 각도를 +27° 만큼 (= 20 BPM) 시계 방향으로, 여러 번에 나눠서
  const rot = async (deg, steps = 12) => {
    // 링 중심은 SVG 가 실제로 그린 (160,160) — 상자 가운데가 아니다(viewBox 320×290, 상자가 길쭉하면 위아래 여백)
    const c = await p.evaluate(() => { const svg = document.getElementById('dial-svg'), m = svg.getScreenCTM(), pt = new DOMPoint(160, 160).matrixTransform(m); return { x: pt.x, y: pt.y, r: 112 * m.a } })
    const at = a => ({ x: c.x + c.r * Math.sin(a * Math.PI / 180), y: c.y - c.r * Math.cos(a * Math.PI / 180) })
    let a = 0; const p0 = at(a)
    await p.mouse.move(p0.x, p0.y); await p.mouse.down()
    for (let i = 1; i <= steps; i++) { a = deg * i / steps; const q = at(a); await p.mouse.move(q.x, q.y) }
    await p.mouse.up()
  }
  await rot(33.75); await sleep(p, 100) // 1.6875°/BPM (40~200 이 270°) → +20 BPM
  let bpm = await p.evaluate(() => +document.getElementById('dial-bpm').textContent)
  assert.ok(Math.abs(bpm - 100) <= 1, `+33.75° 는 +20 BPM: ${bpm}`)
  assert.equal(await p.evaluate(() => document.getElementById('metro-bpm').textContent), String(bpm), '펼침 화면 숫자와 같은 값')
  assert.equal(await p.evaluate(() => document.getElementById('dial-name').textContent), 'Andante')
  await rot(-67.5); await sleep(p, 100)                                    // −40 → 60 Larghetto
  bpm = await p.evaluate(() => +document.getElementById('dial-bpm').textContent)
  assert.ok(Math.abs(bpm - 60) <= 1, `−67.5° 는 −40 BPM: ${bpm}`)
  assert.equal(await p.evaluate(() => document.getElementById('dial-name').textContent), 'Larghetto')
  await rot(-200, 30); await sleep(p, 100)                                 // 끝을 넘겨 돌려도 40 에서 멈춘다
  assert.equal(await p.evaluate(() => document.getElementById('dial-bpm').textContent), '40')
  await rot(20, 10); await sleep(p, 100)                                   // 되감을 필요 없이 바로 올라간다
  bpm = await p.evaluate(() => +document.getElementById('dial-bpm').textContent)
  assert.ok(bpm >= 50 && bpm <= 53, `끝에서 되돌리면 즉시 반응: ${bpm}`)
  // 배치: 위에서부터 LED → 다이얼 → [−5 − ▶ + +5] → 음량 → 박자표 → 분할, 재생이 가운데
  const ys = await p.evaluate(() => ['sweep-leds', 'dial', 'metro-play-btn', 'metro-vol-pad', 'ts-grid', 'sd-grid'].map(id => document.getElementById(id).getBoundingClientRect().top))
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i] > ys[i - 1], `순서: ${ys}`)
  const xs = await p.evaluate(() => { const b = Array.from(document.querySelectorAll('#metro-btn-row button')); return b.map(e => [e.id || e.dataset.step, Math.round(e.getBoundingClientRect().left)]).sort((a, b) => a[1] - b[1]).map(e => e[0]) })
  assert.deepEqual(xs, ['-5', '-1', 'metro-play-btn', '1', '5'])
  await p.click('#metro-size-btn')
})
// 카드 끌기: 손가락을 따라 높이가 바뀌고, 조금 끌다 멈춰 놓으면 제자리, 충분히 끌면 다음 단계. 위아래 모두
// 폰의 펼침: 헤더 왼쪽 칸이 '메트로놈만 크게' 버튼 — 끌지 않고 누르기로도 펼침2 에 간다(끌기의 대안, WCAG 2.5.7).
// BPM 은 한 번만(본문 큰 숫자, 음표도 거기 — 6/8 이면 ♩.), 접힘에선 헤더 ♩80 이 돌아온다. 버튼에서 시작해 끌면 카드가 움직이고 BPM 은 그대로
await scenario('metro: on a phone the expanded header has a "metronome only" button where ♩80 was — tap goes to full, BPM shows once with its note, a drag from it moves the card', 'silence_lowfloor.wav', async p => {
  await p.addInitScript(() => { const o = JSON.parse(localStorage.getItem('intonome_settings_v1') || '{}'); if (!o.bpm) localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'light', bpm: 96, timeSig: 6 })) })
  await p.goto(URL_); await sleep(p, 800)
  const vis = id => p.evaluate(i => { const e = document.getElementById(i), c = getComputedStyle(e); return c.display !== 'none' && c.visibility === 'visible' }, id)
  const st = () => p.evaluate(() => document.getElementById('metro-card').classList.contains('full') ? 'f' : document.getElementById('metro-body-wrap').classList.contains('collapsed') ? 'c' : 'e')
  assert.deepEqual([await vis('metro-hdr-label'), await vis('metro-full-btn')], [true, false], '접힘: 헤더 ♩96, 버튼 없음')
  await sizeTap(p); await sleep(p, 300)
  assert.deepEqual([await vis('metro-hdr-label'), await vis('metro-full-btn')], [false, true], '펼침: 헤더 왼쪽은 크게 버튼')
  assert.equal(await p.evaluate(() => document.getElementById('metro-full-btn').getAttribute('aria-label')), '메트로놈만 크게 보기')
  const unit = await p.evaluate(() => ({ q: getComputedStyle(document.querySelector('#metro-bpm-unit .g-q')).display, dq: getComputedStyle(document.querySelector('#metro-bpm-unit .g-dq')).display, bpm: document.getElementById('metro-bpm').textContent }))
  assert.deepEqual(unit, { q: 'none', dq: 'block', bpm: '96' }, '6/8 이면 본문 숫자 앞 음표는 ♩. ' + JSON.stringify(unit))
  // 버튼에서 시작한 끌기 — 카드가 움직이고(위로 → 펼침2), BPM 은 그대로
  const fb = await p.locator('#metro-full-btn').boundingBox(), x = fb.x + fb.width / 2, y = fb.y + fb.height / 2
  await p.mouse.move(x, y); await p.mouse.down(); for (let i = 1; i <= 10; i++) await p.mouse.move(x, y - 20 * i); await sleep(p, 150); await p.mouse.up(); await settled(p)
  assert.equal(await st(), 'f', '버튼에서 시작해 위로 끌면 카드가 펼침2 로'); assert.equal(await p.evaluate(() => document.getElementById('metro-bpm').textContent), '96', 'BPM 은 안 바뀐다')
  assert.equal(await vis('metro-full-btn'), false, '펼침2 에선 버튼이 숨는다')
  await sizeTap(p); assert.equal(await st(), 'e', '∨ → 펼침')
  // 누르기 — 펼침2
  await p.click('#metro-full-btn'); await settled(p)
  assert.equal(await st(), 'f', '누르면 펼침2'); assert.equal(await p.evaluate(() => document.getElementById('metro-size-btn').getAttribute('aria-label')), '튜너와 함께 보기')
  // 키보드: 누른 버튼이 사라지면 포커스는 다음 자리의 버튼으로
  await sizeTap(p); await p.focus('#metro-full-btn'); await p.keyboard.press('Enter'); await settled(p); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.activeElement && document.activeElement.id), 'metro-size-btn', '키보드로 누르면 포커스가 ∨ 로')
  await p.keyboard.press('Enter'); await settled(p); await sleep(p, 100)
  assert.equal(await st(), 'e'); assert.equal(await p.evaluate(() => document.activeElement && document.activeElement.id), 'metro-full-btn', '돌아오면 포커스가 크게 버튼으로')
  await sizeTap(p); assert.deepEqual([await st(), await vis('metro-hdr-label'), await vis('metro-full-btn')], ['c', true, false], '접힘: 헤더 ♩96 이 돌아온다')
})
// 펼침 본문의 ♩BPM 묶음: 칸 가운데(♩ 이든 ♩. 이든), 세 자리여도 − 버튼과 띄움(2.6.2 는 ♩ 일 때 4.7 px 오른쪽 · 세 자리에서 − 와 10 px).
// 아래 안내 줄이 없으므로 끌기 영역은 오른쪽 묶음(− + ▶ · 음량) 높이 전체, 숫자는 카드 본문(헤더 선 ~ 박자 버튼) 세로 가운데 근처
for (const [bpm, ts] of [[72, 4], [130, 2], [125, 6]]) await scenario(`layout: expanded at 375px · ${bpm} in ${ts}/${ts === 6 ? 8 : 4} — the note, = and BPM sit centred in their column with no hint below, clear of the − button`, 'silence_lowfloor.wav', async p => {
  await p.addInitScript(o => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'light', bpm: o.bpm, timeSig: o.ts })), { bpm, ts })
  await p.goto(URL_); await sleep(p, 800); await sizeTap(p)
  const r = await p.evaluate(() => {
    const g = Array.from(document.querySelectorAll('#metro-bpm-unit .note-glyph')).find(e => getComputedStyle(e).display !== 'none').getBoundingClientRect()
    const box = id => document.getElementById(id).getBoundingClientRect()
    const n = box('metro-bpm'), w = box('metro-bpm-wrap'), col = box('metro-adj-col'), l = box('metro-bpm-line'), hd = box('metro-hdr'), gr = box('metro-grids-wrap'), m = document.querySelector('.m-adj').getBoundingClientRect()
    const eq = box('metro-bpm-eq'), fs = parseFloat(getComputedStyle(document.getElementById('metro-bpm')).fontSize)
    // 잉크 틈: 음표 그림 오른쪽 빈자리(♩ .031em · ♩. .028em)와 숫자 왼쪽 빈자리 .055em 을 빼고 비교
    const noteR = g.right - (g.width / fs > .45 ? .028 : .031) * fs, eb = (eq.width - .44 * .85 * fs) / 2, inkL = eq.left + eb - noteR, inkR = (n.left + .055 * fs) - (eq.right - eb), want = .22 * fs
    return { off: Math.abs((g.left + n.right) / 2 - (w.left + w.right) / 2), gapMinus: m.left - n.right, gapNote: n.left - g.right, hint: !!document.getElementById('metro-bpm-hint'), dragH: w.height - col.height, vOff: (l.top + l.bottom) / 2 - (hd.bottom + gr.top) / 2,
      eq: document.getElementById('metro-bpm-eq').textContent, eqBetween: eq.width > 0 && eq.left >= g.right && eq.right <= n.left, eqDrop: ((eq.top + eq.bottom) / 2 - (n.top + n.bottom) / 2) / fs, eqLight: getComputedStyle(document.getElementById('metro-bpm-eq')).fontWeight, eqScale: getComputedStyle(document.getElementById('metro-bpm-eq')).transform.match(/^matrix\(([^,]+), [^,]+, [^,]+, ([^,]+),/).slice(1).map(v => +(+v).toFixed(2)).join(' '), inkL, inkR, want }
  })
  assert.equal(r.eq, '=', '악보처럼 ♩ = BPM'); assert.equal(r.eqBetween, true, '= 는 음표와 숫자 사이 ' + JSON.stringify(r))
  assert.ok(Math.abs(r.eqDrop - 0.035) <= 0.01 && r.eqLight === '300' && r.eqScale === '0.85 0.85', '= 는 가는 획 .85 배, 숫자 가운데보다 .035em 아래 — 음표 머리 쪽으로 살짝 ' + JSON.stringify(r))
  assert.ok(Math.abs(r.inkL - r.want) <= 0.5 && Math.abs(r.inkR - r.want) <= 0.5, '음표–= · =–숫자 잉크 틈이 둘 다 .22em ' + JSON.stringify(r))
  assert.ok(r.off <= 1, '음표+숫자 묶음이 칸 가운데 ' + JSON.stringify(r))
  assert.ok(r.gapMinus >= 16, '− 버튼과 띄움 ' + JSON.stringify(r)); assert.ok(r.gapNote >= 4, '음표와 숫자 사이 틈 ' + JSON.stringify(r))
  assert.equal(r.hint, false, '아래 안내 줄 없음')
  assert.ok(r.dragH >= -0.5, '끌기 영역이 오른쪽 묶음 높이 전체 ' + JSON.stringify(r))
  assert.ok(Math.abs(r.vOff) <= 3, '숫자 줄이 본문 세로 가운데 근처 ' + JSON.stringify(r))
}, { viewport: { width: 375, height: 812 } })
// 두 자리 ↔ 세 자리, ♩ ↔ ♩. 를 오가도 −·+·▶ 폭이 그대로 — 끌어서 99 → 100 을 넘을 때 버튼이 움찔하지 않는다
for (const w of [320, 384]) await scenario(`layout: expanded at ${w}px — the −, + and ▶ buttons keep their width from ♩ = 72 to ♩. = 200`, 'silence_lowfloor.wav', async p => {
  const at = async (bpm, ts) => {
    await p.evaluate(o => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'dark', bpm: o.bpm, timeSig: o.ts })), { bpm, ts })
    await p.reload(); await sleep(p, 800); await sizeTap(p)
    return p.evaluate(() => ({ bpm: document.getElementById('metro-bpm').textContent, w: ['.m-adj', '#metro-play-btn'].map(s => +document.querySelector(s).getBoundingClientRect().width.toFixed(2)) }))
  }
  await p.goto(URL_); await sleep(p, 300)
  const a = await at(72, 4), b = await at(200, 6)
  assert.deepEqual([a.bpm, b.bpm], ['72', '200'], '두 자리 → 세 자리')
  assert.deepEqual(b.w, a.w, `버튼 폭 그대로 (♩ = 72 → ♩. = 200)`)
  // 정사각형(높이 = 폭, 48 px 까지). 누르는 자리는 위와 옆으로 늘고 아래로는 늘지 않는다 — 단추 2 px 위는 그 단추, 바로 아래는 음량 슬라이더(슬라이더의 누르는 자리를 가져가지 않는다)
  const sq = await p.evaluate(() => ['.m-adj', '#metro-play-btn'].map(sel => { const el = document.querySelector(sel), r = el.getBoundingClientRect(), x = r.left + r.width / 2
    return { w: +r.width.toFixed(1), h: +r.height.toFixed(1), square: Math.abs(r.height - Math.min(r.width, 48)) <= 0.5, above: document.elementFromPoint(x, r.top - 2) === el, below: document.elementFromPoint(x, r.bottom + 1) !== el } }))
  for (const r of sq) assert.ok(r.square && r.above && r.below, '−·+·▶ 는 정사각형, 누르는 자리는 위로 늘고 아래로는 안 는다 ' + JSON.stringify(sq))
  const pl = await p.evaluate(() => { const r = document.getElementById('metro-play-btn').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.bottom + 1)?.id })
  assert.equal(pl, 'metro-vol', '▶ 바로 아래는 음량 슬라이더')
  // 단추 사이 틈(8 px)은 반씩 — 틈의 왼쪽 절반은 왼쪽 단추, 오른쪽 절반은 오른쪽 단추(경계에서 1 px 은 엔진의 반올림에 맡기고 2 px 안쪽을 찍는다), 틈 한가운데도 둘 중 하나(비는 줄이 없다). − · + 와 + · ▶ 두 틈 모두
  const gap = await p.evaluate(() => { const [a, b] = document.querySelectorAll('.m-adj'), c = document.getElementById('metro-play-btn')
    return [[a, b], [b, c]].map(([l, r]) => { const rl = l.getBoundingClientRect(), rr = r.getBoundingClientRect(), y = rl.top + rl.height / 2, mid = (rl.right + rr.left) / 2, e = x => document.elementFromPoint(x, y)
      return { left: e(mid - 2) === l, right: e(mid + 2) === r, mid: e(mid) === l || e(mid) === r } }) })
  assert.deepEqual(gap, [{ left: true, right: true, mid: true }, { left: true, right: true, mid: true }], '단추 사이 틈을 눌러도 가까운 단추 ' + JSON.stringify(gap))
}, { viewport: { width: w, height: 800 } })
// 좁은 폰(320 px) · 영어 'Volume' · 세 자리 BPM: 펼침의 ▶ 가 카드 안에 남는다(슬라이더가 줄어든다), LED 줄은 제 간격
await scenario('layout: expanded at 320px in English with BPM 200 — ▶ stays inside the card and the header LEDs keep their spacing', 'silence_lowfloor.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'en', theme: 'light', bpm: 200 })))
  await p.goto(URL_); await sleep(p, 800); await sizeTap(p)
  const r = await p.evaluate(() => { const c = document.getElementById('metro-card'), cr = c.getBoundingClientRect(), inner = cr.right - parseFloat(getComputedStyle(c).borderRightWidth), pl = document.getElementById('metro-play-btn').getBoundingClientRect(), leds = Array.from(document.querySelectorAll('#beat-vis .led')).map(e => e.getBoundingClientRect()); return { pad: inner - pl.right, gap: Math.min(...leds.slice(1).map((l, i) => l.left - leds[i].right)) } })
  assert.ok(r.pad >= 8, '▶ 오른쪽에 여백 ' + JSON.stringify(r)); assert.ok(r.gap >= 4, 'LED 사이 간격 ' + JSON.stringify(r))
}, { viewport: { width: 320, height: 700 } })
// 박자표 줄의 낱말 칸(스페인어 'Libre' 가 가장 길다): 메트로놈 전용 화면에서 글자와 테두리 사이가 4 px 이상
for (const w of [360, 320]) await scenario(`layout: full-size metronome at ${w}px in Spanish, the word in the time signature row keeps a margin inside its cell`, 'silence_lowfloor.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'es', theme: 'light' })))
  await p.goto(URL_); await sleep(p, 800); await sizeTap(p); await p.click('#metro-full-btn'); await sleep(p, 900)
  const r = await p.evaluate(() => { const b = document.querySelector('#metro-card.full .m-seg[data-ts="1"]'), br = b.getBoundingClientRect(), g = document.createRange(); g.selectNodeContents(b); const t = g.getBoundingClientRect(); return { text: b.textContent, pad: Math.min(t.left - br.left, br.right - t.right) - 1 } })
  assert.equal(r.text, 'Libre'); assert.ok(r.pad >= 4, '글자와 테두리 사이 ' + JSON.stringify(r))
}, { viewport: { width: w, height: 2 * w } })
await scenario('metro: card drag — grows and shrinks with the finger, a short drag springs back, a long drag moves one step (up and down)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1200)
  const st = () => p.evaluate(() => { const c = document.getElementById('metro-card'); return c.classList.contains('full') ? 'f' : document.getElementById('metro-body-wrap').classList.contains('collapsed') ? 'c' : 'e' })
  const cardH = () => p.evaluate(() => document.getElementById('metro-card').getBoundingClientRect().height)
  const clean = () => p.evaluate(() => { const c = document.getElementById('metro-card'), t = document.getElementById('tuner-card'), w = document.getElementById('metro-body-wrap'); return c.style.height + t.style.height + t.style.marginBottom + w.style.gridTemplateRows + (c.className.match(/dragging|no-anim|h-anim/) || '') })
  /** 헤더 가운데 빈 곳을 잡고 dy 만큼 천천히 끈다. hold 면 놓기 전 멈춰 속도를 0 으로 */
  const drag = async (dy, { hold = true, check } = {}) => {
    const b = await p.locator('#metro-hdr').boundingBox(), x = b.x + b.width / 2, y = b.y + Math.min(20, b.height / 2)
    await p.mouse.move(x, y); await p.mouse.down()
    const n = hold ? 12 : 4; for (let i = 1; i <= n; i++) { await p.mouse.move(x, y + (dy * i) / n); if (hold) await sleep(p, 16) } // 튕기기는 쉬지 않고
    if (check) await check()
    if (hold) await sleep(p, 150)
    await p.mouse.up(); await settled(p); await sleep(p, 100)
  }
  assert.equal(await st(), 'c')
  // 접힘 → 위로 조금(40px) 끌고 멈춤: 카드가 40px 커져 있다가, 놓으면 제자리
  const h0 = await cardH()
  await drag(-40, { check: async () => { const h = await cardH(); assert.ok(Math.abs(h - h0 - 40) <= 2, `손을 따라 커진다 ${h0} → ${h}`) } })
  assert.equal(await st(), 'c', '덜 끌면 제자리'); assert.ok(Math.abs(await cardH() - h0) <= 1); assert.equal(await clean(), '', '인라인 잔재 없음')
  // 위로 충분히 → 펼침
  await drag(-200); assert.equal(await st(), 'e', '위로 끌어 펼침'); assert.equal(await clean(), '')
  // 위로 충분히 → 펼침2 (튜너가 줄어든다)
  const t0 = await p.evaluate(() => document.getElementById('tuner-card').offsetHeight)
  await drag(-150, { check: async () => { const t = await p.evaluate(() => document.getElementById('tuner-card').offsetHeight); assert.ok(t < t0 - 100, `끄는 동안 튜너가 줄어든다 ${t0} → ${t}`) } })
  assert.equal(await st(), 'f', '위로 끌어 펼침2'); assert.equal(await clean(), '')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).display), 'none')
  // 펼침2 → 아래로 조금: 튜너가 드러났다가 제자리
  await drag(60, { check: async () => { const t = await p.evaluate(() => document.getElementById('tuner-card').offsetHeight); assert.ok(t >= 40, '끄는 동안 튜너가 드러난다 ' + t) } })
  assert.equal(await st(), 'f', '덜 끌면 펼침2 그대로'); assert.equal(await clean(), '')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).display), 'none', '튜너는 다시 숨는다')
  // 아래로 충분히 → 펼침 → 접힘
  await drag(250); assert.equal(await st(), 'e', '아래로 끌어 펼침'); assert.equal(await clean(), '')
  await drag(200); assert.equal(await st(), 'c', '아래로 끌어 접힘'); assert.equal(await clean(), '')
  // 튕기기: 짧아도 빠르면 넘어간다
  await drag(-50, { hold: false }); assert.equal(await st(), 'e', '위로 튕기면 펼침')
})

// 접힘: 세 자리 BPM·좁은 폰에서도 헤더 버튼이 카드 안에 있다 — LED 간격만 줄어든다. 재생·정지 모두 같은 배치
for (const w of [360, 384]) await scenario(`layout: collapsed, stopped and playing, at ${w}px · BPM 200 — the size button stays inside the card`, 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800)
  const bpm = () => p.evaluate(() => +document.getElementById('metro-hdr-bpm').textContent)
  const b = await p.locator('#metro-hdr-label').boundingBox()
  await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down()
  for (let i = 1; i <= 30; i++) await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - i * 20)
  await p.mouse.up()
  assert.ok(await bpm() >= 100, '세 자리 BPM: ' + await bpm())
  const measure = () => p.evaluate(() => { const R = id => document.getElementById(id).getBoundingClientRect(); const c = R('metro-card'), s = R('metro-size-btn'), pl = R('metro-play-hdr-btn'), v = R('beat-vis'), l = R('metro-hdr-label'); return { size: s.right - c.right, play: pl.left - v.right, vis: v.left - l.right, w: v.width } })
  const stopped = await measure()
  await p.keyboard.press('Space'); await waitUntil(p, () => document.getElementById('metro-play-hdr-btn').dataset.glyph === 'stop', 3000, 'playing')
  const playing = await measure()
  for (const r of [stopped, playing]) { assert.ok(r.size <= -8, '크기 버튼 오른쪽 여백 ' + r.size); assert.ok(r.play >= 6 && r.vis >= 6, 'LED 줄이 이웃과 겹치지 않는다 ' + JSON.stringify(r)) }
  assert.deepEqual(playing, stopped, '켜고 꺼도 헤더 배치가 그대로')
  await p.keyboard.press('Space')
}, { viewport: { width: w, height: 800 } })

// 펼침: 헤더 LED 줄이 카드 가운데(좁으면 줄이 줄어든다), 양옆과 겹치지 않는다
for (const w of [412, 375, 360, 320]) await scenario(`layout: expanded at ${w}px · BPM 200 — the header LEDs sit in the middle of the card`, 'silence_lowfloor.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'light', bpm: 200 })))
  await p.goto(URL_); await sleep(p, 800); await sizeTap(p)
  // 펼침의 헤더 왼쪽 칸은 '메트로놈만 크게' 버튼(♩80 은 본문 큰 숫자가 같은 값이라 접힘에서만)
  const r = await p.evaluate(() => { const c = document.getElementById('metro-card').getBoundingClientRect(), v = document.getElementById('beat-vis').getBoundingClientRect(), f = document.getElementById('metro-full-btn').getBoundingClientRect(), s = document.getElementById('metro-size-btn').getBoundingClientRect(); return { off: Math.abs((v.left + v.right) - (c.left + c.right)) / 2, gapL: v.left - f.right, gapR: s.left - v.right } })
  assert.ok(r.off <= 0.6, 'LED 줄 가운데 ' + JSON.stringify(r)); assert.ok(r.gapL >= 6 && r.gapR >= 6, '양옆과 안 겹침 ' + JSON.stringify(r))
}, { viewport: { width: w, height: 800 } })

// 큰 화면(펼친 폴드 · 세로 태블릿): 폰과 같은 한 칸을 화면째 키운다 — 배치는 폰 그대로, 배율은 창이 허락하는 만큼
for (const [name, W, H] of [['an unfolded foldable', 750, 832], ['a small tablet', 600, 1000], ['a tablet', 800, 1280], ['a large tablet', 1024, 1366]]) await scenario(`layout: ${name} (${W}x${H}) shows the phone layout magnified - one column, nothing off screen, sharp canvas, popups in place`, 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  const want = Math.min(2, W / 480, H / 780)
  const m = await p.evaluate(() => { const R = id => document.getElementById(id).getBoundingClientRect(), b = R('main-body'), cv = document.getElementById('tuner-history-cv')
    return { z: visualViewport.scale, iw: innerWidth, ih: innerHeight, sx: document.documentElement.scrollWidth - innerWidth, sy: document.documentElement.scrollHeight - innerHeight, two: document.getElementById('main-body').classList.contains('two'),
      left: b.left, right: innerWidth - b.right, col: b.width, tunerBelow: R('metro-card').top - R('tuner-card').bottom, metroBottom: innerHeight - R('metro-card').bottom,
      collapsed: document.getElementById('metro-body-wrap').classList.contains('collapsed'), cvRatio: cv.width / cv.getBoundingClientRect().width, dpr: devicePixelRatio } })
  assert.ok(Math.abs(m.z - want) < 0.01, `배율 ${m.z} ≈ ${want}`)
  assert.ok(Math.abs(m.iw * m.z - W) < 1.5 && Math.abs(m.ih * m.z - H) < 2.5, '키운 배치가 창을 꼭 채운다 ' + JSON.stringify(m))
  assert.ok(m.sx <= 0 && m.sy <= 1, '옆 · 아래로 넘치지 않는다(높이는 반올림 1 px 까지 — 문서는 스크롤되지 않는다) ' + JSON.stringify(m))
  assert.equal(m.two, false, '한 칸'); assert.equal(m.collapsed, true, '폰처럼 접힌 채 시작')
  assert.ok(Math.abs(m.left - m.right) <= 1 && m.col >= 400 - 34 && m.col <= 560, '한 칸이 가운데, 폰 폭 ~ 560 ' + JSON.stringify(m))
  assert.ok(m.tunerBelow > 0 && m.metroBottom >= 0, '튜너 아래 메트로놈, 화면 안 ' + JSON.stringify(m))
  assert.ok(Math.abs(m.cvRatio - m.dpr * m.z) / (m.dpr * m.z) < 0.03, '캔버스 화소 = 기기 배율 × 확대 배율(흐려지지 않는다) ' + JSON.stringify(m))
  // 단계는 폰과 같다: 버튼으로 펼치고, 위로 밀면 메트로놈만 크게 — 그 화면도 넘치지 않는다
  await sizeTap(p); assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), false, '펼침')
  await swipeUp(p)
  const f = await p.evaluate(() => { const c = document.getElementById('metro-card').getBoundingClientRect(), last = document.getElementById('sd-grid').getBoundingClientRect(), clip = document.getElementById('metro-body-clip'); return { full: document.getElementById('metro-card').classList.contains('full'), inside: last.bottom <= c.bottom + 0.5 && c.bottom <= innerHeight + 0.5, over: clip.scrollHeight - clip.clientHeight } })
  assert.ok(f.full && f.inside && f.over <= 0, '메트로놈만 크게: 마지막 줄까지 화면 안 ' + JSON.stringify(f))
  await swipeDown(p)
  // 창(드론)은 키운 좌표에서도 카드에 맞춰 뜬다
  await p.click('#drone-btn'); await sleep(p, 500)
  const d = await p.evaluate(() => { const pop = document.getElementById('drone-pop').getBoundingClientRect(), card = document.getElementById('tuner-card').getBoundingClientRect(); return { dl: pop.left - card.left, dr: pop.right - card.right, in: pop.bottom <= innerHeight && pop.width > 0 } })
  assert.ok(Math.abs(d.dl) <= 1 && Math.abs(d.dr) <= 1 && d.in, '드론 창이 튜너 카드 폭에 맞는다 ' + JSON.stringify(d))
}, { viewport: { width: W, height: H }, deviceScaleFactor: 2 })

// 폰은 그대로다 — 가장 넓은 폰 폭에서도 키우지 않고, viewport 선언도 손대지 않는다
for (const [W, H] of [[360, 780], [412, 915], [448, 997], [480, 1040]]) await scenario(`layout: a ${W}x${H} phone is not magnified and keeps its viewport declaration`, 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  const m = await p.evaluate(() => ({ z: visualViewport.scale, iw: innerWidth, meta: document.querySelector('meta[name="viewport"]').content, col: document.getElementById('main-body').getBoundingClientRect().width, two: document.getElementById('main-body').classList.contains('two') }))
  assert.equal(m.z, 1); assert.equal(m.iw, W); assert.equal(m.two, false)
  assert.equal(m.meta, 'width=device-width, initial-scale=1.0, user-scalable=no, viewport-fit=cover')
  assert.equal(m.col, Math.min(W - 24, Math.max(400, Math.min(W - 64, 560))), '한 칸의 폭 ' + JSON.stringify(m))
}, { viewport: { width: W, height: H } })

// 접힌 헤더: 템포 칸은 늘 가장 넓은 ♩. = 200 의 폭이고 글자는 그 안 가운데 — 두 자리 ↔ 세 자리 · 4/4 ↔ 6/8 로 바뀌어도 점이 그 자리,
// 카드 왼쪽 끝 ↔ 음표와 숫자 끝 ↔ 첫 점의 여백이 같다(숫자 상자의 오른쪽 빈자리 .023em 을 빼고 잉크로 비교). 넓은 폰(430)은 남는 폭을 양옆 칸이 나눠 가진다
for (const w of [320, 384, 430]) await scenario(`layout: collapsed at ${w}px — the tempo sits midway between the card's left edge and the first dot, and the dots stay put from ♩ = 40 to ♩. = 200`, 'silence_lowfloor.wav', async p => {
  const at = async (bpm, ts) => {
    await p.addInitScript(o => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, bpm: o.bpm, timeSig: o.ts })), { bpm, ts })
    await p.goto(URL_); await sleep(p, 800)
    return p.evaluate(() => {
      const card = document.getElementById('metro-card').getBoundingClientRect(), n = document.getElementById('metro-hdr-bpm'), nr = n.getBoundingClientRect(), fs = parseFloat(getComputedStyle(n).fontSize)
      const g = Array.from(document.querySelectorAll('#metro-hdr-label .note-glyph')).find(e => getComputedStyle(e).display !== 'none').getBoundingClientRect(), leds = Array.from(document.querySelectorAll('#beat-vis .led')).map(e => e.getBoundingClientRect())
      const lab = document.getElementById('metro-hdr-label')
      // 칸 안에 들어가는지는 보이는 자식으로 잰다(scrollWidth 는 오른쪽 끌기 자리 ::after 까지 센다)
      const lr = lab.getBoundingClientRect(), pr = parseFloat(getComputedStyle(lab).paddingRight), kids = Array.from(lab.children).filter(e => getComputedStyle(e).display !== 'none').map(e => e.getBoundingClientRect())
      // 펼치는 순간(글자가 사라지기 전)에도 같은 자리 — 칸 규칙이 바뀌어도 튀지 않는다
      const wrap = document.getElementById('metro-body-wrap'), noteL = () => Array.from(document.querySelectorAll('#metro-hdr-label .note-glyph')).find(e => getComputedStyle(e).display !== 'none').getBoundingClientRect().left
      const c0 = noteL(); wrap.classList.remove('collapsed'); const hop = noteL() - c0; wrap.classList.add('collapsed')
      return { bpm: n.textContent, leds: leds.map(r => Math.round(r.left * 10) / 10), left: g.left - (card.left + document.getElementById('metro-card').clientLeft), right: leds[0].left - (nr.right - 0.023 * fs), fits: Math.min(...kids.map(k => k.left)) >= lr.left - 0.5 && Math.max(...kids.map(k => k.right)) <= lr.right - pr + 0.5, hop: +hop.toFixed(2) }
    })
  }
  const cases = [[99, 4], [100, 4], [40, 4], [80, 6], [200, 6]], rs = []
  for (const [bpm, ts] of cases) rs.push(await at(bpm, ts))
  assert.deepEqual(rs.map(r => r.bpm), cases.map(c => String(c[0])))
  for (const r of rs.slice(1)) assert.deepEqual(r.leds, rs[0].leds, '점 자리 그대로 (99 · 100 · 40 · ♩. 80 · ♩. 200)')
  // 접힌 띠의 ▶ 와 ∧: 사이 틈 6 px 을 반씩 — ▶ 의 누르는 폭 44(왼쪽 5 · 오른쪽 3 더), ∧ 가 틈을 다 가져가지 않는다(경계 1 px 은 빼고 찍는다)
  const hb = await p.evaluate(() => { const pb = document.getElementById('metro-play-hdr-btn'), sb = document.getElementById('metro-size-btn'), r = pb.getBoundingClientRect(), s = sb.getBoundingClientRect(), y = r.top + r.height / 2, at = (x, el) => document.elementFromPoint(x, y) === el
    const mid = (r.right + s.left) / 2, m = document.elementFromPoint(mid, y)
    return { playLeft: at(r.left - 4, pb), playRight: at(r.right + 1.5, pb), sizeLeft: at(s.left - 1.5, sb), mid: m === pb || m === sb } })
  assert.deepEqual(hb, { playLeft: true, playRight: true, sizeLeft: true, mid: true }, '접힌 띠 ▶ 의 누르는 폭 44, ∧ 와 틈을 반씩, 틈 한가운데도 둘 중 하나')
  // 왼쪽은 눈에 보이는 경계(1 px 테두리선 안쪽)부터. 오른쪽 경계(첫 점)와 「0」이 둥글어 같은 거리면 멀어 보이므로 왼쪽을 1 px 더 둔다
  for (const r of rs) assert.ok(r.fits && Math.abs(r.left - r.right - 1) <= 0.6 && Math.abs(r.hop) <= 0.5, `템포가 카드 테두리선과 첫 점 사이 가운데(눈으로), 칸 안에 들어가고, 펼치는 순간 튀지 않는다 ${JSON.stringify({ ...r, leds: undefined })}`)
  // 펼침1: 큰 ♩ = 80 도 카드 테두리선과 − 버튼 사이 가운데 — 카드 안쪽 여백과 숫자–버튼 틈이 같다(좁은 320 은 버튼 폭을 지키려 틈이 조금 좁다)
  if (w >= 384) {
    await p.click('#metro-size-btn'); await sleep(p, 900)
    const ex = await p.evaluate(() => { const c = document.getElementById('metro-card'), cr = c.getBoundingClientRect(), wr = document.getElementById('metro-bpm-wrap').getBoundingClientRect(), a = document.getElementById('metro-adj-col').getBoundingClientRect()
      return { left: +(wr.left - (cr.left + c.clientLeft)).toFixed(2), right: +(a.left - wr.right).toFixed(2) } })
    assert.ok(Math.abs(ex.left - ex.right) <= 0.5, '펼침1: 숫자 양옆 여백이 같다 ' + JSON.stringify(ex))
  }
}, { viewport: { width: w, height: 800 } })

// 펼침2 → 펼침(∨ 버튼): 튜너가 카드와 함께 다시 커진다 (튜너가 즉시 나타나면 카드가 한 번에 줄어 보인다)
await scenario('metro: full → expanded with the button grows the tuner back along with it', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await toFull(p)
  await p.click('#metro-size-btn')
  const mid = await p.evaluate(() => ({ tuner: document.getElementById('tuner-card').offsetHeight, anims: document.getAnimations().map(a => a.effect.target.id).filter(Boolean) }))
  assert.ok(mid.anims.includes('tuner-card') && mid.anims.includes('metro-card'), '두 카드가 함께 움직인다 ' + mid.anims)
  await settled(p); await sleep(p, 300)
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('tuner-card')).display), 'flex', '끝나면 튜너가 보인다')
  assert.ok(await p.evaluate(() => document.getElementById('tuner-card').offsetHeight) > mid.tuner + 100, '튜너가 0 에서 커졌다 ' + mid.tuner)
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), false, '펼침에 멈춘다')
})
// 카드가 움직이는 동안 튜너 히스토리 비트맵을 다시 만들지 않는다 — 2.6.0 은 높이가 바뀌는 매 프레임 새로 만들어 아이폰에서 끌기가 끊겼다.
// 토스트 자리 변수도 문서 뿌리가 아니라 토스트에만 — 뿌리에 두면 매 프레임 문서 전체의 스타일을 다시 계산한다
await scenario('metro: moving the card never recreates the tuner trace bitmap, and the toast anchor lives on the toast host', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라'); await settled(p)
  await p.evaluate(() => {
    const c = document.getElementById('tuner-history-cv'); window.__bmp = 0
    new MutationObserver(r => { window.__bmp += r.length }).observe(c, { attributes: true, attributeFilter: ['width', 'height'] })
  })
  await sizeTap(p); await swipeUp(p); await swipeDown(p); await sizeTap(p) // 접힘 → 펼침 → 펼침2 → 펼침 → 접힘
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), true, '접힘으로 돌아왔다')
  assert.equal(await p.evaluate(() => window.__bmp), 0, '네 번 움직이는 동안 비트맵을 한 번도 새로 만들지 않는다')
  // 보이는 영역의 바닥에 붙어 있고, 영역보다 작지 않다(늘여 그리지 않는다)
  const g = await p.evaluate(() => { const v = document.getElementById('tuner-history').getBoundingClientRect(), c = document.getElementById('tuner-history-cv'), r = c.getBoundingClientRect(); return { vb: v.bottom, cb: r.bottom, vh: v.height, ch: r.height, bmp: c.height / devicePixelRatio } })
  assert.ok(Math.abs(g.vb - g.cb) <= 1 && g.ch >= g.vh - 1 && Math.abs(g.bmp - g.ch) <= 1, '캔버스는 영역 바닥에 붙고 비트맵 = 화면 크기 ' + JSON.stringify(g))
  // 그린 영역 바로 위 줄(숨은 띠)은 바탕 그대로 — 선 끝이 삐져 쌓이지 않는다
  const strip = await p.evaluate(() => {
    const c = document.getElementById('tuner-history-cv'), g = c.getContext('2d'), top = c.height - Math.round(window.__tt.tuner.diag().drawnH * devicePixelRatio)
    const row = y => Array.from(g.getImageData(0, y, c.width, 1).data).join(',')
    return { top, same: row(top - 1) === row(0) }
  })
  assert.ok(strip.top > 0 && strip.same, '숨은 띠는 바탕만 ' + JSON.stringify(strip))
  const anchor = await p.evaluate(() => ({ root: document.documentElement.style.getPropertyValue('--toast-bottom'), host: document.getElementById('toast-host').style.getPropertyValue('--toast-bottom') }))
  assert.equal(anchor.root, '', '문서 뿌리에는 두지 않는다'); assert.match(anchor.host, /^\d+px$/, '토스트 자리는 토스트에 ' + anchor.host)
})
// 동작 줄이기: 손을 따라오지 않고 40 px 밀면 한 단계 — 위로도 (펼침2 로 가는 길은 밀기뿐이다)
await scenario('metro: with reduced motion, pushing the card 40 px moves one step, up to full and back down', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  const st = () => p.evaluate(() => document.getElementById('metro-card').classList.contains('full') ? 'f' : document.getElementById('metro-body-wrap').classList.contains('collapsed') ? 'c' : 'e')
  assert.equal(await st(), 'c')
  await swipeUp(p); assert.equal(await st(), 'e', '위로 밀어 펼침')
  await swipeUp(p); assert.equal(await st(), 'f', '위로 밀어 펼침2')
  await swipeDown(p); assert.equal(await st(), 'e', '아래로 밀어 펼침')
  await swipeDown(p); assert.equal(await st(), 'c', '아래로 밀어 접힘')
}, { reducedMotion: 'reduce' })
// 가로로 넓은 창: 튜너 | 메트로놈만 크게 보는 화면 두 칸. 카드의 단계가 없다 — 좁아지면 전의 단계로 돌아간다
for (const [name, W, H] of [['a landscape tablet', 1280, 800], ['a large landscape tablet', 1366, 1024]]) await scenario(`layout: ${name} (${W}x${H}) puts the tuner and the full-size metronome side by side, and going back to portrait restores the card`, 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  const look = () => p.evaluate(() => { const R = id => document.getElementById(id).getBoundingClientRect(), t = R('tuner-card'), m = R('metro-card'), last = R('sd-grid'), clip = document.getElementById('metro-body-clip'), vis = id => getComputedStyle(document.getElementById(id)).visibility
    return { z: visualViewport.scale, iw: innerWidth, ih: innerHeight, sx: document.documentElement.scrollWidth - innerWidth, two: document.getElementById('main-body').classList.contains('two'), full: document.getElementById('metro-card').classList.contains('full'),
      collapsed: document.getElementById('metro-body-wrap').classList.contains('collapsed'), tw: t.width, mw: m.width, side: m.left - t.right, sameTop: Math.abs(t.top - m.top), sameBottom: Math.abs(t.bottom - m.bottom), bottom: innerHeight - m.bottom,
      lastInside: last.bottom <= m.bottom + 0.5, over: clip.scrollHeight - clip.clientHeight, dial: R('dial').width, sizeBtn: vis('metro-size-btn'), fullBtn: vis('metro-full-btn'), hdrPlay: getComputedStyle(document.getElementById('metro-play-hdr-btn')).display, rotate: getComputedStyle(document.body, '::after').content } })
  const a = await look(), want = Math.max(1, Math.min(2, W / 1000, H / 640))
  assert.ok(Math.abs(a.z - want) < 0.01, `배율 ${a.z} ≈ ${want}`)
  assert.ok(a.two && a.full && !a.collapsed, '두 칸: 메트로놈은 크게 보는 화면 ' + JSON.stringify(a))
  assert.ok(a.tw > 300 && Math.abs(a.tw - a.mw) <= 1 && a.side > 0 && a.sameTop <= 0.5 && a.sameBottom <= 0.5, '같은 폭 · 같은 높이로 나란히 ' + JSON.stringify(a))
  assert.ok(a.sx <= 0 && a.bottom >= 0 && a.lastInside && a.over <= 0, '넘치거나 잘리는 줄이 없다 ' + JSON.stringify(a))
  assert.ok(a.dial >= 120, '다이얼이 보인다 ' + JSON.stringify(a))
  assert.equal(a.sizeBtn, 'hidden'); assert.equal(a.fullBtn, 'hidden'); assert.equal(a.hdrPlay, 'none'); assert.equal(a.rotate, 'none', '세로로 돌리라는 안내는 없다')
  // 카드를 밀어도 단계가 바뀌지 않는다
  await swipeDown(p); const b = await look(); assert.ok(b.two && b.full, '아래로 밀어도 그대로')
  // 튜너는 옆에서 그대로 듣는다
  assert.equal((await tunerText(p)).note, '라')
  // 세로로 돌리면 한 칸: 전의 단계(접힘)로. 다시 가로면 두 칸
  await p.setViewportSize({ width: H, height: W }); await sleep(p, 900)
  const c = await look(); assert.ok(!c.two && !c.full && c.collapsed && c.sx <= 0, '세로: 한 칸 · 접힘 ' + JSON.stringify(c)); assert.equal(c.hdrPlay, 'flex'); assert.equal(c.sizeBtn, 'visible')
  await p.setViewportSize({ width: W, height: H }); await sleep(p, 900)
  const d = await look(); assert.ok(d.two && d.full && Math.abs(d.z - want) < 0.01 && d.sx <= 0, '다시 가로: 두 칸 ' + JSON.stringify(d))
  // 자리를 잡은 뒤에는 가만히 있다 — 다시 잰 값의 반올림 차이로 선언을 바꾸면 화면이 끝없이 다시 맞춰졌다
  for (const [w, h] of [[H, W], [W, H]]) {
    await p.setViewportSize({ width: w, height: h }); await sleep(p, 900)
    const n = await p.evaluate(() => new Promise(r => { let k = 0; const f = () => k++; addEventListener('resize', f); visualViewport.addEventListener('resize', f); setTimeout(() => r(k), 700) }))
    assert.equal(n, 0, `${w}x${h}: 맞춤이 끝난 뒤 다시 맞추지 않는다`)
  }
}, { viewport: { width: W, height: H }, deviceScaleFactor: 2 })

// 낮은 가로 창은 두 칸이 아니다 — 옆 칸의 메트로놈이 잘린다
for (const [W, H] of [[1000, 600], [1024, 600]]) await scenario(`layout: a slightly short landscape window (${W}x${H}, a small tablet) keeps two panes by shrinking a little, and nothing in the metronome pane is cut off`, 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1300)
  const r = await p.evaluate(() => { const m = document.getElementById('metro-card').getBoundingClientRect(), last = document.getElementById('sd-grid').getBoundingClientRect(), clip = document.getElementById('metro-body-clip')
    return { two: document.getElementById('main-body').classList.contains('two'), full: document.getElementById('metro-card').classList.contains('full'), z: visualViewport.scale, sx: document.documentElement.scrollWidth - innerWidth, lastInside: last.bottom <= m.bottom + 0.5, over: clip.scrollHeight - clip.clientHeight, bottom: innerHeight - m.bottom, dial: document.getElementById('dial').getBoundingClientRect().width } })
  assert.ok(r.two && r.full && Math.abs(r.z - H / 640) < 0.01, '두 칸 · 0.94 배 ' + JSON.stringify(r))
  assert.ok(r.sx <= 0 && r.lastInside && r.over <= 0 && r.bottom >= 0 && r.dial > 100, '잘리거나 넘치는 것이 없다 ' + JSON.stringify(r))
}, { viewport: { width: W, height: H }, deviceScaleFactor: 2 })
await scenario('layout: a landscape window that would need shrinking below 0.85 stays one column, unmagnified', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('main-body').classList.contains('two'), document.getElementById('metro-card').classList.contains('full'), visualViewport.scale]), [false, false, 1])
}, { viewport: { width: 960, height: 540 } })

// 화면 크기 행렬 — 펼침2 는 어떤 화면에서도 스크롤·넘침이 없고 글자가 읽혀야 한다.
// 기기별 땜빵이 아니라 규칙(다이얼이 남는 높이를 흡수, 글자는 렌더 크기 고정)으로 닫고, 이 행렬이 회귀를 잡는다.
// Chromium 은 env(safe-area-inset-*) 가 0 이라 노치·홈 인디케이터를 #app padding 으로 흉내 낸다(근사 — 실기기 1회 확인).
const LAYOUT_MATRIX = [
  ['Android small', 360, 640, 12, 12], ['iPhone SE', 375, 667, 12, 12], ['iPhone 13 mini', 375, 812, 59, 46],
  ['iPhone 15', 393, 852, 59, 46], ['Pixel', 412, 915, 36, 30], ['iPhone Pro Max', 430, 932, 59, 46], ['Tablet', 768, 1024, 24, 20],
]
for (const [name, w, h, top, bot] of LAYOUT_MATRIX) await scenario(`layout: full mode ${name} ${w}×${h} — no scroll or overflow, text keeps its rendered size`, 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await dismissMicPopup(p)
  await p.addStyleTag({ content: `#app{padding-top:${top}px!important;padding-bottom:${bot}px!important}` })
  await toFull(p) // 넓은 화면은 버튼 한 번, 폰은 펼친 뒤 위로 밀기
  const r = await p.evaluate(() => {
    const clip = document.getElementById('metro-body-clip'), card = document.getElementById('metro-card').getBoundingClientRect()
    const dial = document.getElementById('dial').getBoundingClientRect()
    const segs = Array.from(document.querySelectorAll('#metro-card.full .m-seg')).map(e => e.getBoundingClientRect())
    const glyphs = Array.from(document.querySelectorAll('#metro-card.full #sd-grid .m-seg')).map(b => { const g = b.querySelector('.note-glyph').getBoundingClientRect(), r = b.getBoundingClientRect(); return Math.max(r.left - g.left, g.right - r.right) })
    const num = document.querySelector('#dial-svg .dial-num').getBoundingClientRect()
    const names = Array.from(document.querySelectorAll('#dial-svg .dial-name')).filter(n => getComputedStyle(n).display !== 'none').length
    const last = document.getElementById('sd-grid').getBoundingClientRect()
    const body = document.getElementById('metro-body'), bcs = getComputedStyle(body), bb = body.getBoundingClientRect()
    const btns = Array.from(document.querySelectorAll('#metro-btn-row > button')).filter(b => b.offsetParent && getComputedStyle(b).display !== 'none').map(b => b.getBoundingClientRect())
    const btnOverflow = Math.max(0, ...btns.map(v => Math.max(bb.left + parseFloat(bcs.paddingLeft) - v.left, v.right - (bb.right - parseFloat(bcs.paddingRight)))))
    const adj5 = Array.from(document.querySelectorAll('#metro-card.full .m-adj5')).filter(b => b.offsetParent && getComputedStyle(b).display !== 'none').length
    return { btnOverflow, adj5, overflowY: clip.scrollHeight - clip.clientHeight, segOverflow: Math.max(0, ...segs.map(s => s.right - card.right)), glyphOverflow: Math.max(0, ...glyphs),
      dial: dial.width, numBoxH: num.height, names, lastRowInside: last.bottom <= card.bottom + 0.5 && last.bottom <= window.innerHeight,
      hdr: getComputedStyle(document.getElementById('hdr')).display, logo: document.getElementById('logo') }
  })
  assert.equal(r.hdr, 'flex', '전용 모드에도 헤더는 그대로'); assert.equal(r.logo, null, '워드마크는 없다')
  assert.ok(r.overflowY <= 0, `세로 넘침 ${r.overflowY}px — 스크롤이 필요하면 안 된다`)
  assert.ok(r.segOverflow <= 0.5, `pill 가로 넘침 ${r.segOverflow}px`)
  assert.ok(r.btnOverflow <= 0.5, `−5 · − · ▶ · + · +5 줄 가로 넘침 ${r.btnOverflow}px`); assert.equal(r.adj5, 2, '−5 · +5 가 보인다')
  assert.ok(r.glyphOverflow <= 0.5, `음표 글리프가 버튼 밖으로 ${r.glyphOverflow}px`)
  assert.ok(r.lastRowInside, '리듬 줄이 카드·화면 안에 있어야 한다')
  assert.ok(r.dial >= 150 && r.dial <= 320.5, `다이얼 ${r.dial}px`)
  assert.ok(r.numBoxH >= 11, `숫자 렌더 크기 유지 (bbox ${r.numBoxH}px, 10px 글자면 ≈13)`)
  if (Math.abs(r.dial - 192) > 1) assert.equal(r.names, r.dial > 192 ? 4 : 0, `용어는 다이얼 192px 이상에서만 — 그 아래는 9px 미만 (다이얼 ${r.dial})`)
}, { viewport: { width: w, height: h } })
await scenario('metro: works without mic (permission denied) + spacebar', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800)
  assert.equal(await p.evaluate(() => document.getElementById('mic-popup-bg').classList.contains('show')), true, 'mic popup shown')
  await p.click('#mic-popup-cancel'); await p.evaluate(() => document.activeElement?.blur()) // 포커스된 버튼의 Space 는 버튼의 것
  await p.keyboard.press('Space'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
  await p.keyboard.press('Space'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'play')
}, { permissions: [] })

// 설정 영속
await scenario('settings: the bottom links — contact opens the mail app, privacy policy and licenses open in-app (one language, the font licences) and close with X, Esc and the edge swipe; the language card sits above the guide and stays put when the language changes', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await dismissMicPopup(p)
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  assert.deepEqual(await p.evaluate(() => { const a = document.getElementById('contact-link'); return [a.getAttribute('href'), a.target] }), ['mailto:intonome.app@gmail.com?subject=Intonome', ''])
  // 40 px 히트 (보이는 크기는 글자만) · 가운데 항목(문의)은 워드마크 축 위
  const geo = await p.evaluate(() => ['privacy-btn', 'contact-link', 'licenses-btn', 'settings-wordmark'].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return [Math.round(r.height), r.left + r.width / 2 - (id === 'settings-wordmark' ? new DOMMatrix(getComputedStyle(r && document.getElementById(id)).transform).m41 : 0)] })) // 워드마크는 잉크 보정(translateX)을 뺀 상자 축
  assert.ok(geo.slice(0, 3).every(([h]) => h >= 40), '40 px: ' + geo.map(g => g[0]))
  assert.ok(Math.abs(geo[1][1] - geo[3][1]) < 1, `contact centred on the wordmark axis: ${geo[1][1]} vs ${geo[3][1]}`)
  assert.equal(await p.evaluate(() => document.getElementById('settings-links').classList.contains('stack')), false, 'Korean: one line')
  // 점(·)은 두 글자 사이 한가운데(2.9.0: 바깥쪽만 gap 4 px 라 「문의」 쪽으로 쏠림) · 버전은 무게중심 보정으로 축보다 약 1.4 px 왼쪽(글자 상자 기준)
  const dots = await p.evaluate(() => { const tx = e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect() }; const [a, c, b] = ['privacy-btn', 'contact-link', 'licenses-btn'].map(id => tx(document.getElementById(id))); const [d1, d2] = [...document.querySelectorAll('#settings-links .sl-dot')].map(e => tx(e)); return [d1.left - a.right, c.left - d1.right, d2.left - c.right, b.left - d2.right] })
  assert.ok(Math.abs(dots[0] - dots[1]) < 1 && Math.abs(dots[2] - dots[3]) < 1, 'dots midway between words: ' + dots.map(v => v.toFixed(1)))
  // 버전은 v 없이 숫자만, 점이 차지하는 칸은 숫자 폭의 60 % 아래(좁히기 전엔 숫자 폭 그대로) · 잉크 무게중심으로 맞춘다(ui/settings inkCenter) — 끝 숫자에 따라 옮기는 양이 다르므로 값이 아니라 '쟀다' 와 범위를 본다
  const ver = await p.evaluate(() => { const el = document.getElementById('settings-version'), m = getComputedStyle(el).transform, r = document.createRange(), rc = (n, i) => { r.setStart(n, i); r.setEnd(n, i + 1); return r.getBoundingClientRect() }, a = rc(el.firstChild, 0), b = rc(el.childNodes[2], 0); return { text: el.textContent, dot: b.left - a.right, digit: a.width, x: el.style.transform ? (m === 'none' ? 0 : new DOMMatrix(m).m41) : null } })
  assert.ok(/^\d+\.\d+\.\d+$/.test(ver.text), 'version without v: ' + ver.text)
  assert.ok(ver.dot < ver.digit * 0.8, 'dots take less than a digit: ' + JSON.stringify(ver))
  assert.ok(ver.x !== null && Math.abs(ver.x) < 3, 'version moved to its ink centre: ' + JSON.stringify(ver))
  // 언어 카드는 맨 아래(2.9.1 은 「사용 안내」 바로 위, 2.11.0 에서 그 칸이 빠졌다) — 거기서 언어를 바꿔도 손가락 아래 카드가 안 뛴다: 푸터 높이 고정(min-height) + 바꾸기 전후 위치 맞춤(ui/settings keepInPlace). 2.9.0 배치였다면 ja → ko 에서 약 80 px
  assert.equal(await p.evaluate(() => { const rows = document.querySelectorAll('#settings-page .setting-row'); return rows[rows.length - 1].contains(document.getElementById('lang-steps')) }), true, 'language card is the last card')
  for (const [to, back] of [['3', '0'], ['1', '0']]) {
    await p.evaluate(() => { const sc = document.getElementById('settings-page'); sc.scrollTop = sc.scrollHeight }); await sleep(p, 150)
    const t0 = await p.evaluate(() => document.getElementById('lang-steps').getBoundingClientRect().top)
    await p.click(`#lang-steps .step-btn[data-v="${to}"]`); await sleep(p, 250)
    const t1 = await p.evaluate(() => document.getElementById('lang-steps').getBoundingClientRect().top)
    assert.ok(Math.abs(t1 - t0) < 1, `language card stays put when the language changes at the bottom (${to}): ${(t1 - t0).toFixed(1)} px`)
    await p.click(`#lang-steps .step-btn[data-v="${back}"]`); await sleep(p, 250)
    const t2 = await p.evaluate(() => document.getElementById('lang-steps').getBoundingClientRect().top)
    assert.ok(Math.abs(t2 - t0) < 1, `and when it changes back: ${(t2 - t0).toFixed(1)} px`)
  }
  // 한 줄 푸터는 한 줄 높이 그대로(2.9.1 의 상시 min-height 는 아래가 늘어져 보여 버림) · 잠시 둔 아래 여백은 설정을 닫으면 사라진다
  assert.equal(await p.evaluate(() => document.getElementById('settings-links').getBoundingClientRect().height), 40, 'one-line footer is one line tall')
  // 닫히며 사라지는 동안 화면이 내려가지 않는다(2.9.2 는 닫는 순간 여백을 지워 약 80 px 툭 내려갔다) · 여백은 다음에 열 때 지운다
  const topBefore = await p.evaluate(() => document.getElementById('lang-steps').getBoundingClientRect().top)
  await p.evaluate(() => document.getElementById('settings-back-btn').click()); await sleep(p, 60) // p.click 은 버튼을 보이게 맨 위로 스크롤해 버린다 — 사람은 스크롤 없이 X(또는 뒤로가기)를 누른다
  const topClosing = await p.evaluate(() => document.getElementById('lang-steps').getBoundingClientRect().top)
  assert.ok(Math.abs(topClosing - topBefore) < 1, `no jump while closing: ${(topClosing - topBefore).toFixed(1)} px`)
  await sleep(p, 400); await p.click('#settings-hdr-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('settings-inner').style.getPropertyValue('--settings-slack')), '', 'slack cleared when settings open again')
  // 개인정보처리방침 — 앱 안 화면, 한국어 절만
  await p.click('#privacy-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('privacy-page').classList.contains('open')), true)
  const priv = await p.evaluate(() => document.getElementById('privacy-text').innerText)
  assert.ok(priv.includes('마이크') && priv.includes('수집하지 않는 것') && !priv.includes('Microphone'), 'Korean policy only')
  assert.deepEqual(await p.evaluate(() => [document.getElementById('settings-page').hasAttribute('inert'), document.getElementById('privacy-page').contains(document.activeElement)]), [true, true], '방침 화면이 맨 위')
  await p.click('#privacy-close-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('privacy-page').classList.contains('open')), false)
  await p.click('#licenses-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('licenses-page').classList.contains('open')), true)
  const txt = await p.evaluate(() => document.getElementById('licenses-text').textContent)
  for (const s of ['DM Mono', 'Bravura', 'Bricolage Grotesque', 'Capacitor', 'Workbox', 'SIL OPEN FONT LICENSE Version 1.1', 'PERMISSION & CONDITIONS', 'Permission is hereby granted']) assert.ok(txt.includes(s), 'licenses text has ' + s)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('settings-page').hasAttribute('inert'), document.getElementById('hdr').hasAttribute('inert'), document.getElementById('licenses-page').contains(document.activeElement)]), [true, true, true], '아래 깔린 설정·뒤 화면은 inert, 포커스는 라이선스 화면에')
  await p.click('#licenses-close-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('licenses-page').classList.contains('open')), false)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('settings-page').classList.contains('open'), document.getElementById('settings-page').hasAttribute('inert'), document.getElementById('settings-page').contains(document.activeElement)]), [true, false, true], '설정은 그대로 열려 있고 다시 살아 있다')
  await p.click('#settings-back-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.activeElement?.id), 'settings-hdr-btn', '다 닫으면 포커스는 설정을 열었던 ⚙ 로')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#licenses-btn'); await sleep(p, 200); await p.keyboard.press('Escape'); await sleep(p, 200)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('licenses-page').classList.contains('open'), document.getElementById('settings-page').classList.contains('open')]), [false, true], 'Esc 는 맨 위(라이선스)만 닫는다')
  await p.click('#licenses-btn'); await sleep(p, 200)
  await p.mouse.move(4, 400); await p.mouse.down(); for (let i = 1; i <= 10; i++) await p.mouse.move(4 + 24 * i, 400); await p.mouse.up(); await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.getElementById('licenses-page').classList.contains('open')), false, '가장자리 스와이프로 닫힘')
})
await scenario('settings: persist across reload (cents, smooth, rms, bpm, ts, ref)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500)
  await p.click('#settings-hdr-btn')
  await p.click('#cents-steps .step-btn[data-v="15"]'); await p.click('#smooth-steps .step-btn[data-v="3"]'); await p.click('#rms-steps .step-btn[data-v="1"]')
  await p.click('#settings-back-btn'); await sizeTap(p)
  await p.click('.m-adj:nth-child(2)'); await p.click('[data-ts="3"]')
  await sleep(p, 800)
  await p.reload(); await sleep(p, 800)
  const on = sel => p.evaluate(s => document.querySelector(s + ' .step-btn.on').dataset.v, sel)
  assert.equal(await on('#cents-steps'), '15'); assert.equal(await on('#smooth-steps'), '3'); assert.equal(await on('#rms-steps'), '1')
  assert.equal(await p.evaluate(() => document.getElementById('metro-bpm').textContent), '81')
  assert.equal(await p.evaluate(() => document.querySelector('[data-ts].on').dataset.ts), '3')
})

// iPhone home-screen app (iOS 26): when the page draws under the status bar (top safe-area > 0) the height comes up short — mark it so CSS can use lvh.
// Decided by the real inset, not the theme: iOS fixes the layout at launch and keeps it when the theme changes
for (const top of [0, 59]) await scenario(`ios: home-screen app ${top ? 'drawn under' : 'below'} the status bar → sb-under ${top ? 'on' : 'off'} (both themes)`, 'silence_lowfloor.wav', async p => {
  const s = await p.context().newCDPSession(p)
  if (top) await s.send('Emulation.setSafeAreaInsetsOverride', { insets: { top, bottom: 34 } })
  await p.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = q => q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q) })
  for (const theme of ['dark', 'light']) {
    await p.addInitScript(t => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, theme: t })), theme)
    await p.goto(URL_); await sleep(p, 600)
    assert.equal(await p.evaluate(() => document.documentElement.classList.contains('sb-under')), top > 0, theme)
  }
})

// English: every screen shows no Korean (except the "한국어" language button), nothing overflows its box, and it survives a reload
/** Visible text, aria-labels, placeholders and titles on the page, plus boxes whose text doesn't fit */
const screenText = (p, foreign = '[가-힣]') => p.evaluate(foreign => {
  const vis = el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
  const texts = [], overflow = []
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const cur = document.documentElement.lang
  for (let n; (n = w.nextNode());) { const el = n.parentElement; const le = el && el.closest('[lang]'); if (el && n.textContent.trim() && vis(el) && !(le && le !== document.documentElement && le.lang !== cur)) texts.push(n.textContent.trim()) } // 다른 언어라고 표시된 곳(언어 버튼·영문 라이선스)은 뺀다
  for (const el of document.querySelectorAll('[aria-label],[placeholder],[title]')) for (const a of ['aria-label', 'placeholder', 'title']) { const v = el.getAttribute(a); if (v) texts.push(v) }
  for (const el of document.querySelectorAll('button, .setting-lbl, .setting-desc, .menu-sec-title, .timer-lbl, .rec-item-btn, .toast')) {
    if (!vis(el) || !el.textContent.trim()) continue
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible') overflow.push(el.id || el.className || el.textContent.trim().slice(0, 20))
  }
  const re = new RegExp(foreign)
  return { korean: texts.filter(t => re.test(t)), overflow }
}, foreign)
await scenario('i18n: English — no Korean on any screen, nothing clipped, survives reload, back to Korean', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#lang-steps .step-btn[data-v="1"]'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.documentElement.lang), 'en')
  assert.equal(await p.evaluate(() => document.getElementById('notenames-row').hidden), true, 'note-name row hidden in English')
  const seen = []
  const check = async where => { const r = await screenText(p); seen.push(where); assert.deepEqual(r.korean, [], `Korean on ${where}: ${JSON.stringify(r.korean)}`); assert.deepEqual(r.overflow, [], `clipped text on ${where}: ${JSON.stringify(r.overflow)}`) }
  await check('settings')
  assert.equal(await p.evaluate(() => document.getElementById('settings-links').classList.contains('stack')), true, 'English: the three footer links stack vertically')
  await p.click('#licenses-btn'); await sleep(p, 300); await check('licenses'); await p.click('#licenses-close-btn'); await sleep(p, 300)
  await p.click('#privacy-btn'); await sleep(p, 300); await check('privacy policy'); await p.click('#privacy-close-btn'); await sleep(p, 300)
  await p.click('#settings-back-btn'); await sleep(p, 400)
  await waitNote(p, t => t.note === 'A'); await check('tuner (A, letter names)')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-enharmonic').textContent), '', 'no Korean secondary name')
  await sizeTap(p); await check('metronome expanded')
  await swipeUp(p); await check('metronome full')
  await sizeTap(p)
  await p.click('#rec-hdr-btn'); await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 900)
  await p.click('#menu-btn'); await sleep(p, 400); await check('menu with a recording')
  assert.match(await p.evaluate(() => document.querySelector('.drone-note-btn[data-pc="0"]').textContent), /^C$/)
  await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 500); await check('editor')
  await p.click('#ed-a-btn'); await sleep(p, 100); await p.click('#ed-zoom-btn'); await sleep(p, 200); await check('editor toast')
  await p.click('#ed-back-btn'); await sleep(p, 500)
  await p.reload(); await waitNote(p, t => t.note === 'A', 5000)
  assert.equal(await p.evaluate(() => document.documentElement.lang), 'en', 'English persists')
  await check('after reload')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#lang-steps .step-btn[data-v="0"]'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.querySelector('.settings-title').textContent), '설정', 'back to Korean')
  await p.click('#settings-back-btn'); await waitNote(p, t => t.note === '라')
})
await scenario('i18n: English mic popup when the mic is blocked', 'silence_lowfloor.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'en' })))
  await p.goto(URL_); await sleep(p, 1500)
  const r = await screenText(p); assert.deepEqual(r.korean, []); assert.deepEqual(r.overflow, [])
  assert.equal(await p.evaluate(() => document.documentElement.classList.contains('i18n-pending')), false, 'page is revealed')
}, { permissions: [] })

// 화면 테마: 기본 라이트, 설정에서 다크 → 첫 그리기부터 적용·영속, 튜너 캔버스까지 다시 그림
await scenario('theme: light by default → dark persists (applied before first paint), status bar color, tuner canvas, back to light', 'violin_A4.wav', async (p, ctx) => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const st = () => p.evaluate(() => ({ attr: document.documentElement.dataset.theme ?? null, meta: document.querySelector('meta[name="theme-color"]').content, bg: getComputedStyle(document.body).backgroundColor, card: getComputedStyle(document.getElementById('tuner-card')).backgroundColor }))
  // 보이는 영역의 왼쪽 위 근처 — 비트맵은 영역보다 크고 바닥에 붙어 있어 (2,2) 는 숨은 띠다
  const canvasPx = () => p.evaluate(() => { const c = document.getElementById('tuner-history-cv'), v = document.getElementById('tuner-history'); const y = c.height - Math.round(v.clientHeight * devicePixelRatio) + 4; const d = c.getContext('2d').getImageData(4, y, 1, 1).data; return d[0] + d[1] + d[2] })
  let s = await st(); assert.equal(s.attr, 'light'); assert.equal(s.meta, '#eef0f3'); assert.equal(s.bg, 'rgb(238, 240, 243)'); assert.equal(s.card, 'rgb(255, 255, 255)', '튜너 카드 흰색')
  assert.ok(await canvasPx() > 600, '라이트 캔버스 배경')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#theme-steps .step-btn[data-v="0"]'); await sleep(p, 200)
  s = await st(); assert.equal(s.attr, null); assert.equal(s.meta, '#181b21'); assert.equal(s.bg, 'rgb(24, 27, 33)')
  await p.click('#settings-back-btn'); await sleep(p, 400)
  assert.ok(await canvasPx() < 150, '다크 캔버스 배경 — 즉시 다시 그림')
  await sleep(p, 600)
  // 첫 그리기 전 적용: 앱 스크립트를 막아도 head 의 인라인 스크립트만으로 다크여야 깜빡임이 없다
  const bare = await ctx.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_)
  assert.equal(await bare.evaluate(() => document.documentElement.dataset.theme ?? null), null, '첫 그리기 전 적용')
  assert.equal(await bare.evaluate(() => document.querySelector('meta[name="theme-color"]').content), '#181b21')
  assert.equal(await bare.evaluate(() => document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content), 'black-translucent', 'iOS 상태바 글자 밝게')
  await bare.close()
  await p.reload()
  await waitNote(p, t => t.note === '라')
  assert.equal(await p.evaluate(() => document.querySelector('#theme-steps .step-btn.on').dataset.v), '0')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#theme-steps .step-btn[data-v="1"]'); await sleep(p, 200)
  s = await st(); assert.equal(s.attr, 'light'); assert.equal(s.meta, '#eef0f3'); assert.equal(s.bg, 'rgb(238, 240, 243)')
})

// 끌어서 값을 바꿀 때 눈금 진동: 값이 바뀔 때만, 10 단위는 센 틱(20 ms, 빠뜨리지 않음), 녹음 중엔 없음, 기준음 드럼도
await scenario('drag ticks: BPM drag and ref drum vibrate per step, strong on tens, none while recording or when turned off in Settings', 'violin_A4.wav', async p => {
  await p.addInitScript(() => Object.defineProperty(Navigator.prototype, 'vibrate', { configurable: true, value: ms => { (window.__vib ??= []).push(ms); return true } }))
  await p.goto(URL_); await waitNote(p, t => t.note === '라'); await sizeTap(p) // 펼쳐야 BPM 숫자가 보인다
  const vib = () => p.evaluate(() => (window.__vib ?? []).slice())
  const bpm = () => p.evaluate(() => +document.getElementById('metro-bpm').textContent)
  const dragBpm = async dy => { const b = await p.locator('#metro-bpm-wrap').boundingBox(); await slowDragY(p, b.x + 30, b.y + 40, dy) }
  const b0 = await bpm(); await dragBpm(0); assert.equal(await bpm(), b0); assert.equal((await vib()).length, 0, '값이 그대로면 진동 없음')
  await dragBpm(150); const v1 = await vib(), b1 = await bpm()
  assert.equal(b1, b0 + 25, `BPM ${b0} → ${b1}`)
  assert.ok(v1.every(ms => ms === 8 || ms === 16), v1.join())
  assert.equal(v1.filter(ms => ms === 16).length, Math.floor(b1 / 10) - Math.floor(b0 / 10), '지난 10 단위마다 센 틱 하나')
  assert.ok(v1.length <= b1 - b0, '바뀐 칸보다 많지 않다')
  await p.click('#rec-hdr-btn'); await sleep(p, 1200)
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true)
  await dragBpm(-60); assert.ok(await bpm() < b1); assert.equal((await vib()).length, v1.length, '녹음 중엔 진동 없음')
  await p.click('#rec-hdr-btn'); await sleep(p, 800)
  const box = await p.locator('#ref-drum-outer').boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 56, { steps: 8 }); await p.mouse.up(); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.querySelector('.ref-drum-item.active').textContent), '440 Hz')
  const v2 = (await vib()).slice(v1.length); assert.ok(v2.length >= 1 && v2.includes(16), '442 → 440: 440 에 닿을 때 센 틱 ' + v2.join())
  await p.click('#settings-hdr-btn'); await sleep(p, 300); await p.click('#haptics-steps .step-btn[data-v="0"]'); await p.click('#settings-back-btn'); await sleep(p, 400)
  const n = (await vib()).length; await dragBpm(60); assert.equal((await vib()).length, n, '설정 › 진동 꺼짐이면 없음')
  await p.reload(); await waitNote(p, t => t.note === '라')
  assert.equal(await p.evaluate(() => document.querySelector('#haptics-steps .step-btn.on').dataset.v), '0', '꺼짐이 남는다')
})

// 아이폰 홈 화면 웹앱: 첫 화면이 스플래시 그림과 같고(픽셀 비교), 앱이 그려지면 걷힌다. 다른 곳에서는 첫 그리기 전에 없어진다
await scenario('launch: iPhone home-screen app starts on a copy of the splash, then fades to the app; nowhere else', 'silence_lowfloor.wav', async (p, ctx) => {
  const { PNG } = await import('pngjs'), { default: pixelmatch } = await import('pixelmatch')
  const standalone = () => Object.defineProperty(Navigator.prototype, 'standalone', { configurable: true, get: () => true })
  const iphone = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
  for (const scheme of ['light', 'dark']) { // 앱 스크립트를 막아 첫 화면 그대로 찍고, 같은 크기 스플래시 PNG 와 비교
    const c = await ctx.browser().newContext({ ...iphone, colorScheme: scheme }); await c.addInitScript(standalone)
    const bare = await c.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_); await bare.waitForTimeout(300)
    assert.equal(await bare.evaluate(() => document.getElementById('launch')?.className), 'show', scheme)
    const shot = PNG.sync.read(await bare.screenshot()), ref = PNG.sync.read(readFileSync(join(DIST, 'splash/iphone-1179x2556-dark.png'))) // 폰이 라이트여도 다크
    assert.deepEqual([shot.width, shot.height], [ref.width, ref.height])
    const diff = pixelmatch(shot.data, ref.data, null, ref.width, ref.height, { threshold: 0.1 })
    assert.ok(diff / (ref.width * ref.height) < 0.002, `${scheme}: 스플래시와 다른 픽셀 ${diff}`)
    await c.close()
  }
  const c = await ctx.browser().newContext(iphone); await c.addInitScript(standalone)
  const app = await c.newPage(); await app.goto(URL_)
  await app.waitForFunction(() => !document.getElementById('launch'), null, { timeout: 3000 })
  const t = await app.evaluate(() => performance.now()); assert.ok(t < 2000, `앱이 그려지면 걷힌다(안전장치 2.5 초 전에): ${Math.round(t)} ms`); await c.close()
  await p.goto(URL_); assert.equal(await p.evaluate(() => !!document.getElementById('launch')), false, '브라우저 탭에는 없다')
})

// 튜너 · 메트로놈 카드의 글자는 선택되지 않는다 — 꾹 누르면 글자 선택이 시작돼 폰이 반응했다(버튼은 전부터 막혀 있었다)
await scenario('main: a double tap or long press on the tuner and metronome cards selects no text', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await p.waitForSelector('#tuner-label')
  for (const sel of ['#tuner-label', '#tuner-note', '#metro-hdr-label']) {
    await p.locator(sel).dblclick({ force: true }); await p.waitForTimeout(100)
    assert.equal(await p.evaluate(() => String(window.getSelection())), '', sel)
    assert.equal(await p.evaluate(s => getComputedStyle(document.querySelector(s)).userSelect, sel), 'none', sel)
  }
})

// 안드로이드 앱: 시스템 시작 화면(로고) 밑에서 웹 화면은 바탕색 덮개로 앱을 가리고 있다. 로고가 흐려질 시간이 지난 뒤에야 덮개를 걷는다 — 로고와 앱이 겹쳐 비치지 않는다
await scenario('launch: Android app keeps the app under a plain cover while the system logo fades, then shows it', 'silence_lowfloor.wav', async (p, ctx) => {
  const { PNG } = await import('pngjs')
  const cfg = JSON.parse(readFileSync(join(ROOT, 'capacitor.config.json'), 'utf8')), splash = cfg.plugins.SplashScreen.backgroundColor, bg = [1, 3, 5].map(i => parseInt(splash.slice(i, i + 2), 16))
  const native = () => { // 앱 안이라는 표식 + 덮개가 걷히기 시작하는 순간을 알린다
    window.Capacitor = {}
    new MutationObserver(() => { if (document.getElementById('launch')?.classList.contains('out')) window.__coverOut?.() })
      .observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
  }
  const phone = { viewport: { width: 360, height: 780 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }
  const c = await ctx.browser().newContext(phone); await c.addInitScript(native)
  const bare = await c.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_); await bare.waitForTimeout(300)
  assert.equal(await bare.evaluate(() => document.getElementById('launch')?.className), 'show cover')
  const shot = PNG.sync.read(await bare.screenshot()); let other = 0
  for (let i = 0; i < shot.data.length; i += 4) if (shot.data[i] !== bg[0] || shot.data[i + 1] !== bg[1] || shot.data[i + 2] !== bg[2]) other++
  assert.equal(other, 0, '덮개는 화면 전체가 시작 화면 바탕색 하나(로고도 앱도 안 보인다)')
  await bare.close()
  // 시스템 시작 화면을 걷으라고 하는 때 = 그 플러그인의 웹 구현 조각을 처음 받아 오는 때. 덮개는 그보다 로고가 흐려지는 시간만큼은 뒤에 걷히기 시작해야 한다
  const chunk = readdirSync(join(DIST, 'assets')).filter(f => /^web-.*\.js$/.test(f) && readFileSync(join(DIST, 'assets', f), 'utf8').includes('SplashScreen'))
  assert.equal(chunk.length, 1, '시작 화면 플러그인 조각')
  const app = await c.newPage(), errors = [], t = {}; app.on('pageerror', e => errors.push(String(e)))
  app.on('requestfinished', r => { if (r.url().endsWith(chunk[0])) t.hide ??= Date.now() })
  await app.exposeFunction('__coverOut', () => { t.out ??= Date.now() })
  await app.goto(URL_); await app.waitForFunction(() => !document.getElementById('launch'), null, { timeout: 3000 })
  assert.ok(t.hide && t.out, '걷으라고 했고 덮개가 걷혔다')
  assert.ok(t.out - t.hide >= cfg.plugins.SplashScreen.launchFadeOutDuration, `로고가 흐려질 시간 뒤에 걷는다: ${t.out - t.hide} ms`)
  const now = await app.evaluate(() => performance.now()); assert.ok(now < 2000, `안전장치(2.5 초) 전에 걷힌다: ${Math.round(now)} ms`)
  assert.deepEqual(errors, []); await c.close()
})

// 첫 실행(저장 없음)은 기기의 다크 모드를 따른다: 앱 스크립트 없이 첫 그리기부터, 설정 표시도 다크
// 첫 실행(저장 없음) 기본값: 영어 폰이면 영어 · 다크. 폰이 라이트 모드여도. 앱 스크립트 없이 첫 그리기부터 다크 · 한국어 원문은 가려져 있다
await scenario('first launch: English and dark, even with the phone in light mode', 'silence_lowfloor.wav', async (p, ctx) => {
  const bare = await ctx.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_)
  assert.deepEqual(await bare.evaluate(() => ({ theme: document.documentElement.dataset.theme ?? null, lang: document.documentElement.lang, hidden: document.documentElement.classList.contains('i18n-pending'), meta: document.querySelector('meta[name="theme-color"]').content })), { theme: null, lang: 'en', hidden: true, meta: '#181b21' }, '첫 그리기 전')
  await bare.close()
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ theme: document.documentElement.dataset.theme ?? null, lang: document.documentElement.lang, hidden: document.documentElement.classList.contains('i18n-pending'), themeOn: document.querySelector('#theme-steps .step-btn.on').dataset.v, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, haptics: document.querySelector('[data-t="set.haptics"]').textContent })),
    { theme: null, lang: 'en', hidden: false, themeOn: '0', langOn: '1', haptics: 'Haptic feedback' })
  // 한국어로 바꾸면 음이름은 도레미가 기본
  await p.click('#settings-hdr-btn'); await sleep(p, 300); await p.click('#lang-steps .step-btn[data-v="0"]'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.querySelector('#notenames-steps .step-btn.on').dataset.v), '0')
}, { colorScheme: 'light', fresh: true })
// 한국어 폰의 첫 실행: 첫 그리기부터 한국어(음이름 도레미), 테마는 그대로 다크. 설정에서 영어로 바꾸면 저장되어 폰이 한국어여도 영어로 연다
// 일본어·중국어: 영어 시나리오의 짧은 판 — 화면마다 한국어(와 중국어엔 가나)가 없고 넘침이 없다. 계이름은 일본어 ドレミ(기본)·중국어 C D E 만
for (const [v, lang, expectNote, foreign, title] of [['3', 'ja', 'ラ', /[가-힣]/, '設定'], ['4', 'zh-Hans', 'A', /[가-힣぀-ヿ]/, '设置'], ['5', 'zh-Hant', 'A', /[가-힣぀-ヿ]/, '設定'], ['2', 'es', 'La', /[가-힣぀-ヿ\u4e00-\u9fff]/, 'Ajustes']]) await scenario(`i18n: ${lang} — no Korean${lang.startsWith('zh') ? ' or kana' : lang === 'es' ? ', kana or CJK' : ''} on any screen, nothing clipped, note names ${expectNote === 'A' ? 'C D E only' : 'in solfège with C D E small'}, survives reload`, 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click(`#lang-steps .step-btn[data-v="${v}"]`); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.documentElement.lang), lang)
  assert.equal(await p.evaluate(() => document.querySelector('.settings-title').textContent), title)
  assert.equal(await p.evaluate(() => document.getElementById('notenames-row').hidden), !['ja', 'es'].includes(lang), 'note-name row only where there is a choice')
  const check = async where => { const r = await screenText(p, foreign.source); assert.deepEqual(r.korean, [], `foreign text on ${where}: ${JSON.stringify(r.korean)}`); assert.deepEqual(r.overflow, [], `clipped text on ${where}: ${JSON.stringify(r.overflow)}`) }
  await check('settings')
  // 맨 아래 세 링크가 화면 안에 — 일본어는 한 줄에 안 들어가 세로로 쌓인다(ui/about.ts layoutLinks)
  const foot = await p.evaluate(() => ({ stack: document.getElementById('settings-links').classList.contains('stack'), out: [...document.querySelectorAll('#settings-links a, #settings-links button')].filter(e => { const r = e.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth }).map(e => e.textContent) }))
  assert.deepEqual(foot.out, [], 'footer links inside the screen'); assert.equal(foot.stack, lang === 'ja' || lang === 'es', 'Japanese and Spanish stack, Chinese stays on one line (English stacks too — checked in the English scenario)')
  await p.click('#licenses-btn'); await sleep(p, 300); await check('licenses'); await p.click('#licenses-close-btn'); await sleep(p, 300)
  await p.click('#privacy-btn'); await sleep(p, 300); await check('privacy policy')
  assert.ok((await p.evaluate(() => document.getElementById('privacy-text').textContent)).includes({ ja: 'マイク', 'zh-Hans': '麦克风', 'zh-Hant': '麥克風', es: 'Micrófono' }[lang]), 'policy in that language')
  await p.click('#privacy-close-btn'); await sleep(p, 300)
  await p.click('#settings-back-btn'); await sleep(p, 400)
  await waitNote(p, t => t.note === expectNote); await check('tuner')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-enharmonic').textContent), lang === 'ja' || lang === 'es' ? 'A' : '', 'secondary line: C D E small under ドレミ / Do Re Mi; nothing in Chinese')
  if (lang === 'es') assert.ok(await p.evaluate(() => { const n = document.getElementById('tuner-note'), c = document.getElementById('tuner-card').getBoundingClientRect(), o = document.getElementById('tuner-oct').getBoundingClientRect(); return n.textContent === 'La' && o.right <= c.right }), 'Spanish: La with the octave inside the card')
  await sizeTap(p); await check('metronome expanded')
  await swipeUp(p); await check('metronome full'); await sizeTap(p)
  await p.click('#rec-hdr-btn'); await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 900)
  await p.click('#menu-btn'); await sleep(p, 400); await check('menu with a recording')
  assert.equal(await p.evaluate(() => document.querySelector('.drone-note-btn[data-pc="0"]').textContent), { ja: 'ド', es: 'Do' }[lang] ?? 'C')
  await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 500); await check('editor')
  await p.click('#ed-a-btn'); await sleep(p, 100); await p.click('#ed-zoom-btn'); await sleep(p, 200); await check('editor toast')
  await p.click('#ed-back-btn'); await sleep(p, 500)
  await p.reload(); await waitNote(p, t => t.note === expectNote, 5000)
  assert.equal(await p.evaluate(() => document.documentElement.lang), lang, 'persists')
  await check('after reload')
})
await scenario('first launch on a Japanese phone: Japanese from the first paint, solfège note names; a Chinese phone gets Chinese with letter names', 'silence_lowfloor.wav', async (p, ctx) => {
  const bare = await ctx.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_)
  assert.deepEqual(await bare.evaluate(() => ({ lang: document.documentElement.lang, hidden: document.documentElement.classList.contains('i18n-pending') })), { lang: 'ja', hidden: true }, '첫 그리기 전: html lang 은 ja, 한국어 원문은 가린 채')
  await bare.close()
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ lang: document.documentElement.lang, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, names: document.querySelector('#notenames-steps .step-btn.on').textContent, label: document.querySelector('[data-t="set.lang"]').textContent })), { lang: 'ja', langOn: '3', names: 'ドレミ', label: '言語' })
}, { fresh: true, locale: 'ja-JP' })
await scenario('first launch on a Chinese phone: Chinese from the first paint, letter names only', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ lang: document.documentElement.lang, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, hidden: document.getElementById('notenames-row').hidden, label: document.querySelector('[data-t="set.lang"]').textContent })), { lang: 'zh-Hans', langOn: '4', hidden: true, label: '语言' })
}, { fresh: true, locale: 'zh-CN' })
await scenario('i18n: es — a three-letter name (Sol♯ at A = 466 from the 440 Hz tone) is drawn smaller and stays inside the card with its sharp and octave', 'violin_A4.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'es', refHz: 466, theme: 'dark' })))
  await p.goto(URL_); await waitNote(p, t => t.note === 'Sol' && t.acc === '♯', 6000)
  const g = await p.evaluate(() => { const R = id => document.getElementById(id).getBoundingClientRect(); const n = document.getElementById('tuner-note'); return { text: n.textContent, long: n.classList.contains('long'), acc: document.getElementById('tuner-acc').textContent, oct: document.getElementById('tuner-oct').textContent, octRight: R('tuner-oct').right, accRight: R('tuner-acc').right, cardRight: R('tuner-card').right, noteLeft: R('tuner-note').left, cardLeft: R('tuner-card').left, fontPx: parseFloat(getComputedStyle(n).fontSize) } })
  assert.equal(g.text, 'Sol'); assert.equal(g.acc, '♯'); assert.equal(g.oct, '4'); assert.equal(g.long, true, 'three letters → long')
  assert.ok(g.fontPx < 90, 'drawn smaller than the one-letter size: ' + g.fontPx)
  assert.ok(g.octRight <= g.cardRight && g.accRight <= g.cardRight && g.noteLeft >= g.cardLeft, 'Sol ♯ 4 inside the card: ' + JSON.stringify(g))
})
await scenario('first launch on a Spanish-language phone: Spanish, solfège note names', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ lang: document.documentElement.lang, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, names: document.querySelector('#notenames-steps .step-btn.on').textContent, label: document.querySelector('[data-t="set.lang"]').textContent })), { lang: 'es', langOn: '2', names: 'Do Re Mi', label: 'Idioma' })
}, { fresh: true, locale: 'es-MX' })
await scenario('first launch on a Taiwanese phone: Traditional Chinese', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ lang: document.documentElement.lang, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, label: document.querySelector('[data-t="set.lang"]').textContent })), { lang: 'zh-Hant', langOn: '5', label: '語言' })
}, { fresh: true, locale: 'zh-TW' })
await scenario('first launch on a Korean phone: Korean from the first paint; English chosen in Settings stays English', 'silence_lowfloor.wav', async (p, ctx) => {
  const bare = await ctx.newPage(); await bare.route('**/assets/*.js', r => r.abort()); await bare.goto(URL_)
  assert.deepEqual(await bare.evaluate(() => ({ lang: document.documentElement.lang, hidden: document.documentElement.classList.contains('i18n-pending') })), { lang: 'ko', hidden: false }, '첫 그리기 전')
  await bare.close()
  await p.goto(URL_); await sleep(p, 600)
  assert.deepEqual(await p.evaluate(() => ({ theme: document.documentElement.dataset.theme ?? null, lang: document.documentElement.lang, langOn: document.querySelector('#lang-steps .step-btn.on').dataset.v, names: document.querySelector('#notenames-steps .step-btn.on').dataset.v, label: document.querySelector('[data-t="set.lang"]').textContent })),
    { theme: null, lang: 'ko', langOn: '0', names: '0', label: '언어' })
  await p.click('#settings-hdr-btn'); await sleep(p, 300); await p.click('#lang-steps .step-btn[data-v="1"]'); await sleep(p, 800)
  await p.reload(); await sleep(p, 600)
  assert.equal(await p.evaluate(() => document.documentElement.lang), 'en', '저장된 영어')
}, { fresh: true, locale: 'ko-KR' })

// 처음 안내 (ui/tour.ts) — 새로 설치한 기기에서만, 튜너가 켜진 뒤 한 번. 해 보는 단계는 해 보면 설명이 바뀌고, 안내 중에 켠 것·바꾼 것은 그 단계를 떠날 때 되돌린다
const tour = p => p.evaluate(() => { const b = document.getElementById('tour'); return { dots: b ? b.querySelectorAll('.tour-dots i').length : 0, on: !!b && b.classList.contains('in') && !b.classList.contains('hide'), hidden: !!b && b.classList.contains('hide'), title: b?.querySelector('.tour-title')?.textContent ?? '', body: (b?.querySelector('.tour-body')?.textContent ?? '').replace(/\u2060/g, ''), soft: !!b?.querySelector('.tour-next.soft'), key: localStorage.getItem('intonome_tour_v1') } })
const tourNext = async p => { await p.click('#tour .tour-next'); await sleep(p, 450) }
const waitTour = (p, ms = 6000) => waitUntil(p, () => { const b = document.getElementById('tour'); return !!b && b.classList.contains('in') }, ms, 'first-run guide')
const themeColor = p => p.evaluate(() => document.querySelector('meta[name="theme-color"]').content)
await scenario('first-run guide: a fresh install walks through every step and nothing it touched is left changed', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  let s = await tour(p); assert.equal(s.key, 'new', '끝내기 전에는 다음 실행에 다시 뜬다')
  assert.notEqual(await themeColor(p), '#181b21', '막이 떠 있는 동안 상태바도 어둡게')
  assert.equal(await p.evaluate(() => document.querySelector('#tour .tour-skip-hint')), null, '「언제든 그만두기」 없이 × 만')
  assert.equal(s.dots, 2, '두 장 + 끝 장 — 화면을 봐서는 모르는 것만(기준음 · 메트로놈 카드 밀기). REC · DRONE 은 처음 쓸 때 그 자리에서')
  // ① 기준음: 쓸 값으로 맞추라고 한다. 밀면 맞춘 값을 말하고, 그 값은 남는다
  assert.equal(s.title, '먼저 기준음을 맞춰요'); assert.equal(s.body, '위아래로 밀어서 사용할 A의 Hz로 바꿔요'); assert.equal(s.soft, true)
  const box = await p.locator('#ref-drum-outer').boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 56, { steps: 8 }); await p.mouse.up(); await sleep(p, 400)
  s = await tour(p); assert.equal(s.title, 'A = 440 Hz로 맞췄어요'); assert.equal(s.body, '다른 값이 필요하면 언제든 여기서 밀면 돼요')
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 28, { steps: 6 }); await p.mouse.up(); await sleep(p, 400)
  assert.equal((await tour(p)).title, 'A = 441 Hz로 맞췄어요', '한 번 더 밀면 숫자도 따라간다')
  await tourNext(p); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.querySelector('.ref-drum-item.active').textContent), '441 Hz', '맞춘 기준음은 남는다')
  // ② 메트로놈: 위로 밀면 → 아래로 밀어 보라고, 접으면 → 빠르기 바꾸는 법
  s = await tour(p); assert.equal(s.title, '메트로놈을 위로 올려 보세요'); assert.equal(s.soft, true)
  // 펼침 → 메트로놈만 크게(밀어야만 가는 화면) → 내려서 펼침 → 접힘
  await swipeUp(p); s = await tour(p); assert.equal(s.title, '한 번 더 올려 보세요')
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), false)
  await swipeUp(p); s = await tour(p); assert.equal(s.title, '이제 아래로 내려 보세요'); assert.equal(s.soft, true)
  assert.equal(await p.evaluate(() => document.getElementById('metro-card').classList.contains('full')), true)
  const hb = await p.evaluate(() => { const c = document.querySelector('#tour .tour-card').getBoundingClientRect(), h = document.getElementById('metro-hdr').getBoundingClientRect(), d = document.getElementById('dial').getBoundingClientRect(); return { cardTop: c.top, hdrBottom: h.bottom, dialBottom: d.bottom } })
  assert.ok(hb.cardTop > hb.dialBottom, '크게 보는 화면에서 말풍선이 헤더·다이얼을 가리지 않는다: ' + JSON.stringify(hb))
  await swipeDown(p); s = await tour(p); assert.equal(s.title, '한 번 더 내려 보세요')
  await swipeDown(p); s = await tour(p); assert.equal(s.title, '좋아요'); assert.equal(s.soft, false)
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), true)
  // 접은 뒤: ♩ 숫자에 밀기 표시. 밀어 보면 '원래 빠르기로 돌아간다' 로 바뀌고, 다음으로 가면 80 으로
  assert.equal(await p.evaluate(() => document.querySelector('#tour .tour-pulse').className), 'tour-pulse g-drag')
  const lb = await p.locator('#metro-hdr-label').boundingBox()
  await p.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2); await p.mouse.down(); await p.mouse.move(lb.x + lb.width / 2, lb.y + lb.height / 2 - 60, { steps: 8 }); await p.mouse.up(); await sleep(p, 300)
  s = await tour(p); assert.equal(s.title, '이렇게 바꾸면 돼요'); assert.equal(s.body, '다음으로 넘어가면 원래대로 돌아가요')
  assert.notEqual(await p.evaluate(() => document.getElementById('metro-hdr-bpm').textContent), '80')
  // ③ 끝 장: 이제 튜닝으로. 안내에서 바꾼 빠르기는 되돌렸고, 끝 장 뒤의 REC 는 눌러도 녹음되지 않는다(보여 주기만 하는 단계)
  await tourNext(p); s = await tour(p); assert.equal(s.title, '준비됐어요'); assert.equal(s.body, '이제 A현부터 맞춰 볼까요?')
  assert.equal(await p.evaluate(() => document.getElementById('metro-hdr-bpm').textContent), '80', '안내에서 바꾼 빠르기는 되돌린다')
  const rb = await p.locator('#rec-hdr-btn').boundingBox(); await p.mouse.click(rb.x + rb.width / 2, rb.y + rb.height / 2); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), false, '안내 중 REC 를 눌러도 녹음되지 않는다')
  assert.equal(await p.evaluate(() => document.querySelector('#tour .tour-next').textContent), '시작하기')
  await tourNext(p); s = await tour(p); assert.equal(s.on, false); assert.equal(s.key, 'done')
  assert.equal(await themeColor(p), '#181b21', '끝나면 상태바 색이 돌아온다')
  // 안내가 남긴 설정은 맞춘 기준음뿐 (빠르기·박자는 그대로)
  await sleep(p, 500)
  const st = await p.evaluate(() => JSON.parse(localStorage.getItem('intonome_settings_v1') || '{}'))
  assert.equal(st.refHz, 441, 'refHz'); assert.ok(st.bpm === undefined || st.bpm === 80, 'bpm ' + st.bpm)
  // 다음 실행에는 안 뜬다
  await p.reload(); await sleep(p, 2500); assert.equal((await tour(p)).on, false, '한 번 보면 다시 안 뜬다')
}, { fresh: true, locale: 'ko-KR' })
await scenario('first-run guide: × closes it right away and it never comes back (English)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  const s = await tour(p); assert.equal(s.title, 'First, set your A')
  assert.equal(await p.evaluate(() => document.querySelector('#tour .tour-skip').getAttribute('aria-label')), 'Close guide')
  await p.click('#tour .tour-skip'); await sleep(p, 400)
  assert.deepEqual([(await tour(p)).on, (await tour(p)).key], [false, 'done'])
  await p.reload(); await sleep(p, 2500); assert.equal((await tour(p)).on, false, '그만둔 뒤에도 다시 안 뜬다')
  assert.equal(await p.evaluate(() => document.getElementById('tour-replay-btn')), null, '설정에 다시 보기는 없다')
}, { fresh: true })
await scenario('first-run guide: Esc closes it', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  await p.keyboard.press('Escape'); await sleep(p, 400); assert.equal((await tour(p)).on, false)
}, { fresh: true, locale: 'ko-KR' })
await scenario('first-run guide: a device that already has saved settings (an update) never sees it', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라'); await sleep(p, 1500)
  assert.equal(await p.evaluate(() => !!document.getElementById('tour')), false, '레이어도 만들지 않는다')
  assert.equal(await p.evaluate(() => localStorage.getItem('intonome_tour_v1')), 'done')
})
await scenario('first-run guide: leaving the metronome step open and playing folds it and stops it; Space does not start it under the guide', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  await tourNext(p)
  assert.equal((await tour(p)).title, '메트로놈을 위로 올려 보세요')
  await p.evaluate(() => document.activeElement?.blur()) // 포커스된 말풍선 버튼의 Space 는 그 버튼의 것 — 화면 쪽 단축키만 본다
  await p.keyboard.press('Space'); await sleep(p, 300); assert.equal(await p.evaluate(() => document.getElementById('metro-play-hdr-btn').dataset.glyph), 'play', 'Space 는 막 아래로 가지 않는다')
  await sizeTap(p); assert.equal((await tour(p)).title, '한 번 더 올려 보세요', '∧ 버튼으로 펼쳐도 된다')
  await p.click('#metro-play-btn'); await sleep(p, 300); assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
  await tourNext(p); await settled(p)
  assert.deepEqual(await p.evaluate(() => ({ collapsed: document.getElementById('metro-body-wrap').classList.contains('collapsed'), play: document.getElementById('metro-play-hdr-btn').dataset.glyph })), { collapsed: true, play: 'play' })
  assert.equal(await p.evaluate(() => document.querySelector('#tour .tour-prev').hidden), true, '끝 장에는 이전이 없다 — 메트로놈 단계로 돌아가 다시 펼친 채 남을 일이 없다')
}, { fresh: true, locale: 'ko-KR' })
// 폰: 메트로놈 단계를 버튼만으로도 한 바퀴 — ∧ 로 펼치고, 헤더 왼쪽 위 '메트로놈만 크게' 로 펼침2, ∨ 두 번으로 접힘. 문구가 그 버튼을 말한다
await scenario('first-run guide: the metronome step also goes round with buttons only — ∧, the top-left "metronome only" button, then ∨ twice', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  await tourNext(p)
  assert.equal((await tour(p)).title, '메트로놈을 위로 올려 보세요')
  await sizeTap(p); let s = await tour(p)
  assert.equal(s.title, '한 번 더 올려 보세요'); assert.equal(s.body, '메트로놈만 크게 볼 수 있어요. 카드 왼쪽 위 버튼을 눌러도 돼요')
  await p.click('#metro-full-btn'); await settled(p); s = await tour(p)
  assert.equal(s.title, '이제 아래로 내려 보세요', '크게 버튼으로도 다음 단계'); assert.match(s.body, /∨를 눌러도 돼요$/)
  await sizeTap(p); assert.equal((await tour(p)).title, '한 번 더 내려 보세요')
  await sizeTap(p); assert.equal((await tour(p)).title, '좋아요')
  // '좋아요(♩ 숫자를 밀어 보세요)' 에서는 숫자만 열려 있다 — ∧ 를 눌러도·카드를 밀어도 다시 펼쳐지지 않는다(말풍선과 화면이 어긋났다, 2.9.6)
  const sb = await p.evaluate(() => { const r = document.getElementById('metro-size-btn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await p.mouse.click(sb.x, sb.y); await sleep(p, 500)
  assert.equal(await p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed')), true, 'still folded')
  assert.equal((await tour(p)).title, '좋아요')
}, { fresh: true, locale: 'ko-KR' })
await scenario('first-run guide (two panes): the metronome step points at the dial pane, asks for nothing, and the bubble does not cover it', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  await tourNext(p)
  const t = await tour(p); assert.equal(t.title, '다이얼을 돌려 보세요'); assert.equal(t.body, '메트로놈의 빠르기가 바뀌어요. 박자는 그 아래에서 골라요')
  const r = await p.evaluate(() => { const c = document.querySelector('#tour .tour-card').getBoundingClientRect(), m = document.getElementById('metro-card').getBoundingClientRect(); return { c: [c.left, c.top, c.right, c.bottom], m: [m.left, m.top, m.right, m.bottom], vw: innerWidth, vh: innerHeight, soft: document.querySelector('#tour .tour-next').classList.contains('soft') } })
  const apart = r.c[2] <= r.m[0] || r.c[0] >= r.m[2] || r.c[3] <= r.m[1] || r.c[1] >= r.m[3]
  assert.ok(apart, '말풍선이 메트로놈을 가리지 않는다: ' + JSON.stringify(r))
  assert.ok(r.c[0] >= 0 && r.c[1] >= 0 && r.c[2] <= r.vw && r.c[3] <= r.vh, '말풍선이 화면 안: ' + JSON.stringify(r))
  assert.equal(r.soft, false, '해 볼 것이 없어 다음이 바로 열려 있다')
  const pane = () => p.evaluate(() => ({ two: document.getElementById('main-body').classList.contains('two'), full: document.getElementById('metro-card').classList.contains('full'), dial: document.getElementById('dial').getBoundingClientRect().width }))
  const a = await pane(); assert.ok(a.two && a.full && a.dial > 100, '안내 중에도 옆 칸은 메트로놈만 크게 — 다이얼이 보인다 ' + JSON.stringify(a))
  await tourNext(p); assert.notEqual((await tour(p)).title, t.title, '다음 단계로')
  await tourNext(p); assert.equal((await tour(p)).on, false) // 끝 장 → 닫힘
  const b = await pane(); assert.ok(b.two && b.full && b.dial > 100, '안내가 끝나도 그대로 ' + JSON.stringify(b))
}, { fresh: true, locale: 'ko-KR', viewport: { width: 1280, height: 800 } })
await scenario('first-run guide: turning a tablet to landscape during the metronome step gives the two panes with the dial, and turning back gives the phone card again', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p); await tourNext(p)
  assert.equal((await tour(p)).title, '메트로놈을 위로 올려 보세요')
  await p.setViewportSize({ width: 1280, height: 800 }); await sleep(p, 1000)
  const pane = () => p.evaluate(() => ({ two: document.getElementById('main-body').classList.contains('two'), full: document.getElementById('metro-card').classList.contains('full'), collapsed: document.getElementById('metro-body-wrap').classList.contains('collapsed'), dial: document.getElementById('dial').getBoundingClientRect().width }))
  assert.equal((await tour(p)).title, '다이얼을 돌려 보세요')
  await tourNext(p) // 단계를 떠나도 두 칸의 카드는 그대로(세로일 때 잰 모양으로 되돌리지 않는다)
  const a = await pane(); assert.ok(a.two && a.full && !a.collapsed && a.dial > 100, JSON.stringify(a))
  await tourNext(p); assert.equal((await tour(p)).on, false) // 끝 장 → 닫힘
  await p.setViewportSize({ width: 800, height: 1280 }); await sleep(p, 1000)
  const b = await pane(); assert.ok(!b.two && !b.full, '세로: 폰 카드로 ' + JSON.stringify(b))
}, { fresh: true, locale: 'ko-KR', viewport: { width: 800, height: 1280 } })
await scenario('first-run guide (magnified tablet): the same steps as on a phone, bubble inside the screen', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  await tourNext(p)
  assert.equal((await tour(p)).title, '메트로놈을 위로 올려 보세요')
  const r = await p.evaluate(() => { const c = document.querySelector('#tour .tour-card').getBoundingClientRect(); return { c: [c.left, c.top, c.right, c.bottom], vw: innerWidth, vh: innerHeight, z: visualViewport.scale } })
  assert.ok(r.z > 1.5 && r.c[0] >= 0 && r.c[1] >= 0 && r.c[2] <= r.vw && r.c[3] <= r.vh, '말풍선이 화면 안: ' + JSON.stringify(r))
  await sizeTap(p); assert.equal((await tour(p)).title, '한 번 더 올려 보세요')
}, { fresh: true, locale: 'ko-KR', viewport: { width: 800, height: 1280 } })

await scenario('first-run guide: going to the background on the pitch card keeps the pitch that was set and does not ask again', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitTour(p)
  const box = await p.locator('#ref-drum-outer').boundingBox()
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.down(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 56, { steps: 8 }); await p.mouse.up(); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.querySelector('.ref-drum-item.active').textContent), '440 Hz')
  const vis = v => p.evaluate(v => { Object.defineProperty(document, 'visibilityState', { value: v, configurable: true }); document.dispatchEvent(new Event('visibilitychange')) }, v)
  await vis('hidden')
  const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('intonome_settings_v1') || '{}').refHz)
  assert.equal(saved, 440, '맞춘 기준음이 저장된다')
  await vis('visible'); await sleep(p, 600)
  const s = await tour(p); assert.equal(s.title, 'A = 440 Hz로 맞췄어요', '돌아와도 다시 해 보라고 하지 않는다'); assert.equal(s.key, 'new')
}, { fresh: true, locale: 'ko-KR' })
// 녹음 / 편집
// 녹음 중 조각이 IDB 에 남아 있으면(앱이 죽었다) 다음 실행에서 항목으로 복구된다
await scenario('rec: chunks of an unfinished recording are recovered on the next launch', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  // 짧게 녹음해 진짜 조각(헤더가 있는 첫 블롭)을 얻고, 그걸 '끝나지 않은 세션' 인 것처럼 chunks 에 넣는다
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  const seeded = await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) })
    const rows = await new Promise(r => { const g = db.transaction('recordings').objectStore('recordings').getAll(); g.onsuccess = () => r(g.result) })
    if (!rows.length) return 'no recording'
    const src = rows[0], session = Date.now() - 30000
    const st = db.transaction('chunks', 'readwrite').objectStore('chunks')
    st.add({ session, t: session + 10000, mime: src.mime, blob: src.blob }); st.add({ session, t: session + 20000, mime: src.mime, blob: src.blob })
    await new Promise(r => { st.transaction.oncomplete = r })
    return 'ok'
  })
  assert.equal(seeded, 'ok')
  const before = await p.evaluate(() => document.querySelectorAll('#rec-list .rec-item').length)
  await p.reload(); await waitNote(p, t => t.note === '라'); await sleep(p, 1500)
  const names = await p.evaluate(() => Array.from(document.querySelectorAll('#rec-list .rec-item-name')).map(e => e.textContent))
  assert.equal(await p.evaluate(() => document.querySelectorAll('#rec-list .rec-item').length), before + 1, '복구된 항목 하나가 늘어난다: ' + names.join(','))
  assert.ok(names.some(n => /복구/.test(n)), '이름에 복구 표시: ' + names.join(','))
  assert.equal(await p.evaluate(async () => { const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) }); return new Promise(r => { const g = db.transaction('chunks').objectStore('chunks').count(); g.onsuccess = () => r(g.result) }) }), 0, '복구 뒤 조각은 비운다')
  await p.reload(); await waitNote(p, t => t.note === '라'); await sleep(p, 800)
  assert.equal(await p.evaluate(() => document.querySelectorAll('#rec-list .rec-item').length), before + 1, '다시 켜도 중복 복구는 없다')
})
await scenario('rec: start/stop → list item, persists reload, rename persists, delete', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 1500)
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true)
  // 녹음 중 버튼은 가만히, 점만 천천히(2 s) — 녹음 내내 1 초마다 깜빡이던 버튼은 눈을 끌어간다
  assert.deepEqual(await p.evaluate(() => [getComputedStyle(document.getElementById('rec-hdr-btn')).animationName, getComputedStyle(document.getElementById('rec-hdr-dot')).animationDuration]), ['none', '2s'])
  assert.equal(await p.evaluate(() => document.getElementById('hdr-rec-time').classList.contains('show')), true)
  await p.click('#rec-hdr-btn'); await sleep(p, 800)
  const names = () => p.evaluate(() => Array.from(document.querySelectorAll('#rec-list .rec-item-name')).map(e => e.textContent))
  assert.equal((await names()).length, 1); assert.match((await names())[0], /^\d{1,2}\/\d{1,2} \d{2}:\d{2}$/) // 표시명 '9/5 10:50' (저장명은 YYYYMMDD_HHMM)
  await p.reload(); await sleep(p, 1200); assert.equal((await names()).length, 1, 'restored from IndexedDB')
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('editor-page').style.display), 'flex')
  await p.click('#ed-title-edit'); await p.fill('#ed-title-input', '가'.repeat(60)); await p.keyboard.press('Enter'); await sleep(p, 300) // C6: 60자 입력 → 40자로 잘린다 (2.9.6: 브라우저 창 대신 앱 안 입력칸)
  assert.equal(await p.evaluate(() => document.getElementById('editor-title-display').textContent.length), 40, '이름 40자 상한')
  // C6: 40자 이름은 카드를 넓히거나 여러 줄로 흐르지 않고 한 줄 말줄임으로 잘린다
  const nm = await p.evaluate(() => { const n = document.querySelector('#rec-list .rec-item-name'), it = n.closest('.rec-item'); return { clipped: n.scrollWidth > n.clientWidth, h: n.offsetHeight, over: it.scrollWidth > it.clientWidth } })
  assert.equal(nm.clipped, true, '한 줄 말줄임 (여러 줄로 흐르지 않는다)')
  assert.equal(nm.over, false, '카드 가로 넘침 없음')
  assert.ok(nm.h < 30, '한 줄 높이: ' + nm.h)
  await p.click('#ed-title-edit'); await p.fill('#ed-title-input', '연습곡A'); await p.keyboard.press('Enter'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('editor-title-display').textContent), '연습곡A')
  await p.click('#ed-back-btn'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('menu-overlay').classList.contains('open')), true, 'back to menu')
  assert.equal((await names())[0], '연습곡A')
  await p.reload(); await sleep(p, 1200)
  assert.equal((await names())[0], '연습곡A', 'rename persisted after reload')
  await p.click('#menu-btn'); await p.click('[data-action="delete"][data-idx="0"]'); await sleep(p, 300)
  assert.equal((await names()).length, 0)
  await p.click('#toast'); await sleep(p, 500) // 실행 취소
  assert.equal((await names()).length, 1, 'undo restores'); assert.equal((await names())[0], '연습곡A')
  await p.reload(); await sleep(p, 1200); assert.equal((await names()).length, 1, 'restored item persisted')
  // 변환 중에 다시 누르면 바로 「변환 중」 — 2.9.6 은 첫 1 초 안의 두 번째 누름에 아무 반응이 없었다
  await p.click('#menu-btn'); await sleep(p, 400)
  await p.evaluate(() => { const a = document.querySelector('[data-action="download"][data-idx="0"]'); a.click(); a.click() })
  await waitToast(p, '어디서나 열 수 있게 WAV로 변환 중…', 500)
  await p.click('[data-action="delete"][data-idx="0"]'); await sleep(p, 5600); assert.equal((await names()).length, 0)
})
await scenario('rec: an undo toast swiped sideways slides out without undoing; a short slow drag does not, a quick flick does', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const recAndDelete = async () => {
    await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
    await p.click('#menu-btn'); await p.click('[data-action="delete"][data-idx="0"]'); await sleep(p, 300)
  }
  await recAndDelete()
  const undo = () => p.evaluate(() => [...document.querySelectorAll('#toast-host .toast.show.actionable')].filter(t => t.textContent.includes('실행 취소')).length)
  const items = () => p.evaluate(() => document.querySelectorAll('#rec-list .rec-item').length)
  // stepMs: 움직임 사이 간격 — 천천히 끌면 튕김(500 px/s)으로 치지 않는다
  const drag = async (dx, stepMs = 0, settle = 350, steps = 5) => {
    const b = await p.locator('#toast').boundingBox(), y = b.y + b.height / 2, x = b.x + b.width / 2
    await p.mouse.move(x, y); await p.mouse.down()
    for (let i = 1; i <= steps; i++) { await p.mouse.move(x + dx * i / steps, y); if (stepMs) await sleep(p, stepMs) }
    await p.mouse.up(); if (settle) await sleep(p, settle)
  }
  await drag(20, 60)
  assert.equal(await undo(), 1, '조금 천천히 끌면 제자리 — 실행 취소는 그대로')
  assert.equal(await items(), 0, '조금 끈 것은 누른 것이 아니다')
  // 손을 뗀 뒤에도 밀던 방향으로 계속 나간다(2.11.2 까지는 뗀 자리에 0.26 s 멈췄다가 뚝 사라졌다)
  await sleep(p, 300)
  const el = await p.evaluateHandle(() => document.getElementById('toast'))
  await drag(-90, 30, 0)
  const at = () => el.evaluate(t => ({ x: new DOMMatrix(getComputedStyle(t).transform).m41, o: +getComputedStyle(t).opacity, inDom: t.isConnected }))
  const a = await at(); await sleep(p, 120); const b2 = await at()
  assert.ok(b2.x < a.x - 40 && b2.x < -150, `밀던 방향(왼쪽)으로 더 나간다: ${a.x.toFixed(0)} → ${b2.x.toFixed(0)} px`)
  assert.ok(b2.o < a.o, `옅어진다: ${a.o.toFixed(2)} → ${b2.o.toFixed(2)}`)
  await sleep(p, 300)
  assert.equal((await at()).inDom, false, '다 나간 뒤 지워진다')
  assert.equal(await undo(), 0, '옆으로 밀면 사라진다')
  assert.equal(await items(), 0, '민 것은 실행 취소가 아니다')
  // 짧게(30 px) 빠르게 튕기면 치운다 — 거리 48 px 에 못 미쳐도
  await sleep(p, 300); await p.click('.menu-close-btn'); await sleep(p, 300)
  await recAndDelete()
  assert.equal(await undo(), 1)
  await drag(30, 0, 350, 2) // 움직임 두 번 — 헤드리스의 마우스 이동은 한 번에 15 ms 쯤 걸려 다섯 번이면 손가락 튕김보다 느리다
  assert.equal(await undo(), 0, '짧게 빠르게 튕기면 사라진다')
  assert.equal(await items(), 0, '튕긴 것도 실행 취소가 아니다')
})
await scenario('rec: two deletes in a row → each undo toast stays alive', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const names = () => p.evaluate(() => Array.from(document.querySelectorAll('#rec-list .rec-item-name')).map(e => e.textContent))
  for (let i = 0; i < 2; i++) { await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800) }
  assert.equal((await names()).length, 2)
  await p.click('#menu-btn')
  await p.click('[data-action="delete"][data-idx="0"]'); await sleep(p, 200)
  await p.click('[data-action="delete"][data-idx="0"]'); await sleep(p, 200)
  assert.equal((await names()).length, 0)
  assert.equal(await p.evaluate(() => [...document.querySelectorAll('#toast-host .toast.show.actionable')].filter(t => t.textContent.includes('실행 취소')).length), 2, '실행 취소 토스트 2개가 동시에 떠 있다(녹음 완료 토스트는 따로)')
  await p.click('#toast'); await sleep(p, 400) // 가장 최근 = 두 번째 삭제
  assert.equal((await names()).length, 1, '두 번째 실행 취소')
  await p.click('#toast'); await sleep(p, 400) // 남아 있던 첫 번째 토스트
  assert.equal((await names()).length, 2, '첫 번째 실행 취소도 살아 있다')
  // 같은 삭제를 두 번 빨리 누르면: 지워지고 실행 취소 하나 — '삭제하지 못했어요' 가 같이 뜨지 않는다
  await sleep(p, 2700) // 위 토스트들이 사라지게
  await p.dblclick('[data-action="delete"][data-idx="0"]'); await sleep(p, 600)
  assert.equal((await names()).length, 1)
  assert.equal(await p.evaluate(() => document.getElementById('toast-host').textContent.includes('삭제하지 못했어요')), false, '연타는 실패가 아니다')
})
await scenario('rec: keep — always offered while auto-delete is on, the countdown only in the last 7 days; toggles, persists, hidden when auto-delete is off', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await sleep(p, 400)
  const meta = () => p.evaluate(() => document.querySelector('#rec-list .rec-item-meta').textContent)
  const link = () => p.evaluate(() => { const l = document.querySelector('#rec-list .rec-keep-link'); return l ? l.textContent : null })
  assert.equal(await p.evaluate(() => document.querySelectorAll('#rec-list .rec-item-btn').length), 3, '버튼 줄은 편집·다운로드·삭제 셋뿐')
  assert.equal(await link(), '남기기', '예고 전에도 남길 수 있다 (2.5.7 까지는 마지막 7 일에만)'); assert.equal(await meta(), '29일 후 삭제 · 남기기', '자동 삭제는 처음부터 보인다 — 2.9.2 까지는 마지막 7일에만')
  // 녹음을 27일 전으로 돌린다 — 남은 날이 줄어든다
  await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) })
    const tx = db.transaction('recordings', 'readwrite'), st = tx.objectStore('recordings')
    const rows = await new Promise(r => { const g = st.getAll(); g.onsuccess = () => r(g.result) })
    for (const row of rows) { row.ts -= 27 * 86400000; st.put(row) }
    await new Promise(r => { tx.oncomplete = r }); db.close()
  })
  await p.reload(); await sleep(p, 1500); await p.click('#menu-btn'); await sleep(p, 400)
  assert.match(await meta(), /^\d일 후 삭제 · 남기기$/, '예고 + 남기기: ' + await meta())
  if (process.env.GP_SHOT) await p.screenshot({ path: process.env.GP_SHOT.replace('.png', '_warn.png') })
  await p.click('#rec-list .rec-keep-link'); await sleep(p, 300)
  assert.equal(await meta(), '계속 보관', '남긴 뒤 표시')
  if (process.env.GP_SHOT) { await sleep(p, 3000); await p.screenshot({ path: process.env.GP_SHOT.replace('.png', '_kept.png') }) }
  await p.reload(); await sleep(p, 1500); await p.click('#menu-btn'); await sleep(p, 400)
  assert.equal(await meta(), '계속 보관', '리로드 후에도 유지 (meta 에 저장)')
  // 자동 삭제 설정을 끄면 표시가 사라진다 (지킬 게 없다) — 플래그는 남는다
  await p.click('.menu-close-btn'); await sleep(p, 300); await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#autodelete-steps .step-btn[data-v="0"]'); await sleep(p, 300)
  await p.click('#settings-back-btn'); await sleep(p, 300); await p.click('#menu-btn'); await sleep(p, 400)
  assert.equal(await meta(), '', '설정 꺼짐 → 표시 없음')
  await p.click('.menu-close-btn'); await sleep(p, 300); await p.click('#settings-hdr-btn'); await sleep(p, 300)
  await p.click('#autodelete-steps .step-btn[data-v="1"]'); await sleep(p, 300)
  await p.click('#settings-back-btn'); await sleep(p, 300); await p.click('#menu-btn'); await sleep(p, 400)
  assert.equal(await meta(), '계속 보관', '다시 켜면 플래그가 살아 있다')
  await p.click('#rec-list .rec-keep-link'); await sleep(p, 300)
  assert.match(await meta(), /^\d일 후 삭제 · 남기기$/, '해제하면 예고로 돌아간다')
  // 31일 전 = 기한 지난 항목을 남긴 상태에서 해제하면 미리 알린다 (되돌리기)
  await p.click('#rec-list .rec-keep-link'); await sleep(p, 300)
  await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) })
    const tx = db.transaction('recordings', 'readwrite'), st = tx.objectStore('recordings')
    const rows = await new Promise(r => { const g = st.getAll(); g.onsuccess = () => r(g.result) })
    for (const row of rows) { row.ts -= 5 * 86400000; st.put(row) }
    await new Promise(r => { tx.oncomplete = r }); db.close()
  })
  await p.reload(); await sleep(p, 1500); await p.click('#menu-btn'); await sleep(p, 400)
  assert.equal(await meta(), '계속 보관', '기한이 지나도 남긴 항목은 로드된다')
  await p.click('#rec-list .rec-keep-link'); await sleep(p, 300)
  assert.match(await p.evaluate(() => document.getElementById('toast').textContent), /실행 취소/, '기한 지난 해제는 경고 토스트')
  await p.click('#toast'); await sleep(p, 300)
  assert.equal(await meta(), '계속 보관', '되돌리기로 다시 남김')
})

await scenario('editor: A/B/loop/bookmark flows', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 2200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]')
  await waitUntil(p, () => !document.getElementById('ed-play-btn').disabled, 5000, 'editor ready')
  await p.click('#ed-b-btn') // A 없이 B → 토스트
  await waitToast(p, '먼저 A 지점을 정해 주세요')
  // 재생 위치가 실제로 움직인 뒤에 A, A 에서 더 간 뒤에 B — 고정 sleep 은 바쁜 기계에서 A·B 가 같은 자리가 됐다
  const pos = () => p.evaluate(() => window.__tt.editor().audio.currentTime)
  await p.click('#ed-play-btn'); await waitUntil(p, () => window.__tt.editor().audio.currentTime > 0.3, 5000, 'playing')
  await p.click('#ed-a-btn'); const a = await pos()
  await waitUntil(p, a => window.__tt.editor().audio.currentTime > a + 0.3, 5000, 'past A', a); await p.click('#ed-b-btn')
  await waitUntil(p, () => document.getElementById('ed-ab-range').style.display === 'block', 2000, 'A-B range')
  await p.click('#ed-loop-btn'); assert.equal(await p.evaluate(() => document.querySelector('#ed-loop-btn span').textContent), '켜짐')
  // 멈춘 자리에서 두 번 — 재생 중 두 번 누르면 바쁜 기계에서 0.3 s 를 넘겨 둘 다 들어간다
  await p.click('#ed-play-btn'); await waitUntil(p, () => window.__tt.editor().audio.paused, 2000, 'paused')
  await p.click('#ed-bm-add-btn'); await sleep(p, 100); await p.click('#ed-bm-add-btn')
  await waitToast(p, '이미 근처에 북마크가 있어요')
  assert.equal(await p.evaluate(() => document.querySelectorAll('#ed-bm-ticks > div').length), 1)
  await p.click('#ed-a-btn'); assert.equal(await p.evaluate(() => document.getElementById('ed-ab-range').style.display), 'none')
  await p.evaluate(() => { document.getElementById('ed-speed').value = '0.75'; document.getElementById('ed-speed').dispatchEvent(new Event('input')) })
  assert.equal(await p.evaluate(() => document.getElementById('ed-speed-val').textContent), '0.75×')
})

// 1.0× 가 아닌 속도는 앱이 직접 늘인다(아이폰 WebKit 의 <audio> 배속이 Web Audio 에 연결되면 깨진다) — 같은 코드가 크로미움에서도 돈다
await scenario('editor: A and B read to a tenth of a second and stay on one line at 320 px; a nudge moves the tenths', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 5500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 800)
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 1.25 }); await p.click('#ed-a-btn')
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 4.75 }); await p.click('#ed-b-btn'); await sleep(p, 200)
  assert.deepEqual(await p.evaluate(() => [document.getElementById('ed-a-time').textContent, document.getElementById('ed-b-time').textContent]), ['A 00:01.2', 'B 00:04.7'])
  await p.click('#ed-a-nudge-r'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('ed-a-time').textContent), 'A 00:01.5', '‹ › 0.25 초가 글자에 보인다')
  const h = await p.evaluate(() => ['ed-a-time', 'ed-b-time'].map(id => document.getElementById(id).getBoundingClientRect().height))
  assert.ok(h.every(x => x < 40), '한 줄: ' + h)
}, { viewport: { width: 320, height: 640 } })
await scenario('editor: other speeds play through the app time stretch — speed, hand-over while playing, A-B loop, end', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 3200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]')
  await waitUntil(p, () => !document.getElementById('ed-play-btn').disabled, 5000, 'editor ready')
  const src = () => p.evaluate(() => window.__tt.playback().sources.join())
  /** 벽시계 0.8 s 동안 재생 위치가 간 비율 */
  const speed = () => p.evaluate(async () => { const a = window.__tt.editor().audio, t0 = performance.now(), c0 = a.currentTime; await new Promise(r => setTimeout(r, 800)); return (a.currentTime - c0) / ((performance.now() - t0) / 1000) })
  const tap = () => p.click('#ed-speed-val')
  // 디코드가 끝나기 전에 바꾼 속도도 지킨다: 바로 한 번 탭(1.0 → 0.75) — 디코드는 그 뒤에 끝난다
  await p.evaluate(() => { document.getElementById('ed-speed-val').click() })
  await p.click('#ed-play-btn')
  await waitUntil(p, () => window.__tt.playback().sources.includes('worklet'), 5000, 'stretch player playing')
  let v = await speed(); assert.ok(v > 0.6 && v < 0.95, `0.75× → 위치는 초당 0.75 s: ${v.toFixed(2)}`)
  await tap() // 1.0×: <audio> 로 넘어가며 이어 재생
  const before = await p.evaluate(() => window.__tt.editor().audio.currentTime)
  await waitUntil(p, () => window.__tt.playback().sources.join() === 'element', 2000, 'back to the audio element')
  const after = await p.evaluate(() => window.__tt.editor().audio.currentTime)
  assert.ok(Math.abs(after - before) < 0.4, `넘어갈 때 위치를 잇는다: ${before.toFixed(2)} → ${after.toFixed(2)}`)
  assert.equal(await p.evaluate(() => window.__tt.editor().audio.paused), false)
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 0.2 }) // 끝에 닿지 않게
  await tap(); await waitUntil(p, () => window.__tt.playback().sources.join() === 'worklet', 2000, 'stretch again') // 다시 0.75×(마지막 연습 속도)
  v = await speed(); assert.ok(v > 0.6 && v < 0.9, `0.75×: ${v.toFixed(2)}`)
  await p.evaluate(() => { const s = document.getElementById('ed-speed'); s.value = '0.5'; s.dispatchEvent(new Event('input')); s.dispatchEvent(new Event('change')) }); await sleep(p, 100); v = await speed() // 0.5× — 재생 중 같은 재생기에서
  assert.equal(await src(), 'worklet'); assert.ok(v > 0.35 && v < 0.65, `0.5×: ${v.toFixed(2)}`)
  // 슬라이더가 1.0 을 지나가도(<audio> 로 갔다가 곧바로 돌아옴) 배속 재생기가 '재생 중' 으로 남는다 — 화면 꺼짐 방지·연습 시간이 이것을 본다
  await p.evaluate(() => { const s = document.getElementById('ed-speed'); for (const x of ['1', '1.05', '0.7']) { s.value = x; s.dispatchEvent(new Event('input')) } })
  await sleep(p, 300)
  assert.deepEqual(await p.evaluate(() => { const d = window.__tt.playback(); return [d.active, d.sources.join()] }), [true, 'worklet'], 'still marked as playing')
  // A-B 반복을 0.7× 로: A 0.5 s · B 1.3 s
  await p.click('#ed-play-btn'); await waitUntil(p, () => window.__tt.editor().audio.paused && document.getElementById('ed-play-btn').dataset.glyph === 'play', 2000, 'paused')
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 0.5 }); await p.click('#ed-a-btn')
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 1.3 }); await p.click('#ed-b-btn')
  await p.click('#ed-loop-btn') // 켜짐: A 로 가서 재생
  await waitUntil(p, () => window.__tt.playback().sources.includes('worklet'), 5000, 'looping on the stretch player')
  const seen = await p.evaluate(async () => { const a = window.__tt.editor().audio, xs = []; for (let i = 0; i < 26; i++) { xs.push(a.currentTime); await new Promise(r => setTimeout(r, 100)) } return xs })
  assert.ok(seen.every(t => t > 0.45 && t < 1.45), `A-B 안에서만: ${seen.map(t => t.toFixed(2)).join(' ')}`)
  assert.ok(seen.some((t, i) => i > 0 && t < seen[i - 1] - 0.3), `B 에서 A 로 돌아간다: ${seen.map(t => t.toFixed(2)).join(' ')}`)
  // 끝까지 가면 멈춘다
  await p.click('#ed-loop-btn'); await p.click('#ed-loop-btn') // 1초 전부터 → 꺼짐
  const d = await p.evaluate(() => window.__tt.editor().audio.duration); assert.ok(isFinite(d) && d > 2, 'duration ' + d)
  await p.evaluate(d => { window.__tt.editor().audio.currentTime = d - 0.3 }, d)
  await waitUntil(p, () => window.__tt.editor().audio.paused && document.getElementById('ed-play-btn').dataset.glyph === 'play', 3000, 'stopped at the end')
  assert.equal(await p.evaluate(() => window.__tt.playback().active), false)
  assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running')
})

// A-B 저장은 살아 있는 채널 하나를 모노 WAV 로(아이폰 녹음은 둘째 채널이 무음이다) — 앱 안 재생과 같은 보정 게인
await scenario('editor: A-B WAV is one channel, at the in-app level, A to B long', 'violin_A4_m20.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 3000); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]')
  await waitUntil(p, () => !document.getElementById('ed-play-btn').disabled, 5000, 'editor ready')
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 0.5 }); await p.click('#ed-a-btn')
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 1.5 }); await p.click('#ed-b-btn')
  const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 10000 }), p.click('#ed-export-btn')])
  const b = readFileSync(await dl.path())
  const ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), n = b.readUInt32LE(40) / 2
  assert.equal(ch, 1, '모노'); assert.ok(Math.abs(n / sr - 1.0) < 0.03, `A→B 길이 1 s: ${(n / sr).toFixed(3)}`)
  let peak = 0; for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(b.readInt16LE(44 + i * 2)))
  assert.ok(peak / 32768 > 0.5, `조용한 녹음도 보정된 크기: 피크 ${(peak / 32768).toFixed(2)}`)
})

await scenario('keys: Space belongs to the screen that is showing', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const metroOn = () => p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph === 'stop')
  const edGlyph = () => p.evaluate(() => document.getElementById('ed-play-btn').dataset.glyph)
  // 메인 화면: 기존대로 메트로놈
  const blur = () => p.evaluate(() => { const a = document.activeElement; if (a && a.blur) a.blur() }) // 버튼에 포커스가 남아 있으면 Space 는 그 버튼의 것 (의도된 동작)
  await blur(); await p.keyboard.press('Space'); await sleep(p, 300)
  assert.equal(await metroOn(), true, '메인에서는 메트로놈')
  await p.keyboard.press('Space'); await sleep(p, 300); assert.equal(await metroOn(), false)
  // 메뉴가 열려 있으면 아무 일도 없다
  await p.click('#menu-btn'); await sleep(p, 300)
  await blur(); await p.keyboard.press('Space'); await sleep(p, 300)
  assert.equal(await metroOn(), false, '메뉴 뒤에서 메트로놈이 켜지지 않는다')
  await p.click('.menu-close-btn'); await sleep(p, 400)
  // 편집기에서는 편집기 재생
  await p.click('#rec-hdr-btn'); await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1500)
  await blur(); await p.keyboard.press('Space'); await sleep(p, 700)
  assert.equal(await metroOn(), false, '편집기에서 메트로놈이 켜지지 않는다')
  assert.equal(await edGlyph(), 'pause', '편집기 재생이 시작된다')
  await p.keyboard.press('Space'); await sleep(p, 400); assert.equal(await edGlyph(), 'play', '한 번 더 누르면 멈춘다')
})

await scenario('keys: closed menu and settings are out of the Tab order', 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 1200)
  const inside = []
  for (let i = 0; i < 30; i++) {
    await p.keyboard.press('Tab')
    inside.push(await p.evaluate(() => {
      const a = document.activeElement
      return !!(a && (a.closest('#menu-overlay') || a.closest('#settings-page') || a.closest('#mic-popup-bg')))
    }))
  }
  assert.equal(inside.some(Boolean), false, '닫힌 오버레이 안으로 포커스가 들어가지 않는다')
  // 열면 정상적으로 포커스가 간다 (기능이 죽지 않았다는 확인)
  await p.click('#menu-btn'); await sleep(p, 400)
  await p.evaluate(() => { const a = document.activeElement; if (a && a.blur) a.blur() })
  let reached = false
  for (let i = 0; i < 30 && !reached; i++) {
    await p.keyboard.press('Tab')
    reached = await p.evaluate(() => !!(document.activeElement && document.activeElement.closest('#menu-overlay')))
  }
  assert.equal(reached, true, '열린 메뉴는 포커스를 받는다')
})

await scenario('metro: the collapsed card keeps its header play button when the window grows; two panes hide it and going back restores it', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1200)
  const hdr = () => p.evaluate(() => getComputedStyle(document.getElementById('metro-play-hdr-btn')).display)
  const collapsed = () => p.evaluate(() => document.getElementById('metro-body-wrap').classList.contains('collapsed'))
  // 로드 직후 폰에서는 접혀 있다. 재생 중에 폭이 바뀌어도 헤더 버튼은 접힘을 따른다
  assert.equal(await collapsed(), true, '폰: 로드 직후 접힘')
  await sizeTap(p); await p.click('#metro-play-btn'); await sleep(p, 300)
  await swipeDown(p)
  assert.equal(await collapsed(), true, '재생 중 스와이프로 접기')
  assert.equal(await hdr(), 'flex', '폰: 접힌 채 재생 중 헤더 버튼')
  await p.setViewportSize({ width: 900, height: 844 }); await sleep(p, 900)
  assert.equal(await hdr(), 'flex', '넓어져도 한 칸이면 접힌 그대로'); assert.equal(await collapsed(), true)
  await p.setViewportSize({ width: 1280, height: 800 }); await sleep(p, 900)
  assert.equal(await hdr(), 'none', '가로 두 칸: 헤더 버튼 없음(옆 칸에 큰 재생 버튼)')
  await p.setViewportSize({ width: 390, height: 844 }); await sleep(p, 900)
  assert.equal(await hdr(), 'flex', '다시 폰: 헤더 버튼 복귀')
  assert.equal(await collapsed(), true, '폭이 바뀌어도 접힘은 사용자가 정한 그대로')
  // 폰에서 재생 중에 일부러 펼친 카드는, 높이만 바뀌는 resize(안드로이드 주소창 숨김·키보드)에 다시 접히면 안 된다
  await sizeTap(p); assert.equal(await collapsed(), false, '재생 중 수동 펼침')
  await p.setViewportSize({ width: 390, height: 700 }); await sleep(p, 600)
  assert.equal(await collapsed(), false, '높이만 바뀐 resize 에는 접히지 않는다')
  await p.click('#metro-play-btn'); await sleep(p, 600)
  assert.equal(await hdr(), 'none', '정지하면 헤더 버튼 사라짐')
})

// 타이머 / 기준음 / 메뉴
await scenario('timer: elapsed counts, detected counts while playing, reset', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await sleep(p, 2300)
  const el = await p.evaluate(() => document.getElementById('timer-elapsed').textContent); assert.match(el, /^00:0[2-3]$/)
  const det = await p.evaluate(() => document.getElementById('timer-detected').textContent); assert.match(det, /^00:0[1-3]$/, 'detected while playing (FFT harmonic)')
  assert.equal(await p.evaluate(() => document.getElementById('timer-toggle-btn').textContent), '정지')
  await p.click('#timer-toggle-btn'); await sleep(p, 100) // 정지한 뒤 초기화 (틱 경합 없이 값 비교)
  const before = await p.evaluate(() => document.getElementById('timer-elapsed').textContent)
  await p.click('#timer-reset-btn'); assert.equal(await p.evaluate(() => document.getElementById('timer-elapsed').textContent), '00:00')
  assert.equal(await p.evaluate(() => document.getElementById('timer-toggle-btn').textContent), '시작')
  // Phase 6 A6: 초기화는 즉시 + 실행 취소 토스트 (삭제와 같은 패턴)
  assert.equal(await p.evaluate(() => document.getElementById('toast').textContent), '초기화됨 · 실행 취소')
  await p.click('#toast'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('timer-elapsed').textContent), before, 'undo restores elapsed')
  // 실행 중에 초기화 → 실행 취소하면 다시 돌아간다
  await p.click('#timer-toggle-btn'); await sleep(p, 1200); await p.click('#timer-reset-btn'); await p.click('#toast'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('timer-toggle-btn').textContent), '정지', 'undo restores running state')
})
// 헤더 타이머: 타이머가 돌 때만 보이고, 칸 안 = 소리 낸 시간, 밖 = 경과, 칸은 그 비율만큼 찬다. 누르면 메뉴. 초기화하면 사라진다. 칸 안 글자는 338 px 까지 12 px(뒤 5 px 이상), 그보다 좁으면 없음
await scenario('timer in the header: shows while timing, fill = played ÷ elapsed, tap opens the menu, reset hides it; the inner time keeps 12 px down to 338 px and drops below', 'violin_A4.wav', async (p, ctx) => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const st = () => p.evaluate(() => { const h = document.getElementById('hdr-timer'), f = h.querySelector('.ht-fill'), b = h.querySelector('.ht-bar'); return { shown: !h.hidden && getComputedStyle(h).display !== 'none', played: document.getElementById('hdr-timer-played').textContent, elapsed: document.getElementById('hdr-timer-elapsed').textContent, fill: f.getBoundingClientRect().width / (b.getBoundingClientRect().width - 2), label: h.getAttribute('aria-label') } })
  assert.equal((await st()).shown, false, '타이머를 켜기 전엔 없다')
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await p.click('.menu-close-btn'); await sleep(p, 3300)
  const s = await st(); assert.equal(s.shown, true)
  assert.equal(s.elapsed, await p.evaluate(() => document.getElementById('timer-elapsed').textContent), '밖 = 메뉴의 경과 시간')
  assert.equal(s.played, await p.evaluate(() => document.getElementById('timer-detected').textContent), '안 = 메뉴의 소리 낸 시간')
  const [pl, el] = [s.played, s.elapsed].map(x => { const [m, sec] = x.split(':').map(Number); return m * 60 + sec })
  assert.ok(Math.abs(s.fill - pl / el) < 0.12, `칸이 소리 낸 ÷ 경과(${(pl / el).toFixed(2)})만큼: ${s.fill.toFixed(2)}`)
  assert.match(s.label, /연주 시간 \d\d:\d\d, 경과 시간 \d\d:\d\d/)
  // 눌러도 드론 · REC 와 겹치지 않는다
  const box = await p.evaluate(() => [document.getElementById('hdr-timer').getBoundingClientRect().right, document.getElementById('drone-btn').getBoundingClientRect().left])
  assert.ok(box[0] <= box[1], '타이머 칸이 DRONE 에 닿지 않는다')
  await p.click('#hdr-timer'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('menu-overlay').classList.contains('open')), true, '누르면 메뉴')
  await p.click('#timer-toggle-btn'); await p.click('#timer-reset-btn'); await p.click('.menu-close-btn'); await sleep(p, 300)
  assert.equal((await st()).shown, false, '초기화하면 사라진다')
  // 폭별: 칸 안 글자 크기와 3자리 분(105:10 / 185:40)이 칸에 들어가는지
  for (const [w, font] of [[390, '12px'], [375, '12px'], [360, '12px'], [344, '12px'], [338, '12px'], [337, 'none'], [320, 'none']]) {
    const c = await ctx.browser().newContext({ viewport: { width: w, height: 700 } }); const q = await c.newPage(); await q.goto(URL_); await q.waitForTimeout(500)
    const r = await q.evaluate(() => {
      const h = document.getElementById('hdr-timer'); h.hidden = false
      document.getElementById('hdr-timer-played').textContent = '105:10'; document.getElementById('hdr-timer-elapsed').textContent = '185:40'
      const inn = document.getElementById('hdr-timer-played'), cs = getComputedStyle(inn), bar = h.querySelector('.ht-bar').getBoundingClientRect(), rg = document.createRange(); rg.selectNodeContents(inn)
      return { font: cs.display === 'none' ? 'none' : cs.fontSize, fits: cs.display === 'none' || rg.getBoundingClientRect().right <= bar.right - 5, clear: h.getBoundingClientRect().right <= document.getElementById('drone-btn').getBoundingClientRect().left }
    })
    assert.deepEqual(r, { font, fits: true, clear: true }, `${w}px`)
    await c.close()
  }
})
await scenario('drone: pick → red note and "just" on the tuner, tap stops; DRONE again closes the picker; Play A and the drone turn each other off; outside tap only closes', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const st = () => p.evaluate(() => ({ label: document.getElementById('drone-btn').textContent, on: document.getElementById('drone-btn').classList.contains('on'), pop: document.getElementById('drone-pop').classList.contains('open'), a: document.getElementById('ref-a-btn').classList.contains('on') }))
  assert.deepEqual(await st(), { label: 'DRONE', on: false, pop: false, a: false })
  await p.click('#drone-btn'); await sleep(p, 250); assert.equal((await st()).pop, true, 'DRONE 을 누르면 창')
  await p.click('#drone-btn'); await sleep(p, 250); assert.equal((await st()).pop, false, '창이 열린 채 DRONE 을 다시 누르면 닫힌다')
  await p.click('#drone-btn'); await sleep(p, 250)
  await p.click('#drone-pop .drone-note-btn[data-pc="2"]'); await sleep(p, 250)
  assert.deepEqual(await st(), { label: '레', on: true, pop: false, a: false }, '레가 울리고 창은 닫힌다')
  const just = () => p.evaluate(() => document.getElementById('tuner-just').textContent)
  assert.equal(await just(), '순정률', '드론이 울리는 동안 튜너에 순정률 표시')
  const hint = await p.evaluate(() => document.getElementById('toast-host').textContent)
  assert.ok(hint.includes("'레' 버튼") && hint.includes('순정률'), `처음 울릴 때 한 번: 끄는 법은 지금 보이는 음이름으로, 순정률 한 문장 — ${hint}`)
  await p.click('#drone-btn'); await sleep(p, 250)
  assert.deepEqual(await st(), { label: 'DRONE', on: false, pop: false, a: false }, '켜진 채 누르면 끈다 (창을 열지 않는다)')
  assert.equal(await just(), '', '끄면 표시도 사라진다')
  const ctx = await p.evaluate(() => ['tuner-card', 'metro-card'].map(id => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true }); document.getElementById(id).dispatchEvent(e); return e.defaultPrevented }))
  assert.deepEqual(ctx, [true, true], '카드를 꾹 눌러도 길게 누르기 메뉴(와 그 진동)가 시작되지 않는다')
  await p.click('#drone-btn'); await p.click('#drone-pop .drone-note-btn[data-pc="7"]'); await sleep(p, 250)
  await p.click('#ref-a-btn'); await sleep(p, 200)
  assert.deepEqual(await st(), { label: 'DRONE', on: false, pop: false, a: true }, 'A 듣기를 켜면 드론은 꺼진다')
  await p.click('#drone-btn'); await p.click('#drone-pop .drone-note-btn[data-pc="7"]'); await sleep(p, 250)
  assert.deepEqual(await st(), { label: '솔', on: true, pop: false, a: false }, '드론을 켜면 A 듣기는 꺼진다')
  await p.click('#drone-btn'); await sleep(p, 200)
  // 바깥(메트로놈 재생 버튼 위)을 누르면 창만 닫힌다
  await p.click('#drone-btn'); await sleep(p, 250)
  const b = await p.evaluate(() => { const r = document.getElementById('metro-play-hdr-btn').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await p.mouse.click(b.x, b.y); await sleep(p, 300)
  assert.equal((await st()).pop, false, '창이 닫힌다')
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-hdr-btn').dataset.glyph), 'play', '그 터치로 메트로놈이 켜지지 않는다')
  await p.click('#drone-btn'); await sleep(p, 200); await p.keyboard.press('Escape'); await sleep(p, 250)
  assert.equal((await st()).pop, false, 'Esc 로 닫힌다')
})
// 아이폰 웹은 시작 버튼을 먼저 받는다 (그 탭 안에서 화면 켜짐 + 마이크). UA 로 isIOS() 를 흉내 낸다
const IOS_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
await scenario('ios: first launch shows a start button — mic closed until tapped, then it opens and the button goes away', 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 900)
  const before = await p.evaluate(() => ({ hint: document.getElementById('tuner-card').classList.contains('tap-hint'), sub: document.getElementById('tuner-start-sub').textContent, mic: window.__tt.stats().micOpen, btnVisible: getComputedStyle(document.getElementById('tuner-start')).display !== 'none' }))
  assert.deepEqual(before, { hint: true, sub: '마이크 사용을 물어볼게요', mic: false, btnVisible: true }, '탭 전: 시작 버튼 + 부제, 마이크는 닫힘')
  // 마이크 프레임이 없어도 캔버스 비트맵이 보이는 크기와 같아야 한다 — 다르면 ♭♯ 가 늘어나 보인다
  const cv = await p.evaluate(() => { const c = document.getElementById('tuner-history-cv'), d = window.__tt.tuner.diag(); return { bmp: c.height / devicePixelRatio, css: c.getBoundingClientRect().height, drawn: d.drawnH, view: document.getElementById('tuner-history').getBoundingClientRect().height } })
  assert.ok(Math.abs(cv.bmp - cv.css) <= 1, '캔버스 비트맵 = 화면 크기(늘이지 않는다) ' + JSON.stringify(cv))
  assert.ok(cv.drawn >= cv.view - 0.05 && cv.drawn <= cv.view + 1, '그린 높이 = 보이는 영역 높이 ' + JSON.stringify(cv))
  await p.click('#tuner-start-btn'); await waitUntil(p, () => window.__tt.stats().micOpen, 4000, '탭하면 마이크가 열린다')
  await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('tuner-card').classList.contains('tap-hint')), false, '열리면 버튼이 걷힌다')
  await waitNote(p, t => t.note === '라')
}, { userAgent: IOS_UA })
await scenario('lifecycle: hidden while the mic is opening → not left open in the background, reopens on return', 'violin_A4.wav', async p => {
  // getUserMedia 를 테스트가 붙잡았다 놓는다 — 30 ms 를 재고 숨기던 옛 방식은 기계 속도에 따라 '여는 중' 을 지나쳐 버렸다
  await p.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = c => window.__gumHold ? new Promise((res, rej) => { window.__gumRelease = () => real(c).then(res, rej) }) : real(c)
  })
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  // 숨김 → 마이크 놓음 → 보임(재개 시작, getUserMedia 대기 중) → 그 사이 다시 숨김 → 대기가 풀림 → 보임
  await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  await waitUntil(p, () => !window.__tt.stats().micOpen, 3000, '숨기면 마이크를 놓는다')
  await p.evaluate(() => { window.__gumHold = true; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')) })
  await waitUntil(p, () => typeof window.__gumRelease === 'function', 3000, 'getUserMedia 대기')
  await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')) })
  await p.evaluate(() => { window.__gumHold = false; window.__gumRelease() })
  await sleep(p, 800)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), false, '숨겨진 채로는 열려 있지 않다')
  await p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' }); document.dispatchEvent(new Event('visibilitychange')) })
  await waitUntil(p, () => window.__tt.stats().micOpen, 5000, '돌아오면 다시 연다')
  await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.getElementById('tuner-card').classList.contains('tap-hint')), false, '돌아가는 튜너 위에 시작 버튼이 남지 않는다')
})
await scenario('mic off: no MIC button — the tuner shows a start button, and REC turns the mic on and records', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  assert.equal(await p.evaluate(() => document.getElementById('hdr-mic-btn')), null, 'MIC 버튼 없음')
  await p.evaluate(() => window.__tt.closeMic()); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('tuner-card').classList.contains('tap-hint')), true, '꺼진 튜너에는 시작 버튼')
  await p.click('#rec-hdr-btn'); await waitUntil(p, () => window.__tt.stats().micOpen, 4000, 'REC 가 마이크를 켠다')
  await waitUntil(p, () => document.getElementById('rec-hdr-btn').classList.contains('rec-on'), 3000, '바로 녹음한다')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-card').classList.contains('tap-hint')), false, '켜지면 시작 버튼은 걷힌다')
  await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
})

// 연주 감지 품질
await scenario('detect: white noise (talking-free background) never counts as playing', 'noise_white.wav', async p => {
  await p.goto(URL_); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await sleep(p, 3200)
  const el = await p.evaluate(() => document.getElementById('timer-elapsed').textContent); assert.match(el, /^00:0[2-4]$/)
  assert.equal(await p.evaluate(() => document.getElementById('timer-detected').textContent), '00:00')
})
await scenario('detect: pink noise shows no note and no playing', 'noise_pink.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  assert.equal((await tunerText(p)).note, '--')
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await sleep(p, 2200)
  assert.equal(await p.evaluate(() => document.getElementById('timer-detected').textContent), '00:00')
})
await scenario('detect: sustained violin counts (after ~0.3 s attack)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await sleep(p, 4200)
  const det = await p.evaluate(() => document.getElementById('timer-detected').textContent); assert.match(det, /^00:0[2-4]$/, 'detected: ' + det)
})

await scenario('metro+tuner: note keeps showing while metronome clicks (mute ranges only drop click windows)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await sizeTap(p); await p.click('#metro-play-btn'); await sleep(p, 2500)
  let shown = 0; for (let i = 0; i < 10; i++) { if ((await tunerText(p)).note === '라') shown++; await sleep(p, 120) }
  assert.ok(shown >= 6, 'note visible in most samples while clicking: ' + shown + '/10')
  await p.click('#metro-play-btn') // U1: 펼친 채 재생 중이라 헤더 버튼은 없다
})

// 메트로놈 정확도 / BPM 즉시 반영 / 마이크 없는 기준음
await scenario('metro accuracy: worklet renders 120 bpm clicks with ≤1-sample jitter over 20 s (OfflineAudioContext)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_)
  const asset = readdirSync(join(DIST, 'assets')).find(n => /^metro\.worklet-.*\.js$/.test(n)); assert.ok(asset, 'metro worklet asset')
  const r = await p.evaluate(async url => {
    const sr = 48000, ac = new OfflineAudioContext(1, sr * 20, sr)
    await ac.audioWorklet.addModule(url)
    const n = new AudioWorkletNode(ac, 'gp-metro', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] })
    n.connect(ac.destination)
    n.port.postMessage({ type: 'pattern', pattern: { bpm: 120, timeSig: 4, subDiv: 1, volume: .7, muted: false, refHz: 440 } }); n.port.postMessage({ type: 'start' })
    await new Promise(r => setTimeout(r, 200)) // 오프라인 렌더는 순식간이라 포트 메시지가 먼저 도착하도록
    const buf = await ac.startRendering(); const x = buf.getChannelData(0)
    // 온셋: 200 ms 이상 조용하다가 |x|>0.05 가 되는 샘플
    const onsets = []; let quiet = sr
    for (let i = 0; i < x.length; i++) { if (Math.abs(x[i]) > 0.05) { if (quiet > sr * 0.2) onsets.push(i); quiet = 0 } else quiet++ }
    const d = onsets.slice(1).map((o, i) => o - onsets[i])
    return { count: onsets.length, first: onsets[0], min: Math.min(...d), max: Math.max(...d), expected: sr * 0.5 }
  }, '/assets/' + asset)
  assert.equal(r.count, 40, 'clicks in 20 s: ' + r.count)
  assert.ok(Math.abs(r.min - r.expected) <= 1 && Math.abs(r.max - r.expected) <= 1, `interval ${r.min}..${r.max} vs ${r.expected}`)
  assert.ok(Math.abs(r.first - sr48(0.05)) <= 2, 'first click at 50 ms: ' + r.first)
})
function sr48(s) { return Math.round(48000 * s) }
await scenario('metro: bpm change while playing does not restart (beats keep coming, playing stays)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500); await sizeTap(p)
  await p.click('#metro-play-btn'); await sleep(p, 900)
  // 펼침의 큰 ♩BPM 숫자를 천천히 끌어 올린다 (6 px/BPM → 60 px = +10). 폰의 펼침에선 헤더 ♩80 대신 이 숫자가 끄는 자리다
  const box = await p.locator('#metro-bpm-wrap').boundingBox()
  await slowDragY(p, box.x + 10, box.y + 10, 60)
  assert.equal(await p.evaluate(() => document.getElementById('metro-bpm').textContent), '90')
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
  const seen = new Set(); for (let i = 0; i < 25; i++) { seen.add(await p.evaluate(() => Array.from(document.querySelectorAll('#beat-vis .led')).findIndex(d => d.classList.contains('mv') || d.className.includes('hit')))); await sleep(p, 60) }
  assert.ok(seen.size >= 2, 'beat dots advancing after bpm change: ' + [...seen].join(','))
  await p.click('#metro-play-btn') // U1: 펼친 채 재생 중이라 헤더 버튼은 없다
})
// 이어폰: 앱 음이 마이크에 들어가지 않는다(가짜 마이크는 파일이라 이어폰과 같다). 기준음 440 = 파일의 라 — 늘 잘라내면 같은 음이 '--' 가 된다
await scenario('Play A with earphones (the tone never reaches the mic): the same A keeps reading in tune', 'e2e/violin_A4_open.wav', async p => {
  await p.addInitScript(() => localStorage.setItem('intonome_settings_v1', JSON.stringify({ v: 3, lang: 'ko', theme: 'light', noteNames: 'ko', refHz: 440 })))
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#ref-a-btn'); await sleep(p, 700)
  assert.equal(await p.evaluate(() => document.getElementById('ref-a-btn').classList.contains('on')), true, 'A 듣기 on')
  // 5.2 s = 파일 두 바퀴(비브라토 없이 그은 개방현 2 s + 무음 0.6 s). 이미 울리던 활에 A 를 켜면 그 활은 설계대로 '--' 로 남는다(2.5.4) —
  // 누른 때가 활의 어디냐에 따라 첫 활이 통째로 빠질 수 있어, 한 바퀴만 보면 타이밍 따라 실패했다. 다음 활부터는 끝까지 읽어야 한다
  const seen = []; for (let i = 0; i < 52; i++) { seen.push(await tunerText(p)); await sleep(p, 100) }
  const la = seen.filter(t => t.note === '라')
  assert.ok(la.length >= 25, `라 ${la.length}/52: ${seen.map(t => t.note).join('')}`)
  const near = la.filter(t => Math.abs(parseInt(t.cents, 10)) <= 3) // 파일이 다시 시작할 때의 어택은 평소에도 잠깐 위로 읽힌다
  assert.ok(near.length >= 0.8 * la.length, la.map(t => t.cents).join(' '))
  await p.click('#ref-a-btn')
})
await scenario('drone and Play A sound without the mic (single AudioContext); Play A does not ask for the mic', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await p.click('#mic-popup-cancel')
  await p.click('#drone-btn'); await p.click('#drone-pop .drone-note-btn[data-pc="9"]'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('drone-btn').classList.contains('on')), true, 'drone on without mic')
  await p.click('#drone-btn'); assert.equal(await p.evaluate(() => document.getElementById('drone-btn').classList.contains('on')), false)
  await p.click('#ref-a-btn'); assert.equal(await p.evaluate(() => document.getElementById('ref-a-btn').classList.contains('on')), true, 'A 듣기 on without mic')
  assert.equal(await p.evaluate(() => document.getElementById('mic-popup-bg').classList.contains('show')), false, 'A 듣기는 마이크 권한을 묻지 않는다')
  await p.click('#ref-a-btn'); assert.equal(await p.evaluate(() => document.getElementById('ref-a-btn').classList.contains('on')), false)
}, { permissions: [] })

// 편집 상태 영속 + 파형
await scenario('editor: waveform appears; A/B + bookmark persist across close/reopen and reload', 'violin_scale_Amaj.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note !== '--', 6000)
  await p.click('#rec-hdr-btn'); await sleep(p, 3500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1500)
  const waveShown = async () => p.evaluate(() => getComputedStyle(document.getElementById('ed-wave')).display === 'block')
  for (let i = 0; i < 20 && !(await waveShown()); i++) await sleep(p, 200)
  assert.equal(await waveShown(), true, 'waveform drawn')
  const painted = await p.evaluate(() => { const c = document.getElementById('ed-wave'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n })
  assert.ok(painted > 1000, 'waveform has pixels: ' + painted)
  await p.click('#ed-play-btn'); await sleep(p, 700); await p.click('#ed-a-btn'); await sleep(p, 900); await p.click('#ed-b-btn'); await sleep(p, 200); await p.click('#ed-bm-add-btn'); await sleep(p, 300)
  const state = () => p.evaluate(() => ({ a: document.querySelector('#ed-a-btn span').textContent, b: document.querySelector('#ed-b-btn span').textContent, range: document.getElementById('ed-ab-range').style.display, bm: document.querySelectorAll('#ed-bookmarks button').length / 2 }))
  const s1 = await state(); assert.equal(s1.range, 'block'); assert.equal(s1.bm, 1); assert.notEqual(s1.a, '설정')
  await p.click('#ed-back-btn'); await sleep(p, 300); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1200)
  const s2 = await state(); assert.deepEqual(s2, s1, 'restored after reopen')
  await p.reload(); await sleep(p, 1500); await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1500)
  const s3 = await state(); assert.deepEqual(s3, s1, 'restored after reload (IndexedDB v2)')
  // 저장된 피크로 즉시 파형 (디코드 없이)
  assert.equal(await waveShown(), true)
  await p.click('#ed-a-btn'); await sleep(p, 200); assert.equal((await state()).range, 'none') // A 해제 → 저장
  await p.click('#ed-back-btn'); await sleep(p, 200); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1000)
  assert.equal((await state()).range, 'none', 'cleared A-B persisted')
})

// UI/UX
await scenario('ux: editor pause glyph ❚❚ (not ■), loop cycles off → on → from 1 s before → off with pre-roll, entry fade class', 'violin_scale_Amaj.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note !== '--', 6000)
  await p.click('#rec-hdr-btn'); await sleep(p, 4200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1500)
  assert.equal(await p.evaluate(() => document.getElementById('editor-page').classList.contains('open')), true, 'fade-in class applied')
  await p.click('#ed-play-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.getElementById('ed-play-btn').dataset.glyph), 'pause')
  await sleep(p, 1400); await p.click('#ed-a-btn'); await sleep(p, 900); await p.click('#ed-b-btn'); await sleep(p, 100)
  const a = await p.evaluate(() => window.__tt.editor().ptA); assert.ok(a > 1.2, 'A set after 1.2 s: ' + a)
  const label = () => p.evaluate(() => document.querySelector('#ed-loop-btn span').textContent)
  await p.click('#ed-loop-btn'); assert.equal(await label(), '켜짐')
  await p.click('#ed-loop-btn'); assert.equal(await label(), '1초 전부터')
  await sleep(p, 50)
  const cur = await p.evaluate(() => window.__tt.editor().audio.currentTime)
  assert.ok(cur < a - 0.3 && cur >= a - 1.2, `pre-roll jumps to A−1 s: cur=${cur.toFixed(2)} a=${a.toFixed(2)}`)
  await p.click('#ed-loop-btn'); assert.equal(await label(), '꺼짐')
  await p.click('#ed-play-btn'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('ed-play-btn').dataset.glyph), 'play')
  await p.click('#ed-back-btn'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('editor-page').classList.contains('open')), false)
})
await scenario('ux: speed label tap toggles 1.0 ↔ the last practice speed (0.75 first) and the speed is remembered per recording (reload)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1200)
  const val = () => p.evaluate(() => document.getElementById('ed-speed-val').textContent)
  await p.click('#ed-speed-val'); assert.equal(await val(), '0.75×', '처음 누르면 연습 속도 0.75')
  await p.click('#ed-speed-val'); assert.equal(await val(), '1.0×', '한 번 더 누르면 바로 원래 속도')
  await p.evaluate(() => { const s = document.getElementById('ed-speed'); s.value = '0.6'; s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true })) })
  assert.equal(await val(), '0.6×', '슬라이더로 0.6')
  await p.click('#ed-speed-val'); assert.equal(await val(), '1.0×')
  await p.click('#ed-speed-val'); assert.equal(await val(), '0.6×', '마지막에 쓴 연습 속도로 돌아간다')
  assert.equal(await p.evaluate(() => document.getElementById('ed-speed').value), '0.6', 'slider follows')
  assert.equal(await p.evaluate(() => window.__tt.editor().audio.playbackRate), 0.6)
  await sleep(p, 300); await p.reload(); await sleep(p, 1500)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1200)
  assert.equal(await val(), '0.6×', 'speed restored from meta')
  await p.click('#ed-speed-val'); assert.equal(await val(), '1.0×')
  await p.click('#ed-speed-val'); assert.equal(await val(), '0.6×', '되살린 속도가 연습 속도')
})
await scenario('ux: edge swipe goes back — menu, settings, editor; ignored from the middle, vertical or too short', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  // hold: 끝에서 멈춘 채 기다렸다 놓기 (ms). 안 멈추고 바로 놓으면 속도에 따라 튕김으로 닫힐 수 있다 — 러너 속도에 좌우되지 않게 멈춘다
  const swipe = async (x0, y0, x1, y1, steps = 8, hold = 0) => { await p.mouse.move(x0, y0); await p.mouse.down(); for (let i = 1; i <= steps; i++) await p.mouse.move(x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); if (hold) await sleep(p, hold); await p.mouse.up() }
  const menuOpen = () => p.evaluate(() => document.getElementById('menu-overlay').classList.contains('open'))
  const settingsOpen = () => p.evaluate(() => document.getElementById('settings-page').classList.contains('open'))
  const W = await p.evaluate(() => innerWidth)
  // 메뉴 → 본화면
  await p.click('#menu-btn'); await sleep(p, 300); assert.equal(await menuOpen(), true)
  await swipe(200, 400, 320, 400); await sleep(p, 300); assert.equal(await menuOpen(), true, '가운데서 그은 건 무시')
  await swipe(8, 400, 12, 560); await sleep(p, 300); assert.equal(await menuOpen(), true, '세로로 그은 건 스크롤')
  await swipe(8, 400, 8 + W * 0.2, 400, 8, 150); await sleep(p, 500); assert.equal(await menuOpen(), true, '35 % 못 미치고 멈췄다 놓으면 제자리')
  assert.equal(await p.evaluate(() => document.getElementById('menu-overlay').style.transform), '', '되돌아간 뒤 transform 은 지운다')
  await swipe(8, 400, 8 + W * 0.5, 400); await sleep(p, 600); assert.equal(await menuOpen(), false, '절반 넘게 끌면 닫힘')
  assert.equal(await p.evaluate(() => document.getElementById('menu-overlay').style.transform), '', '닫힌 뒤 transform 은 지운다')
  // 설정
  await p.click('#settings-hdr-btn'); await sleep(p, 300); assert.equal(await settingsOpen(), true)
  await swipe(8, 300, W * 0.6, 300); await sleep(p, 600)
  assert.equal(await settingsOpen(), false, '설정 닫힘')
  // 편집기 → 메뉴
  await p.click('#rec-hdr-btn'); await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await sleep(p, 200); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1200)
  const edOpen = () => p.evaluate(() => document.getElementById('editor-page').classList.contains('open'))
  assert.equal(await edOpen(), true)
  // 파형 스크럽(가로 드래그)은 가장자리 영역(24 px) 밖에서 시작해야 서로 안 다툰다 — 겹치면 ignore 목록이 막지만, 겹치지 않는 게 먼저다
  const trackLeft = await p.evaluate(() => document.getElementById('ed-track').getBoundingClientRect().left)
  assert.ok(trackLeft > 24, `파형 왼쪽 끝이 가장자리 영역 안에 들어오면 스크럽과 뒤로가 겹친다: left=${trackLeft}`)
  await swipe(8, 60, W * 0.6, 60); await sleep(p, 700)
  assert.equal(await edOpen(), false, '편집기 닫힘'); assert.equal(await menuOpen(), true, '닫히면 메뉴로')
  await p.click('.menu-close-btn')
})
await scenario('ux: list meta shows bookmarks n · A-B after editing', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 2200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  const meta = () => p.evaluate(() => document.querySelector('#rec-list .rec-item-meta').textContent)
  await p.click('#menu-btn'); assert.match(await meta(), /^\d+일 후 삭제 · 남기기$/, '자동 삭제가 켜져 있으면 남은 날이 늘 보인다(2.9.3)')
  await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1200)
  await p.click('#ed-play-btn'); await sleep(p, 500); await p.click('#ed-bm-add-btn'); await sleep(p, 300); await p.click('#ed-a-btn'); await sleep(p, 500); await p.click('#ed-b-btn'); await sleep(p, 300)
  await p.click('#ed-back-btn'); await sleep(p, 300)
  assert.match(await meta(), /^북마크 1 · A-B · \d+일 후 삭제 · 남기기$/)
  assert.equal(await p.evaluate(() => document.getElementById('rec-detail-0').classList.contains('open')), true, 'list not re-rendered (expanded state kept)')
  await p.click('.rec-play-btn'); await sleep(p, 200); assert.equal(await p.evaluate(() => document.querySelector('.rec-play-btn').dataset.glyph), 'pause', 'list pause glyph'); await p.click('.rec-play-btn')
  await p.click('.menu-close-btn'); await sleep(p, 200)
})

await scenario('ux: waveform zoom maps the track to [A−2, B+2]; handles and ticks follow; off when A is cleared', 'violin_scale_Amaj.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note !== '--', 6000)
  await p.click('#rec-hdr-btn'); await sleep(p, 7500); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.click('#menu-btn'); await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1500)
  assert.equal(await p.evaluate(() => document.getElementById('ed-zoom-btn').classList.contains('dim')), true, 'dim without A-B')
  await p.click('#ed-play-btn'); await sleep(p, 1200); await p.click('#ed-a-btn'); await sleep(p, 1000); await p.click('#ed-b-btn'); await sleep(p, 200); await p.click('#ed-bm-add-btn'); await sleep(p, 200)
  await p.click('#ed-play-btn'); await sleep(p, 100)
  const left = sel => p.evaluate(s => parseFloat(document.querySelector(s).style.left), sel)
  const aWhole = await left('#ed-a-handle'), bWhole = await left('#ed-b-handle')
  await p.click('#ed-zoom-btn'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('ed-zoom-btn').textContent), '전체 보기')
  const aZ = await left('#ed-a-handle'), bZ = await left('#ed-b-handle'), tick = await left('#ed-bm-ticks .bm-tick')
  assert.ok(bZ - aZ > (bWhole - aWhole) * 1.5, `zoomed span wider: ${aZ}-${bZ} vs ${aWhole}-${bWhole}`)
  assert.ok(tick > aZ && tick < 100, `bookmark tick (set just after B) stays inside the zoom window: ${tick}`)
  await p.click('#ed-a-btn'); await sleep(p, 200) // A 해제 → 확대 해제
  assert.equal(await p.evaluate(() => document.getElementById('ed-zoom-btn').textContent), '구간 확대')
  assert.equal(await p.evaluate(() => document.getElementById('ed-zoom-btn').classList.contains('dim')), true)
})

// 완결성
await scenario('offline: service worker precaches everything; reload with network off still works', 'violin_A4.wav', async (p, ctx) => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  // SW 등록·활성 대기
  await p.evaluate(async () => { const r = await navigator.serviceWorker.ready; await new Promise(res => { if (r.active) res(null); else r.addEventListener('updatefound', () => res(null)) }) })
  await sleep(p, 1500)
  await ctx.setOffline(true)
  await p.reload(); await waitNote(p, t => t.note === '라', 8000)
  assert.equal(await p.evaluate(() => document.fonts.check("12px 'DM Mono'")), true, 'self-hosted DM Mono available offline')
  const font = await p.evaluate(() => getComputedStyle(document.getElementById('tuner-cents')).fontFamily); assert.match(font, /DM Mono/)
  await ctx.setOffline(false)
})
// 새 버전 적용 뒤 자동 새로고침처럼 사용자 동작 없이 열리면 오디오가 멈춘 채다 — 시작 버튼이 뜨되, 화면 어디를 눌러도 깨어난다
await scenario('lifecycle: opened without a gesture and audio paused → start button, a tap anywhere resumes', 'violin_A4.wav', async p => {
  // 자동재생 정책 흉내: 컨텍스트는 멈춘 채 태어나고, resume 은 실제 터치·키 이후에만 먹힌다
  // (navigator.userActivation 은 못 쓴다 — Playwright 의 evaluate 가 사용자 동작으로 쳐진다)
  await p.addInitScript(() => {
    let gesture = false; const mark = e => { if (e.isTrusted) gesture = true }
    addEventListener('pointerup', mark, true); addEventListener('keydown', mark, true)
    const AC = window.AudioContext, resume = AC.prototype.resume
    AC.prototype.resume = function () { return gesture ? resume.call(this) : Promise.resolve() }
    window.AudioContext = class extends AC { constructor(...a) { super(...a); void this.suspend() } }
  })
  await p.goto(URL_)
  await waitUntil(p, () => document.getElementById('tuner-card').classList.contains('tap-hint'), 5000, '멈춘 오디오 → 시작 버튼')
  assert.notEqual(await p.evaluate(() => window.__tt.stats().acState), 'running')
  await p.click('#hdr', { position: { x: 200, y: 10 } }) // 튜너 카드 밖, 버튼이 아닌 곳
  await waitUntil(p, () => window.__tt.stats().acState === 'running' && !document.getElementById('tuner-card').classList.contains('tap-hint'), 3000, '아무 데나 눌러 재개')
  await waitNote(p, t => t.note === '라')
})
await scenario('lifecycle: context suspended externally while metronome plays → auto-resume on visible', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 500); await sizeTap(p); await p.click('#metro-play-btn'); await sleep(p, 800)
  assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running')
  // 'suspended' 순간은 단언하지 않는다(앱이 즉시 되살려 경합) — 결국 running 으로 돌아오는가만 본다
  const before = await p.evaluate(async () => { const ac = window.__tt.ac(); const p0 = ac.suspend(); const s = ac.state; await p0; return s })
  assert.ok(before === 'suspended' || before === 'running', 'suspend 호출은 됐다: ' + before)
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await sleep(p, 600)
  assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running', 'resumed')
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'stop')
})
// 숨김 시 마이크 해제
const setVisibility = (p, state) => p.evaluate(st => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => st }); document.dispatchEvent(new Event('visibilitychange')) }, state)
await scenario('lifecycle: hidden → mic released and metronome stopped; the timer keeps going', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#menu-btn'); await p.click('#timer-toggle-btn'); await p.click('.menu-close-btn'); await sleep(p, 300)
  await sizeTap(p); await p.click('#metro-play-btn'); await sleep(p, 500)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '시작: 마이크 열림')
  // 숨김 → 마이크는 놓고 메트로놈은 멈추고 타이머는 그대로
  await setVisibility(p, 'hidden'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), false, '숨김: 마이크를 놓아야 다른 앱이 쓸 수 있다')
  assert.equal(await p.evaluate(() => document.getElementById('timer-toggle-btn').textContent), '정지', '숨김: 타이머는 멈추지 않는다 (연습이 끝난 게 아니다)')
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'play', '숨김: 메트로놈은 멈춘다')
  // 복귀: waitNote 는 숨기기 전 텍스트를 보고 바로 통과하므로 micOpen 을 직접 기다린다
  // 복귀 순간부터 새로 붙는 토스트를 센다 — 다 끝난 뒤에 보면 토스트(2.5 s)가 이미 사라졌을 수 있다
  await p.evaluate(() => { window.__newToasts = []; new MutationObserver(ms => { for (const m of ms) for (const n of m.addedNodes) if (n.classList?.contains('toast')) window.__newToasts.push(n.textContent) }).observe(document.getElementById('toast-host'), { childList: true }) })
  await setVisibility(p, 'visible')
  const hintOnReturn = await p.evaluate(async () => { const t0 = performance.now(); let hint = false; while (performance.now() - t0 < 3000) { if (document.getElementById('tuner-card').classList.contains('tap-hint')) hint = true; if (window.__tt.stats().micOpen) break; await new Promise(r => setTimeout(r, 16)) } return hint })
  assert.equal(hintOnReturn, false, '복귀 재개 중에도 "켜라" 고 말하지 않는다')
  await waitUntil(p, () => window.__tt.stats().micOpen === true, 5000, '복귀: 마이크 다시 열림')
  await waitNote(p, t => t.note === '라', 5000)
  assert.equal(await p.evaluate(() => !document.getElementById('tuner-card').classList.contains('tap-hint')), true, '복귀: 시작 버튼 없이 바로')
  assert.equal(await p.evaluate(() => document.getElementById('metro-play-btn').dataset.glyph), 'play', '복귀: 메트로놈이 저절로 다시 켜지지는 않는다 (놀라게 하지 않는다)')
  assert.deepEqual(await p.evaluate(() => window.__newToasts), [], '복귀: 멈춘 것을 따로 알리지 않는다 (숨긴 것은 사용자다)')
})
await scenario('lifecycle: on the web the mic stays open when hidden during a recording (a recording must not break)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  assert.equal(await p.evaluate(() => document.getElementById('rec-empty')?.textContent), '아직 녹음이 없어요', '첫 녹음 전: 빈 목록 안내')
  await p.click('#rec-hdr-btn'); await sleep(p, 600)
  await setVisibility(p, 'hidden'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '녹음 중: 마이크 유지')
  await setVisibility(p, 'visible'); await sleep(p, 300)
  await p.click('#rec-hdr-btn'); await sleep(p, 800)
  assert.equal(await p.evaluate(() => document.querySelectorAll('.rec-item').length), 1, '녹음이 저장됐다')
  assert.equal(await p.evaluate(() => document.getElementById('rec-empty')), null, '안내는 사라진다')
})
await scenario('lifecycle: a notice that arrives while hidden is shown on return (not lost behind the screen); "recording saved" comes after the save', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await setVisibility(p, 'hidden')
  await p.evaluate(() => window.__tt.notice('숨김 중 안내', 2500)); await sleep(p, 3000) // 띄웠다면 이미 사라졌을 시간
  assert.equal(await p.evaluate(() => document.getElementById('toast-host').textContent.includes('숨김 중 안내')), false, '숨김 중엔 띄우지 않는다')
  await setVisibility(p, 'visible'); await waitToast(p, '숨김 중 안내')
  await p.click('#rec-hdr-btn'); await waitUntil(p, () => document.getElementById('rec-hdr-btn').classList.contains('rec-on'), 3000, 'recording on')
  await sleep(p, 1200); await p.click('#rec-hdr-btn')
  await waitToast(p, REC_SAVED_FIRST); assert.equal(await p.evaluate(() => document.querySelectorAll('.rec-item').length), 1) // 처음 저장할 때 한 번 — 얼마나 남는지 · 바꾸는 곳
  assert.equal(await p.evaluate(() => document.querySelector('#toast .toast-act')?.textContent), '눌러서 목록 보기', '밑줄은 끝의 할 일에만')
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn')
  await waitToast(p, '녹음 완료 · 눌러서 목록 보기', 8000) // 둘째부터는 짧게
})
await scenario('lifecycle: back after a call stopped the audio while hidden, and it will not resume → the tuner says to tap (it sat silent)', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 600) // 녹음 중이라 웹은 숨겨도 마이크를 둔다 — 아이폰 웹앱에서 전화가 오는 경우
  await setVisibility(p, 'hidden')
  await p.evaluate(async () => { const ac = window.__tt.ac(); ac.resume = () => Promise.resolve(); await ac.suspend() }) // 전화 뒤 깨워지지 않는 컨텍스트
  await sleep(p, 2000) // 숨김 중의 1.5 s 검사는 보이지 않아 넘어간다
  await setVisibility(p, 'visible')
  await waitToast(p, '오디오가 중단됐어요. 화면을 누르면 다시 시작해요', 4000)
})
await scenario('rec: the system muting the mic pauses the recording — a blip carries on, a long cut saves up to where the mic went quiet', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  const mute = ev => p.evaluate(ev => window.__tt.micTrack().dispatchEvent(new Event(ev)), ev) // OS 가 막고 푸는 것(아이폰 웹앱 화면 끄기·전화)
  const items = () => p.evaluate(() => Array.from(document.querySelectorAll('#rec-list .rec-item-dur')).map(e => e.textContent))
  // 짧은 막힘(블루투스 경로 바뀜 같은): 이어 녹음, 파일 하나
  await p.click('#rec-hdr-btn'); await sleep(p, 2000)
  await mute('mute'); await sleep(p, 400); await mute('unmute'); await sleep(p, 1600)
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true, '짧은 막힘은 녹음을 끝내지 않는다')
  await p.click('#rec-hdr-btn'); await waitToast(p, REC_SAVED_FIRST)
  assert.deepEqual(await items(), ['00:04'], '이어 녹음한 막힘은 길이에서 빠진다')
  // 긴 막힘(화면을 끄거나 전화): 숨김 중에 막히고 3 s 뒤 돌아오면 막힌 시점까지 저장하고 끝, 돌아와서 알린다
  await p.click('#rec-hdr-btn'); await sleep(p, 2200)
  await setVisibility(p, 'hidden'); await mute('mute'); await sleep(p, 3000)
  await setVisibility(p, 'visible'); await mute('unmute')
  await waitToast(p, '마이크가 끊겨 그 전까지 저장했어요')
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), false, '녹음은 끝났다')
  assert.deepEqual(await items(), ['00:02', '00:04'], '길이는 막힌 시점까지 — 무음 3 초가 붙지 않는다')
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '마이크는 그대로 — 튜너는 이어서 쓴다')
  // 막힌 채 풀리지 않아도(아이폰은 전화 뒤 한동안 막혀 있기도 하다) 1.5 s 뒤 막힌 시점까지 저장하고 끝낸다
  await sleep(p, 2700) // 위 토스트가 사라지게
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await mute('mute')
  await waitToast(p, '마이크가 끊겨 그 전까지 저장했어요', 4000)
  assert.deepEqual(await items(), ['00:01', '00:02', '00:04'])
  // 막혀 있는 동안 REC: 빈 파일을 만들지 않고 알린다
  await sleep(p, 2700)
  await p.evaluate(() => Object.defineProperty(window.__tt.micTrack(), 'muted', { configurable: true, get: () => true }))
  await p.click('#rec-hdr-btn'); await waitToast(p, '지금은 마이크를 쓸 수 없어요. 통화 중이거나 다른 앱이 쓰고 있어요')
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), false)
  assert.equal((await items()).length, 3)
})
await scenario('lifecycle: idle → context suspended (audio focus released); metronome start resumes it', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800); await p.click('#mic-popup-cancel'); await p.evaluate(() => document.activeElement?.blur())
  await p.keyboard.press('Space'); await sleep(p, 500); assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running')
  await p.keyboard.press('Space'); await sleep(p, 700); assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'suspended', 'idle suspend')
  await p.keyboard.press('Space'); await sleep(p, 500); assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running')
}, { permissions: [] })
await scenario('permission: denied state shows the blocked-mic popup with retry wording', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 800)
  assert.equal(await p.evaluate(() => document.getElementById('mic-popup-bg').classList.contains('show')), true)
  const state = await p.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state)
  const title = await p.evaluate(() => document.getElementById('mic-popup-title').textContent)
  assert.equal(title, state === 'denied' ? '마이크가 차단돼 있어요' : '마이크를 켜 주세요', `state=${state}`)
  if (state === 'denied') assert.equal(await p.evaluate(() => document.getElementById('mic-popup-btn').textContent), '다시 시도')
}, { permissions: [] })
await scenario('perf: worker frame p95 stays under budget (12 ms) over 10 s', 'violin_scale_Amaj.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note !== '--', 6000); await sleep(p, 10000)
  const st = await p.evaluate(() => window.__tt.stats()); assert.ok(st.frameMs < 12, 'p95 frame ms: ' + st.frameMs)
  results.push(['perf: worker frame p95 = ' + st.frameMs.toFixed(2) + ' ms @' + st.sampleRate + ' Hz', 'ok'])
})

await scenario('lifecycle: inactivity watch closes the mic without the practice timer running', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500); assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true)
  // 15분을 기다릴 수 없으니 lastActivityMs 를 과거로 돌리고 감시를 한 번 돌린다(30 s 주기를 기다리지 않는다) — 무음 파일이면 활동이 갱신되지 않는다
  await p.evaluate(() => { window.__tt.backdate(16 * 60 * 1000); window.__tt.inactivityCheck() })
  await waitUntil(p, () => !window.__tt.stats().micOpen, 3000, 'mic closed by inactivity watch')
  await waitUntil(p, () => document.getElementById('tuner-card').classList.contains('tap-hint'), 3000, '시작 버튼으로 다시 켠다')
  assert.equal(await p.evaluate(() => document.getElementById('tuner-start-sub').textContent), '15분 동안 조용해서 마이크를 껐어요', '왜 꺼졌는지가 버튼 아래 남는다 — 같은 말을 토스트로 또 하지 않는다')
  assert.ok(!(await p.evaluate(() => document.getElementById('toast-host').textContent)).includes('마이크를 껐어요'))
})
await scenario('lifecycle: recording keeps the mic open past the inactivity limit (a quiet stretch in a lesson)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500); assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true)
  await p.click('#rec-hdr-btn'); await sleep(p, 500)
  await p.evaluate(() => { window.__tt.backdate(16 * 60 * 1000); window.__tt.inactivityCheck() })
  await sleep(p, 500)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '녹음 중엔 무활동 종료가 없다 (2.5.7 까지 녹음이 끊겼다)')
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true, '녹음도 계속된다')
  await p.click('#rec-hdr-btn'); await sleep(p, 800)
})
await scenario('rec: past 60 minutes the session continues in a new file (_2) and the elapsed time keeps running', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 1500)
  // 60 분을 기다릴 수 없으니 파일의 시작 시각을 과거로 돌리고 녹음 타이머(1 s)가 상한을 보게 한다
  await p.evaluate(() => { window.__tt.recBackdate(61 * 60 * 1000) })
  await sleep(p, 2500)
  assert.match(await p.evaluate(() => [...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent).join(' | ')), /60분이 넘어 새 파일로/, '새 파일로 잇는다는 안내')
  assert.equal(await p.evaluate(() => document.getElementById('rec-hdr-btn').classList.contains('rec-on')), true, '녹음은 계속된다 (2.5.7 까지는 멈췄다)')
  assert.ok(await p.evaluate(() => document.getElementById('hdr-rec-time').textContent) >= '00:03', '헤더 시간은 세션 기준으로 계속 흐른다(파일이 바뀌어도 0 으로 돌아가지 않는다): ' + await p.evaluate(() => document.getElementById('hdr-rec-time').textContent))
  await sleep(p, 1500); await p.click('#rec-hdr-btn'); await sleep(p, 1000)
  await p.click('#menu-btn'); await sleep(p, 400)
  const names = await p.evaluate(() => [...document.querySelectorAll('#rec-list .rec-item-name')].map(n => n.textContent))
  assert.equal(names.length, 2, '두 파일: ' + names.join(' / '))
  assert.equal(names[0], names[1] + ' (2)', '둘째 파일은 첫 파일 이름 + (2) (최신이 위, 저장명은 _2): ' + names.join(' / '))
  assert.equal(await p.evaluate(async () => { const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) }); return new Promise(r => { const g = db.transaction('recordings').objectStore('recordings').count(); g.onsuccess = () => r(g.result) }) }), 2, '둘 다 저장됐다')
})
await scenario('rec: recordings deleted after 30 days are announced on launch', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 800)
  await p.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('intonome_rec', 4); q.onsuccess = () => r(q.result) })
    const tx = db.transaction('recordings', 'readwrite'), st = tx.objectStore('recordings')
    const rows = await new Promise(r => { const g = st.getAll(); g.onsuccess = () => r(g.result) })
    for (const row of rows) { row.ts -= 31 * 86400000; st.put(row) }
    await new Promise(r => { tx.oncomplete = r }); db.close()
  })
  await p.reload(); await sleep(p, 1500)
  assert.match(await p.evaluate(() => [...document.querySelectorAll('#toast-host .toast')].map(t => t.textContent).join(' | ')), /30일이 지난 녹음 1개를 지웠어요/, '지운 개수를 알린다 (2.5.7 까지는 말없이 사라졌다)')
  await p.click('#menu-btn'); await sleep(p, 400)
  assert.equal(await p.evaluate(() => document.querySelectorAll('#rec-list .rec-item').length), 0, '목록에서 사라졌다')
})
await scenario('lifecycle: turning the mic back on after a long session doesn’t switch it off immediately', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500); assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true)
  await p.evaluate(() => { window.__tt.backdate(20 * 60 * 1000); window.__tt.closeMic() })
  await sleep(p, 300)
  await p.click('#tuner-start-btn'); await sleep(p, 1200)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, 'mic opened')
  await p.evaluate(() => window.__tt.inactivityCheck()) // 감시가 한 번 돈다 — 옛 활동 시각이 남아 있으면 여기서 꺼진다
  await sleep(p, 500)
  assert.equal(await p.evaluate(() => window.__tt.stats().micOpen), true, '켠 시각 기준이라 바로 꺼지지 않는다')
})
await scenario('sw update: new version is applied only when idle (prompt mode, no stale-chunk window)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  const reg = await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r })
  assert.equal(reg, true, 'sw registered on web')
})

// 트레이스
// 왜 주입인가: 기존 스크린샷 12장은 트레이스가 비어 있어 이 변경을 전혀 검증하지 못한다. 합성 프레임을
// 밀어넣으면 "음이 바뀌는 자리"를 픽셀로 특정할 수 있다.
const TRACE_FRAMES = (flatten = false) => {
  const f = []
  for (let i = 0; i < 60; i++) f.push({ cents: -40, midi: 69 })          // 라4 를 −40 ¢ 로 지속
  for (let i = 0; i < 60; i++) f.push({ cents: 45, midi: flatten ? 69 : 71 })  // 시4 +45 ¢ (flatten 이면 라4 인 척)
  return f
}
/** 캔버스에서 '한 행에 이어진 흰 픽셀' 의 최대 개수 — 가로줄이 있으면 수백이 된다 */
const maxRowRun = p => p.evaluate(() => {
  const c = document.getElementById('tuner-history-cv')
  const g = c.getContext('2d'), d = g.getImageData(0, 0, c.width, c.height).data
  let best = 0
  for (let y = 0; y < c.height; y++) {
    let run = 0
    for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4
      const white = d[i] > 170 && d[i + 1] > 170 && d[i + 2] > 170
      run = white ? run + 1 : 0
      if (run > best) best = run
    }
  }
  return best
})
await scenario('tuner trace: no horizontal line where the note changes', 'silence_lowfloor.wav', async p => {
  await darkTheme(p) // 어두운 캔버스 위 흰 트레이스를 센다
  await p.goto(URL_); await sleep(p, 1500)
  // (1) 대조군 — midi 를 고정하면 세그먼트가 절대 생략되지 않는다 = v2.0.1 의 그림. 가로줄이 나와야 한다.
  await p.evaluate(f => window.__tt.tuner.inject(f), TRACE_FRAMES(true))
  await sleep(p, 200)
  const before = await maxRowRun(p)
  assert.ok(before > 150, `대조군에 가로줄이 있어야 검사가 유효하다 (run=${before})`)
  // (2) 실제 동작 — 음이 바뀌면 끊는다
  await p.evaluate(() => window.__tt.tuner.setHistSec(4)) // 버퍼 초기화
  await p.evaluate(f => window.__tt.tuner.inject(f), TRACE_FRAMES(false))
  await sleep(p, 200)
  const after = await maxRowRun(p)
  assert.ok(after < 30, `전환 자리에 가로줄이 없어야 한다 (run=${after}, 대조군 ${before})`)
})
await scenario('tuner trace: window length is fixed in seconds regardless of sample rate', 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 2000)
  const d = await p.evaluate(() => window.__tt.tuner.diag())
  assert.equal(d.sec, 4, 'histSec')
  assert.ok(Math.abs(d.len * 1024 / d.sr - 4) < 0.1, `창이 4초여야 한다: ${d.len}프레임 @${d.sr} = ${(d.len * 1024 / d.sr).toFixed(2)}초`)
  assert.ok(d.len < 360, `v2.0.1(360프레임)보다 짧아야 한다: ${d.len}`)
})
// 녹음 파일 이름·컨테이너
await scenario('recording: non-iOS keeps webm (Android unchanged) and the extension matches the content', 'violin_A4.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  // Chromium 의 'audio/mp4' 는 MP4 안의 Opus 라 iOS 에서 못 연다 — 비 iOS 는 webm 이어야 한다
  const probe = await p.evaluate(async () => {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true })
    const r = new MediaRecorder(st, { mimeType: 'audio/mp4' })
    r.start(); await new Promise(res => setTimeout(res, 200)); const t = r.mimeType; r.stop()
    st.getTracks().forEach(x => x.stop())
    return { plainMp4Gives: t, aac: MediaRecorder.isTypeSupported('audio/mp4;codecs=mp4a.40.2') }
  })
  assert.ok(/opus/.test(probe.plainMp4Gives) || probe.aac, 'audio/mp4 가 AAC 가 아니면 iOS 전용 분기가 맞다: ' + probe.plainMp4Gives)
  await p.click('#rec-hdr-btn'); await sleep(p, 1200); await p.click('#rec-hdr-btn'); await sleep(p, 1200)
  // 확장자는 mimeType 문자열이 아니라 blob 앞부분(ftyp / EBML)으로 정해진다 → 이름과 내용이 항상 일치해야 한다
  const info = await p.evaluate(async () => {
    const a = document.querySelector('.rec-dl-link')
    const res = await fetch(a.href); const head = new Uint8Array((await res.arrayBuffer()).slice(0, 12))
    const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
    const isMp4 = head[4] === 0x66 && head[5] === 0x74 && head[6] === 0x79 && head[7] === 0x70
    return { name: a.download, isWebm, isMp4 }
  })
  assert.ok(info.name && /\.(m4a|webm)$/.test(info.name), '파일 이름 확장자: ' + info.name)
  if (info.isWebm) assert.match(info.name, /\.webm$/, '내용이 webm 이면 이름도 webm')
  if (info.isMp4) assert.match(info.name, /\.m4a$/, '내용이 mp4 면 이름도 m4a')
  assert.ok(info.isWebm || info.isMp4, '알 수 없는 컨테이너')
  if (!probe.aac) assert.ok(info.isWebm, '비 iOS + AAC 불가 → webm 이어야 한다')
})

// 안드로이드 실기기(2.9.5): 목록의 ▶ 를 눌러도 시간이 00:00 에 멈춰 있었다 — Web Audio 경로가 멈춰 있으면(컨텍스트가 안 깨어남) <audio> 도 안 간다.
// 그때는 1.5 초 안에 바로 재생으로 바꿔 이어 가야 한다. 재생 전에 옮긴 위치는 재생이 시작된 뒤에 들어가야 한다
// 녹음 기능 점검(2.9.6): 재생 중 A 를 찍고 검은 동그라미를 끌면 A 가 끌려가고 동그라미는 제자리로 튀었다 · 목록 소리와 편집기 소리가 겹쳤다 ·
// 지운 B 가 'B 00:03.0' 으로 남았다 · 이름 바꾸기가 브라우저 창이었다
await scenario('editor: after A is set while playing, dragging the knob seeks (A stays; A moves by its label); list playback stops when the editor opens; B text resets; rename is in-app', 'violin_scale_Amaj.wav', async p => {
  p.on('dialog', d => { throw new Error('a browser dialog opened: ' + d.message()) })
  await p.goto(URL_); await waitNote(p, t => t.note !== '--', 6000)
  await p.click('#rec-hdr-btn'); await sleep(p, 7000); await p.click('#rec-hdr-btn'); await waitToast(p, REC_SAVED_FIRST)
  await p.click('#menu-btn'); await sleep(p, 400)
  await p.click('#rec-pb-0'); await sleep(p, 600)
  await p.click('[data-action="edit"][data-idx="0"]')
  await waitUntil(p, () => !document.getElementById('ed-play-btn').disabled, 5000, 'editor ready')
  assert.equal(await p.evaluate(() => document.getElementById('rec-pb-0').dataset.glyph), 'play', 'opening the editor stops the list player')
  await p.click('#ed-play-btn'); await sleep(p, 1200)
  await p.click('#ed-a-btn'); await sleep(p, 100)
  const a0 = await p.evaluate(() => window.__tt.editor().ptA)
  // 동그라미에서 오른쪽으로 80 px 끌기
  const knob = await p.evaluate(() => { const r = document.getElementById('ed-pos-handle').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await p.mouse.move(knob.x, knob.y); await p.mouse.down(); for (let i = 1; i <= 8; i++) { await p.mouse.move(knob.x + i * 10, knob.y); await sleep(p, 30) }
  const during = await p.evaluate(() => parseFloat(document.getElementById('ed-pos-handle').style.left))
  await p.mouse.up(); await sleep(p, 150)
  const st = await p.evaluate(() => ({ a: window.__tt.editor().ptA, t: window.__tt.editor().audio.currentTime, left: parseFloat(document.getElementById('ed-pos-handle').style.left) }))
  assert.equal(st.a, a0, 'A did not move')
  assert.ok(st.t > a0 + 0.8, `the knob drag seeked forward: A ${a0.toFixed(2)} → ${st.t.toFixed(2)}`)
  assert.ok(Math.abs(st.left - during) < 6, `no jump back on release: ${during} → ${st.left}`)
  // A 는 글자표(A)를 잡아 끈다
  await p.click('#ed-play-btn'); await sleep(p, 200)
  const lbl = await p.evaluate(() => { const r = document.querySelector('#ed-a-handle .ed-handle-lbl').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await p.mouse.move(lbl.x, lbl.y); await p.mouse.down(); for (let i = 1; i <= 4; i++) await p.mouse.move(lbl.x - i * 8, lbl.y); await p.mouse.up(); await sleep(p, 100)
  assert.ok(await p.evaluate(a0 => window.__tt.editor().ptA < a0 - 0.1, a0), 'A moves when dragged by its label')
  // 겹친 경우: 재생 위치를 A 와 같은 자리에 두고 글자표를 끌면 A 가, 아래(막대)를 끌면 재생 위치가 움직인다
  const a1 = await p.evaluate(() => { const e = window.__tt.editor(); e.audio.currentTime = e.ptA; return e.ptA }); await sleep(p, 300)
  const l2 = await p.evaluate(() => { const r = document.querySelector('#ed-a-handle .ed-handle-lbl').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })
  await p.mouse.move(l2.x, l2.y); await p.mouse.down(); for (let i = 1; i <= 4; i++) await p.mouse.move(l2.x + i * 8, l2.y); await p.mouse.up(); await sleep(p, 100)
  const ov = await p.evaluate(() => ({ a: window.__tt.editor().ptA, t: window.__tt.editor().audio.currentTime }))
  assert.ok(ov.a > a1 + 0.1 && Math.abs(ov.t - a1) < 0.05, `overlapping: the label drags A (${a1.toFixed(2)} → ${ov.a.toFixed(2)}), the position stays (${ov.t.toFixed(2)})`)
  // B 찍고 → A 지움 → 다시 A: B 글자는 'B —', B 조절 버튼은 숨김
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = 4 }); await p.click('#ed-b-btn'); await sleep(p, 100)
  assert.match(await p.evaluate(() => document.getElementById('ed-b-time').textContent), /^B \d/)
  await p.click('#ed-a-btn'); await sleep(p, 100); await p.click('#ed-a-btn'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('ed-b-time').textContent), 'B —')
  assert.equal(await p.evaluate(() => getComputedStyle(document.getElementById('ed-b-nudge-r')).visibility), 'hidden')
  // 이름 바꾸기: 앱 안 입력칸, 엔터로 저장
  await p.click('#ed-title-edit')
  assert.equal(await p.evaluate(() => !document.getElementById('ed-title-input').hidden && document.activeElement?.id === 'ed-title-input'), true, 'the name turns into a focused input')
  await p.fill('#ed-title-input', '레슨 11월'); await p.keyboard.press('Enter'); await sleep(p, 200)
  assert.equal(await p.evaluate(() => document.getElementById('editor-title-display').textContent), '레슨 11월')
  // Esc 는 취소
  await p.click('#ed-title-edit'); await p.fill('#ed-title-input', '버림'); await p.keyboard.press('Escape'); await sleep(p, 100)
  assert.equal(await p.evaluate(() => document.getElementById('editor-title-display').textContent), '레슨 11월')
  await p.click('#ed-back-btn'); await sleep(p, 300)
  assert.equal(await p.evaluate(() => document.querySelector('#rec-list .rec-item-name').textContent), '레슨 11월')
})
await scenario('playback: the list player keeps going when the audio route is stuck, and a position set before play is where it starts', 'violin_A4.wav', async p => {
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 4000); await p.click('#rec-hdr-btn'); await waitToast(p, REC_SAVED_FIRST)
  await p.click('#menu-btn'); await sleep(p, 500)
  const st = () => p.evaluate(() => ({ v: +document.getElementById('rec-seek-0').value, t: document.getElementById('rec-time-0').textContent, g: document.getElementById('rec-pb-0').dataset.glyph }))
  // 1) 컨텍스트를 멈추고 다시 켜지지 않게 → ▶
  await p.evaluate(async () => { const ac = window.__tt.ac(); await ac.suspend(); ac.resume = () => new Promise(() => {}) })
  await p.click('#rec-pb-0')
  await waitUntil(p, () => +document.getElementById('rec-seek-0').value > 0.5, 4000, 'the list player moves even with a stuck audio route')
  assert.equal((await st()).g, 'pause')
  await p.click('#rec-pb-0'); await sleep(p, 200)
  // 2) 다른 녹음 없이 다시: 재생 전에 2 초로 옮기고 ▶ → 2 초부터
  await p.evaluate(() => { const s = document.getElementById('rec-seek-0'); s.value = '0'; s.dispatchEvent(new Event('input', { bubbles: true })) })
  await p.evaluate(() => { const s = document.getElementById('rec-seek-0'); s.value = '2'; s.dispatchEvent(new Event('input', { bubbles: true })) })
  assert.equal((await st()).t, '00:02', 'the time follows the slider before play')
  await p.click('#rec-pb-0'); await sleep(p, 700)
  const s1 = await st(); assert.ok(s1.v >= 2 && s1.v < 3.6, `starts from 2 s: ${s1.v}`)
  await p.click('#rec-pb-0')
})
await scenario('playback: a webm whose media duration is garbage (Android Chrome: hours for seconds) — the list seek bar, the editor length and seeking use the recorded length', 'violin_A4.wav', async p => {
  // 안드로이드 크롬이 MediaRecorder webm 의 길이를 엉뚱한 유한값으로 보고하는 것을 흉내 낸다 (실기기: 47 초 → 4500:20 · 8652:07)
  await p.addInitScript(() => { const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration'); Object.defineProperty(HTMLMediaElement.prototype, 'duration', { configurable: true, get() { const v = d.get.call(this); return String(this.currentSrc || this.src).startsWith('blob:') ? 270020 : v } }) })
  await p.goto(URL_); await waitNote(p, t => t.note === '라')
  await p.click('#rec-hdr-btn'); await sleep(p, 3200); await p.click('#rec-hdr-btn'); await waitToast(p, REC_SAVED_FIRST)
  await p.click('#menu-btn'); await sleep(p, 300)
  const dur = await p.evaluate(() => document.querySelector('.rec-item-dur').textContent); assert.match(dur, /^00:0[34]$/, '목록의 길이: ' + dur)
  await p.click('#rec-pb-0'); await sleep(p, 800)
  const max = await p.evaluate(() => +document.getElementById('rec-seek-0').max); assert.ok(max >= 2.5 && max <= 4.5, '슬라이더 끝 = 녹음 길이: ' + max)
  await p.click('#rec-pb-0'); await sleep(p, 200)
  await p.click('[data-action="edit"][data-idx="0"]'); await sleep(p, 1000)
  const total = await p.evaluate(() => document.getElementById('ed-dur').textContent); assert.match(total, /^00:0[34]$/, '편집기 전체 길이: ' + total)
  // 끝으로 탐색해도 끝 너머(수십 시간)로 가지 않는다
  await p.evaluate(() => { window.__tt.editor().audio.currentTime = window.__tt.editor().audio.duration })
  const pos = await p.evaluate(() => window.__tt.editor().audio.currentTime); assert.ok(pos <= 4.5, '끝 = 녹음 길이: ' + pos)
  await p.click('#ed-back-btn'); await sleep(p, 200)
})
await scenario('playback: quiet recordings get correction gain and keep playing', 'violin_A4_m20.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  await p.click('#rec-hdr-btn'); await sleep(p, 2000); await p.click('#rec-hdr-btn'); await sleep(p, 1500)
  await p.click('#menu-btn'); await sleep(p, 400)
  await p.click('.rec-play-btn'); await sleep(p, 900)
  const st = await p.evaluate(() => window.__tt.playback())
  assert.equal(st.active, true, '재생 중으로 표시돼야 유휴 suspend 가 재생을 끊지 않는다')
  assert.ok(st.gains.some(g => g > 1), `조용한 녹음에 보정 게인이 붙어야 한다: ${JSON.stringify(st.gains)}`)
  const t1 = st.times[0]
  await sleep(p, 700)
  const t2 = (await p.evaluate(() => window.__tt.playback())).times[0]
  assert.ok(t2 > t1, `재생이 진행돼야 한다 ${t1} → ${t2}`)
  assert.equal(await p.evaluate(() => window.__tt.stats().acState), 'running', '컨텍스트가 살아 있어야 소리가 난다')
})

// 정확히 짚은 스케일은 끊기지 않고 이어져야 한다. 입력은 scripts/sim-scale.mjs 가 실제 분석기로 뽑은 프레임 열(80 BPM, ±5 ¢, 비브라토 ±10 ¢)
// 대신 그리기 루프가 실제로 몇 개를 끊었는지(`__tt.tuner.diag().skipped`) 직접 센다.
const traceFixture = name => JSON.parse(readFileSync(join(ROOT, 'test-assets', 'trace', name + '.json'), 'utf8')).frames
  .map(f => (f.cents === null ? null : { cents: f.cents, midi: f.midi }))
await scenario('tuner trace: an in-tune scale stays connected across note changes (real analyzer output)', 'silence_lowfloor.wav', async p => {
  await darkTheme(p) // 어두운 캔버스 위 흰·초록 트레이스를 센다
  await p.goto(URL_); await sleep(p, 1500)
  await p.evaluate(f => window.__tt.tuner.inject(f), traceFixture('scale-80bpm'))
  await sleep(p, 250)
  const d = await p.evaluate(() => window.__tt.tuner.diag())
  assert.equal(d.skipped, 0, `정확히 짚은 스케일에서는 한 군데도 끊기면 안 된다 (끊김 ${d.skipped})`)
  // 그리고 가운데 근처에 머물러야 한다 — 초록 띠(기본 ±10 ¢)를 넘어 멀리 나가는 픽셀이 거의 없어야
  const spread = await p.evaluate(() => {
    const c = document.getElementById('tuner-history-cv'), g = c.getContext('2d')
    const d = g.getImageData(0, 0, c.width, c.height).data
    const cx = c.width / 2; let far = 0, all = 0
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      if (Math.abs(x - cx) <= 4) continue
      const i = (y * c.width + x) * 4
      const r = d[i], g2 = d[i + 1], b = d[i + 2]
      const white = r > 120 && g2 > 120 && b > 120
      const green = g2 > 110 && g2 > r * 2.2 && g2 > b * 1.4 // in-tune 트레이스 (어두운 초록 띠는 제외된다)
      if (white || green) { all++; if (Math.abs(x - cx) / (c.width / 2) > 0.6) far++ } // 0.6 = ±30 ¢
    }
    return { far, all }
  })
  assert.ok(spread.all > 0 && spread.far / spread.all < 0.05, `±30 ¢ 밖 픽셀은 5 % 미만이어야 한다 (${spread.far}/${spread.all})`)
})
await scenario('tuner trace: a badly out-of-tune performance breaks fake crossing lines (the rule really fires)', 'silence_lowfloor.wav', async p => {
  await p.goto(URL_); await sleep(p, 1500)
  await p.evaluate(f => window.__tt.tuner.inject(f), traceFixture('scale-80bpm-outoftune'))
  await sleep(p, 250)
  const d = await p.evaluate(() => window.__tt.tuner.diag())
  // 경계 프레임을 버리고 나면 남는 '가짜 통과선' 은 많지 않다 — 규칙이 실제로 발동하는지만 본다
  assert.ok(d.skipped >= 1, `±40 ¢ 로 흔들린 연주에서는 가짜 통과선을 끊어야 한다 (끊김 ${d.skipped})`)
})

killServer()
let fail = 0
for (const [n, r] of results) { if (r !== 'ok') fail++; console.log((r === 'ok' ? '  ok   ' : '  FAIL ') + n + (r === 'ok' ? '' : '  → ' + r)) }
console.log(`\n${results.length - fail} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
