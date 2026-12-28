import type { Geometry, PointRelation, Position, PreparedBoundary, Ring } from './types.ts';

// Optional WOF source geometry, not a legal boundary or coordinates for an address.
// GeoJSON positions are longitude, latitude (WGS84). Vietnam's WOF geometries
// do not require antimeridian wrapping; reject such rings rather than guess.
const EPS = 1e-10;
export const MAX_BOUNDARY_POSITIONS = 500_000;

export function validPoint(lat: unknown, lon: unknown): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    Math.abs(lat as number) <= 90 &&
    Math.abs(lon as number) <= 180
  );
}

function polygonsOf(geometry: Geometry | null | undefined): Ring[][] | null {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return null;
}

function samePosition(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/**
 * Validate finite coordinates, ring closure and nonzero ring area. Preserve
 * source geometry topology and hole semantics, without simplification or
 * computationally expensive general topology repair. Malformed/over-budget
 * geometry is skipped by the importer; the gazetteer record remains usable.
 */
export function prepareBoundary(geometry: Geometry | null | undefined): PreparedBoundary | null {
  const polygons = polygonsOf(geometry);
  if (!Array.isArray(polygons) || !polygons.length) return null;

  let count = 0;
  const bbox: PreparedBoundary['bbox'] = [Infinity, Infinity, -Infinity, -Infinity];
  const clean: Ring[][] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || !polygon.length) return null;
    const rings: Ring[] = [];
    for (const ring of polygon) {
      if (!Array.isArray(ring) || ring.length < 4 || count + ring.length > MAX_BOUNDARY_POSITIONS)
        return null;
      count += ring.length;
      const positions: Position[] = [];
      for (const point of ring) {
        if (!Array.isArray(point) || !validPoint(point[1], point[0])) return null;
        const [lon, lat] = point;
        if (positions.length && Math.abs(lon - positions.at(-1)![0]) > 180) return null;
        positions.push([lon, lat]);
        bbox[0] = Math.min(bbox[0], lon);
        bbox[1] = Math.min(bbox[1], lat);
        bbox[2] = Math.max(bbox[2], lon);
        bbox[3] = Math.max(bbox[3], lat);
      }
      if (!samePosition(positions[0], positions.at(-1)!)) return null;
      // Translate before summing for numerical stability on small polygons.
      const [x0, y0] = positions[0];
      let area2 = 0;
      for (let i = 1; i + 1 < positions.length; i++) {
        area2 +=
          (positions[i][0] - x0) * (positions[i + 1][1] - y0) -
          (positions[i + 1][0] - x0) * (positions[i][1] - y0);
      }
      if (!Number.isFinite(area2) || area2 === 0) return null;
      rings.push(positions);
    }
    clean.push(rings);
  }
  return {
    geometry: {
      type: geometry!.type,
      coordinates: geometry!.type === 'Polygon' ? clean[0] : clean,
    } as Geometry,
    bbox,
    positions: count,
  };
}

function onSegment(x: number, y: number, a: Position, b: Position): boolean {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  if (dx === 0 && dy === 0) return Math.abs(x - a[0]) <= EPS && Math.abs(y - a[1]) <= EPS;
  if (
    x < Math.min(a[0], b[0]) - EPS ||
    x > Math.max(a[0], b[0]) + EPS ||
    y < Math.min(a[1], b[1]) - EPS ||
    y > Math.max(a[1], b[1]) + EPS
  )
    return false;
  return Math.abs(dx * (y - a[1]) - dy * (x - a[0])) <= EPS * Math.hypot(dx, dy);
}

function ringRelation(ring: Ring, lat: number, lon: number): PointRelation {
  let inside = false;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1],
      b = ring[i];
    if (onSegment(lon, lat, a, b)) return 'boundary';
    // Half-open crossings avoid counting a shared vertex twice.
    if (a[1] > lat !== b[1] > lat && lon < a[0] + ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]))
      inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function polygonRelation(polygon: Ring[], lat: number, lon: number): PointRelation {
  const outer = ringRelation(polygon[0], lat, lon);
  if (outer !== 'inside') return outer;
  let boundary = false;
  for (const hole of polygon.slice(1)) {
    const relation = ringRelation(hole, lat, lon);
    if (relation === 'inside') return 'outside';
    if (relation === 'boundary') boundary = true;
  }
  return boundary ? 'boundary' : 'inside';
}

/** Classify a point relative to the union of the stored polygons. */
export function pointRelation(
  geometry: Geometry | null | undefined,
  lat: number,
  lon: number,
): PointRelation {
  if (!validPoint(lat, lon)) return 'unavailable';
  return preparedPointRelation(prepareBoundary(geometry), lat, lon);
}

// Reuse a validated immutable shape for repeated queries in the same area.
export function preparedPointRelation(
  prepared: PreparedBoundary | null,
  lat: number,
  lon: number,
): PointRelation {
  if (!prepared || !validPoint(lat, lon)) return 'unavailable';
  const [minLon, minLat, maxLon, maxLat] = prepared.bbox;
  if (lon < minLon - EPS || lat < minLat - EPS || lon > maxLon + EPS || lat > maxLat + EPS)
    return 'outside';
  let boundary = false;
  for (const polygon of polygonsOf(prepared.geometry)!) {
    const relation = polygonRelation(polygon, lat, lon);
    if (relation === 'inside') return 'inside';
    if (relation === 'boundary') boundary = true;
  }
  return boundary ? 'boundary' : 'outside';
}
