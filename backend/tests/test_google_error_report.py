"""/health says why Google Places is failing, without leaking anything secret."""

import httpx
import pytest

from services import googleplaces_new_service as gp
from services import health_service


@pytest.fixture(autouse=True)
def _reset():
    health_service.record_google_result(None)
    yield
    health_service.record_google_result(None)


async def _call(handler):
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await gp._post_json(client, gp.NEARBY_URL, "secret-key", {}, "places.id")
    return (await health_service.health())["google_places_last_error"]


async def test_error_codes_are_reported_but_not_the_message():
    body = {
        "error": {
            "status": "PERMISSION_DENIED",
            "message": "Project 1234567 secret-key is blocked",
            "details": [{"reason": "BILLING_DISABLED"}],
        }
    }
    error = await _call(lambda request: httpx.Response(403, json=body))
    assert (error["http"], error["status"], error["reason"]) == (
        403,
        "PERMISSION_DENIED",
        "BILLING_DISABLED",
    )
    assert "secret-key" not in str(error) and "1234567" not in str(error)


async def test_free_text_in_code_fields_is_dropped():
    body = {"error": {"status": "key secret-key", "details": [{"reason": "see secret-key"}]}}
    error = await _call(lambda request: httpx.Response(400, json=body))
    assert "secret-key" not in str(error)


async def test_network_failure_is_reported():
    def fail(request):
        raise httpx.ConnectError("boom")

    assert (await _call(fail))["status"] == "NETWORK_ERROR"


async def test_success_clears_the_error():
    await _call(lambda request: httpx.Response(429, json={"error": {}}))
    assert await _call(lambda request: httpx.Response(200, json={"places": []})) is None
