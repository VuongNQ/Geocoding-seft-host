import { prepareBoundary, preparedPointRelation, validPoint } from './wof-boundary.ts';
import type { Conversion } from '../administrative/index.ts';
import type { Database, Sql } from '../database/index.ts';
import type { Config } from '../shared/index.ts';
import type {
  CandidatePoint,
  ExpectedArea,
  GisArea,
  GisSnapshot,
  PointArea,
  PointLookup,
  PolygonEvidence,
  PolygonObservation,
  PolygonPointCheck,
  PolygonStatus,
  PreparedBoundary,
  SpatialStatus,
} from './types.ts';

interface AreaRow {
  code: string;
  name: string;
  province_code: string;
  min_lon: number;
  min_lat: number;
  max_lon: number;
  max_lat: number;
}

// A fixed release of current administrative boundaries. Never use these shapes
// for historical containment or to resolve a split from an unverified point.
export const GIS = Object.freeze({
  version: 'v5.2.0',
  revision: '62b1abdfe39625289c37a58ef6678e9db3d37f84',
  date: '2026-09-20',
  sha256: '3e44d87ec775fea9159b2d8625add8d81aa7ea1dc8fe0d89b772b34d488353ee',
  provinces: 34,
  wards: 3321,
});
export const GIS_SOURCE = 'https://github.com/thanglequoc/vietnamese-provinces-database';
// The shapes could not be read. Not the same as a point that is in no province.
export class PolygonUnavailableError extends Error {}

// Margin of the box filter. The exact test on the shape decides.
const BOX_MARGIN = 1e-6;

export async function readSnapshot(sql: Sql, schema = 'vn_polygon'): Promise<GisSnapshot | null> {
  const [meta] = await sql.query<GisSnapshot & Record<string, unknown>>(
    `SELECT version, revision, date, sha256, provinces, wards FROM ${schema}.snapshot`,
  );
  if (!meta || !Object.entries(GIS).every(([key, value]) => meta[key] === value)) return null;
  const [counts] = await sql.query<Record<'provinces' | 'wards' | 'records', number>>(
    `SELECT (count(*) FILTER (WHERE length(code) = 2))::int AS provinces,
      (count(*) FILTER (WHERE length(code) = 5))::int AS wards, count(*)::int AS records
    FROM ${schema}.area`,
  );
  if (
    counts.provinces !== GIS.provinces ||
    counts.wards !== GIS.wards ||
    counts.records !== GIS.provinces + GIS.wards
  )
    return null;
  return meta;
}

// Everything but the shapes, which are read when needed.
export function loadAreas(sql: Sql): Promise<AreaRow[]> {
  return sql.query<AreaRow>(
    `SELECT code, name, province_code, min_lon, min_lat, max_lon, max_lat
    FROM vn_polygon.area ORDER BY code COLLATE "C"`,
  );
}

// The boxes only narrow the search. Check every box nationwide, even outside the expected
// province, so overlapping or inconsistent shapes surface.
export function createPointLookup(sql: Sql, areas: AreaRow[]): PointLookup {
  // Bound memory by vertex count, not by the number of administrative units.
  const shapes = new Map<string, PreparedBoundary>();
  let positions = 0;
  async function getShape(code: string): Promise<PreparedBoundary | null> {
    const hit = shapes.get(code);
    if (hit) {
      shapes.delete(code);
      shapes.set(code, hit);
      return hit;
    }
    const [row] = await sql.query<{ geometry: string }>(
      'SELECT geometry FROM vn_polygon.area WHERE code = $1',
      [code],
    );
    const shape = prepareBoundary(JSON.parse(row.geometry));
    // Another request can have stored it in the meantime.
    if (!shape || shapes.has(code)) return shape;
    shapes.set(code, shape);
    positions += shape.positions;
    while (positions > 150_000) {
      const oldest = shapes.keys().next().value!;
      positions -= shapes.get(oldest)!.positions;
      shapes.delete(oldest);
    }
    return shape;
  }
  return async (lat, lon) => {
    const wards: PointArea['wards'] = [],
      provinces: GisArea[] = [];
    if (!validPoint(lat, lon)) return { status: 'invalid_coordinate', wards, provinces };
    try {
      for (const row of areas) {
        if (
          lon < row.min_lon - BOX_MARGIN ||
          lon > row.max_lon + BOX_MARGIN ||
          lat < row.min_lat - BOX_MARGIN ||
          lat > row.max_lat + BOX_MARGIN
        )
          continue;
        const relation = preparedPointRelation(await getShape(row.code), lat, lon);
        if (relation === 'unavailable') return { status: 'unavailable', wards: [], provinces: [] };
        if (relation === 'outside') continue;
        const item = { code: row.code, name: row.name, relation };
        if (row.code.length === 2) provinces.push(item);
        else wards.push({ ...item, provinceCode: row.province_code });
      }
    } catch {
      return { status: 'unavailable', wards: [], provinces: [] };
    }
    let status: SpatialStatus = 'unique';
    if (wards.length > 1 || provinces.length > 1) status = 'ambiguous';
    else if ([...wards, ...provinces].some((r) => r.relation === 'boundary')) status = 'boundary';
    else if (!wards.length || !provinces.length) status = 'no_coverage';
    else if (wards[0].provinceCode !== provinces[0].code) status = 'inconsistent';
    return { status, wards, provinces };
  };
}

