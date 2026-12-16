"""GET /route contract: stable shape even when Ola is unavailable."""

from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from main import app

client = TestClient(app)


def test_route_returns_ola_polyline():
    with patch(
        "services.route_service.directions",
        new=AsyncMock(
            return_value={
                "distance_m": 7288,
                "duration_s": 1332,
                "polyline": [[12.9716, 77.5946], [12.95, 77.61], [12.9352, 77.6245]],
            }
        ),
    ):
        r = client.get(
            "/route",
            params={
                "origin_lat": 12.9716,
                "origin_lon": 77.5946,
                "dest_lat": 12.9352,
                "dest_lon": 77.6245,
            },
        )

    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["source"] == "Ola Maps"
    assert body["distance_m"] == 7288
    assert body["duration_s"] == 1332
    assert body["polyline"][0] == [12.9716, 77.5946]


def test_route_unavailable_keeps_stable_shape():
    with patch("services.route_service.directions", new=AsyncMock(return_value=None)):
        r = client.get(
            "/route",
            params={
                "origin_lat": 12.9716,
                "origin_lon": 77.5946,
                "dest_lat": 12.9352,
                "dest_lon": 77.6245,
            },
        )

    assert r.status_code == 200
    assert r.json() == {
        "status": "unavailable",
        "source": None,
        "distance_m": None,
        "duration_s": None,
        "polyline": [],
    }


def test_route_validates_coordinates():
    r = client.get(
        "/route",
        params={
            "origin_lat": 200,
            "origin_lon": 77.5946,
            "dest_lat": 12.9352,
            "dest_lon": 77.6245,
        },
    )
    assert r.status_code == 422
