/**
 * Flux v8 application specifications.
 *
 * Every rule the network holds a spec to — validation, the canonical form the
 * owner signs, banned and premium ports, term lengths — is flux-spec's. This
 * module turns a caller's partial input into a complete spec and adds advice
 * the network does not enforce.
 */

import {
  Chain,
  MAX_SUBSCRIPTION_SECONDS,
  ValidationError,
  ValidationPurpose,
  buildSignaturePayload,
} from '@runonflux/flux-spec';
import { AppComponentV8, FluxAppSpecV8 } from '@runonflux/flux-spec-backend';
import { PORT_TIER, classifyPort, legacyDefaultExpire } from '@runonflux/flux-spec-policy';

export const SPEC_VERSION = 8;
export const REGISTER_TYPE = 'fluxappregister';
export const UPDATE_TYPE = 'fluxappupdate';
export const MESSAGE_VERSION = 1;

export const MAINNET = Chain.named('main');

/** A height in the chain's current block-time era, which a new registration is judged in. */
export function currentEraHeight(chain: Chain): number {
  return chain.blockTimes.at(-1)!.fromHeight;
}

/** One network month in blocks, in the chain's current era. */
export function blocksPerMonth(chain: Chain = MAINNET): number {
  return legacyDefaultExpire(chain, currentEraHeight(chain));
}

/** The longest term the network sells at once, in blocks, in the chain's current era. */
export function maxExpireBlocks(chain: Chain = MAINNET): number {
  return Math.floor(MAX_SUBSCRIPTION_SECONDS / chain.blockSecondsAt(currentEraHeight(chain)));
}

/** One network month on mainnet, in blocks. */
export const BLOCKS_PER_MONTH = blocksPerMonth();

/** The longest mainnet term, in blocks (12 months). */
export const MAX_EXPIRE_BLOCKS = maxExpireBlocks();

export interface AppComponent {
  name: string;
  description: string;
  repotag: string;
  ports: number[];
  domains: string[];
  environmentParameters: string[];
  commands: string[];
  containerPorts: number[];
  containerData: string;
  cpu: number;
  ram: number;
  hdd: number;
  repoauth: string;
}

export interface AppSpec {
  version: number;
  name: string;
  description: string;
  owner: string;
  compose: AppComponent[];
  instances: number;
  contacts: string[];
  geolocation: string[];
  expire: number;
  nodes: string[];
  staticip: boolean;
  datacenter?: boolean;
  enterprise: string;
}

/**
 * A published (global) specification carries where and when it was accepted.
 * Old apps (version 1-3) have no compose array and may have no expire; use
 * `componentsOf` and `expireOf` rather than the raw fields.
 */
export interface PublishedAppSpec extends Omit<AppSpec, 'compose' | 'expire'> {
  hash: string;
  height: number;
  compose?: AppComponent[] | undefined;
  expire?: number | undefined;
  repotag?: string | undefined;
  ports?: number[] | undefined;
  containerPorts?: number[] | undefined;
  domains?: string[] | undefined;
  environmentParameters?: string[] | undefined;
  commands?: string[] | undefined;
  containerData?: string | undefined;
  cpu?: number | undefined;
  ram?: number | undefined;
  hdd?: number | undefined;
}

/** Components of any spec version, synthesizing one from a legacy single-container spec. */
export function componentsOf(spec: PublishedAppSpec | AppSpec): AppComponent[] {
  if (Array.isArray(spec.compose)) return spec.compose;
  const legacy = spec as PublishedAppSpec;
  return [
    formatComponent({
      name: legacy.name,
      description: legacy.description,
      repotag: legacy.repotag ?? '',
      ports: legacy.ports ?? [],
      domains: legacy.domains ?? [],
      environmentParameters: legacy.environmentParameters ?? [],
      commands: legacy.commands ?? [],
      containerPorts: legacy.containerPorts ?? [],
      containerData: legacy.containerData ?? '',
      cpu: legacy.cpu ?? 0,
      ram: legacy.ram ?? 0,
      hdd: legacy.hdd ?? 0,
    }),
  ];
}

/** A spec's term in blocks; a spec with none (v1-v5) has the default lifetime at the height it registered. */
export function expireOf(spec: PublishedAppSpec | AppSpec, chain: Chain = MAINNET): number {
  if (typeof spec.expire === 'number') return spec.expire;
  const height =
    'height' in spec && typeof spec.height === 'number' ? spec.height : currentEraHeight(chain);
  return legacyDefaultExpire(chain, height);
}

/** A published spec as a complete v8-shaped object, for updates and summaries. */
export function normalizePublished(
  spec: PublishedAppSpec,
): AppSpec & { hash: string; height: number } {
  return {
    ...formatSpecification({ ...spec, compose: componentsOf(spec), expire: expireOf(spec) }),
    hash: spec.hash,
    height: spec.height,
  };
}

