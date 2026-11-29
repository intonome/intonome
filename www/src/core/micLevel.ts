/**
 * 기기마다 다른 마이크 입력 크기를 감도 문턱에서 맞춘다. 순수.
 * 분석기는 소리 크기와 상관없이 재고(주기 · 배음은 비율), 크기가 걸리는 곳은 감도 문턱(rmsMin) 하나다 — 문턱을 X dB 낮추는 것이 입력을 X dB 키우는 것과 같다.
 * 잡음도 같이 커지는 셈이라 신호 대 잡음은 그대로고, 잡음을 거르는 건 문턱 뒤의 검사다(.002 에서도 합성 잡음 오검출 0 % — 「실측 발견 — 약음기·중음」 B9).
 */

/**
 * 아이패드 웹앱은 처리를 끈 날입력(echoCancellation:false — 통화용 처리가 지속음을 깎고 흔들어서 튜너는 끈다)이 폰보다 훨씬 작다.
 * 아이패드 11 Pro 실사용(2026-11-29): 늘 작다 · 감도 '높음'(−54 dBFS)이 폰의 '낮음'(−40) 쯤 → 약 14 dB. 같은 보고: 아이패드 프로 11 의 Safari 에서
 * echo cancellation 을 끄면 입력이 아주 작아진다(github.com/jxlarrea/voice-satellite-card-integration/issues/193).
 * 12 dB 만 낮춘다: 체감 추정이라 덜 고치는 쪽 — 더 고치면 먼 말소리가 소리로 들어오고, 덜 고치면 '높음' 이 남는다
 */
export const IPAD_QUIET_DB = 12

/** 기기 입력이 quietDb 만큼 작을 때 쓸 문턱 */
export const gateFor = (rmsMin: number, quietDb: number): number => quietDb ? rmsMin * Math.pow(10, -quietDb / 20) : rmsMin

/** 아이패드인가 — iPadOS 13+ 의 Safari 는 기본이 데스크톱 모드라 'MacIntel' 로 위장한다. 맥은 터치 포인트가 0 이다 */
export const isIPadNav = (n: { platform?: string; maxTouchPoints?: number; userAgent?: string }): boolean =>
  /iPad/.test(n.platform ?? '') || (n.platform === 'MacIntel' && (n.maxTouchPoints ?? 0) > 1) || /iPad/.test(n.userAgent ?? '')
