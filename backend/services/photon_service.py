"""Photon (photon.komoot.io): a second OpenStreetMap source.

Overpass is the primary source because it returns phone numbers, but its
public servers can be overloaded, broken or closed to us, and then every
search came back empty. Photon is an independent index of the same data
with worldwide coverage and fast replies. It carries names and positions
only, so contacts from here have no phone number.
"""

from __future__ import annotations

import asyncio
import logging

import httpx

from services.cache import location_key, overpass_cache
from services.overpass_service import USER_AGENT, parse_element

logger = logging.getLogger(__name__)

PHOTON_URL = "https://photon.komoot.io/reverse"
PHOTON_TIMEOUT = httpx.Timeout(7.0, connect=4.0)
PHOTON_RADIUS_KM = 25

# Three requests, so that a city full of clinics cannot push the police
# station out of the results, without hammering a free public server.
GROUPS: list[tuple[tuple[str, ...], int]] = [
    (("amenity:hospital", "healthcare:hospital", "amenity:clinic", "amenity:doctors"), 30),
    (("amenity:police", "amenity:fire_station", "emergency:ambulance_station"), 15),
    (("shop:car_repair", "shop:tyres", "shop:car"), 18),
]


def parse_feature(feature: dict, user_lat: float, user_lon: float) -> dict | None:
    """Turn a Photon feature into the same contact shape Overpass produces."""
    props = feature.get("properties") or {}
    coords = (feature.get("geometry") or {}).get("coordinates") or []
    key, value = props.get("osm_key"), props.get("osm_value")
    if len(coords) != 2 or not key or not value or props.get("osm_id") is None:
        return None
    element = {
        "id": props["osm_id"],
        "lat": coords[1],
        "lon": coords[0],
        "tags": {key: value, "name": props.get("name") or ""},
    }
    return parse_element(element, user_lat, user_lon)


async def _request(
    client: httpx.AsyncClient, lat: float, lon: float, tags: tuple[str, ...], limit: int
) -> list[dict]:
    params = [("lat", lat), ("lon", lon), ("radius", PHOTON_RADIUS_KM), ("limit", limit)]
    params += [("osm_tag", tag) for tag in tags]
    resp = await client.get(PHOTON_URL, params=params)
    resp.raise_for_status()
    return resp.json().get("features", [])


async def fetch_photon(lat: float, lon: float) -> list[dict]:
    """Nearby services from Photon, nearest first. Failed groups are skipped."""
    cache_key = location_key(lat, lon, "photon")
    cached = await overpass_cache.get(cache_key)
    if cached is not None:
        return cached

    async with httpx.AsyncClient(
        timeout=PHOTON_TIMEOUT, headers={"User-Agent": USER_AGENT}
    ) as client:
        replies = await asyncio.gather(
            *(_request(client, lat, lon, tags, limit) for tags, limit in GROUPS),
            return_exceptions=True,
        )

    contacts: dict[str, dict] = {}
    failed = 0
    for reply in replies:
        if isinstance(reply, BaseException):
            failed += 1
            logger.warning("Photon request failed: %s %s", type(reply).__name__, reply)
            continue
        for feature in reply:
            contact = parse_feature(feature, lat, lon)
            if contact is not None:
                contacts.setdefault(contact["id"], contact)

    results = sorted(contacts.values(), key=lambda c: c["distance"])
    # Cache only complete, non-empty answers so a retry can fill the gaps.
    if results and not failed:
        await overpass_cache.set(cache_key, results)
    return results
