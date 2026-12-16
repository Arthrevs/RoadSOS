import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchDrivingRoute, normalizePolyline } from '../routing';

const ORIGIN = { lat: 12.9716, lon: 77.5946 };
const DEST = { lat: 12.9352, lon: 77.6245 };

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

describe('normalizePolyline', () => {
  it('keeps valid [lat, lon] pairs and drops invalid ones', () => {
    expect(
      normalizePolyline([
        [12.97, 77.59],
        [12.96, 'bad'],
        null,
        [12.95, 77.62],
      ]),
    ).toEqual([
      [12.97, 77.59],
      [12.95, 77.62],
    ]);
  });

  it('rejects a route with fewer than two points', () => {
    expect(normalizePolyline([[12.97, 77.59]])).toBeNull();
    expect(normalizePolyline('nope')).toBeNull();
  });
});

describe('fetchDrivingRoute', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses the backend Ola route when available', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        status: 'ok',
        source: 'Ola Maps',
        distance_m: 7288,
        duration_s: 1332,
        polyline: [
          [12.9716, 77.5946],
          [12.95, 77.61],
          [12.9352, 77.6245],
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const route = await fetchDrivingRoute(ORIGIN, DEST);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/route?');
    expect(fetchMock.mock.calls[0][0]).toContain('origin_lat=12.9716');
    expect(route).toEqual({
      polyline: [
        [12.9716, 77.5946],
        [12.95, 77.61],
        [12.9352, 77.6245],
      ],
      distance_m: 7288,
      duration_s: 1332,
      source: 'Ola Maps',
    });
  });

  it('falls back to OSRM when the backend is unavailable', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ status: 'unavailable', polyline: [] }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          routes: [
            {
              distance: 6500,
              duration: 1100,
              geometry: {
                coordinates: [
                  [77.5946, 12.9716],
                  [77.61, 12.95],
                  [77.6245, 12.9352],
                ],
              },
            },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const route = await fetchDrivingRoute(ORIGIN, DEST);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toContain('router.project-osrm.org');
    expect(route.source).toBe('OSRM');
    expect(route.distance_m).toBe(6500);
    expect(route.polyline).toEqual([
      [12.9716, 77.5946],
      [12.95, 77.61],
      [12.9352, 77.6245],
    ]);
  });

  it('returns null when both providers fail', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchDrivingRoute(ORIGIN, DEST)).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not call the network for invalid coordinates', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchDrivingRoute(ORIGIN, { lat: 'x', lon: 77 })).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
