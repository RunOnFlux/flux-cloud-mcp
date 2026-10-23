// The parts of @runonflux/flux-spec this client uses. flux-spec is plain ESM
// JavaScript with no bundled declarations.

declare module '@runonflux/flux-spec' {
  export class Chain {
    static named(name: string): Chain;
    readonly name: string;
    readonly blockTimes: ReadonlyArray<{ fromHeight: number; seconds: number }>;
    blockSecondsAt(height: number): number;
  }

  export const DEFAULT_LIFETIME_SECONDS: number;
  export const MAX_SUBSCRIPTION_SECONDS: number;

  export const ValidationPurpose: { readonly REGISTRATION: string };

  export interface ValidationEntry {
    path: Array<string | number>;
    code: string;
    message: string;
  }

  export class ValidationError extends Error {
    errors: ValidationEntry[];
    static isValidationError(error: unknown): error is ValidationError;
  }

  export function buildSignaturePayload(
    type: string,
    appEventVersion: number,
    formattedSpec: object,
    timestamp: number,
  ): string;
}

declare module '@runonflux/flux-spec-backend' {
  import type { Chain } from '@runonflux/flux-spec';

  export interface ResourceBound {
    min: number;
    max: number;
    decimals: number;
    step: number | null;
  }

  export interface LegacySpec {
    readonly name: string;
    toCanonical(): Record<string, unknown>;
  }

  export const FluxAppSpecV8: {
    fromSubmission(
      blob: object,
      context: { purpose: string; chain: Chain; height?: number },
    ): LegacySpec;
    deserialize(doc: object, context: { chain: Chain }): LegacySpec;
    termFor(seconds: number, context: { chain: Chain; height: number }): { expire?: number };
  };

  export const AppComponentV8: {
    readonly resourceBounds: Record<'cpu' | 'memory' | 'persistentStorageGb', ResourceBound>;
    isBannedHostPort(port: number): boolean;
  };
}

declare module '@runonflux/flux-spec-policy' {
  import type { Chain } from '@runonflux/flux-spec';
  import type { LegacySpec } from '@runonflux/flux-spec-backend';

  export const PORT_TIER: { readonly STANDARD: 'standard'; readonly PREMIUM: 'premium' };
  export function classifyPort(port: number): 'standard' | 'premium';

  export function legacyDefaultExpire(chain: Chain, height: number): number;

  export interface LegacyRateCard {
    height: number;
    cpu: number;
    ram: number;
    hdd: number;
    minPrice: number;
    port: number;
    scope: number;
    staticip: number;
  }

  export class LegacyPricingEngine {
    constructor(options: {
      chainRates: LegacyRateCard[];
      usdRates?: object;
      marketplaceApps?: Array<{ name: string; multiplier?: number }>;
      fluxUsdRate?: number;
    });
    monthlyPrice(spec: LegacySpec, height: number, rates?: object): number;
    quote(
      spec: LegacySpec,
      context: {
        height: number;
        previous?: { spec: LegacySpec; height: number } | null;
        priceUSD?: number | null;
        free?: boolean;
      },
    ): { usd: number; flux: number; fluxDiscount: number | string };
    registrationFee(spec: LegacySpec, height: number): bigint;
    updateFee(
      spec: LegacySpec,
      previous: LegacySpec,
      height: number,
      previousHeight: number,
    ): bigint;
  }
}
