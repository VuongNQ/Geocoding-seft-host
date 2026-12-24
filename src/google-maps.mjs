import { hasCoordinates } from './coordinates.mjs';

// Builds a Maps URL (no API key, no request to Google). It carries coordinates only,
// so the address itself never leaves the service through the link.
export function googleMapsUrl(point) {
  if (!hasCoordinates(point)) return null;
  const url = new URL('https://www.google.com/maps/search/?api=1');
  url.searchParams.set('query', point.lat + ',' + point.lon);
  return url.href;
}

export function withGoogleMapsUrl(point) {
  return point ? { ...point, googleMapsUrl: googleMapsUrl(point) } : point;
}
