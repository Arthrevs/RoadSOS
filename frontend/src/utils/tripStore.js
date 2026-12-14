/**
 * IndexedDB storage for logged trips. Raw sensor data is far too large for
 * localStorage (about 3.5 MB per hour of accelerometer samples), so each trip
 * is split into chunks of roughly 10 s that are written as they fill.
 */

import { floatsToBase64 } from './tripMath';

const DB_NAME = 'roadsos-trips';
const DB_VERSION = 1;

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('trips', { keyPath: 'id' });
      const chunks = db.createObjectStore('chunks', { autoIncrement: true });
      chunks.createIndex('tripId', 'tripId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function run(storeNames, mode, fn) {
  return openDb().then(
    (db) =>
      new Promise((resolve, reject) => {
        const tx = db.transaction(storeNames, mode);
        let result;
        Promise.resolve(fn(tx)).then((r) => { result = r; });
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      }),
  );
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function saveTrip(trip) {
  return run(['trips'], 'readwrite', (tx) => { tx.objectStore('trips').put(trip); });
}

/**
 * chunk = { tripId, seq, t0, accel: Float32Array [dtMs, x, y, z, ...],
 *           gps: [{ t, lat, lon, speed, accuracy }] }
 */
export function saveChunk(chunk) {
  return run(['chunks'], 'readwrite', (tx) => { tx.objectStore('chunks').add(chunk); });
}

export async function listTrips() {
  const trips = await run(['trips'], 'readonly', (tx) =>
    requestToPromise(tx.objectStore('trips').getAll()),
  );
  return (trips || []).sort((a, b) => b.startedAt - a.startedAt);
}

async function chunksFor(tripId) {
  const chunks = await run(['chunks'], 'readonly', (tx) =>
    requestToPromise(tx.objectStore('chunks').index('tripId').getAll(tripId)),
  );
  return (chunks || []).sort((a, b) => a.seq - b.seq);
}

export async function deleteTrip(tripId) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['trips', 'chunks'], 'readwrite');
    tx.objectStore('trips').delete(tripId);
    const idx = tx.objectStore('chunks').index('tripId');
    idx.openKeyCursor(IDBKeyRange.only(tripId)).onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor) return;
      tx.objectStore('chunks').delete(cursor.primaryKey);
      cursor.continue();
    };
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}

/** One self-contained JSON document per trip, for the replay script. */
export async function exportTrip(tripId) {
  const trips = await listTrips();
  const trip = trips.find((t) => t.id === tripId);
  if (!trip) throw new Error('Trip not found');
  const chunks = await chunksFor(tripId);
  return {
    format: 'roadsos-trip/1',
    trip,
    chunks: chunks.map((c) => ({
      seq: c.seq,
      t0: c.t0,
      mt0: c.mt0,
      accelLayout: 'dtMs,x,y,z float32 little-endian, base64',
      accel: floatsToBase64(c.accel),
      gps: c.gps,
    })),
  };
}
