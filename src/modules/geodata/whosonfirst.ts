import { contextKey, key } from './geonames.ts';
import { pointRelation, validPoint } from './wof-boundary.ts';
import type { Database } from '../database/index.ts';
import type {
  ObservedPlan,
  PointRelation,
  WofCandidate,
  WofObservation,
  WofPointCheck,
  WofStatus,
} from './types.ts';

interface PlaceRow {
  id: number;
  name: string;
  placetype: string;
  lifecycle: string;
  // JSON, see HierarchyPlace.
  hierarchies: string;
  lat: number | null;
  lon: number | null;
  coordinate_kind: string | null;
  geometry_source: string | null;
  exactMatch: boolean;
}
interface HierarchyPlace {
  id: number;
  name: string;
  names: string[];
  placetype: string;
}
interface BoundaryRow {
  id: number;
  name: string;
  placetype: string;
  lifecycle: string;
  geometry_source: string | null;
  has_boundary: boolean;
  geometry: string | null;
}

export const WOF_SOURCE = 'https://github.com/whosonfirst-data/whosonfirst-data-admin-vn';
export const WOF_LICENSE = WOF_SOURCE + '/blob/master/LICENSE.md';

export async function createWofObserver(db: Database | null, enabled = true) {
  let snapshot: WofStatus['snapshot'] | undefined;
  let boundaryRecords = 0;
  if (enabled && db) {
    try {
      const [found] = await db.query<NonNullable<WofStatus['snapshot']>>(
        'SELECT date, sha256, revision, records FROM wof.snapshot',
      );
      // Boundaries are opt-in: without them the table is empty.
      const [{ n }] = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM wof.boundary');
      if (found?.records) {
        snapshot = found;
        boundaryRecords = n;
      }
    } catch {
      /* reported as unavailable */
    }
  }
  const lookup = (exact: string, folded: string) =>
    db!.query<PlaceRow>(
      `SELECT p.id::float8 AS id, p.name, p.placetype, p.lifecycle, p.hierarchies, p.lat, p.lon,
        p.coordinate_kind, p.geometry_source, bool_or(a.exact = $1) AS "exactMatch"
      FROM wof.alias a JOIN wof.place p ON p.id = a.place_id
      WHERE a.folded = $2 GROUP BY p.id`,
      [exact, folded],
    );
  // Leaves out the geometry when the point is outside its box.
  const boundaryLookup = (lon: number, lat: number, ids: number[]) =>
    db!.query<BoundaryRow>(
      `SELECT p.id::float8 AS id, p.name, p.placetype, p.lifecycle, p.geometry_source,
        b.place_id IS NOT NULL AS has_boundary,
        CASE WHEN $1::float8 BETWEEN b.min_lon - 1e-10 AND b.max_lon + 1e-10
          AND $2::float8 BETWEEN b.min_lat - 1e-10 AND b.max_lat + 1e-10
          THEN b.geometry END AS geometry
      FROM wof.place p LEFT JOIN wof.boundary b ON b.place_id = p.id
      WHERE p.id = ANY($3::bigint[])`,
      [lon, lat, ids],
    );
  function status(): WofStatus {
    return {
      mode: enabled ? 'observe' : 'off',
      status: !enabled ? 'disabled' : snapshot ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null,
      source: WOF_SOURCE,
      license: WOF_LICENSE,
      boundaries: {
        status: !enabled ? 'disabled' : boundaryRecords ? 'ready' : 'unavailable',
        records: boundaryRecords,
      },
    };
  }
  async function observe(plan: ObservedPlan): Promise<WofObservation> {
    const base = { ...status(), candidates: [], total: 0 };
    if (base.status !== 'ready') return base;
    const empty: WofObservation = { ...base, status: 'no_match' };
    try {
      const parts = plan.parts ?? plan.normalized.split(', ').filter(Boolean);
      for (const [index, term] of parts.entries()) {
        // WOF indexes places, not house/street details. Keep embedded hamlets.
        if (
          plan.parsed?.detailIndexes?.includes(index) &&
          !plan.parsed.localities?.some((l) => l.index === index)
        )
          continue;
        const search = key(term);
        const rows = await lookup(search.exact, search.folded);
        if (!rows.length) continue;
        // Do not combine parents from incompatible WOF alternative hierarchies.
        // Compare original and mapped administrative chains separately.
        const contexts = [parts.slice(index + 1)];
        if (plan.areas) contexts.push(plan.areas.current);
        const expected = contexts.map((chain) => new Set(chain.map(contextKey)));
        const candidates = rows.map((row): WofCandidate => {
          const hierarchies: HierarchyPlace[][] = JSON.parse(row.hierarchies);
          let parents: string[] = [],
            matchedParents: string[] = [];
          for (const hierarchy of hierarchies) {
            const names = hierarchy.map((p) => p.name);
            for (const context of expected) {
              const matched = hierarchy
                .filter((p) => p.names.some((n) => context.has(contextKey(n))))
                .map((p) => p.name);
              if (matched.length > matchedParents.length || (!parents.length && names.length)) {
                parents = names;
                matchedParents = matched;
              }
            }
          }
          return {
            id: row.id,
            name: row.name,
            placetype: row.placetype,
            lifecycle: row.lifecycle,
            parents,
            matchedParents,
            hierarchies: hierarchies.map((chain) =>
              chain.map(({ id, name, placetype }) => ({ id, name, placetype })),
            ),
            nameMatch: row.exactMatch ? 'name_or_alias' : 'accent_folded',
            lat: row.lat,
            lon: row.lon,
            coordinateKind: row.coordinate_kind,
            geometrySource: row.geometry_source,
            routingEligible: false,
          };
        });
        const lifecycleRank: Record<string, number> = { current: 2, unknown: 1, historical: 0 };
        candidates.sort(
          (a, b) =>
            b.matchedParents.length - a.matchedParents.length ||
            lifecycleRank[b.lifecycle] - lifecycleRank[a.lifecycle] ||
            Number(b.nameMatch === 'name_or_alias') - Number(a.nameMatch === 'name_or_alias') ||
            a.id - b.id,
        );
        return {
          ...empty,
          status: rows.length > 1 ? 'ambiguous' : 'found',
          term,
          parentFallback: index > 0,
          total: rows.length,
          candidates: candidates.slice(0, 5),
        };
      }
      return empty;
    } catch {
      return { ...empty, status: 'unavailable' };
    }
  }
  /**
   * Compare an existing candidate coordinate against the stored source
   * shapes of only context-matched WOF candidates. This is independent
   * evidence, not proof of Vietnam's current official administrative area;
   * never promote a WOF centroid or containment result to a routing point.
   */
  async function checkPoint(
    observation: WofObservation | null | undefined,
    lat: number,
    lon: number,
  ): Promise<WofPointCheck> {
    const observed = Array.isArray(observation?.candidates) ? observation.candidates : [];
    const base: Omit<WofPointCheck, 'status'> = {
      scope: 'contextual_wof_candidates',
      candidates: [],
      observationTruncated: observation?.total! > observed.length || observed.length > 5,
      routingEligible: false,
    };
    if (!enabled) return { ...base, status: 'disabled' };
    if (!boundaryRecords)
      return { ...base, status: 'unavailable', reason: 'boundary_index_unavailable' };
    if (!validPoint(lat, lon))
      return { ...base, status: 'unavailable', reason: 'invalid_coordinate' };
    if (
      !observation ||
      !['found', 'ambiguous'].includes(observation.status) ||
      observation.snapshot?.sha256 !== snapshot!.sha256
    )
      return { ...base, status: 'no_context' };
    const seen = new Set<number>();
    const contextual = observed.slice(0, 5).filter((c) => {
      if (
        !Number.isSafeInteger(c?.id) ||
        c.id <= 0 ||
        seen.has(c.id) ||
        !Array.isArray(c.matchedParents) ||
        !c.matchedParents.length
      )
        return false;
      seen.add(c.id);
      return true;
    });
    if (!contextual.length) return { ...base, status: 'no_context' };
    let rows: BoundaryRow[] = [];
    try {
      rows = await boundaryLookup(
        lon,
        lat,
        contextual.map((c) => c.id),
      );
    } catch {
      /* every relation stays unavailable */
    }
    for (const candidate of contextual) {
      const { id } = candidate;
      const row = rows.find((r) => r.id === id);
      let relation: PointRelation = 'unavailable';
      try {
        if (row?.has_boundary)
          relation =
            row.geometry == null ? 'outside' : pointRelation(JSON.parse(row.geometry), lat, lon);
      } catch {
        /* corrupt geometry is not a negative match */
      }
      base.candidates.push({
        id,
        name: row?.name ?? candidate.name,
        placetype: row?.placetype ?? candidate.placetype,
        lifecycle: row?.lifecycle ?? candidate.lifecycle,
        relation,
        geometrySource: row?.geometry_source ?? candidate.geometrySource ?? null,
      });
    }
    const known = base.candidates.filter((c) => c.relation !== 'unavailable');
    const intersects = known.filter((c) => c.relation === 'inside' || c.relation === 'boundary');
    const status = !known.length
      ? 'no_geometry'
      : intersects.length > 1
        ? 'ambiguous'
        : known.length !== base.candidates.length
          ? 'partial'
          : intersects.length === 1
            ? intersects[0].relation
            : 'outside';
    return { ...base, status };
  }
  return { status, observe, checkPoint };
}
