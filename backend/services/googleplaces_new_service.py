"""Google Places (New) fallback for sparse OSM regions.

Uses the Places API v1 (`places.googleapis.com/v1`) with the
`X-Goog-Api-Key` header and an explicit field mask. The legacy
`maps.googleapis.com/maps/api/place` endpoints are not enabled for
Places API (New) keys and answer REQUEST_DENIED.

Discovery runs Nearby Search for native types and Text Search for keyword
categories. Phone numbers are requested directly in the search field mask,
so a discovery search no longer needs one Place Details call per result.

Capped to top 20 places per query to control spend during the hackathon.
"""

from __future__ import annotations

import asyncio
import logging
import os

import httpx
from unidecode import unidecode

from services.cache import google_cache, location_key
from services.geo_utils import haversine
from services.health_service import record_google_result
from services.phone_utils import is_dialable, normalize_phone

logger = logging.getLogger(__name__)

BASE_URL = "https://places.googleapis.com/v1"
NEARBY_URL = f"{BASE_URL}/places:searchNearby"
TEXT_URL = f"{BASE_URL}/places:searchText"

# New Places API requires a field mask on every request. Ask for phones in the
# search response so we do not pay for a Details round trip per place.
PLACE_FIELDS = (
    "places.id",
    "places.displayName",
    "places.types",
    "places.location",
    "places.nationalPhoneNumber",
    "places.internationalPhoneNumber",
    "places.regularOpeningHours.openNow",
)
SEARCH_FIELD_MASK = ",".join(PLACE_FIELDS)
PHONE_FIELD_MASK = ",".join(
    (
        "places.id",
        "places.nationalPhoneNumber",
        "places.internationalPhoneNumber",
    )
)

SEARCH_RADIUS_M = 25_000.0
MAX_RESULTS = 20


# Key rotation: set GOOGLE_PLACES_API_KEY as a comma-separated list of keys on
# Render to distribute load across multiple billing accounts. Read on each
# request so tests and runtime config changes do not need a module reload.
def _load_keys() -> list[str]:
    raw = os.getenv("GOOGLE_PLACES_API_KEY", "")
    return [k.strip() for k in raw.split(",") if k.strip()]


_key_cursor = 0


def _next_key() -> str:
    """Round-robin across all configured API keys."""
    global _key_cursor
    keys = _load_keys()
    if not keys:
        return ""
    key = keys[_key_cursor % len(keys)]
    _key_cursor = (_key_cursor + 1) % len(keys)
    return key


# (type, keyword, category) tuples — enables both native type queries and keyword fallback
SEARCH_QUERIES: list[tuple[str | None, str | None, str]] = [
    ("hospital", None, "hospital"),
    ("police", None, "police"),
    ("car_repair", None, "repair"),
    ("fire_station", None, "ambulance"),
    # Google has no native "ambulance" type — fire_station is the closest
    # native match but misses dedicated ambulance stations (common in India,
    # where 108 dispatch stations are rarely co-located with fire stations).
    # Keyword query fills the gap.
    (None, "ambulance station", "ambulance"),
    # Showroom — keyword search gives better precision than the loose
    # car_dealer / automobile_dealer types, which return tours, HVAC, etc.
    (None, "car showroom dealership", "showroom"),
    # Keyword queries for categories Google has no native type for
    (None, "tyre puncture repair", "tyre"),
    (None, "puncture wala tire shop", "tyre"),  # Indian colloquial — catches more local shops
    (
        None,
        "towing service crane recovery",
        "towing",
    ),  # broader match for recovery/wrecker services
]

TYPE_CATEGORY_MAP = {
    "hospital": "hospital",
    "doctor": "hospital",
    "police": "police",
    "car_repair": "repair",
    "fire_station": "ambulance",
    "tyre": "tyre",
    "towing": "towing",
    "showroom": "showroom",
}

