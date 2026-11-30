# Feature checklist

User-facing scenarios. `[A]` items are automated (CI checks them every time); `[M]` items run from a script in the development environment before each patch (`npm run shots`); `[D]` items need a real device (check once before a release).

## Startup / mic
- [A] First launch opens the mic without a popup (iOS web shows a start button first). If the browser requires a gesture, a start button appears
- [A] Permission already granted → mic turns on automatically
- [A] Permission blocked → popup explaining where to allow it; the tuner shows a start button to retry
- [A] Mic closed and not reopening (device gone, worker crash, closed by the app) → start button on the tuner; REC turns the mic on and starts recording
- [A] AudioContext starts suspended (for example after an automatic update reload) → start button, and a tap anywhere resumes
- [D] Android app: tries the mic on launch; a toast explains how to allow it if denied

## First-run guide
- [A] New install: once the tuner is on, a guide lights two parts in turn (A =, the metronome card), then a start card. The A = card asks to set the A you tune to; sliding it says "A = 440 Hz is set" and the number follows further slides; the value stays. REC and DRONE are explained where they are first used (the first saved recording, the first drone note), not here. Sliding A = and swiping the metronome card (up, up to the metronome-only view, down, down) change the note; × / Esc close it; it never shows again
- [A] Anything changed or started during a step is put back when the step is left (tempo, metronome, card size), except the A that was set; going to the background on the A card keeps it and does not ask again; buttons behind the guide (REC) do nothing; Space doesn't start the metronome under it
- [A] An install with saved settings never sees it; there is no replay in Settings
- [A] Large screens: on a magnified tablet the steps are the same as on a phone and the bubble stays on screen; with two panes the metronome step points at the dial pane, asks for nothing to be tried, and the bubble does not cover the pane
- [D] Android: the back button closes the guide; the status bar dims with it and comes back

