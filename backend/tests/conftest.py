"""Pytest configuration · ensure backend/ is on sys.path."""

import os
import sys

import pytest

_BACKEND_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)


@pytest.fixture(autouse=True)
def _no_live_ola_key(monkeypatch):
    """Keep the Ola key out of tests.

    `main.py` loads backend/.env, so a developer's real Ola key would otherwise
    reach the integration tests and make live, rate-limited HTTP calls. Tests
    that exercise Ola set the variable themselves after this fixture runs.
    """
    monkeypatch.delenv("OLA_MAPS_API_KEY", raising=False)
