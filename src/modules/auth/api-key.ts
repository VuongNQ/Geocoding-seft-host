import { createHash, timingSafeEqual } from 'node:crypto';

const MIN_LENGTH = 24;
const hash = (value: string): Buffer => createHash('sha256').update(value).digest();

// Optional shared key for the address endpoints, sent as X-API-Key. The
// Authorization header is already used by the operator confirmation token.
export function createApiKey(key = '') {
  // Refuse to start rather than run open with a key the operator believes is set.
  if (key && key.length < MIN_LENGTH)
    throw new Error('GEOCODE_API_KEY must have at least ' + MIN_LENGTH + ' characters');
  const expected = key ? hash(key) : null;
  return {
    required: Boolean(expected),
    authorized: (header: unknown): boolean =>
      !expected || (typeof header === 'string' && timingSafeEqual(hash(header), expected)),
  };
}

export const apiKeyHeader = (key = process.env.GEOCODE_API_KEY): Record<string, string> =>
  key ? { 'X-API-Key': key } : {};
