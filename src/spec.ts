/**
 * Flux application specifications.
 *
 * Every rule the network holds a spec to — validation, the canonical form the
 * owner signs, banned and premium ports, term lengths — is flux-spec's, reached
 * through the class for a document's own version. This module turns a caller's
 * partial input into a complete v8 spec, reads published specs of any version
 * through their registration, and adds advice the network does not enforce.
 */

import {
  Chain,
  DEFAULT_LIFETIME_SECONDS,
  FluxAppSpecBase,
  ValidationError,
  ValidationPurpose,
  buildSignaturePayload,
  type AppSpecClass,
  type AppComponent as DomainComponent,
  type AppSpec as DomainSpec,
} from '@runonflux/flux-spec';
import { RegisteredSpec } from '@runonflux/flux-spec-backend';
import { PORT_TIER, classifyPort } from '@runonflux/flux-spec-policy';

export const SPEC_VERSION = 8;
export const REGISTER_TYPE = 'fluxappregister';
export const UPDATE_TYPE = 'fluxappupdate';
export const MESSAGE_VERSION = 1;

export const MAINNET = Chain.named('main');

/** A block: its height and its `time`, the clock v9 terms are measured against. */
export interface ChainTip {
  height: number;
  time: number;
}

/** The chain and the height a new term starts at. */
export interface TermStart {
  chain: Chain;
  height: number;
}

/** The term, in blocks, that lasts `months` network months from `start`. */
export function expireForMonths(months: number, start: TermStart): number {
  return Math.round(start.chain.blocksFor(months * DEFAULT_LIFETIME_SECONDS, start.height));
}

/** The spec class for a document's own version. */
export function versionClass(version: number): AppSpecClass {
  const VersionClass = FluxAppSpecBase.getVersionClass(version);
  if (!VersionClass) throw new Error(`flux-spec has no class for spec version ${version}`);
  return VersionClass;
}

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

/** A specification as a node serves it: any version's fields, and where and when it was accepted. */
export interface PublishedAppSpec {
  name: string;
  owner: string;
  version: number;
  instances: number;
  hash: string;
  height: number;
  enterprise?: string;
  [field: string]: unknown;
}

/** A published specification as the network registered it. A store's `_id` is not part of the record. */
export function registeredSpec(doc: PublishedAppSpec, chain: Chain): RegisteredSpec {
  const record: Record<string, unknown> = { ...doc };
  delete record._id;
  return RegisteredSpec.deserialize(record, { chain });
}

/** A private v8 app's sealed payload, as its owner reads it from a node. */
export interface PrivateContent {
  compose: AppComponent[];
  contacts: string[];
}

/**
 * A private v8 app's cleartext spec: its published metadata with the payload in
 * place of the sealed blob, judged at the height it was registered.
 */
export function openedSpec(
  doc: PublishedAppSpec,
  content: PrivateContent,
  chain: Chain,
): DomainSpec {
  return versionClass(doc.version).deserialize(
    { ...doc, compose: content.compose, contacts: content.contacts, enterprise: '' },
    { chain, height: doc.height },
  );
}

/** A spec's components; none for a sealed spec. */
export function componentList(spec: DomainSpec): DomainComponent[] {
  return Object.values(spec.components ?? {});
}

/** What may be shown of a component: image, resources and ports, never its environment or commands. */
export function describeComponent(component: DomainComponent) {
  return {
    name: component.name,
    image: component.image,
    cpu: component.cpu,
    ramMb: component.memory,
    hddGb: component.persistentStorage.sizeGb,
    ports: component.hostPorts(),
    containerPorts: component.containerPorts(),
  };
}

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

/** A complete specification from a caller's partial one; with no `expire`, one network month from `start`. */
export function formatSpecification(
  spec: SpecInput & { owner: string },
  start: TermStart,
): AppSpec {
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
    expire: Number(spec.expire ?? expireForMonths(1, start)),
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
    versionClass(spec.version).fromSubmission(spec, {
      purpose: ValidationPurpose.REGISTRATION,
      chain,
    });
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
  return versionClass(spec.version)
    .fromSubmission(spec, {
      purpose: ValidationPurpose.REGISTRATION,
      chain,
    })
    .toCanonical() as unknown as AppSpec;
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
export function buildSpecification(input: SimpleApp, start: TermStart): AppSpec {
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
        } while (usedPorts.has(publicPort));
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

  const expire = input.expireBlocks ?? expireForMonths(input.months ?? 1, start);

  return formatSpecification(
    {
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
    },
    start,
  );
}