## Tuner
- [A] 440 Hz input with A=442 → A4 (라4), −8 ¢ (WAV injection e2e)
- [A] Cello C2 (65 Hz) → C2 (도2)
- [A] Silence → "--", empty history
- [A] Outdoor ambience with nothing played (distant talk, birds, clicks, a passing car, wind; three noise seeds) → "--" in every frame and no playing time; a note starting over it (a first start) shows within 0.55 s (unit tests with the real analyzer)
- [A] Talk nearby puts fewer notes on the screen. While playing (1406 frames, ≈ 30 s, since a note that held one name for 47 frames, ≈ 1 s, was last shown; talk shown in between doesn't count) a note from silence needs 6 steady frames (≈ 0.17 s): a lone spoken vowel of 60–80 ms shows nothing while a 0.3 s one does; one dropped frame is skipped, two restart the count; spiccato scales straight after a rest (16ths at 100 and 125 bpm, 8ths at 150 with gaps) show by the second note. At a first start (a new analyzer — the app opened or back from the background — or that 30 s passed) the same 6 frames (one dropped frame skipped, two restart) are enough only if they all lie within ±5 cents of their median with confidence ≥ 0.9 (a clean, steady tone: a plucked or bowed open string, a harmonic, a 0.15 s beep — a soft, short pluck of the E string shows as in 2.9.9, and would not with ±4 cents or with 0.45 s); otherwise 18 frames (≈ 0.45 s; up to 2 frames off and 2 dropped frames skipped): a spoken syllable of 0.15–0.2 s gliding 2–4 semitones/s and a 0.3 s vowel gliding 1 semitone/s show nothing, vibrato ±25 cents acquires on the eighteenth frame and the display begins at the median of those frames; clean short detached notes show by the second note, not-clean ones stay blank until one lasts; the first bowed stroke on G3 / D3 / A4 / A2 / E5 shows within 0.45 s (unit tests; bench vs 2.9.9: lock 188 ms unchanged overall, low strings and harmonics one frame later, G3 in a crowd 188 → 234 ms, a noisy A4 at 10 / 0 dB SNR 211 → 257 / 304 → 629 ms, and the A4→A5 glissando file shows only its last note)
- [A] Inside the tolerance the note turns green; the card's edge does not change (a green card edge means the metronome's first beat); the tolerance band is a pale green zone at all times, so green that stands out means in tune
- [A] The Hz readout says the same pitch as the cents number and changes only with it: vibrato ±15 cents at 4.5 / 5.5 / 6.5 Hz never changes it more often than the number, at 5.5 Hz not at all (unit tests)
- [A] In a room full of players (twelve others practising): a first start shows the played string within 0.6 s when it is 8 dB above all of them together and within 1 s at 6 dB (1.5 s for G3 with its weak fundamental); once shown, at 6 dB A4 and D4 hold their name in over 99 % of frames and E5 in over 85 %, and at 8 dB G3 in over 85 % — instead of jumping an octave or a twelfth below or to someone else's note; a leap the player really makes an octave, a twelfth or two octaves down still shows within 0.12 s, and a lower octave joined under a held note takes over within 0.35 s (unit tests)
- [A] Sharps show the enharmonic flat
- [A] Reference drum (410–466 Hz) drag → A= updates, cents recalculated, setting saved
- [A] Settings: tolerance ±5/10/15 (default ±10) changes the band width
- [A] Recording: a quiet stretch longer than the 15-minute idle limit doesn't close the mic or end the recording; past 60 minutes the session continues in a new file (`_2`, shown as " (2)") and the header time keeps running; recordings deleted after 30 days are announced on launch; Keep is offered on every recording while auto-delete is on (all e2e)
- [A] Settings: response slow/normal/fast, mic sensitivity low/normal/high → saved and restored
- [A] The tuner keeps working while the metronome clicks, at any tempo and subdivision (16ths up to 160 bpm, triplets, 8ths): a held note shows in every frame with the click at 0.3× and 1× the instrument, an A major scale under 16ths at A = 415/442/466 shows every note within 0.2 s, notes on either side of each click pitch read at ±25 cents, and the clicks alone never show as a note (unit tests with the real sequencer and analyzer)
- [A] Click pitches sit exactly between two notes of the reference pitch, for every reference 410–466 Hz; no note played less than 30 cents off is taken for a click (unit tests)
- [A] The cents number and the green are calm: vibrato ±15 cents at 4.5, 5.5 and 6.5 Hz keeps the number still while the trace swings; +14 cents with ±6 vibrato at ±15 tolerance keeps the green on; after turning a peg the number reads 0 within 0.45 s; a 25-cent step reads within 3 cents when the line arrives (unit tests)
- [A] Scales: a slurred semitone step (E→F, B→C, C→B) with the previous note still ringing reads the new note's own offset within 2 cents from 0.2 s after the change; after a note change the needle starts from the new note's median, not from the old note's smoothed value (unit tests)
- [A] Right after a note change the number and the green read the new note: E→F played 30 cents sharp over the ringing E shows no green in its first two frames and a first number within 20 cents; the first clean measurement sets the number even inside the 1.5-cent step (unit tests)
- [A] Trace at a note change: the last frame of the old note and the first two of the new one are not drawn, and the two notes are joined straight from one settled value to the other (no tick towards the old note); a fast trill keeps half of every note and stays one line (unit tests)
- [A] One note bowed again and again (G3 / D3 / A4 / A2 / E5; 40, 50 or 250 ms between strokes; smooth and rough attacks; three noise seeds) never goes to "--", never changes note, and leaves one unbroken pitch trace; after the sound stops the note lingers about 0.5 s (unit tests with the real analyzer)
- [A] Another player's note above yours at −10 dB (fifth, third, sixth, fourth), even if it started first, never replaces your note; two notes at the same level read as the lower one, steadily
- [A] The tuning routine over room rumble (brown noise): G3 alone with a −20 dB fundamental reads G3 in every frame; G3 + D4, D4 + A4 and A4 + E5 bowed together read the lower string in every frame (three noise seeds); single notes with irregular spectra are never shown an octave up (unit tests with the real analyzer; benchmark signals *_rumble)
- [A] A bow change does not kink the trace: three to five frames 10 to 40 cents off that come back leave the line where it was; a pitch that moves and stays (a peg nudged 25 cents) is followed in one step once four frames agree; a slow peg turn and vibrato are followed exactly as before, and so is a note that trembles from its first frame; a note whose first frames are off reads the settled pitch as soon as it settles (tracker unit tests; analyzer test with a 60 ms dip)
- [A] A note name is not flashed in passing: a slide from one note to another shows only the two, the new name appearing when two frames agree within 6 cents; a clean change is as quick as before; a pitch that never settles changes name after 8 frames; the two frames may sit either side of a dropout (tracker unit tests)
- [A] The needle never shows a value between two notes: a far candidate doesn't move it until confirmed, then it snaps; a slow slide (up to about 6 cents a frame) is followed continuously, a faster one is held and then followed in a step (tracker unit tests)

