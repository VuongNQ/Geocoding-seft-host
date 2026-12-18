import { DatabaseSync } from 'node:sqlite';
import { key } from './geonames.mjs';

export const WOF_SOURCE = 'https://github.com/whosonfirst-data/whosonfirst-data-admin-vn';
export const WOF_LICENSE = WOF_SOURCE + '/blob/master/LICENSE.md';

function contextKey(name) {
  const folded = key(name).folded;
  return ['ho chi minh city', 'ho chi minh city (hcmc)', 'hcm', 'tphcm', 'tp hcm'].includes(folded)
    ? 'ho chi minh' : folded;
}

export function createWofObserver(path, enabled = true) {
  let db, snapshot, lookup;
  if (enabled) {
    try {
      db = new DatabaseSync(path, { readOnly: true });
      snapshot = db.prepare('SELECT date, sha256, revision, records FROM snapshot').get();
      if (!snapshot || !snapshot.records) throw new Error('Empty snapshot');
      lookup = db.prepare(`SELECT p.*, max(a.exact = ?) AS exactMatch
        FROM alias a JOIN place p ON p.id = a.place_id WHERE a.folded = ? GROUP BY p.id`);
    } catch {
      db?.close(); db = null; snapshot = null;
    }
  }
  function status() {
    return { mode: enabled ? 'observe' : 'off', status: !enabled ? 'disabled' : db ? 'ready' : 'unavailable',
      snapshot: snapshot ?? null, source: WOF_SOURCE, license: WOF_LICENSE };
  }
  function observe(plan) {
    const base = { ...status(), candidates: [], total: 0 };
    if (base.status !== 'ready') return base;
    const empty = { ...base, status: 'no_match' };
    try {
      const parts = plan.normalized.split(', ').filter(Boolean);
      for (const [index, term] of parts.entries()) {
        const search = key(term);
        const rows = lookup.all(search.exact, search.folded);
        if (!rows.length) continue;
        // Do not combine parents from incompatible WOF alternative hierarchies.
        // Compare original and mapped administrative chains separately.
        const contexts = [parts.slice(index + 1)];
        if (plan.areas) contexts.push(plan.areas.current);
        const expected = contexts.map(chain => new Set(chain.map(contextKey)));
        const candidates = rows.map(row => {
          const hierarchies = JSON.parse(row.hierarchies);
          let parents = [], matchedParents = [];
          for (const hierarchy of hierarchies) {
            const names = hierarchy.map(p => p.name);
            for (const context of expected) {
              const matched = hierarchy.filter(p => p.names.some(n => context.has(contextKey(n)))).map(p => p.name);
              if (matched.length > matchedParents.length || (!parents.length && names.length)) {
                parents = names; matchedParents = matched;
              }
            }
          }
          return { id: row.id, name: row.name, placetype: row.placetype, lifecycle: row.lifecycle,
            parents, matchedParents, hierarchies: hierarchies.map(chain => chain.map(({id, name, placetype}) => ({id, name, placetype}))),
            nameMatch: row.exactMatch ? 'name_or_alias' : 'accent_folded',
            lat: row.lat, lon: row.lon, coordinateKind: row.coordinate_kind,
            geometrySource: row.geometry_source, routingEligible: false };
        });
        const lifecycleRank = { current: 2, unknown: 1, historical: 0 };
        candidates.sort((a,b) => b.matchedParents.length - a.matchedParents.length
          || lifecycleRank[b.lifecycle] - lifecycleRank[a.lifecycle]
          || Number(b.nameMatch === 'name_or_alias') - Number(a.nameMatch === 'name_or_alias') || a.id - b.id);
        return { ...empty, status: rows.length > 1 ? 'ambiguous' : 'found', term,
          parentFallback: index > 0, total: rows.length, candidates: candidates.slice(0,5) };
      }
      return empty;
    } catch {
      return { ...empty, status: 'unavailable' };
    }
  }
  return { status, observe, close: () => db?.close() };
}
