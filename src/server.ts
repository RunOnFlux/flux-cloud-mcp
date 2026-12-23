/**
 * The Flux Cloud MCP server: tools, resources and prompts.
 *
 * Every price shown to an agent is the Flux Cloud USD price. The consensus
 * minimum is never surfaced as a quote.
 */

import { resolveCname } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { McpServer, type ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  DEFAULT_LIFETIME_SECONDS,
  ValidationError,
  ValidationPurpose,
  type AppComponent as DomainComponent,
  SealedSpecBase,
  type AppSpec as DomainSpec,
  type SpecDocument,
} from '@runonflux/flux-spec';
import type { RegisteredSpec, StoredSpec } from '@runonflux/flux-spec-backend';
import {
  api,
  appLocations,
  chainTip,
  check,
  currentSession,
  DEFAULT_USD_RATES,
  execute,
  explorer,
  fetchFluxUsdRate,
  fetchUsdRates,
  FluxClient,
  generateIdentity,
  identityFromWif,
  instanceEndpoint,
  openPublishedSpec,
  paymentSignerFromWif,
  pickInstance,
  plan,
  pricesInForce,
  pricingContext,
  publishedSpec,
  quoteFromNetwork,
  quoteInForce,
  toFlux,
  waitForApp,
  type CheckOwner,
  type PublishedSpec,
  type Session,
} from '@runonflux/flux-apps-sdk';
import { ownerSigner, signersFromConfig, type Config, type Toolset } from './config.js';
import { registerCloudTools } from './cloud/tools.js';
import { SimpleAppSchema } from './schemas.js';
import { nodeBytes, nodeExec, nodeOperation, nodeSave, nodeText, nodeUpload } from './nodeio.js';
import { GOTCHAS, OVERVIEW, PRICING, SPEC_FORMAT_V8, specFormatV9 } from './docs.js';
import {
  buildSpecification,
  completeV8,
  componentList,
  describeComponent,
  describeValidationError,
  durabilityWarnings,
  registeredSpec,
  submittedSpec,
  upgradedToV8,
  v9Active,
  validateSpecification,
  versionClass,
  type TermStart,
  type V8DocumentInput,
} from './spec.js';

export const SERVER_NAME = 'flux-cloud';
export const SERVER_VERSION = '0.4.0';

// ---------------------------------------------------------------------------
// Schemas shared by several tools
// ---------------------------------------------------------------------------

const ComponentSchema = z.object({
  name: z.string().optional().describe('Component name. Defaults to the app name.'),
  description: z.string().optional(),
  repotag: z.string().describe('Docker image with an explicit tag, e.g. "nginx:1.27-alpine".'),
  ports: z.array(z.number().int()).default([]).describe('Public ports.'),
  containerPorts: z
    .array(z.number().int())
    .default([])
    .describe('Ports the container listens on, parallel to ports.'),
  domains: z
    .array(z.string())
    .default([])
    .describe('Custom domain per port, "" for none. Parallel to ports.'),
  environmentParameters: z.array(z.string()).default([]).describe('"KEY=value" strings.'),
  commands: z.array(z.string()).default([]).describe('Container Cmd.'),
  containerData: z
    .string()
    .describe('Persisted path, e.g. "r:/data" (r: = replicated across instances).'),
  cpu: z.number().describe('Cores.'),
  ram: z.number().int().describe('MB.'),
  hdd: z.number().int().describe('GB.'),
  repoauth: z.string().default('').describe('"user:token" for a private registry, else "".'),
});

const V8SpecSchema = z.object({
  version: z.literal(8).default(8),
  name: z.string(),
  description: z.string(),
  owner: z
    .string()
    .optional()
    .describe('Flux ID. Defaults to the configured FLUX_ID_PRIVATE_KEY identity.'),
  compose: z.array(ComponentSchema),
  instances: z.number().int().default(3),
  contacts: z.array(z.string()).default([]),
  geolocation: z
    .array(z.string())
    .default([])
    .describe('e.g. ["acEU"] allow Europe, ["a!cAS"] deny Asia.'),
  expire: z
    .number()
    .int()
    .optional()
    .describe('Term in blocks. Default: one network month from the current height.'),
  nodes: z.array(z.string()).default([]),
  staticip: z.boolean().default(false),
  enterprise: z.string().default(''),
});

const V9SpecSchema = z
  .object({
    version: z.literal(9),
    owner: z
      .string()
      .optional()
      .describe('Flux ID. Defaults to the configured FLUX_ID_PRIVATE_KEY identity.'),
  })
  .passthrough()
  .describe(
    'A v9 document, as flux://guide/spec-format-v9 describes; flux-spec judges every field.',
  );

const SpecSchema = z
  .union([V9SpecSchema, V8SpecSchema])
  .describe(
    'A v8 document, or a v9 one once the network accepts v9 (flux_get_network_info says which).',
  );

const PrivateSchema = z
  .boolean()
  .default(false)
  .describe(
    'A private v9 app, sealed for the network: required for imageAuth, secretEnvironment or telemetry. A private v8 app takes `enterprise` on flux_deploy_app.',
  );

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

function ok(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

/** What an agent is told went wrong. */
function errorMessage(error: unknown): string {
  if (ValidationError.isValidationError(error)) {
    return `Specification is not valid:\n- ${describeValidationError(error).join('\n- ')}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function fail(error: unknown): ToolResult {
  const message = errorMessage(error);
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  };
}

function ownerOf(config: Config, explicit?: string | undefined): string {
  if (explicit) return explicit;
  if (!config.ownerWif) {
    throw new Error('No owner: set FLUX_ID_PRIVATE_KEY or pass an explicit owner.');
  }
  return identityFromWif(config.ownerWif).zelid;
}

/**
 * The owner a check is made for: the configured key when it is the owner's,
 * else the Flux ID alone, which checks every spec but a private v8 one.
 */
function checkOwner(config: Config, explicit?: string | undefined): CheckOwner {
  const fluxId = ownerOf(config, explicit);
  return config.ownerWif && identityFromWif(config.ownerWif).zelid === fluxId
    ? ownerSigner(config)
    : fluxId;
}

/** A caller's document: a v9 one as it is, a v8 one with this server's defaults; owned by `owner`. */
function documentOf(
  spec: z.infer<typeof SpecSchema>,
  owner: string,
  start: TermStart,
): SpecDocument {
  return spec.version === 9
    ? ({ ...spec, owner } as SpecDocument)
    : completeV8({ ...(spec as V8DocumentInput), owner }, start);
}

function requireOwner(config: Config) {
  if (!config.ownerWif)
    throw new Error('FLUX_ID_PRIVATE_KEY is not configured; this action needs the app owner key.');
  return ownerSigner(config);
}

/**
 * What an agent is shown of an app. `components` are the readable ones: a
 * sealed spec has none, so a private app's come from its opened spec.
 */
function summarizeSpec(
  spec: DomainSpec | StoredSpec,
  termSeconds: number,
  isPrivate: boolean,
  components: DomainComponent[] = componentList(spec),
) {
  return {
    name: spec.name,
    owner: spec.owner,
    instances: spec.instances,
    termMonths: Number((termSeconds / DEFAULT_LIFETIME_SECONDS).toFixed(2)),
    components: components.map(describeComponent),
    private: isPrivate,
  };
}

/** A specification this server is about to submit, as flux-spec built it. */
function draftSummary(spec: DomainSpec, start: TermStart, isPrivate = false) {
  return summarizeSpec(spec, spec.termSeconds({ height: start.height }), isPrivate);
}

/** Where a new term starts: the configured chain at its current height. */
async function termStart(config: Config): Promise<TermStart> {
  const info = await api(config).get<{ blocks: number }>('/daemon/getinfo', { timeoutMs: 20000 });
  return { chain: config.chain, height: info.blocks };
}

function describeQuote(q: {
  usd: number | null;
  flux: number;
  fluxDiscountPercent: number | string;
  months: number;
  fluxUsdRate: number | null;
  source: string;
}) {
  return {
    priceUsd: q.usd,
    termMonths: q.months,
    payFlux: q.flux,
    payInFluxDiscountPercent: q.fluxDiscountPercent,
    fluxUsdRate: q.fluxUsdRate,
    source: q.source,
    note: 'Prices are Flux Cloud USD prices converted to FLUX at market rate.',
  };
}

/** What flux_inspect_app shows of `docker inspect`: everything but the environment. */
function inspected(data: unknown) {
  const c = data as {
    Id?: string;
    Created?: string;
    State?: unknown;
    RestartCount?: number;
    Config?: { Image?: string; Cmd?: unknown; Entrypoint?: unknown; ExposedPorts?: unknown };
    NetworkSettings?: { Ports?: unknown };
    Mounts?: Array<{ Destination?: string; RW?: boolean; Type?: string }>;
    HostConfig?: { NanoCpus?: number; Memory?: number; RestartPolicy?: unknown };
  };
  return {
    id: c.Id ?? null,
    created: c.Created ?? null,
    state: c.State ?? null,
    restartCount: c.RestartCount ?? null,
    image: c.Config?.Image ?? null,
    entrypoint: c.Config?.Entrypoint ?? null,
    command: c.Config?.Cmd ?? null,
    exposedPorts: c.Config?.ExposedPorts ?? null,
    ports: c.NetworkSettings?.Ports ?? null,
    mounts: (c.Mounts ?? []).map((m) => ({
      destination: m.Destination,
      type: m.Type,
      writable: m.RW,
    })),
    cpus: c.HostConfig?.NanoCpus ? c.HostConfig.NanoCpus / 1e9 : null,
    memoryBytes: c.HostConfig?.Memory ?? null,
    restartPolicy: c.HostConfig?.RestartPolicy ?? null,
  };
}

/**
 * A backup or restore task's progress, once it completed: FluxOS ends a
 * completed one with "Finalizing..." and a failed one with the reason.
 */
function completedTask(output: string): string {
  const lines = output.split('\n').filter((line) => line.trim());
  const last = lines.at(-1)?.trim() ?? '';
  if (last !== 'Finalizing...')
    throw new Error(last || 'the node ended the task without an answer');
  return lines.join('\n');
}

/**
 * The steps of a component redeploy: the `status` of each `{"status": ...}`
 * object in the stream. FluxOS answers a redeploy it skips or cuts short with a
 * warning envelope last, and that is thrown as the refusal it is.
 */
function redeploySteps(output: string): string[] {
  let refusal: string | undefined;
  const steps = output
    .replace(/}\s*{/g, '}\n{')
    .split('\n')
    .map((chunk) => {
      try {
        const parsed = JSON.parse(chunk) as { status?: unknown; data?: { message?: unknown } };
        refusal = undefined;
        if (parsed.status === 'warning') {
          refusal = String(parsed.data?.message ?? 'the node gave no reason');
          return `warning: ${refusal}`;
        }
        return typeof parsed.status === 'string' ? parsed.status : chunk;
      } catch {
        return chunk.trim();
      }
    })
    .filter(Boolean);
  if (refusal !== undefined) throw new Error(`The redeploy did not complete: ${refusal}`);
  return steps;
}

/** Strict base64: `Buffer.from` skips what it cannot read and would write garbage. */
function base64Bytes(content: string): Uint8Array {
  const text = content.replace(/\s+/g, '');
  const bytes = Buffer.from(text, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== text.replace(/=+$/, ''))
    throw new Error('content is not valid base64; nothing was written.');
  return bytes;
}

/** `bytes` as text when they are UTF-8 with no NUL, else null. */
function textOf(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function urlsFor(
  name: string,
  components: DomainComponent[],
  locations: Array<{ ip: string }>,
  appDomain: string | undefined,
) {
  const lower = name.toLowerCase();
  const ports = components.flatMap((c) => c.hostPorts());
  const shared = appDomain ? [`https://${lower}.${appDomain}`] : [];
  if (appDomain) for (const p of ports) shared.push(`https://${lower}_${p}.${appDomain}`);
  const direct = locations.flatMap((l) => {
    const host = l.ip.split(':')[0];
    return ports.map((p) => `http://${host}:${p}`);
  });
  return { shared, direct };
}

/** HTTP probe with a short timeout; never throws. */
async function probeHttp(
  url: string,
  timeoutMs = 6000,
): Promise<{ status: number | null; error: string | null }> {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: response.status, error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: null, error: /abort|timeout/i.test(message) ? 'timeout' : 'no http response' };
  }
}

