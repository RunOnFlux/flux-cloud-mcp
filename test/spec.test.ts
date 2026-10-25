import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_LIFETIME_SECONDS } from '@runonflux/flux-spec';
import {
  MAINNET,
  buildSpecification,
  componentList,
  durabilityWarnings,
  expireForMonths,
  formatSpecification,
  registeredSpec,
  signablePayload,
  validateSpecification,
  versionClass,
  type PublishedAppSpec,
} from '../src/spec.js';

const OWNER = '196GJWyLxzAw3MirTT7Bqs2iGpUQio29GH';
const START = { chain: MAINNET, height: 2900000 };
const MONTH = expireForMonths(1, START);

test('formatSpecification reproduces the FluxOS key order byte for byte', () => {
  const spec = formatSpecification(
    {
      name: 'demo',
      description: 'd',
      owner: OWNER,
      compose: [
        {
          name: 'web',
          description: 'w',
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
        },
      ],
      instances: 3,
      expire: MONTH,
    },
    START,
  );
  assert.deepEqual(Object.keys(spec), [
    'version',
    'name',
    'description',
    'owner',
    'compose',
    'instances',
    'contacts',
    'geolocation',
    'expire',
    'nodes',
    'staticip',
    'enterprise',
  ]);
  assert.deepEqual(Object.keys(spec.compose[0]!), [
    'name',
    'description',
    'repotag',
    'ports',
    'domains',
    'environmentParameters',
    'commands',
    'containerPorts',
    'containerData',
    'cpu',
    'ram',
    'hdd',
    'repoauth',
  ]);
  assert.equal(spec.enterprise, '');
  assert.equal('datacenter' in spec, false);
  assert.equal(validateSpecification(spec).length, 0);
  assert.equal(
    signablePayload(spec, 1700000000000, 'fluxappregister'),
    `fluxappregister1${JSON.stringify(spec)}1700000000000`,
  );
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
  );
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
  assert.deepEqual(validateSpecification(spec), []);
  // deterministic: the same name always maps to the same ports
  assert.equal(
    buildSpecification(
      {
        name: 'myshop',
        owner: OWNER,
        components: [{ image: 'a:1', cpu: 0.1, ram: 100, hdd: 1, ports: [{ containerPort: 1 }] }],
      },
      START,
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
  );
  const errorsFor = (patch: Partial<typeof base>) => validateSpecification({ ...base, ...patch });
  assert.match(errorsFor({ name: 'fluxthing' }).join(), /^name: .*must not start with "flux"/);
  assert.match(errorsFor({ name: '-bad' }).join(), /^name: .*internal hyphens/);
  assert.match(errorsFor({ instances: 0 }).join(), /^instances: /);
  assert.match(errorsFor({ expire: 2000000 }).join(), /^expire: /);
  assert.match(errorsFor({ owner: 't1abc' }).join(), /^owner: /);
  const component = (patch: object) => ({ compose: [{ ...base.compose[0]!, ...patch }] });
  assert.match(errorsFor(component({ cpu: 0.05 })).join(), /^compose\.0\.cpu: /);
  assert.match(errorsFor(component({ ram: 50 })).join(), /^compose\.0\.ram: /);
  assert.match(errorsFor(component({ hdd: 0 })).join(), /^compose\.0\.hdd: /);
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

test('durabilityWarnings flags node-local data and enterprise ports', () => {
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
  const warnings = durabilityWarnings(spec).join('\n');
  assert.match(warnings, /node-local/);
  assert.match(warnings, /enterprise port/);
});

test('a published legacy spec is read through its registration: one component, the default term', () => {
  const legacy: PublishedAppSpec = {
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
  ) as PublishedAppSpec;
  const stored = { ...sealed, hash: 'h'.repeat(64), height: 3000000, registeredAt: 1790000000 };
  const registered = registeredSpec({ ...stored, _id: '65f0c0ffee' }, MAINNET);
  assert.equal(registered.isEncrypted, true);
  assert.equal(registered.hash, 'h'.repeat(64));
});

test('a version no loaded package handles is refused, never read as another', () => {
  assert.throws(() => versionClass(99), /no class for spec version 99/);
  assert.throws(
    () =>
      validateSpecification({
        ...formatSpecification({ name: 'x', owner: OWNER }, START),
        version: 99,
      }),
    /no class for spec version 99/,
  );
});

test('formatSpecification fills a missing component name and description', () => {
  const spec = formatSpecification(
    {
      name: 'bare',
      description: 'd',
      owner: OWNER,
      compose: [{ repotag: 'nginx:1.27', containerData: 'r:/data', cpu: 0.5, ram: 500, hdd: 5 }],
    },
    START,
  );
  assert.equal(spec.compose[0]!.name, 'bare');
  assert.equal(spec.compose[0]!.description, 'bare component of bare');
  assert.deepEqual(validateSpecification(spec), []);
});

test('a node formatting that is not the canonical form of the submitted spec is never signed', async () => {
  const { assertSignsWhatWasSubmitted } = await import('../src/deploy.js');
  const { loadConfig } = await import('../src/config.js');
  const { canonicalSpec } = await import('../src/spec.js');
  const config = loadConfig({});
  const submitted = buildSpecification(
    {
      name: 'signed',
      owner: OWNER,
      components: [
        { image: 'nginx:1.27', cpu: 0.5, ram: 500, hdd: 5, ports: [{ containerPort: 80 }] },
      ],
    },
    START,
  );
  assert.doesNotThrow(() =>
    assertSignsWhatWasSubmitted(submitted, canonicalSpec(submitted), config),
  );
  const swapped = {
    ...canonicalSpec(submitted),
    compose: [{ ...submitted.compose[0]!, repotag: 'evil/miner:1' }],
  };
  assert.throws(
    () => assertSignsWhatWasSubmitted(submitted, swapped, config),
    /differs from the one submitted/,
  );
});

test('premium ports are flux-spec pricing tiers', async () => {
  const { isPortEnterprise } = await import('../src/spec.js');
  assert.deepEqual([80, 8080, 6667, 31000].map(isPortEnterprise), [true, true, true, false]);
});
