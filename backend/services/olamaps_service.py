"""Ola Maps: India-only discovery and road drive time.

Why this exists
---------------
Ola was measured against 600 places across five Indian cities and cannot supply
phone numbers: 0 of 100 hospitals carried one. So it is never used to fill a
contact's phone. Its two jobs are:

1. **Discovery top-up** — when OpenStreetMap returns few results in India, Ola
   adds hospitals, police, repair shops and fire stations with coordinates.
2. **Road distance and time** — a real driving figure, which replaced the
   invented hospital ETA that was removed as a "honesty fix".

Google keeps priority for phone numbers: when the same facility arrives from
both Ola and Google, the Google number is the one kept (see
`search_service.deduplicate`).

Every function here is safe to fail: a dead key, a 429, or a timeout returns
an empty list or None, never an exception. Discovery is a bonus, not a
dependency.
"""

from __future__ import annotations

import asyncio
import logging
import os
import uuid

import httpx

from services.phone_utils import is_dialable, normalize_phone

logger = logging.getLogger(__name__)

BASE_URL = "https://api.olamaps.io"
NEARBY_PATH = "/places/v1/nearbysearch/advanced"
DISTANCE_MATRIX_PATH = "/routing/v1/distanceMatrix"
DIRECTIONS_PATH = "/routing/v1/directions"

TIMEOUT_S = 8.0

# Ola has no native place types for ambulance, towing, tyre or showroom; those
# stay with OpenStreetMap. These four are the categories Ola returns well.
OLA_TYPES: list[tuple[str, str]] = [
    ("hospital", "hospital"),
    ("police", "police"),
    ("car_repair", "repair"),
    ("fire_station", "ambulance"),
]


def ola_maps_configured() -> bool:
    return bool(os.getenv("OLA_MAPS_API_KEY", "").strip())


def _api_key() -> str:
    return os.getenv("OLA_MAPS_API_KEY", "").strip()


async def _request_json(path: str, params: dict, method: str = "GET") -> dict:
    """Single Ola request. Raises only for callers that wrap it."""
    query = dict(params)
    query["api_key"] = _api_key()
    headers = {"X-Request-Id": f"roadsos-{uuid.uuid4().hex[:12]}"}
    async with httpx.AsyncClient(timeout=TIMEOUT_S) as client:
        resp = await client.request(method, f"{BASE_URL}{path}", params=query, headers=headers)
        resp.raise_for_status()
        return resp.json()


def _to_contact(prediction: dict, category: str) -> dict | None:
    """Map one Ola prediction onto the /search contact shape."""
    if not isinstance(prediction, dict):
        return None

    geometry = (prediction.get("geometry") or {}).get("location") or {}
    lat, lon = geometry.get("lat"), geometry.get("lng")
    if lat is None or lon is None:
        # Without coordinates the contact cannot be shown on the map, so it is
        # worse than useless for dispatch.
        return None

    name = (
        (prediction.get("structured_formatting") or {}).get("main_text")
        or prediction.get("description")
        or ""
    ).strip()
    if not name:
        return None

    raw_phone = (prediction.get("formatted_phone_number") or "").strip()
    phone = normalize_phone(raw_phone, default_region="IN") if raw_phone else None
    if phone is not None and not is_dialable(phone):
        phone = None

    place_id = str(prediction.get("place_id") or prediction.get("reference") or "")
    distance_m = prediction.get("distance_meters")

    return {
        "id": f"ola_{place_id}" if place_id else f"ola_{uuid.uuid4().hex[:10]}",
        "name": name,
        "category": category,
        "phone": phone,
        "distance": round((distance_m or 0) / 1000, 2),
        "lat": lat,
        "lon": lon,
        "source": "Ola Maps",
        "isOpen": (prediction.get("opening_hours") or {}).get("open_now"),
        "aiReason": None,
    }


