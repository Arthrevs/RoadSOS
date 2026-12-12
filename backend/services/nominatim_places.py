"""Hospital and police lookup through Nominatim's search API.

A third OpenStreetMap source, independent of Overpass and Photon, limited to
the two categories that matter most after a crash. Unlike Photon it returns
phone numbers where OpenStreetMap has them. The public server allows about
one request a second, so this makes two, spaced out, and caches the answer.
"""

from __future__ import annotations

import asyncio
import logging

import httpx

from services.cache import location_key, overpass_cache
from services.overpass_service import USER_AGENT, parse_element

logger = logging.getLogger(__name__)

SEARCH_URL = "https://nominatim.openstreetmap.org/search"
QUERIES = ("hospital", "police")
SPACING_S = 1.1
TIMEOUT = httpx.Timeout(6.0, connect=4.0)
BOX_DEG = 0.15  # about 16 km each way


def parse_place(place: dict, user_lat: float, user_lon: float, region: str | None = None):
    """Turn a Nominatim search result into the Overpass contact shape."""
    try:
        lat, lon = float(place["lat"]), float(place["lon"])
        element_id = place["osm_id"]
        key, value = place["category"], place["type"]
    except (KeyError, TypeError, ValueError):
        return None
    tags = dict(place.get("extratags") or {})
    tags[key] = value
    tags["name"] = place.get("name") or ""
    element = {"id": element_id, "lat": lat, "lon": lon, "tags": tags}
    return parse_element(element, user_lat, user_lon, region=region)


async def _request(client: httpx.AsyncClient, lat: float, lon: float, query: str) -> list[dict]:
    params = {
        "q": query,
        "format": "jsonv2",
        "limit": 30,
        "bounded": 1,
        "extratags": 1,
        "addressdetails": 1,
        "viewbox": f"{lon - BOX_DEG},{lat + BOX_DEG},{lon + BOX_DEG},{lat - BOX_DEG}",
    }
    resp = await client.get(SEARCH_URL, params=params)
    resp.raise_for_status()
    return resp.json()


async def fetch_nominatim(lat: float, lon: float) -> list[dict]:
    """Nearby hospitals and police, nearest first. Never raises."""
    cache_key = location_key(lat, lon, "nominatim")
    cached = await overpass_cache.get(cache_key)
    if cached is not None:
        return cached

    contacts: dict[str, dict] = {}
    failed = False
    async with httpx.AsyncClient(timeout=TIMEOUT, headers={"User-Agent": USER_AGENT}) as client:
        for query in QUERIES:
            # The reverse geocoder calls the same server as the search starts.
            await asyncio.sleep(SPACING_S)
            try:
                places = await _request(client, lat, lon, query)
            except (httpx.HTTPError, ValueError) as exc:
                failed = True
                logger.warning("Nominatim %s search failed: %s", query, type(exc).__name__)
                continue
            for place in places:
                region = (place.get("address") or {}).get("country_code")
                contact = parse_place(place, lat, lon, region=region.upper() if region else None)
                if contact is not None:
                    contacts.setdefault(contact["id"], contact)

    results = sorted(contacts.values(), key=lambda c: c["distance"])
    if results and not failed:
        await overpass_cache.set(cache_key, results)
    return results
