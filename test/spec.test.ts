import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PublishedSpec } from '@runonflux/flux-apps-sdk';
import { readFileSync } from 'node:fs';
import { Chain, DEFAULT_LIFETIME_SECONDS, V9_ACTIVATION } from '@runonflux/flux-spec';
import {
  MAINNET,
  PICKED_PORTS,
  buildSpecification,
  completeV8,
  componentList,
  durabilityWarnings,
  expireForMonths,
  registeredSpec,
  submittedSpec,
  v9Active,
  validateSpecification,
  versionClass,
} from '../src/spec.js';
import { specFormatV9 } from '../src/docs.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;

const OWNER = '196GJWyLxzAw3MirTT7Bqs2iGpUQio29GH';
const START = { chain: MAINNET, height: 2900000 };
const MONTH = expireForMonths(1, START);

test("completeV8 adds this server's defaults and leaves every rule to flux-spec", () => {
  const spec = completeV8(
    {
      name: 'demo',
      description: 'd',
      owner: OWNER,
      compose: [
        {
          repotag: 'nginx:1.27',
          ports: [31080],
          domains: [''],
          environmentParameters: [],
          commands: [],
          containerPorts: [80],
          containerData: 'r:/data',
          cpu: 0.5,
          ram: 500,
          hdd: 5,
          repoauth: '',
        },
      ],
      instances: 3,
      contacts: [],
      geolocation: [],
      nodes: [],
      staticip: false,
    },
    START,
  ) as Doc;
  assert.equal(spec.version, 8);
  assert.equal(spec.expire, MONTH, 'one network month when no term is given');
  assert.equal(spec.enterprise, '');
  assert.equal(spec.compose[0].name, 'demo');
  assert.equal(validateSpecification(spec as never, START).length, 0);
});

test('buildSpecification fills in ports, names and replication from simple inputs', () => {
  const spec = buildSpecification(
    {
      name: 'myshop',
      owner: OWNER,
      components: [
        { image: 'nginx:1.27', cpu: 0.5, ram: 500, hdd: 5, ports: [{ containerPort: 80 }] },
        {
          image: 'postgres:16',
          cpu: 1,
          ram: 1000,
          hdd: 20,
          dataPath: '/var/lib/postgresql/data',
          env: { POSTGRES_PASSWORD: 'x' },
        },
      ],
      months: 3,
    },
    START,
  ) as Doc;
  assert.equal(spec.compose.length, 2);
  assert.equal(spec.compose[0]!.name, 'myshop1');
  assert.equal(spec.compose[1]!.name, 'myshop2');
  const port = spec.compose[0]!.ports[0]!;
  assert.ok(port >= 31000 && port <= 39999);
  assert.deepEqual(spec.compose[0]!.containerPorts, [80]);
  assert.deepEqual(spec.compose[0]!.domains, ['']);
  assert.equal(spec.compose[1]!.containerData, 'r:/var/lib/postgresql/data');
  assert.deepEqual(spec.compose[1]!.environmentParameters, ['POSTGRES_PASSWORD=x']);
  assert.equal(spec.expire, 3 * MONTH);
  assert.equal(spec.instances, 3);
  assert.deepEqual(validateSpecification(spec, START), []);
  // deterministic: the same name always maps to the same ports
  assert.equal(
    (
      buildSpecification(
        {
          name: 'myshop',
          owner: OWNER,
          components: [{ image: 'a:1', cpu: 0.1, ram: 100, hdd: 1, ports: [{ containerPort: 1 }] }],
        },
        START,
      ) as Doc
    ).compose[0]!.ports[0],
    port,
  );
});

