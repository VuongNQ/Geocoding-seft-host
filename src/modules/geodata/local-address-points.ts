import { readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { AddressPoint, LocalPointLookup, SourceStatus } from './types.ts';
import type { Config } from '../shared/index.ts';

type Mode = Config['localPoints'];
interface State {
  mode: Mode;
  status: SourceStatus;
  records: number;
  rejected?: number;
  sha256?: string;
}

// Exact full-address lookup. Keep accents, numbers, slash paths and all admin
// components. The operator is responsible for verifying the source records.
export function pointKey(address: unknown): string {
  return String(address ?? '')
    .normalize('NFC')
    .toLocaleLowerCase('vi')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/\s*,\s*/gu, ',');
}
export function createLocalAddressPoints({
  mode = 'off',
  path,
}: { mode?: Mode; path?: string } = {}) {
  const index = new Map<string, AddressPoint[]>();
  let state: State = { mode, status: 'disabled', records: 0 };
  if (mode === 'observe') {
    try {
      if (!path || statSync(path).size > 100 * 1024 * 1024) throw new Error('invalid_file');
      const raw = readFileSync(path, 'utf8');
      let records = 0,
        rejected = 0;
      for (const line of raw.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
        if (!line.trim()) continue;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          rejected++;
          continue;
        }
        if (!row || typeof row !== 'object' || Array.isArray(row)) {
          rejected++;
          continue;
        }
        const key = typeof row.address === 'string' ? pointKey(row.address) : '';
        if (
          !key ||
          !key.includes(',') ||
          typeof row.source !== 'string' ||
          !row.source.trim() ||
          row.verified !== true ||
          typeof row.lat !== 'number' ||
          typeof row.lon !== 'number' ||
          !Number.isFinite(row.lat) ||
          !Number.isFinite(row.lon) ||
          row.lat < 8 ||
          row.lat > 24 ||
          row.lon < 102 ||
          row.lon > 110
        ) {
          rejected++;
          continue;
        }
        const item: AddressPoint = {
          lat: row.lat,
          lon: row.lon,
          source: row.source,
          verifiedAt: typeof row.verifiedAt === 'string' ? row.verifiedAt : null,
        };
        const list = index.get(key) ?? [];
        if (!list.some((v) => v.lat === item.lat && v.lon === item.lon && v.source === item.source))
          list.push(item);
        index.set(key, list);
        records++;
      }
      state = {
        mode,
        status: 'ready',
        records,
        rejected,
        sha256: createHash('sha256').update(raw).digest('hex'),
      };
    } catch {
      index.clear();
      state = { mode, status: 'unavailable', records: 0 };
    }
  }
  return {
    status: () => ({ ...state }),
    lookup(address: string): LocalPointLookup {
      if (state.status !== 'ready') return { status: state.status, candidates: [] };
      const points = index.get(pointKey(address)) ?? [];
      const distinct = new Set(points.map((p) => p.lat + ',' + p.lon));
      return {
        status: !points.length ? 'no_match' : distinct.size === 1 ? 'exact' : 'ambiguous',
        candidates: points.slice(0, 10),
        total: points.length,
        reviewOnly: true,
        routingEligible: false,
      };
    },
  };
}
