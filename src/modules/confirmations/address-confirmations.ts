import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { inputKey } from '../address/index.ts';
import type { Candidate } from '../geocoding/index.ts';
import type { Config } from '../shared/index.ts';

type ConfirmedCandidate = Pick<
  Candidate,
  | 'label'
  | 'lat'
  | 'lon'
  | 'matchLevel'
  | 'precision'
  | 'osmType'
  | 'osmId'
  | 'administrativeMatch'
  | 'provider'
  | 'placeId'
> & { confidenceScore: number | null };

interface ConfirmedAddress extends ConfirmedCandidate {
  source: 'operator_confirmation';
  confirmedAt: string;
  reviewOnly: true;
  routingEligible: false;
}

type State = 'disabled' | 'missing_token' | 'ready' | 'unavailable' | 'synthetic_disabled';
type Lookup =
  | { status: State | 'no_match'; confirmedAddress?: undefined }
  | { status: 'found'; confirmedAddress: ConfirmedAddress };

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');
const addressKey = (address: string): string => hash(inputKey(address));
const equal = (a: string, b: string): boolean =>
  timingSafeEqual(Buffer.from(hash(a), 'hex'), Buffer.from(hash(b), 'hex'));
const validCandidate = (c: Partial<Candidate> | null | undefined): boolean =>
  Boolean(
    c &&
    typeof c.label === 'string' &&
    c.label.length <= 1000 &&
    c.administrativeMatch !== false &&
    Number.isFinite(c.lat) &&
    Number.isFinite(c.lon) &&
    Math.abs(c.lat!) <= 90 &&
    Math.abs(c.lon!) <= 180 &&
    typeof c.matchLevel === 'string' &&
    typeof c.precision === 'string',
  );
const receiptLifetimeMs = 20 * 60 * 1000;

// Selection is operator feedback, not proof of rooftop accuracy. Persist the
// full input-address digest, never propagate a choice to a similar address.
export function createAddressConfirmations({
  mode = 'off',
  providerMode = 'fixture',
  token = '',
  path,
  now = Date.now,
}: {
  mode?: Config['addressConfirmation'];
  providerMode?: Config['provider'];
  token?: string;
  path?: string;
  now?: () => number;
} = {}) {
  let db: DatabaseSync | null | undefined,
    select: StatementSync | undefined,
    upsert: StatementSync | undefined;
  let state: State = 'disabled';
  if (mode === 'apply' && ['nominatim', 'off'].includes(providerMode)) {
    if (typeof token !== 'string' || token.length < 24) state = 'missing_token';
    else {
      try {
        mkdirSync(dirname(path!), { recursive: true, mode: 0o700 });
        db = new DatabaseSync(path!);
        if (path !== ':memory:') chmodSync(path!, 0o600);
        db.exec(
          'PRAGMA busy_timeout=2500; CREATE TABLE IF NOT EXISTS confirmation (address_key TEXT PRIMARY KEY, record TEXT NOT NULL)',
        );
        select = db.prepare('SELECT record FROM confirmation WHERE address_key=?');
        upsert = db.prepare(
          'INSERT INTO confirmation(address_key,record) VALUES (?,?) ON CONFLICT(address_key) DO UPDATE SET record=excluded.record',
        );
        state = 'ready';
      } catch {
        db?.close();
        db = null;
        state = 'unavailable';
      }
    }
  } else if (mode === 'apply' && providerMode === 'fixture') state = 'synthetic_disabled';

  const mac = (payload: string): string =>
    createHmac('sha256', token)
      .update('drs-confirmation-v1:' + payload)
      .digest('base64url');
  function receipt(address: string, c: Candidate): string | null {
    if (state !== 'ready' || !validCandidate(c)) return null;
    const candidate: ConfirmedCandidate = {
      label: c.label,
      lat: c.lat,
      lon: c.lon,
      matchLevel: c.matchLevel,
      precision: c.precision,
      osmType: c.osmType ?? null,
      osmId: c.osmId ?? null,
      administrativeMatch: c.administrativeMatch ?? null,
      confidenceScore: c.confidenceScore ?? null,
      ...(c.provider && { provider: c.provider, placeId: c.placeId }),
    };
    const payload = Buffer.from(
      JSON.stringify({ key: addressKey(address), expiresAt: now() + receiptLifetimeMs, candidate }),
    ).toString('base64url');
    return payload + '.' + mac(payload);
  }
  function verify(address: string, value: unknown): ConfirmedCandidate | null {
    if (state !== 'ready' || typeof value !== 'string' || value.length > 7500) return null;
    const parts = value.split('.');
    if (parts.length !== 2 || !equal(mac(parts[0]), parts[1])) return null;
    try {
      const data = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      if (
        data.key !== addressKey(address) ||
        !Number.isFinite(data.expiresAt) ||
        data.expiresAt <= now() ||
        !validCandidate(data.candidate)
      )
        return null;
      return data.candidate;
    } catch {
      return null;
    }
  }
  function lookup(address: string): Lookup {
    if (state !== 'ready') return { status: state };
    const row = select!.get(addressKey(address));
    return row
      ? { status: 'found', confirmedAddress: JSON.parse(row.record as string) }
      : { status: 'no_match' };
  }
  return {
    status: () => ({ mode, status: state, receiptLifetimeSeconds: receiptLifetimeMs / 1000 }),
    authorized: (header: unknown): boolean =>
      state === 'ready' &&
      typeof header === 'string' &&
      header.startsWith('Bearer ') &&
      equal(header.slice(7), token),
    issue(address: string, candidate: Candidate): string | null {
      return receipt(address, candidate);
    },
    lookup,
    confirm(
      address: string,
      value: unknown,
    ): { status: 'invalid_receipt' } | { status: 'saved'; confirmedAddress: ConfirmedAddress } {
      const candidate = verify(address, value);
      if (!candidate) return { status: 'invalid_receipt' };
      const record: ConfirmedAddress = {
        ...candidate,
        source: 'operator_confirmation',
        confirmedAt: new Date(now()).toISOString(),
        reviewOnly: true,
        routingEligible: false,
      };
      upsert!.run(addressKey(address), JSON.stringify(record));
      return { status: 'saved', confirmedAddress: record };
    },
    close() {
      db?.close();
    },
  };
}
