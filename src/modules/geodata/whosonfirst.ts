import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { contextKey, key } from './geonames.ts';
import { pointRelation, validPoint } from './wof-boundary.ts';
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
  exactMatch: number;
}
interface HierarchyPlace {
  id: number;
  name: string;
  names: string[];
  placetype: string;
}
interface BoundaryRow {
  name: string;
  placetype: string;
  lifecycle: string;
  geometry_source: string | null;
  boundary_id: number | null;
  geometry: string | null;
}

export const WOF_SOURCE = 'https://github.com/whosonfirst-data/whosonfirst-data-admin-vn';
export const WOF_LICENSE = WOF_SOURCE + '/blob/master/LICENSE.md';

export function createWofObserver(path: string, enabled = true) {
  let db: DatabaseSync | null | undefined,
    snapshot: WofStatus['snapshot'] | undefined,
    lookup: StatementSync | undefined,
    boundaryLookup: StatementSync | null | undefined;
  let boundaryRecords = 0;
  if (enabled) {
    try {
      db = new DatabaseSync(path, { readOnly: true });
      snapshot = db.prepare('SELECT date, sha256, revision, records FROM snapshot').get() as
        WofStatus['snapshot'] | undefined;
      if (!snapshot || !snapshot.records) throw new Error('Empty snapshot');
      lookup = db.prepare(`SELECT p.*, max(a.exact = ?) AS exactMatch
        FROM alias a JOIN place p ON p.id = a.place_id WHERE a.folded = ? GROUP BY p.id`);
    } catch {
      db?.close();
      db = null;
      snapshot = null;
    }
    // Older indexes remain usable; boundaries are opt-in and separate from
    // the name/hierarchy observer. Avoid loading geometry for bbox misses.
    if (db) {
      try {
        boundaryRecords = db.prepare('SELECT count(*) AS n FROM boundary').get()!.n as number;
        if (boundaryRecords > 0)
          boundaryLookup = db.prepare(`SELECT p.name, p.placetype, p.lifecycle, p.geometry_source,
          b.place_id AS boundary_id, CASE WHEN
            ? BETWEEN b.min_lon - 0.0000000001 AND b.max_lon + 0.0000000001 AND
            ? BETWEEN b.min_lat - 0.0000000001 AND b.max_lat + 0.0000000001
            THEN b.geometry ELSE NULL END AS geometry
          FROM place p LEFT JOIN boundary b ON b.place_id = p.id WHERE p.id = ?`);
      } catch {
        boundaryRecords = 0;
        boundaryLookup = null;
      }
    }
  }
  function status(): WofStatus {
    return {
      mode: enabled ? 'observe' : 'off',
      status: !enabled ? 'disabled' : db ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null,
      source: WOF_SOURCE,
      license: WOF_LICENSE,
      boundaries: {
        status: !enabled ? 'disabled' : boundaryLookup ? 'ready' : 'unavailable',
        records: boundaryRecords,
      },
    };
  }
  function observe(plan: ObservedPlan): WofObservation {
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
        const rows = lookup!.all(search.exact, search.folded) as unknown as PlaceRow[];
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
  function checkPoint(
    observation: WofObservation | null | undefined,
    lat: number,
    lon: number,
  ): WofPointCheck {
    const observed = Array.isArray(observation?.candidates) ? observation.candidates : [];
    const base: Omit<WofPointCheck, 'status'> = {
      scope: 'contextual_wof_candidates',
      candidates: [],
      observationTruncated: observation?.total! > observed.length || observed.length > 5,
      routingEligible: false,
    };
    if (!enabled) return { ...base, status: 'disabled' };
    if (!boundaryLookup)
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
    for (const candidate of contextual) {
      const { id } = candidate;
      let row: BoundaryRow | undefined,
        relation: PointRelation = 'unavailable';
      try {
        row = boundaryLookup.get(lon, lat, id) as BoundaryRow | undefined;
        if (row?.boundary_id != null)
          relation =
            row.geometry == null ? 'outside' : pointRelation(JSON.parse(row.geometry), lat, lon);
      } catch {
        /* corrupt or unavailable geometry is not a negative match */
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
  return { status, observe, checkPoint, close: () => db?.close() };
}
