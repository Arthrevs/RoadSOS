"""Only places that can treat a crash victim may be listed as hospitals.

The names below come from live search results that showed up as "Hospital".
"""

import pytest

from services.care_filter import filter_hospitals, is_crash_care

KEEP = [
    "Pradyumna Bal Memorial Hospital (KIMS)",
    "Life Superspeciality Hospital",
    "SWASTHYA MULTISPECIALITY HOSPITAL",
    "Sms 24/7 Emergency & Trauma Care",
    "Primary Health Center",
    "Prathamika Swathakendra",
    "UPHC BAMPHAKUDA",
    "Community Health Centre",
    "SCB Medical College",
    "Unit-6 Capital Hospital",
    "Dr. B.R. Ambedkar Hospital",
    "Shree Nursing Home",
    "Kalinga Eye and Trauma Hospital",
    "जिला अस्पताल",
    "ଜିଲ୍ଲା ଡାକ୍ତରଖାନା",
    "Hôpital Saint-Louis",
    "BARAKERA C.H.C CENTRE",
    "FRU Ruksin",
]

DROP = [
    "not yet dicided",
    "Roshan",
    "Bhubaneswar Patia",
    "Telengapitha",
    "Sai Dental Clinic Bhubaneswar",
    "sai poly clinic",
    "Accounts section",
    "E BLOCK Fountain , KIMS hospital",
    "MFM UNIT, KIMS PBMH",
    "117 surgery opd kiim",
    "Dr Prasanta Pradhan",
    "Dr. Bijoy Kumar Sahoo - Best Surgeon in Bhubaneswar hospital",
    "Dr.Susanta Kumar Paikaray - Best Oncologist",
    "SUDARSHAN HEALTH AND WELLNESS CLINIC",
    "City Eye Hospital",
    "Apollo Pharmacy",
    "Pet Animal Hospital",
    "Sharma Medical",
    "Aristo EyeCare Hospital",
    "SWASTHYA PHARMA",
]


@pytest.mark.parametrize("name", KEEP)
def test_crash_care_is_kept(name):
    assert is_crash_care({"name": name})


@pytest.mark.parametrize("name", DROP)
def test_other_places_are_dropped(name):
    assert not is_crash_care({"name": name})


def test_a_map_hospital_tag_is_trusted_but_not_over_the_name():
    assert is_crash_care({"name": "Sum Ultimate", "_hospital_tag": True})
    assert not is_crash_care({"name": "City Dental Hospital", "_hospital_tag": True})


def test_filter_leaves_other_categories_and_hides_the_internal_flag():
    out = filter_hospitals(
        [
            {"name": "Roshan", "category": "hospital"},
            {"name": "Roshan", "category": "repair"},
            {"name": "Sum Ultimate", "category": "hospital", "_hospital_tag": True},
        ]
    )
    assert out == [
        {"name": "Roshan", "category": "repair"},
        {"name": "Sum Ultimate", "category": "hospital"},
    ]
