import { hasCoordinates, type Coordinates } from './coordinates.ts';

// Coordinates are null in a response without a picked candidate.
type MaybePoint = { [K in keyof Coordinates]: number | null };

// Builds a Maps URL (no API key, no request to Google). It carries coordinates only,
// so the address itself never leaves the service through the link.
export function googleMapsUrl(point: MaybePoint | null | undefined): string | null {
  if (!hasCoordinates(point as Coordinates | null | undefined)) return null;
  const url = new URL('https://www.google.com/maps/search/?api=1');
  url.searchParams.set('query', point!.lat + ',' + point!.lon);
  return url.href;
}

export function withGoogleMapsUrl<T extends MaybePoint>(
  point: T | null,
): (T & { googleMapsUrl: string | null }) | null {
  return point ? { ...point, googleMapsUrl: googleMapsUrl(point) } : point;
}
