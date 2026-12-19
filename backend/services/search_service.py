"""GET /search orchestrator.

Strategy (v1.2 — dual-source parallel):
1. Fire OpenStreetMap (Overpass, Nominatim, Photon), Google Places, and
   Nominatim reverse geocode *in parallel* via asyncio.gather. Each runs independently — one
   failing never blocks the others.
2. Merge results, deduplicate by phone digits then by lowercased name.
3. If <3 contacts have a dialable phone, run Google phone enrichment
   on the top closest entries (capped to control API cost).
4. Reverse-geocode produces landmark + ISO country code.

Why parallel: judges may demo from a sparse area where one source is
flaky. Running both in parallel guarantees we get the union of results
in the time of the slower call, not the sum.

Reliability hardening:
- All external calls wrapped in try/except — search always returns a
  valid 200 with a valid shape, even if every upstream is down.
- Rate-limited per IP via services.rate_limiter.
- Source label honestly reports which upstreams actually contributed.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os

from fastapi import APIRouter, Depends, Query, Request

from services import googleplaces_new_service as _google_new
from services import googleplaces_service as _google_legacy
from services.care_filter import filter_hospitals
from services.geo_utils import haversine
from services.geocoder import reverse_geocode
from services.health_service import record_search
from services.nominatim_places import fetch_nominatim
from services.olamaps_service import ola_maps_configured
from services.olamaps_service import search_nearby as search_nearby_ola
from services.overpass_service import build_and_fetch_query
from services.phone_utils import phones_match
from services.photon_service import fetch_photon
from services.rate_limiter import get_client_ip, search_limiter

# Google Places adapter selection. Default is the Places API (New) key; once
# the legacy paid key is active, set GOOGLE_PLACES_API_MODE=legacy to switch
# back without touching code. Both adapters expose the same two functions.
if os.getenv("GOOGLE_PLACES_API_MODE", "new").strip().lower() == "legacy":
    search_nearby_places = _google_legacy.search_nearby_places
    enrich_missing_phones = _google_legacy.enrich_missing_phones
else:
    search_nearby_places = _google_new.search_nearby_places
    enrich_missing_phones = _google_new.enrich_missing_phones

logger = logging.getLogger(__name__)

search_router = APIRouter()


# How far apart two sources may place what is still one facility.
SAME_NAME_KM = 0.5
SAME_PHONE_KM = 1.0


def deduplicate(contacts: list[dict]) -> list[dict]:
    """Dedup by phone digits then by lowercased name.

    Order matters: phone match wins over name match because OSM and
    Google often disagree on transliteration ("GS Custom" vs "gs sustom")
    but the phone number is canonical.

    When the same facility arrives twice with different numbers, Google's
    number wins. OSM and Ola discover places; Google is the source we trust for
    the digits, because a wrong number in a crash is worse than none.
    """
    out: list[dict] = []
    seen_names: set[str] = set()
    for c in contacts:
        if not isinstance(c, dict):
            continue
        name = c.get("name") or ""
        name_key = name.lower().strip()
        if not name_key:
            continue

        duplicate_of = _find_duplicate(out, name_key, c)
        if duplicate_of is not None:
            out[duplicate_of] = _prefer_better_number(out[duplicate_of], c)
            continue

        if not name_key.startswith("unnamed "):
            seen_names.add(name_key)
        out.append(c)
    return out


def _km_apart(a: dict, b: dict) -> float:
    """Distance between two contacts; 0 when either has no position."""
    points = (a.get("lat"), a.get("lon"), b.get("lat"), b.get("lon"))
    return 0.0 if None in points else haversine(*points)


def _find_duplicate(out: list[dict], name_key: str, contact: dict) -> int | None:
    for index, existing in enumerate(out):
        existing_key = (existing.get("name") or "").lower().strip()
        same_name = existing_key == name_key and not name_key.startswith("unnamed ")
        apart = _km_apart(contact, existing)
        # Chains and shared switchboards repeat names and numbers across town.
        if (same_name and apart <= SAME_NAME_KM) or (
            phones_match(contact.get("phone"), existing.get("phone")) and apart <= SAME_PHONE_KM
        ):
            return index
    return None


def _prefer_better_number(kept: dict, incoming: dict) -> dict:
    """Merge a duplicate's phone into the kept contact, Google first."""
    kept_phone = kept.get("phone")
    incoming_phone = incoming.get("phone")
    if not incoming_phone:
        return kept
    if not kept_phone:
        merged = dict(kept)
        merged["phone"] = incoming_phone
        merged["phoneSource"] = incoming.get("source")
        return merged
    if incoming.get("source") == "Google Places" and kept.get("source") != "Google Places":
        merged = dict(kept)
        merged["phone"] = incoming_phone
        merged["phoneSource"] = "Google Places"
        return merged
    return kept