export const isPortBanned = (port: number): boolean => AppComponentV8.isBannedHostPort(port);
export const isPortEnterprise = (port: number): boolean => classifyPort(port) === PORT_TIER.PREMIUM;

export function formatComponent(component: ComponentInput): AppComponent {
  return {
    name: String(component.name ?? ''),
    description: String(component.description ?? ''),
    repotag: String(component.repotag ?? ''),
    ports: (component.ports ?? []).map(Number),
    domains: (component.domains ?? []).map(String),
    environmentParameters: (component.environmentParameters ?? []).map(String),
    commands: (component.commands ?? []).map(String),
    containerPorts: (component.containerPorts ?? []).map(Number),
    containerData: String(component.containerData ?? ''),
    cpu: Number(component.cpu),
    ram: Number(component.ram),
    hdd: Number(component.hdd),
    repoauth: String(component.repoauth ?? ''),
  };
}

/** A specification as a caller may hand it in: any field may be missing. */
export type ComponentInput = { [K in keyof AppComponent]?: AppComponent[K] | undefined };
export type SpecInput = { [K in keyof Omit<AppSpec, 'compose'>]?: AppSpec[K] | undefined } & {
  compose?: ComponentInput[] | undefined;
};

export function formatSpecification(spec: SpecInput & { owner: string }): AppSpec {
  const name = String(spec.name ?? '');
  const compose = spec.compose ?? [];
  const formatted: AppSpec = {
    version: Number(spec.version ?? SPEC_VERSION),
    name,
    description: String(spec.description ?? ''),
    owner: String(spec.owner),
    // A single unnamed component takes the app's name, as Flux Cloud does, and
    // an undescribed one is described by its name so the spec stays valid.
    compose: compose.map((c, i) => {
      const componentName = c.name ?? (compose.length === 1 ? name : `${name}${i + 1}`);
      return formatComponent({
        ...c,
        name: componentName,
        description: c.description || `${componentName} component of ${name}`,
      });
    }),
    instances: Number(spec.instances ?? 3),
    contacts: (spec.contacts ?? []).map(String),
    geolocation: (spec.geolocation ?? []).map(String),
    expire: Number(spec.expire ?? BLOCKS_PER_MONTH),
    nodes: (spec.nodes ?? []).map(String),
    staticip: Boolean(spec.staticip),
    enterprise: '',
  };
  // `datacenter` is only emitted when explicitly set; FluxOS drops it otherwise.
  if (spec.datacenter !== undefined) formatted.datacenter = Boolean(spec.datacenter);
  // `enterprise` is always emitted last, empty string for a normal app.
  formatted.enterprise = spec.enterprise ? String(spec.enterprise) : '';
  return formatted;
}

/** A flux-spec validation entry as one line: where, then what. */
function describeEntry(entry: { path: Array<string | number>; message: string }): string {
  return entry.path.length ? `${entry.path.join('.')}: ${entry.message}` : entry.message;
}

/**
 * Everything the network would refuse in this specification as a registration,
 * judged by flux-spec as a node judges it, plus two checks the network does not
 * make but that stop an app installing: an image with no tag, and one host port
 * used by two components.
 */
export function validateSpecification(spec: AppSpec, chain: Chain = MAINNET): string[] {
  const errors: string[] = [];
  try {
    FluxAppSpecV8.fromSubmission(spec, { purpose: ValidationPurpose.REGISTRATION, chain });
  } catch (error) {
    if (!ValidationError.isValidationError(error)) throw error;
    errors.push(...error.errors.map(describeEntry));
  }
  const seenPorts = new Set<number>();
  spec.compose.forEach((c, i) => {
    const at = `component[${i}] ${c.name || ''}`.trim();
    if (c.repotag && !/:[^/]+$/.test(c.repotag) && !c.repotag.includes('@')) {
      errors.push(`${at}: repotag must include an explicit tag, e.g. nginx:1.27`);
    }
    c.ports.forEach((p) => {
      if (seenPorts.has(p)) errors.push(`${at}: port ${p} is used twice in this app`);
      seenPorts.add(p);
    });
  });
  return errors;
}

/**
 * The canonical form of a specification: the exact object a node formats it to
 * and the owner signs. Throws when the network would refuse the spec.
 */
export function canonicalSpec(spec: AppSpec, chain: Chain = MAINNET): AppSpec {
  return FluxAppSpecV8.fromSubmission(spec, {
    purpose: ValidationPurpose.REGISTRATION,
    chain,
  }).toCanonical() as unknown as AppSpec;
}

