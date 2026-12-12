# Hospital call script

Goal: for each hospital near the test routes, find out whether it can treat
a serious crash injury at night, not just whether it is open. The answers
fill `frontend/src/data/hospital_capability.json`, which the app uses to
put hospitals that can treat serious injuries first.

## 1. Make the call sheet

```
node tools/hospital_call_list.mjs --near 20.2961,85.8245 --km 40 > hospitals_to_call.csv
```

Change `--near` to the centre of your test routes. The sheet lists
hospitals nearest first. Open it in Google Sheets or Excel.

- Skip eye, dental, ayurveda, homeopathy and skin clinics: they do not
  take trauma. Delete those rows.
- OpenStreetMap has phone numbers for very few hospitals. Search the
  hospital name on Google Maps and copy the number into `phone`.
- Call the government hospitals (district headquarters hospital,
  sub-divisional hospital, CHC) and the large private ones first.

## 2. On the call

Ask for the casualty or emergency desk. Say:

> "Hello, I am a student at [college] working on a road-safety project with
> IIT Madras. I have five quick questions about what your casualty can handle
> at night, so an app can send crash victims to the right hospital. It takes
> two minutes."

Hindi:

> "Namaste, main [college] ka student hoon, IIT Madras ke saath road safety
> project par kaam kar raha hoon. Raat mein aapka casualty kya sambhal sakta
> hai, iske baare mein paanch chhote sawaal hain, taaki app accident wale
> mareez ko sahi hospital bheje. Do minute lagenge."

Ask about **2 am on a Sunday**, not office hours:

| Column | Question | Hindi |
|---|---|---|
| `emergency_24x7` | Is a doctor in casualty all night, every night? | Kya casualty mein poori raat doctor rehte hain, roz? |
| `ct_24x7` | If a crash victim comes at 2 am, can you do a CT scan there and then? | Raat 2 baje accident ka mareez aaye toh kya turant CT scan ho sakta hai? |
| `general_surgeon_24x7` | Is a general surgeon available at night to operate? | Raat mein operation ke liye general surgeon milte hain? |
| `neurosurgeon_on_call` | For a head injury, is a neurosurgeon on call? | Sar ki chot ke liye neurosurgeon on-call hain? |
| `orthopaedic_24x7` | For a broken leg or arm at night, is an orthopaedic surgeon available? | Raat mein haddi tootne par orthopaedic doctor milte hain? |
| `xray_24x7` | Is X-ray available at night? | Raat mein X-ray hota hai? |
| `icu` | Do you have ICU beds? | ICU bed hain? |
| `blood_bank` | Do you have a blood bank or blood storage in the hospital? | Hospital mein blood bank ya blood storage hai? |

Write `yes`, `no` or `unsure`. If they say "usually", "depends" or "call
first", write `unsure`. An unsure answer is shown as "not confirmed" and is
never counted as yes, so do not round up.

Then fill in:

- `verified_on`: today's date as `YYYY-MM-DD`
- `verified_by`: your initials
- `spoke_to`: who answered, e.g. "casualty desk" or "duty doctor"
- `notes`: anything useful ("CT only till 10 pm", "refers head injuries to
  SCB Cuttack")

If nobody picks up after two tries, leave `verified_on` blank. Unverified
rows are left out of the app.

## 3. Put the answers into the app

Download the sheet as CSV, then:

```
node tools/hospital_sheet_to_json.mjs hospitals_called.csv --district "Khordha"
```

It refuses to write the file if a row has bad coordinates, a duplicate id or
a date in the wrong format, and lists the rows to fix. When it succeeds it
prints how many hospitals can treat each injury type.

## 4. The number for the README

```
node tools/nearest_vs_capable.mjs --hospitals frontend/src/data/hospital_capability.json \
     --profile major --every-km 1 trips/*.json
```

This gives "on N km of our test routes, the nearest hospital could not treat
a serious injury at X% of points; the nearest one that could was a median of
Y km further". The distances are straight-line, so they are lower bounds.

Re-call any hospital whose `verified_on` is more than six months old.
