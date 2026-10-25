import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
  randomBytes,
  type KeyObject,
} from 'node:crypto';
import { decryptSessionPayload, sealPrivateSpec, sessionKeyHeader } from '../src/enterprise.js';
import { consensusMinimumFlux, type PricingContext } from '../src/pricing.js';
import {
  MAINNET,
  buildSpecification,
  componentList,
  describeComponent,
  openedSpec,
  registeredSpec,
  versionClass,
  type AppSpec,
  type PublishedAppSpec,
} from '../src/spec.js';
import { ValidationPurpose } from '@runonflux/flux-spec';

const OWNER = '196GJWyLxzAw3MirTT7Bqs2iGpUQio29GH';
const START = { chain: MAINNET, height: 2900000 };

/** What enterpriseHelper.js does on the node with the key we sent. */
function nodeSideEncrypt(plaintext: string, base64AesKey: string): string {
  const key = Buffer.from(base64AesKey, 'base64');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString('base64');
}

test('the session key header unwraps on the node to the base64 text of the AES key', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const aesKey = randomBytes(32);
  const header = sessionKeyHeader(publicKey, aesKey);
  const unwrapped = privateDecrypt(
    { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(header, 'base64'),
  ).toString('utf8');
  assert.equal(unwrapped, aesKey.toString('base64'));
});

test('a node session payload decrypts back to the private spec content', () => {
  const aesKey = randomBytes(32);
  const content = JSON.stringify({ contacts: [], compose: [{ name: 'web', repotag: 'x:1' }] });
  const payload = nodeSideEncrypt(content, aesKey.toString('base64'));
  assert.equal(decryptSessionPayload(payload, aesKey), content);
  assert.throws(() => decryptSessionPayload(payload, randomBytes(32)));
});

/** How FluxOS opens a v8 enterprise blob (FluxOSLegacyCryptoProvider.decrypt). */
function nodeOpens(
  blob: string,
  privateKey: KeyObject,
): { compose: unknown[]; contacts: string[] } {
  const raw = Buffer.from(blob, 'base64');
  const aesKey = Buffer.from(
    privateDecrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      raw.subarray(0, 256),
    ).toString('utf8'),
    'base64',
  );
  const nonce = raw.subarray(256, 268);
  const decipher = createDecipheriv('aes-256-gcm', aesKey, nonce);
  decipher.setAuthTag(raw.subarray(raw.length - 16));
  const plaintext = Buffer.concat([
    decipher.update(raw.subarray(268, raw.length - 16)),
    decipher.final(),
  ]);
  return JSON.parse(plaintext.toString('utf8'));
}

const cleartextDoc = (): AppSpec =>
  buildSpecification(
    {
      name: 'secretapp',
      owner: OWNER,
      components: [
        {
          image: 'ghcr.io/x/y:1',
          cpu: 0.5,
          ram: 500,
          hdd: 5,
          env: { API_KEY: 's3cr3t-value' },
          ports: [{ containerPort: 8080, port: 31873 }],
        },
      ],
      contacts: ['ops@example.com'],
    },
    START,
  );

function nodeKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { pem: publicKey.export({ type: 'spki', format: 'pem' }).toString(), privateKey };
}

test('a private spec is sealed to the node key, and the node opens its components and contacts', async () => {
  const { pem, privateKey } = nodeKeys();
  const doc = cleartextDoc();
  const cleartext = versionClass(doc.version).fromSubmission(doc, {
    purpose: ValidationPurpose.REGISTRATION,
    chain: MAINNET,
  });
  const sealed = await sealPrivateSpec(cleartext, pem);
  assert.deepEqual(sealed.compose, []);
  assert.deepEqual(sealed.contacts, []);
  assert.equal(sealed.expire, doc.expire);
  const opened = nodeOpens(sealed.enterprise, privateKey);
  assert.deepEqual(opened.compose, doc.compose);
  assert.deepEqual(opened.contacts, doc.contacts);
});

test('a private app opened from its published record cancels as a sealed update the node opens', async () => {
  const { pem, privateKey } = nodeKeys();
  const doc = cleartextDoc();
  const published: PublishedAppSpec = {
    ...doc,
    compose: [],
    contacts: [],
    enterprise: 'c2VhbGVk',
    hash: 'h',
    height: START.height,
  };
  const content = { compose: doc.compose, contacts: doc.contacts };
  const opened = openedSpec(published, content, MAINNET);
  assert.deepEqual(
    componentList(opened).map((c) => c.image),
    ['ghcr.io/x/y:1'],
  );
  const cancellation = opened.cancellation();
  const sealed = await sealPrivateSpec(cancellation, pem);
  assert.ok(sealed.expire < doc.expire);
  assert.equal(sealed.expire, (cancellation.toCanonical() as unknown as AppSpec).expire);
  assert.deepEqual(nodeOpens(sealed.enterprise, privateKey).compose, doc.compose);
});

test('a sealed private spec is priced as the network prices it: in the clear, without its resources', async () => {
  const { pem } = nodeKeys();
  const doc = cleartextDoc();
  const cleartext = versionClass(doc.version).fromSubmission(doc, {
    purpose: ValidationPurpose.REGISTRATION,
    chain: MAINNET,
  });
  const sealed = await sealPrivateSpec(cleartext, pem);
  const context: PricingContext = {
    chain: MAINNET,
    chainRates: [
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
    height: START.height,
  };
  assert.equal(
    registeredSpec({ ...sealed, hash: 'h', height: START.height }, MAINNET).isEncrypted,
    true,
  );
  assert.ok(consensusMinimumFlux(sealed, context) > 0);
});

test('described components carry no secrets', () => {
  const doc = cleartextDoc();
  const spec = versionClass(doc.version).deserialize(doc, { chain: MAINNET });
  const [described] = componentList(spec).map(describeComponent);
  assert.deepEqual(described, {
    name: 'secretapp',
    image: 'ghcr.io/x/y:1',
    cpu: 0.5,
    ramMb: 500,
    hddGb: 5,
    ports: [31873],
    containerPorts: [8080],
  });
  assert.equal(JSON.stringify(described).includes('s3cr3t-value'), false);
});
