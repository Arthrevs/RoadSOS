"""Google Places API (New) adapter: endpoint shape, mapping, filters, phones."""

import logging

import httpx
import pytest

from services import cache as cache_module
from services import googleplaces_new_service as gp


@pytest.fixture(autouse=True)
def _clear_google_cache():
    cache_module.google_cache._data.clear()
    yield
    cache_module.google_cache._data.clear()


def _place(
    place_id="ChIJtest1",
    name="Apollo Hospital",
    types=None,
    phone=None,
    lat=12.98,
    lon=77.60,
    **over,
):
    place = {
        "id": place_id,
        "displayName": {"text": name, "languageCode": "en"},
        "types": types if types is not None else ["hospital", "health", "point_of_interest"],
        "location": {"latitude": lat, "longitude": lon},
    }
    if phone:
        place["internationalPhoneNumber"] = phone
    place.update(over)
    return place


@pytest.mark.asyncio
async def test_posts_with_key_header_and_field_mask():
    seen = {}

    def handler(request):
        seen["url"] = str(request.url)
        seen["key"] = request.headers.get("X-Goog-Api-Key")
        seen["mask"] = request.headers.get("X-Goog-FieldMask")
        seen["body"] = request.read().decode()
        return httpx.Response(200, json={"places": [_place()]})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        data = await gp._post_json(
            client,
            gp.NEARBY_URL,
            "secret-key",
            {"includedTypes": ["hospital"]},
            gp.SEARCH_FIELD_MASK,
        )

    assert len(data["places"]) == 1
    assert seen["url"] == "https://places.googleapis.com/v1/places:searchNearby"
    assert seen["key"] == "secret-key"
    assert "places.nationalPhoneNumber" in seen["mask"]
    assert "places.internationalPhoneNumber" in seen["mask"]
    assert '"includedTypes"' in seen["body"]


@pytest.mark.asyncio
async def test_api_error_is_logged_and_returns_empty(caplog):
    def handler(request):
        return httpx.Response(
            403,
            json={
                "error": {
                    "code": 403,
                    "status": "PERMISSION_DENIED",
                    "message": "Places API (New) has not been used in project",
                }
            },
        )

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        with caplog.at_level(logging.WARNING):
            data = await gp._post_json(
                client, gp.TEXT_URL, "secret-key", {"textQuery": "x"}, gp.SEARCH_FIELD_MASK
            )

    assert data == {}
    assert "PERMISSION_DENIED" in caplog.text
    assert "secret-key" not in caplog.text


@pytest.mark.asyncio
async def test_search_uses_nearby_for_types_and_text_for_keywords(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "test-key")
    calls = []

    async def fake_post(client, url, api_key, body, field_mask):
        calls.append((url, body, field_mask))
        assert api_key == "test-key"
        if body.get("includedTypes") == ["hospital"]:
            return {
                "places": [
                    _place(place_id="h1", name="Apollo Hospital", phone="+91 80 2332 0455"),
                    _place(place_id="h2", name="City Pharmacy", phone="+91 80 1111 2222"),
                    _place(place_id="h3", name="Fashion Hub", types=["clothing_store", "store"]),
                ]
            }
        if body.get("includedTypes") == ["police"]:
            return {"places": []}
        if body.get("includedTypes") == ["car_repair"]:
            # Same id as an earlier query must collapse.
            return {
                "places": [_place(place_id="h1", name="Apollo Hospital", phone="+91 80 2332 0455")]
            }
        if body.get("textQuery") == "tyre puncture repair":
            return {
                "places": [
                    _place(
                        place_id="t1",
                        name="Pit Stop Tyre Puncture Service",
                        types=["car_repair", "point_of_interest"],
                        lat=12.97,
                        lon=77.595,
                    )
                ]
            }
        return {"places": []}

    monkeypatch.setattr(gp, "_post_json", fake_post)

    contacts = await gp.search_nearby_places(12.9716, 77.5946)

    urls = [c[0] for c in calls]
    assert len(calls) == len(gp.SEARCH_QUERIES)
    assert urls.count(gp.NEARBY_URL) == 4
    assert urls.count(gp.TEXT_URL) == 5
    assert all("places.nationalPhoneNumber" in c[2] for c in calls)

    by_name = {c["name"]: c for c in contacts}
    assert set(by_name) == {"Apollo Hospital", "Pit Stop Tyre Puncture Service"}
    assert by_name["Apollo Hospital"]["id"] == "gp_h1"
    assert by_name["Apollo Hospital"]["source"] == "Google Places"
    assert by_name["Apollo Hospital"]["category"] == "hospital"
    assert "2332" in by_name["Apollo Hospital"]["phone"]
    assert by_name["Pit Stop Tyre Puncture Service"]["category"] == "tyre"
    assert by_name["Pit Stop Tyre Puncture Service"]["phone"] is None
    # Nearest first.
    assert contacts[0]["distance"] <= contacts[1]["distance"]


