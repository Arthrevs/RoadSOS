/**
 * The server answers 200 with an empty list when its map sources are down.
 * That must be treated like a failed search, so the app can fall back to its
 * cache or bundled directory instead of showing nothing.
 */
export function hasContacts(result) {
  return Array.isArray(result?.contacts) && result.contacts.length > 0;
}

/** A fallback list, keeping the place name and country the server did find. */
export function withServerPlace(fallback, server) {
  return {
    ...fallback,
    landmark: server?.landmark || fallback.landmark || null,
    country_code: server?.country_code || fallback.country_code || null,
  };
}
