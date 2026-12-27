import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PublishedSpec } from '@runonflux/flux-apps-sdk';
import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
} from 'node:crypto';
import utxolib from '@runonflux/utxo-lib';
import {
  Chain,
  TransportEnvelope,
  V9_ACTIVATION,
  appPaymentAddress,
  buildTransportAad,
} from '@runonflux/flux-spec';
import { TestTransportNode } from '@runonflux/flux-spec-crypto/testing';
import { computeMessageHash, computeMessageHashV2 } from '@runonflux/flux-spec-backend';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, type Config } from '../src/config.js';
import { generateIdentity, paymentSignerFromWif } from '@runonflux/flux-apps-sdk';
import { createServer } from '../src/server.js';
import { MAINNET, buildSpecification, signedForm, registeredSpec } from '../src/spec.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AppSpec = Record<string, any>;

const HEIGHT = 2900000;
/** A height the network accepts v9 specs at. */
const V9_HEIGHT = 3300000;
/** Mainnet's rules, with v9 scheduled below V9_HEIGHT. */
const V9_CHAIN = Chain.HARNESS.withActivations([[V9_ACTIVATION, 3000000]]);

/** What the fake node serves at GET /v2/apps/prices: launch prices, $0.0653 FLUX and launch modifiers. */
const IN_FORCE = {
  pricedAt: { time: 1_800_000_000, height: V9_HEIGHT + 1 },
  prices: {
    cpuRate: 142857,
    memoryRate: 47619,
    storageRate: 19048,
    stdPortRate: 0,
    premPortRate: 1904762,
    staticIpRate: 1904762,
    minPrice: 942857,
    minPriceFluxSats: 1000000,
    standardPeriodSeconds: 2640000,
  },
  fluxUsdPriceE4: 653,
  modifiers: {
    fiatMarkupBp: 500,
    updateDiscountBp: 1000,
    durationBucket1MinSeconds: 7776000,
    durationBucket1DiscountBp: 300,
    durationBucket2MinSeconds: 15552000,
    durationBucket2DiscountBp: 600,
    durationBucket3MinSeconds: 31536000,
    durationBucket3DiscountBp: 1200,
    instanceTier1Breakpoint: 10,
    instanceTier1SurchargeBp: 500,
    instanceTier2Breakpoint: 25,
    instanceTier2SurchargeBp: 1000,
    instanceTier3Breakpoint: 50,
    instanceTier3SurchargeBp: 1500,
  },
};

/** A v9 message as the /v2 routes take it. */
interface V2Message {
  type: string;
  appSpecification: Record<string, unknown>;
  contentHash: string;
  timestamp: number;
}
const START = { chain: MAINNET, height: HEIGHT };
/** One day of 30-second blocks after HEIGHT. */
const TIP = { height: HEIGHT + 2880, time: 1790000000 };

/** A signed message as a node's submission route takes it. */
interface Submitted {
  type: string;
  version: number;
  appSpecification: Record<string, unknown>;
  timestamp: number;
  contentHash?: string;
  extend?: boolean;
  signature: string;
}

/**
 * One FluxOS node and explorer, as far as planning a deployment reaches them.
 * It holds the RSA key private apps are sealed to, opens what it is sent the
 * way FluxOS does, and records every specification it is asked to verify.
 */
