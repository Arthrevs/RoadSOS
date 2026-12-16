"""GET /route: road driving route via Ola Maps.

The API key stays on the server. The response always has a stable shape so the
map can fall back to its keyless OSRM path when Ola is unavailable.
"""

from __future__ import annotations

from fastapi import APIRouter, Query

from services.olamaps_service import directions

route_router = APIRouter()


@route_router.get("/route", summary="Driving route between two points")
async def get_route(
    origin_lat: float = Query(..., ge=-90, le=90),
    origin_lon: float = Query(..., ge=-180, le=180),
    dest_lat: float = Query(..., ge=-90, le=90),
    dest_lon: float = Query(..., ge=-180, le=180),
):
    route = await directions(origin_lat, origin_lon, dest_lat, dest_lon)
    if not route:
        return {
            "status": "unavailable",
            "source": None,
            "distance_m": None,
            "duration_s": None,
            "polyline": [],
        }
    return {
        "status": "ok",
        "source": "Ola Maps",
        **route,
    }