## Metronome
- [A] Plays without the mic
- [A] Play/stop from the card button, the header button (whenever collapsed: ▶ when stopped, ■ when playing) and the space bar
- [A] Header beat dots are one size in collapsed and expanded, playing or stopped. On both rows the two end dots, where the beats land, are full size and the dots between them 0.85×; the sweeping light grows a dot between to 0.9× and a subdivision to 1.25× (1.4× on the full-size row), larger than an end dot at rest
- [A] Beat dots: the first beat of a bar lights green, the other beats red, both with a glow; subdivisions light grey without one. With no time signature there is no bar, so every beat lights green like a first beat (the click is still the plain beat)
- [A] BPM −/+, drag (follows finger speed: 6 px per BPM slowly, 2 px fast), clamped to 40–200
- [A] Time signatures none/2/4/3/4/4/4/6/8, subdivisions; 6/8 disables subdivisions, counts the tempo in dotted quarters (♩. glyph in the header, a bar = two beats of three eighths) (unit tests + e2e)
- [A] Volume slider: square taper — half is −12 dB, a tenth −40 dB, 0 is silent (unit test)
- [A] Cello C2 (65 Hz), double bass B0 (30.9 Hz, 5-string), C1 (extension) and a loose E string (38.9 Hz) read their own note steadily within 0.3 s (unit tests)
- [A] Turning the A = drum while a note sounds relabels it on the very next frame; dragging 440 → 443 never moves the Hz readout (unit tests)
- [A] Playing: the card flashes green when the first beat's dot lights — the first beat of each bar, or every beat with no time signature (other beats and subdivisions are on the LED row). Collapsed, its face and edge for 0.22 s; expanded and full, its edge with a soft inner glow, held briefly and fading out over 0.42 s. A flash never lasts more than 60 % of the time to the next one. The tuner header never flashes
- [A] Settings › First-beat flash (on by default): off stops the edge flash on the expanded and full-size metronome; the collapsed bar keeps its flash, the cue you catch from the corner of your eye while watching the tuner (kept after reload)
- [A] Playing never changes the size; the size button goes collapsed ⇄ expanded, and from full one step down to expanded. Full is reached by dragging the card up or with the "Show metronome only" button in the expanded header
- [A] Phone, expanded: the header's left slot is the "Show metronome only" button instead of ♩ = 80 — the BPM shows once, as the big number with its beat note and an equals sign (♩ = 80, ♩. = 60 in 6/8), as tempo is written in a score; collapsed shows ♩ = 80 again. The = is set as in a printed score: the digits' typeface and colour in a lighter weight at 0.85×, just below their middle, with the same space before and after it. The −, + and ▶ buttons keep one width from ♩ = 72 to ♩. = 200, and are square (as tall as they are wide, at most 48 px); their touch area reaches up above them and halfway into the gaps between them, never into the volume slider below. A drag that starts on the button moves the card and never the BPM; with the keyboard, focus moves to the button that takes its place. The header dots stay centred with their spacing down to 320 px, and at 320 px in English ▶ stays inside the card
- [A] Collapsed on a phone: the tempo (♩ = 80) sits midway between the card's left edge and the first dot, and does not jump when the card expands; ▶ and ∧ split the gap between them, so ▶ responds over 44 px; the dots stay put from ♩ = 40 to ♩. = 200 in 4/4 and 6/8 (320, 384 and 430 px)
- [A] Dragging the card follows the finger: up grows a step, down shrinks a step; a short drag springs back. With reduced motion a 40 px push moves one step, up or down
- [A] Moving the card (button or drag, up and down through all three stages) never re-creates the tuner trace's bitmap — the trace is drawn at the bottom of a screen-tall bitmap; the hidden part stays blank and the toast's position is set on the toast, not the page root. [D] On iPhone, dragging the card follows the finger without stutter, with the tuner silent and while playing
- [A] Volume slider (card and full mode stay in sync) → saved and restored
- [A] While recording, clicks are silent and beats stay visible; the first time this happens on a device (recording with the metronome on, or starting the metronome during a recording) one notice says so ("녹음에 섞이지 않게 메트로놈 소리를 껐어요" / "녹음 중이라 메트로놈 소리는 꺼져 있어요"); never again after that (e2e)
- [A] Timing: the worklet renders 120 bpm with ≤1-sample jitter over 20 s (OfflineAudioContext e2e)
- [A] Changing BPM while playing takes effect on the next tick without restarting
- [A] Full mode fits every tested screen size without scrolling; dial text keeps its rendered size

