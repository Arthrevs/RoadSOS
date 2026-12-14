"""Number priority when two sources describe the same facility.

Decided rule: Google's number wins over OpenStreetMap and Ola, because a wrong
number in a crash is worse than no number.
"""

from services.search_service import deduplicate


def _contact(name, phone, source):
    return {"name": name, "phone": phone, "source": source, "distance": 1.0}


def test_google_number_beats_osm_number():
    out = deduplicate(
        [
            _contact("Apollo Hospital", "+91 44 1111 1111", "OpenStreetMap"),
            _contact("Apollo Hospital", "+91 44 2222 2222", "Google Places"),
        ]
    )
    assert len(out) == 1
    assert "2222" in out[0]["phone"]
    assert out[0]["phoneSource"] == "Google Places"


def test_osm_number_survives_when_google_has_none():
    out = deduplicate(
        [
            _contact("Apollo Hospital", "+91 44 1111 1111", "OpenStreetMap"),
            _contact("Apollo Hospital", None, "Google Places"),
        ]
    )
    assert "1111" in out[0]["phone"]


def test_missing_number_is_filled_from_google():
    out = deduplicate(
        [
            _contact("Apollo Hospital", None, "OpenStreetMap"),
            _contact("Apollo Hospital", "+91 44 2222 2222", "Google Places"),
        ]
    )
    assert "2222" in out[0]["phone"]


def test_ola_number_never_beats_google():
    out = deduplicate(
        [
            _contact("Apollo Hospital", "+91 44 9999 9999", "Ola Maps"),
            _contact("Apollo Hospital", "+91 44 2222 2222", "Google Places"),
        ]
    )
    assert "2222" in out[0]["phone"]


def test_same_phone_from_two_names_is_one_contact():
    out = deduplicate(
        [
            _contact("GS Custom", "+91 44 2222 2222", "OpenStreetMap"),
            _contact("gs sustom", "+91 44 2222 2222", "Google Places"),
        ]
    )
    assert len(out) == 1
