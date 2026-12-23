import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, type Config } from '../src/config.js';
import { createServer, type ServerOptions } from '../src/server.js';
import { generateIdentity, signMessage } from '@runonflux/flux-apps-sdk';
import { cloudKeyFrom } from '../src/cloud/http-auth.js';
import { keyLabel, redact } from '../src/cloud/redact.js';
import { apiRequestAllowed } from '../src/cloud/tools.js';

const KEY = `flx_${'ab12'.repeat(8)}_${'S3cretPart-'.repeat(5)}`;
const OTHER_KEY = `flx_${'cd34'.repeat(8)}_${'0therSecret_'.repeat(5)}`;
const BASE = 'https://cloud.test/v1';
/** A chain height before v9: specs built from `app` are v8. */
const HEIGHT = 2900000;

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

type Route = (call: Call) => { status?: number; body?: unknown; headers?: Record<string, string> };

/** A fetch that answers from `routes` (first match by "METHOD /path") and records every call. */
function mockFetch(routes: Record<string, Route | unknown>) {
  const calls: Call[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const call: Call = {
      method: init?.method ?? 'GET',
      url: url.toString(),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const path = url.pathname.replace(/^\/v1/, '');
    const key = `${call.method} ${path}`;
    const hit = routes[key];
    if (hit === undefined)
      return new Response(
        JSON.stringify({ error: { code: 'not_found', message: `no mock for ${key}` } }),
        {
          status: 404,
        },
      );
    const answer = typeof hit === 'function' ? (hit as Route)(call) : { body: hit };
    return new Response(answer.body === undefined ? '' : JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json', ...(answer.headers ?? {}) },
    });
  }) as typeof fetch;
  return { impl, calls };
}

function config(env: Record<string, string> = {}): Config {
  return loadConfig({ FLUX_CLOUD_API_URL: BASE, ...env });
}

async function connect(cfg: Config, options: ServerOptions) {
  const server = createServer(cfg, options);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as {
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  };
  const text = result.content.map((c) => c.text).join('\n');
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // clipped output
  }
  return { text, json, isError: result.isError === true };
}

const BALANCE = {
  usd: 42,
  paidUsd: 40,
  promo: { usd: 2 },
  burnUsdPerDay: 1,
  daysCovered: 42,
  state: 'ok',
};

test('stdio mode sends FLUX_CLOUD_API_KEY as a bearer token to the configured base URL', async () => {
  const { impl, calls } = mockFetch({ 'GET /balance': BALANCE });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_get_balance');
  assert.equal(r.isError, false);
  assert.equal(r.json.usd, 42);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, `${BASE}/balance`);
  assert.equal(calls[0]!.headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0]!.headers['flux-organization'], undefined);
  await client.close();
});

test('hosted mode never falls back to a server-side key', async () => {
  const { impl, calls } = mockFetch({ 'GET /balance': BALANCE });
  // A key in the process environment must be ignored when hosted.
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    hosted: true,
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_get_balance');
  assert.equal(r.isError, true);
  assert.equal((r.json.error as Record<string, unknown>).code, 'no_api_key');
  assert.match(
    String((r.json.error as Record<string, unknown>).hint),
    /Authorization: Bearer flx_/,
  );
  assert.equal(calls.length, 0);
  await client.close();
});

test("hosted mode uses the request's own key", async () => {
  const { impl, calls } = mockFetch({ 'GET /balance': BALANCE });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: OTHER_KEY }), {
    hosted: true,
    cloudApiKey: KEY,
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  await call(client, 'cloud_get_balance');
  assert.equal(calls[0]!.headers.authorization, `Bearer ${KEY}`);
  await client.close();
});

