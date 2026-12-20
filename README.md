# RoadSOS: crash alerts that work with the phone in your pocket

## 1. Theme and problem

**Theme 3: Emergency care that saves crash victims.**

When a rider crashes alone, nobody may know. In 2024, hit-and-run crashes
alone killed 34,030 people in India, 19.2% of all road deaths, in 68,584
crashes ([MoRTH, Road Accidents in India 2024](https://morth.gov.in/backend/documents/uploaded/1781177676_V1gUW8tJWT.pdf), pp. 39-40).
On national highways, two-wheeler users are 45.1% of deaths (same report,
Table 2.11). A review of trauma deaths in five large Indian hospitals judged
58% of them preventable ([Roy et al., 2017](https://pmc.ncbi.nlm.nih.gov/articles/PMC5314603/)).

Two delays decide many of those deaths: **how long before anyone is told**,
and **whether the victim reaches a hospital that can treat them** rather than
the nearest building with a red cross. A crash-alert app only helps if it
works with the phone in a pocket and the screen off, and if its false alarms
are rare enough that people leave it on. Most crash-detection projects report
accuracy on synthetic sensor traces. We measure it on real roads.

## 2. Solution overview

RoadSOS is an Android app (and a web app) that:

1. **Detects a likely crash with the screen off.** A background service reads
   GPS and the accelerometer and flags a possible crash only when a sudden
   stop from sustained speed comes with an impact.
2. **Texts emergency contacts automatically** if the rider does not tap
   "I'm OK" within 30 seconds. The SMS carries the rider's name, a map link
   with GPS accuracy, and the time. No data connection or tap is needed.
3. **Can rank hospitals by what they can treat**, not just distance. The
   ranking is built and tested, but its hospital list is still empty and its
   injury profiles are drafts that no doctor has reviewed, so it does not yet
   change what a user sees.
4. **Measures its own false alarms on real trips.** A record-only trip logger
   runs the same crash rule on every journey and logs would-be alerts
   without sending anything. Every real trip is a non-crash, so each
   would-alert is a false alarm we can count per 100 km.

Earlier RoadSOS work (2026) is kept: 48 languages, offline emergency
numbers for 200 countries, Plus Codes, and nearby services.

## 3. How it works

**Crash rule** (`frontend/src/utils/crashDetector.js`, and the identical
`CrashRule.java` for the background service):

- at least 40 km/h for two or more GPS fixes, then 5 km/h or less within
  2.5 s, inside a 6 s window, then
- an accelerometer spike over 3.5 g within 3 s of that stop. Both are
  required: a stop alone is logged as hard braking and a spike alone is
  ignored (phones get dropped);
- 12 s cooldown between alerts.

A test checks that the browser app, the replay tools and the Android service
all use the same thresholds.

**Background service** (`frontend/android/.../TripService.java`): an Android
foreground service with a partial wake lock records the accelerometer at
about 60 Hz and GPS at 1 Hz. With real alerts on, it runs the crash rule
itself, sounds an alarm notification with a 30 s countdown and an "I'm OK"
button, then sends the SMS with Android's `SmsManager`.

**Record-only logger** (`/log` in the web app, the start screen in the APK):
the tester picks vehicle, phone position, road type and rain. Data is saved
in 10 s chunks to IndexedDB, survives the app being closed (trips can be
resumed), and exports as a `roadsos-trip/1` JSON file.

**Replay** (`tools/replay_trips.mjs`): runs exported trips through the crash
rule, labels night distance from the sun's position, and reports would-alerts
per 100 km and per hour by vehicle, phone position and rain. `--split` keeps
earlier trips for tuning thresholds and reports only later trips.

**Hospital capability** (`frontend/src/utils/hospitalCapability.js`): each
hospital has yes / no / unknown for 24-hour casualty doctor, CT, general
surgeon, neurosurgeon, orthopaedic surgeon, X-ray, ICU and blood bank. An
injury profile (for example `major`: casualty doctor, CT, surgeon, blood
bank) decides who can treat. For an injured victim, hospitals that can treat
come first; others keep their order. `tools/nearest_vs_capable.mjs` measures
how often the nearest hospital on our routes cannot treat a serious injury.

## 4. Setup and run

Requirements: Node 20 or newer and Python 3.11 or newer. For the APK: JDK 17
and the Android SDK (platform 34).

The web app and APK use our hosted backend by default, so no keys are needed
to run the front end. To run the backend yourself (without API keys it uses
OpenStreetMap and rule-based triage):

```
cd backend
python -m venv venv
venv\Scripts\activate          # Windows; on macOS/Linux: source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env           # keys are optional
uvicorn main:app --reload      # http://localhost:8000/docs
```

Front end:

```
cd frontend
npm install
npm run dev                 # web app at http://localhost:5173, logger at /log
npx vitest run              # unit tests
npm run apk                 # builds android/app/build/outputs/apk/debug/app-debug.apk
cd android && gradlew testDebugUnitTest   # Java crash-rule tests
```

Analyse trips and hospitals (from the repository root, with your own exported
trip files and a filled hospital list):

```
node tools/replay_trips.mjs data/trips/*.json --split
node tools/hospital_call_list.mjs --near 20.2961,85.8245 --km 40 > hospitals_to_call.csv
node tools/hospital_sheet_to_json.mjs hospitals_called.csv --district Khordha
node tools/nearest_vs_capable.mjs --hospitals frontend/src/data/hospital_capability.json --profile major data/trips/*.json
```

Field protocol: `docs/TEST_PLAN.md`. Hospital calls: `docs/HOSPITAL_CALL_SCRIPT.md`.
Doctor review: `docs/DOCTOR_REVIEW.md`.

## 5. Data and components

**Components.** No extra hardware: the rider's own Android phone. Cost to
the user: SMS at their normal rate when an alert is actually sent.

**Data collected by us**

| Dataset | What | Where |
|---|---|---|
| Field trips | 3 trips, 371.6 km, 6.0 hours; accelerometer at 60 Hz or more and GPS at 1 Hz; vehicle, phone position, road type, rain | `roadsos-trip/1` JSON, kept by the team: it holds a tester's exact route |

**Data used**

| Source | Use |
|---|---|
| OpenStreetMap (ODbL) | Nearby services |
| MoRTH Road Accidents in India 2024 | Problem evidence |
| Bundled facility list (938 entries, 200 countries) | Offline fallback from RoadSOS 2026 |

To find help, the app sends the phone's location to our server and to public
map and location services, and starting live tracking shares positions. Trip
recordings stay on the phone until the tester exports them; they contain GPS
tracks, so testers share them only with the team.

## 6. Results

### Tests

- 294 JavaScript, 26 Java and 217 Python tests: crash rule, trip recording
  and export, replay, hospital ranking, SMS channel choice, backend endpoints,
  translation key parity across 48 languages, and a check that the JavaScript
  and Java crash rules use the same thresholds.

### Emulator (Android 16, simulated GPS)

All rows except the first were run on 20 December 2026 on the test APK linked
below.

| Check | Result |
|---|---|
| Logging with the screen asleep | 0.74 km logged for 0.75 km driven; motion at ~60 Hz; 100% of time sensed |
| Sudden stop from 60 km/h with impact, real alerts on, not cancelled | Alarm notification, then SMS sent after 30 s with name, map link and accuracy |
| Same, "I'm OK" tapped | Cancelled, no SMS |
| Same, screen asleep throughout | SMS sent |
| Same, rider's name saved in Assamese | SMS sent with the name intact |
| Same, no mobile signal | Reported as failed on the phone; no SMS |
| Sudden stop without impact | No alert, no SMS |
| Impact without a stop | No alert, no SMS |
| Trip logger, stop with impact | 1 would-alert recorded, no SMS |
| Sudden stop with impact in the main app (screen on) | Crash screen, then SMS sent with no tap, then dialer opened with 108 |

This run found a serious bug, now fixed: on some phones Android refused to split
a long SOS containing emoji or an Indian script, and the app closed instead of
sending it. `SmsPartsTest` covers it. An SMS has not yet been sent from a real
phone and SIM.

### Field trips

Would-alerts are false alarms, since no trip contained a crash. So far there
are three trips, all on 20 December 2026, by car with the phone on a seat: Jonai
to Jorhat, Assam, in daylight, and highway drives of 95.1 km and 56.4 km after
dark. No threshold was tuned on any of them.

| Group | Trips | km | Night km | Hours | Would-alerts | Per 100 km | Per hour |
|---|---|---|---|---|---|---|---|
| All | 3 | 371.6 | 151.5 | 5.97 | 0 | 0.00 | 0.00 |
| Two-wheeler, rider | 0 | not tested | | | | | |
| Car | 3 | 371.6 | 151.5 | 5.97 | 0 | 0.00 | 0.00 |
| Bus | 0 | not tested | | | | | |
| Phone in trouser pocket | 0 | not tested | | | | | |
| Phone on mount | 0 | not tested | | | | | |
| Rain | 0 | not tested | | | | | |

What the trips show:

- **Impact alone would have been a bad rule.** On the day trip, bumps passed 3.5 g 53 times, up
  to 9.8 g, nearly all with the car still moving. None became an alert, because the rule
  also needs a sudden stop.
- **Ordinary stops were well clear of the limit.** On the day trip, the fastest stop from
  40 km/h to 5 km/h took 5.0 s; the rule needs 2.5 s or less.
- **Recording was complete.** 100% of the time was sensed, including 72
  minutes when the app was in the background, with 11,894 GPS fixes at a
  median accuracy of 10 m.
- **The two night drives** were also recorded in full, with no gaps: 1 hour 54
  minutes and 46 minutes, 9,603 GPS fixes, strongest jolt 5.4 g, no would-alert.

Three car trips are too few to claim a false-alarm rate. Zero alerts in 371 km
only says the true rate is probably below about 0.8 per 100 km (95% bound).
We are still counting: more trips, especially on two-wheelers and in rain, come
next.

Phone: logged as "Nothing 4a". Battery use per hour of logging: not measured.

### Where it fails

- **Crashes below 40 km/h are not detected.** Many pedestrian and city
  two-wheeler crashes happen at lower speed. This is the price of few false
  alarms; the threshold can be lowered with `--set speedFromKmh=30` and its
  false-alarm cost measured on the same trips.
- **The phone must stop with the rider.** If a rider is thrown and the bike
  slides on, or the phone is in a bag that stays on the vehicle, the speed
  collapse may not match the person.
- **Night.** The rule uses GPS and motion, not the camera, so darkness does
  not affect detection. Night matters because fewer people are around to see
  a crash, which is when the SMS matters most. Night results: two dry highway
  drives by car, 151.5 km, no would-alert. Not tested at night on a two-wheeler.
- **Rain.** GPS and accelerometer work in rain; slippery-road falls at low
  speed fall under the 40 km/h limit above. Untested: all three trips were dry.
- **Rural roads and poor signal.** GPS drops out in cuttings, under trees and
  in tunnels; the rule needs consecutive fixes, so a crash during a dropout
  can be missed. The SMS needs mobile signal; if there is none, Android does
  not send it and the app does not retry yet.
- **Battery savers.** OnePlus and other phones stop background apps unless
  the app is exempted; the logger links to the setting. Measured coverage:
  100% on all three field trips.
- **Main app alert needs the screen on.** Background alerts run only during
  a logger trip with "Send real alerts" on. The main app's alert uses the
  WebView's fused location, whose speed is smoothed differently from raw GPS.
- **No real crash data.** We measure false alarms on real roads. Detection of
  real crashes rests on the rule's design and simulated stops.
- **No hospital data yet.** Capability ranking needs hospitals to be phoned
  and the injury profiles to be reviewed by a doctor.

## 7. Demo and pitch

- Demo video (2 min): **[FILL: Google Drive link]**
- Pitch deck: **[FILL: Google Drive link]**
- Web app, to try without installing: https://roadsos-frontend.vercel.app
  (background crash alerts need the Android app)
- Android test build: [RoadSOS-FieldTest.apk](https://github.com/Arthrevs/RoadSOS/raw/main/apk/RoadSOS-FieldTest.apk) (debug build)

## 8. Team

| Name | Built |
|---|---|
| Arindam Nath | App screens, languages, trip logger and field testing |
| Prajnadeep Sarma | Crash detection, Android background service, SMS alerts and backend |
