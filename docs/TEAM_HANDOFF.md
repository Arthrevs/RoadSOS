# Team handoff: RoadSOS for the Road Safety Hackathon 2027

Read this first. It says what we are submitting, what has been built on the
`trip-logger` branch, how to run it, and what is left. Written 12 Dec 2026.

## 1. The hackathon in short

- **Deadline: 20 Dec 2026, 23:59 IST.** Shortlist 28 Dec. Winners felicitated
  in Bhubaneswar on 9 Jan 2027.
- Our theme: **Emergency care that saves crash victims.**
- Submit: an idea document (8 points), a code ZIP with an 8-section README, a
  video of at most 2 minutes, and a deck of at most 10 slides.
- Marks: road-safety impact 25, proof of concept tested in realistic
  conditions 20, novelty 10, technical 10, problem and evidence 10,
  feasibility 10, video 10, scalability 5.

## 2. The idea, in one paragraph

RoadSOS was not shortlisted in 2026. For 2027 the change is **evidence from
real roads**. The app detects a likely crash with the phone in a pocket and
the screen off, texts contacts by itself, and puts hospitals that can
actually treat the injury first. We then report measured numbers: false
alarms per 100 km on our own trips, and how often the nearest hospital cannot
treat a serious injury.

## 3. What is built

| Feature | What it does | Main files |
|---|---|---|
| Trip logger | Records GPS and accelerometer on every trip and logs "would have alerted". Sends nothing. Screen at `/log`, and the start screen of the APK | `frontend/src/components/TripLogger.jsx`, `hooks/useTripRecorder.js` |
| Android background service | Keeps recording with the screen off | `frontend/android/app/src/main/java/in/roadsos/fieldtest/TripService.java` |
| Background crash alerts | Opt-in tick box per trip: alarm, 30 s "I'm OK" button, then SMS with a map link | `TripService.java`, `CrashRule.java`, `CrashAlertMessage.java` |
| SMS from the main app | On the crash screen, the APK sends the SMS with no tap | `EmergencySmsPlugin.java`, `components/CrashAlert.jsx` |
| Hospital capability ranking | Yes / no / unknown per hospital (CT, surgeon, blood bank and so on); unknown never counts as yes | `utils/hospitalCapability.js`, `data/hospital_capability.json` |
| Replay | Runs recorded trips through the crash rule; false alarms per 100 km | `tools/replay_trips.mjs`, `utils/tripReplay.js` |
| Hospital tools | Call sheet, sheet-to-app converter, nearest-vs-capable measurement | `tools/hospital_*.mjs`, `tools/nearest_vs_capable.mjs` |
| Honesty fixes | Removed the made-up ETA, default speed and hospital name from alert screens | `components/DispatchScreen.jsx`, `CrashAlert.jsx` |
| Translations | New main-app text in all 48 languages (the logger screen is English only) | `frontend/src/i18n/` |

**The crash rule:** at least 40 km/h for two or more GPS fixes, then 5 km/h
or less within 2.5 s. An accelerometer spike over 3.5 g only confirms; it
never fires alone. The JavaScript and Java copies must stay the same, and a
test checks their thresholds.

## 4. Get it running

```
git clone https://github.com/Arthrevs/RoadSOS.git
cd RoadSOS
git checkout trip-logger
cd frontend
npm install
npm run dev
```

Open `http://localhost:5173` (app) or `http://localhost:5173/log` (logger).
Tests: `npx vitest run`.

**Android APK** (Windows): needs JDK 17 and the Android SDK (platform 34).
Set `ANDROID_HOME` to the SDK folder, then in `frontend`:

```
npm run apk
```

The APK appears at `frontend/android/app/build/outputs/apk/debug/app-debug.apk`.
It is not stored in git; you can also just ask for the built file.

**Try it on your phone:** install the APK, allow location and notifications,
and set battery use to "Don't optimise" (button on the logger screen). Tap
"Start logging". To try alerts, open the main app, save **your own number**
as the emergency contact, then tick "Send real alerts" on a new trip. Leave
that box off for test trips.

## 5. What has been tested, and what has not

Passing: 225 JavaScript tests and 8 Java tests. On an Android 16 emulator with
simulated GPS: screen-off logging, the SMS from both the main app and the
background service, and cancel with "I'm OK".

**Not tested: any real phone.** Battery savers on OnePlus and Nothing phones
may behave differently. No real trip has been recorded yet, and no hospital
has been called, so there are no field numbers yet. Details and the phone
checklist are in [TEST_PLAN.md](TEST_PLAN.md).

## 6. Known problems

- **Nearby services rely on free public map servers.** The backend asks three
  (Overpass, Nominatim, Photon) so one failing does not empty the list, and
  the app falls back to its built-in directory if all three do. A search can
  take about 10 seconds. Most OpenStreetMap entries in India have no phone
  number. Setting `GOOGLE_PLACES_API_KEY` on Render would add numbers.
- Crashes below 40 km/h are not detected.
- The SMS needs mobile signal and is not retried.
- The hospital data file is empty until the calls are done.

## 7. What is left, before 20 Dec

Put a name against each.

| Task | Guide | Owner |
|---|---|---|
| Install the APK on both phones, run checks D1–D9 | [TEST_PLAN.md](TEST_PLAN.md) section 4 | |
| Log trips every day you travel (vehicle, phone position, rain); export and keep the files | TEST_PLAN.md section 5 | |
| Phone hospitals near our routes | [HOSPITAL_CALL_SCRIPT.md](HOSPITAL_CALL_SCRIPT.md) | |
| Get a doctor to correct and sign the injury requirements | [DOCTOR_REVIEW.md](DOCTOR_REVIEW.md) | |
| Add a Google Places key on Render (phone numbers) | section 6 above | |
| Fill the `[FILL]` gaps and use as the repo README | [SUBMISSION_README.md](SUBMISSION_README.md) | |
| Idea document (8 points), deck (10 slides), 2-minute video | section 1 above | |

Do the trips and hospital calls first: every number in the README depends on
them, and they cannot be rushed on the last day.
