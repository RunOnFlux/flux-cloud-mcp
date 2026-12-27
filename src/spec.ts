/**
 * Flux application specifications.
 *
 * Every rule the network holds a spec to — validation, the canonical form the
 * owner signs, banned and premium ports, term lengths, which version a network
 * accepts — is flux-spec's, reached through the class for a document's own
 * version. This module completes a caller's v8 document with this server's
 * defaults, builds a v8 document from a friendly description, reads published
 * specs of any version through their registration, and adds advice the network
 * does not enforce. A v9 document is written by its caller and judged by
 * flux-spec as it is.
 */

import {
  Chain,
  DEFAULT_LIFETIME_SECONDS,
  SealedSpecBase,
  V9_ACTIVATION,
  ValidationError,
  ValidationPurpose,
  type AppComponent as DomainComponent,
  type AppSpec as DomainSpec,
  type SpecDocument,
} from '@runonflux/flux-spec';
import {
  RegisteredSpec,
  deserializeSpec,
  versionClassFor,
  type SpecVersionClass,
  type StoredSpec,
} from '@runonflux/flux-spec-backend';
import { PORT_TIER, classifyPort } from '@runonflux/flux-spec-policy';
import type { PublishedSpec } from '@runonflux/flux-apps-sdk';

/** The version `buildSpecification` writes. */
export const BUILT_SPEC_VERSION = 8;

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

/** Whether the network accepts v9 specs at `at`'s height. */
export function v9Active(at: TermStart): boolean {
  return V9_ACTIVATION.isActive(at.chain, at.height);
}

/** The term, in blocks, that lasts `months` network months from `start`. */
export function expireForMonths(months: number, start: TermStart): number {
  return Math.round(start.chain.blocksFor(months * DEFAULT_LIFETIME_SECONDS, start.height));
}

/** The spec class for a document's own version. */
export function versionClass(version: number): SpecVersionClass {
  const VersionClass = versionClassFor(version);
  if (!VersionClass) throw new Error(`flux-spec has no class for spec version ${version}`);
  return VersionClass;
}

/** A published specification as the network registered it. A store's `_id` is not part of the record. */
export function registeredSpec(doc: PublishedSpec, chain: Chain): RegisteredSpec {
  const record: Record<string, unknown> = { ...doc };
  delete record._id;
  return RegisteredSpec.deserialize(record, { chain });
}

