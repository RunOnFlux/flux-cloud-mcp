/**
 * Reading the caller's Flux Cloud credentials from a hosted MCP request. Kept
 * apart from http.ts (which starts listening when loaded) so tests can use it.
 */

import type { IncomingMessage } from 'node:http';
import { looksLikeApiKey } from './client.js';

export function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return (Array.isArray(value) ? value[0] : value)?.trim() || undefined;
}

/** The caller's Flux Cloud API key: a flx_ bearer token, or X-Flux-Cloud-Api-Key. */
export function cloudKeyFrom(req: IncomingMessage): string | undefined {
  const explicit = header(req, 'x-flux-cloud-api-key');
  if (looksLikeApiKey(explicit)) return explicit;
  const auth = header(req, 'authorization');
  const bearer = auth && /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
  // Other bearer tokens (an MCP host's own auth) are not ours to use.
  return looksLikeApiKey(bearer || undefined) ? (bearer as string) : undefined;
}
