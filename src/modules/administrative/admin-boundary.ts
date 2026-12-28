import { readFileSync } from 'node:fs';
import { prepareBoundary, pointRelation, validPoint } from '../geodata/index.mjs';
import { digest } from '../shared/index.ts';
import type {
  AdminBoundary,
  BoundaryEvidence,
  BoundaryMode,
  BoundarySnapshot,
  ConversionCandidate,
  VerifiedPoint,
} from './types.ts';

type Ring = number[][];
type Geometry =
  { type: 'Polygon'; coordinates: Ring[] } | { type: 'MultiPolygon'; coordinates: Ring[][] };

// Only local, reviewed GeoJSON is accepted. Caller provides an independently
// verified point and accuracy. Geocoder candidate points are never fed here.
export function createAdminBoundary({
  mode = 'off',
  path,
}: { mode?: BoundaryMode; path?: string } = {}): AdminBoundary {
  const shapes = new Map<unknown, Geometry>();
  let snapshot: BoundarySnapshot | undefined;
  if (mode !== 'off' && path) {
    try {
      const data = JSON.parse(readFileSync(path, 'utf8'));
      if (
        data.type !== 'FeatureCollection' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
        !data.source ||
        !Array.isArray(data.features)
      )
        throw new Error('Invalid boundary file');
      for (const feature of data.features) {
        const code = feature.properties?.ward_code;
        const shape = prepareBoundary(feature.geometry);
        if (!/^\d{5}$/.test(code) || !shape || shapes.has(code))
          throw new Error('Invalid boundary');
        shapes.set(code, shape.geometry as Geometry);
      }
      if (!shapes.size) throw new Error('Empty boundary file');
      snapshot = { date: data.date, source: data.source, sha256: digest(data), count: shapes.size };
    } catch {
      shapes.clear();
    }
  }
  function check(
    candidates: ConversionCandidate[],
    date: string | undefined,
    point: VerifiedPoint | null | undefined,
  ): BoundaryEvidence {
    if (mode === 'off') return { status: 'disabled' };
    if (!snapshot || snapshot.date !== date) return { status: 'unavailable' };
    if (
      !point ||
      point.verified !== true ||
      !validPoint(point.lat, point.lon) ||
      !Number.isFinite(point.accuracyMeters) ||
      point.accuracyMeters <= 0 ||
      point.accuracyMeters > 50
    )
      return { status: 'insufficient_point_accuracy' };
    // Conservative angular distance at Vietnamese latitudes, with an extra
    // margin for numeric error. Check all polygon edges, including holes.
    if (Math.abs(point.lat) > 30) return { status: 'invalid_position' };
    const radius = point.accuracyMeters / 90000 + 1e-8;
    const checks = candidates.map((candidate) => {
      const geometry = shapes.get(candidate.code);
      if (!geometry) return { code: candidate.code, relation: 'unavailable' };
      const relation = pointRelation(geometry, point.lat, point.lon);
      const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
      const near = polygons.some((p) =>
        p.some((r) =>
          r.slice(1).some((b, i) => {
            const a = r[i],
              dx = b[0] - a[0],
              dy = b[1] - a[1],
              den = dx * dx + dy * dy;
            const t = den
              ? Math.max(0, Math.min(1, ((point.lon - a[0]) * dx + (point.lat - a[1]) * dy) / den))
              : 0;
            return Math.hypot(point.lon - a[0] - t * dx, point.lat - a[1] - t * dy) <= radius;
          }),
        ),
      );
      return { code: candidate.code, relation: near ? 'near_boundary' : relation };
    });
    const inside = checks.filter((c) => c.relation === 'inside');
    return inside.length === 1 && checks.every((c) => ['inside', 'outside'].includes(c.relation))
      ? { status: 'unique', code: inside[0].code, checks, snapshot }
      : { status: 'ambiguous', checks, snapshot };
  }
  return {
    mode,
    status: () => ({
      mode,
      status: mode === 'off' ? 'disabled' : snapshot ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null,
    }),
    check,
  };
}