function expectedArea(conversion: Conversion | null | undefined): ExpectedArea {
  const codes = [
    ...new Set(
      (conversion?.candidates ?? [])
        .map((c) => c.code)
        .filter((c): c is string => /^\d{5}$/.test(c!)),
    ),
  ];
  const current = conversion?.status === 'current' && conversion.sourceDate === GIS.date;
  const whole =
    conversion?.status === 'exact' &&
    conversion.direction === 'old_to_new' &&
    conversion.targetDate === GIS.date &&
    conversion.reason !== 'verified_point_boundary';
  if ((current || whole) && conversion.candidates?.length === 1 && codes.length === 1) {
    return {
      status: 'resolved',
      wardCode: codes[0],
      provinceCode: conversion.candidates[0].provinceCode ?? null,
    };
  }
  if (
    conversion?.status === 'ambiguous' &&
    conversion.direction === 'old_to_new' &&
    conversion.targetDate === GIS.date
  )
    return { status: 'ambiguous', wardCodes: codes };
  return { status: 'no_context' };
}

export async function observeCandidates(
  lookup: PointLookup,
  candidates: CandidatePoint[],
  conversion: Conversion | null | undefined,
  preferred: CandidatePoint | null,
): Promise<PolygonEvidence> {
  const expected = expectedArea(conversion);
  const indexes = candidates.slice(0, 3).map((_, i) => i);
  // The scoring engine can select a more precise result outside the first three.
  const selected = candidates.indexOf(preferred!);
  if (selected >= 3) indexes[2] = selected;
  const pointChecks: PolygonPointCheck[] = [];
  for (const index of indexes) {
    const { lat, lon, osmType, osmId } = candidates[index];
    const area = await lookup(lat, lon);
    let status: PolygonPointCheck['status'] = area.status;
    if (status === 'unique') {
      if (expected.status !== 'resolved') status = expected.status;
      else
        status =
          area.wards[0].code === expected.wardCode &&
          (!expected.provinceCode || area.provinces[0].code === expected.provinceCode)
            ? 'match'
            : 'mismatch';
    }
    pointChecks.push({
      candidateIndex: index,
      candidateRef: { lat, lon, osmType, osmId },
      status,
      spatialStatus: area.status,
      wards: area.wards,
      provinces: area.provinces,
    });
  }
  return { expected, pointChecks, truncated: candidates.length > indexes.length };
}

// Only a definite mismatch counts. Overlaps, borders, missing coverage and an
// unresolved expected ward say nothing about the candidate.
export function contradictsSuggestion(...args: SuggestionCheck): boolean {
  return suggestionStatus(...args) === 'mismatch';
}

// The check that could have withdrawn the suggestion did not run.
export function missesSuggestionCheck(...args: SuggestionCheck): boolean {
  return suggestionStatus(...args) === 'unavailable';
}

type SuggestionCheck = [
  observation: PolygonObservation | undefined,
  candidates: CandidatePoint[],
  suggested: CandidatePoint | null,
];
function suggestionStatus(...[observation, candidates, suggested]: SuggestionCheck) {
  if (observation?.mode !== 'apply' || !suggested) return undefined;
  const index = candidates.indexOf(suggested);
  return observation.pointChecks.find((check) => check.candidateIndex === index)?.status;
}

export async function createVnPolygon({
  mode = 'off',
  db = null,
}: { mode?: Config['vnPolygon']; db?: Database | null } = {}) {
  let areas: AreaRow[] = [],
    lookup: PointLookup | undefined,
    snapshot: GisSnapshot | null = null;
  if (mode !== 'off' && db) {
    try {
      const found = await readSnapshot(db);
      if (!found) throw new Error('Incompatible GIS data');
      areas = await loadAreas(db);
      lookup = createPointLookup(db, areas);
      snapshot = found;
    } catch {
      /* reported as unavailable */
    }
  }
  const status = (): PolygonStatus => ({
    mode,
    status: mode === 'off' ? 'disabled' : lookup ? 'ready' : 'unavailable',
    version: GIS.version,
    source: GIS_SOURCE,
    snapshot,
  });
  async function observe(
    candidates: CandidatePoint[],
    conversion: Conversion | null | undefined,
    preferred: CandidatePoint | null,
    providerMode: Config['provider'],
  ): Promise<PolygonObservation> {
    const base: PolygonObservation = { ...status(), routingEligible: false, pointChecks: [] };
    if (mode === 'off') return base;
    if (providerMode === 'fixture') return { ...base, status: 'synthetic' };
    if (!lookup) return base;
    if (!candidates.length) return { ...base, status: 'no_candidate' };
    const evidence = await observeCandidates(lookup, candidates, conversion, preferred);
    return {
      ...base,
      ...evidence,
      status: evidence.pointChecks.some((c) => c.status === 'unavailable')
        ? 'unavailable'
        : 'observed',
    };
  }
  // Null when the province is not certain. Rejects with PolygonUnavailableError.
  async function provinceAt(lat: number, lon: number): Promise<string | null> {
    if (mode !== 'apply' || !lookup) return null;
    const { status, provinces } = await lookup(lat, lon);
    if (status === 'unavailable') throw new PolygonUnavailableError();
    return provinces.length === 1 && provinces[0].relation === 'inside' ? provinces[0].name : null;
  }
  function wardBox(code: string): number[] | null {
    if (mode !== 'apply' || !lookup) return null;
    const area = areas.find((row) => row.code === code);
    return area ? [area.min_lon, area.min_lat, area.max_lon, area.max_lat] : null;
  }
  return { status, observe, provinceAt, wardBox };
}