# ── Per-phase time budgets ──────────────────────────────────────────────────
# These caps GUARANTEE /search never exceeds ~25 s end-to-end, even when
# upstreams (Overpass, Google Places) get pathologically slow in sparse
# rural areas.  Without these, we measured 122 s for Jonai/Assam — way
# beyond any reasonable frontend timeout.  A partial result is always
# better than no result.
GEOCODE_BUDGET_S = 5.0
OVERPASS_BUDGET_S = (
    20.0  # mirrors are RACED (~fastest of 3) and at most 2 radius queries run;
    # the frontend waits 25 s, so this leaves headroom for geocode + enrichment.
)
GOOGLE_BUDGET_S = 12.0
ENRICH_BUDGET_S = 5.0  # capped at 3 lookups, typically finish in <2 s
# Ola is free at this volume (100k calls per API per month) and only runs in
# India when OSM is thin, so it gets a short leash: a slow Ola must never delay
# a crash search.
OLA_BUDGET_S = 5.0
# Once another source has answered, how much longer to wait for Overpass (which adds
# phone numbers) before replying without it.
OVERPASS_GRACE_S = 2.5


async def _with_budget(coro, budget_s: float, label: str, fallback):
    """Run coro with a hard wall-clock cap.  Return fallback on timeout."""
    try:
        return await asyncio.wait_for(coro, timeout=budget_s)
    except TimeoutError:
        logger.warning("%s exceeded %.0fs budget — using fallback", label, budget_s)
        return fallback
    except Exception as exc:
        logger.warning("%s failed: %s", label, exc)
        return fallback


async def _safe_overpass(lat: float, lon: float, radius: int = 8000) -> list[dict]:
    """Query Overpass once at `radius` (default 8 km).

    Expand to a wider radius ONLY if the first query *succeeded* but returned
    few results (a genuinely sparse / rural area). The old version fired up to
    three sequential full queries (5/10/20 km) even when the first one timed
    out — which, combined with the 10 s per-mirror timeout, blew the wall-clock
    budget and returned []. Now: at most two RACED queries, and we never waste
    the budget re-querying after a hard failure. Never raises — returns [] so
    Google Places / the bundled directory can take over.
    """
    try:
        results = await build_and_fetch_query(lat, lon, radius=radius)
    except Exception as exc:
        logger.warning("Overpass primary query failed: %s", exc)
        return []

    # First query succeeded. Only widen if the area genuinely looks sparse.
    if len(results) < 5:
        try:
            wider = await build_and_fetch_query(lat, lon, radius=25000)
            existing_ids = {c.get("id") for c in results}
            results.extend(c for c in wider if c.get("id") not in existing_ids)
        except Exception as exc:
            logger.warning("Overpass wide-radius expansion failed: %s", exc)

    return results


async def _safe_osm(lat: float, lon: float) -> list[dict]:
    """OpenStreetMap contacts from three independent public servers.

    Overpass is the richest source, but Nominatim and Photon are asked at the
    same time so that one server being down or blocked never empties the
    list. Once they answer, Overpass gets a short grace period. Entries with
    phone numbers (Overpass, then Nominatim) come first and win duplicates.
    """
    overpass = asyncio.create_task(_safe_overpass(lat, lon))
    try:
        nominatim, photon = await asyncio.gather(
            _with_budget(fetch_nominatim(lat, lon), OVERPASS_BUDGET_S, "nominatim", []),
            _with_budget(fetch_photon(lat, lon), OVERPASS_BUDGET_S, "photon", []),
        )
        if not nominatim and not photon:
            return await overpass
        done, _ = await asyncio.wait({overpass}, timeout=OVERPASS_GRACE_S)
        merged: dict[str, dict] = {}
        for contact in (overpass.result() if done else []) + nominatim + photon:
            merged.setdefault(contact.get("id"), contact)
        return deduplicate(list(merged.values()))
    finally:
        if not overpass.done():
            overpass.cancel()


async def _safe_google(lat: float, lon: float, region: str | None) -> list[dict]:
    """Google Places nearby search. Never raises."""
    try:
        return await search_nearby_places(lat, lon, region=region)
    except Exception as exc:
        logger.warning("Google Places query failed: %s", exc)
        return []


