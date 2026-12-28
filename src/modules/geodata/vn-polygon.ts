import { DatabaseSync } from 'node:sqlite';
import { prepareBoundary, preparedPointRelation, validPoint } from './wof-boundary.ts';
import type { Conversion } from '../administrative/index.ts';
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
  id: number;
  code: string;
  name: string;
  province_code: string;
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
export const GIS_DB = 'data/vn-boundaries.sqlite';

export function readSnapshot(db: DatabaseSync): GisSnapshot | null {
  const meta = db
    .prepare('SELECT version,revision,date,sha256,provinces,wards FROM snapshot')
    .get();
  if (!meta || !Object.entries(GIS).every(([key, value]) => meta[key] === value)) return null;
  const counts = db
    .prepare(
      `SELECT sum(length(code)=2) provinces, sum(length(code)=5) wards,
    count(*) records FROM area JOIN bbox ON area.id=bbox.id`,
    )
    .get()!;
  if (
    counts.provinces !== GIS.provinces ||
    counts.wards !== GIS.wards ||
    counts.records !== GIS.provinces + GIS.wards
  )
    return null;
  return meta as unknown as GisSnapshot;
}

// R-tree only narrows the search. Query every candidate box nationwide, even
// outside the expected province, so overlapping or inconsistent shapes surface.
export function createPointLookup(db: DatabaseSync): PointLookup {
  const query = db.prepare(`SELECT a.id, a.code, a.name, a.province_code
    FROM bbox b CROSS JOIN area a ON a.id=b.id
    WHERE b.min_lon<=? AND b.max_lon>=? AND b.min_lat<=? AND b.max_lat>=?
    ORDER BY a.code`);
  const fetchShape = db.prepare('SELECT geometry FROM area WHERE id=?');
  // Bound memory by vertex count, not by the number of administrative units.
  const shapes = new Map<number, PreparedBoundary>();
  let positions = 0;
  function getShape(id: number): PreparedBoundary | null {
    if (shapes.has(id)) {
      const hit = shapes.get(id)!;
      shapes.delete(id);
      shapes.set(id, hit);
      return hit;
    }
    const shape = prepareBoundary(JSON.parse(fetchShape.get(id)!.geometry as string));
    if (!shape) return null;
    shapes.set(id, shape);
    positions += shape.positions;
    while (positions > 150_000) {
      const oldest = shapes.keys().next().value!;
      positions -= shapes.get(oldest)!.positions;
      shapes.delete(oldest);
    }
    return shape;
  }
  return (lat, lon) => {
    const wards: PointArea['wards'] = [],
      provinces: GisArea[] = [];
    if (!validPoint(lat, lon)) return { status: 'invalid_coordinate', wards, provinces };
    try {
      for (const row of query.iterate(lon, lon, lat, lat) as unknown as Iterable<AreaRow>) {
        const relation = preparedPointRelation(getShape(row.id), lat, lon);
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

export function observeCandidates(
  lookup: PointLookup,
  candidates: CandidatePoint[],
  conversion: Conversion | null | undefined,
  preferred: CandidatePoint | null,
): PolygonEvidence {
  const expected = expectedArea(conversion);
  const indexes = candidates.slice(0, 3).map((_, i) => i);
  // The scoring engine can select a more precise result outside the first three.
  const selected = candidates.indexOf(preferred!);
  if (selected >= 3) indexes[2] = selected;
  const pointChecks = indexes.map((index) => {
    const { lat, lon, osmType, osmId } = candidates[index];
    const area = lookup(lat, lon);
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
    return {
      candidateIndex: index,
      candidateRef: { lat, lon, osmType, osmId },
      status,
      spatialStatus: area.status,
      wards: area.wards,
      provinces: area.provinces,
    };
  });
  return { expected, pointChecks, truncated: candidates.length > indexes.length };
}

// Only a definite mismatch counts. Overlaps, borders, missing coverage and an
// unresolved expected ward say nothing about the candidate.
export function contradictsSuggestion(
  observation: PolygonObservation | undefined,
  candidates: CandidatePoint[],
  suggested: CandidatePoint | null,
): boolean {
  if (observation?.mode !== 'apply' || !suggested) return false;
  const index = candidates.indexOf(suggested);
  return observation.pointChecks.some(
    (check) => check.candidateIndex === index && check.status === 'mismatch',
  );
}

export function createVnPolygon({
  mode = 'off',
  path = GIS_DB,
}: { mode?: Config['vnPolygon']; path?: string } = {}) {
  let db: DatabaseSync | null | undefined,
    lookup: PointLookup | undefined,
    snapshot: GisSnapshot | null = null;
  if (mode !== 'off') {
    try {
      db = new DatabaseSync(path, { readOnly: true });
      snapshot = readSnapshot(db);
      if (!snapshot) throw new Error('Incompatible GIS index');
      lookup = createPointLookup(db);
    } catch {
      db?.close();
      db = null;
      snapshot = null;
    }
  }
  const status = (): PolygonStatus => ({
    mode,
    status: mode === 'off' ? 'disabled' : lookup ? 'ready' : 'unavailable',
    version: GIS.version,
    source: GIS_SOURCE,
    snapshot,
  });
  function observe(
    candidates: CandidatePoint[],
    conversion: Conversion | null | undefined,
    preferred: CandidatePoint | null,
    providerMode: Config['provider'],
  ): PolygonObservation {
    const base: PolygonObservation = { ...status(), routingEligible: false, pointChecks: [] };
    if (mode === 'off') return base;
    if (providerMode === 'fixture') return { ...base, status: 'synthetic' };
    if (!lookup) return base;
    if (!candidates.length) return { ...base, status: 'no_candidate' };
    const evidence = observeCandidates(lookup, candidates, conversion, preferred);
    return {
      ...base,
      ...evidence,
      status: evidence.pointChecks.some((c) => c.status === 'unavailable')
        ? 'unavailable'
        : 'observed',
    };
  }
  function provinceAt(lat: number, lon: number): string | null {
    if (mode !== 'apply' || !lookup) return null;
    const { provinces } = lookup(lat, lon);
    return provinces.length === 1 && provinces[0].relation === 'inside' ? provinces[0].name : null;
  }
  function wardBox(code: string): number[] | null {
    if (mode !== 'apply' || !db || !lookup) return null;
    const box = db
      .prepare(
        `SELECT min_lon, min_lat, max_lon, max_lat
        FROM area JOIN bbox ON area.id=bbox.id WHERE code=?`,
      )
      .get(code);
    return box ? (Object.values(box) as number[]) : null;
  }
  return { status, observe, provinceAt, wardBox, close: () => db?.close() };
}