test('validateSpecification catches the rules FluxOS enforces', () => {
  const base = buildSpecification(
    {
      name: 'ok',
      owner: OWNER,
      components: [{ image: 'nginx:1.27', cpu: 0.5, ram: 500, hdd: 5 }],
    },
    START,
  ) as Doc;
  const errorsFor = (patch: Doc) => validateSpecification({ ...base, ...patch } as never, START);
  assert.match(errorsFor({ name: 'fluxthing' }).join(), /^name: .*must not start with "flux"/);
  assert.match(errorsFor({ name: '-bad' }).join(), /^name: .*internal hyphens/);
  assert.match(errorsFor({ instances: 0 }).join(), /^instances: /);
  assert.match(errorsFor({ expire: 2000000 }).join(), /^expire: /);
  // Judged at the height the caller gives, which the refusal names.
  assert.match(errorsFor({ expire: 2000000 }).join(), /may be bought at height 2900000$/);
  assert.match(errorsFor({ owner: 't1abc' }).join(), /^owner: /);
  const component = (patch: object) => ({ compose: [{ ...base.compose[0]!, ...patch }] });
  assert.match(errorsFor(component({ cpu: 0.05 })).join(), /^compose\.ok\.cpu: /);
  assert.match(errorsFor(component({ ram: 50 })).join(), /^compose\.ok\.ram: /);
  assert.match(errorsFor(component({ hdd: 0 })).join(), /^compose\.ok\.hdd: /);
  assert.match(
    errorsFor(component({ ports: [22], containerPorts: [22], domains: [''] })).join(),
    /port 22 is reserved/,
  );
  // A v4-v8 component is held to its precision and floor, not to 0.1-core or 100 MB steps.
  assert.deepEqual(errorsFor(component({ cpu: 0.55, ram: 250 })), []);
  // One host port on two components: flux-spec's verdict, reported once.
  const shared = { ports: [31555], containerPorts: [80], domains: [''] };
  const duplicate = errorsFor({
    compose: [
      { ...base.compose[0]!, ...shared },
      { ...base.compose[0]!, ...shared, name: 'other' },
    ],
  });
  assert.equal(duplicate.length, 1);
  assert.match(duplicate[0]!, /Duplicate hostPort 31555 \(also in ok\)$/);
});

test('durabilityWarnings flags data with no sync mode and enterprise ports', () => {
  const spec = buildSpecification(
    {
      name: 'w',
      owner: OWNER,
      components: [
        {
          image: 'a:1',
          cpu: 0.1,
          ram: 100,
          hdd: 1,
          replicateData: false,
          ports: [{ containerPort: 80, port: 8080 }],
        },
      ],
    },
    START,
  );
  const warnings = durabilityWarnings(submittedSpec(spec, START)).join('\n');
  assert.match(warnings, /no sync mode.*containerData with r: .*or g: /);
  assert.doesNotMatch(warnings, /syncFirst|activeStandby/);
  assert.match(warnings, /enterprise port/);
  const doc = spec as Doc;
  for (const containerData of ['r:/data', 'g:/data', 's:/data']) {
    const synced = { ...doc, compose: [{ ...doc.compose[0]!, containerData, ports: [31080] }] };
    assert.deepEqual(durabilityWarnings(submittedSpec(synced as never, START)), [], containerData);
  }
});

test('durabilityWarnings names the v9 sync modes for a v9 spec', () => {
  const document = {
    version: 9,
    name: 'shop',
    description: 'A shop',
    owner: OWNER,
    instances: 3,
    ttl: 2592000,
    contacts: { email: ['ops@example.com'] },
    components: { web: { name: 'web', image: 'nginx:1.27', cpu: 0.5, memory: 300 } },
  };
  const warnings = durabilityWarnings(submittedSpec(document as never, START)).join('\n');
  assert.match(warnings, /no sync mode.*syncFirst.*activeStandby/);
  assert.doesNotMatch(warnings, /containerData/);
});

test('a published legacy spec is read through its registration: one component, the default term', () => {
  const legacy: PublishedSpec = {
    version: 3,
    name: 'Old',
    description: 'legacy',
    owner: OWNER,
    repotag: 'x/y:1',
    ports: [31001],
    domains: [''],
    containerPorts: [80],
    enviromentParameters: [],
    commands: [],
    containerData: '/data',
    cpu: 0.5,
    ram: 500,
    hdd: 5,
    instances: 3,
    hash: 'h',
    height: 100,
  };
  const registered = registeredSpec(legacy, MAINNET);
  const components = componentList(registered.spec);
  assert.equal(components.length, 1);
  assert.equal(components[0]!.image, 'x/y:1');
  assert.equal(components[0]!.containerIdentifier('Old'), 'Old');
  // No term field: the default lifetime from the height it registered.
  assert.equal(registered.termSeconds(), DEFAULT_LIFETIME_SECONDS);
});

test("a stored record's _id is not part of the registration", () => {
  const sealed = JSON.parse(
    readFileSync(new URL('./fixtures/sealed-v9-spec.json', import.meta.url), 'utf8'),
  ) as PublishedSpec;
  const stored = { ...sealed, hash: 'h'.repeat(64), height: 3000000, registeredAt: 1790000000 };
  const registered = registeredSpec({ ...stored, _id: '65f0c0ffee' }, MAINNET);
  assert.equal(registered.isEncrypted, true);
  assert.equal(registered.hash, 'h'.repeat(64));
});

