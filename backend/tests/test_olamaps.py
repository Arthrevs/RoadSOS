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


def test_decodes_google_encoded_polyline():
    # Google's reference example polyline.
    coords = ola._decode_polyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")
    assert len(coords) == 3
    assert coords[0] == pytest.approx([38.5, -120.2])
    assert coords[1] == pytest.approx([40.7, -120.95])
    assert coords[2] == pytest.approx([43.252, -126.453])


@pytest.mark.asyncio
async def test_directions_posts_and_parses_road_route(monkeypatch):
    monkeypatch.setenv("OLA_MAPS_API_KEY", "test-key")
    captured = {}

    async def fake_request(path, params, method="GET"):
        captured["path"] = path
        captured["method"] = method
        captured["params"] = params
        return {
            "routes": [
                {
                    "overview_polyline": "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
                    "legs": [{"distance": 7127, "duration": 1295}],
                }
            ]
        }

    monkeypatch.setattr(ola, "_request_json", fake_request)

    route = await ola.directions(12.9716, 77.5946, 12.9352, 77.6245)
    assert captured["path"] == ola.DIRECTIONS_PATH
    assert captured["method"] == "POST"
    assert captured["params"]["origin"] == "12.9716,77.5946"
    assert captured["params"]["destination"] == "12.9352,77.6245"
    assert route["distance_m"] == 7127
    assert route["duration_s"] == 1295
    assert len(route["polyline"]) == 3


@pytest.mark.asyncio
async def test_directions_returns_none_on_failure(monkeypatch):
    monkeypatch.setenv("OLA_MAPS_API_KEY", "test-key")

    async def fake_request(path, params, method="GET"):
        raise RuntimeError("directions down")

    monkeypatch.setattr(ola, "_request_json", fake_request)
    assert await ola.directions(1, 2, 3, 4) is None


@pytest.mark.asyncio
async def test_directions_none_without_a_key(monkeypatch):
    monkeypatch.delenv("OLA_MAPS_API_KEY", raising=False)
    assert await ola.directions(1, 2, 3, 4) is None