## Play A
- [A] Tap plays A at the reference pitch and lights red; tapping again stops it
- [A] Plays without the mic and doesn't ask for it
- [A] Settings › Play A pitch (A4 / A3 / A2) is saved and restored; [D] check A3 and A2 by ear

## Drone
- [A] Header: ☰ alone on the left; DRONE, REC and ⚙ on the right. DRONE opens a 12-note picker; a note starts the drone and closes it; the button shows the note in red; tapping it stops the drone
- [A] Tapping outside only closes the picker (the tap doesn't reach the metronome); tapping DRONE again or Esc closes it
- [A] Play A and the drone turn each other off
- [A] The first time a drone note starts, one notice: the note keeps sounding, thirds and sixths over the drone are in just intonation, and tapping the button showing that note (named in it) stops it. Never again after that; people who saw the older picker notice see this one once (e2e)
- [A] While the drone sounds, in tune means in tune with the drone: a note a third or a sixth above or below it is in tune at its just place (major third −13.7, minor third +15.6, major sixth −15.6, minor sixth +13.7 cents from equal temperament), a fourth and a fifth at their pure place (∓2.0 cents); the line, the number and the green follow it and the Hz still shows the real frequency; unison and octave stay; seconds, sevenths and the tritone keep equal temperament. Starting, changing or stopping the drone moves the number at once. A small label (13 px, the grey of the enharmonic name) shows at the top left of the tuner while the drone sounds (순정률 · Just · Justa · 純正律 · 纯律 · 純律), and the screen reader adds the full term ("just intonation", "afinación justa") to what it reads. Play A changes nothing (unit tests; e2e for the label)
- [A] Plays without the mic
- [A] Play A or the drone alone never shows on the tuner: all 12 drone notes and Play A4/A3/A2 at 440 and 442 Hz, through heavy speaker distortion, room echoes and noise, show nothing in every frame (unit tests with the real analyzer)
- [A] The tuner reads the player over them: an octave below, a fifth below, and a second, third, fourth, fifth, sixth and seventh above the drone; the other strings over Play A; the same note, an octave and two octaves above from 5 cents off (unit tests)
- [A] With earphones (the tone never reaches the mic) the same note reads: Play A with an A string at −10…+10 ¢ reads within 1 ¢, a drone's tonic and octave read; through the speaker every frame is the same as before; unplugging with the tone on brings the cut back within about 0.25 s (at once on `devicechange`); a faint leak counts as heard only above a tenth of the sensitivity threshold (unit tests). e2e: a bowed open A without vibrato at A = 440 keeps reading with Play A on
- [D] With earphones on a phone: Play A and the A string in tune show 0; unplug while it sounds — the tuner shows nothing while only the tone sounds
- [D] On a phone speaker: the drone sounds like Play A, the tuner shows nothing while only it or Play A sounds and reads you over it, and the screen stays on; leaving the app stops it

## Recording
- [A] Start/stop from the header REC (the menu only lists recordings); while recording the elapsed time replaces REC inside the button and the button keeps its size; the button stays still and only its dot pulses slowly (2 s)
- [A] Without the mic, REC turns it on and then records
- [A] The first recording saved on a device: the tappable "Recording saved" notice also says recordings are kept for 30 days and Forever can be chosen in Settings; later ones are the short notice. Someone who already picked Forever gets the short one (e2e for the first and the second). In tappable notices only the closing action ("Tap to see it", "Undo") is underlined; the whole notice is still the button
- [A] New recording at the top of the list, named `YYYYMMDD_HHMM`, with its length
- [A] Newest one open, the rest behind "Show N older recordings"
- [A] Play/pause, seek, only one plays at a time
- [D] iPhone with earphones: a recording sounds in both ears (list and editor)
- [A] Delete removes it from the list and IndexedDB; undo while its notice shows (3.5 to 6 s, by the length of its text); a double tap deletes once without a failure notice
- [A] A tappable notice (undo, Tap to see it) swiped sideways goes without acting: pushed 48 px, or flicked 16 px or more at 500 px/s or faster, it slides on out the way it was pushed and fades; a shorter or slower drag slides back. With reduced motion it simply disappears
- [A] List survives a restart; items older than 30 days are deleted (can be turned off); last-7-days notice with "Keep"
- [A] An unfinished recording (app killed) is recovered on the next launch
- [A] Download: webm recordings (Android, Chromium) become a WAV up to 10 minutes (webm as is above that, except iPhone which only says so); iPhone recordings (mp4/AAC) are handed over as they are; browser download on the web, Filesystem + share sheet in the Android app. [D] Check the share sheet on a device

## Editor
- [A] Opens with title, 00:00 / length, play button enabled when ready
- [A] Play/pause, tap or drag the track to seek
- [A] Speed 0.5–1.5×, remembered per recording. Other than 1.0× the app stretches the sound itself: the position moves at the chosen speed (also a speed changed while the recording is being prepared), changing speed while playing continues from the same spot, A–B looping and the end work the same (e2e); the output is 1/speed as long and a 440 Hz tone keeps its pitch within 1 ¢ and its level within 3 % at 0.5, 0.7, 0.85, 1.25 and 1.5× (a chord within 10 % at 0.5×) (unit tests)
- [A] Tapping the speed label switches between 1.0× and the last practice speed (0.75× the first time, then whatever non-1.0 speed was used last) (e2e)
- [D] iPhone: 0.5 / 0.7 / 0.85 / 1.25× play without stutter or dropped sound; changing speed while playing continues smoothly; a recording close to 10 minutes plays at 0.5× on an older iPhone without the tab reloading (it holds about 345 MB while preparing); a recording over 10 minutes says other speeds may sound uneven
- [A] A and B show tenths of a second. Set A → set B (after A only) → loop off / on / from 1 s before; drag handles or nudge ±0.25 s
- [A] Works when webm reports an infinite duration (Android MediaRecorder), and when it reports a wrong finite one (Android Chrome: hours for seconds): the list seek bar, the editor length and seeking use the recorded length. [D] Android: drag the list seek bar and the editor handle on a recording; playback follows
- [A] Bookmarks: add (no duplicates within 0.3 s), jump, delete
- [A] Save A–B → one-channel WAV at the in-app level, A to B long (e2e); the live channel is the louder one (unit test)
- [A] Waveform on the track (peaks computed once and stored)
- [A] Bookmarks and A-B are stored with the recording and survive a restart
- [A] Rename persists
- [A] Back returns to the menu, stops audio, releases handlers

## Timer
- [A] Start/stop/reset; elapsed always counts, playing time only while playing is detected (a drone alone doesn't count)
- [A] At a first start (as for the tuner above) playing time counts only while a note is on the screen: talk near an idle tuner that the screen keeps blank adds none, a note counts from when it shows, and after a played note the same talk shows and counts as before (unit tests)
- [A] Header timer: shown only while the timer runs or holds time; played inside the bar, elapsed outside, both the same size and color (text on the fill at least 4.5:1), fill = played ÷ elapsed; tap opens the menu; reset hides it; inner time 12 px down to 338 px (iPhone mini, 360 px Android, Fold cover about 344 px), hidden below that; 105:10 / 185:40 fit and never touch DRONE
- [A] Reset shows an undo toast that restores the counts and running state
- [A] 15 minutes without sound → mic turns off; the reason stays under the start button in the tuner (no toast saying the same)

## Robustness
- [A] Offline: the service worker precache lets the tuner run after a reload without network; fonts are self-hosted
- [A] If the context is stopped from outside (iOS "interrupted"), it resumes on return; if it can't within 1.5 s, the metronome stops with a notice
- [A] App update: a new service worker is applied only when idle (no mic session in use, metronome, drone, recording or editor)
- [A] Leaving the app (another app, home, screen off) stops the metronome with no notice on return — the person left; ▶ shows and the mic reopens
- [D] The drone and Play A stop the same way, with no notice on return
- [D] Android app going to the background saves an in-progress recording and ends it (no background recording); "saved" shows on return only if the save worked
- [A] The system muting the mic during a recording pauses it; back within 1.5 s it carries on, otherwise (or never) the file is saved up to the mute with a notice; REC while muted refuses with a notice
- [D] iPhone home-screen app: REC, screen off for a minute, back → "The mic was cut off…" and the file ends where the screen went off
- [A] A notice that arrives while the app is hidden is shown on return; "Recording saved" shows after the save, not at stop
- [A] Back after the audio was stopped while hidden during a recording and it won't resume → the tuner shows the tap hint
- [D] iPhone home-screen app: force-close during a recording → the next launch recovers it and it plays
- [A] Idle (mic off, metronome stopped, no Play A or drone) suspends the context and releases audio focus
- [A] getUserMedia errors become actionable messages (no mic / another app / HTTPS required)
- [A] No silent failures: settings save, recording storage (also storage filling up during a recording, and an undone delete that can't be stored again), edit info and wake lock problems all show a toast
- [A] Worker frame p95 < 12 ms in headless Chromium. [D] Check real phones with `window.__tt.stats()`
- [D] Android back button: editor → privacy/licenses page → settings → menu → mic popup → drone picker → first-run guide (ends it) → metronome-only view (leaves it), then background on the main screen
- [D] Phone calls during and after use, Bluetooth headphone latency

## Look and feel
- [M] Screenshot baselines: 42 phone screens (dark and light Korean, English, Spanish, Japanese, Simplified and Traditional Chinese; 6 scenes each) and 7 large-screen ones (unfolded foldable, portrait tablet, landscape tablet; dark Korean) match pixel for pixel in the development environment; CI takes no screenshots (its fonts differ)
- [A] Touch targets are at least 44 px (visible size unchanged)
- [A] Play / stop / pause marks are drawn (SVG, `data-glyph`), the same on every platform, centred in their buttons
- [A] Text and control contrast meets WCAG AA in both themes
- [A] Haptic feedback: dragging the dial, the BPM or the A = drum taps once per step (8 ms), firmer on every ten (16 ms), none while recording, none when Settings › Haptic feedback is off (kept after reload)
- [D] Haptic ticks feel like a detent, not a buzz, when spinning the dial fast; the tuner doesn't read them while dragging with the mic on; on an iPhone home-screen app (iOS 18) the ticks are felt, otherwise the row is hidden or silent
- [A] First launch: dark even with the phone in light mode; the phone's language when it is Korean, English, Spanish, Japanese or Chinese and English otherwise (applied before the first paint, Korean source text hidden until the language is in), Korean on a Korean phone (from the first paint, note names 도 레 미); then Settings › Appearance and Language; status bar follows; a language chosen in Settings is kept on a Korean phone too
- [A] Language: follows the phone's first language on first launch (Korean, Japanese, Chinese Simplified/Traditional, Spanish → that language, anything else → English), then Settings › Language (six options in a 3 × 2 grid, the last card; changing it there does not move the card under the finger; note names default to 도 레 미 in Korean, ドレミ in Japanese, Do Re Mi in Spanish); no text from another language left on any screen, nothing clipped, survives a reload; the privacy policy opens in that language
- [A] Header LED row fits with a three-digit BPM on 360 px phones
- [D] Readable from 60–90 cm; REC, size and drum usable while holding a bow
- [D] Larger system font sizes on the tuner card layout
- [D] Android app: a long press on the tuner or metronome card neither selects text nor vibrates (`cap:sync` turns the web view's haptic feedback off in MainActivity, and the page cancels the long-press menu — e2e for the latter); drag ticks still vibrate
- [D] Windows Chrome: Korean, Japanese and Chinese note names and labels in the tuner draw in Malgun Gothic, Yu Gothic UI or Meiryo, Microsoft YaHei and Microsoft JhengHei, not the old default fixed-width fonts (Android, iPhone and Mac draw as before: the screenshot baselines are unchanged)
- [D] Android 15 edge-to-edge: header clear of the status bar; adaptive launcher icon, and the home-screen web app icon the same size with the outer ring clear of the edges; app name "Intonome"
- [A] Android app: the launch logo images fit the safe zone that every device icon shape keeps, one per screen density; under the system launch screen the page is a plain cover in the launch background colour, lifted only after the logo has had time to fade
- [D] Android app opens on the rings of the icon with Intonome under them on a near-black background (Android 12 and later; from a third-party home screen too on Android 13 and later), nothing cut off by the device's icon shape (check a Samsung phone); the logo fades out before the app appears, with no trace of it over the tuner
- [D] iPhone home-screen app: no gap at the bottom (iOS 26), nothing cut off in either theme
- [D] iPhone home-screen app opens on the splash (round icon and Intonome on the app background), dark when the phone is in dark mode; re-add the app to pick up a new splash
- [A] iPhone home-screen app: the first frame matches the splash image pixel for pixel and fades into the app before the 2.5 s safety removal; no such frame in a browser tab
- [D] iPhone home-screen app: no blink or trace between the splash and the app, with the status bar light or dark

## Settings / other
- [A] The screen stays on while the tuner, metronome, drone or playback runs (Wake Lock, no setting)
- [A] Playing detection: noise doesn't count; sustained string tones count after about 0.14 s (six frames) even when the first frames read wild (a click, a harmonic); a long stretch of playing followed by silence turns off within 0.25 s (unit tests). Talk nearby mostly counts as sound — the label says sound, not playing
- [A] Practice time with the metronome on: counts while the note sounds and stops when it stops, at 16ths 80–100, triplets 100 and 8ths 150 bpm; clicks alone never count (unit tests). Playback from the list doesn't count
- [A] Note names 도레미 / C D E in Korean, ドレミ / C D E in Japanese and Do Re Mi / C D E in Spanish (the other system shown small; a three-letter name such as Sol♯ is drawn smaller so the ♯ and octave stay inside the card — asserted with A = 466 so the 440 Hz test tone reads Sol♯); always C D E in English and Chinese
- [A] Recordings kept 30 days / forever; version shown at the bottom of Settings, optically centred under the wordmark; below it Privacy policy (in-app page showing the current language's section of PRIVACY.md), Contact (mail app) and Open source licenses (in-app page with the OFL and MIT texts), the dots midway between the words; both pages close with X, Esc, the edge swipe and the Android back button. [D] In the Android app Contact opens the mail app
- [A] Landscape on small phones (height ≤ 500 px) shows a notice
- [A] Phones (360 to 480 px wide) are not magnified and their viewport declaration is untouched; the column is 400 px, up to 416 px on a 480 px screen
- [A] Unfolded foldables and portrait tablets (750×832, 600×1000, 800×1280, 1024×1366) show the phone layout magnified as far as the window allows (never past 2×, never leaving less than 480×780 of layout): one centred column, nothing off screen, the tuner canvas at device ratio × magnification, the card stages as on a phone, the drone picker aligned with the tuner card
- [A] Landscape tablets (1280×800, 1366×1024): the tuner and the full-size metronome sit side by side at the same size, nothing cut off, no size buttons, dragging the card changes nothing; turning to portrait brings back one column and the card's earlier stage, and turning again brings back the two panes. Once the screen has settled nothing re-fits it
- [A] A slightly short landscape window (1000×600, 1024×600) keeps two panes drawn at about 0.94×, with nothing in the metronome pane cut off; one that would need less than 0.85× (960×540) stays one column, unmagnified
- [A] Guide on two panes: the metronome pane stays in the full view with the dial during the guide and after it; turning a tablet to landscape during the metronome step gives the two panes with the dial, and turning back gives the phone card
- [D] Android app on a foldable or tablet: the screen is magnified as in the browser (the WebView follows the page's viewport declaration only with `setUseWideViewPort(true)`, which `cap:sync` adds to MainActivity); on a phone nothing differs from before
- [D] iPad home-screen web app: magnified in portrait, two panes in landscape
