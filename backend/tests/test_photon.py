"""Photon is the second OpenStreetMap source, used when Overpass is down.

The public Overpass servers have failed or blocked the deployed backend
before, which left every search empty. These tests use canned replies.
"""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from services import cache as cache_module
from services import nominatim_places, photon_service, search_service


@pytest.fixture(autouse=True)
def _no_nominatim(monkeypatch):
    monkeypatch.setattr(search_service, "fetch_nominatim", AsyncMock(return_value=[]))


def _feature(osm_id, value, name, lat, lon, key="amenity"):
    return {
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "properties": {"osm_id": osm_id, "osm_key": key, "osm_value": value, "name": name},
    }


@pytest.fixture(autouse=True)
def _clear_cache():
    cache_module.overpass_cache._data.clear()
    yield


def test_feature_becomes_a_contact():
    c = photon_service.parse_feature(
        _feature(7, "hospital", "City Hospital", 12.98, 77.6), 12.97, 77.59
    )
    assert c["name"] == "City Hospital"
    assert c["category"] == "hospital"
    assert c["id"] == "osm_7"
    assert c["phone"] is None
    assert 1 < c["distance"] < 2


def test_unnamed_or_unknown_features_are_dropped():
    assert photon_service.parse_feature(_feature(1, "hospital", None, 1, 1), 1, 1) is None
    assert photon_service.parse_feature(_feature(2, "bench", "A bench", 1, 1), 1, 1) is None
    assert photon_service.parse_feature({"properties": {}}, 1, 1) is None


def test_fetch_merges_groups_and_sorts_by_distance():
    async def fake(client, lat, lon, tags, limit):
        if "amenity:police" in tags:
            return [_feature(2, "police", "Town Police", 12.971, 77.59)]
        if "amenity:hospital" in tags:
            return [_feature(1, "hospital", "City Hospital", 12.99, 77.59)]
        return []

    with patch.object(photon_service, "_request", fake):
        out = asyncio.run(photon_service.fetch_photon(12.97, 77.59))
    assert [c["name"] for c in out] == ["Town Police", "City Hospital"]


def test_partial_failure_is_returned_but_not_cached():
    async def fake(client, lat, lon, tags, limit):
        if "amenity:police" in tags:
            raise ValueError("boom")
        if "amenity:hospital" in tags:
            return [_feature(1, "hospital", "City Hospital", 12.99, 77.59)]
        return []

    with patch.object(photon_service, "_request", fake):
        out = asyncio.run(photon_service.fetch_photon(12.97, 77.59))
    assert len(out) == 1
    assert len(cache_module.overpass_cache._data) == 0


def _c(name, category="hospital", phone=None, cid=None):
    return {"id": cid or name, "name": name, "category": category, "phone": phone, "distance": 1.0}


def test_photon_is_used_when_overpass_fails():
    with (
        patch.object(search_service, "build_and_fetch_query", AsyncMock(side_effect=RuntimeError)),
        patch.object(search_service, "fetch_photon", AsyncMock(return_value=[_c("A")])),
    ):
        out = asyncio.run(search_service._safe_osm(12.97, 77.59))
    assert [c["name"] for c in out] == ["A"]


def test_slow_overpass_does_not_delay_photon_results():
    async def slow(*args, **kwargs):
        await asyncio.sleep(5)
        return []

    with (
        patch.object(search_service, "build_and_fetch_query", slow),
        patch.object(search_service, "fetch_photon", AsyncMock(return_value=[_c("A")])),
        patch.object(search_service, "OVERPASS_GRACE_S", 0.05),
    ):
        out = asyncio.run(asyncio.wait_for(search_service._safe_osm(12.97, 77.59), 1))
    assert [c["name"] for c in out] == ["A"]


def test_overpass_entries_come_first_because_they_carry_phones():
    over = [_c("A", phone="+91 80 1234 5678", cid="osm_1")]
    photon = [_c("A", cid="osm_1"), _c("B", cid="osm_2")]
    with (
        patch.object(search_service, "_safe_overpass", AsyncMock(return_value=over)),
        patch.object(search_service, "fetch_photon", AsyncMock(return_value=photon)),
    ):
        out = asyncio.run(search_service._safe_osm(12.97, 77.59))
    assert [c["name"] for c in out] == ["A", "B"]
    assert out[0]["phone"]


def test_nominatim_place_keeps_its_phone_number():
    place = {
        "osm_id": 5,
        "category": "amenity",
        "type": "police",
        "name": "R1 Police Station",
        "lat": "13.01",
        "lon": "80.22",
        "extratags": {"phone": "044 2345 2608"},
    }
    c = nominatim_places.parse_place(place, 13.0, 80.22, region="IN")
    assert c["category"] == "police"
    assert c["phone"]
    assert nominatim_places.parse_place({"lat": "x"}, 13.0, 80.22) is None


def test_one_working_source_is_enough(monkeypatch):
    monkeypatch.setattr(search_service, "fetch_nominatim", AsyncMock(return_value=[_c("N")]))
    with (
        patch.object(search_service, "build_and_fetch_query", AsyncMock(side_effect=RuntimeError)),
        patch.object(search_service, "fetch_photon", AsyncMock(side_effect=RuntimeError)),
    ):
        out = asyncio.run(search_service._safe_osm(12.97, 77.59))
    assert [c["name"] for c in out] == ["N"]