async function fakeNode(
  published: PublishedSpec | null,
  privateContent?: object,
  owned: PublishedSpec[] = [],
  reformat: (spec: AppSpec) => AppSpec = (spec) => spec,
  deploymentAddress = 't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX',
  /**
   * The chain height the node reports, the ArcaneOS transport key it offers and
   * opens with, and the owner that registered the app when it changed hands.
   */
  network: { height?: number; transport?: TestTransportNode; registeredBy?: string } = {},
) {
  const height = network.height ?? HEIGHT;
  const routes: string[] = [];
  const sent: string[] = [];
  const opened: Array<Record<string, unknown>> = [];
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const verified: AppSpec[] = [];
  const broadcast: string[] = [];
  const hashes: string[] = [];
  /** The hash FluxOS gives a submitted message, recorded as it is answered. */
  const hashOf = (message: Submitted) => {
    const hash =
      message.contentHash === undefined
        ? computeMessageHash(
            message.type,
            message.version,
            message.appSpecification,
            message.timestamp,
            message.signature,
          )
        : computeMessageHashV2(
            message.type,
            message.version,
            message.contentHash,
            message.timestamp,
            message.extend!,
            message.signature,
          );
    hashes.push(hash);
    return hash;
  };
  const unwrap = (wrapped: Buffer) =>
    Buffer.from(
      privateDecrypt(
        { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
        wrapped,
      ).toString('utf8'),
      'base64',
    );
  const open = (blob: string) => {
    const raw = Buffer.from(blob, 'base64');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      unwrap(raw.subarray(0, 256)),
      raw.subarray(256, 268),
    );
    decipher.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([
      decipher.update(raw.subarray(268, raw.length - 16)),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString('utf8')) as { compose: unknown[]; contacts: string[] };
  };
  const forSession = (aesKey: Buffer, plaintext: string) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', aesKey, nonce);
    const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64');
  };
  const read = async (req: IncomingMessage) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    if (text) sent.push(text);
    return text ? (JSON.parse(text) as AppSpec) : undefined;
  };
  /** A sealed v9 message's spec, opened as an ArcaneOS node opens it. */
  const openSealed = async (message: V2Message) => {
    const sealed = message.appSpecification as { transportEncrypted?: unknown };
    if (!network.transport || !sealed.transportEncrypted) return;
    const plaintext = await network.transport.open({
      envelope: TransportEnvelope.fromJSON(sealed.transportEncrypted),
      aad: buildTransportAad({
        contentHash: message.contentHash,
        timestamp: message.timestamp,
        type: message.type,
      }),
    });
    opened.push(JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>);
  };
  const server = createHttpServer(async (req, res) => {
    const url = req.url ?? '';
    const reply = (data: unknown, status = 'success') => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status, data }));
    };
    const body = await read(req);
    routes.push(url);
    const v2 = (status: number, payload: object) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ...payload, meta: { requestId: 'r' } }));
    };
    if (url.startsWith('/v2/') && body) await openSealed(body as unknown as V2Message);
    if (url === '/v2/apps/prices') return v2(200, { data: IN_FORCE });
    if (url === '/v2/apps/verifications') {
      return v2(200, {
        data: { appSpecification: (body as unknown as V2Message).appSpecification },
      });
    }
    if (url === '/v2/apps/quotes') {
      const message = body as unknown as V2Message;
      return v2(200, {
        data: {
          fee: '123456789',
          usd: 4.99,
          fiatMarkupBp: 500,
          payBy: message.timestamp + 3600000,
        },
      });
    }
    if (url === '/v2/apps/submissions')
      return v2(201, { data: { hash: hashOf(body as unknown as Submitted) } });
    if (url.startsWith('/apps/transportpubkey/') && network.transport) {
      const { pathname, searchParams } = new URL(url, 'http://node');
      return reply({
        status: 'ok',
        ...network.transport.offer({
          appName: decodeURIComponent(pathname.split('/').pop()!),
          fluxID: searchParams.get('fluxid')!,
        }),
      });
    }
    if (url.startsWith('/api/addr/')) {
      return res.end(
        JSON.stringify([{ txid: 'b'.repeat(64), vout: 0, satoshis: 50e8, confirmations: 10 }]),
      );
    }
    if (url === '/api/tx/send') {
      broadcast.push((body as unknown as { rawtx: string }).rawtx);
      return res.end(JSON.stringify({ txid: 'e'.repeat(64) }));
    }
    if (url === '/apps/appregister' || url === '/apps/appupdate')
      return reply(hashOf(body as unknown as Submitted));
    if (url === '/daemon/getinfo') return reply({ blocks: height });
    if (url === '/daemon/getzelnodecount') return reply({ total: 1, stable: 1 });
    if (url === '/daemon/getblockchaininfo') return reply({ bestblockhash: 'tip' });
    if (url === '/daemon/getblockheader/tip') return reply({ height: TIP.height, time: TIP.time });
    if (url === '/apps/locations') return reply([]);
    if (url.startsWith('/apps/globalappsspecifications')) return reply(owned);
    if (url === '/apps/getpublickey') return reply(pem);
    if (url === '/apps/deploymentinformation') {
      return reply({
        address: deploymentAddress,
        price: [
          {
            height: -1,
            cpu: 0.03,
            ram: 0.01,
            hdd: 0.004,
            minPrice: 0.01,
            port: 0.4,
            scope: 0.8,
            staticip: 0.4,
          },
        ],
      });
    }
    if (url === '/apps/calculatefiatandfluxprice')
      return reply({ usd: 1, flux: 20, fluxDiscount: 5 });
    if (url.startsWith('/apps/verifyapp')) {
      verified.push(body!);
      return reply(body!.enterprise ? body : reformat(signedForm(body!, MAINNET)));
    }
    // The owner of the app's latest registration, whose node key wraps the view key.
    if (published && url === `/apps/apporiginalowner/${published.name}`)
      return reply(network.registeredBy ?? published.owner);
    if (published && url === `/apps/appspecifications/${published.name}/true`) {
      const aesKey = unwrap(Buffer.from(String(req.headers['enterprise-key']), 'base64'));
      return reply({
        ...published,
        enterprise: forSession(aesKey, JSON.stringify(privateContent)),
      });
    }
    if (published && url === `/apps/appspecifications/${published.name}`) return reply(published);
    return reply({ message: 'not found' }, 'error');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    base,
    verified,
    broadcast,
    routes,
    sent,
    opened,
    open,
    hashes,
    close: () => new Promise((r) => server.close(r)),
  };
}

