# Doctor review: injury profiles

RoadSOS ranks hospitals for an injured crash victim by whether they have,
round the clock, what that injury needs. The requirements below are a
draft written by the team. They need a doctor (ideally emergency medicine
or general surgery) to correct and sign them off before the app or the
README presents them as medical guidance.

Until then `profiles_reviewed_by` in
`frontend/src/data/hospital_capability.json` stays empty and the tools print
a warning.

## Draft profiles

| Profile | Meant for | Hospital must have, 24 hours |
|---|---|---|
| `major` | Any crash victim who is unconscious, bleeding heavily, or has chest or abdominal injury | Doctor in casualty, CT scan, general surgeon, blood bank |
| `head` | Head injury: knocked out, vomiting, confused, bleeding from ear or nose | Doctor in casualty, CT scan, neurosurgeon on call, ICU |
| `limb` | Suspected broken arm or leg, conscious and breathing normally | Doctor in casualty, orthopaedic surgeon, X-ray |

The app currently uses `major` whenever the user reports an injury.

## Questions for the doctor

1. Are these the right minimum requirements for each profile? What should
   be added or removed?
2. For `major`, is a blood bank essential, or is blood storage with a
   transfusion facility enough?
3. Should a hospital with CT but no on-call neurosurgeon count for head
   injury, given it can scan and refer?
4. For a rural crash where no hospital within 30 km meets `major`, what
   should the app advise: the nearest hospital to stabilise, or the nearest
   capable one even if much further?
5. Is there a simple question a bystander can answer to choose between
   `major`, `head` and `limb`? If not, should the app always use `major`?
6. Any wording on the screen that could mislead a bystander?

## Sign-off

Reviewed by (name, qualification, hospital):

Date:

Changes made:

When signed, put the name and date into `profiles_reviewed_by` (for example
`"Dr A. Kumar, MS (General Surgery), 2026-12-16"`) and update the profiles
to match.
