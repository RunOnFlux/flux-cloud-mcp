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
 */

import { Chain } from '@runonflux/flux-spec';
import {
  MAINNET_ENDPOINTS,
  ownerSignerFromWif,
  paymentSignerFromWif,
  type FluxAppsSettings,
  type OwnerSigner,
  type Signers,
} from '@runonflux/flux-apps-sdk';

/** flux-cloud's settings, and the two keys this server signs with. */
export interface Config extends FluxAppsSettings {
  ownerWif: string | undefined;
  payerWif: string | undefined;
}

function optional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const explorers = optional(env.FLUX_EXPLORER_URLS)
    ?.split(',')
    .map((url) => url.trim().replace(/\/$/, ''))
    .filter(Boolean);
  return {
    ownerWif: optional(env.FLUX_ID_PRIVATE_KEY),
    payerWif: optional(env.FLUX_PAYMENT_PRIVATE_KEY),
    apiUrl: (optional(env.FLUX_API_URL) ?? MAINNET_ENDPOINTS.apiUrl).replace(/\/$/, ''),
    nodeUrl: optional(env.FLUX_NODE_URL)?.replace(/\/$/, ''),
    explorerUrls: explorers && explorers.length ? explorers : [...MAINNET_ENDPOINTS.explorerUrls],
    statsUrl: (optional(env.FLUX_STATS_URL) ?? MAINNET_ENDPOINTS.statsUrl).replace(/\/$/, ''),
    ratesUrl: (optional(env.FLUX_RATES_URL) ?? MAINNET_ENDPOINTS.ratesUrl).replace(/\/$/, ''),
    requestTimeoutMs: Number(optional(env.FLUX_REQUEST_TIMEOUT_MS) ?? 60000),
    chain: Chain.named(optional(env.FLUX_CHAIN) ?? 'main'),
  };
}

const owners = new Map<string, OwnerSigner>();

/** The signer for a Flux ID key, one per key, so its FluxOS session is reused. */
export function ownerSigner(wif: string): OwnerSigner {
  const held = owners.get(wif);
  if (held) return held;
  const signer = ownerSignerFromWif(wif);
  owners.set(wif, signer);
  return signer;
}

/** The owner and payment signers for the configured keys. */
export function signersFromConfig(config: Config): Signers {
  if (!config.ownerWif) {
    throw new Error(
      'FLUX_ID_PRIVATE_KEY is not configured. Run flux_generate_keys, or set it to the WIF of your Flux ID.',
    );
  }
  if (!config.payerWif) {
    throw new Error(
      'FLUX_PAYMENT_PRIVATE_KEY is not configured. Run flux_generate_keys, or set it to the WIF of a funded Flux address.',
    );
  }
  return {
    owner: ownerSigner(config.ownerWif),
    payer: paymentSignerFromWif(config.payerWif, config.chain),
  };
}