function configFor(base: string): Config {
  return loadConfig({
    FLUX_API_URL: base,
    FLUX_NODE_URL: base,
    FLUX_EXPLORER_URLS: base,
    FLUX_ID_PRIVATE_KEY: OWNER.wif,
    FLUX_PAYMENT_PRIVATE_KEY: generateIdentity().wif,
  });
}

/** `configFor`, on a chain that schedules v9. */
const v9ConfigFor = (base: string): Config => ({ ...configFor(base), chain: V9_CHAIN });

const OWNER = generateIdentity();

const app = (): AppSpec =>
  buildSpecification(
    {
      name: 'vault',
      owner: OWNER.zelid,
      components: [
        {
          image: 'ghcr.io/x/vault:1',
          cpu: 0.5,
          ram: 500,
          hdd: 5,
          env: { TOKEN: 's3cr3t' },
          ports: [{ containerPort: 8200, port: 31820 }],
        },
      ],
      contacts: ['ops@example.com'],
    },
    START,
  );

async function callTool(config: Config, name: string, args: Record<string, unknown>) {
  const server = createServer(config);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const result = (await client.callTool({ name, arguments: args })) as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  await client.close();
  return { isError: result.isError === true, body: JSON.parse(result.content[0]!.text) };
}

test('generated keys name the payment address the configured chain pays from', async () => {
  const config = loadConfig({
    FLUX_CHAIN: 'labnet',
    FLUX_API_URL: 'http://127.0.0.1:1',
    FLUX_EXPLORER_URLS: 'http://127.0.0.1:1',
  });
  const { isError, body } = await callTool(config, 'flux_generate_keys', {});
  assert.equal(isError, false);
  assert.match(body.payment.address, /^tm/);
  assert.equal(
    paymentSignerFromWif(body.payment.privateKeyWif, config.chain).address,
    body.payment.address,
  );
});

test('cancelling a public app submits the cancellation its specification names', async () => {
  const published: PublishedSpec = { ...app(), hash: 'a'.repeat(64), height: HEIGHT };
  const node = await fakeNode(published);
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_cancel_app', {
      name: 'vault',
    });
    assert.equal(isError, false, JSON.stringify(body));
    const expected = registeredSpec(published, MAINNET)
      .spec.cancellation()
      .toCanonical() as unknown as AppSpec;
    const [submitted] = node.verified;
    assert.ok(expected.expire < published.expire);
    assert.equal(submitted!.expire, expected.expire);
    assert.deepEqual(submitted!.compose, published.compose);
    const registered = registeredSpec(published, MAINNET);
    assert.deepEqual(body.term.now.expiresAt, registered.expiresAt());
    assert.deepEqual(
      body.term.afterCancel.expiresAt,
      registered.spec.cancellation().expiresAt({ registeredAt: TIP.height, height: TIP.height }),
    );
    assert.ok(body.term.afterCancel.expiresAt.height < body.term.now.expiresAt.height);
    assert.equal('priceUsdPerMonth' in body.price, false);
  } finally {
    await node.close();
  }
});

