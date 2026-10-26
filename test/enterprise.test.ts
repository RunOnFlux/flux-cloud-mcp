import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PublishedSpec } from '@runonflux/flux-cloud';
import {
  constants,
  createDecipheriv,
  generateKeyPairSync,
  privateDecrypt,
  type KeyObject,
} from 'node:crypto';
import { OpenedSpec, ValidationPurpose } from '@runonflux/flux-spec';
import { EnterpriseSealProvider } from '@runonflux/flux-spec-crypto';
import {
  MAINNET,
  buildSpecification,
  componentList,
  describeComponent,
  openedSpec,
  versionClass,
  type AppSpec,
} from '../src/spec.js';

const OWNER = '196GJWyLxzAw3MirTT7Bqs2iGpUQio29GH';
const START = { chain: MAINNET, height: 2900000 };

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

test('a private app opened from its published record cancels as a sealed update the node opens', async () => {
  const { pem, privateKey } = nodeKeys();
  const doc = cleartextDoc();
  const published: PublishedSpec = {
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
  // What flux_cancel_app hands flux-cloud's plan, sealed as its message seals it.
  const sealed = (
    await OpenedSpec.fromSubmission(cancellation.toCanonical()!, {
      purpose: ValidationPurpose.REGISTRATION,
      chain: MAINNET,
    }).seal(await EnterpriseSealProvider.fromPublicKey(pem))
  ).serialize() as unknown as AppSpec;
  assert.ok(sealed.expire < doc.expire);
  assert.equal(sealed.expire, (cancellation.toCanonical() as unknown as AppSpec).expire);
  assert.deepEqual(nodeOpens(sealed.enterprise, privateKey).compose, doc.compose);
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