# Name substrings (lowercased) that indicate a place is NOT a useful
# emergency contact — e.g. teleconsult kiosks, virtual clinics, corporate
# offices that Google mis-categorises as hospitals/dealerships.
JUNK_NAME_PATTERNS: list[str] = [
    "tele-consult",
    "teleconsult",
    "telemedicine",
    "online consult",
    "virtual clinic",
    "24|7 doctor",
    "24/7 doctor",
    "pathology",
    "diagnostic",
    "lab ",
    " lab",
    "pharmacy",
    "chemist",
    "medical store",
    "medplus",
    "med plus",
    "apollo pharmacy",
    "netmeds",
    "1mg",
]


def _is_junk_name(name: str) -> bool:
    """Return True if the place name indicates it's not useful for emergencies."""
    low = name.lower()
    return any(pat in low for pat in JUNK_NAME_PATTERNS)


IRRELEVANT_TYPES: set[str] = {
    "clothing_store",
    "shoe_store",
    "jewelry_store",
    "beauty_salon",
    "hair_care",
    "spa",
    "gym",
    "night_club",
    "bar",
    "cafe",
    "bakery",
    "restaurant",
    "food",
    "meal_delivery",
    "meal_takeaway",
    "liquor_store",
    "supermarket",
    "grocery_or_supermarket",
    "convenience_store",
    "department_store",
    "shopping_mall",
    "furniture_store",
    "home_goods_store",
    "electronics_store",
    "book_store",
    "florist",
    "pet_store",
    "travel_agency",
    "real_estate_agency",
    "insurance_agency",
    "accounting",
    "lawyer",
    "laundry",
    "lodging",
    "movie_theater",
    "museum",
    "library",
    "church",
    "mosque",
    "hindu_temple",
    "synagogue",
    "cemetery",
    "funeral_home",
    "school",
    "university",
    "primary_school",
    "secondary_school",
    "amusement_park",
    "aquarium",
    "art_gallery",
    "bowling_alley",
    "casino",
    "zoo",
    "stadium",
    "park",
}


def _is_irrelevant(types: list[str]) -> bool:
    """Return True if the place's types indicate it's clearly not emergency-related."""
    return bool(IRRELEVANT_TYPES.intersection(types))


def map_google_types(types: list[str]) -> str | None:
    for t in types:
        if t in TYPE_CATEGORY_MAP:
            return TYPE_CATEGORY_MAP[t]
    return None


def _display_name(place: dict) -> str:
    name = place.get("displayName") or {}
    if isinstance(name, dict):
        return str(name.get("text") or "").strip()
    return str(name or "").strip()


def _place_phone(place: dict, region: str | None) -> str | None:
    """Pick the most dialable phone from a v1 Place resource."""
    raw = place.get("internationalPhoneNumber") or place.get("nationalPhoneNumber")
    if not raw:
        return None
    phone = normalize_phone(raw, default_region=region)
    if not is_dialable(phone):
        return None
    return phone


async def _post_json(
    client: httpx.AsyncClient,
    url: str,
    api_key: str,
    body: dict,
    field_mask: str,
) -> dict:
    """POST to a Places v1 endpoint. Logs upstream errors, returns {} on failure."""
    try:
        resp = await client.post(
            url,
            headers={
                "X-Goog-Api-Key": api_key,
                "X-Goog-FieldMask": field_mask,
                "Content-Type": "application/json",
            },
            json=body,
        )
    except httpx.HTTPError as exc:
        logger.warning("Google Places request failed: %s", exc)
        record_google_result(None, "NETWORK_ERROR")
        return {}

    try:
        data = resp.json()
    except ValueError:
        logger.warning("Google Places returned non-JSON (HTTP %s)", resp.status_code)
        record_google_result(resp.status_code, "NON_JSON")
        return {}

    if resp.status_code >= 400 or isinstance(data.get("error"), dict):
        error = data.get("error") if isinstance(data.get("error"), dict) else {}
        status = error.get("status") or "ERROR"
        detail = error.get("message") or "unknown error"
        logger.warning(
            "Google Places API error HTTP %s (%s): %s",
            resp.status_code,
            status,
            str(detail)[:240],
        )
        details = error.get("details") or []
        reason = next((d["reason"] for d in details if isinstance(d, dict) and "reason" in d), None)
        record_google_result(resp.status_code, status, reason)
        return {}
    record_google_result(None)
    return data