test("a transfer plans an update naming the new owner, keeping the spec; another owner's app is refused", async () => {
  const published: PublishedSpec = { ...app(), hash: 'f'.repeat(64), height: HEIGHT };
  const node = await fakeNode(published);
  const next = generateIdentity();
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_transfer_app', {
      name: 'vault',
      newOwner: next.zelid,
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.executed, false);
    assert.equal(body.from, OWNER.zelid);
    assert.equal(body.to, next.zelid);
    const [submitted] = node.verified;
    assert.equal(submitted!.owner, next.zelid);
    assert.deepEqual(submitted!.compose, published.compose);
    assert.equal(submitted!.expire, published.expire);
  } finally {
    await node.close();
  }
  const theirs = await fakeNode({ ...published, owner: next.zelid });
  try {
    const { isError, body } = await callTool(configFor(theirs.base), 'flux_transfer_app', {
      name: 'vault',
      newOwner: generateIdentity().zelid,
    });
    assert.equal(isError, true);
    assert.match(body.error, new RegExp(`vault is owned by ${next.zelid}`));
    assert.deepEqual(theirs.verified, []);
  } finally {
    await theirs.close();
  }
});

test('cancelling a private app reads it as its owner and seals the cancellation to the node key', async () => {
  const cleartext = app();
  const published: PublishedSpec = {
    ...cleartext,
    compose: [],
    contacts: [],
    enterprise: 'c2VhbGVk',
    hash: 'b'.repeat(64),
    height: HEIGHT,
  };
  const node = await fakeNode(published, {
    compose: cleartext.compose,
    contacts: cleartext.contacts,
  });
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_cancel_app', {
      name: 'vault',
    });
    assert.equal(isError, false, JSON.stringify(body));
    const [submitted] = node.verified;
    assert.deepEqual(submitted!.compose, []);
    assert.ok(submitted!.expire < cleartext.expire);
    const opened = node.open(submitted!.enterprise);
    assert.deepEqual(opened.compose, cleartext.compose);
    assert.deepEqual(opened.contacts, cleartext.contacts);
  } finally {
    await node.close();
  }
});

test('listed apps count their days left from the chain tip, and a spec flux-spec cannot read is reported', async () => {
  const published: PublishedSpec = { ...app(), hash: 'c'.repeat(64), height: HEIGHT };
  const unreadable = { ...published, name: 'future', version: 99 };
  const node = await fakeNode(null, undefined, [published, unreadable]);
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_list_my_apps', {});
    assert.equal(isError, false, JSON.stringify(body));
    const [vault, future] = body.apps;
    // A one-month term bought at HEIGHT, one day in.
    const remaining = registeredSpec(published, MAINNET).remainingSeconds(TIP.time, TIP.height);
    assert.equal(vault.daysLeft, Number((remaining / 86400).toFixed(1)));
    assert.ok(vault.daysLeft > 29 && vault.daysLeft < 30);
    assert.deepEqual(vault.expiresAt, { height: HEIGHT + published.expire });
    assert.match(future.error, /flux-spec cannot read this specification: .*version 99/);
  } finally {
    await node.close();
  }
});