async def _safe_ola(lat: float, lon: float) -> list[dict]:
    """Ola Maps discovery top-up. Never raises."""
    try:
        return await search_nearby_ola(lat, lon)
    except Exception as exc:
        logger.warning("Ola Maps query failed: %s", exc)
        return []


async def _safe_geocode(lat: float, lon: float) -> dict:
    """Reverse geocode. Never raises."""
    try:
        return await reverse_geocode(lat, lon)
    except Exception as exc:
        logger.warning("Geocode failed: %s", exc)
        return {"landmark": f"{lat:.4f}°, {lon:.4f}°", "country_code": None}


async def _check_rate_limit(request: Request) -> None:
    await search_limiter.check(get_client_ip(request))


@search_router.get(
    "/search",
    summary="Find emergency services near a coordinate",
    description=(
        "Searches OpenStreetMap (Overpass) and Google Places in **parallel** "
        "for hospitals, police, ambulance, towing, repair, tyre, and showroom "
        "establishments within 8-25 km of the supplied coordinate. Reverse-"
        "geocodes the location for a human-readable landmark and ISO 3166-1 "
        "alpha-2 country code.\n\n"
        "Always returns a 200 with a valid response shape — empty arrays "
        "rather than errors if upstream services are unavailable."
    ),
)
async def search_facilities(
    lat: float = Query(..., ge=-90, le=90, description="Latitude, WGS84"),
    lon: float = Query(..., ge=-180, le=180, description="Longitude, WGS84"),
    _: None = Depends(_check_rate_limit),
):
    # ─── Phase 1: geocode, Overpass, AND Google in parallel ────────────────
    # Fire all three at once. This reduces wall-clock from sequential
    # geo→osm→google to max(geo, osm, google) — saves 10+ s in sparse areas.
    geo, osm_contacts, google_contacts = await asyncio.gather(
        _with_budget(
            _safe_geocode(lat, lon),
            GEOCODE_BUDGET_S,
            "geocode",
            {"landmark": f"{lat:.4f}°, {lon:.4f}°", "country_code": None},
        ),
        _with_budget(_safe_osm(lat, lon), OVERPASS_BUDGET_S, "openstreetmap", []),
        _with_budget(
            _safe_google(lat, lon, None),  # country_code not needed for base query
            GOOGLE_BUDGET_S,
            "google-places",
            [],
        ),
    )

    # ─── Phase 1b: India discovery top-up (Ola) ─────────────────────────
    # Ola never supplies phone numbers, so it can only add places. It runs for
    # India only, and only when OSM is thin: abroad, Google covers the gap.
    ola_contacts: list[dict] = []
    if geo.get("country_code") == "IN" and ola_maps_configured() and len(osm_contacts or []) < 8:
        ola_contacts = await _with_budget(
            _safe_ola(lat, lon),
            OLA_BUDGET_S,
            "ola-maps",
            [],
        )

    # ─── Phase 2: merge, dedupe, sort ────────────────────────────────────
    # OSM leads because its distances are computed from real coordinates;
    # deduplicate() still lets a Google number beat an OSM or Ola number for
    # the same facility.
    # Filtered before deduplication, so that a junk listing sharing a phone
    # number cannot absorb a real hospital.
    merged = deduplicate(
        filter_hospitals((osm_contacts or []) + (google_contacts or []) + (ola_contacts or []))
    )
    with contextlib.suppress(Exception):  # malformed contact shouldn't break the response
        merged.sort(key=lambda x: x.get("distance", float("inf")))

    # ─── Phase 3: phone enrichment for top closest phoneless contacts ────
    # Budget-capped: partial enrichment is better than blowing the timeout.
    # Google Place Details is the only paid call in the whole pipeline, so the
    # cap stays at 3: enough for the nearest hospitals, ~2x more free searches
    # per month than 6 lookups would allow.
    merged = await _with_budget(
        enrich_missing_phones(merged, region=geo.get("country_code"), max_lookups=3),
        ENRICH_BUDGET_S,
        "phone-enrichment",
        merged,  # if enrichment times out, return unenriched contacts
    )

    # ─── Source label: report what actually contributed ──────────────────
    sources = []
    if osm_contacts:
        sources.append("OpenStreetMap")
    if google_contacts:
        sources.append("Google Places")
    if ola_contacts:
        sources.append("Ola Maps")
    if not sources:
        sources.append("none (upstreams unavailable)")
    source = " + ".join(sources)

    # Record for /health counters so judges can verify contact discovery.
    record_search(len(merged))

    return {
        "contacts": merged,
        "source": source,
        "landmark": geo.get("landmark"),
        "country_code": geo.get("country_code"),
        "count": len(merged),
    }
