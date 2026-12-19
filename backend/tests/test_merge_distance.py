"""Places that are far apart must not merge and swap phone numbers."""

from services import googleplaces_new_service as google
from services.cache import google_cache
from services.phone_utils import phones_match
from services.search_service import deduplicate


def _place(name, phone, lat, source="OpenStreetMap"):
    return {"name": name, "phone": phone, "lat": lat, "lon": 85.8, "source": source}


def test_same_name_far_apart_stays_two_places():
    out = deduplicate(
        [
            _place("Apollo Clinic", None, 20.30),
            _place("Apollo Clinic", "+91 99999 11111", 20.41, "Google Places"),
        ]
    )
    assert len(out) == 2
    assert out[0]["phone"] is None


def test_same_name_close_together_merges():
    out = deduplicate(
        [
            _place("Apollo Clinic", None, 20.300),
            _place("Apollo Clinic", "+91 99999 11111", 20.302, "Google Places"),
        ]
    )
    assert len(out) == 1


def test_shared_helpline_number_does_not_merge_stations():
    assert phones_match("100", "100") is False
    out = deduplicate([_place("A Police Station", "100", 20.30), _place("B Police", "100", 20.30)])
    assert len(out) == 2


def test_shared_switchboard_far_apart_stays_two_places():
    out = deduplicate(
        [
            _place("Kalinga Hospital North", "+91 674 666 5555", 20.30),
            _place("Kalinga Hospital South", "+91 674 666 5555", 20.41),
        ]
    )
    assert len(out) == 2


async def test_empty_google_reply_is_not_cached_for_an_hour(monkeypatch):
    seen = {}

    async def nothing(*args, **kwargs):
        return []

    async def record(key, value, ttl=None):
        seen["ttl"] = ttl

    monkeypatch.setattr(google, "_next_key", lambda: "test-key")
    monkeypatch.setattr(google, "_search_by_type", nothing)
    monkeypatch.setattr(google, "_search_by_keyword", nothing)
    monkeypatch.setattr(google_cache, "set", record)
    await google_cache.clear()
    await google.search_nearby_places(1.0, 2.0)
    assert seen["ttl"] is not None and seen["ttl"] <= 60
