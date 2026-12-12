/**
 * Secrets never leave this process in clear: not in logs, not in tool output,
 * not in error messages. Flux Cloud API keys are `flx_<32 hex>_<secret>`;
 * anything that starts with `flx_` is treated as one, whatever follows, and
 * bearer tokens in quoted headers are cut as well.
 */

const API_KEY = /flx_[A-Za-z0-9_-]+/g;
const BEARER = /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi;

/** The text with every Flux Cloud API key and bearer token replaced. */
export function redact(text: string): string {
  return text.replace(API_KEY, 'flx_[redacted]').replace(BEARER, '$1[redacted]');
}

/** Redacts one known secret too, for keys that do not look like flx_ keys. */
export function redactWith(text: string, secret: string | undefined): string {
  let out = redact(text);
  if (secret && secret.length >= 8) out = out.split(secret).join('[redacted]');
  return out;
}

/** A short, safe label for a key: its id part only, never the secret. */
export function keyLabel(key: string | undefined): string {
  if (!key) return 'none';
  const m = /^flx_([0-9a-f]{8})[0-9a-f]{24}_/.exec(key);
  return m ? `flx_${m[1]}...` : 'flx_[unrecognised format]';
}