test('a version no loaded package handles is refused, never read as another', () => {
  assert.throws(() => versionClass(99), /no class for spec version 99/);
  assert.throws(
    () =>
      validateSpecification(
        {
          ...completeV8({ name: 'x', owner: OWNER, compose: [] }, START),
          version: 99,
        },
        START,
      ),
    /no class for spec version 99/,
  );
});

test('completeV8 fills a missing component name and description', () => {
  const spec = completeV8(
    {
      name: 'bare',
      description: 'd',
      owner: OWNER,
      compose: [{ repotag: 'nginx:1.27', containerData: 'r:/data', cpu: 0.5, ram: 500, hdd: 5 }],
    },
    START,
  ) as Doc;
  assert.equal(spec.compose[0]!.name, 'bare');
  assert.equal(spec.compose[0]!.description, 'bare component of bare');
});

test('v9 is active from the height the chain schedules it at, and never on mainnet while it has none', () => {
  const from = 3000000;
  const chain = Chain.HARNESS.withActivations([[V9_ACTIVATION, from]]);
  assert.equal(v9Active({ chain, height: from - 1 }), false);
  assert.equal(v9Active({ chain, height: from }), true);
  assert.equal(V9_ACTIVATION.heightOn(MAINNET), null);
  assert.equal(v9Active({ chain: MAINNET, height: Number.MAX_SAFE_INTEGER }), false);
});

test('a v9 document is judged as it is: defaults filled, and imageAuth only private', () => {
  const at = { chain: MAINNET, height: 3300000 };
  const document = {
    version: 9,
    name: 'shop',
    description: 'A shop',
    owner: OWNER,
    instances: 3,
    ttl: 2592000,
    contacts: { email: ['ops@example.com'] },
    components: { web: { name: 'web', image: 'nginx:1.27', cpu: 0.5, memory: 300 } },
  };
  assert.deepEqual(validateSpecification(document as never, at), []);
  const secret = {
    ...document,
    components: { web: { ...document.components.web, imageAuth: 'u:p' } },
  };
  assert.match(
    validateSpecification(secret as never, at).join(),
    /imageAuth requires an encrypted spec/,
  );
  assert.deepEqual(validateSpecification(secret as never, at, { private: true }), []);
});

test("the v9 guide is flux-spec's schema, field by field", () => {
  const guide = specFormatV9();
  assert.match(guide, /^# Flux v9 application specification/);
  assert.ok(guide.includes('- `ttl` (integer, required): Subscription duration in seconds.'));
  assert.ok(guide.includes('- `owner` (string, required): '));
  assert.ok(guide.includes('- `memory` (integer, required): Memory in whole MB.'));
  assert.ok(guide.includes('- `imageAuth` (string | null, default null, private app only)'));
  assert.ok(guide.includes('- `hostPort` (hostPort, required)'));
  assert.ok(guide.includes('Refused: 8384, 27017, 22,'));
  assert.ok(guide.includes('16100-16299'));
  assert.ok(guide.includes('Billed extra: 8080, 8081, 8443, 6667, 0-1023.'));
});

test('premium ports are flux-spec pricing tiers', async () => {
  const { isPortEnterprise } = await import('../src/spec.js');
  assert.deepEqual([80, 8080, 6667, 31000].map(isPortEnterprise), [true, true, true, false]);
});

test('a spec asking for more ports than can be picked is refused instead of searched forever', () => {
  const ports = Array.from({ length: 9001 }, () => ({ containerPort: 80 }));
  assert.throws(
    () =>
      buildSpecification(
        {
          name: 'many',
          owner: 'x',
          components: [{ image: 'nginx:1', cpu: 1, ram: 1000, hdd: 1, ports }],
        },
        { chain: MAINNET, height: 2900000 },
      ),
    /9001 ports/,
  );
});

test('the band public ports are picked from holds no port flux-spec-policy bills extra', async () => {
  const { isPortEnterprise } = await import('../src/spec.js');
  const premium = [];
  for (let port = PICKED_PORTS.min; port <= PICKED_PORTS.max; port += 1) {
    if (isPortEnterprise(port)) premium.push(port);
  }
  assert.deepEqual(premium, []);
});
