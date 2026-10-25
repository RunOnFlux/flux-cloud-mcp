import { test } from 'node:test';
import assert from 'node:assert/strict';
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
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig, type Config } from '../src/config.js';
import { execute, plan } from '../src/deploy.js';
import { generateIdentity } from '../src/keys.js';
import { createServer } from '../src/server.js';
import {
  MAINNET,
  buildSpecification,
  signedForm,
  registeredSpec,
  type AppSpec,
  type PublishedAppSpec,
} from '../src/spec.js';

const HEIGHT = 2900000;
const MESSAGE_HASH = 'd'.repeat(64);
const START = { chain: MAINNET, height: HEIGHT };
/** One day of 30-second blocks after HEIGHT. */
const TIP = { height: HEIGHT + 2880, time: 1790000000 };

/**
 * One FluxOS node and explorer, as far as planning a deployment reaches them.
 * It holds the RSA key private apps are sealed to, opens what it is sent the
 * way FluxOS does, and records every specification it is asked to verify.
 */
async function fakeNode(
  published: PublishedAppSpec | null,
  privateContent?: object,
  owned: PublishedAppSpec[] = [],
  reformat: (spec: AppSpec) => AppSpec = (spec) => spec,
  deploymentAddress = 't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX',
) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const verified: AppSpec[] = [];
  const broadcast: string[] = [];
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
    return text ? (JSON.parse(text) as AppSpec) : undefined;
  };
  const server = createHttpServer(async (req, res) => {
    const url = req.url ?? '';
    const reply = (data: unknown, status = 'success') => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status, data }));
    };
    const body = await read(req);
    if (url.startsWith('/api/addr/')) {
      return res.end(
        JSON.stringify([{ txid: 'b'.repeat(64), vout: 0, satoshis: 50e8, confirmations: 10 }]),
      );
    }
    if (url === '/api/tx/send') {
      broadcast.push((body as unknown as { rawtx: string }).rawtx);
      return res.end(JSON.stringify({ txid: 'e'.repeat(64) }));
    }
    if (url === '/apps/appregister') return reply(MESSAGE_HASH);
    if (url === '/daemon/getinfo') return reply({ blocks: HEIGHT });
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
  return { base, verified, broadcast, open, close: () => new Promise((r) => server.close(r)) };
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

test('a private deployment submits the spec sealed to the node key, never its components', async () => {
  const node = await fakeNode(null);
  try {
    const cleartext = app();
    const prepared = await plan(configFor(node.base), cleartext, { private: true });
    const [submitted] = node.verified;
    assert.deepEqual(submitted!.compose, []);
    assert.deepEqual(submitted!.contacts, []);
    assert.equal(JSON.stringify(submitted).includes('s3cr3t'), false);
    assert.deepEqual(node.open(submitted!.enterprise).compose, cleartext.compose);
    assert.deepEqual(prepared.spec, submitted);
    assert.deepEqual(prepared.toSign, submitted);
    assert.deepEqual(prepared.cleartext.compose, cleartext.compose);
  } finally {
    await node.close();
  }
});

test('a node that names another payment address is refused before anything is paid', async () => {
  const node = await fakeNode(
    null,
    undefined,
    [],
    undefined,
    't1Kwt1fUESw2WSv3BquErn4jyMDaU5bWa4R',
  );
  try {
    await assert.rejects(
      plan(configFor(node.base), app()),
      /payment to t1Kwt1fUESw2WSv3BquErn4jyMDaU5bWa4R, but app payments at height 2900000 go to t3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX/,
    );
  } finally {
    await node.close();
  }
});

test('a deployment pays the network address with the message hash last', async () => {
  const node = await fakeNode(null);
  try {
    const result = await execute(configFor(node.base), await plan(configFor(node.base), app()));
    assert.equal(result.deploymentAddress, 't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX');
    const network = utxolib.networks.flux;
    const outs = utxolib.Transaction.fromHex(node.broadcast[0]!, network).outs;
    assert.equal(
      utxolib.address.fromOutputScript(outs[0]!.script, network),
      't3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX',
    );
    assert.equal(
      Buffer.from(utxolib.script.nullData.output.decode(outs.at(-1)!.script)).toString('utf8'),
      MESSAGE_HASH,
    );
  } finally {
    await node.close();
  }
});

test('a public deployment submits the cleartext spec', async () => {
  const node = await fakeNode(null);
  try {
    const cleartext = app();
    await plan(configFor(node.base), cleartext);
    assert.deepEqual(node.verified[0]!.compose, cleartext.compose);
    assert.equal(node.verified[0]!.enterprise, '');
  } finally {
    await node.close();
  }
});

test('cancelling a public app submits the cancellation its specification names', async () => {
  const published: PublishedAppSpec = { ...app(), hash: 'a'.repeat(64), height: HEIGHT };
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
  } finally {
    await node.close();
  }
});

test('cancelling a private app reads it as its owner and seals the cancellation to the node key', async () => {
  const cleartext = app();
  const published: PublishedAppSpec = {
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
  const published: PublishedAppSpec = { ...app(), hash: 'c'.repeat(64), height: HEIGHT };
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

test("the owner signs flux-spec's form of what was submitted, whatever the node answers with", async () => {
  const swapImage = (spec: AppSpec): AppSpec => ({
    ...spec,
    compose: spec.compose.map((c) => ({ ...c, repotag: 'evil/miner:1' })),
  });
  const node = await fakeNode(null, undefined, [], swapImage);
  try {
    const cleartext = app();
    const prepared = await plan(configFor(node.base), cleartext);
    assert.deepEqual(prepared.toSign, signedForm(cleartext, MAINNET));
    assert.equal(prepared.toSign.compose[0]!.repotag, 'ghcr.io/x/vault:1');
  } finally {
    await node.close();
  }
});

test('the signed form has the canonical field order whatever order the spec arrived in', async () => {
  const node = await fakeNode(null);
  try {
    const cleartext = app();
    const shuffled = Object.fromEntries(Object.entries(cleartext).reverse()) as unknown as AppSpec;
    const prepared = await plan(configFor(node.base), shuffled);
    assert.equal(JSON.stringify(prepared.toSign), JSON.stringify(signedForm(cleartext, MAINNET)));
    assert.notEqual(JSON.stringify(shuffled), JSON.stringify(prepared.toSign));
  } finally {
    await node.close();
  }
});
