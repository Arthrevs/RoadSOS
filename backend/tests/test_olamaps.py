"""Ola Maps adapter: mapping, failure tolerance, and the no-phones rule."""

import pytest

from services import olamaps_service as ola


def _pred(**over):
    pred = {
        "description": "Apollo Hospital, Greams Road",
        "place_id": "ola-platform:123",
        "geometry": {"location": {"lat": 13.0612, "lng": 80.2438}},
        "distance_meters": 1200,
        "formatted_phone_number": "",
        "opening_hours": {"open_now": True},
    }
    pred.update(over)
    return pred


def test_maps_a_prediction_onto_the_contact_shape():
    contact = ola._to_contact(_pred(), "hospital")
    assert contact["id"] == "ola_ola-platform:123"
    assert contact["name"] == "Apollo Hospital, Greams Road"
    assert contact["category"] == "hospital"
    assert contact["lat"] == 13.0612
    assert contact["lon"] == 80.2438
    assert contact["distance"] == 1.2
    assert contact["source"] == "Ola Maps"
    # Ola is a discovery source only: an empty phone stays empty.
    assert contact["phone"] is None


def test_drops_a_prediction_without_coordinates():
    assert ola._to_contact(_pred(geometry=None), "hospital") is None
    assert ola._to_contact(_pred(geometry={"location": {}}), "hospital") is None


def test_keeps_a_dialable_phone_when_ola_provides_one():
    contact = ola._to_contact(_pred(formatted_phone_number="+91 44 2829 3333"), "hospital")
    assert contact["phone"] is not None
    assert "2829" in contact["phone"]


@pytest.mark.asyncio
async def test_search_returns_empty_without_a_key(monkeypatch):
    monkeypatch.delenv("OLA_MAPS_API_KEY", raising=False)
    assert await ola.search_nearby(13.0, 80.0) == []


@pytest.mark.asyncio
async def test_search_aggregates_types_and_survives_one_failure(monkeypatch):
    monkeypatch.setenv("OLA_MAPS_API_KEY", "test-key")

    async def fake_request(path, params):
        if params["types"] == "police":
            raise RuntimeError("ola is down")
        return {"predictions": [_pred()]}

    monkeypatch.setattr(ola, "_request_json", fake_request)

    contacts = await ola.search_nearby(13.0, 80.0)
    # Four categories fire; one failing must not lose the other three.
    assert len(contacts) == len(ola.OLA_TYPES) - 1


@pytest.mark.asyncio
async def test_driving_distance_parses_a_successful_matrix(monkeypatch):
    monkeypatch.setenv("OLA_MAPS_API_KEY", "test-key")

    async def fake_request(path, params):
        return {"rows": [{"elements": [{"distance": 7127, "duration": 1295, "status": "OK"}]}]}

    monkeypatch.setattr(ola, "_request_json", fake_request)

    assert await ola.driving_distance(1, 2, 3, 4) == {"distance_m": 7127, "duration_s": 1295}


@pytest.mark.asyncio
async def test_driving_distance_returns_none_on_failure(monkeypatch):
    monkeypatch.setenv("OLA_MAPS_API_KEY", "test-key")

    async def fake_request(path, params):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(ola, "_request_json", fake_request)

    # A missing drive time must surface as None, never as an invented number.
    assert await ola.driving_distance(1, 2, 3, 4) is None


@pytest.mark.asyncio
async def test_driving_distance_none_without_a_key(monkeypatch):
    monkeypatch.delenv("OLA_MAPS_API_KEY", raising=False)
    assert await ola.driving_distance(1, 2, 3, 4) is None