/**
 * Non-fatal advice. Flux reschedules instances when nodes go away, so state
 * that lives on one node is lost with it unless the mount is replicated.
 */
export function durabilityWarnings(spec: AppSpec): string[] {
  const warnings: string[] = [];
  spec.compose.forEach((component) => {
    const primary = String(component.containerData).split('|')[0] ?? '';
    if (!/^[rgs]+:/.test(primary)) {
      warnings.push(
        `${component.name}: containerData "${primary}" is node-local, so its data is lost when the instance moves. Prefix it with "r:" to replicate across instances, or "g:" for primary/standby.`,
      );
    }
    component.ports.forEach((p) => {
      if (isPortEnterprise(p))
        warnings.push(`${component.name}: port ${p} is an enterprise port and is billed extra.`);
    });
  });
  return warnings;
}

/** The exact byte string that the owner signs. */
export function signablePayload(formatted: AppSpec, timestamp: number, type: string): string {
  return buildSignaturePayload(type, MESSAGE_VERSION, formatted, timestamp);
}

// ---------------------------------------------------------------------------
// Builder from simple inputs
// ---------------------------------------------------------------------------

export interface SimplePort {
  /** Port exposed on the public internet. Picked from 31000-39999 when omitted. */
  port?: number | undefined;
  /** Port the container listens on. */
  containerPort: number;
  /** Custom domain to route to this port, if any. */
  domain?: string | undefined;
}

export interface SimpleComponent {
  name?: string | undefined;
  description?: string | undefined;
  image: string;
  ports?: SimplePort[] | undefined;
  env?: Record<string, string> | string[] | undefined;
  commands?: string[] | undefined;
  /** Path inside the container that should persist. */
  dataPath?: string | undefined;
  /** Replicate the data path across instances (Syncthing). Default true. */
  replicateData?: boolean | undefined;
  cpu: number;
  ram: number;
  hdd: number;
  /** "user:token" for a private registry. */
  repoauth?: string | undefined;
}

export interface SimpleApp {
  name: string;
  description?: string | undefined;
  owner: string;
  components: SimpleComponent[];
  instances?: number | undefined;
  months?: number | undefined;
  expireBlocks?: number | undefined;
  contacts?: string[] | undefined;
  geolocation?: string[] | undefined;
  nodes?: string[] | undefined;
  staticip?: boolean | undefined;
}

function hashPort(seed: string, index: number): number {
  let h = 2166136261;
  for (const ch of `${seed}:${index}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return 31000 + (h % 9000);
}

function envList(env: SimpleComponent['env']): string[] {
  if (!env) return [];
  if (Array.isArray(env)) return env;
  return Object.entries(env).map(([k, v]) => `${k}=${v}`);
}

/** Turn a friendly description of an app into a complete, formatted v8 specification. */
export function buildSpecification(input: SimpleApp): AppSpec {
  const usedPorts = new Set<number>();
  let portIndex = 0;
  const components = input.components.map((c, i) => {
    const name = c.name ?? (input.components.length === 1 ? input.name : `${input.name}${i + 1}`);
    const ports: number[] = [];
    const containerPorts: number[] = [];
    const domains: string[] = [];
    for (const p of c.ports ?? []) {
      let publicPort = p.port;
      if (publicPort === undefined) {
        do {
          publicPort = hashPort(input.name, portIndex);
          portIndex += 1;
        } while (usedPorts.has(publicPort) || isPortBanned(publicPort));
      }
      usedPorts.add(publicPort);
      ports.push(publicPort);
      containerPorts.push(p.containerPort);
      domains.push(p.domain ?? '');
    }
    const dataPath = c.dataPath ?? '/data';
    const replicate = c.replicateData ?? true;
    return formatComponent({
      name,
      description: c.description ?? `${name} component of ${input.name}`,
      repotag: c.image,
      ports,
      domains,
      environmentParameters: envList(c.env),
      commands: c.commands ?? [],
      containerPorts,
      containerData: replicate ? `r:${dataPath}` : dataPath,
      cpu: c.cpu,
      ram: c.ram,
      hdd: c.hdd,
      repoauth: c.repoauth ?? '',
    });
  });

  const expire = input.expireBlocks ?? Math.round((input.months ?? 1) * BLOCKS_PER_MONTH);

  return formatSpecification({
    version: SPEC_VERSION,
    name: input.name,
    description: input.description ?? `${input.name} on Flux Cloud`,
    owner: input.owner,
    compose: components,
    instances: input.instances ?? 3,
    contacts: input.contacts ?? [],
    geolocation: input.geolocation ?? [],
    expire,
    nodes: input.nodes ?? [],
    staticip: input.staticip ?? false,
  });
}