/** A spec's components; none for a sealed spec. */
export function componentList(spec: DomainSpec | StoredSpec): DomainComponent[] {
  return spec instanceof SealedSpecBase ? [] : Object.values(spec.components);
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

/** A v8 component as a caller may hand it in: its name and description may be missing. */
export type V8ComponentInput = Record<string, unknown> & {
  name?: string | undefined;
  description?: string | undefined;
};

/** A v8 document as a caller may hand it in: its term and its components' names may be missing. */
export type V8DocumentInput = Record<string, unknown> & {
  name: string;
  owner: string;
  compose: V8ComponentInput[];
  expire?: number | undefined;
};

/**
 * A caller's v8 document with this server's defaults: a single unnamed
 * component takes the app's name, as Flux Cloud does, an undescribed one is
 * described by its name, and with no `expire` the term is one network month
 * from `start`. Everything else is flux-spec's to judge.
 */
export function completeV8(spec: V8DocumentInput, start: TermStart): SpecDocument {
  const { name, compose } = spec;
  return {
    ...spec,
    version: BUILT_SPEC_VERSION,
    compose: compose.map((c, i) => {
      const componentName = c.name ?? (compose.length === 1 ? name : `${name}${i + 1}`);
      return {
        ...c,
        name: componentName,
        description: c.description || `${componentName} component of ${name}`,
      };
    }),
    expire: spec.expire ?? expireForMonths(1, start),
    enterprise: spec.enterprise ?? '',
  } as SpecDocument;
}

/**
 * A published v1-v5 app as a v8 document. Those versions state no term, so an
 * update that sets one has to be written in a version that does. Every
 * component keeps its name, image, ports and resources.
 */
export function upgradedToV8(published: PublishedSpec, start: TermStart): SpecDocument {
  const doc = published as unknown as Record<string, unknown>;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const component = (c: Record<string, unknown>): V8ComponentInput => {
    const ports = c.ports === undefined ? [c.port] : list(c.ports);
    const containerPorts =
      c.containerPorts === undefined ? [c.containerPort] : list(c.containerPorts);
    const domains = list(c.domains);
    return {
      name: String(c.name),
      description: String(c.description ?? ''),
      repotag: c.repotag,
      ports: ports.map(Number),
      containerPorts: containerPorts.map(Number),
      domains: ports.map((_, i) => String(domains[i] ?? '')),
      environmentParameters: list(c.environmentParameters ?? c.enviromentParameters),
      commands: list(c.commands),
      containerData: c.containerData,
      cpu: c.cpu,
      ram: c.ram,
      hdd: c.hdd,
      repoauth: '',
    };
  };
  const compose = Array.isArray(doc.compose)
    ? (doc.compose as Array<Record<string, unknown>>)
    : [doc];
  return completeV8(
    {
      name: String(doc.name),
      description: String(doc.description),
      owner: String(doc.owner),
      compose: compose.map(component),
      instances: doc.instances ?? 3,
      contacts: list(doc.contacts),
      geolocation: list(doc.geolocation),
      nodes: [],
      staticip: false,
    },
    start,
  );
}

/** A flux-spec validation entry as one line: where, then what. */
function describeEntry(entry: { path: Array<string | number>; message: string }): string {
  return entry.path.length ? `${entry.path.join('.')}: ${entry.message}` : entry.message;
}

/** Each problem flux-spec found, as a line an agent reads. */
export function describeValidationError(error: ValidationError): string[] {
  return error.errors.map(describeEntry);
}

/**
 * The spec flux-spec builds from a document submitted as a registration at
 * `at`'s height: through the private door for a private app, else the class
 * for the document's version. Throws flux-spec's ValidationError.
 */
export function submittedSpec(
  document: SpecDocument,
  at: TermStart,
  options: { private?: boolean | undefined } = {},
): DomainSpec {
  const context = { purpose: ValidationPurpose.REGISTRATION, chain: at.chain, height: at.height };
  const VersionClass = versionClass(document.version);
  return options.private
    ? VersionClass.fromPrivateSubmission(document, context)
    : VersionClass.fromSubmission(document, context);
}

/** What the network would refuse in this document as a registration at `at`'s height. */
export function validateSpecification(
  document: SpecDocument,
  at: TermStart,
  options: { private?: boolean | undefined } = {},
): string[] {
  try {
    submittedSpec(document, at, options);
    return [];
  } catch (error) {
    if (!ValidationError.isValidationError(error)) throw error;
    return describeValidationError(error);
  }
}

/**
 * The form the owner signs: flux-spec's canonical form of the document
 * submitted, cleartext or sealed. Nodes verify the signature over this form.
 */
export function signedForm(
  document: SpecDocument,
  chain: Chain = MAINNET,
): Record<string, unknown> {
  return deserializeSpec(document, { chain }).toCanonical() as Record<string, unknown>;
}

/**
 * Non-fatal advice on a spec the network accepts. Flux reschedules instances
 * when nodes go away, so data with no sync mode, which lives on one node, is
 * lost with it.
 */
export function durabilityWarnings(spec: DomainSpec): string[] {
  const warnings: string[] = [];
  const replicate =
    spec.version >= 9
      ? 'Give it the syncFirst mode to replicate it across instances, or activeStandby for primary/standby.'
      : 'Prefix its containerData with r: to replicate it across instances, or g: for primary/standby.';
  for (const component of componentList(spec)) {
    if (component.persistentStorage.sync === null) {
      warnings.push(
        `${component.name}: its data has no sync mode, so it stays on one node and is lost when the instance moves. ${replicate}`,
      );
    }
    for (const port of component.hostPorts()) {
      if (isPortEnterprise(port)) {
        warnings.push(`${component.name}: port ${port} is an enterprise port and is billed extra.`);
      }
    }
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// v8 builder from simple inputs
// ---------------------------------------------------------------------------

export interface SimplePort {
  /** Port exposed on the public internet. Picked when omitted. */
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

/**
 * The public ports this builder picks from: a band every height's host port
 * range holds, clear of the network's banned ports and of every port
 * flux-spec-policy bills extra.
 */
export const PICKED_PORTS = { min: 31000, max: 39999 };

/** Far more ports than the network accepts for one app, and few enough that picking always ends. */
const MAX_PORTS = 1000;

function hashPort(seed: string, index: number): number {
  let h = 2166136261;
  for (const ch of `${seed}:${index}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return PICKED_PORTS.min + (h % (PICKED_PORTS.max - PICKED_PORTS.min + 1));
}

function envList(env: SimpleComponent['env']): string[] {
  if (!env) return [];
  if (Array.isArray(env)) return env;
  return Object.entries(env).map(([k, v]) => `${k}=${v}`);
}

/** Turn a friendly description of an app into a complete v8 document. */
export function buildSpecification(input: SimpleApp, start: TermStart): SpecDocument {
  const portCount = input.components.reduce((n, c) => n + (c.ports?.length ?? 0), 0);
  if (portCount > MAX_PORTS) {
    throw new Error(`${portCount} ports asked for; an app can have at most ${MAX_PORTS} here.`);
  }
  const usedPorts = new Set<number>();
  let portIndex = 0;
  const compose = input.components.map((c, i) => {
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
    return {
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
    };
  });

  return completeV8(
    {
      name: input.name,
      description: input.description ?? `${input.name} on Flux Cloud`,
      owner: input.owner,
      compose,
      instances: input.instances ?? 3,
      contacts: input.contacts ?? [],
      geolocation: input.geolocation ?? [],
      expire: input.expireBlocks ?? expireForMonths(input.months ?? 1, start),
      nodes: input.nodes ?? [],
      staticip: input.staticip ?? false,
    },
    start,
  );
}