def _circle(center_lat: float, center_lon: float, radius_m: float) -> dict:
    return {
        "circle": {
            "center": {"latitude": center_lat, "longitude": center_lon},
            "radius": float(radius_m),
        }
    }


async def _search_by_type(
    client: httpx.AsyncClient,
    api_key: str,
    lat: float,
    lon: float,
    place_type: str,
) -> list[dict]:
    try:
        data = await _post_json(
            client,
            NEARBY_URL,
            api_key,
            {
                "includedTypes": [place_type],
                "locationRestriction": _circle(lat, lon, SEARCH_RADIUS_M),
                "rankPreference": "DISTANCE",
                "maxResultCount": MAX_RESULTS,
                "languageCode": "en",
            },
            SEARCH_FIELD_MASK,
        )
        return data.get("places", [])[:MAX_RESULTS]
    except Exception as exc:
        logger.warning("Google Places nearby query failed for %s: %s", place_type, exc)
        return []


async def _search_by_keyword(
    client: httpx.AsyncClient,
    api_key: str,
    lat: float,
    lon: float,
    keyword: str,
) -> list[dict]:
    try:
        data = await _post_json(
            client,
            TEXT_URL,
            api_key,
            {
                "textQuery": keyword,
                "locationBias": _circle(lat, lon, SEARCH_RADIUS_M),
                "rankPreference": "DISTANCE",
                "maxResultCount": MAX_RESULTS,
                "languageCode": "en",
            },
            SEARCH_FIELD_MASK,
        )
        return data.get("places", [])[:MAX_RESULTS]
    except Exception as exc:
        logger.warning("Google Places text query failed for %s: %s", keyword, exc)
        return []


async def enrich_phone_for_contact(
    client: httpx.AsyncClient,
    name: str,
    lat: float,
    lon: float,
    api_key: str,
    region: str | None,
) -> str | None:
    """Find a phone number for an existing contact by name + location.

    Strategy:
    1. Text Search biased to a 500 m circle (fast, name-based) — works when
       the OSM name matches Google.
    2. Nearby Search in a tight 100 m circle (coordinate-based) — fallback for
       OSM typos, e.g. "gs sustom" won't match "GS Custom" by text, but they
       share coordinates.
    """
    # Transliterate non-Latin names (Devanagari, Bengali, etc.) to Latin for Google lookup
    lookup_name = unidecode(name).strip() if name else ""

    if lookup_name:
        try:
            data = await _post_json(
                client,
                TEXT_URL,
                api_key,
                {
                    "textQuery": lookup_name,
                    "locationBias": _circle(lat, lon, 500.0),
                    "maxResultCount": 1,
                    "languageCode": "en",
                },
                PHONE_FIELD_MASK,
            )
            for place in data.get("places", []):
                phone = _place_phone(place, region)
                if phone:
                    return phone
        except Exception:
            pass

    try:
        data = await _post_json(
            client,
            NEARBY_URL,
            api_key,
            {
                "locationRestriction": _circle(lat, lon, 100.0),
                "maxResultCount": 5,
                "languageCode": "en",
            },
            PHONE_FIELD_MASK,
        )
        for place in data.get("places", []):
            phone = _place_phone(place, region)
            if phone:
                return phone
    except Exception:
        pass

    return None