test('the deploy tool pays the network address with the message hash last, and warns about data without a sync mode', async () => {
  const node = await fakeNode(null);
  try {
    const spec = {
      ...app(),
      compose: app().compose.map((c) => ({ ...c, containerData: '/data' })),
    };
    const { isError, body } = await callTool(configFor(node.base), 'flux_deploy_app', {
      spec,
      confirm: true,
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.result.deploymentAddress, 't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX');
    assert.ok(body.warnings.some((w: string) => w.includes('no sync mode')));
    const network = utxolib.networks.flux;
    const outs = utxolib.Transaction.fromHex(node.broadcast[0]!, network).outs;
    assert.equal(
      utxolib.address.fromOutputScript(outs[0]!.script, network),
      't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX',
    );
    assert.equal(
      Buffer.from(utxolib.script.nullData.output.decode(outs.at(-1)!.script)).toString('utf8'),
      node.hashes[0],
    );
  } finally {
    await node.close();
  }
});

test("the deploy tool keeps an updated app's end date, and buys the spec's term when asked to renew", async () => {
  const term = (app() as { expire: number }).expire;
  const published = { ...app(), hash: 'a'.repeat(64), height: HEIGHT - 1000 } as PublishedSpec;
  for (const [renew, expire] of [
    [false, term - 1000],
    [true, term],
  ] as const) {
    const node = await fakeNode(published);
    try {
      const { isError, body } = await callTool(configFor(node.base), 'flux_deploy_app', {
        spec: app(),
        renew,
      });
      assert.equal(isError, false, JSON.stringify(body));
      assert.equal((node.verified[0] as { expire?: number }).expire, expire, `renew ${renew}`);
    } finally {
      await node.close();
    }
  }
});

test('a quote for a renewal prices the new term, as the deploy that follows buys it', async () => {
  const term = (app() as { expire: number }).expire;
  const published = { ...app(), hash: 'a'.repeat(64), height: HEIGHT - 1000 } as PublishedSpec;
  for (const [renew, expire] of [
    [false, term - 1000],
    [true, term],
  ] as const) {
    const node = await fakeNode(published);
    try {
      const { isError, body } = await callTool(configFor(node.base), 'flux_quote_app', {
        spec: app(),
        renew,
      });
      assert.equal(isError, false, JSON.stringify(body));
      assert.equal((node.verified[0] as { expire?: number }).expire, expire, `renew ${renew}`);
    } finally {
      await node.close();
    }
  }
});

test("an executed update's next step names the hash it replaces", async () => {
  const published = { ...app(), hash: 'a'.repeat(64), height: HEIGHT - 1000 } as PublishedSpec;
  const node = await fakeNode(published);
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_deploy_app', {
      spec: app(),
      renew: true,
      confirm: true,
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.match(body.next, new RegExp(`previousHash "${'a'.repeat(64)}"`));
  } finally {
    await node.close();
  }
});

test('an app whose version states no term is cancelled as v8, and a transfer of it is refused', async () => {
  const [component] = app().compose as [Record<string, unknown>];
  const base = { name: 'vault', description: 'An old app', owner: OWNER.zelid, instances: 3 };
  const fields = {
    repotag: component.repotag,
    ports: component.ports,
    containerPorts: component.containerPorts,
    domains: [''],
    commands: [],
    containerData: '/data',
    cpu: 0.5,
    ram: 500,
    hdd: 5,
    tiered: false,
  };
  const composed = { ...fields, name: 'web', description: 'web', environmentParameters: ['A=1'] };
  const olds = [
    { ...base, ...fields, version: 3, enviromentParameters: ['A=1'] },
    { ...base, version: 4, compose: [composed] },
    { ...base, version: 5, compose: [composed], contacts: ['ops@example.com'], geolocation: [] },
  ];
  for (const old of olds) {
    const node = await fakeNode({ ...old, hash: 'd'.repeat(64), height: HEIGHT } as never);
    try {
      const cancel = await callTool(configFor(node.base), 'flux_cancel_app', { name: 'vault' });
      assert.equal(cancel.isError, false, `v${old.version}: ${JSON.stringify(cancel.body)}`);
      const [submitted] = node.verified;
      assert.equal(submitted!.version, 8);
      assert.equal(submitted!.compose[0].name, old.version === 3 ? 'vault' : 'web');
      assert.deepEqual(submitted!.compose[0].environmentParameters, ['A=1']);
      assert.ok(submitted!.expire < app().expire);
      const transfer = await callTool(configFor(node.base), 'flux_transfer_app', {
        name: 'vault',
        newOwner: generateIdentity().zelid,
      });
      assert.equal(transfer.isError, true);
      assert.match(transfer.body.error, /Update it to v8/);
    } finally {
      await node.close();
    }
  }
});

test('a private app that changed owner is read with the key of the owner that registered it, and sealed for the current one', async () => {
  const cleartext = app();
  const registeredBy = generateIdentity().zelid;
  const node = await fakeNode(
    {
      ...cleartext,
      compose: [],
      contacts: [],
      enterprise: 'c2VhbGVk',
      hash: 'b'.repeat(64),
      height: HEIGHT,
    } as PublishedSpec,
    { compose: cleartext.compose, contacts: cleartext.contacts },
    [],
    undefined,
    undefined,
    { registeredBy },
  );
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_cancel_app', {
      name: 'vault',
    });
    assert.equal(isError, false, JSON.stringify(body));
    const asked = node.sent
      .map((s) => JSON.parse(s))
      .filter((b) => b.owner && b.name && !b.version);
    assert.deepEqual(
      asked.map((b) => b.owner),
      [registeredBy, OWNER.zelid],
    );
  } finally {
    await node.close();
  }
});