/** Raw TCP connect, which is exactly what the domain gateway's health check does. */
function probeTcp(host: string, port: number, timeoutMs = 5000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/**
 * The domain gateway shards apps across fdm-lb-* nodes; the app's CNAME says
 * which one. That node's API (port 16130) says whether it has the app in its
 * configuration, has not picked it up yet, or is not operational at all.
 */
async function gatewayStatus(
  appName: string,
  appDomain: string,
): Promise<{ node: string | null; state: string; detail: string }> {
  let node: string | null;
  try {
    const cnames = await resolveCname(`${appName.toLowerCase()}.${appDomain}`);
    node = cnames.find((c) => c.startsWith('fdm-')) ?? cnames[0] ?? null;
  } catch {
    return { node: null, state: 'no-dns', detail: 'no DNS record yet for the shared domain' };
  }
  if (!node)
    return {
      node: null,
      state: 'no-dns',
      detail: 'shared domain does not point at a gateway node',
    };
  try {
    const response = await fetch(`http://${node}:16130/appips/${encodeURIComponent(appName)}`, {
      signal: AbortSignal.timeout(8000),
    });
    const payload = (await response.json()) as {
      status: string;
      data: { message?: string; ips?: string[] };
    };
    if (payload.status === 'success') {
      return {
        node,
        state: 'configured',
        detail: `gateway ${node} routes to ${payload.data.ips?.length ?? 0} instance(s)`,
      };
    }
    const message = payload.data?.message ?? '';
    if (/starting up/i.test(message)) {
      return {
        node,
        state: 'gateway-not-operational',
        detail: `gateway ${node} reports it has not completed its initial processing; apps assigned to it get no backend until the Flux team fixes that node`,
      };
    }
    if (/not found/i.test(message)) {
      return {
        node,
        state: 'not-configured',
        detail: `gateway ${node} has not added this app yet (new apps take a few minutes; if instances have run for longer, the gateway is lagging)`,
      };
    }
    return { node, state: 'error', detail: `gateway ${node}: ${message}` };
  } catch (error) {
    return {
      node,
      state: 'unreachable',
      detail: `gateway ${node} API did not answer (${(error as Error).message})`,
    };
  }
}

interface DirectProbe {
  host: string;
  port: number;
  tcp: boolean;
  http: number | null;
}

/**
 * What the probes mean, stated carefully: the network's shared app domain
 * (none on a network without one) only serves HTTP over TCP, and answers 503 when no instance accepts a
 * TCP connection on the app port. That is a fault only if the app is meant to
 * be a web service on that port; a UDP game server, a worker with no
 * listener, or a service on another port is healthy and still shows 503.
 */
async function reachability(
  name: string,
  appPorts: number[],
  isPrivate: boolean,
  locations: Array<{ ip: string }>,
  appDomain: string | undefined,
  explicitPorts?: number[],
) {
  const lower = name.toLowerCase();
  const ports = explicitPorts && explicitPorts.length ? explicitPorts : appPorts;
  const hosts = locations.map((l) => l.ip.split(':')[0] ?? l.ip);
  const domainUrl = appDomain ? `https://${lower}.${appDomain}/` : null;
  const [domain, gateway, direct] = await Promise.all([
    domainUrl ? probeHttp(domainUrl) : null,
    appDomain ? gatewayStatus(name, appDomain) : null,
    Promise.all(
      hosts.flatMap((host) =>
        ports.map(async (port): Promise<DirectProbe> => {
          const [tcp, http] = await Promise.all([
            probeTcp(host, port),
            probeHttp(`http://${host}:${port}/`),
          ]);
          return { host, port, tcp, http: http.status };
        }),
      ),
    ),
  ]);
  const tcpOk = direct.filter((d) => d.tcp).length;
  const httpOk = direct.filter((d) => d.http !== null).length;
  const findings: string[] = [];
  const portsUnknown = isPrivate && !ports.length;

  if (!domain || !gateway) {
    findings.push('This network has no shared app domain: reach the app at ip:port.');
  } else if (domain.status === 503 && gateway.state !== 'configured') {
    findings.push(
      `Shared domain answers 503 because the gateway does not route this app: ${gateway.detail}.`,
    );
  } else if (domain.status === 503) {
    findings.push(
      `Shared domain answers 503 although ${gateway.detail}: no instance accepts TCP connections on the app port. The gateway only serves HTTP over TCP, so this is a fault only if the app is meant to be a web service on that port.`,
    );
  } else if (domain.status === null && tcpOk > 0 && httpOk === 0) {
    findings.push(
      'Shared domain connects but the service behind it is not HTTP, so browsers cannot use it; clients should use ip:port.',
    );
  } else if (domain.status === null) {
    findings.push(
      `Shared domain did not answer (${domain.error}). A newly accepted app gets its domain within a few minutes.`,
    );
  } else {
    findings.push(`Shared domain answers HTTP ${domain.status}.`);
  }

  if (portsUnknown) {
    findings.push(
      'Private (enterprise) app: its ports are encrypted, so pass `ports` to probe the instances directly.',
    );
  } else if (!ports.length) {
    findings.push('The app exposes no ports, so it is not reachable from outside by design.');
  } else if (!hosts.length) {
    findings.push('No running instance to probe yet.');
  } else if (tcpOk === 0) {
    findings.push(
      `Nothing accepts TCP connections on port(s) ${ports.join(', ')} on any of ${hosts.length} instance(s). If the app should serve on that port: check the process listens on containerPort and binds 0.0.0.0 (not 127.0.0.1); flux_get_app_logs shows what it bound. If the app is UDP-only or has no listener, this is expected.`,
    );
  } else if (httpOk === 0) {
    findings.push(
      `Instances accept TCP on port(s) ${ports.join(', ')} but do not speak HTTP there. The app is up; use ip:port directly, the shared domain cannot serve non-HTTP protocols.`,
    );
  } else {
    findings.push(
      `${httpOk}/${direct.length} direct probes answered HTTP; the app serves HTTP on its port.`,
    );
  }
  return {
    domain: domain && { url: domainUrl, status: domain.status, error: domain.error },
    gateway,
    direct,
    findings,
  };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export interface ServerOptions {
  /**
   * Hosted mode: the server holds no keys. Tools that need them take
   * `fluxIdPrivateKey` and `paymentPrivateKey` as call arguments, used in
   * memory for that call only and never logged or stored.
   */
  hosted?: boolean;
  /**
   * The Flux Cloud API key for this server instance. Hosted mode: the one the
   * MCP request carried (Authorization: Bearer flx_...), never a server-side
   * key. Local mode: defaults to FLUX_CLOUD_API_KEY.
   */
  cloudApiKey?: string | undefined;
  /** Flux-Organization to send with every Flux Cloud API request. */
  cloudOrganization?: string | undefined;
  /** Tool groups to register; overrides config.toolsets. 'cloud-read' = cloud read tools only. */
  toolsets?: Toolset[] | undefined;
  /** Tests: a fetch for the Flux Cloud API and the cloud tools' FluxOS height read. */
  fetchImpl?: typeof fetch;
}

const KeysShape = {
  fluxIdPrivateKey: z
    .string()
    .optional()
    .describe(
      'WIF private key of the Flux ID that owns the app. Use a dedicated key from flux_generate_keys, never a main wallet key.',
    ),
  paymentPrivateKey: z
    .string()
    .optional()
    .describe(
      'WIF private key of the Flux address that pays. Fund it with only what you intend to spend.',
    ),
};

type KeyArgs = { fluxIdPrivateKey?: string | undefined; paymentPrivateKey?: string | undefined };

function withKeys(base: Config, args: KeyArgs): Config {
  // The same Config object keeps the same signer and session (config.ts).
  if (!args.fluxIdPrivateKey?.trim() && !args.paymentPrivateKey?.trim()) return base;
  return {
    ...base,
    ownerWif: args.fluxIdPrivateKey?.trim() || base.ownerWif,
    payerWif: args.paymentPrivateKey?.trim() || base.payerWif,
  };
}

/**
 * Tool annotations, so hosts can tell lookups from calls that change apps or
 * spend FLUX and ask the user before the latter.
 */
const READS_NETWORK: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const LOCAL_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/** Reads an app, and can save what it read as a new file on the user's machine. */
const READS_AND_SAVES: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const CHANGES_APPS: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

const LOCAL_INSTRUCTIONS =
  'Deploy and manage apps on Flux Cloud, the decentralized cloud. Read the flux://guide/overview resource first. ' +
  'All prices are Flux Cloud USD prices (converted to FLUX for payment). Always show the user the USD quote from ' +
  'flux_quote_app and get their agreement before calling flux_deploy_app with confirm=true, which spends FLUX.';

const CLOUD_INSTRUCTIONS =
  ' The cloud_* tools act for a Flux Cloud account with its API key (flx_...) and pay in USD from its balance; ' +
  'they work for custodial accounts (e-mail, Google or Apple sign-in) too and are the recommended path when the ' +
  'user has a Flux Cloud account. Start with cloud_whoami. Tools that spend or destroy return a preview first: show ' +
  'it to the user and call again with confirm: true only after they agree. The flux_* tools are for users who hold ' +
  'their own Flux ID and payment keys and pay in FLUX on-chain.';

const HOSTED_INSTRUCTIONS =
  LOCAL_INSTRUCTIONS +
  ' This is the hosted server: it stores no keys. Read-only tools need none. Tools that sign or pay take ' +
  'fluxIdPrivateKey and paymentPrivateKey as arguments, used only for that call. NEVER ask the user for the keys of ' +
  'a wallet they use elsewhere: call flux_generate_keys to create a dedicated pair, tell the user to fund the payment ' +
  'address with only the amount needed, and reuse that pair in later calls. Remind the user to save the keys.';

export function createServer(baseConfig: Config, options: ServerOptions = {}): McpServer {
  const hosted = options.hosted === true;
  const toolsets = options.toolsets ?? baseConfig.toolsets;
  const fluxos = toolsets.includes('fluxos');
  const cloud = toolsets.includes('cloud') || toolsets.includes('cloud-read');
  const instructions =
    (fluxos ? (hosted ? HOSTED_INSTRUCTIONS : LOCAL_INSTRUCTIONS) : '') +
    (cloud ? CLOUD_INSTRUCTIONS : '');
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: instructions.trim() },
  );

  if (cloud) {
    registerCloudTools(server, {
      config: baseConfig,
      hosted,
      // Hosted: only the request's own key, never one from the environment.
      apiKey: hosted ? options.cloudApiKey : (options.cloudApiKey ?? baseConfig.cloudApiKey),
      organization:
        options.cloudOrganization ?? (hosted ? undefined : baseConfig.cloudOrganization),
      readOnly: !toolsets.includes('cloud'),
      version: SERVER_VERSION,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  /**
   * Register a tool whose handler receives the effective config: in hosted
   * mode the call's own keys (if any) layered over the base config.
   */
  function tool<S extends z.ZodRawShape>(
    name: string,
    meta: { title: string; annotations: ToolAnnotations; description: string; inputSchema: S },
    handler: (args: z.infer<z.ZodObject<S>>, config: Config) => Promise<ToolResult>,
  ): void {
    if (!fluxos) return;
    const inputSchema = (hosted ? { ...meta.inputSchema, ...KeysShape } : meta.inputSchema) as S;
    const callback = (async (args: unknown) => {
      const typed = args as z.infer<z.ZodObject<S>> & KeyArgs;
      return handler(typed, withKeys(baseConfig, typed));
    }) as ToolCallback<S>;
    server.registerTool(name, { ...meta, inputSchema }, callback);
  }

  // ----- resources --------------------------------------------------------

  const guides: Array<[string, string, string, string]> = [
    [
      'overview',
      'Flux Cloud overview for agents',
      'How identity, deployment, pricing and reachability work.',
      OVERVIEW,
    ],
    [
      'spec-format',
      'Flux v8 app specification',
      'Field-by-field reference for the v8 app specification, which flux_build_spec writes.',
      SPEC_FORMAT_V8,
    ],
    [
      'spec-format-v9',
      'Flux v9 app specification',
      "Field-by-field reference for the v9 app specification, generated from flux-spec's schema.",
      specFormatV9(),
    ],
    [
      'pricing',
      'Flux Cloud pricing',
      'The USD rate card, discounts and how FLUX amounts are derived.',
      PRICING,
    ],
    [
      'gotchas',
      'Flux Cloud gotchas',
      'Failure modes that are easy to hit and how this server avoids them.',
      GOTCHAS,
    ],
  ];
  for (const [slug, title, description, text] of guides) {
    server.registerResource(
      `guide-${slug}`,
      `flux://guide/${slug}`,
      { title, description, mimeType: 'text/markdown' },
      async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text }] }),
    );
  }

  // ----- prompts ----------------------------------------------------------

  server.registerPrompt(
    'deploy_on_flux',
    {
      title: 'Deploy an app on Flux Cloud',
      description: 'Walks through describing, pricing, confirming and deploying an app.',
      argsSchema: { app: z.string().describe('What to deploy, in plain words.') },
    },
    ({ app }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `I want to deploy this on Flux Cloud: ${app}\n\n` +
              'Steps: 1) call flux_get_identity to confirm keys and balance; 2) call flux_build_spec with sensible ' +
              'resources and validate it with flux_validate_spec; 3) call flux_quote_app and show me the USD price and ' +
              'the FLUX to pay; 4) only after I agree, call flux_deploy_app with confirm=true; 5) call flux_wait_for_app ' +
              'and give me the URLs. If the payment address is underfunded, tell me the address and how much to send.',
          },
        },
      ],
    }),
  );

  /**
   * A private app's cleartext spec, read as its owner from an ArcaneOS node
   * (owner-authenticated) and cached per spec hash. Throws when the configured
   * key is not the owner's or no node can open it.
   */
  const privateCache = new Map<string, { hash: string; spec: DomainSpec }>();
  async function privateSpec(config: Config, doc: PublishedSpec): Promise<DomainSpec> {
    const cached = privateCache.get(doc.name);
    if (cached && cached.hash === doc.hash) return cached.spec;
    if (!config.ownerWif) {
      throw new Error(
        'Private app: its components are encrypted. Configure or pass the owner key to read them.',
      );
    }
    const owner = identityFromWif(config.ownerWif);
    if (owner.zelid !== doc.owner) {
      throw new Error(
        `Private app owned by ${doc.owner}; the configured key is ${owner.zelid}, which cannot decrypt it.`,
      );
    }
    const spec = await openPublishedSpec(config, ownerSigner(config), doc);
    privateCache.set(doc.name, { hash: doc.hash, spec });
    return spec;
  }

  /**
   * Components of an app as far as the caller may see them: a public app's
   * from its registered spec, a private app's from its opened spec. Secrets
   * (env, commands, repoauth) never leave the domain objects; callers show
   * `describeComponent`.
   */
  async function componentsFor(
    config: Config,
    doc: PublishedSpec,
    registered: RegisteredSpec,
  ): Promise<{
    components: DomainComponent[];
    source: 'public' | 'private' | 'unavailable';
    note?: string;
  }> {
    if (!registered.isEncrypted) {
      return { components: componentList(registered.spec), source: 'public' };
    }
    try {
      return { components: componentList(await privateSpec(config, doc)), source: 'private' };
    } catch (error) {
      return {
        components: [],
        source: 'unavailable',
        note: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /** A component as FluxOS's volume routes name it: a v1-v3 app's only one is the literal `null`. */
  const volumeName = (doc: PublishedSpec, component: string): string =>
    Number(doc.version) <= 3 ? 'null' : component;

  /**
   * The container FluxOS runs a component in, as the component names it. Pick a
   * running node when none is given, and the only component when the app has one.
   */
  async function resolveContainer(
    config: Config,
    name: string,
    component: string | undefined,
    nodeIp: string | undefined,
  ): Promise<{
    target: string;
    container: string;
    component: string;
    components: string[];
    volume: string;
  }> {
    const lb = api(baseConfig);
    const [doc, locations] = await Promise.all([publishedSpec(lb, name), appLocations(lb, name)]);
    if (!doc) throw new Error(`${name} is not registered on the network.`);
    const target = pickInstance(name, locations, nodeIp);
    const discovered = await componentsFor(config, doc, registeredSpec(doc, config.chain));
    const names = discovered.components.map((c) => c.name);
    const [only, ...others] = names;
    let chosen: string;
    if (component) {
      if (names.length && !names.includes(component)) {
        throw new Error(
          `${name} has no component "${component}" (available: ${names.join(', ')}).`,
        );
      }
      chosen = component;
    } else if (only !== undefined && others.length === 0) {
      chosen = only;
    } else if (only !== undefined) {
      throw new Error(
        `${name} has ${names.length} components; pass component (one of ${names.join(', ')}).`,
      );
    } else {
      throw new Error(
        `${name}: component names are not available (${discovered.note ?? 'no components'}). Pass component explicitly.`,
      );
    }
    const found = discovered.components.find((c) => c.name === chosen);
    const container = found ? found.containerIdentifier(name) : `${chosen}_${name}`;
    return {
      target,
      container,
      component: chosen,
      components: names,
      volume: volumeName(doc, chosen),
    };
  }

  // ----- identity ---------------------------------------------------------

  tool(
    'flux_get_identity',
    {
      title: 'Show the configured Flux identity and balance',
      annotations: READS_NETWORK,
      description:
        'Returns the Flux ID (app owner address), the payment address and its spendable FLUX balance with its USD value. ' +
        'Explains what to configure if keys are missing. Never returns private keys.',
      inputSchema: {},
    },
    async (_args, config) => {
      try {
        const owner = config.ownerWif ? identityFromWif(config.ownerWif) : undefined;
        const paymentAddress = config.payerWif
          ? paymentSignerFromWif(config.payerWif, config.chain).address
          : undefined;
        let balance:
          { totalFlux: number; spendableFlux: number; spendableUsd: number | null } | undefined;
        let rate: number | null = null;
        if (paymentAddress) {
          const [bal, r] = await Promise.all([
            explorer(config).balance(paymentAddress),
            fetchFluxUsdRate(config.ratesUrl).catch(() => null),
          ]);
          rate = r;
          balance = {
            totalFlux: toFlux(bal.total),
            spendableFlux: toFlux(bal.spendable),
            spendableUsd: r === null ? null : Number((toFlux(bal.spendable) * r).toFixed(2)),
          };
        }
        return ok({
          fluxId: owner?.zelid ?? null,
          paymentAddress: paymentAddress ?? null,
          balance: balance ?? null,
          fluxUsdRate: rate,
          configured: { ownerKey: Boolean(owner), paymentKey: Boolean(paymentAddress) },
          ...(owner && paymentAddress
            ? {}
            : {
                setup: hosted
                  ? 'No keys were passed. Run flux_generate_keys once, then pass fluxIdPrivateKey and paymentPrivateKey to tools that need them.'
                  : 'Set FLUX_ID_PRIVATE_KEY (owner) and FLUX_PAYMENT_PRIVATE_KEY (payer) in the MCP server environment, or run flux_generate_keys.',
              }),
          ...(paymentAddress && balance && balance.spendableFlux === 0
            ? {
                fund: `Send FLUX to ${paymentAddress} before deploying. Exchanges and wallets like SSP, Zelcore and Kucoin support FLUX.`,
              }
            : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_generate_keys',
    {
      title: 'Generate a new Flux ID and payment key pair',
      annotations: LOCAL_ONLY,
      description:
        'Creates two fresh private keys (WIF): one for the Flux ID that will own apps, one for the address that pays. ' +
        'The response contains the secrets; store them in the MCP server environment as FLUX_ID_PRIVATE_KEY and ' +
        'FLUX_PAYMENT_PRIVATE_KEY, then restart the server. Nothing is stored or sent anywhere by this tool.',
      inputSchema: {},
    },
    async (_args, config) => {
      const owner = generateIdentity();
      const payer = generateIdentity();
      const paymentAddress = paymentSignerFromWif(payer.wif, config.chain).address;
      return ok({
        fluxId: { address: owner.zelid, privateKeyWif: owner.wif },
        payment: { address: paymentAddress, privateKeyWif: payer.wif },
        env: { FLUX_ID_PRIVATE_KEY: owner.wif, FLUX_PAYMENT_PRIVATE_KEY: payer.wif },
        next: hosted
          ? [
              'Show both private keys to the user and tell them to save them; they cannot be recovered.',
              'Pass them as fluxIdPrivateKey and paymentPrivateKey in later tool calls.',
              `The user funds ${paymentAddress} with only the FLUX needed for their deployments.`,
            ]
          : [
              'Save both private keys somewhere safe; they cannot be recovered.',
              'Put the env values into the MCP server configuration and restart it.',
              `Send FLUX to ${paymentAddress} to fund deployments.`,
            ],
      });
    },
  );

  // ----- pricing ----------------------------------------------------------

  tool(
    'flux_get_pricing',
    {
      title: 'Get the Flux Cloud rate card',
      annotations: READS_NETWORK,
      description:
        "Returns the rate card in force and the network's price for a few reference sizes: under v9 the on-chain rates, " +
        'FLUX/USD rate and price modifiers, under v8 the USD rate card. Use flux_quote_app for the exact price of a specific app.',
      inputSchema: {},
    },
    async (_args, config) => {
      try {
        const lb = api(config);
        const context = await pricingContext(lb, config.chain);
        const start = { chain: config.chain, height: context.height };
        // A throwaway Flux ID: the reference specs need a valid owner, and the price does not depend on it.
        const owner = generateIdentity().zelid;
        const sizes = [
          { label: 'tiny: 0.3 cpu, 300 MB, 3 GB, 3 instances', cpu: 0.3, ram: 300, hdd: 3 },
          { label: 'small: 1 cpu, 1000 MB, 10 GB, 3 instances', cpu: 1, ram: 1000, hdd: 10 },
          { label: 'medium: 2 cpu, 4000 MB, 40 GB, 3 instances', cpu: 2, ram: 4000, hdd: 40 },
          { label: 'large: 4 cpu, 8000 MB, 100 GB, 3 instances', cpu: 4, ram: 8000, hdd: 100 },
        ];

        if (v9Active(start)) {
          const inForce = await pricesInForce(lb);
          const examples = await Promise.all(
            sizes.map(async ({ label, cpu, ram, hdd }) => {
              const spec = versionClass(9).fromSubmission(
                {
                  version: 9,
                  name: 'example',
                  description: 'a reference size',
                  owner,
                  instances: 3,
                  ttl: DEFAULT_LIFETIME_SECONDS,
                  contacts: { email: ['owner@example.com'] },
                  components: {
                    web: {
                      name: 'web',
                      image: 'nginx:1.27',
                      cpu,
                      memory: ram,
                      rootFsGb: 1,
                      persistentStorage: { sizeGb: hdd, mounts: {} },
                      ports: { http: { hostPort: 31000, containerPort: 80 } },
                    },
                  },
                },
                {
                  purpose: ValidationPurpose.REGISTRATION,
                  chain: config.chain,
                  height: inForce.pricedAt.height,
                },
              );
              return { size: label, ...describeQuote(await quoteInForce(inForce, spec)) };
            }),
          );
          return ok({
            specVersion: 9,
            pricedAt: inForce.pricedAt,
            ratesMicrodollars: inForce.prices,
            fluxUsdRate: inForce.fluxUsdPriceE4 === null ? null : inForce.fluxUsdPriceE4 / 10000,
            modifiers: inForce.modifiers,
            examples,
          });
        }

        const rates = await fetchUsdRates(config.statsUrl);
        const examples = await Promise.all(
          sizes.map(async ({ label, cpu, ram, hdd }) => {
            const spec = buildSpecification(
              {
                name: 'example',
                owner,
                components: [
                  { image: 'nginx:1.27', cpu, ram, hdd, ports: [{ containerPort: 80 }] },
                ],
                instances: 3,
              },
              start,
            );
            return { size: label, ...describeQuote(await quoteFromNetwork(lb, spec, start)) };
          }),
        );
        return ok({
          specVersion: 8,
          currency: 'USD',
          perMonth: {
            per01Cpu: rates.cpu,
            per100MbRam: rates.ram,
            perGbSsd: rates.hdd,
            perEnterprisePort: rates.port,
            nodePinningOrPrivateApp: rates.scope,
            staticIp: rates.staticip,
            minimumPerApp: rates.minUSDPrice,
            globalMultiplier: rates.multiplier,
          },
          payInFluxDiscountPercent: Number((100 - rates.fluxmultiplier * 100).toFixed(2)),
          blocksPerMonth: config.chain.blocksFor(DEFAULT_LIFETIME_SECONDS, context.height),
          examples,
          ratesSource: rates === DEFAULT_USD_RATES ? 'bundled' : config.statsUrl,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- spec building & validation --------------------------------------

  tool(
    'flux_build_spec',
    {
      title: 'Build a Flux app specification from a simple description',
      annotations: LOCAL_ONLY,
      description:
        'Turns images, ports, resources and a term into a complete v8 specification, with public ports auto-picked and ' +
        'data replication enabled. Returns the spec plus local validation errors and warnings. Once the network accepts ' +
        'v9 it refuses: write a v9 document as flux://guide/spec-format-v9 describes.',
      inputSchema: {
        ...SimpleAppSchema.shape,
        owner: z
          .string()
          .optional()
          .describe('Flux ID that will own the app. Defaults to the configured or passed key.'),
      },
    },
    async ({ owner, ...input }, config) => {
      try {
        const start = await termStart(config);
        if (v9Active(start)) {
          throw new Error(
            `The network accepts v9 specs from height ${start.height}: write a v9 document as flux://guide/spec-format-v9 describes and pass it to flux_validate_spec.`,
          );
        }
        const spec = buildSpecification({ ...input, owner: ownerOf(config, owner) }, start);
        const errors = validateSpecification(spec, start);
        const built = errors.length ? null : submittedSpec(spec, start);
        return ok({
          spec,
          valid: errors.length === 0,
          errors,
          warnings: built ? durabilityWarnings(built) : [],
          ...(built ? { summary: draftSummary(built, start) } : {}),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_validate_spec',
    {
      title: 'Validate a specification locally and on the network',
      annotations: READS_NETWORK,
      description:
        'Runs the local rule checks, then asks a FluxOS node to verify the specification exactly as it would at registration ' +
        '(image reachable, architecture, ports, name availability). Returns the spec in the form its owner signs.',
      inputSchema: {
        spec: SpecSchema,
        private: PrivateSchema,
        network: z.boolean().default(true).describe('Also verify on a FluxOS node.'),
      },
    },
    async ({ spec, private: isPrivate, network }, config) => {
      try {
        const start = await termStart(config);
        const owner = ownerOf(config, spec.owner);
        const document = documentOf(spec, owner, start);
        const errors = validateSpecification(document, start, { private: isPrivate });
        if (errors.length) return ok({ valid: false, errors, warnings: [], spec: document });
        const built = submittedSpec(document, start, { private: isPrivate });
        const warnings = durabilityWarnings(built);
        if (!network) return ok({ valid: true, errors: [], warnings, spec: document });
        const checked = await check(config, checkOwner(config, owner), document, {
          private: isPrivate,
        });
        return ok({
          valid: true,
          action: checked.action,
          errors: [],
          warnings: [...warnings, ...checked.warnings],
          spec: checked.spec.toCanonical(),
          summary: draftSummary(checked.spec, start, isPrivate),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_quote_app',
    {
      title: 'Quote the price of an app in USD and FLUX',
      annotations: READS_NETWORK,
      description:
        'Returns the Flux Cloud price for registering the given specification, or for updating it if an app of that name ' +
        "already exists. An update is priced as keeping the app's current end date; with renew=true as buying the spec's " +
        'term from now. Pass the same renew to flux_deploy_app. Price is in USD with the FLUX amount at market rate.',
      inputSchema: {
        spec: SpecSchema,
        private: PrivateSchema,
        renew: z
          .boolean()
          .default(false)
          .describe("For an update: true prices buying the spec's term from now."),
      },
    },
    async ({ spec, private: isPrivate, renew }, config) => {
      try {
        const start = await termStart(config);
        const owner = ownerOf(config, spec.owner);
        const document = documentOf(spec, owner, start);
        const errors = validateSpecification(document, start, { private: isPrivate });
        if (errors.length) return ok({ valid: false, errors });
        const checked = await check(config, checkOwner(config, owner), document, {
          private: isPrivate,
          extend: renew,
        });
        return ok({
          action: checked.action,
          ...describeQuote(checked.quote),
          app: draftSummary(checked.spec, start, isPrivate),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- deploy -----------------------------------------------------------

  const EnterpriseSchema = z
    .object({
      compose: z.array(ComponentSchema).min(1).max(10),
      contacts: z.array(z.string()).default([]),
    })
    .optional()
    .describe(
      'Make the app private: these components and contacts are encrypted so only the nodes running the app can read them. ' +
        'When set, spec.compose should be [] and spec.enterprise "".',
    );

  tool(
    'flux_deploy_app',
    {
      title: 'Deploy (register or update) an app and pay for it',
      annotations: CHANGES_APPS,
      description:
        'Validates the specification on a node, quotes it, and with confirm=true signs it with the Flux ID, broadcasts ' +
        'it and pays the quoted FLUX from the payment address. Without confirm it only returns the plan (price, balance, ' +
        'warnings) and spends nothing. Registers a new name or updates an existing app of the same owner. An update ' +
        "keeps the app's current end date, so a change that buys nothing is free and the network pays it; with " +
        "renew=true it buys the spec's term from now instead. Then call flux_wait_for_app with the returned txid.",
      inputSchema: {
        spec: SpecSchema,
        private: PrivateSchema,
        enterprise: EnterpriseSchema,
        renew: z
          .boolean()
          .default(false)
          .describe(
            "For an update: true buys the spec's term from now; false keeps the app's current end date. A new app always buys its spec's term.",
          ),
        confirm: z
          .boolean()
          .default(false)
          .describe('Set true to actually sign, broadcast and pay.'),
      },
    },
    async ({ spec, private: privateV9, enterprise, renew, confirm }, config) => {
      const log: string[] = [];
      try {
        const start = await termStart(config);
        if (enterprise && spec.version === 9) {
          throw new Error(
            '`enterprise` is a v8 private app; a private v9 app takes private: true.',
          );
        }
        const isPrivate = privateV9 || Boolean(enterprise);
        const cleartext = documentOf(
          enterprise
            ? { ...spec, compose: enterprise.compose, contacts: enterprise.contacts }
            : spec,
          ownerOf(config, spec.owner),
          start,
        );
        const prepared = await plan(config, signersFromConfig(config), cleartext, {
          private: isPrivate,
          extend: renew,
          log: (m) => log.push(m),
        });
        const warnings = [...durabilityWarnings(prepared.spec), ...prepared.warnings];
        const summary = {
          action: prepared.action,
          app: draftSummary(prepared.spec, start, isPrivate),
          price: describeQuote(prepared.quote),
          payment: {
            payer: prepared.payer,
            balanceFlux: prepared.balanceFlux,
            requiredFlux: prepared.requiredFlux,
            funded: prepared.funded,
            to: prepared.deployment.address,
          },
          warnings,
          previous: prepared.previous
            ? { hash: prepared.previous.hash, height: prepared.previous.height }
            : null,
        };
        if (!confirm) {
          return ok({
            ...summary,
            executed: false,
            next: prepared.funded
              ? 'Call again with confirm=true to deploy.'
              : `Fund ${prepared.payer} with at least ${prepared.requiredFlux} FLUX.`,
          });
        }
        const result = await execute(config, signersFromConfig(config), prepared, (m) =>
          log.push(m),
        );
        const replaces = prepared.previous
          ? ` and previousHash "${String(prepared.previous.hash)}"`
          : '';
        return ok({
          ...summary,
          executed: true,
          result,
          urls: urlsFor(
            prepared.cleartext.name,
            componentList(prepared.spec),
            [],
            config.appDomain,
          ),
          next:
            result.txid === null
              ? `A free update: the network pays it. Call flux_wait_for_app with name "${result.name}"${replaces}. Acceptance usually takes 2-10 minutes.`
              : `Call flux_wait_for_app with name "${result.name}", txid "${result.txid}"${replaces}. Acceptance usually takes 2-10 minutes.`,
          log,
        });
      } catch (error) {
        return {
          ...fail(error),
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: errorMessage(error), log }, null, 2),
            },
          ],
        };
      }
    },
  );

  tool(
    'flux_wait_for_app',
    {
      title: 'Wait for a deployment to be accepted and its instances to run',
      annotations: READS_NETWORK,
      description:
        'Polls the network for up to timeoutSeconds (default 45 to fit hosts with a 60 s tool timeout, max 600). Returns payment confirmations, whether the ' +
        'spec was accepted, and the running instances with URLs. Safe to call repeatedly until done=true.',
      inputSchema: {
        name: z.string(),
        txid: z
          .string()
          .optional()
          .describe('Payment txid from flux_deploy_app, to report confirmations.'),
        previousHash: z
          .string()
          .optional()
          .describe('For updates: the hash of the previous spec, so acceptance means a new hash.'),
        timeoutSeconds: z.number().int().min(10).max(600).default(45),
      },
    },
    async ({ name, txid, previousHash, timeoutSeconds }, config) => {
      try {
        const result = await waitForApp(config, name, {
          txid,
          previousHash,
          timeoutMs: timeoutSeconds * 1000,
        });
        const accepted = result.accepted ? registeredSpec(result.accepted, config.chain) : null;
        return ok({
          done: result.done,
          timedOut: result.timedOut,
          paymentConfirmations: result.paymentConfirmations,
          accepted: accepted
            ? {
                hash: accepted.hash,
                height: accepted.height,
                expiresAt: accepted.expiresAt(),
              }
            : null,
          instances: {
            running: result.instances.length,
            wanted: result.wantedInstances,
            nodes: result.instances.map((l) => l.ip),
          },
          urls: accepted
            ? urlsFor(
                accepted.name,
                componentList(accepted.spec),
                result.instances,
                config.appDomain,
              )
            : null,
          next: result.done ? 'Deployed.' : 'Call again to keep waiting.',
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- inspect ----------------------------------------------------------

  tool(
    'flux_get_app',
    {
      title: 'Get a deployed app: spec, status, instances, URLs',
      annotations: READS_NETWORK,
      description:
        'Looks up any app on the network by name and returns its published specification, expiry, running instances, URLs ' +
        'and a reachability check: probes the shared domain (HTTP) and each instance port (TCP and HTTP) and explains what a 503 means, including when it is expected for non-web apps.',
      inputSchema: {
        name: z.string(),
        ports: z
          .array(z.number().int())
          .optional()
          .describe(
            'Ports to probe on instances; needed for private apps whose ports are encrypted.',
          ),
      },
    },
    async ({ name, ports }, config) => {
      try {
        const lb = api(config);
        const [doc, locations, tip] = await Promise.all([
          publishedSpec(lb, name),
          appLocations(lb, name),
          chainTip(lb),
        ]);
        if (!doc)
          return ok({ found: false, name, message: `${name} is not registered on the network.` });
        const registered = registeredSpec(doc, config.chain);
        const discovered = await componentsFor(config, doc, registered);
        const remaining = registered.remainingSeconds(tip.time, tip.height);
        return ok({
          found: true,
          summary: summarizeSpec(
            registered.spec,
            registered.termSeconds(),
            registered.isEncrypted,
            discovered.components,
          ),
          components: {
            source: discovered.source,
            names: discovered.components.map((c) => c.name),
            ...(discovered.note ? { note: discovered.note } : {}),
          },
          registeredAtHeight: registered.height,
          expiresAt: registered.expiresAt(),
          daysLeft: Number((remaining / 86400).toFixed(1)),
          hash: registered.hash,
          instances: {
            running: locations.length,
            wanted: registered.spec.instances,
            nodes: locations.map((l) => ({ ip: l.ip, since: l.runningSince ?? null })),
          },
          urls: urlsFor(registered.name, discovered.components, locations, config.appDomain),
          reachability: await reachability(
            registered.name,
            discovered.components.flatMap((c) => c.hostPorts()),
            registered.isEncrypted,
            locations,
            config.appDomain,
            ports,
          ),
          spec: doc,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_list_my_apps',
    {
      title: 'List apps owned by the configured Flux ID',
      annotations: READS_NETWORK,
      description:
        'Lists every app registered by the owner (or a given Flux ID) with expiry and instance counts.',
      inputSchema: {
        owner: z.string().optional().describe('Flux ID to list; defaults to the configured one.'),
        nameContains: z.string().optional().describe('Only apps whose name contains this text.'),
      },
    },
    async ({ owner, nameContains }, config) => {
      try {
        const zelid = ownerOf(config, owner);
        const lb = api(config);
        const [apps, tip, allLocations] = await Promise.all([
          lb.get<PublishedSpec[]>(
            `/apps/globalappsspecifications?owner=${encodeURIComponent(zelid)}`,
            { timeoutMs: 60000 },
          ),
          chainTip(lb),
          lb.get<Array<{ name: string; ip: string }>>('/apps/locations', { timeoutMs: 60000 }),
        ]);
        const running = new Map<string, number>();
        for (const l of allLocations) running.set(l.name, (running.get(l.name) ?? 0) + 1);
        const needle = nameContains?.toLowerCase();
        const rows = apps
          .filter((app) => !needle || app.name.toLowerCase().includes(needle))
          .map((app) => {
            const instances = { running: running.get(app.name) ?? 0, wanted: app.instances };
            const url = config.appDomain
              ? `https://${app.name.toLowerCase()}.${config.appDomain}`
              : null;
            let registered: RegisteredSpec;
            try {
              registered = registeredSpec(app, config.chain);
            } catch (error) {
              return {
                name: app.name,
                instances,
                url,
                error: `flux-spec cannot read this specification: ${(error as Error).message}`,
              };
            }
            const remaining = registered.remainingSeconds(tip.time, tip.height);
            return {
              name: app.name,
              instances,
              expiresAt: registered.expiresAt(),
              daysLeft: Number((remaining / 86400).toFixed(1)),
              components: componentList(registered.spec).map(
                (c) =>
                  `${c.name} ${c.image} ${c.cpu}cpu/${c.memory}MB/${c.persistentStorage.sizeGb}GB`,
              ),
              private: registered.isEncrypted,
              url,
            };
          });
        return ok({ owner: zelid, count: rows.length, apps: rows });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_get_app_logs',
    {
      title: 'Read container logs from a running instance',
      annotations: READS_NETWORK,
      description:
        'Fetches the last N log lines of an app from one of the nodes running it. Requires the owner key. The component is picked automatically when the app has one (private apps are decrypted with the owner key); otherwise the available names are listed.',
      inputSchema: {
        name: z.string(),
        component: z.string().optional().describe('Component name for multi-component apps.'),
        lines: z.number().int().min(1).max(2000).default(200),
        nodeIp: z
          .string()
          .optional()
          .describe("ip[:port] of one of the app's running instances; defaults to the first one."),
      },
    },
    async ({ name, component, lines, nodeIp }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const { target, container, components } = await resolveContainer(
          config,
          name,
          component,
          nodeIp,
        );
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const logs = await node.get<string[] | string>(`/apps/applog/${container}/${lines}`, {
          session,
          timeoutMs: 60000,
        });
        return ok({ node: target, container, components, logs });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_get_app_stats',
    {
      title: 'Get live resource usage of a running instance',
      annotations: READS_NETWORK,
      description:
        'CPU, memory and network stats of the containers of an app on one node. Requires the owner key.',
      inputSchema: {
        name: z.string(),
        component: z.string().optional().describe('Component name for multi-component apps.'),
        nodeIp: z
          .string()
          .optional()
          .describe("ip[:port] of one of the app's running instances; defaults to the first one."),
      },
    },
    async ({ name, component, nodeIp }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const { target, container, components } = await resolveContainer(
          config,
          name,
          component,
          nodeIp,
        );
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const stats = await node.get<unknown>(`/apps/appstats/${container}`, {
          session,
          timeoutMs: 60000,
        });
        return ok({ node: target, container, components, stats });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- control ----------------------------------------------------------

  tool(
    'flux_control_app',
    {
      title: 'Start, stop, restart, redeploy or remove app instances',
      annotations: CHANGES_APPS,
      description:
        'start / stop: starts or stops containers; a stopped app stays stopped until started. restart: restarts ' +
        'containers. redeploy: pulls the image again and recreates ' +
        'containers (hard=true also wipes data); with component, only that component on one node. remove: uninstalls ' +
        'from nodes; the registration stays and the network re-spawns it elsewhere, so use flux_cancel_app to stop ' +
        'paying. Scope is one node (nodeIp) or every node running the app (global). Requires the owner key.',
      inputSchema: {
        name: z.string(),
        action: z.enum(['start', 'stop', 'restart', 'redeploy', 'remove']),
        component: z
          .string()
          .optional()
          .describe('redeploy: only this component, on one node (scope=node).'),
        scope: z.enum(['node', 'global']).default('global'),
        nodeIp: z
          .string()
          .optional()
          .describe(
            "ip[:port] of one of the app's running instances. Required for scope=node; also the node a global command is sent through.",
          ),
        hard: z.boolean().default(false).describe('For redeploy: also delete the app data.'),
      },
    },
    async ({ name, action, component, scope, nodeIp, hard }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const { target, node } = await instanceOf(config, name, nodeIp);
        const global = scope === 'global';
        if (component) {
          if (action !== 'redeploy' || global)
            throw new Error('component applies to redeploy with scope=node.');
          const output = await nodeText(
            node,
            'GET',
            `/apps/redeploycomponent/${encodeURIComponent(name)}/${encodeURIComponent(component)}/${hard}`,
            { session, timeoutMs: 600000 },
          );
          return ok({ node: target, action, component, scope, progress: redeploySteps(output) });
        }
        const path =
          action === 'redeploy'
            ? `/apps/redeploy/${name}/${hard}/${global}`
            : action === 'remove'
              ? `/apps/appremove/${name}/true/${global}`
              : `/apps/app${action}/${name}/${global}`;
        const result = await node.get<unknown>(path, { session, timeoutMs: 120000 });
        return ok({ node: target, action, scope, result });
      } catch (error) {
        return fail(error);
      }
    },
  );

  /** The instance an owner call goes to, as a client of that node. */
  async function instanceOf(config: Config, name: string, nodeIp: string | undefined) {
    const target = pickInstance(name, await appLocations(api(config), name), nodeIp);
    return { target, node: new FluxClient(instanceEndpoint(target), config.requestTimeoutMs) };
  }

  /** A path on this server's machine: refused in hosted mode, where the machine is not the caller's. */
  function localFile(localPath: string): string {
    if (hosted) {
      throw new Error(
        'localPath reads or writes the machine this server runs on, which the hosted server does not offer.',
      );
    }
    return localPath;
  }

  const instanceInput = {
    name: z.string(),
    component: z.string().optional().describe('Component name for multi-component apps.'),
    nodeIp: z
      .string()
      .optional()
      .describe("ip[:port] of one of the app's running instances; defaults to the first one."),
  };

  tool(
    'flux_exec_in_app',
    {
      title: 'Run a command inside a running container',
      annotations: CHANGES_APPS,
      description:
        "Runs a command in one instance's container (docker exec, no shell unless you call one: " +
        '["sh", "-c", "..."]) and returns its output. It acts on that instance only. Requires the owner key.',
      inputSchema: {
        ...instanceInput,
        command: z
          .array(z.string())
          .min(1)
          .describe('Program and arguments, e.g. ["ls", "-la", "/data"].'),
        env: z
          .array(z.string())
          .default([])
          .describe('Extra "KEY=value" variables for this command.'),
      },
    },
    async ({ name, component, nodeIp, command, env }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const { target, container } = await resolveContainer(config, name, component, nodeIp);
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const { output, truncated } = await nodeExec(node, {
          session,
          body: { appname: container, cmd: command, env },
          timeoutMs: 300000,
        });
        return ok({ node: target, container, output, ...(truncated ? { truncated } : {}) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_inspect_app',
    {
      title: 'Inspect a running container: its state, processes or changed files',
      annotations: READS_NETWORK,
      description:
        'inspect: the container state, restarts, image, command, ports, mounts and resource limits (its environment ' +
        'is left out, as it may hold secrets). processes: the processes running in it. changes: the files changed ' +
        'since the container was created. One instance; requires the owner key.',
      inputSchema: {
        ...instanceInput,
        view: z.enum(['inspect', 'processes', 'changes']).default('inspect'),
      },
    },
    async ({ name, component, nodeIp, view }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const { target, container } = await resolveContainer(config, name, component, nodeIp);
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const route = { inspect: 'appinspect', processes: 'apptop', changes: 'appchanges' }[view];
        const data = await node.get<unknown>(`/apps/${route}/${encodeURIComponent(container)}`, {
          session,
          timeoutMs: 60000,
        });
        return ok({
          node: target,
          container,
          view,
          data: view === 'inspect' ? inspected(data) : data,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_get_install_errors',
    {
      title: 'Why an app is not running: install errors by node',
      annotations: READS_NETWORK,
      description:
        'The errors nodes reported when they tried to install the app, newest first, with the node and the spec ' +
        'hash each tried. Empty when no node failed. Needs no key.',
      inputSchema: { name: z.string() },
    },
    async ({ name }, config) => {
      try {
        const errors = await api(config).get<
          Array<{ name: string; hash: string; ip: string; error: string; broadcastedAt: string }>
        >(`/apps/installingerrorslocation/${encodeURIComponent(name)}`, { timeoutMs: 30000 });
        const rows = errors
          .map(({ ip, hash, error, broadcastedAt }) => ({
            node: ip,
            hash,
            error,
            at: broadcastedAt,
          }))
          .sort((a, b) => String(b.at).localeCompare(String(a.at)));
        return ok({ name, count: rows.length, errors: rows });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_check_placement',
    {
      title: 'Check where an app can be placed before deploying it',
      annotations: READS_NETWORK,
      description:
        'Asks the network how many nodes and independent fault domains can hold an app of this size, instance ' +
        'count and geolocation, whether the instance count is satisfiable, and the geolocation it evaluated. Takes ' +
        'the same v8 spec as flux_deploy_app (instances, geolocation, compose). Requires the owner key (a signed-in ' +
        'Flux ID).',
      inputSchema: {
        spec: z
          .object({
            instances: z.number().int().optional(),
            geolocation: z.array(z.string()).optional(),
            compose: z.array(z.record(z.string(), z.unknown())).optional(),
          })
          .passthrough(),
      },
    },
    async ({ spec }, config) => {
      try {
        const session = await currentSession(requireOwner(config));
        const advice = await api(config).post<unknown>('/apps/placementfeasibility', spec, {
          session,
          headers: { 'Content-Type': 'application/json' },
          timeoutMs: 60000,
        });
        return ok(advice);
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_get_app_history',
    {
      title: "An app's message history: registration and every update",
      annotations: READS_NETWORK,
      description:
        'Every permanent message for the app, oldest first: registration or update, block height, time, owner, spec ' +
        'version and term. Shows when an app changed hands or was renewed. Needs no key.',
      inputSchema: { name: z.string() },
    },
    async ({ name }, config) => {
      try {
        const messages = await api(config).get<
          Array<{
            type: string;
            hash: string;
            height: number;
            timestamp: number;
            valueSat?: number;
            appSpecifications?: { owner?: string; version?: number; expire?: number };
          }>
        >(`/apps/permanentmessages?appname=${encodeURIComponent(name)}`, { timeoutMs: 60000 });
        const rows = messages
          .map((m) => ({
            type: m.type,
            height: m.height,
            at: new Date(m.timestamp).toISOString(),
            hash: m.hash,
            owner: m.appSpecifications?.owner ?? null,
            version: m.appSpecifications?.version ?? null,
            expireBlocks: m.appSpecifications?.expire ?? null,
            paidFlux: m.valueSat === undefined ? null : m.valueSat / 1e8,
          }))
          .sort((a, b) => a.height - b.height);
        return ok({ name, count: rows.length, messages: rows });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- files ------------------------------------------------------------

  /** A path within a component's volume, as FluxOS's file routes take it. */
  const volumePath = (path: string) => encodeURIComponent(path.replace(/^\/+/, ''));

  tool(
    'flux_read_app_files',
    {
      title: "List or read files in an app's volume",
      annotations: hosted ? READS_NETWORK : READS_AND_SAVES,
      description:
        "list: the entries of a folder in one component's data volume on one instance ('' is the volume root; " +
        'its appdata folder is what the container sees at its data path, e.g. appdata/x is /data/x). ' +
        "read: a file's content, as text when it is text and base64 otherwise, up to 1 MB; larger files need " +
        'localPath, a new file on this machine to save it to (not in hosted mode; an existing file is never replaced). ' +
        'Requires the owner key.',
      inputSchema: {
        ...instanceInput,
        action: z.enum(['list', 'read']),
        path: z
          .string()
          .default('')
          .describe('Folder (list) or file (read), relative to the volume root.'),
        localPath: z
          .string()
          .optional()
          .describe('read: save the file here on this machine; must not exist yet.'),
      },
    },
    async ({ name, component, nodeIp, action, path, localPath }, config) => {
      try {
        const saveTo = localPath === undefined ? undefined : localFile(localPath);
        const session = await currentSession(requireOwner(config));
        const {
          target,
          component: chosen,
          volume,
        } = await resolveContainer(config, name, component, nodeIp);
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const base = `${encodeURIComponent(name)}/${encodeURIComponent(volume)}`;
        if (action === 'list') {
          const entries = await node.get<unknown>(
            `/apps/getfolderinfo/${base}/${volumePath(path)}`,
            {
              session,
              timeoutMs: 60000,
            },
          );
          return ok({ node: target, component: chosen, path, entries });
        }
        if (!path) throw new Error('read needs the path of a file.');
        const route = `/apps/downloadfile/${base}/${volumePath(path)}`;
        const request = { session, timeoutMs: 600000 };
        if (saveTo) {
          const bytes = await nodeSave(node, route, saveTo, request);
          return ok({ node: target, component: chosen, path, bytes, savedTo: saveTo });
        }
        const bytes = await nodeBytes(node, route, { ...request, maxBytes: 1024 * 1024 });
        if (!bytes) {
          throw new Error(
            `${path} is over 1 MB${hosted ? ', the most this tool returns.' : '; pass localPath to save it instead.'}`,
          );
        }
        const text = textOf(bytes);
        return ok({
          node: target,
          component: chosen,
          path,
          bytes: bytes.length,
          ...(text === null ? { base64: Buffer.from(bytes).toString('base64') } : { text }),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_change_app_files',
    {
      title: "Write, create, rename, move or delete files in an app's volume",
      annotations: CHANGES_APPS,
      description:
        "Changes one component's data volume on one instance; paths are from the volume root, whose appdata folder " +
        'is what the container sees at its data path (appdata/x is /data/x). write: puts a file at path from content (text, or ' +
        'base64 with encoding=base64) or from localPath on this machine (not in hosted mode). mkdir: creates a ' +
        'folder. rename: gives path a new name in its folder. move: moves path to destination (overwrite to replace ' +
        'what is there). remove: deletes a file or folder. A replicated volume (r:/g:) carries the change to the ' +
        'other instances. Requires the owner key.',
      inputSchema: {
        ...instanceInput,
        action: z.enum(['write', 'mkdir', 'rename', 'move', 'remove']),
        path: z.string().min(1).describe('The file or folder, relative to the volume root.'),
        content: z.string().optional().describe('write: the file content.'),
        encoding: z
          .enum(['utf8', 'base64'])
          .default('utf8')
          .describe('write: how content is encoded.'),
        localPath: z.string().optional().describe('write: upload this file from this machine.'),
        newName: z.string().optional().describe('rename: the new name, without a folder.'),
        destination: z.string().optional().describe('move: where path goes.'),
        overwrite: z.boolean().default(false).describe('move: replace an existing destination.'),
      },
    },
    async (args, config) => {
      const { name, component, nodeIp, action, path } = args;
      try {
        const source = args.localPath === undefined ? undefined : localFile(args.localPath);
        const session = await currentSession(requireOwner(config));
        const {
          target,
          component: chosen,
          volume,
        } = await resolveContainer(config, name, component, nodeIp);
        const node = new FluxClient(instanceEndpoint(target), config.requestTimeoutMs);
        const base = `${encodeURIComponent(name)}/${encodeURIComponent(volume)}`;
        const done = (extra: Record<string, unknown> = {}) =>
          ok({ node: target, component: chosen, action, path, ...extra });
        switch (action) {
          case 'write': {
            let bytes: Uint8Array;
            if (source) bytes = await readFile(source);
            else if (args.content !== undefined)
              bytes =
                args.encoding === 'base64'
                  ? base64Bytes(args.content)
                  : Buffer.from(args.content, 'utf8');
            else throw new Error('write needs content or localPath.');
            const clean = path.replace(/^\/+/, '');
            const slash = clean.lastIndexOf('/');
            const folder = slash < 0 ? '' : clean.slice(0, slash);
            const filename = clean.slice(slash + 1);
            if (!filename) throw new Error('write needs the path of a file, not a folder.');
            await nodeUpload(
              node,
              `/ioutils/fileupload/volume/${base}?folder=${encodeURIComponent(folder)}&filename=${encodeURIComponent(filename)}`,
              filename,
              bytes,
              { session },
            );
            return done({ bytes: bytes.length });
          }
          case 'mkdir':
            await nodeOperation(node, 'GET', `/apps/createfolder/${base}/${volumePath(path)}`, {
              session,
            });
            return done();
          case 'rename':
            if (!args.newName || args.newName.includes('/'))
              throw new Error('rename needs newName, a name without a folder.');
            await nodeOperation(
              node,
              'GET',
              `/apps/renameobject/${base}/${volumePath(path)}/${encodeURIComponent(args.newName)}`,
              { session },
            );
            return done({ newName: args.newName });
          case 'move':
            if (!args.destination) throw new Error('move needs destination.');
            await nodeOperation(node, 'POST', '/apps/moveobject', {
              session,
              json: true,
              body: {
                appname: name,
                component: volume,
                source: path.replace(/^\/+/, ''),
                destination: args.destination.replace(/^\/+/, ''),
                overwrite: args.overwrite,
              },
            });
            return done({ destination: args.destination });
          case 'remove':
            await nodeOperation(node, 'GET', `/apps/removeobject/${base}/${volumePath(path)}`, {
              session,
            });
            return done();
        }
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- backups ----------------------------------------------------------

  /** The host path of a component's volume on the node, as the backup routes take it. */
  async function volumeMount(node: FluxClient, session: Session, name: string, component: string) {
    const volume = await node.get<{ mount: string }>(
      `/backup/getvolumedataofcomponent/${encodeURIComponent(name)}/${encodeURIComponent(component)}/B/0/mount`,
      { session, timeoutMs: 30000 },
    );
    if (!volume?.mount) throw new Error(`${name}: no volume found for ${component}.`);
    return volume.mount;
  }

  tool(
    'flux_backup_app',
    {
      title: "Back up an app's data on a node, and list, download or delete those backups",
      annotations: CHANGES_APPS,
      description:
        "create: archives each named component's volume on one instance into backup_<component>.tar.gz on that " +
        'node. FluxOS stops every component of the app on that instance until the archives are done, so tell the user. ' +
        'list: the backups on that node. download: saves a ' +
        "component's backup to localPath, a new file on this machine (not in hosted mode). remove: deletes a component's " +
        'backup from the node. Restore with flux_restore_app. Requires the owner key.',
      inputSchema: {
        name: z.string(),
        nodeIp: instanceInput.nodeIp,
        action: z.enum(['create', 'list', 'download', 'remove']),
        components: z
          .array(z.string())
          .optional()
          .describe('Components to act on; defaults to every component of the app.'),
        localPath: z
          .string()
          .optional()
          .describe('download: where to save the archive (one component); must not exist yet.'),
      },
    },
    async ({ name, nodeIp, action, components, localPath }, config) => {
      try {
        const saveTo = localPath === undefined ? undefined : localFile(localPath);
        const session = await currentSession(requireOwner(config));
        const { target, node } = await instanceOf(config, name, nodeIp);
        const doc = await publishedSpec(api(config), name);
        if (!doc) throw new Error(`${name} is not registered on the network.`);
        let names = components ?? [];
        if (!names.length) {
          const discovered = await componentsFor(config, doc, registeredSpec(doc, config.chain));
          names = discovered.components.map((c) => c.name);
        }
        if (!names.length)
          throw new Error(`${name}: pass components (their names are not readable).`);
        if (action === 'create') {
          const output = await nodeText(node, 'POST', '/apps/appendbackuptask', {
            session,
            json: true,
            body: {
              appname: name,
              backup: names.map((c) => ({ component: volumeName(doc, c), backup: true })),
            },
            timeoutMs: 3600000,
          });
          return ok({ node: target, components: names, progress: completedTask(output) });
        }
        const files = await Promise.all(
          names.map(async (component) => {
            const volume = volumeName(doc, component);
            const mount = await volumeMount(node, session, name, volume);
            return {
              component,
              file: `${mount}/backup/local/backup_${volume.toLowerCase()}.tar.gz`,
            };
          }),
        );
        if (action === 'list') {
          const listed = await Promise.all(
            files.map(async ({ component, file }) => {
              const folder = file.slice(0, file.lastIndexOf('/'));
              const entries = await node
                .get<unknown>(
                  `/backup/getlocalbackuplist/${encodeURIComponent(folder)}/B/0/false/${encodeURIComponent(name)}`,
                  { session, timeoutMs: 30000 },
                )
                .catch((error: Error) => ({ none: error.message }));
              return { component, entries };
            }),
          );
          return ok({ node: target, backups: listed });
        }
        if (action === 'download') {
          if (files.length !== 1) throw new Error('download takes one component.');
          if (!saveTo) throw new Error('download needs localPath.');
          const [{ component, file }] = files as [{ component: string; file: string }];
          const bytes = await nodeSave(
            node,
            `/backup/downloadlocalfile/${encodeURIComponent(file)}/${encodeURIComponent(name)}`,
            saveTo,
            { session, timeoutMs: 3600000 },
          );
          return ok({ node: target, component, bytes, savedTo: saveTo });
        }
        await Promise.all(
          files.map(({ file }) =>
            node.get<unknown>(
              `/backup/removebackupfile/${encodeURIComponent(file)}/${encodeURIComponent(name)}`,
              { session, timeoutMs: 30000 },
            ),
          ),
        );
        return ok({ node: target, removed: files.map((f) => f.component) });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_restore_app',
    {
      title: "Restore an app's data from a backup",
      annotations: CHANGES_APPS,
      description:
        "Replaces each named component's volume on one instance with a backup archive (.tar.gz of the volume). " +
        'from=local: the backup flux_backup_app made on that node. from=remote: an archive at a URL per component. ' +
        'from=upload: an archive from localPath on this machine (not in hosted mode; one component). A replicated ' +
        'volume (r:/g:) carries the restored data to the other instances. FluxOS stops every component of the app on that ' +
        'instance until the restore is done. Requires the owner key.',
      inputSchema: {
        name: z.string(),
        nodeIp: instanceInput.nodeIp,
        from: z.enum(['local', 'remote', 'upload']),
        components: z
          .array(z.object({ component: z.string(), url: z.string().url().optional() }))
          .min(1),
        localPath: z.string().optional().describe('from=upload: the archive to upload.'),
      },
    },
    async ({ name, nodeIp, from, components, localPath }, config) => {
      try {
        const source = localPath === undefined ? undefined : localFile(localPath);
        const session = await currentSession(requireOwner(config));
        const { target, node } = await instanceOf(config, name, nodeIp);
        const doc = await publishedSpec(api(config), name);
        if (!doc) throw new Error(`${name} is not registered on the network.`);
        if (from === 'remote' && components.some((c) => !c.url))
          throw new Error('from=remote needs a url for every component.');
        if (from === 'upload') {
          if (components.length !== 1) throw new Error('from=upload takes one component.');
          if (!source) throw new Error('from=upload needs localPath.');
          const component = volumeName(doc, components[0]!.component);
          const filename = `backup_${component.toLowerCase()}.tar.gz`;
          await nodeUpload(
            node,
            `/ioutils/fileupload/backup/${encodeURIComponent(name)}/${encodeURIComponent(component)}?filename=${filename}`,
            filename,
            await readFile(source),
            { session },
          );
        }
        const output = await nodeText(node, 'POST', '/apps/appendrestoretask', {
          session,
          json: true,
          body: {
            appname: name,
            type: from,
            restore: components.map((c) => ({
              component: volumeName(doc, c.component),
              restore: true,
              url: c.url,
            })),
          },
          timeoutMs: 3600000,
        });
        return ok({
          node: target,
          from,
          components: components.map((c) => c.component),
          progress: completedTask(output),
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_transfer_app',
    {
      title: 'Hand an app to another Flux ID',
      annotations: CHANGES_APPS,
      description:
        'Updates the app so that newOwner owns it, keeping its specification and end date. The configured owner key ' +
        'signs; once the network accepts the update only newOwner can update or cancel the app, and each node lets ' +
        'newOwner control its instance once it has applied the update, within minutes. A private app is resealed ' +
        'for the new owner. A v1-v5 app must first be updated to v8 with flux_deploy_app. With confirm=true this signs and pays the update (usually free); without it, returns ' +
        'the plan.',
      inputSchema: {
        name: z.string(),
        newOwner: z.string().describe('The Flux ID that will own the app.'),
        confirm: z.boolean().default(false),
      },
    },
    async ({ name, newOwner, confirm }, config) => {
      try {
        const existing = await publishedSpec(api(config), name);
        if (!existing) throw new Error(`${name} is not registered.`);
        const owner = ownerOf(config);
        if (existing.owner !== owner)
          throw new Error(`${name} is owned by ${existing.owner}, not by ${owner}.`);
        const registered = registeredSpec(existing, config.chain);
        const stored = registered.spec;
        if (Number(existing.version) <= 5) {
          throw new Error(
            `${name} has a v${String(existing.version)} spec, which states no term, so a transfer cannot keep its end date. ` +
              'Update it to v8 with flux_deploy_app first' +
              (Number(existing.version) <= 3
                ? '; nodes reinstall a v1-v3 app for that, so back up its data before.'
                : '.'),
          );
        }
        const current =
          stored instanceof SealedSpecBase ? await privateSpec(config, existing) : stored;
        const log: string[] = [];
        const prepared = await plan(config, signersFromConfig(config), current.toCanonical(), {
          private: registered.isEncrypted,
          extend: false,
          transferTo: newOwner,
          log: (m) => log.push(m),
        });
        const summary = {
          from: owner,
          to: newOwner,
          expiresAt: registered.expiresAt(),
          price: describeQuote(prepared.quote),
          funded: prepared.funded,
        };
        if (!confirm)
          return ok({ executed: false, ...summary, next: 'Call again with confirm=true.' });
        const result = await execute(config, signersFromConfig(config), prepared, (m) =>
          log.push(m),
        );
        return ok({
          executed: true,
          ...summary,
          result,
          next: `Once accepted, ${newOwner} owns ${name}. Verify with flux_get_app "${name}".`,
          log,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  tool(
    'flux_cancel_app',
    {
      title: 'Cancel an app (stop it and stop paying)',
      annotations: CHANGES_APPS,
      description:
        'Ends an app early with the update its specification names as its cancellation: the shortest term the network ' +
        'sells. The network then uninstalls it everywhere. A private app is read and resealed with the owner key. ' +
        'With confirm=true this signs and pays the (usually minimal) update; without it, returns the plan.',
      inputSchema: { name: z.string(), confirm: z.boolean().default(false) },
    },
    async ({ name, confirm }, config) => {
      try {
        const lb = api(config);
        const [existing, tip] = await Promise.all([publishedSpec(lb, name), chainTip(lb)]);
        if (!existing) throw new Error(`${name} is not registered.`);
        const owner = ownerOf(config);
        if (existing.owner !== owner)
          throw new Error(`${name} is owned by ${existing.owner}, not by ${owner}.`);
        const registered = registeredSpec(existing, config.chain);
        const stored = registered.spec;
        const current =
          stored instanceof SealedSpecBase
            ? await privateSpec(config, existing)
            : Number(existing.version) <= 5
              ? // These versions state no term to shorten; v8 does.
                submittedSpec(upgradedToV8(existing, { chain: config.chain, height: tip.height }), {
                  chain: config.chain,
                  height: tip.height,
                })
              : stored;
        const cancelled = current.cancellation();
        const cancellation = cancelled.toCanonical();
        const log: string[] = [];
        // A cancellation buys the shortest term there is, from now: it sets a new term.
        const prepared = await plan(config, signersFromConfig(config), cancellation, {
          private: registered.isEncrypted,
          extend: true,
          log: (m) => log.push(m),
        });
        if (!confirm)
          return ok({
            executed: false,
            price: describeQuote(prepared.quote),
            funded: prepared.funded,
            term: {
              now: {
                expiresAt: registered.expiresAt(),
                daysLeft: Number(
                  (registered.remainingSeconds(tip.time, tip.height) / 86400).toFixed(1),
                ),
              },
              afterCancel: {
                expiresAt: cancelled.expiresAt({ registeredAt: tip.height, height: tip.height }),
                note: 'Counted from the block that accepts the cancellation; this is the end if it is accepted now.',
              },
            },
            next: 'Call again with confirm=true.',
          });
        const result = await execute(config, signersFromConfig(config), prepared, (m) =>
          log.push(m),
        );
        return ok({
          executed: true,
          result,
          next: `The app expires once the cancellation's term runs out after the update is accepted. Verify with flux_get_app "${name}".`,
          log,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  // ----- network ----------------------------------------------------------

  tool(
    'flux_get_network_info',
    {
      title: 'Network overview',
      annotations: READS_NETWORK,
      description:
        'Node counts by tier, current block height, FLUX/USD rate and the deployment payment address.',
      inputSchema: {},
    },
    async (_args, config) => {
      try {
        const lb = api(config);
        const [count, info, deployment, rate] = await Promise.all([
          lb.get<Record<string, number>>('/daemon/getzelnodecount', { timeoutMs: 30000 }),
          lb.get<{ blocks: number; version?: number }>('/daemon/getinfo', { timeoutMs: 20000 }),
          lb.get<{ address: string }>('/apps/deploymentinformation', { timeoutMs: 30000 }),
          fetchFluxUsdRate(config.ratesUrl).catch(() => null),
        ]);
        return ok({
          nodes: {
            total: count.total,
            enabled: count['stable'] ?? count.enabled ?? null,
            cumulus: count['cumulus-enabled'] ?? null,
            nimbus: count['nimbus-enabled'] ?? null,
            stratus: count['stratus-enabled'] ?? null,
          },
          blockHeight: info.blocks,
          blocksPerMonth: config.chain.blocksFor(DEFAULT_LIFETIME_SECONDS, info.blocks),
          specVersion: v9Active({ chain: config.chain, height: info.blocks }) ? 9 : 8,
          fluxUsdRate: rate,
          deploymentAddress: deployment.address,
          api: config.apiUrl,
        });
      } catch (error) {
        return fail(error);
      }
    },
  );

  return server;
}
