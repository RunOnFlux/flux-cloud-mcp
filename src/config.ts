/**
 * Runtime configuration, read from the environment the MCP host passes in.
 *
 * Two independent keys are used, exactly as the Flux network models them:
 *
 *   FLUX_ID_PRIVATE_KEY       WIF of the Flux ID (ZelID). It is the app owner:
 *                             it signs registration messages and API sessions.
 *                             It never holds funds.
 *   FLUX_PAYMENT_PRIVATE_KEY  WIF of a Flux transparent address (t1...). It
 *                             holds FLUX and pays deployment fees on-chain.
 *
 * Both are optional: without them every read-only tool still works, and the
 * server can generate a fresh pair for the user.
 *
 * The Flux Cloud API tools (cloud_*) use a third, unrelated credential:
 *
 *   FLUX_CLOUD_API_KEY        A Flux Cloud API key (flx_...) made in the
 *                             console. It acts for the account (or team) that
 *                             made it, within its scopes, and pays from the
 *                             account balance. Read only in stdio mode; the
 *                             hosted server takes it per request instead.
 */

/**
 * Which groups of tools a server registers: fluxos (flux_*, own keys), cloud
 * (cloud_*, Flux Cloud API key) or cloud-read (only the read cloud_* tools).
 */
export type Toolset = 'fluxos' | 'cloud' | 'cloud-read';
export const ALL_TOOLSETS: readonly Toolset[] = ['fluxos', 'cloud'];
const KNOWN_TOOLSETS: readonly Toolset[] = ['fluxos', 'cloud', 'cloud-read'];

export const DEFAULT_CLOUD_API_URL = 'https://api.compute.runonflux.io/v1';

export interface Config {
  ownerWif: string | undefined;
  payerWif: string | undefined;
  /** Load-balanced FluxOS API, fine for reads and price quotes. */
  apiUrl: string;
  /** A specific FluxOS node to use for sessions and registrations, if pinned. */
  nodeUrl: string | undefined;
  explorerUrls: string[];
  statsUrl: string;
  ratesUrl: string;
  /** Deployment address override, only for testing. */
  requestTimeoutMs: number;
  /** Flux Cloud API key (flx_...). Never logged; undefined in hosted mode. */
  cloudApiKey: string | undefined;
  /** Flux Cloud API base URL, ending in /v1. */
  cloudApiUrl: string;
  /**
   * Optional organisation id sent as Flux-Organization. A key always acts for its
   * own organisation; naming another makes the backend refuse with
   * key_organization_mismatch, so this works as a guard against a wrong key.
   */
  cloudOrganization: string | undefined;
  /** Registers cloud_request_withdrawal. Off unless FLUX_CLOUD_ENABLE_WITHDRAWALS=1. */
  cloudWithdrawals: boolean;
  /** Tool groups to register (FLUX_MCP_TOOLSETS, comma separated). Both by default. */
  toolsets: Toolset[];
}

const DEFAULT_EXPLORERS = ['https://explorer.runonflux.io', 'https://flux-explorer.sspwallet.io'];

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function parseToolsets(value: string | undefined): Toolset[] {
  const wanted = optional(value)
    ?.split(',')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  if (!wanted || !wanted.length) return [...ALL_TOOLSETS];
  const known = KNOWN_TOOLSETS.filter((t) => wanted.includes(t));
  return known.length ? known : [...ALL_TOOLSETS];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const explorers = optional(env.FLUX_EXPLORER_URLS)
    ?.split(',')
    .map((url) => url.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return {
    ownerWif: optional(env.FLUX_ID_PRIVATE_KEY),
    payerWif: optional(env.FLUX_PAYMENT_PRIVATE_KEY),
    apiUrl: (optional(env.FLUX_API_URL) ?? 'https://api.runonflux.io').replace(/\/$/, ''),
    nodeUrl: optional(env.FLUX_NODE_URL)?.replace(/\/$/, ''),
    explorerUrls: explorers && explorers.length ? explorers : DEFAULT_EXPLORERS,
    statsUrl: (optional(env.FLUX_STATS_URL) ?? 'https://stats.runonflux.io').replace(/\/$/, ''),
    ratesUrl: (optional(env.FLUX_RATES_URL) ?? 'https://viprates.runonflux.io').replace(/\/$/, ''),
    requestTimeoutMs: Number(optional(env.FLUX_REQUEST_TIMEOUT_MS) ?? 60000),
    cloudApiKey: optional(env.FLUX_CLOUD_API_KEY),
    cloudApiUrl: (optional(env.FLUX_CLOUD_API_URL) ?? DEFAULT_CLOUD_API_URL).replace(/\/+$/, ''),
    cloudOrganization: optional(env.FLUX_CLOUD_ORGANIZATION),
    cloudWithdrawals: /^(1|true|yes)$/i.test(optional(env.FLUX_CLOUD_ENABLE_WITHDRAWALS) ?? ''),
    toolsets: parseToolsets(env.FLUX_MCP_TOOLSETS),
  };
}