test('the deploy tool lists each problem flux-spec finds in a specification', async () => {
  const node = await fakeNode(null);
  try {
    const spec = { ...app(), compose: app().compose.map((c) => ({ ...c, cpu: 0.05 })) };
    const { isError, body } = await callTool(configFor(node.base), 'flux_deploy_app', { spec });
    assert.equal(isError, true);
    assert.match(body.error, /^Specification is not valid:\n- /);
    assert.match(body.error, /cpu/i);
    assert.equal(node.verified.length, 0);
  } finally {
    await node.close();
  }
});

/** A node at a height the network accepts v9 at, asking for the network's payment address there. */
const v9Node = () =>
  fakeNode(null, undefined, [], undefined, appPaymentAddress(MAINNET, V9_HEIGHT), {
    height: V9_HEIGHT,
  });

/** A v9 document as an agent writes it: only what has no default, and no owner. */
const v9App = (component: Record<string, unknown> = {}) => ({
  version: 9,
  name: 'vault9',
  description: 'A v9 app',
  instances: 3,
  ttl: 2592000,
  contacts: { email: ['ops@example.com'] },
  components: {
    web: {
      name: 'web',
      description: 'Web',
      image: 'nginx:1.27',
      cpu: 0.5,
      memory: 300,
      rootFsGb: 2,
      ports: { http: { containerPort: 80, hostPort: 31000 } },
      ...component,
    },
  },
});

test('once the network accepts v9, build_spec refuses and points to the v9 guide', async () => {
  const node = await fakeNode(null, undefined, [], undefined, undefined, { height: V9_HEIGHT });
  try {
    const { isError, body } = await callTool(v9ConfigFor(node.base), 'flux_build_spec', {
      name: 'shop',
      components: [{ image: 'nginx:1.27', cpu: 0.5, ram: 500, hdd: 5 }],
    });
    assert.equal(isError, true);
    assert.match(body.error, /accepts v9 specs from height 3300000: write a v9 document/);
    assert.match(body.error, /flux:\/\/guide\/spec-format-v9/);
  } finally {
    await node.close();
  }
});

test('below the v9 height, build_spec writes a v8 spec', async () => {
  const node = await fakeNode(null);
  try {
    const { isError, body } = await callTool(configFor(node.base), 'flux_build_spec', {
      name: 'shop',
      components: [{ image: 'nginx:1.27', cpu: 0.5, ram: 500, hdd: 5 }],
    });
    assert.equal(isError, false);
    assert.equal(body.spec.version, 8);
    assert.equal(body.valid, true);
  } finally {
    await node.close();
  }
});

test('a v9 document is verified and priced on the v2 routes, never the v1 ones', async () => {
  const node = await v9Node();
  try {
    const validated = await callTool(configFor(node.base), 'flux_validate_spec', { spec: v9App() });
    assert.equal(validated.isError, false, JSON.stringify(validated.body));
    assert.equal(validated.body.valid, true);
    assert.equal(validated.body.action, 'register');
    assert.equal(validated.body.spec.version, 9);
    assert.equal(validated.body.spec.owner, OWNER.zelid, 'owned by the configured Flux ID');
    assert.equal(validated.body.spec.components.web.init, true, "flux-spec's defaults filled in");

    const quoted = await callTool(configFor(node.base), 'flux_quote_app', { spec: v9App() });
    assert.equal(quoted.isError, false, JSON.stringify(quoted.body));
    assert.equal(quoted.body.payFlux, 1.23456789);

    assert.ok(node.routes.includes('/v2/apps/verifications'));
    assert.ok(node.routes.includes('/v2/apps/quotes'));
    assert.equal(node.routes.filter((r) => r.startsWith('/apps/verifyapp')).length, 0);
    assert.equal(node.routes.filter((r) => r === '/apps/calculatefiatandfluxprice').length, 0);
  } finally {
    await node.close();
  }
});

