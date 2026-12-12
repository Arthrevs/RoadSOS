# RoadSOS field-test build: test plan

Covers the parts added for the 2027 submission: the record-only trip logger,
the Android background service, the replay and hospital tools, the automatic
crash SMS, hospital capability ranking, and the removal of made-up figures
from the alert screens.

The claim the README will make is a measured one: "on N km of real riding,
the crash rule would have alerted X times per 100 km". Every test below
exists to make that number trustworthy, or to make sure an alert that does
fire reaches someone.

## 1. What is tested, and how

| Area | Risk if it is wrong | Test type | Where |
|---|---|---|---|
| Crash rule (`crashDetector.js`) | Field numbers describe a different rule from the one in the app | Unit, plus a parity test that reads `useLocation.js` | `crashDetector.test.js` (11) |
| Trip maths (`tripMath.js`) | Wrong km, so wrong alerts per 100 km | Unit | `tripMath.test.js` (7) |
| Replay (`tripReplay.js`) | Replayed alerts differ from what happened live; night km wrong | Unit with synthetic trips | `tripReplay.test.js` (11) |
| Capability ranking (`hospitalCapability.js`) | An unconfirmed hospital is shown as able to treat | Unit | `hospitalCapability.test.js` (12) |
| SOS channel (`chooseSosChannel`, `sosNumbers`) | Demo sends a real SMS, or a real crash sends nothing | Unit | `sosDispatchRouting.test.js` (+4) |
| Logger screen `/log` | Recording silently stops, export loses data | Browser run with simulated GPS and motion | Manual, steps in section 3 |
| Android service, SMS plugin | Sensing stops when the screen is off; SMS not sent | On-device checks, emulator run | Section 4 |
| Java crash rule (`CrashRule.java`) | Background alerts follow a different rule from the app | JUnit, plus Vitest threshold parity | `CrashRuleTest` (8), `nativeAlerts.test.js` |
| Real-alert switch (`serviceOptions`) | A test trip texts contacts on a false alarm | Unit | `nativeAlerts.test.js` |
| Translations | Missing keys break other languages | Existing `data-integrity.test.js` | Unchanged |

Rules for the unit tests:

- A test feeds data in and checks the result. No React hooks, no IndexedDB,
  no network; that is what lets the same modules run in Vitest, the browser
  and Node scripts.
- Every rule change gets a case that would have failed before it.
- Timing cases always state both the GPS fix time and the arrival time,
  because the live app compares motion samples with arrival time.

## 2. Coverage targets

| Code | Target | Now |
|---|---|---|
| `crashDetector.js`, `tripMath.js`, `tripReplay.js`, `hospitalCapability.js` | Every branch that changes a result | Met, by review; no coverage tool is set up |
| `sosDispatch.js` decision functions | Every channel outcome | Met |
| `useTripRecorder.js`, `TripLogger.jsx` | The browser run in section 3 passes before each APK build | Manual |
| Java service and plugins | Section 4 passes on both phones before field trips start | Not yet run |

Line coverage is not a goal in itself. The pure modules are small enough to
cover fully; the hook and the Java code are cheaper to check by running them
than to mock.

## 3. Browser run (before every APK build)

Run `npm run dev`, open `http://localhost:5173/log`, and stub GPS and motion
from the console (`navigator.geolocation.watchPosition` and a
`devicemotion` dispatch at 50 Hz).

| # | Do | Expect |
|---|---|---|
| B1 | 30 s at 60 km/h, then speed 0.3 m/s | 1 would-alert, `gps_velocity`, about 0.5 km |
| B2 | As B1 with a 5 g sample just before the stop | Trigger `gps+accel` |
| B3 | Slow from 60 to 0 over 5 s | No alert |
| B4 | End the trip, export it | File has every sample and fix; `ended=true` |
| B5 | Run the export through `node tools/replay_trips.mjs` | Same alert count as the live screen |
| B6 | Start a trip, reload the page mid-trip | Notice says a trip was interrupted; Resume continues it, and the away time counts as not sensed |
| B7 | Same, then press End it here | Trip closes at the last saved time and still exports |
| B8 | Open `/` | Main app loads as before |

## 4. On-device checks (Nothing Phone 2 and OnePlus Nord)

Install `RoadSOS-FieldTest.apk` on both phones. Set battery use to
Unrestricted from the logger's Battery settings button first.