async def _one_type(
    lat: float, lon: float, ola_type: str, category: str, radius_m: int, limit: int
) -> list[dict]:
    data = await _request_json(
        NEARBY_PATH,
        {
            "layers": "venue",
            "types": ola_type,
            "location": f"{lat},{lon}",
            "radius": radius_m,
            "limit": limit,
            # Without this Ola omits geometry and every prediction would be
            # dropped for having no coordinates. Verified against the live API.
            "withCentroid": "true",
        },
    )
    out: list[dict] = []
    for prediction in data.get("predictions") or []:
        contact = _to_contact(prediction, category)
        if contact:
            out.append(contact)
    return out


async def search_nearby(
    lat: float,
    lon: float,
    radius_m: int = 8_000,
    limit: int = 20,
) -> list[dict]:
    """Discovery top-up for India. Returns [] on any failure."""
    if not ola_maps_configured():
        return []

    tasks = [
        asyncio.create_task(_one_type(lat, lon, ola_type, category, radius_m, limit))
        for ola_type, category in OLA_TYPES
    ]
    results = await asyncio.gather(*tasks, return_exceptions=True)

    contacts: list[dict] = []
    for result in results:
        if isinstance(result, BaseException):
            logger.warning("Ola category query failed: %s", type(result).__name__)
            continue
        contacts.extend(result)

    logger.info("Ola Maps returned %d contacts", len(contacts))
    return contacts


def _decode_polyline(encoded: str) -> list[list[float]]:
    """Decode a Google-encoded polyline into [[lat, lon], ...] pairs."""
    coords: list[list[float]] = []
    index = lat = lon = 0
    length = len(encoded)
    while index < length:
        for is_lon in (False, True):
            shift = result = 0
            while True:
                if index >= length:
                    return coords
                byte = ord(encoded[index]) - 63
                index += 1
                result |= (byte & 0x1F) << shift
                shift += 5
                if byte < 0x20:
                    break
            delta = ~(result >> 1) if result & 1 else result >> 1
            if is_lon:
                lon += delta
            else:
                lat += delta
        coords.append([lat / 1e5, lon / 1e5])
    return coords


async def directions(
    origin_lat: float,
    origin_lon: float,
    dest_lat: float,
    dest_lon: float,
) -> dict | None:
    """Driving route with decoded polyline, distance and duration.

    Returns None on any failure so the caller can fall back cleanly.
    """
    if not ola_maps_configured():
        return None

    try:
        data = await _request_json(
            DIRECTIONS_PATH,
            {
                "origin": f"{origin_lat},{origin_lon}",
                "destination": f"{dest_lat},{dest_lon}",
                "mode": "driving",
                "alternatives": "false",
                "steps": "false",
                "overview": "full",
                "language": "en",
                "route_preference": "fastest",
            },
            method="POST",
        )
        routes = data.get("routes") or []
        if not routes:
            return None
        route = routes[0]
        encoded = route.get("overview_polyline")
        if not isinstance(encoded, str) or not encoded:
            return None
        polyline = _decode_polyline(encoded)
        if len(polyline) < 2:
            return None
        legs = route.get("legs") or []
        distance_m = sum(int(leg.get("distance") or 0) for leg in legs)
        duration_s = sum(int(leg.get("duration") or 0) for leg in legs)
        return {
            "distance_m": distance_m,
            "duration_s": duration_s,
            "polyline": polyline,
        }
    except Exception as exc:
        logger.warning("Ola directions failed: %s", type(exc).__name__)
        return None


async def driving_distance(
    origin_lat: float,
    origin_lon: float,
    dest_lat: float,
    dest_lon: float,
) -> dict | None:
    """Road distance and duration. Returns None when unavailable.

    Callers must show "unavailable" rather than invent a time: this is the one
    number a bystander might act on.
    """
    if not ola_maps_configured():
        return None

    try:
        data = await _request_json(
            DISTANCE_MATRIX_PATH,
            {
                "origins": f"{origin_lat},{origin_lon}",
                "destinations": f"{dest_lat},{dest_lon}",
            },
        )
        element = data["rows"][0]["elements"][0]
        if element.get("status") != "OK":
            return None
        return {
            "distance_m": int(element["distance"]),
            "duration_s": int(element["duration"]),
        }
    except Exception as exc:
        logger.warning("Ola distance matrix failed: %s", type(exc).__name__)
        return None
