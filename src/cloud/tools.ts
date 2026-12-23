/**
 * Flux Cloud API tools (cloud_*): everything a Flux Cloud account can do with
 * an API key, through https://api.compute.runonflux.io/v1.
 *
 * These differ from the FluxOS tools (flux_*): those sign and pay on-chain
 * with the user's own Flux ID and payment keys, while these act for a Flux
 * Cloud account (personal or team) and pay from its USD balance. They work
 * for custodial accounts too, where flux-sso holds the Flux identity and the
 * backend signs FluxOS messages for the account.
 *
 * Safety: every tool that spends money or destroys something answers with a
 * preview first and acts only when called again with confirm: true. Payments
 * into the account (top-ups) are never started. Withdrawals of provider
 * earnings are registered only when FLUX_CLOUD_ENABLE_WITHDRAWALS=1.
 */

import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { generateIdentity, identityFromWif, signMessage } from '@runonflux/flux-apps-sdk';
import { SimpleAppSchema } from '../schemas.js';
import { buildSpecification, v9Active, validateSpecification, type TermStart } from '../spec.js';
import { API_KEYS_PAGE, CloudApiError, CloudClient, seg, type Scope } from './client.js';
import { redact, redactWith } from './redact.js';
import {
  appView,
  clip,
  endpointView,
  itemsOf,
  jobView,
  machineView,
  offerView,
  opView,
  pick,
  rentalListView,
  rentalView,
  templateView,
} from './views.js';

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };
type Obj = Record<string, unknown>;

export interface CloudToolsOptions {
  config: Config;
  hosted: boolean;
  /** The key for this server instance: env in stdio mode, the request's header when hosted. */
  apiKey: string | undefined;
  organization: string | undefined;
  /** Register only the read tools. */
  readOnly: boolean;
  version: string;
  /** Tests: a fetch for the Flux Cloud API and the FluxOS height read. */
  fetchImpl?: typeof fetch;
}

/** One line per tool, for docs and tests. */
export interface CloudToolInfo {
  name: string;
  title: string;
  kind: 'read' | 'write';
  scope: Scope | 'public' | 'varies';
  confirm: boolean;
}

export const CLOUD_TOOLS: CloudToolInfo[] = [];

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: true };
const CHANGE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const SPEND_OR_DESTROY: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

/** GET paths cloud_api_request may read. Everything else is refused. */
export const API_REQUEST_ALLOWED = [
  '/me',
  '/balance',
  '/ledger',
  '/topups',
  '/usage',
  '/invoices',
  '/statements',
  '/spending-alerts',
  '/alerts',
  '/api-keys',
  '/orgs',
  '/apps',
  '/app-identities',
  '/container-images',
  '/compute/',
  '/endpoints',
  '/provider/',
  '/status',
  '/config',
  '/announcements',
  '/notifications',
  '/legal/documents',
  '/promo',
  '/referrals',
] as const;

const API_REQUEST_DENIED = [
  /^\/(admin|dev|auth|webhooks?|webhook-endpoints|webhook-event-types|metrics|csp-reports|worker|agent|openapi)(\/|$|\.)/,
  /\/pdf$/,
  /\/stream$/,
  /^\/compute\/events/,
  /^\/provider\/bank-payouts/,
  /^\/provider\/dev\//,
];

export function apiRequestAllowed(path: string): boolean {
  if (!path.startsWith('/') || path.includes('?') || path.includes('#') || path.includes('..'))
    return false;
  if (API_REQUEST_DENIED.some((r) => r.test(path))) return false;
  return API_REQUEST_ALLOWED.some((p) =>
    p.endsWith('/') ? path.startsWith(p) : path === p || path.startsWith(`${p}/`),
  );
}

const CONFIRM = z
  .boolean()
  .optional()
  .describe(
    'Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first.',
  );

const IDEMPOTENCY = z
  .string()
  .min(1)
  .max(255)
  .optional()
  .describe(
    'Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.',
  );

const APP_NAME = z.string().min(1).max(63).describe('Flux app name, as listed by cloud_list_apps.');
const UUID = z.string().uuid();
const RESOURCES = {
  gpuCount: z.number().int().min(1).max(64).optional().describe('GPUs per machine.'),
  cpuCores: z.number().int().min(1).optional().describe('vCPUs per machine.'),
  ramMb: z.number().int().min(512).optional().describe('RAM in MB per machine.'),
  diskGb: z.number().int().min(1).optional().describe('Disk in GB per machine.'),
  vendor: z.enum(['nvidia', 'amd']).optional().describe('GPU vendor.'),
};
const SIGNER = z
  .enum(['auto', 'org', 'wallet', 'sso'])
  .default('auto')
  .describe(
    'Who signs the FluxOS message. auto: the team identity flux-sso holds for this organisation when there is one ' +
      '(custodial, signed at once), else the owner wallet. org: the team identity. wallet: a Flux ID you hold; the ' +
      'operation waits for its signature (signed automatically when FLUX_ID_PRIVATE_KEY is that ID, stdio only). ' +
      "sso: a person's own custodial ID, which the backend only signs for a person signed in to the console.",
  );
const PERIOD = z
  .union([
    z.literal(20160),
    z.literal(40320),
    z.literal(88000),
    z.literal(264000),
    z.literal(528000),
    z.literal(1056000),
  ])
  .optional()
  .describe(
    'Term in blocks: 20160 (1 week), 40320 (2 weeks), 88000 (1 month), 264000 (3 months), 528000 (6 months), 1056000 (12 months).',
  );

function ok(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: clip(value) }] };
}

function fail(error: unknown, apiKey: string | undefined): ToolResult {
  const payload =
    error instanceof CloudApiError
      ? error.toJSON()
      : { error: { message: error instanceof Error ? error.message : String(error) } };
  return {
    content: [{ type: 'text', text: redactWith(JSON.stringify(payload, null, 2), apiKey) }],
    isError: true,
  };
}

function preview(action: string, details: Obj): Obj {
  return {
    executed: false,
    confirmRequired: true,
    action,
    ...details,
    next: 'Show this preview to the user. Only after they agree, call the same tool again with the same arguments and confirm: true.',
  };
}

function settled<T>(promise: Promise<T>): Promise<T | { unavailable: string }> {
  return promise.catch((error: unknown) => ({
    unavailable: redact(error instanceof Error ? error.message : String(error)),
  }));
}

function balanceView(balance: unknown): Obj {
  return pick(balance, ['usd', 'paidUsd', 'promo', 'burnUsdPerDay', 'daysCovered', 'state']);
}

const SimpleApp = SimpleAppSchema.describe(
  'The app described simply (images, ports, resources); turned into a v8 specification.',
);

const AppInput = {
  app: SimpleApp.optional(),
  spec: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'A complete FluxOS v8 app specification instead of `app` (for example from flux_build_spec). Leave owner empty for custodial signing.',
    ),
};