@pytest.mark.asyncio
async def test_search_returns_empty_without_key(monkeypatch):
    monkeypatch.delenv("GOOGLE_PLACES_API_KEY", raising=False)
    assert await gp.search_nearby_places(12.9716, 77.5946) == []


@pytest.mark.asyncio
async def test_search_survives_a_failed_upstream(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "test-key")

    async def fake_post(client, url, api_key, body, field_mask):
        if body.get("includedTypes") == ["hospital"]:
            raise RuntimeError("upstream down")
        if body.get("includedTypes") == ["police"]:
            return {"places": [_place(place_id="p1", name="City Police", types=["police"])]}
        return {"places": []}

    monkeypatch.setattr(gp, "_post_json", fake_post)

    contacts = await gp.search_nearby_places(12.9716, 77.5946)
    assert [c["name"] for c in contacts] == ["City Police"]
    assert contacts[0]["category"] == "police"


@pytest.mark.asyncio
async def test_search_result_is_cached(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "test-key")
    call_count = 0

    async def fake_post(client, url, api_key, body, field_mask):
        nonlocal call_count
        call_count += 1
        return (
            {"places": [_place()]} if body.get("includedTypes") == ["hospital"] else {"places": []}
        )

    monkeypatch.setattr(gp, "_post_json", fake_post)

    first = await gp.search_nearby_places(12.9716, 77.5946)
    calls_after_first = call_count
    second = await gp.search_nearby_places(12.9716, 77.5946)

    assert calls_after_first == len(gp.SEARCH_QUERIES)
    assert call_count == calls_after_first
    assert first == second


@pytest.mark.asyncio
async def test_enrich_prefers_text_search_then_falls_back_to_nearby(monkeypatch):
    calls = []

    async def no_text_result(client, url, api_key, body, field_mask):
        calls.append((url, body))
        if url == gp.TEXT_URL:
            return {"places": []}
        return {"places": [{}, _place(phone="+91 80 2332 0455")]}

    monkeypatch.setattr(gp, "_post_json", no_text_result)

    async with httpx.AsyncClient() as client:
        phone = await gp.enrich_phone_for_contact(
            client, "Sudhir Shetty Clinic", 12.9716, 77.5946, "test-key", "IN"
        )

    assert phone is not None and "2332" in phone
    assert calls[0][0] == gp.TEXT_URL
    assert calls[0][1]["textQuery"] == "Sudhir Shetty Clinic"
    assert calls[0][1]["locationBias"]["circle"]["radius"] == 500.0
    assert calls[1][0] == gp.NEARBY_URL
    assert calls[1][1]["locationRestriction"]["circle"]["radius"] == 100.0


@pytest.mark.asyncio
async def test_enrich_stops_after_text_search_hit(monkeypatch):
    calls = []

    async def hit(client, url, api_key, body, field_mask):
        calls.append(url)
        return {"places": [_place(phone="+91 80 2332 0455")]}

    monkeypatch.setattr(gp, "_post_json", hit)

    async with httpx.AsyncClient() as client:
        phone = await gp.enrich_phone_for_contact(
            client, "Apollo Hospital", 12.97, 77.60, "test-key", "IN"
        )

    assert phone is not None
    assert calls == [gp.TEXT_URL]


@pytest.mark.asyncio
async def test_enrich_missing_phones_caps_lookups_and_never_overwrites(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "test-key")
    lookups = []

    async def fake_enrich(client, name, lat, lon, api_key, region):
        lookups.append(name)
        return "+91 80 9999 0000" if name == "No Phone A" else None

    monkeypatch.setattr(gp, "enrich_phone_for_contact", fake_enrich)

    contacts = [
        {"name": "Has Phone", "phone": "+91 1", "distance": 0.1},
        {"name": "No Phone A", "phone": None, "distance": 0.2, "lat": 1, "lon": 2},
        {"name": "No Phone B", "phone": None, "distance": 0.3, "lat": 1, "lon": 2},
        {"name": "No Phone C", "phone": None, "distance": 0.4, "lat": 1, "lon": 2},
        {"name": "No Phone D", "phone": None, "distance": 0.5, "lat": 1, "lon": 2},
    ]
    out = await gp.enrich_missing_phones(contacts, region="IN", max_lookups=2)

    assert out is contacts
    assert lookups == ["No Phone A", "No Phone B"]
    assert contacts[0]["phone"] == "+91 1"
    assert contacts[1]["phone"] == "+91 80 9999 0000"
    assert contacts[2]["phone"] is None


def test_key_pool_reads_env_and_rotates(monkeypatch):
    monkeypatch.setenv("GOOGLE_PLACES_API_KEY", "k1, k2")
    first = gp._next_key()
    second = gp._next_key()
    assert {first, second} == {"k1", "k2"}