test('the hosted server reads only flx_ keys from the MCP request headers', () => {
  const req = (headers: Record<string, string>) => ({ headers }) as unknown as IncomingMessage;
  assert.equal(cloudKeyFrom(req({ authorization: `Bearer ${KEY}` })), KEY);
  assert.equal(cloudKeyFrom(req({ authorization: `bearer ${KEY}` })), KEY);
  assert.equal(cloudKeyFrom(req({ 'x-flux-cloud-api-key': KEY })), KEY);
  assert.equal(
    cloudKeyFrom(req({ 'x-flux-cloud-api-key': KEY, authorization: `Bearer ${OTHER_KEY}` })),
    KEY,
  );
  assert.equal(
    cloudKeyFrom(req({ authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.oauth.token' })),
    undefined,
  );
  assert.equal(cloudKeyFrom(req({ authorization: KEY })), undefined);
  assert.equal(cloudKeyFrom(req({})), undefined);
});

test('keys are redacted from text, errors and tool output', async () => {
  assert.equal(redact(`key ${KEY} here`), 'key flx_[redacted] here');
  assert.equal(redact('Authorization: Bearer abcdefghijkl'), 'Authorization: Bearer [redacted]');
  assert.equal(keyLabel(KEY), 'flx_ab12ab12...');
  assert.ok(!keyLabel(KEY).includes('S3cret'));

  const { impl } = mockFetch({
    'GET /balance': () => ({
      status: 500,
      body: { error: { code: 'internal', message: `boom with ${KEY} inside` } },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_get_balance');
  assert.equal(r.isError, true);
  assert.ok(!r.text.includes(KEY), 'key leaked into the error');
  assert.ok(!r.text.includes('S3cretPart'), 'secret part leaked');
  assert.match(r.text, /flx_\[redacted\]/);

  // A network failure whose message carries the key.
  const failing = (async () => {
    throw new Error(`connect ECONNREFUSED while sending ${KEY}`);
  }) as typeof fetch;
  const client2 = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: failing,
  });
  const r2 = await call(client2, 'cloud_get_balance');
  assert.equal(r2.isError, true);
  assert.ok(!r2.text.includes('S3cretPart'));
  await client.close();
  await client2.close();
});

test('a key that is not shaped like flx_ is refused before any request', async () => {
  const { impl, calls } = mockFetch({ 'GET /balance': BALANCE });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: 'sk-not-a-flux-key-123' }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_get_balance');
  assert.equal((r.json.error as Record<string, unknown>).code, 'invalid_api_key_format');
  assert.ok(!r.text.includes('sk-not-a-flux-key-123'));
  assert.equal(calls.length, 0);
  await client.close();
});

test('renting without confirm only previews; with confirm it rents once, idempotently', async () => {
  const machineId = '11111111-1111-4111-8111-111111111111';
  const { impl, calls } = mockFetch({
    [`GET /compute/machines/${machineId}/quote`]: {
      machineId,
      resources: { gpuIndices: [0], cpuCores: 8, ramMb: 32000, diskGb: 100 },
      pricePerHourUsd: 0.5,
    },
    'GET /balance': BALANCE,
    'POST /compute/rentals': () => ({
      status: 201,
      body: { items: [{ id: 'r1', status: 'pending', machineId, pricePerHourUsd: 0.5 }] },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const args = { machineIds: [machineId], gpuCount: 1, image: 'ubuntu:24.04' };

  const p = await call(client, 'cloud_rent_machine', args);
  assert.equal(p.isError, false);
  assert.equal(p.json.executed, false);
  assert.equal(p.json.confirmRequired, true);
  assert.equal(p.json.totalPricePerHourUsd, 0.5);
  assert.ok(
    calls.every((c) => c.method === 'GET'),
    'a preview must not change anything',
  );

  const r = await call(client, 'cloud_rent_machine', {
    ...args,
    confirm: true,
    idempotencyKey: 'retry-1',
  });
  assert.equal(r.json.executed, true);
  const posts = calls.filter((c) => c.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.headers['idempotency-key'], 'retry-1');
  assert.deepEqual(posts[0]!.body, args);
  await client.close();
});

test('every spending or destroying tool previews without confirm', async () => {
  const rentalId = '22222222-2222-4222-8222-222222222222';
  const { impl, calls } = mockFetch({
    [`GET /compute/rentals/${rentalId}`]: { id: rentalId, status: 'running', pricePerHourUsd: 1 },
    'GET /apps/web': {
      name: 'web',
      state: 'active',
      owner: { address: '1abc', kind: 'org' },
      autoRenew: {},
    },
    'POST /apps/quote': { kind: 'register', priceUsd: 3.5, expireBlocks: 88000 },
    'GET /daemon/getinfo': { status: 'success', data: { blocks: HEIGHT } },
    'GET /app-identities': {
      sso: null,
      org: '1TeamZelid',
      usersToExtend: [],
      depositAddress: 't1x',
    },
    'GET /balance': BALANCE,
    'GET /endpoints/33333333-3333-4333-8333-333333333333': { id: 'e', name: 'e' },
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const app = {
    name: 'web',
    components: [
      { image: 'nginx:1.27-alpine', ports: [{ containerPort: 80 }], cpu: 0.5, ram: 500, hdd: 2 },
    ],
  };
  const previews: Array<[string, Record<string, unknown>]> = [
    ['cloud_stop_rental', { rentalId }],
    ['cloud_destroy_rental', { rentalId }],
    ['cloud_start_rental', { rentalId }],
    ['cloud_renew_app', { name: 'web' }],
    ['cloud_release_app', { name: 'web' }],
    ['cloud_transfer_app', { name: 'web', to: 'org' }],
    ['cloud_set_app_auto_renew', { name: 'web', enabled: true }],
    ['cloud_deploy_app', { app }],
    ['cloud_delete_endpoint', { endpointId: '33333333-3333-4333-8333-333333333333' }],
    ['cloud_run_endpoint_job', { endpointId: '33333333-3333-4333-8333-333333333333', input: {} }],
  ];
  for (const [name, args] of previews) {
    const r = await call(client, name, args);
    assert.equal(r.isError, false, `${name}: ${r.text}`);
    assert.equal(r.json.executed, false, name);
    assert.equal(r.json.confirmRequired, true, name);
  }
  // The only POST allowed in previews is the price quote, which changes nothing.
  const changing = calls.filter((c) => c.method !== 'GET' && !c.url.endsWith('/apps/quote'));
  assert.deepEqual(changing, []);
  await client.close();
});

test('deploy with signer auto uses the custodial team identity when there is one', async () => {
  const { impl, calls } = mockFetch({
    'GET /daemon/getinfo': { status: 'success', data: { blocks: HEIGHT } },
    'GET /app-identities': {
      sso: null,
      org: '1TeamZelid',
      usersToExtend: [],
      depositAddress: 't1x',
    },
    'POST /apps': () => ({
      status: 201,
      body: {
        id: 'op1',
        appId: 'a1',
        kind: 'register',
        signer: 'org',
        state: 'submitted',
        priceUsd: 3.5,
      },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_deploy_app', {
    app: {
      name: 'web',
      components: [{ image: 'nginx:1.27-alpine', cpu: 0.5, ram: 500, hdd: 2 }],
    },
    confirm: true,
  });
  assert.equal(r.isError, false, r.text);
  const post = calls.find((c) => c.method === 'POST' && c.url.endsWith('/apps'))!;
  const body = post.body as { signer: string; spec: { owner: string; name: string } };
  assert.equal(body.signer, 'org');
  assert.equal(body.spec.owner, '', 'the custodial signer fills in its own owner');
  assert.equal(body.spec.name, 'web');
  await client.close();
});

test('a wallet operation is signed with the local Flux ID when it is the one asked for', async () => {
  const id = generateIdentity();
  let signature = '';
  const message = 'fluxappregister1{"name":"web"}1700000000000';
  const { impl } = mockFetch({
    'GET /daemon/getinfo': { status: 'success', data: { blocks: HEIGHT } },
    'GET /app-identities': { sso: null, org: null, usersToExtend: [], depositAddress: 't1x' },
    'POST /apps': () => ({
      status: 201,
      body: {
        id: '44444444-4444-4444-8444-444444444444',
        kind: 'register',
        signer: 'wallet',
        state: 'awaiting_signature',
        message,
        signerAddress: id.zelid,
      },
    }),
    'POST /apps/web/ops/44444444-4444-4444-8444-444444444444/signature': (c) => {
      signature = (c.body as { signature: string }).signature;
      return {
        body: { id: '44444444-4444-4444-8444-444444444444', state: 'signed', signer: 'wallet' },
      };
    },
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY, FLUX_ID_PRIVATE_KEY: id.wif }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_deploy_app', {
    app: { name: 'web', components: [{ image: 'nginx:1.27-alpine', cpu: 0.5, ram: 500, hdd: 2 }] },
    confirm: true,
  });
  assert.equal(r.isError, false, r.text);
  assert.equal((r.json.operation as Record<string, unknown>).state, 'signed');
  // Bitcoin message signatures are deterministic (RFC 6979): the same key and message sign the same.
  assert.equal(signature, signMessage(message, id.wif));
  assert.ok(!r.text.includes(id.wif));
  await client.close();
});

test('a missing scope is named in the error', async () => {
  const rentalId = '55555555-5555-4555-8555-555555555555';
  const { impl } = mockFetch({
    [`POST /compute/rentals/${rentalId}/stop`]: () => ({
      status: 403,
      body: { error: { code: 'forbidden', message: 'This key lacks the rent scope' } },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_stop_rental', { rentalId, confirm: true });
  assert.equal(r.isError, true);
  const error = r.json.error as Record<string, unknown>;
  assert.equal(error.status, 403);
  assert.equal(error.code, 'forbidden');
  assert.equal(error.message, 'This key lacks the rent scope');
  assert.equal(error.missingScope, 'rent');
  assert.match(String(error.hint), /"rent" scope/);
  await client.close();
});

test('the organisation guard is sent and a mismatch is explained', async () => {
  const org = '66666666-6666-4666-8666-666666666666';
  const { impl, calls } = mockFetch({
    'GET /apps': () => ({
      status: 403,
      body: {
        error: {
          code: 'key_organization_mismatch',
          message:
            'This API key belongs to another organisation: leave the organisation out, or use its own key',
        },
      },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY, FLUX_CLOUD_ORGANIZATION: org }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_list_apps');
  assert.equal(calls[0]!.headers['flux-organization'], org);
  assert.equal(r.isError, true);
  const error = r.json.error as Record<string, unknown>;
  assert.equal(error.code, 'key_organization_mismatch');
  assert.match(String(error.hint), /FLUX_CLOUD_ORGANIZATION/);
  await client.close();
});

test('rate limits pass Retry-After through', async () => {
  const { impl } = mockFetch({
    'GET /balance': () => ({
      status: 429,
      body: { error: { code: 'rate_limited', message: 'Too many requests; try again in 7 s' } },
      headers: { 'retry-after': '7' },
    }),
  });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_get_balance');
  assert.equal((r.json.error as Record<string, unknown>).retryAfterSeconds, 7);
  await client.close();
});

test('cloud_api_request reads only allow-listed GET paths', async () => {
  for (const good of [
    '/compute/pricing',
    '/me',
    '/orgs/abc/members',
    '/compute/rentals/x/telemetry',
    '/apps/web',
  ])
    assert.ok(apiRequestAllowed(good), good);
  for (const bad of [
    '/admin/users',
    '/auth/wallet',
    '/dev/crypto/run',
    '/webhook-endpoints',
    '/invoices/x/pdf',
    '/compute/rentals/x/logs/stream',
    '/compute/events',
    '/provider/bank-payouts',
    '/me/../admin/users',
    '/balance?x=1',
    '/openapi.json',
    'https://evil.example/v1/me',
    '/metrics',
  ])
    assert.ok(!apiRequestAllowed(bad), bad);

  const { impl, calls } = mockFetch({ 'GET /compute/pricing': { platformPct: 20 } });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const ok = await call(client, 'cloud_api_request', { path: '/compute/pricing' });
  assert.equal(ok.json.platformPct, 20);
  const refused = await call(client, 'cloud_api_request', { path: '/admin/users' });
  assert.equal(refused.isError, true);
  assert.equal((refused.json.error as Record<string, unknown>).code, 'path_not_allowed');
  assert.equal(calls.length, 1);
  assert.ok(calls.every((c) => c.method === 'GET'));
  await client.close();
});

test('withdrawals are off unless FLUX_CLOUD_ENABLE_WITHDRAWALS is set; top-ups are never exposed', async () => {
  const names = async (env: Record<string, string>) => {
    const client = await connect(config(env), { toolsets: ['cloud'] });
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((t) => t.name);
  };
  const off = await names({});
  assert.ok(!off.includes('cloud_request_withdrawal'));
  assert.ok(!off.some((n) => /top_?up/.test(n)));
  const on = await names({ FLUX_CLOUD_ENABLE_WITHDRAWALS: '1' });
  assert.ok(on.includes('cloud_request_withdrawal'));
});

test('cloud tools are annotated, and the read-only toolset has no write tools', async () => {
  const client = await connect(config(), { toolsets: ['cloud'] });
  const { tools } = await client.listTools();
  await client.close();
  const cloud = tools.filter((t) => t.name.startsWith('cloud_'));
  assert.ok(cloud.length >= 40, `only ${cloud.length} cloud tools`);
  for (const t of cloud) {
    assert.equal(typeof t.annotations?.readOnlyHint, 'boolean', t.name);
    const confirmable = Object.keys(
      (t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {},
    ).includes('confirm');
    if (confirmable) assert.equal(t.annotations?.readOnlyHint, false, t.name);
  }

  const reader = await connect(config(), { toolsets: ['cloud-read'] });
  const readTools = (await reader.listTools()).tools;
  await reader.close();
  assert.ok(readTools.length > 10);
  for (const t of readTools) assert.equal(t.annotations?.readOnlyHint, true, t.name);
});

test('without a Flux ID, an invalid app description is still refused before it is sent', async () => {
  const { impl, calls } = mockFetch({ 'GET /daemon/getinfo': { data: { blocks: HEIGHT } } });
  const client = await connect(config({ FLUX_CLOUD_API_KEY: KEY }), {
    toolsets: ['cloud'],
    fetchImpl: impl,
  });
  const r = await call(client, 'cloud_quote_app', {
    app: {
      name: 'probe',
      components: [
        { image: 'nginx:1', cpu: 1, ram: 1000, hdd: 5, ports: [{ containerPort: 80, port: 22 }] },
      ],
    },
  });
  assert.equal(r.isError, true);
  assert.match(r.text, /port 22 is reserved/);
  assert.ok(calls.every((c) => c.url.includes('/daemon/getinfo')));
  await client.close();
});
