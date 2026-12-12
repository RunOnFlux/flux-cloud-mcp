/**
 * Short views of Flux Cloud API objects. The API answers with everything it
 * knows (a rental has more than fifty fields); agents work better with the
 * fields that decide what to do next, so list tools return these views and
 * single-object tools return a little more.
 */

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj {
  return value && typeof value === 'object' ? (value as Obj) : {};
}

/** The listed keys of an object that are present and not null. */
export function pick(value: unknown, keys: readonly string[]): Obj {
  const source = obj(value);
  const out: Obj = {};
  for (const k of keys) {
    const v = source[k];
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

export function itemsOf(value: unknown): unknown[] {
  const items = obj(value).items;
  return Array.isArray(items) ? items : [];
}

export function opView(op: unknown): Obj {
  const o = obj(op);
  const view = pick(o, [
    'id',
    'kind',
    'signer',
    'state',
    'priceUsd',
    'priceFlux',
    'expireBlocks',
    'periodBlocks',
    'signerAddress',
    'signBy',
    'hash',
    'charged',
    'refunded',
    'failure',
    'waitingFor',
    'createdAt',
    'confirmedAt',
    'confirmedHeight',
  ]);
  // The message to sign matters only while it waits for a wallet signature.
  if (o.state === 'awaiting_signature' && typeof o.message === 'string') view.message = o.message;
  const payment = obj(o.payment);
  if (Object.keys(payment).length) view.payment = pick(payment, ['txid', 'amountFlux', 'state']);
  return view;
}

export function appView(app: unknown): Obj {
  const a = obj(app);
  const owner = obj(a.owner);
  const auto = obj(a.autoRenew);
  return {
    ...pick(a, [
      'name',
      'state',
      'specVersion',
      'enterprise',
      'expireBlocks',
      'expirationHeight',
      'expiresAt',
      'cancelled',
      'createdAt',
      'updatedAt',
    ]),
    owner: pick(owner, ['address', 'kind']),
    autoRenew: pick(auto, ['enabled', 'waitingForNetwork', 'periodBlocks', 'estimateUsd', 'error']),
    ...(a.lastOp ? { lastOp: opView(a.lastOp) } : {}),
  };
}

const RENTAL_LIST_KEYS = [
  'id',
  'status',
  'runtime',
  'machineId',
  'pricePerHourUsd',
  'currentCostUsd',
  'billedUsd',
  'createdAt',
  'startedAt',
  'stoppedAt',
  'stopReason',
  'endedAt',
  'endReason',
  'interruptible',
  'reservationId',
  'failure',
] as const;

export function rentalListView(rental: unknown): Obj {
  const r = obj(rental);
  return {
    ...pick(r, RENTAL_LIST_KEYS),
    machine: pick(r.machine, ['name', 'gpu', 'location']),
    resources: pick(r.resources, ['gpuIndices', 'cpuCores', 'ramMb', 'diskGb']),
  };
}

export function rentalView(rental: unknown): Obj {
  const r = obj(rental);
  const launch = obj(r.launch);
  return {
    ...rentalListView(r),
    ...pick(r, [
      'pricePerSecondUsd',
      'accruedUsd',
      'refundedUsd',
      'durationSeconds',
      'stoppable',
      'startWhenFree',
      'machineOnline',
      'preemption',
      'endNotice',
      'suspension',
      'unpaidSince',
      'vmImage',
      'diskEncrypted',
      'connectivity',
      'appExit',
      'volumes',
    ]),
    storage: pick(r.storage, ['pricePerHourUsd', 'destroyAt', 'keepHours']),
    connection: pick(r.connection, ['host', 'ssh', 'ports']),
    launch: {
      ...pick(launch, ['mode', 'image', 'command', 'ports', 'secrets', 'registryAuth']),
      ...(launch.template ? { template: pick(launch.template, ['id', 'slug', 'name']) } : {}),
      ...(launch.env ? { envKeys: Object.keys(obj(launch.env)) } : {}),
    },
    // Generated secrets (an app's token) are the renter's own: shown as the console shows them.
    ...(r.access && Object.keys(obj(r.access)).length ? { access: r.access } : {}),
  };
}

export function machineView(machine: unknown): Obj {
  const m = obj(machine);
  return {
    ...pick(m, [
      'id',
      'name',
      'gpu',
      'cpu',
      'ramMb',
      'diskGb',
      'os',
      'cudaVersion',
      'location',
      'tier',
      'verified',
      'reliability',
      'rating',
      'pricePerHourUsd',
      'free',
      'slices',
      'gpuSlice',
      'online',
      'available',
      'runtimes',
      'connectivity',
      'tunnelPricePerGbUsd',
      'storagePricePerGbHourUsd',
      'diskEncrypted',
      'volumes',
      'stoppable',
    ]),
  };
}

export function offerView(offer: unknown): Obj {
  const o = obj(offer);
  const m = obj(o.machine);
  return {
    machineId: m.id,
    machine: pick(m, [
      'name',
      'gpu',
      'cpu',
      'location',
      'tier',
      'reliability',
      'rating',
      'connectivity',
      'online',
      'diskEncrypted',
    ]),
    rental: pick(o.rental, [
      'gpus',
      'gpuModels',
      'vramMb',
      'cpuCores',
      'ramMb',
      'diskGb',
      'pricePerHourUsd',
      'pricePerGpuHourUsd',
      'interruptiblePricePerHourUsd',
    ]),
    ...(o.cached !== undefined && o.cached !== null ? { imageCached: o.cached } : {}),
  };
}

export function templateView(template: unknown): Obj {
  const t = obj(template);
  return {
    ...pick(t, ['id', 'slug', 'name', 'category', 'summary', 'launchMode', 'image', 'worker']),
    requirements: pick(t.requirements, [
      'minGpus',
      'minVramMb',
      'minCudaVersion',
      'diskGb',
      'sshKeys',
    ]),
    env: Array.isArray(t.env)
      ? (t.env as unknown[]).map((e) => pick(e, ['name', 'secret', 'required', 'generated']))
      : [],
    ports: t.ports,
  };
}

export function endpointView(endpoint: unknown): Obj {
  const e = obj(endpoint);
  return pick(e, [
    'id',
    'name',
    'status',
    'templateId',
    'image',
    'gpuCount',
    'gpuModels',
    'cpuCores',
    'ramMb',
    'diskGb',
    'region',
    'tier',
    'maxPricePerHourUsd',
    'interruptible',
    'minWorkers',
    'maxWorkers',
    'idleTimeoutSeconds',
    'concurrency',
    'workers',
    'queue',
    'scaleError',
    'suspended',
    'spentUsd',
    'runUrl',
    'runsyncUrl',
    'secretEnvNames',
    'fluxApp',
    'createdAt',
  ]);
}

export function jobView(job: unknown): Obj {
  return pick(job, [
    'id',
    'status',
    'attempts',
    'createdAt',
    'startedAt',
    'finishedAt',
    'executionMs',
    'progress',
    'error',
    'output',
    'outputUrl',
    'outputCleared',
  ]);
}

/** JSON text no longer than `max` characters; longer output says it was cut. */
export function clip(value: unknown, max = 24000): string {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  if (text.length <= max) return text;
  return (
    text.slice(0, max) +
    `\n... [cut: ${text.length - max} more characters; ask for fewer items or one object]`
  );
}