async def enrich_missing_phones(
    contacts: list[dict],
    region: str | None,
    max_lookups: int = 6,
) -> list[dict]:
    """Look up missing phone numbers for the top contacts via Google.

    Only enriches contacts that are missing a phone, capped at `max_lookups`
    to control API spend. Mutates the contact dicts in place and returns
    the same list.
    """
    api_key = _next_key()
    if not api_key:
        return contacts

    # Sort by distance ascending so we enrich the closest places first.
    sorted_contacts = sorted(contacts, key=lambda c: c.get("distance", float("inf")))
    needs_phone = [c for c in sorted_contacts if not c.get("phone") and c.get("name")][:max_lookups]
    if not needs_phone:
        return contacts

    logger.info("Enriching %d contacts with Google phone lookup", len(needs_phone))
    # PARALLEL via asyncio.gather — running concurrently keeps the wall-clock
    # at roughly one lookup regardless of count.
    async with httpx.AsyncClient(timeout=15.0) as client:
        results = await asyncio.gather(
            *[
                enrich_phone_for_contact(
                    client,
                    c["name"],
                    c.get("lat", 0),
                    c.get("lon", 0),
                    api_key,
                    region,
                )
                for c in needs_phone
            ],
            return_exceptions=True,
        )
    enriched_count = 0
    for c, phone in zip(needs_phone, results, strict=False):
        # gather() can return an Exception per task when return_exceptions=True;
        # treat exceptions as "no phone found" and move on.
        if isinstance(phone, BaseException):
            logger.warning("Phone enrichment for %s failed: %s", c.get("name"), phone)
            continue
        if phone:
            c["phone"] = phone
            enriched_count += 1
    logger.info("Phone enrichment: %d/%d found", enriched_count, len(needs_phone))
    return contacts


async def search_nearby_places(lat: float, lon: float, region: str | None = None) -> list[dict]:
    api_key = _next_key()
    if not api_key:
        return []

    cache_key = location_key(lat, lon, "gp")
    cached = await google_cache.get(cache_key)
    if cached is not None:
        logger.info("Google Places cache hit — %s — %d contacts", cache_key, len(cached))
        return cached

    results: list[dict] = []
    seen_ids: set[str] = set()

    async with httpx.AsyncClient(timeout=20.0) as client:
        # PARALLEL search across all SEARCH_QUERIES; the slowest query bounds
        # the wall clock. Never raise: one failed query must not drop the rest.
        raw_groups = await asyncio.gather(
            *[
                (
                    _search_by_type(client, api_key, lat, lon, place_type)
                    if place_type
                    else _search_by_keyword(client, api_key, lat, lon, keyword or "")
                )
                for place_type, keyword, _ in SEARCH_QUERIES
            ],
            return_exceptions=False,
        )

        for (place_type, _, fallback_category), places in zip(
            SEARCH_QUERIES, raw_groups, strict=False
        ):
            for place in places:
                place_id = place.get("id", "")
                if not place_id or place_id in seen_ids:
                    continue
                place_types = place.get("types", []) or []
                # Skip businesses that are obviously irrelevant (fashion
                # stores, restaurants, etc.) — Google's loose matching
                # sometimes returns them for car_repair or keyword queries.
                if _is_irrelevant(place_types):
                    logger.debug(
                        "Skipping irrelevant place: %s (types: %s)",
                        _display_name(place),
                        place_types,
                    )
                    continue
                place_name = _display_name(place)
                if not place_name:
                    continue
                if _is_junk_name(place_name):
                    logger.debug("Skipping junk-name place: %s", place_name)
                    continue
                # A keyword query names the category the user wants (a
                # "tyre puncture repair" hit often carries the loose
                # car_repair type); use the keyword's category there.
                category = (
                    (map_google_types(place_types) or fallback_category)
                    if place_type
                    else fallback_category
                )
                if not category:
                    continue

                loc = place.get("location") or {}
                place_lat = loc.get("latitude")
                place_lon = loc.get("longitude")
                if place_lat is None or place_lon is None:
                    continue

                seen_ids.add(place_id)
                results.append(
                    {
                        "id": f"gp_{place_id}",
                        "name": place_name,
                        "category": category,
                        "phone": _place_phone(place, region),
                        "distance": round(haversine(lat, lon, place_lat, place_lon), 2),
                        "lat": place_lat,
                        "lon": place_lon,
                        "source": "Google Places",
                        "isOpen": (place.get("regularOpeningHours") or {}).get("openNow"),
                        "aiReason": None,
                    }
                )

    sorted_results = sorted(results, key=lambda x: x["distance"])
    # Nothing found may mean the queries failed; do not remember that for long.
    await google_cache.set(cache_key, sorted_results, ttl=None if sorted_results else 60)
    logger.info("Google Places fetched — %s — %d contacts", cache_key, len(sorted_results))
    return sorted_results
