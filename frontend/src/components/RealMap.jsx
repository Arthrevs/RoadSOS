import { L as translated } from '../pilot';
import React, { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { MapContainer, TileLayer, Marker, Polyline, useMap } from 'react-leaflet';
import { useTranslation } from 'react-i18next';
import { Maximize2, Minimize2, Plus, Minus, LocateFixed, Navigation, X } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

/**
 * Real GPS-anchored map using Leaflet + OpenStreetMap tiles.
 *
 * Tile provider: Esri Gray Canvas (light and dark). The tiles cover the entire globe — every country, every ocean.
 * OpenStreetMap tile data shows boundaries appropriate to the user's location.
 * Attribution is legally required for OSM — rendered in bottom-right at
 * small size.
 *
 * Props:
 *   - location: { lat, lon } user position (centers the map)
 *   - contacts: array of { id, name, category, lat, lon, distance, phone }
 *   - gpsLost: dim user dot if GPS is stale
 *   - draggable: pan/pinch enabled (default true)
 *   - zoom: initial zoom level (default 15 = neighbourhood)
 */

// Minimal flat map markers. One neutral pin + a small Lucide-style glyph;
// red only for medical (the emergency). No hand-drawn art, no emoji.
const PIN_GLYPH = {
  hospital: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  ambulance: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  police: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  fire: '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.072-2.143-.224-4.054 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.153.433-2.294 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
  towing: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
  repair: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
  showroom: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
  tyre: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/>',
};

/** Standard blue "you are here" dot with a white ring; grey when GPS is stale. */
function buildUserIcon(gpsLost) {
  return L.divIcon({
    className: 'rs-user-marker',
    html: `<div class="rs-user-dot2${gpsLost ? ' is-lost' : ''}"></div>`,
    iconSize: [16, 16],
    iconAnchor: [8, 8],
  });
}

/** Flat service marker: neutral pin + small glyph; red only for medical. */
function buildServiceIcon(contact) {
  const cat = (contact.category || 'repair').toLowerCase();
  const glyph = PIN_GLYPH[cat] || PIN_GLYPH.repair;
  const kind = cat === 'hospital' || cat === 'ambulance' ? 'medical' : cat === 'police' ? 'police' : 'service';
  return L.divIcon({
    className: 'rs-service-marker',
    html: `<div class="rs-pin rs-pin--${kind}"><svg viewBox="0 0 24 24" aria-hidden="true">${glyph}</svg></div>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -14],
  });
}

function MapRecenter({ lat, lon, zoom, markers = [] }) {
  const map = useMap();
  const lastLocation = useRef({ lat: null, lon: null });
  const lastMarkersSignature = useRef("");

  useEffect(() => {
    if (lat == null || lon == null) return;

    const distLat = Math.abs(lat - (lastLocation.current.lat || 0));
    const distLon = Math.abs(lon - (lastLocation.current.lon || 0));
    const isBigJump = lastLocation.current.lat === null || (distLat > 0.005 || distLon > 0.005);

    const markersSig = markers.map(m => m.id || `${m.lat},${m.lon}`).join(',');
    const markersChanged = markersSig !== lastMarkersSignature.current;

    if (isBigJump || markersChanged) {
      lastLocation.current = { lat, lon };
      lastMarkersSignature.current = markersSig;

      if (markers.length > 0) {
        let maxDeltaLat = 0;
        let maxDeltaLon = 0;
        markers.forEach(m => {
          maxDeltaLat = Math.max(maxDeltaLat, Math.abs(m.lat - lat));
          maxDeltaLon = Math.max(maxDeltaLon, Math.abs(m.lon - lon));
        });

        // Ensure some minimum delta so it doesn't zoom infinitely if a marker is exactly at user location
        maxDeltaLat = Math.max(maxDeltaLat, 0.002);
        maxDeltaLon = Math.max(maxDeltaLon, 0.002);

        const bounds = L.latLngBounds(
          [lat - maxDeltaLat, lon - maxDeltaLon],
          [lat + maxDeltaLat, lon + maxDeltaLon]
        );

        map.fitBounds(bounds, {
          padding: [63, 45],
          maxZoom: zoom,
          animate: false,
        });
      } else {
        map.setView([lat, lon], zoom, { animate: false });
      }
    }
  }, [lat, lon, zoom, markers, map]);

  return null;
}

/** Observes the map container size and fixes the "grey/blank gap" issue
 *  by invalidating size when layout changes (e.g. vh/svh shifts, load) */
function MapResizer() {
  const map = useMap();
  useEffect(() => {
    map.attributionControl?.setPrefix(false);
    let frame;
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => map.invalidateSize({ animate: false }));
    };
    resize();
    const observer = window.ResizeObserver && new ResizeObserver(resize);
    observer?.observe(map.getContainer());
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [map]);
  return null;
}

/** Fits the view to a loaded route once it arrives. */
function RouteFitter({ route }) {
  const map = useMap();
  useEffect(() => {
    if (route?.status !== 'ok' || !Array.isArray(route.polyline) || route.polyline.length < 2) {
      return;
    }
    const bounds = L.latLngBounds(route.polyline);
    if (!bounds.isValid()) return;
    map.fitBounds(bounds, {
      paddingTopLeft: [48, 61],
      paddingBottomRight: [65, 39],
      maxZoom: 16,
      animate: false,
    });
  }, [route, map]);
  return null;
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return null;
  if (meters < 1000) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  const km = meters / 1000;
  return `${km.toFixed(km < 10 ? 1 : 0)} km`;
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return null;
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/** Tile-load listener — flips off the loading shimmer when the first
 *  batch of CartoDB tiles has actually rendered. */
function TileLoadSignal({ onLoad }) {
  const map = useMap();
  useEffect(() => {
    // Wait for the next tile-layer's `load` event (fires after all visible
    // tiles in the current view have downloaded).
    const handler = (e) => {
      if (e.layer && typeof e.layer.on === 'function') {
        e.layer.once('load', () => onLoad?.());
      }
    };
    map.on('layeradd', handler);
    return () => map.off('layeradd', handler);
  }, [map, onLoad]);
  return null;
}

const RealMap = React.forwardRef(function RealMap(
  {
    location,
    contacts = [],
    countryCode = null,
    gpsLost = false,
    draggable = true,
    zoom = 15,
    mapTheme = 'dark',
    route = null,
    onRouteTo,
    onClearRoute,
  },
  externalRef
) {
  const { t } = useTranslation();
  const internalMapRef = useRef(null);
  const preTapViewRef = useRef(null); // saves { center, zoom } before marker tap
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [activeMarkerId, setActiveMarkerId] = useState(null);

  // Default fallback (India centroid) until GPS arrives — better than a blank screen.
  const lat = location?.lat ?? 20.5937;
  const lon = location?.lon ?? 78.9629;
  const hasGps = location?.lat != null && location?.lon != null;

  const userIcon = useMemo(() => buildUserIcon(gpsLost), [gpsLost]);
  const [expanded, setExpanded] = useState(false);
  const serviceMarkers = useMemo(
    () =>
      contacts
        .filter((c) => typeof c.lat === 'number' && typeof c.lon === 'number')
        .slice(0, 6),
    [contacts],
  );

  const handleMarkerClick = useCallback((contact) => {
    const cId = contact.id || `${contact.lat},${contact.lon}`;
    const map = internalMapRef.current;
    if (!map) return;

    // If same marker tapped again, toggle it and its route off
    if (activeMarkerId === cId) {
      setActiveMarkerId(null);
      onClearRoute?.();
      if (preTapViewRef.current) {
        map.setView(preTapViewRef.current.center, preTapViewRef.current.zoom, { animate: false });
        preTapViewRef.current = null;
      }
      return;
    }

    // Save current map state before any changes
    if (!preTapViewRef.current) {
      preTapViewRef.current = { center: map.getCenter(), zoom: map.getZoom() };
    }

    setActiveMarkerId(cId);
    onRouteTo?.({ ...contact, id: cId });
  }, [activeMarkerId, onClearRoute, onRouteTo]);

  const handleClearRoute = useCallback(() => {
    setActiveMarkerId(null);
    preTapViewRef.current = null;
    onClearRoute?.();
  }, [onClearRoute]);

  return (
    <div className={`rs-real-map ${expanded ? 'rs-big' : ''} ${tilesLoaded ? 'is-loaded' : 'is-loading'}`}>
      {/* Loading shimmer — fades out once tiles render */}
      {!tilesLoaded && (
        <div className="rs-map-skeleton" aria-hidden="true">
          <div className="rs-map-skeleton-shimmer" />
          <div className="rs-map-skeleton-label">Loading map…</div>
        </div>
      )}

      <MapContainer
        ref={(map) => {
          internalMapRef.current = map;
          if (externalRef) {
            if (typeof externalRef === 'function') externalRef(map);
            else externalRef.current = map;
          }
        }}
        center={[lat, lon]}
        zoom={hasGps ? zoom : 4}
        maxZoom={20}
        zoomControl={false}
        scrollWheelZoom={draggable}
        dragging={draggable}
        doubleClickZoom={draggable}
        touchZoom={draggable}
        boxZoom={draggable}
        keyboard={draggable}
        attributionControl={true}
        style={{ width: '100%', height: '100%' }}
      >
        <TileLayer
          key={mapTheme} // Force re-render of TileLayer when theme changes
          // CARTO now serves a 2.5 KB "API KEY REQUIRED" placeholder unless a
          // key is bought, so the basemap is Esri's keyless grey canvas. It is
          // dark, matches the UI, and still allows the offline tile cache.
          url={
            mapTheme === 'light'
              ? 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'
              : 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}'
          }
          attribution='Tiles &copy; <a href="https://www.esri.com/">Esri</a> &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors'
          maxNativeZoom={16}
          maxZoom={19}
          eventHandlers={{ load: () => setTilesLoaded(true) }}
        />

        <TileLoadSignal onLoad={() => setTilesLoaded(true)} />

        <MapResizer />
        <MapRecenter lat={lat} lon={lon} zoom={hasGps ? zoom : 4} markers={serviceMarkers} />
        <RouteFitter route={route} />

        {hasGps && (
          // Always drawn above the service pins so "you are here" never
          // disappears in a cluster of hospitals.
          <Marker position={[lat, lon]} icon={userIcon} interactive={false} zIndexOffset={1000} />
        )}

        {route?.status === 'ok' && route.polyline?.length >= 2 && (
          <>
            <Polyline
              positions={route.polyline}
              pathOptions={{ color: '#0049b8', weight: 7, opacity: 0.93, lineCap: 'round', lineJoin: 'round' }}
              interactive={false}
            />
            <Polyline
              positions={route.polyline}
              pathOptions={{ color: '#0095ff', weight: 4.4, opacity: 1, lineCap: 'round', lineJoin: 'round' }}
              interactive={false}
            />
          </>
        )}

        {serviceMarkers.map((c) => {
          const cId = c.id || `${c.lat},${c.lon}`;
          return (
            <React.Fragment key={cId}>
              <Marker
                position={[c.lat, c.lon]}
                icon={buildServiceIcon(c)}
                interactive={true}
                eventHandlers={{
                  click: () => handleMarkerClick(c),
                }}
              >
              </Marker>
            </React.Fragment>
          );
        })}
      </MapContainer>
      {route?.dest && (
        <div className="rs-stat">
          <div aria-live="polite">
            <div className="rs-short" title={route.dest.name}>
              {(route.dest.name || 'Destination').split(/[,|(]/)[0].trim() || route.dest.name}
            </div>
            <div className="rs-metrics">
              {route.status === 'loading' ? t('route.loading', 'Loading route...')
                : route.status === 'error' ? t('route.unavailable', 'Route unavailable')
                : [formatDistance(route.distance_m), formatDuration(route.duration_s)].filter(Boolean).join(' · ')
                  || t('route.unavailable', 'Route unavailable')}
            </div>
          </div>
          <a className="rs-google" target="_blank" rel="noopener noreferrer"
            aria-label={'Directions to ' + route.dest.name + ' in Google Maps'}
            href={`https://www.google.com/maps/dir/?api=1&destination=${route.dest.lat},${route.dest.lon}`}>
            <Navigation size={19}/>
          </a>
        </div>
      )}
      {draggable && <>
        <div className="rs-left-tools">
          <button aria-label={expanded ? translated('Reduce map') : translated('Expand map')} aria-pressed={expanded}
            onClick={() => setExpanded(value => !value)}>
            {expanded ? <Minimize2 size={20}/> : <Maximize2 size={20}/>}
          </button>
          {route && <button aria-label={translated("Clear route")} onClick={handleClearRoute}><X size={20}/></button>}
        </div>
        <div className="rs-right-tools">
          <button aria-label={translated("Zoom in")} onClick={() => internalMapRef.current?.zoomIn()}><Plus size={20}/></button>
          <button aria-label={translated("Zoom out")} onClick={() => internalMapRef.current?.zoomOut()}><Minus size={20}/></button>
        </div>
      </>}
      {hasGps && <button className="rs-here" aria-label={translated("Recenter map")}
        onClick={() => internalMapRef.current?.setView([lat, lon], Math.min(zoom + 2, 18))}>
        <LocateFixed size={20}/>
      </button>}
    </div>
  );
});

export default RealMap;
