import { NominatimError } from '../geocoding/index.mjs';

const MAX_BODY_BYTES = 8192;
const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  // form-action does not fall back to default-src.
  'Content-Security-Policy':
    "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export function setSecurityHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
}

export function send(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

export function sendBusy(response) {
  response.setHeader('Retry-After', '2');
  send(response, 429, { error: 'busy' });
}

export function sendFailure(response, error, extra = {}) {
  if (!(error instanceof NominatimError)) {
    return send(response, 500, { ...extra, error: 'internal_error' });
  }
  const disabled = error.details.reason === 'geocoder_disabled';
  return send(response, 503, {
    ...extra,
    error: disabled ? 'geocoder_disabled' : 'geocoder_unavailable',
    ...error.details,
  });
}

// Returns {data}, or {status, error} when the body cannot be used.
export async function readJson(request) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) {
      request.resume();
      return { status: 413, error: 'request_too_large' };
    }
    chunks.push(chunk);
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { status: 400, error: 'invalid_json' };
  }
}

// Concurrent callers share one call, and its outcome (also a failure) is reused for ttlMs.
export function shareFor(ttlMs, load, now = Date.now) {
  let pending = null;
  let expiresAt = 0;
  return () => {
    if (!pending || now() >= expiresAt) {
      expiresAt = Infinity;
      pending = load();
      const settled = () => {
        expiresAt = now() + ttlMs;
      };
      pending.then(settled, settled);
    }
    return pending;
  };
}