test('a v9 registry login is refused in the clear and judged by the private rules when private', async () => {
  const node = await v9Node();
  try {
    const spec = v9App({ imageAuth: 'registryuser:hunter2' });
    const clear = await callTool(configFor(node.base), 'flux_validate_spec', {
      spec,
      network: false,
    });
    assert.equal(clear.body.valid, false);
    assert.match(clear.body.errors.join('\n'), /imageAuth requires an encrypted spec/);
    const sealed = await callTool(configFor(node.base), 'flux_validate_spec', {
      spec,
      private: true,
      network: false,
    });
    assert.equal(sealed.body.valid, true, JSON.stringify(sealed.body));
  } finally {
    await node.close();
  }
});

test("a private v9 deploy reaches the node only sealed, opens there to the owner's spec, and is paid", async () => {
  const transport = await TestTransportNode.create({ name: 'mcp-test' });
  const node = await fakeNode(
    null,
    undefined,
    [],
    undefined,
    appPaymentAddress(transport.chain, V9_HEIGHT),
    { height: V9_HEIGHT, transport },
  );
  const MARKER = 'registryuser:hunter2';
  try {
    const config = { ...configFor(node.base), chain: transport.chain };
    const { isError, body } = await callTool(config, 'flux_deploy_app', {
      spec: v9App({ imageAuth: MARKER }),
      private: true,
      confirm: true,
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.executed, true);
    assert.ok(node.routes.includes('/v2/apps/submissions'));
    for (const text of node.sent)
      assert.equal(text.includes(MARKER), false, 'nothing private in the clear');
    assert.ok(node.opened.length > 0);
    for (const spec of node.opened) {
      assert.equal((spec.components as { web: { imageAuth: string } }).web.imageAuth, MARKER);
    }
    const outs = utxolib.Transaction.fromHex(node.broadcast[0]!, utxolib.networks.flux).outs;
    assert.equal(outs[0]!.value, 123456789);
  } finally {
    await node.close();
  }
});

test('the network info names the spec version the network takes', async () => {
  for (const [height, version] of [
    [HEIGHT, 8],
    [V9_HEIGHT, 9],
  ] as const) {
    const node = await fakeNode(null, undefined, [], undefined, undefined, { height });
    try {
      const { body } = await callTool(v9ConfigFor(node.base), 'flux_get_network_info', {});
      assert.equal(body.specVersion, version, String(height));
    } finally {
      await node.close();
    }
  }
});

test('under v9 the rate card and reference prices come from the prices in force', async () => {
  const node = await v9Node();
  try {
    const config = { ...v9ConfigFor(node.base), statsUrl: node.base, ratesUrl: node.base };
    const { isError, body } = await callTool(config, 'flux_get_pricing', {});
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.specVersion, 9);
    assert.deepEqual(body.ratesMicrodollars, IN_FORCE.prices);
    assert.deepEqual(body.modifiers, IN_FORCE.modifiers);
    assert.equal(body.fluxUsdRate, 0.0653);
    assert.equal(body.examples.length, 4);
    for (const example of body.examples) {
      assert.equal(example.source, 'prices-in-force', example.size);
      assert.ok(example.payFlux > 0, example.size);
      assert.ok(example.priceUsd > 0, example.size);
    }
    const flux = body.examples.map((e: { payFlux: number }) => e.payFlux);
    assert.deepEqual(
      [...flux].sort((a, b) => a - b),
      flux,
      'bigger sizes cost more',
    );
    assert.ok(node.routes.includes('/v2/apps/prices'));
    assert.equal(node.routes.filter((r) => r === '/apps/calculatefiatandfluxprice').length, 0);
    assert.equal(node.routes.filter((r) => r === '/apps/getappspecsusdprice').length, 0);
  } finally {
    await node.close();
  }
});

test("under v8 each reference price is the network's quote", async () => {
  const node = await fakeNode(null);
  try {
    const config = { ...configFor(node.base), statsUrl: node.base, ratesUrl: node.base };
    const { isError, body } = await callTool(config, 'flux_get_pricing', {});
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.specVersion, 8);
    assert.equal(body.examples.length, 4);
    for (const example of body.examples) {
      assert.equal(example.source, 'flux-cloud', example.size);
      assert.equal(example.priceUsd, 1, example.size);
    }
    assert.equal(node.routes.filter((r) => r === '/apps/calculatefiatandfluxprice').length, 4);
    assert.equal(node.routes.filter((r) => r === '/v2/apps/prices').length, 0);
    assert.equal(body.ratesSource, 'bundled');
  } finally {
    await node.close();
  }
});