export function registerCloudTools(server: McpServer, options: CloudToolsOptions): void {
  const { config, hosted, readOnly } = options;
  const apiKey = options.apiKey;
  const client = new CloudClient({
    baseUrl: config.cloudApiUrl,
    apiKey,
    organization: options.organization,
    timeoutMs: config.requestTimeoutMs,
    hosted,
    userAgent: `flux-cloud-mcp/${options.version}`,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  // FluxOS reads (the chain height a built spec's term starts at) use the same fetch.
  const fluxFetch = options.fetchImpl ?? fetch;
  // The local Flux ID may sign wallet-signed operations; the hosted server never holds one.
  const localWif = hosted ? undefined : config.ownerWif;
  const localZelid = (() => {
    try {
      return localWif ? identityFromWif(localWif).zelid : undefined;
    } catch {
      return undefined;
    }
  })();

  function tool<S extends z.ZodRawShape>(
    name: string,
    meta: {
      title: string;
      description: string;
      kind: 'read' | 'write';
      scope: Scope | 'public' | 'varies';
      confirm?: boolean;
      annotations: ToolAnnotations;
      inputSchema: S;
    },
    handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
  ): void {
    if (readOnly && meta.kind === 'write') return;
    if (!CLOUD_TOOLS.some((t) => t.name === name)) {
      CLOUD_TOOLS.push({
        name,
        title: meta.title,
        kind: meta.kind,
        scope: meta.scope,
        confirm: meta.confirm === true,
      });
    }
    const scopeNote =
      meta.scope === 'public'
        ? ' No API key needed.'
        : meta.scope === 'varies'
          ? ''
          : ` API key scope: ${meta.scope}.`;
    const callback = (async (args: unknown) => {
      try {
        return ok(await handler(args as z.infer<z.ZodObject<S>>));
      } catch (error) {
        return fail(error, apiKey);
      }
    }) as ToolCallback<S>;
    server.registerTool(
      name,
      {
        title: meta.title,
        description: meta.description + scopeNote,
        inputSchema: meta.inputSchema,
        annotations: meta.annotations,
      },
      callback,
    );
  }

  // ------------------------------------------------------------- helpers

  async function appIdentities(): Promise<{ sso: string | null; org: string | null }> {
    const r = await client.get<{ sso: string | null; org: string | null }>('/app-identities', {
      scope: 'read',
    });
    return { sso: r.sso ?? null, org: r.org ?? null };
  }

  /** Where a new term starts: the configured chain at the FluxOS API's current height. */
  async function termStart(): Promise<TermStart> {
    const res = await fluxFetch(`${config.apiUrl}/daemon/getinfo`, {
      signal: AbortSignal.timeout(20000),
    });
    const body = (await res.json().catch(() => ({}))) as { data?: { blocks?: unknown } };
    const height = Number(body.data?.blocks);
    if (!res.ok || !Number.isInteger(height) || height <= 0)
      throw new Error('Could not read the Flux chain height from the FluxOS API; try again.');
    return { chain: config.chain, height };
  }

  /** The specification to send: a raw one, or one built from the simple form. */
  async function specFrom(
    args: { app?: unknown; spec?: Obj | undefined },
    owner: string,
  ): Promise<Obj> {
    if (args.spec && args.app) throw new Error('Give either app or spec, not both.');
    if (args.spec) {
      const spec = { ...args.spec };
      if (owner && !spec.owner) spec.owner = owner;
      return spec;
    }
    if (!args.app) throw new Error('Describe the app with `app` or give a full `spec`.');
    const start = await termStart();
    if (v9Active(start))
      throw new Error(
        `The network accepts v9 specs from height ${start.height}: write a v9 document as flux://guide/spec-format-v9 describes and pass it as \`spec\`.`,
      );
    const built = buildSpecification(
      { ...(args.app as z.infer<typeof SimpleAppSchema>), owner },
      start,
    );
    // Local checks need an owner; an empty one is filled in by the custodial signer.
    // flux-spec stops at an invalid owner, so the stand-in is a well-formed Flux ID.
    const errors = validateSpecification(
      { ...built, owner: owner || localZelid || generateIdentity().zelid } as typeof built,
      start,
    );
    if (errors.length) throw new Error(`The app specification is not valid: ${errors.join('; ')}`);
    return built as unknown as Obj;
  }

  /** Signs a wallet operation with the local Flux ID when it is the one asked for. */
  async function autoSign(appName: string, op: Obj): Promise<Obj> {
    if (
      op.state !== 'awaiting_signature' ||
      op.signer !== 'wallet' ||
      !localWif ||
      !localZelid ||
      op.signerAddress !== localZelid ||
      typeof op.message !== 'string'
    )
      return op;
    const signature = signMessage(op.message, localWif);
    return client.post<Obj>(
      `/apps/${seg(appName)}/ops/${seg(String(op.id))}/signature`,
      { signature },
      { scope: 'deploy' },
    );
  }

  function opNext(appName: string, op: Obj): string {
    if (op.state === 'awaiting_signature')
      return (
        `The operation waits for the owner's signature (${String(op.signerAddress)}) until ${String(op.signBy)}. ` +
        'Sign `message` with that Flux ID (ZelCore, SSP or flux_* keys) and pass it to cloud_sign_app_operation.'
      );
    if (op.state === 'failed') return 'The operation failed; see failure.';
    return `Track it with cloud_get_app_operation (app "${appName}", operationId "${String(op.id)}") until state is confirmed.`;
  }

  // =====================================================================
  // Read tools: account and billing
  // =====================================================================

  tool(
    'cloud_whoami',
    {
      title: 'Who the API key acts for',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'The account (or team) the Flux Cloud API key acts for: the person, their sign-in methods (custodial ones are ' +
        'held by flux-sso), the organisation and role, and which Flux identities sign apps here. Call this first.',
      inputSchema: {},
    },
    async () => {
      const [me, identities, configInfo] = await Promise.all([
        client.get<Obj>('/me', { scope: 'read' }),
        settled(appIdentities()),
        settled(client.get<Obj>('/config', { auth: false })),
      ]);
      const credentials = Array.isArray(me.credentials) ? (me.credentials as unknown[]) : [];
      return {
        person: pick(me, ['id', 'displayName', 'kycLevel', 'frozen', 'createdAt']),
        organization: me.organization,
        signIns: credentials.map((c) => pick(c, ['kind', 'address', 'email', 'custodial'])),
        custodial: credentials.some((c) => (c as Obj).custodial === true),
        appSigning: identities,
        products: pick(configInfo, ['products', 'renewals', 'launch']),
        api: config.cloudApiUrl,
      };
    },
  );

  tool(
    'cloud_get_balance',
    {
      title: 'Account balance',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'USD balance, promotional credit, burn rate per day, days covered and auto top-up state. Optionally the latest ' +
        'ledger lines and top-ups (read only: this server never starts a payment).',
      inputSchema: {
        ledger: z
          .number()
          .int()
          .min(0)
          .max(100)
          .default(0)
          .describe('Latest ledger lines to include.'),
        topUps: z.number().int().min(0).max(50).default(0).describe('Latest top-ups to include.'),
      },
    },
    async ({ ledger, topUps }) => {
      const [balance, lines, topups] = await Promise.all([
        client.get<Obj>('/balance', { scope: 'read' }),
        ledger ? client.get<Obj>('/ledger', { query: { limit: ledger }, scope: 'read' }) : null,
        topUps ? client.get<Obj>('/topups', { query: { limit: topUps }, scope: 'read' }) : null,
      ]);
      return {
        ...balance,
        ...(lines ? { ledger: itemsOf(lines) } : {}),
        ...(topups
          ? {
              topUps: itemsOf(topups).map((t) =>
                pick(t, [
                  'id',
                  'method',
                  'amountUsd',
                  'creditedUsd',
                  'state',
                  'createdAt',
                  'creditedAt',
                ]),
              ),
            }
          : {}),
        topUpHow:
          'Top-ups are made by a person in the console (Balance page). This server never starts payments.',
      };
    },
  );

  tool(
    'cloud_get_usage',
    {
      title: 'Spending by day, key, member, rental or category',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description: 'What the account was charged and refunded over a date range, grouped as asked.',
      inputSchema: {
        from: z.string().optional().describe('First day, YYYY-MM-DD (UTC). Default: 30 days ago.'),
        to: z.string().optional().describe('Last day, YYYY-MM-DD. Default: today.'),
        groupBy: z
          .array(z.enum(['day', 'key', 'member', 'rental', 'category']))
          .optional()
          .describe('Default ["day"].'),
        rentalId: UUID.optional(),
        apiKeyId: UUID.optional(),
      },
    },
    async ({ from, to, groupBy, rentalId, apiKeyId }) =>
      client.get('/usage', {
        query: { from, to, groupBy: groupBy?.join(','), rentalId, apiKeyId },
        scope: 'read',
      }),
  );

  tool(
    'cloud_list_invoices',
    {
      title: 'Invoices',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The account's invoices (one per paid top-up), newest first, or one invoice by id. Needs the billing.view permission.",
      inputSchema: {
        id: UUID.optional().describe('One invoice.'),
        limit: z.number().int().min(1).max(200).default(20),
        cursor: z.string().optional().describe('nextCursor from the previous page.'),
      },
    },
    async ({ id, limit, cursor }) => {
      if (id) return client.get(`/invoices/${seg(id)}`, { scope: 'read' });
      const r = await client.get<Obj>('/invoices', { query: { limit, cursor }, scope: 'read' });
      return {
        items: itemsOf(r).map((i) =>
          pick(i, [
            'id',
            'number',
            'issuedAt',
            'method',
            'netUsd',
            'vatUsd',
            'totalUsd',
            'bonusUsd',
          ]),
        ),
        nextCursor: r.nextCursor ?? null,
        pdf: 'PDFs are downloaded in the console (Balance, Invoices).',
      };
    },
  );

  tool(
    'cloud_get_statement',
    {
      title: 'Monthly statements',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'Without month: the months a statement exists for. With month (YYYY-MM): opening and closing balance, top-ups, charges by kind, refunds and per-rental lines.',
      inputSchema: {
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional(),
      },
    },
    async ({ month }) =>
      month
        ? client.get(`/statements/${seg(month)}`, { scope: 'read' })
        : client.get('/statements', { scope: 'read' }),
  );

  tool(
    'cloud_list_spending_alerts',
    {
      title: 'Spending alerts and limits',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The organisation's spending alerts and hard limits (account, member or API key; per day or month) with what was spent so far.",
      inputSchema: { kind: z.enum(['alert', 'limit']).optional() },
    },
    async ({ kind }) => client.get('/spending-alerts', { query: { kind }, scope: 'read' }),
  );

  tool(
    'cloud_list_api_keys',
    {
      title: 'API keys',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The organisation's API keys (owners and admins see all, others their own): name, scopes, daily limit and use today, expiry, IP allowlist. Never the secrets. Keys are created and revoked by a person in the console.",
      inputSchema: {},
    },
    async () => client.get('/api-keys', { scope: 'read' }),
  );

  tool(
    'cloud_get_platform_status',
    {
      title: 'Flux Cloud status',
      kind: 'read',
      scope: 'public',
      annotations: READ,
      description:
        'Platform status (components, maintenance windows) and which products are offered now (serverless endpoints, reservations, interruptible, volumes, VMs).',
      inputSchema: {},
    },
    async () => {
      const [status, cfg] = await Promise.all([
        client.get<Obj>('/status', { auth: false }),
        client.get<Obj>('/config', { auth: false }),
      ]);
      return { status, products: cfg.products, payments: cfg.payments, renewals: cfg.renewals };
    },
  );

  // =====================================================================
  // Read tools: Flux apps
  // =====================================================================

  tool(
    'cloud_list_apps',
    {
      title: 'Flux apps on the account',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'The Flux apps this account manages and pays for from its balance: state, owner (and whether a custodial identity holds it), expiry, auto-renew and the latest operation.',
      inputSchema: {
        state: z.enum(['registering', 'active', 'expired', 'released']).optional(),
        limit: z.number().int().min(1).max(500).default(50),
        offset: z.number().int().min(0).default(0),
      },
    },
    async ({ state, limit, offset }) => {
      const r = await client.get<Obj>('/apps', { query: { state, limit, offset }, scope: 'read' });
      return { total: r.total, items: itemsOf(r).map(appView) };
    },
  );

  tool(
    'cloud_get_app',
    {
      title: 'One Flux app',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'One app of the account with its owner, expiry, auto-renew (with the estimated renewal price) and its latest operations (register, update, renew). For logs, instances and reachability use flux_get_app.',
      inputSchema: {
        name: APP_NAME,
        operations: z.number().int().min(0).max(50).default(5),
      },
    },
    async ({ name, operations }) => {
      const [app, ops] = await Promise.all([
        client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' }),
        operations
          ? client.get<Obj>(`/apps/${seg(name)}/ops`, {
              query: { limit: operations },
              scope: 'read',
            })
          : null,
      ]);
      return { ...appView(app), ...(ops ? { operations: itemsOf(ops).map(opView) } : {}) };
    },
  );

  tool(
    'cloud_get_app_operation',
    {
      title: 'Status of an app operation',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'One register, update, renew or transfer operation: awaiting_signature, signed, submitted, paid, confirmed or failed, with its price and payment.',
      inputSchema: { name: APP_NAME, operationId: UUID },
    },
    async ({ name, operationId }) => {
      const op = await client.get<Obj>(`/apps/${seg(name)}/ops/${seg(operationId)}`, {
        scope: 'read',
      });
      return { ...opView(op), next: opNext(name, op) };
    },
  );

  tool(
    'cloud_quote_app',
    {
      title: 'Price of an app',
      kind: 'read',
      scope: 'deploy',
      annotations: READ,
      description:
        'What registering a new app (or updating an existing one) costs in USD from the balance, for the given term. Writes nothing, but the backend asks for the deploy scope.',
      inputSchema: {
        ...AppInput,
        kind: z.enum(['register', 'update']).default('register'),
      },
    },
    async ({ app, spec, kind }) => {
      const body = await specFrom({ app, spec }, '');
      const q = await client.post<Obj>('/apps/quote', { spec: body, kind }, { scope: 'deploy' });
      return pick(q, ['kind', 'priceUsd', 'priceFlux', 'expireBlocks']);
    },
  );

  tool(
    'cloud_inspect_image',
    {
      title: 'Inspect a container image',
      kind: 'read',
      scope: 'public',
      annotations: READ,
      description:
        'What a public container image declares: exposed ports, environment, data volumes, platforms and size. Useful before writing an app spec.',
      inputSchema: { ref: z.string().min(1).max(300).describe('e.g. "nginx:1.27-alpine".') },
    },
    async ({ ref }) => client.get('/container-images', { query: { ref }, auth: false }),
  );

  // =====================================================================
  // Read tools: compute marketplace
  // =====================================================================

  tool(
    'cloud_search_offers',
    {
      title: 'Search GPU and CPU machines to rent',
      kind: 'read',
      scope: 'public',
      annotations: READ,
      description:
        'Machines with room for the rental described, with the hourly USD price of exactly that rental. Name gpuCount (and optionally cpuCores, ramMb, diskGb) to rent part of a machine; with none, whole machines.',
      inputSchema: {
        ...RESOURCES,
        gpuModel: z.string().optional().describe('e.g. "RTX 4090".'),
        minVramMb: z.number().int().min(0).optional().describe('Per GPU.'),
        maxPricePerHourUsd: z.number().min(0).optional(),
        region: z.string().optional().describe('e.g. eu, na.'),
        country: z.string().length(2).optional(),
        tier: z.enum(['community', 'verified', 'wsl']).optional(),
        minReliability: z.number().min(0).max(100).optional(),
        runtime: z.enum(['container', 'vm']).optional(),
        interruptible: z
          .boolean()
          .optional()
          .describe('Only interruptible offers, at their discount.'),
        templateId: z.string().optional().describe('Only machines that can run this template.'),
        reservationTerm: z.enum(['1w', '1m', '3m']).optional(),
        diskEncrypted: z.boolean().optional(),
        sort: z.enum(['price', 'pricePerGpu', 'reliability', 'vram']).default('price'),
        limit: z.number().int().min(1).max(50).default(10),
        cursor: z.string().optional(),
      },
    },
    async (args) => {
      const r = await client.get<Obj>('/compute/offers', { query: args, auth: false });
      return {
        total: r.total,
        nextCursor: r.nextCursor ?? null,
        offers: itemsOf(r).map(offerView),
      };
    },
  );

  tool(
    'cloud_get_machine',
    {
      title: 'One machine, with a rental quote',
      kind: 'read',
      scope: 'public',
      annotations: READ,
      description:
        'A machine (GPUs, CPU, RAM, location, reliability, prices, what is free) and, when resources are given, exactly what a rental of them would get and cost per hour.',
      inputSchema: { machineId: UUID, ...RESOURCES },
    },
    async ({ machineId, ...resources }) => {
      const [machine, quote] = await Promise.all([
        client.get(`/compute/machines/${seg(machineId)}`, { auth: false }),
        settled(
          client.get(`/compute/machines/${seg(machineId)}/quote`, {
            query: resources,
            auth: false,
          }),
        ),
      ]);
      return { machine: machineView(machine), quote };
    },
  );

  tool(
    'cloud_list_templates',
    {
      title: 'Rental templates',
      kind: 'read',
      scope: 'public',
      annotations: READ,
      description:
        'Published templates for rentals and serverless workers (images with their ports, environment and requirements), e.g. PyTorch, Jupyter, vLLM.',
      inputSchema: {
        worker: z.boolean().optional().describe('Only serverless worker templates.'),
        search: z.string().optional().describe('Filter by name, slug or category (case ignored).'),
      },
    },
    async ({ worker, search }) => {
      const r = await client.get<Obj>('/compute/templates', { query: { worker }, auth: false });
      const needle = search?.toLowerCase();
      return itemsOf(r)
        .map(templateView)
        .filter(
          (t) =>
            !needle ||
            [t.name, t.slug, t.category, t.summary].some((v) =>
              String(v ?? '')
                .toLowerCase()
                .includes(needle),
            ),
        );
    },
  );

  tool(
    'cloud_list_rentals',
    {
      title: 'Rentals',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The account's machine rentals, newest first: status, machine, resources, price per hour and cost so far.",
      inputSchema: {
        status: z.enum(['live', 'ended']).optional(),
        limit: z.number().int().min(1).max(200).default(20),
        offset: z.number().int().min(0).default(0),
      },
    },
    async ({ status, limit, offset }) => {
      const r = await client.get<Obj>('/compute/rentals', {
        query: { status, limit, offset },
        scope: 'read',
      });
      return itemsOf(r).map(rentalListView);
    },
  );

  tool(
    'cloud_get_rental',
    {
      title: 'One rental',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        'A rental with how to connect (SSH command, host, ports), what it runs, costs, storage price while stopped, and its extra containers.',
      inputSchema: { rentalId: UUID },
    },
    async ({ rentalId }) => {
      const [rental, containers] = await Promise.all([
        client.get(`/compute/rentals/${seg(rentalId)}`, { scope: 'read' }),
        settled(client.get<Obj>(`/compute/rentals/${seg(rentalId)}/containers`, { scope: 'read' })),
      ]);
      return {
        ...rentalView(rental),
        containers:
          'unavailable' in (containers as Obj)
            ? containers
            : itemsOf(containers).map((c) =>
                pick(c, [
                  'id',
                  'container',
                  'envKeys',
                  'status',
                  'failure',
                  'exitCode',
                  'createdAt',
                ]),
              ),
      };
    },
  );

  tool(
    'cloud_get_rental_logs',
    {
      title: 'Rental logs',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The last log lines of a rental's own app (or its VM console), or of one of its extra containers.",
      inputSchema: {
        rentalId: UUID,
        containerId: UUID.optional(),
        tail: z.number().int().min(1).max(2000).default(200),
      },
    },
    async ({ rentalId, containerId, tail }) =>
      client.get(
        containerId
          ? `/compute/rentals/${seg(rentalId)}/containers/${seg(containerId)}/logs`
          : `/compute/rentals/${seg(rentalId)}/logs`,
        { query: { tail }, scope: 'read' },
      ),
  );

  tool(
    'cloud_list_volumes',
    {
      title: 'Volumes',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The organisation's persistent volumes: machine, size, price per hour, which rental they are attached to.",
      inputSchema: { status: z.enum(['live', 'deleted']).optional(), machineId: UUID.optional() },
    },
    async ({ status, machineId }) => {
      const r = await client.get<Obj>('/compute/volumes', {
        query: { status, machineId },
        scope: 'read',
      });
      return itemsOf(r).map((v) =>
        pick(v, [
          'id',
          'name',
          'machineId',
          'machine',
          'sizeGb',
          'status',
          'pricePerHourUsd',
          'billedUsd',
          'attachment',
          'deleteAt',
        ]),
      );
    },
  );

  tool(
    'cloud_list_reservations',
    {
      title: 'Reservations',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The organisation's prepaid machine reservations, or one by id with the price of renewing it.",
      inputSchema: {
        reservationId: UUID.optional(),
        status: z.enum(['scheduled', 'active', 'ended']).optional(),
        renewalTerm: z
          .enum(['1w', '1m', '3m'])
          .optional()
          .describe('With reservationId: quote this term.'),
      },
    },
    async ({ reservationId, status, renewalTerm }) => {
      if (reservationId) {
        const [reservation, renewal] = await Promise.all([
          client.get(`/compute/reservations/${seg(reservationId)}`, { scope: 'read' }),
          settled(
            client.get(`/compute/reservations/${seg(reservationId)}/renewal-quote`, {
              query: { term: renewalTerm },
              scope: 'read',
            }),
          ),
        ]);
        return { reservation, renewalQuote: renewal };
      }
      const r = await client.get<Obj>('/compute/reservations', {
        query: { status },
        scope: 'read',
      });
      return itemsOf(r).map((x) =>
        pick(x, [
          'id',
          'machineId',
          'machine',
          'status',
          'term',
          'resources',
          'pricePerHourUsd',
          'totalUsd',
          'startsAt',
          'endsAt',
          'rentalIds',
        ]),
      );
    },
  );

  // =====================================================================
  // Read tools: serverless endpoints
  // =====================================================================

  tool(
    'cloud_list_endpoints',
    {
      title: 'Serverless endpoints',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description:
        "The organisation's serverless GPU endpoints: workers, queue, scaling, spend and the URLs jobs are sent to.",
      inputSchema: { status: z.enum(['live', 'deleted']).optional() },
    },
    async ({ status }) => {
      const r = await client.get<Obj>('/endpoints', { query: { status }, scope: 'read' });
      return { total: r.total, items: itemsOf(r).map(endpointView) };
    },
  );

  tool(
    'cloud_get_endpoint',
    {
      title: 'One serverless endpoint',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description: 'An endpoint with its live workers and its latest jobs.',
      inputSchema: { endpointId: UUID, jobs: z.number().int().min(0).max(100).default(10) },
    },
    async ({ endpointId, jobs }) => {
      const [endpoint, workers, recent] = await Promise.all([
        client.get(`/endpoints/${seg(endpointId)}`, { scope: 'read' }),
        settled(
          client.get<Obj>(`/endpoints/${seg(endpointId)}/workers`, {
            query: { state: 'live' },
            scope: 'read',
          }),
        ),
        jobs
          ? settled(
              client.get<Obj>(`/endpoints/${seg(endpointId)}/jobs`, {
                query: { limit: jobs },
                scope: 'read',
              }),
            )
          : null,
      ]);
      return {
        ...endpointView(endpoint),
        workers:
          'unavailable' in (workers as Obj)
            ? workers
            : itemsOf(workers).map((w) =>
                pick(w, [
                  'id',
                  'state',
                  'rentalId',
                  'machineId',
                  'runningJobs',
                  'jobsDone',
                  'readyAt',
                ]),
              ),
        ...(recent
          ? {
              jobs: 'unavailable' in (recent as Obj) ? recent : itemsOf(recent).map(jobView),
            }
          : {}),
      };
    },
  );

  tool(
    'cloud_get_endpoint_job',
    {
      title: 'One serverless job',
      kind: 'read',
      scope: 'read',
      annotations: READ,
      description: 'A job of an endpoint with its status and output.',
      inputSchema: { endpointId: UUID, jobId: UUID },
    },
    async ({ endpointId, jobId }) =>
      jobView(
        await client.get(`/endpoints/${seg(endpointId)}/jobs/${seg(jobId)}`, { scope: 'read' }),
      ),
  );

  // =====================================================================
  // Read tools: provider
  // =====================================================================

  tool(
    'cloud_get_provider_earnings',
    {
      title: 'Provider earnings',
      kind: 'read',
      scope: 'provide',
      annotations: READ,
      description:
        'For accounts that rent out machines: earnings balance (USD and FLUX), earning rate, held and available amounts, withdrawal limits, recent withdrawals and monthly statements.',
      inputSchema: {
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional()
          .describe('One month in detail.'),
      },
    },
    async ({ month }) => {
      const [earnings, withdrawals, statements] = await Promise.all([
        client.get('/provider/earnings', { scope: 'provide' }),
        settled(
          client.get<Obj>('/provider/withdrawals', { query: { limit: 10 }, scope: 'provide' }),
        ),
        month
          ? settled(client.get(`/provider/statements/${seg(month)}`, { scope: 'provide' }))
          : settled(client.get('/provider/statements', { query: { months: 6 }, scope: 'provide' })),
      ]);
      return {
        earnings,
        withdrawals:
          'unavailable' in (withdrawals as Obj)
            ? withdrawals
            : itemsOf(withdrawals).map((w) =>
                pick(w, [
                  'id',
                  'network',
                  'amountUsd',
                  'amountFlux',
                  'netFlux',
                  'status',
                  'txHash',
                  'createdAt',
                ]),
              ),
        statements,
      };
    },
  );

  tool(
    'cloud_list_provider_machines',
    {
      title: 'My machines (provider)',
      kind: 'read',
      scope: 'provide',
      annotations: READ,
      description:
        "The provider's own machines (or one) with listing state, rentals, earning rate, reliability and holds.",
      inputSchema: { machineId: UUID.optional() },
    },
    async ({ machineId }) => {
      if (machineId)
        return client.get(`/provider/machines/${seg(machineId)}`, { scope: 'provide' });
      const r = await client.get<Obj>('/provider/machines', { scope: 'provide' });
      return itemsOf(r).map((m) =>
        pick(m, [
          'id',
          'name',
          'gpu',
          'cpu',
          'location',
          'listed',
          'online',
          'available',
          'disabled',
          'reliability',
          'rentals',
          'pricePerHourUsd',
          'listPricePerHourUsd',
          'agentOutdated',
          'holds',
        ]),
      );
    },
  );

  // =====================================================================
  // Escape hatch
  // =====================================================================

  tool(
    'cloud_api_request',
    {
      title: 'Read any allowed Flux Cloud API path',
      kind: 'read',
      scope: 'varies',
      annotations: READ,
      description:
        'GET a Flux Cloud API path the other tools do not cover (e.g. /compute/rentals/{id}/telemetry, /orgs/{id}/members, ' +
        '/compute/pricing, /compute/available-gpus, /ledger). Read only. Allowed prefixes: ' +
        API_REQUEST_ALLOWED.join(', ') +
        '. Staff, auth, webhook, streaming and PDF paths are refused. Paths are relative to /v1.',
      inputSchema: {
        path: z.string().min(1).max(300).describe('e.g. "/compute/pricing". No query string here.'),
        query: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .optional()
          .describe('Query parameters.'),
      },
    },
    async ({ path, query }) => {
      if (!apiRequestAllowed(path))
        throw new CloudApiError(
          400,
          'path_not_allowed',
          `cloud_api_request may not read ${path}.`,
          `Allowed prefixes: ${API_REQUEST_ALLOWED.join(', ')}.`,
        );
      return client.get(path, { query });
    },
  );

  // =====================================================================
  // Write tools: Flux apps
  // =====================================================================

  tool(
    'cloud_deploy_app',
    {
      title: 'Deploy a Flux app, paid from the balance',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Registers a new Flux app paid in USD from the account balance. Without confirm: the price, the signer and the ' +
        'balance. With confirm: true it registers; a team identity (custodial) signs at once, a wallet signature is ' +
        'asked for otherwise. Auto-renew is on by default.',
      inputSchema: {
        ...AppInput,
        signer: SIGNER,
        owner: z
          .string()
          .optional()
          .describe(
            'Owner Flux ID for wallet signing. Default: the local FLUX_ID_PRIVATE_KEY identity.',
          ),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ app, spec, signer, owner, confirm, idempotencyKey }) => {
      let chosen = signer;
      let identities: { sso: string | null; org: string | null } | null = null;
      if (chosen === 'auto') {
        identities = await appIdentities();
        chosen = identities.org ? 'org' : 'wallet';
      }
      const walletOwner = chosen === 'wallet' ? (owner ?? localZelid ?? '') : '';
      if (chosen === 'wallet' && !walletOwner && !spec?.owner)
        throw new CloudApiError(
          400,
          'owner_required',
          'This account has no team identity that the backend signs for with an API key, so the app needs an owner Flux ID you control.',
          'Pass owner (a Flux ID from ZelCore or SSP, or flux_generate_keys), or set FLUX_ID_PRIVATE_KEY so this server signs. ' +
            "Apps owned by a person's own custodial ID (e-mail, Google or Apple sign-in) can only be deployed in the console for now.",
        );
      const body = await specFrom({ app, spec }, walletOwner);
      if (!confirm) {
        const [quote, balance] = await Promise.all([
          client.post<Obj>('/apps/quote', { spec: body, kind: 'register' }, { scope: 'deploy' }),
          settled(client.get('/balance', { scope: 'read' })),
        ]);
        return preview('register app', {
          app: body.name,
          priceUsd: quote.priceUsd,
          expireBlocks: quote.expireBlocks,
          signer: chosen,
          owner: body.owner || identities?.org || '(filled in by the signer)',
          autoSign: chosen === 'wallet' && !!localZelid && body.owner === localZelid,
          balance: 'unavailable' in (balance as Obj) ? balance : balanceView(balance),
        });
      }
      const created = await client.post<Obj>(
        '/apps',
        { spec: body, signer: chosen },
        { scope: 'deploy', idempotencyKey },
      );
      const op = await autoSign(String(body.name), created);
      return { executed: true, operation: opView(op), next: opNext(String(body.name), op) };
    },
  );

  tool(
    'cloud_update_app',
    {
      title: 'Update a Flux app, paid from the balance',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        "Changes an app's specification (image, resources, ports, environment, instances, term). Without confirm: the " +
        'price. With confirm: true it sends the update, signed by the identity that owns the app.',
      inputSchema: {
        name: APP_NAME,
        ...AppInput,
        signer: SIGNER,
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ name, app, spec, signer, confirm, idempotencyKey }) => {
      const current = await client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' });
      const owner = (current.owner ?? {}) as Obj;
      const ownerKind = String(owner.kind ?? 'wallet');
      const chosen = signer === 'auto' ? (ownerKind as 'org' | 'wallet' | 'sso') : signer;
      const body = await specFrom({ app, spec }, String(owner.address ?? ''));
      if (String(body.name ?? '').toLowerCase() !== name.toLowerCase())
        throw new Error(`The specification is for "${String(body.name)}", not "${name}".`);
      if (!confirm) {
        const [quote, balance] = await Promise.all([
          client.post<Obj>('/apps/quote', { spec: body, kind: 'update' }, { scope: 'deploy' }),
          settled(client.get('/balance', { scope: 'read' })),
        ]);
        return preview('update app', {
          app: name,
          priceUsd: quote.priceUsd,
          expireBlocks: quote.expireBlocks,
          signer: chosen,
          owner: pick(owner, ['address', 'kind']),
          ...(chosen === 'sso'
            ? {
                warning:
                  "This app is owned by a person's own custodial Flux ID. The backend signs for it only when that person is signed in to the console, so an API key will be refused (interactive_required).",
              }
            : {}),
          balance: 'unavailable' in (balance as Obj) ? balance : balanceView(balance),
        });
      }
      const created = await client.post<Obj>(
        `/apps/${seg(name)}/update`,
        { spec: body, signer: chosen },
        { scope: 'deploy', idempotencyKey },
      );
      const op = await autoSign(name, created);
      return { executed: true, operation: opView(op), next: opNext(name, op) };
    },
  );

  tool(
    'cloud_renew_app',
    {
      title: 'Renew a Flux app now',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        "Extends an app's term now, paid from the balance (the Flux renewal key signs; works for every owner kind, custodial included). Without confirm: the current expiry and estimate.",
      inputSchema: {
        name: APP_NAME,
        periodBlocks: PERIOD,
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ name, periodBlocks, confirm, idempotencyKey }) => {
      if (!confirm) {
        const current = await client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' });
        const v = appView(current);
        return preview('renew app', {
          app: name,
          expiresAt: v.expiresAt,
          periodBlocks: periodBlocks ?? (v.autoRenew as Obj).periodBlocks ?? 88000,
          estimateUsd: (v.autoRenew as Obj).estimateUsd ?? 'priced by the network when sent',
        });
      }
      const op = await client.post<Obj>(
        `/apps/${seg(name)}/renew`,
        periodBlocks ? { periodBlocks } : {},
        { scope: 'deploy', idempotencyKey },
      );
      return { executed: true, operation: opView(op), next: opNext(name, op) };
    },
  );

  tool(
    'cloud_set_app_auto_renew',
    {
      title: 'Turn auto-renew on or off',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: CHANGE,
      description:
        'Auto-renew pays future renewals from the balance before the app expires. Turning it on needs confirm: true (it will spend); turning it off does not.',
      inputSchema: {
        name: APP_NAME,
        enabled: z.boolean(),
        periodBlocks: PERIOD,
        confirm: CONFIRM,
      },
    },
    async ({ name, enabled, periodBlocks, confirm }) => {
      if (enabled && !confirm) {
        const current = appView(await client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' }));
        return preview('turn on auto-renew', {
          app: name,
          expiresAt: current.expiresAt,
          periodBlocks: periodBlocks ?? 88000,
          estimateUsd: (current.autoRenew as Obj).estimateUsd ?? null,
        });
      }
      const app = await client.request<Obj>('PUT', `/apps/${seg(name)}/auto-renew`, {
        body: { enabled, ...(periodBlocks ? { periodBlocks } : {}) },
        scope: 'deploy',
      });
      return { executed: true, app: appView(app) };
    },
  );

  tool(
    'cloud_transfer_app',
    {
      title: 'Hand an app to another owner',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        "Changes the app's owner identity: to the team's custodial identity (org), or to a wallet Flux ID. Needs an owner or admin role. Without confirm: what would change.",
      inputSchema: {
        name: APP_NAME,
        to: z.enum(['org', 'wallet', 'sso']).describe('New owner kind.'),
        address: z
          .string()
          .min(25)
          .max(42)
          .optional()
          .describe('With to=wallet: the new owner Flux ID.'),
        signer: SIGNER,
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ name, to, address, signer, confirm, idempotencyKey }) => {
      const current = await client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' });
      const owner = pick(current.owner, ['address', 'kind']);
      const chosen = signer === 'auto' ? String(owner.kind ?? 'wallet') : signer;
      if (to === 'wallet' && !address)
        throw new Error('to=wallet needs address (the new owner Flux ID).');
      if (!confirm)
        return preview('transfer app', {
          app: name,
          from: owner,
          to: { kind: to, ...(address ? { address } : {}) },
          signer: chosen,
          warning:
            to === 'wallet'
              ? 'After this, only the holder of that wallet can sign changes; the account keeps paying for it.'
              : undefined,
        });
      const created = await client.post<Obj>(
        `/apps/${seg(name)}/transfer`,
        { to, ...(address ? { address } : {}), signer: chosen },
        { scope: 'deploy', idempotencyKey },
      );
      const op = await autoSign(name, created);
      return { executed: true, operation: opView(op), next: opNext(name, op) };
    },
  );

  tool(
    'cloud_release_app',
    {
      title: 'Stop managing an app',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Removes the app from this account: no more renewals from the balance. The app keeps running on Flux until its term ends. Needs the apps.delete permission.',
      inputSchema: { name: APP_NAME, confirm: CONFIRM },
    },
    async ({ name, confirm }) => {
      if (!confirm) {
        const v = appView(await client.get<Obj>(`/apps/${seg(name)}`, { scope: 'read' }));
        return preview('release app', {
          app: name,
          expiresAt: v.expiresAt,
          owner: v.owner,
          effect:
            'The account stops paying for and renewing it; it expires at the end of its term.',
        });
      }
      const app = await client.request<Obj>('DELETE', `/apps/${seg(name)}`, { scope: 'deploy' });
      return { executed: true, app: appView(app) };
    },
  );

  tool(
    'cloud_sign_app_operation',
    {
      title: "Give an operation its owner's signature",
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'For apps owned by a wallet Flux ID: sends the signature of an operation that awaits it, after which it is paid from the balance. ' +
        'Pass signature, or leave it out to sign with the local FLUX_ID_PRIVATE_KEY (stdio only). Without confirm: the operation and price.',
      inputSchema: {
        name: APP_NAME,
        operationId: UUID,
        signature: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe('Base64 signature of the message.'),
        confirm: CONFIRM,
      },
    },
    async ({ name, operationId, signature, confirm }) => {
      const op = await client.get<Obj>(`/apps/${seg(name)}/ops/${seg(operationId)}`, {
        scope: 'read',
      });
      if (op.state !== 'awaiting_signature')
        return {
          executed: false,
          operation: opView(op),
          note: 'This operation is not waiting for a signature.',
        };
      if (!signature && (!localWif || op.signerAddress !== localZelid))
        throw new Error(
          `Sign the message with ${String(op.signerAddress)} and pass signature` +
            (hosted ? '.' : ', or configure FLUX_ID_PRIVATE_KEY for that Flux ID.'),
        );
      if (!confirm) return preview('sign operation', { operation: opView(op) });
      const sig = signature ?? signMessage(String(op.message), localWif!);
      const signed = await client.post<Obj>(
        `/apps/${seg(name)}/ops/${seg(operationId)}/signature`,
        { signature: sig },
        { scope: 'deploy' },
      );
      return { executed: true, operation: opView(signed), next: opNext(name, signed) };
    },
  );

  tool(
    'cloud_link_app',
    {
      title: 'Manage an app registered elsewhere',
      kind: 'write',
      scope: 'deploy',
      annotations: CHANGE,
      description:
        'Brings an existing Flux app under this account so it is renewed and paid from the balance. Without signature: ' +
        "returns the message its owner must sign. With signer org it uses the team's custodial identity (when it owns the app).",
      inputSchema: {
        name: APP_NAME,
        signer: z.enum(['wallet', 'org']).default('wallet'),
        message: z.string().max(300).optional().describe('The message from the first call.'),
        signature: z.string().min(1).max(200).optional(),
      },
    },
    async ({ name, signer, message, signature }) => {
      if (signer === 'wallet' && !signature) {
        const m = await client.get<Obj>(`/apps/${seg(name)}/link-message`, { scope: 'read' });
        if (localWif && m.owner === localZelid && typeof m.message === 'string') {
          const sig = signMessage(m.message, localWif);
          const app = await client.post(
            `/apps/${seg(name)}/link`,
            { signer, message: m.message, signature: sig },
            { scope: 'deploy' },
          );
          return { linked: true, app: appView(app) };
        }
        return {
          linked: false,
          owner: m.owner,
          message: m.message,
          expiresAt: m.expiresAt,
          next: 'Have the owner sign message and call again with message and signature.',
        };
      }
      const app = await client.post(
        `/apps/${seg(name)}/link`,
        { signer, ...(message ? { message } : {}), ...(signature ? { signature } : {}) },
        { scope: 'deploy' },
      );
      return { linked: true, app: appView(app) };
    },
  );

  // =====================================================================
  // Write tools: rentals
  // =====================================================================

  tool(
    'cloud_rent_machine',
    {
      title: 'Rent machines',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Rents 1 to 10 machines (whole, or the GPUs/CPU/RAM named), billed per second from the balance while running. ' +
        'Runs a template, a custom image, or just an SSH container. Without confirm: the hourly price per machine and in total.',
      inputSchema: {
        machineIds: z.array(UUID).min(1).max(10),
        ...RESOURCES,
        templateId: z.string().optional().describe('Template id or slug (cloud_list_templates).'),
        image: z.string().optional().describe('Custom public image instead of a template.'),
        command: z.array(z.string()).optional(),
        ports: z
          .array(
            z.object({
              port: z.number().int().min(1).max(65535),
              protocol: z.enum(['tcp', 'udp']).optional(),
            }),
          )
          .optional(),
        env: z.record(z.string(), z.string()).optional(),
        secretEnv: z.record(z.string(), z.string()).optional().describe('Never stored in clear.'),
        sshKeys: z.array(z.string()).optional().describe('SSH public keys.'),
        runtime: z.enum(['container', 'vm']).optional(),
        vmImage: z
          .enum(['ubuntu-24.04', 'ubuntu-22.04', 'ubuntu-24.04-nvidia', 'ubuntu-22.04-nvidia'])
          .optional(),
        interruptible: z.boolean().optional().describe('Cheaper, may be preempted.'),
        reservationId: UUID.optional(),
        maxPricePerHourUsd: z
          .number()
          .positive()
          .optional()
          .describe('Refuse if the price rose above this.'),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ confirm, idempotencyKey, ...body }) => {
      const resources = pick(body, ['gpuCount', 'cpuCores', 'ramMb', 'diskGb', 'vendor']);
      if (!confirm) {
        const [quotes, balance] = await Promise.all([
          Promise.all(
            body.machineIds.map((id) =>
              settled(
                client.get<Obj>(`/compute/machines/${seg(id)}/quote`, {
                  query: resources as Record<string, number | string>,
                  auth: false,
                }),
              ),
            ),
          ),
          settled(client.get('/balance', { scope: 'read' })),
        ]);
        const perHour = quotes.reduce(
          (sum, q) =>
            sum +
            (typeof (q as Obj).pricePerHourUsd === 'number'
              ? ((q as Obj).pricePerHourUsd as number)
              : 0),
          0,
        );
        return preview('rent machines', {
          machines: quotes.map((q, i) => ({
            machineId: body.machineIds[i],
            ...('unavailable' in (q as Obj)
              ? (q as Obj)
              : pick(q, ['resources', 'pricePerHourUsd', 'storage', 'interruptible'])),
          })),
          totalPricePerHourUsd: Number(perHour.toFixed(4)),
          billing: 'Per second while running; a stopped rental pays only for its disk.',
          balance: 'unavailable' in (balance as Obj) ? balance : balanceView(balance),
        });
      }
      const r = await client.post<Obj>('/compute/rentals', body, { scope: 'rent', idempotencyKey });
      const items = Array.isArray(r.items) ? r.items : Array.isArray(r) ? (r as unknown[]) : [r];
      return {
        executed: true,
        rentals: items.map(rentalListView),
        next: 'Poll cloud_get_rental until status is running, then use its connection details.',
      };
    },
  );

  tool(
    'cloud_start_rental',
    {
      title: 'Start a stopped rental',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Starts a stopped rental again on its machine and kept disk; billing resumes. Secret env values and registry credentials must be given again. Without confirm: the price.',
      inputSchema: {
        rentalId: UUID,
        secretEnv: z.record(z.string(), z.string()).optional(),
        sshKeys: z.array(z.string()).optional(),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ rentalId, secretEnv, sshKeys, confirm, idempotencyKey }) => {
      if (!confirm) {
        const r = rentalView(
          await client.get(`/compute/rentals/${seg(rentalId)}`, { scope: 'read' }),
        );
        return preview(
          'start rental',
          pick(r, ['id', 'status', 'machine', 'resources', 'pricePerHourUsd']),
        );
      }
      const body = { ...(secretEnv ? { secretEnv } : {}), ...(sshKeys ? { sshKeys } : {}) };
      const r = await client.post(`/compute/rentals/${seg(rentalId)}/start`, body, {
        scope: 'rent',
        idempotencyKey,
      });
      return { executed: true, rental: rentalListView(r) };
    },
  );

  tool(
    'cloud_stop_rental',
    {
      title: 'Stop a rental (keep its disk)',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Stops a running rental. The disk is kept and billed at the storage price until it is started again or destroyed. Without confirm: what stopping costs.',
      inputSchema: { rentalId: UUID, confirm: CONFIRM, idempotencyKey: IDEMPOTENCY },
    },
    async ({ rentalId, confirm, idempotencyKey }) => {
      if (!confirm) {
        const r = rentalView(
          await client.get(`/compute/rentals/${seg(rentalId)}`, { scope: 'read' }),
        );
        return preview('stop rental', {
          ...pick(r, ['id', 'status', 'machine', 'pricePerHourUsd', 'currentCostUsd', 'stoppable']),
          storageWhileStopped: r.storage,
        });
      }
      const r = await client.post(`/compute/rentals/${seg(rentalId)}/stop`, undefined, {
        scope: 'rent',
        idempotencyKey,
      });
      return { executed: true, rental: rentalListView(r) };
    },
  );

  tool(
    'cloud_destroy_rental',
    {
      title: 'Destroy a rental',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Ends a rental for good: the machine wipes its disk (attached volumes keep their data). Cannot be undone. Without confirm: what is destroyed.',
      inputSchema: { rentalId: UUID, confirm: CONFIRM, idempotencyKey: IDEMPOTENCY },
    },
    async ({ rentalId, confirm, idempotencyKey }) => {
      if (!confirm) {
        const r = rentalView(
          await client.get(`/compute/rentals/${seg(rentalId)}`, { scope: 'read' }),
        );
        return preview('destroy rental', {
          ...pick(r, ['id', 'status', 'machine', 'resources', 'currentCostUsd', 'volumes']),
          warning: 'The disk is wiped and cannot be recovered.',
        });
      }
      const r = await client.post(`/compute/rentals/${seg(rentalId)}/destroy`, undefined, {
        scope: 'rent',
        idempotencyKey,
      });
      return { executed: true, rental: rentalListView(r) };
    },
  );

  tool(
    'cloud_set_rental_ssh_keys',
    {
      title: 'Replace SSH keys of a rental',
      kind: 'write',
      scope: 'rent',
      annotations: CHANGE,
      description: 'Replaces the SSH public keys that may log in to a rental.',
      inputSchema: { rentalId: UUID, sshKeys: z.array(z.string()).max(20) },
    },
    async ({ rentalId, sshKeys }) =>
      client.request('PUT', `/compute/rentals/${seg(rentalId)}/ssh-keys`, {
        body: { sshKeys },
        scope: 'rent',
      }),
  );

  tool(
    'cloud_run_container',
    {
      title: 'Run a container on a rental',
      kind: 'write',
      scope: 'deploy',
      annotations: CHANGE,
      description:
        'Starts an extra container on a running rental (no extra charge beyond the rental).',
      inputSchema: {
        rentalId: UUID,
        image: z.string().min(1),
        command: z.array(z.string()).optional(),
        env: z.record(z.string(), z.string()).optional(),
        ports: z
          .array(
            z.object({
              port: z.number().int().min(1).max(65535),
              protocol: z.enum(['tcp', 'udp']).optional(),
            }),
          )
          .optional(),
        registryAuth: z.object({ username: z.string(), password: z.string() }).optional(),
      },
    },
    async ({ rentalId, image, command, env, ports, registryAuth }) =>
      client.post(
        `/compute/rentals/${seg(rentalId)}/containers`,
        {
          container: { image, ...(command ? { command } : {}), ...(ports ? { ports } : {}) },
          ...(env ? { env } : {}),
          ...(registryAuth ? { registryAuth } : {}),
        },
        { scope: 'deploy' },
      ),
  );

  tool(
    'cloud_remove_container',
    {
      title: 'Remove a container from a rental',
      kind: 'write',
      scope: 'deploy',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description: 'Stops and removes one extra container of a rental.',
      inputSchema: { rentalId: UUID, containerId: UUID, confirm: CONFIRM },
    },
    async ({ rentalId, containerId, confirm }) => {
      if (!confirm) return preview('remove container', { rentalId, containerId });
      return client.request(
        'DELETE',
        `/compute/rentals/${seg(rentalId)}/containers/${seg(containerId)}`,
        { scope: 'deploy' },
      );
    },
  );

  tool(
    'cloud_manage_volume',
    {
      title: 'Create, delete, attach or detach a volume',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Persistent volumes live on one machine and are billed per GB-hour. create: a new volume on machineId. delete: wipes it. ' +
        'attach/detach: to or from a stopped rental on the same machine. Without confirm: a preview.',
      inputSchema: {
        action: z.enum(['create', 'delete', 'attach', 'detach']),
        machineId: UUID.optional().describe('create: the machine.'),
        sizeGb: z.number().int().min(1).max(100000).optional().describe('create: size.'),
        name: z.string().max(100).optional(),
        volumeId: UUID.optional().describe('delete, attach, detach.'),
        rentalId: UUID.optional().describe('attach, detach.'),
        mountPath: z.string().optional().describe('attach: where it is mounted, e.g. /data.'),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({
      action,
      machineId,
      sizeGb,
      name,
      volumeId,
      rentalId,
      mountPath,
      confirm,
      idempotencyKey,
    }) => {
      const need = (v: unknown, what: string) => {
        if (v === undefined || v === '') throw new Error(`${action} needs ${what}.`);
      };
      if (action === 'create') {
        need(machineId, 'machineId');
        need(sizeGb, 'sizeGb');
        if (!confirm) {
          const m = await client.get<Obj>(`/compute/machines/${seg(machineId!)}`, { auth: false });
          const perGb =
            typeof m.storagePricePerGbHourUsd === 'number' ? m.storagePricePerGbHourUsd : null;
          return preview('create volume', {
            machineId,
            sizeGb,
            pricePerHourUsd: perGb === null ? null : Number((perGb * sizeGb!).toFixed(6)),
          });
        }
        return client.post(
          '/compute/volumes',
          { machineId, sizeGb, ...(name ? { name } : {}) },
          { scope: 'rent', idempotencyKey },
        );
      }
      need(volumeId, 'volumeId');
      if (action === 'delete') {
        if (!confirm)
          return preview('delete volume', {
            volume: await client.get(`/compute/volumes/${seg(volumeId!)}`, { scope: 'read' }),
            warning: 'The machine wipes the volume; its data cannot be recovered.',
          });
        return client.request('DELETE', `/compute/volumes/${seg(volumeId!)}`, { scope: 'rent' });
      }
      need(rentalId, 'rentalId');
      if (action === 'attach') {
        need(mountPath, 'mountPath');
        if (!confirm) return preview('attach volume', { volumeId, rentalId, mountPath });
        return client.post(
          `/compute/rentals/${seg(rentalId!)}/volumes`,
          { volumeId, mountPath },
          { scope: 'rent', idempotencyKey },
        );
      }
      if (!confirm)
        return preview('detach volume', {
          volumeId,
          rentalId,
          note: 'The data stays on the volume.',
        });
      return client.request(
        'DELETE',
        `/compute/rentals/${seg(rentalId!)}/volumes/${seg(volumeId!)}`,
        {
          scope: 'rent',
        },
      );
    },
  );

  tool(
    'cloud_reserve_machine',
    {
      title: 'Reserve a machine for a term',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        "Prepays a machine (or part of it) for 1 week, 1 month or 3 months at its owner's discount; rentals on the reservation then cost nothing per hour. Paid at once from the balance. Without confirm: the quote.",
      inputSchema: {
        machineId: UUID,
        term: z.enum(['1w', '1m', '3m']),
        ...RESOURCES,
        maxTotalUsd: z
          .number()
          .positive()
          .optional()
          .describe('Refuse if the total rose above this.'),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ machineId, term, confirm, idempotencyKey, maxTotalUsd, ...resources }) => {
      if (!confirm) {
        const [quote, balance] = await Promise.all([
          client.get(`/compute/machines/${seg(machineId)}/reservation-quote`, {
            query: { term, ...resources },
            auth: false,
          }),
          settled(client.get('/balance', { scope: 'read' })),
        ]);
        return preview('reserve machine', {
          quote,
          balance: 'unavailable' in (balance as Obj) ? balance : balanceView(balance),
        });
      }
      return client.post(
        '/compute/reservations',
        { machineId, term, ...resources, ...(maxTotalUsd ? { maxTotalUsd } : {}) },
        { scope: 'rent', idempotencyKey },
      );
    },
  );

  tool(
    'cloud_manage_reservation',
    {
      title: 'Cancel or renew a reservation',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'cancel: ends it and refunds the unused part less the cancel fee. renew: buys the next term of the same hardware now. Without confirm: the cancel rule or renewal quote.',
      inputSchema: {
        reservationId: UUID,
        action: z.enum(['cancel', 'renew']),
        term: z
          .enum(['1w', '1m', '3m'])
          .optional()
          .describe('renew: the new term (default: the same).'),
        maxTotalUsd: z.number().positive().optional(),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ reservationId, action, term, maxTotalUsd, confirm, idempotencyKey }) => {
      const base = `/compute/reservations/${seg(reservationId)}`;
      if (!confirm) {
        if (action === 'renew')
          return preview('renew reservation', {
            quote: await client.get(`${base}/renewal-quote`, { query: { term }, scope: 'read' }),
          });
        const r = await client.get<Obj>(base, { scope: 'read' });
        return preview(
          'cancel reservation',
          pick(r, ['id', 'status', 'term', 'totalUsd', 'endsAt', 'cancelRule', 'cancellation']),
        );
      }
      if (action === 'renew')
        return client.post(
          `${base}/renew`,
          { ...(term ? { term } : {}), ...(maxTotalUsd ? { maxTotalUsd } : {}) },
          { scope: 'rent', idempotencyKey },
        );
      return client.post(`${base}/cancel`, undefined, { scope: 'rent', idempotencyKey });
    },
  );

  // =====================================================================
  // Write tools: serverless endpoints
  // =====================================================================

  const EndpointShape = {
    name: z.string().max(100).optional(),
    templateId: z
      .string()
      .optional()
      .describe('A worker template (cloud_list_templates worker=true).'),
    image: z.string().optional().describe('A custom worker image instead of a template.'),
    command: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    secretEnv: z.record(z.string(), z.string()).optional(),
    gpuCount: z.number().int().min(0).max(8).optional(),
    gpuModels: z.array(z.string()).optional(),
    minVramMb: z.number().int().min(1).optional(),
    cpuCores: z.number().int().min(1).optional(),
    ramMb: z.number().int().min(512).optional(),
    diskGb: z.number().int().min(1).optional(),
    region: z.string().optional(),
    tier: z.enum(['community', 'verified', 'wsl']).optional(),
    maxPricePerHourUsd: z
      .number()
      .positive()
      .optional()
      .describe('Most a worker may cost per hour.'),
    interruptible: z.boolean().optional(),
    minWorkers: z
      .number()
      .int()
      .min(0)
      .max(10)
      .optional()
      .describe('Workers kept running (billed) when idle.'),
    maxWorkers: z.number().int().min(0).max(10).optional(),
    idleTimeoutSeconds: z.number().int().min(5).max(3600).optional(),
    concurrency: z.number().int().min(1).max(64).optional(),
    jobTimeoutSeconds: z.number().int().min(5).max(604800).optional(),
    maxQueue: z.number().int().min(1).max(10000).optional(),
    cacheGb: z.number().int().min(1).max(2000).optional(),
  };

  function strip(body: Obj): Obj {
    return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
  }

  tool(
    'cloud_create_endpoint',
    {
      title: 'Create a serverless endpoint',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'A serverless GPU endpoint: jobs sent to it run on workers that scale between minWorkers and maxWorkers; workers are billed like rentals while they run. Without confirm: what it would run and the most it may cost.',
      inputSchema: { ...EndpointShape, confirm: CONFIRM, idempotencyKey: IDEMPOTENCY },
    },
    async ({ confirm, idempotencyKey, ...fields }) => {
      const body = strip(fields as Obj);
      if (!confirm) {
        const max = typeof body.maxPricePerHourUsd === 'number' ? body.maxPricePerHourUsd : null;
        return preview('create endpoint', {
          endpoint: {
            ...body,
            ...(body.secretEnv ? { secretEnv: Object.keys(body.secretEnv as Obj) } : {}),
          },
          mostPerHourUsd:
            max === null ? 'no cap set (maxPricePerHourUsd)' : max * Number(body.maxWorkers ?? 3),
          idleCost:
            Number(body.minWorkers ?? 0) > 0
              ? `${String(body.minWorkers)} worker(s) run and are billed even with no jobs.`
              : 'Nothing while idle (minWorkers 0).',
        });
      }
      return endpointView(await client.post('/endpoints', body, { scope: 'rent', idempotencyKey }));
    },
  );

  tool(
    'cloud_update_endpoint',
    {
      title: 'Change a serverless endpoint',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Changes an endpoint (image, resources, scaling, price cap). Workers pick up the change. Without confirm: the change.',
      inputSchema: { endpointId: UUID, ...EndpointShape, confirm: CONFIRM },
    },
    async ({ endpointId, confirm, ...fields }) => {
      const body = strip(fields as Obj);
      if (!Object.keys(body).length) throw new Error('Name at least one field to change.');
      if (!confirm) return preview('update endpoint', { endpointId, change: body });
      return endpointView(
        await client.request('PATCH', `/endpoints/${seg(endpointId)}`, { body, scope: 'rent' }),
      );
    },
  );

  tool(
    'cloud_delete_endpoint',
    {
      title: 'Delete a serverless endpoint',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description: 'Deletes an endpoint: its workers stop and queued jobs are cancelled.',
      inputSchema: { endpointId: UUID, confirm: CONFIRM },
    },
    async ({ endpointId, confirm }) => {
      if (!confirm)
        return preview('delete endpoint', {
          endpoint: endpointView(
            await client.get(`/endpoints/${seg(endpointId)}`, { scope: 'read' }),
          ),
        });
      return client.request('DELETE', `/endpoints/${seg(endpointId)}`, { scope: 'rent' });
    },
  );

  tool(
    'cloud_run_endpoint_job',
    {
      title: 'Send a job to a serverless endpoint',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description:
        'Queues a job (the input your worker expects). With wait, waits up to that many seconds for the result. Workers that start for it are billed. Without confirm: the endpoint and its scaling.',
      inputSchema: {
        endpointId: UUID,
        input: z.unknown().describe('Job input, any JSON.'),
        wait: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe('Seconds to wait for the result.'),
        confirm: CONFIRM,
        idempotencyKey: IDEMPOTENCY,
      },
    },
    async ({ endpointId, input, wait, confirm, idempotencyKey }) => {
      if (!confirm)
        return preview('run job', {
          endpoint: pick(
            endpointView(await client.get(`/endpoints/${seg(endpointId)}`, { scope: 'read' })),
            ['id', 'name', 'workers', 'queue', 'minWorkers', 'maxWorkers', 'maxPricePerHourUsd'],
          ),
        });
      const job = wait
        ? await client.post(
            `/endpoints/${seg(endpointId)}/runsync`,
            { input },
            {
              query: { wait },
              scope: 'rent',
              idempotencyKey,
              timeoutMs: (wait + 15) * 1000,
            },
          )
        : await client.post(
            `/endpoints/${seg(endpointId)}/run`,
            { input },
            { scope: 'rent', idempotencyKey },
          );
      return jobView(job);
    },
  );

  tool(
    'cloud_cancel_endpoint_jobs',
    {
      title: 'Cancel a job or purge the queue',
      kind: 'write',
      scope: 'rent',
      confirm: true,
      annotations: SPEND_OR_DESTROY,
      description: 'Cancels one job (jobId), or every queued job of the endpoint (no jobId).',
      inputSchema: { endpointId: UUID, jobId: UUID.optional(), confirm: CONFIRM },
    },
    async ({ endpointId, jobId, confirm }) => {
      if (!confirm) return preview(jobId ? 'cancel job' : 'purge queue', { endpointId, jobId });
      return jobId
        ? client.post(`/endpoints/${seg(endpointId)}/jobs/${seg(jobId)}/cancel`, undefined, {
            scope: 'rent',
          })
        : client.post(`/endpoints/${seg(endpointId)}/purge-queue`, undefined, { scope: 'rent' });
    },
  );

  // =====================================================================
  // Write tools: spending controls
  // =====================================================================

  tool(
    'cloud_manage_spending_alert',
    {
      title: 'Add, change or delete a spending alert or limit',
      kind: 'write',
      scope: 'pay',
      annotations: CHANGE,
      description:
        'Alerts e-mail when spend passes a threshold; limits stop new spending (rentals stop) when reached. For the account, one API key or one member, per day or month. Deleting needs confirm: true.',
      inputSchema: {
        action: z.enum(['create', 'update', 'delete']),
        id: UUID.optional().describe('update, delete.'),
        kind: z.enum(['alert', 'limit']).default('alert'),
        period: z.enum(['day', 'month']).optional().describe('create.'),
        thresholdUsd: z.number().positive().optional().describe('create, update.'),
        apiKeyId: UUID.optional().describe('create: for one key.'),
        memberId: UUID.optional().describe('create: for one member.'),
        confirm: CONFIRM,
      },
    },
    async ({ action, id, kind, period, thresholdUsd, apiKeyId, memberId, confirm }) => {
      if (action === 'create') {
        if (!period || !thresholdUsd) throw new Error('create needs period and thresholdUsd.');
        return client.post(
          '/spending-alerts',
          strip({ kind, period, thresholdUsd, apiKeyId, memberId }),
          { scope: 'pay' },
        );
      }
      if (!id) throw new Error(`${action} needs id.`);
      if (action === 'update') {
        if (!thresholdUsd) throw new Error('update needs thresholdUsd.');
        return client.request('PATCH', `/spending-alerts/${seg(id)}`, {
          body: { thresholdUsd },
          scope: 'pay',
        });
      }
      if (!confirm)
        return preview('delete spending alert', {
          id,
          note: 'Deleting a limit removes a spending guard.',
        });
      await client.request('DELETE', `/spending-alerts/${seg(id)}`, { scope: 'pay' });
      return { executed: true, deleted: id };
    },
  );

  // =====================================================================
  // Provider withdrawals: off unless the operator turns them on
  // =====================================================================

  if (config.cloudWithdrawals) {
    tool(
      'cloud_request_withdrawal',
      {
        title: 'Request a payout of provider earnings',
        kind: 'write',
        scope: 'provide',
        confirm: true,
        annotations: SPEND_OR_DESTROY,
        description:
          'Requests a FLUX payout of provider earnings to an address. Registered only because FLUX_CLOUD_ENABLE_WITHDRAWALS=1. ' +
          'Note: the backend currently accepts withdrawals only from a person signed in with a second factor, so an API key ' +
          'is refused with interactive_required. Without confirm: earnings and limits.',
        inputSchema: {
          network: z.enum(['MAIN', 'ERC20', 'BEP20']),
          address: z.string().min(20).max(100),
          amountUsd: z.number().positive().optional(),
          amountFlux: z.number().positive().optional(),
          confirm: CONFIRM,
          idempotencyKey: IDEMPOTENCY,
        },
      },
      async ({ network, address, amountUsd, amountFlux, confirm, idempotencyKey }) => {
        if (!amountUsd === !amountFlux)
          throw new Error('Give exactly one of amountUsd or amountFlux.');
        if (!confirm)
          return preview('request withdrawal', {
            network,
            address,
            amountUsd,
            amountFlux,
            earnings: pick(await client.get('/provider/earnings', { scope: 'provide' }), [
              'availableUsd',
              'balanceUsd',
              'fluxUsdRate',
              'limits',
              'withdrawal',
            ]),
          });
        return client.post(
          '/provider/withdrawals',
          strip({ network, address, amountUsd, amountFlux }),
          { scope: 'provide', idempotencyKey },
        );
      },
    );
  }
}

/** Where to create a key, for instructions. */
export { API_KEYS_PAGE };