| # | Do | Expect |
|---|---|---|
| D1 | Start a trip; allow location (Allow all the time if offered) and notifications | "Logging trip" notification appears |
| D2 | Lock the screen for 15 minutes while travelling | On unlock: coverage at least 95%, distance close to the map's |
| D3 | Swipe the app away mid-trip, reopen | Interrupted notice; Resume picks up and the service data since then is drained |
| D4 | Reboot mid-trip, reopen | Trip shows as interrupted; End it here keeps the saved data |
| D5 | Export and share to Drive or WhatsApp | File opens on a laptop and replays |
| D6 | In the main app (Open RoadSOS app), save your own number as emergency contact | SMS permission prompt appears |
| D7 | Trigger the crash alert (demo trigger off) and let the countdown run | SMS arrives on your number with location, with no tap; screen says "SMS sent automatically" |
| D8 | Deny SMS permission and repeat D7 | Falls back to WhatsApp or the SMS app as before |
| D9 | Leave the phone on a desk for 8 hours logging | No would-alerts; note battery use per hour |

Record per phone: Android version, battery use per hour logging, coverage
with the screen off, and anything the phone's own battery saver did.

### Emulator results (12 Dec 2026, Pixel 9a image, Android 16)

GPS was driven with `adb emu geo fix` (speed in knots) and the WebView was
controlled over DevTools.

| Check | Result |
|---|---|
| D1 service starts | Pass: foreground service of type location, notification shown |
| D2 screen off (emulator) | Pass: screen asleep from second 12 of 51; 0.74 km logged for 0.75 km driven, motion at about 60 Hz, 100% sensed |
| Sudden stop in the logger | Pass: 1 would-alert, `gps_velocity` |
| D7 automatic SMS | Pass: drive then sudden stop in the main app opened the crash alert; after the countdown the SMS (name, Plus Code, place, coordinates) was sent to the saved contact with no tap, then the dialer opened with 108 |
| Background real alert, not cancelled | Pass: service raised the alarm notification with a 30 s countdown, then sent its own SMS (name, map link, accuracy, time) and showed "Emergency SMS sent" |
| Background real alert, I'm OK tapped | Pass: state `cancelled`, 0 SMS sent |
| Background real alert, screen asleep throughout | Pass: detected and sent with the screen off |
| Real alerts off (default) | Pass: sudden stops are logged as would-alerts only; nothing is sent |
| Bugs found and fixed | Motion Hz showed 0 in the APK (data arrives in 10 s batches); the alert line showed the speed after the stop instead of before |

An emulator does not show what a real phone's battery saver does, so D2, D3,
D4 and D9 must still be run on the Nothing Phone 2 and OnePlus Nord.

## 5. Field protocol for the README number

- Every trip is a non-crash, so every would-alert is a false alarm.
- Fill in vehicle, phone position, road type and rain before each trip.
- Use `replay_trips.mjs --split`: choose any threshold changes on the earlier
  half of trips only, and report the later half.
- Report per 100 km and per hour, by vehicle and phone position, with night
  and rain separated. Small groups get their trip count shown next to them.
- Mark potholes, speed breakers and hard braking with the in-trip buttons so
  alerts can be matched to causes.

## 6. Gaps, in order of risk

1. **The Android code has not run on a phone.** The emulator could not
   start (not enough disk space). D1 to D9 are the first real test.
2. **No test catches a real crash.** The field data measures false alarms
   only. Detection of real crashes rests on the rule's design and the
   synthetic cases; the README must say so.
3. **The hook and screens have no automated tests.** A change to
   `useTripRecorder.js` is checked only by the browser run. Adding React
   Testing Library for B1 to B7 is the next step if the hook keeps changing.
4. **The service's buffer limit and drain have no unit tests.** They are
   checked on the emulator and device only.
5. **Hospital data is empty** until phone checks are done and a doctor
   reviews the injury profiles. The tools warn while
   `profiles_reviewed_by` is blank.
6. **Distances in `nearest_vs_capable.mjs` are straight-line**, so extra
   travel to a capable hospital is a lower bound.
7. **In the browser, up to 10 s before a close are lost**: data is saved
   every 10 s. In the APK the service keeps its own buffer, so this applies
   only to the web logger. Checked in the browser run (B6): chunks stay in
   order across a resume and the time away counts as not sensed.
8. **The logger and the live alert read GPS differently.** The logger uses
   the phone's raw GPS through the background service; the main app's crash
   alert uses the WebView's location, which comes from Google's fused
   location and smooths speed. On the emulator the fused speed jumped
   between 0 and 60 km/h for single fixes. Field false-alarm rates therefore
   describe the rule on raw GPS. Compare the two on one real trip by running
   the main app and the logger together.
9. **The main app's crash alert still needs the screen on.** Background
   alerts work only during a logger trip with "Send real alerts" ticked.
   The Java rule (`CrashRule.java`) is a copy of the JavaScript one; a
   Vitest check compares their thresholds and `CrashRuleTest` (8 JUnit
   tests, `gradlew testDebugUnitTest`) repeats the main cases.
