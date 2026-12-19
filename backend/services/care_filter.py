"""Keeps the "hospital" category to places that can treat a crash victim.

Map sources file dentists, single doctors, hospital fountains and half-made
listings under "hospital", and an injured person could be driven to one. A
place is listed only if the map data tags it as a hospital or its name says
it is one, and nothing in the name says it cannot take trauma.
"""

from __future__ import annotations

import re

# A part of a building, a shop or an animal service: never a place to go.
_NOT_A_FACILITY = re.compile(
    r"fountain|accounts?\b|section\b|canteen|parking|hostel|office\b|counter\b|library|toilet"
    r"|\bopd\b|\bunit\b(?![ -]?\d)|\b[a-z] block\b|pharmacy|chemist|medical store"
    r"|diagnostic|patholog|\blab\b|veterinar|\bpet\b|animal|\bpharma\b"
)
# Care that does not cover trauma, unless the name also says it does.
_NARROW_CARE = re.compile(
    r"dental|dentist|\beye|netralaya|ophthal|\bskin\b|derma|\bhair\b|cosmetic|hom(?:o)?eo"
    r"|ayur|unani|naturopath|physio|\bivf\b|fertility|maternity|mental|psychiatr|de-?addiction"
    r"|rehab|acupunct"
)
_BROAD_CARE = re.compile(
    r"trauma|emergency|casualty|multi[ -]?special|medical college|general hospital"
    r"|district hospital"
)
# Listings for one doctor rather than a facility.
_PRACTITIONER = re.compile(r"ologist|\bsurgeon\b|\bphysician\b|\bbest\b")
_DOCTOR_PREFIX = re.compile(r"^\s*dr\b")
_SAYS_HOSPITAL = re.compile(r"hospital|nursing home")

_SAYS_CARE = re.compile(
    r"hospital|\bhosp\b|h[oô]pital|krankenhaus|klinikum|ospedale|rumah sakit|病院|医院|مستشفى"
    r"|больница|nursing home|medical college|medical cent|medical institute"
    r"|institute of medical|medical sciences|\baiims\b|trauma|emergency|casualty"
    r"|polyclinique|\bfru\b|health cent|swast?h?ya|swathakendra|\bu?[cp]hc\b|chikitsalaya|sarkari medical"
    r"|अस्पताल|हॉस्पिटल|चिकित्सालय|रुग्णालय|ଡାକ୍ତରଖାନା|ହସ୍ପିଟାଲ|হাসপাতাল|மருத்துவமனை"
    r"|ఆసుపత్రి|హాస్పిటల్|ಆಸ್ಪತ್ರೆ|ആശുപത്രി|ਹਸਪਤਾਲ|હોસ્પિટલ"
)


def is_crash_care(contact: dict) -> bool:
    name = (contact.get("name") or "").casefold()
    name = re.sub(r"\b(\w)\.(?=\w\b)", r"\1", name)  # "C.H.C" -> "chc"
    broad = bool(_BROAD_CARE.search(name))
    if _NOT_A_FACILITY.search(name) and not re.search(r"trauma|emergency|casualty", name):
        return False
    if _NARROW_CARE.search(name) and not broad:
        return False
    if _DOCTOR_PREFIX.search(name) and not _SAYS_HOSPITAL.search(name):
        return False
    if _PRACTITIONER.search(name):
        return False
    return bool(contact.get("_hospital_tag")) or bool(_SAYS_CARE.search(name))


def filter_hospitals(contacts: list[dict]) -> list[dict]:
    """Drop unsuitable hospital entries and remove the internal tag flag."""
    kept = [c for c in contacts if c.get("category") != "hospital" or is_crash_care(c)]
    return [{k: v for k, v in c.items() if k != "_hospital_tag"} for c in kept]
