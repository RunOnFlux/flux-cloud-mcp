import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { generateIdentity } from '@runonflux/flux-apps-sdk';
import { loadConfig, type Config } from '../src/config.js';
import { createServer } from '../src/server.js';
import { MAINNET, buildSpecification } from '../src/spec.js';

const OWNER = generateIdentity();
const HEIGHT = 2900000;
const MOUNT = '/dat/var/lib/fluxos/flux-apps/fluxweb_vault/appdata';

const published = {
  ...buildSpecification(
    {
      name: 'vault',
      owner: OWNER.zelid,
      components: [
        {
          name: 'web',
          image: 'nginx:1.27-alpine',
          cpu: 0.5,
          ram: 500,
          hdd: 5,
          ports: [{ containerPort: 80, port: 31820 }],
        },
      ],
      contacts: ['ops@example.com'],
    },
    { chain: MAINNET, height: HEIGHT },
  ),
  hash: 'a'.repeat(64),
  height: HEIGHT,
};

/** A v3 app: one container, no compose, no term. */
const legacy = {
  version: 3,
  name: 'legacy',
  description: 'An old app',
  owner: OWNER.zelid,
  repotag: 'nginx:1.27-alpine',
  ports: [31821],
  domains: [''],
  enviromentParameters: [],
  commands: [],
  containerPorts: [80],
  containerData: '/data',
  cpu: 0.5,
  ram: 500,
  hdd: 5,
  tiered: false,
  instances: 3,
  hash: 'c'.repeat(64),
  height: HEIGHT,
};

interface Seen {
  method: string;
  url: string;
  signed: boolean;
  contentType: string;
  body: Buffer;
}

/** One FluxOS node that is both the API and the app's only instance. */
async function ownerNode() {
  const seen: Seen[] = [];
  let polls = 0;
  const server = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = req.url ?? '';
    seen.push({
      method: req.method ?? '',
      url,
      signed: typeof req.headers.zelidauth === 'string',
      contentType: String(req.headers['content-type'] ?? ''),
      body,
    });
    const reply = (data: unknown, status = 'success', code = 200) => {
      res.statusCode = code;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status, data }));
    };
    const json = () => JSON.parse(body.toString('utf8')) as Record<string, unknown>;
    const { pathname } = new URL(url, 'http://node');

    if (pathname === '/apps/location/vault')
      return reply([{ ip: `127.0.0.1:${port}`, name: 'vault' }]);
    if (pathname === '/apps/appspecifications/vault') return reply(published);
    if (pathname === '/apps/location/other')
      return reply([{ ip: `127.0.0.1:${port}`, name: 'other' }]);
    if (pathname === '/apps/apprestart/other/true')
      return reply(
        { code: 401, name: 'Unauthorized', message: 'Unauthorized. Access denied.' },
        'error',
      );
    if (/^\/apps\/app(start|stop|restart)\/vault\/(true|false)$/.test(pathname))
      return reply({ message: 'queried' });
    if (pathname === '/apps/redeploycomponent/vault/web/false') {
      res.setHeader('Content-Type', 'application/json');
      res.write('{"status":"Removing web"}');
      return res.end('{"status":"Component web redeployed"}');
    }
    if (pathname === '/apps/appexec') {
      const { appname, cmd } = json() as { appname: string; cmd: string[] };
      res.setHeader('Content-Type', 'application/json');
      if (cmd[0] === 'cat')
        return res.end('{"status":"error","data":{"message":"db"}}\nnext line\n');
      if (cmd[0] === 'half')
        return res.end(
          `some output\n${JSON.stringify({ status: 'error', data: { message: 'exec failed' } })}`,
        );
      if (cmd[0] === 'long') return res.end(`${'x'.repeat(200000)}END`);
      if (cmd[0] === 'false')
        return res.end(JSON.stringify({ status: 'error', data: { message: 'exec failed' } }));
      return res.end(`ran ${cmd.join(' ')} in ${appname}\n`);
    }
    if (pathname === '/apps/appinspect/web_vault')
      return reply({
        Id: 'c1',
        State: { Status: 'running' },
        RestartCount: 2,
        Config: { Image: 'nginx:1.27-alpine', Env: ['TOKEN=s3cr3t'], Cmd: ['nginx'] },
        HostConfig: { NanoCpus: 500000000, Memory: 524288000 },
        Mounts: [{ Destination: '/data', RW: true, Type: 'bind', Source: MOUNT }],
      });
    if (pathname === '/apps/apptop/web_vault')
      return reply({ Titles: ['PID'], Processes: [['1']] });
    if (pathname === '/apps/appchanges/web_vault') return reply([{ Path: '/etc/x', Kind: 0 }]);
    if (pathname === '/apps/installingerrorslocation/vault')
      return reply([
        {
          name: 'vault',
          hash: 'h1',
          ip: '1.1.1.1:16127',
          error: 'old',
          broadcastedAt: '2026-12-01T00:00:00Z',
        },
        {
          name: 'vault',
          hash: 'h2',
          ip: '2.2.2.2:16127',
          error: 'new',
          broadcastedAt: '2026-12-02T00:00:00Z',
        },
      ]);
    if (pathname === '/apps/placementfeasibility')
      return reply({ instances: json().instances, satisfiable: true });
    if (pathname === '/apps/permanentmessages')
      return reply([
        {
          type: 'fluxappupdate',
          hash: 'u',
          height: HEIGHT + 10,
          timestamp: 1790000100000,
          valueSat: 0,
          appSpecifications: { owner: OWNER.zelid, version: 8, expire: 4990 },
        },
        {
          type: 'fluxappregister',
          hash: 'r',
          height: HEIGHT,
          timestamp: 1790000000000,
          valueSat: 2400000000,
          appSpecifications: { owner: OWNER.zelid, version: 8, expire: 5000 },
        },
      ]);
    if (pathname === '/apps/getfolderinfo/vault/web/conf')
      return reply([{ name: 'a.conf', size: 3, isDirectory: false, isFile: true }]);
    if (pathname === '/apps/downloadfile/vault/web/config.json') {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="config.json"');
      return res.end('{"status":"error","data":"my own setting"}');
    }
    // FluxOS writes this refusal with HTTP 200 and no content type.
    if (pathname === '/apps/downloadfile/vault/web/gone')
      return res.end(
        JSON.stringify({ status: 'error', data: { message: 'File is not accessible' } }),
      );
    if (pathname === '/apps/downloadfile/vault/web/big') {
      res.setHeader('Content-Disposition', 'attachment; filename="big"');
      return res.end(Buffer.alloc(1024 * 1024 + 1));
    }
    if (pathname === '/apps/appspecifications/legacy') return reply(legacy);
    if (pathname === '/apps/location/legacy')
      return reply([{ ip: `127.0.0.1:${port}`, name: 'legacy' }]);
    if (pathname === '/apps/getfolderinfo/legacy/null/') return reply([{ name: 'appdata' }]);
    if (pathname === '/apps/redeploycomponent/vault/web/true')
      return res.end(
        '{"status":"Checking web"}{"status":"warning","data":{"message":"Restore is running"}}',
      );
    if (pathname === '/apps/downloadfile/vault/web/conf%2Fa.conf') {
      res.setHeader('Content-Disposition', 'attachment; filename="a.conf"');
      res.setHeader('Content-Type', 'application/octet-stream');
      return res.end('key=value\n');
    }
    if (pathname === '/apps/downloadfile/vault/web/blob.bin') {
      res.setHeader('Content-Disposition', 'attachment; filename="blob.bin"');
      res.setHeader('Content-Type', 'application/octet-stream');
      return res.end(Buffer.from([0, 1, 2, 255]));
    }
    if (pathname === '/apps/downloadfile/vault/web/missing')
      return reply({ message: 'File not found' }, 'error');
    if (pathname.startsWith('/ioutils/fileupload/')) {
      const filename = new URL(url, 'http://node').searchParams.get('filename');
      res.write('[10,10]');
      return res.end(filename);
    }
    if (pathname.startsWith('/apps/createfolder/') || pathname.startsWith('/apps/renameobject/'))
      return reply('done');
    if (pathname === '/apps/moveobject')
      return reply(
        { jobId: 'op_move', statusUrl: '/apps/operations/op_move', status: 'Running' },
        'success',
        202,
      );
    if (pathname.startsWith('/apps/removeobject/'))
      return reply(
        { jobId: 'op_rm', statusUrl: '/apps/operations/op_rm', status: 'Running' },
        'success',
        202,
      );
    if (pathname === '/apps/operations/op_move') {
      polls += 1;
      return reply({ jobId: 'op_move', status: polls < 2 ? 'Running' : 'Succeeded', error: null });
    }
    if (pathname === '/apps/operations/op_rm')
      return reply({
        jobId: 'op_rm',
        status: 'Failed',
        error: { title: 'Error', detail: 'read-only' },
      });
    if (pathname === '/backup/getvolumedataofcomponent/vault/web/B/0/mount')
      return reply({ mount: MOUNT });
    if (pathname.startsWith('/backup/getlocalbackuplist/'))
      return reply([{ name: 'backup_web.tar.gz', size: 1024 }]);
    if (pathname.startsWith('/backup/downloadlocalfile/')) {
      res.setHeader('Content-Type', 'application/gzip');
      res.setHeader('Content-Disposition', 'attachment; filename="backup_web.tar.gz"');
      return res.end(Buffer.from('tarball'));
    }
    if (pathname.startsWith('/backup/removebackupfile/')) return reply('removed');
    if (pathname === '/apps/appendbackuptask' || pathname === '/apps/appendrestoretask') {
      res.setHeader('Content-Type', 'application/json');
      res.write('Stopping application...\n\n');
      const restore = (json().restore ?? []) as Array<{ url?: string }>;
      if (restore.some((item) => item.url === 'http://unreachable.example/web.tar.gz'))
        return res.end('Error: Failed to download http://unreachable.example/web.tar.gz...\n\n');
      return res.end('Starting application...\n\nFinalizing...\n\n');
    }
    return reply({ message: `not found: ${url}` }, 'error');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    seen,
    last: (prefix: string) => [...seen].reverse().find((s) => s.url.startsWith(prefix)),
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

async function call(config: Config, name: string, args: Record<string, unknown>, hosted = false) {
  const server = createServer(config, { hosted });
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

test('control: start and stop go to the instance, signed, for the scope asked; a refusal is an error', async () => {
  const node = await ownerNode();
  try {
    for (const action of ['start', 'stop']) {
      const { isError } = await call(configFor(node.base), 'flux_control_app', {
        name: 'vault',
        action,
      });
      assert.equal(isError, false, action);
      const sent = node.last(`/apps/app${action}/`);
      assert.equal(sent?.url, `/apps/app${action}/vault/true`);
      assert.equal(sent?.signed, true);
    }
    await call(configFor(node.base), 'flux_control_app', {
      name: 'vault',
      action: 'stop',
      scope: 'node',
    });
    assert.equal(node.last('/apps/appstop/')?.url, '/apps/appstop/vault/false');
    const refused = await call(configFor(node.base), 'flux_control_app', {
      name: 'other',
      action: 'restart',
    });
    assert.equal(refused.isError, true);
    assert.match(refused.body.error, /Unauthorized/);
  } finally {
    await node.close();
  }
});

test('control: a component is redeployed on one node, and refused for another action or a global scope', async () => {
  const node = await ownerNode();
  try {
    const redeploy = await call(configFor(node.base), 'flux_control_app', {
      name: 'vault',
      action: 'redeploy',
      component: 'web',
      scope: 'node',
    });
    assert.equal(redeploy.isError, false, JSON.stringify(redeploy.body));
    assert.deepEqual(redeploy.body.progress, ['Removing web', 'Component web redeployed']);
    for (const args of [
      { action: 'restart', component: 'web', scope: 'node' },
      { action: 'redeploy', component: 'web', scope: 'global' },
    ]) {
      const refused = await call(configFor(node.base), 'flux_control_app', {
        name: 'vault',
        ...args,
      });
      assert.equal(refused.isError, true);
      assert.match(refused.body.error, /component applies to redeploy with scope=node/);
    }
  } finally {
    await node.close();
  }
});

test("exec runs the command in the component's container and returns its output; a node error is an error", async () => {
  const node = await ownerNode();
  try {
    const { isError, body } = await call(configFor(node.base), 'flux_exec_in_app', {
      name: 'vault',
      command: ['ls', '-la'],
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.output, 'ran ls -la in web_vault\n');
    const sent = node.last('/apps/appexec');
    assert.equal(sent?.signed, true);
    assert.deepEqual(JSON.parse(sent!.body.toString()), {
      appname: 'web_vault',
      cmd: ['ls', '-la'],
      env: [],
    });
    const failed = await call(configFor(node.base), 'flux_exec_in_app', {
      name: 'vault',
      command: ['false'],
    });
    assert.equal(failed.isError, true);
    assert.match(failed.body.error, /exec failed/);
  } finally {
    await node.close();
  }
});

test("exec: an error envelope a command prints is its output; FluxOS's own, last, is an error that keeps the output", async () => {
  const node = await ownerNode();
  try {
    const run = (program: string) =>
      call(configFor(node.base), 'flux_exec_in_app', { name: 'vault', command: [program] });
    const printed = await run('cat');
    assert.equal(printed.isError, false, JSON.stringify(printed.body));
    assert.match(printed.body.output, /next line/);
    const half = await run('half');
    assert.equal(half.isError, true);
    assert.match(half.body.error, /exec failed[^]*some output/);
    const long = await run('long');
    assert.equal(long.body.output.length, 65536);
    assert.match(long.body.output, /END$/);
    assert.match(long.body.truncated, /only the last/);
  } finally {
    await node.close();
  }
});

test('control: a component redeploy the node skips is an error with its reason', async () => {
  const node = await ownerNode();
  try {
    const { isError, body } = await call(configFor(node.base), 'flux_control_app', {
      name: 'vault',
      action: 'redeploy',
      component: 'web',
      scope: 'node',
      hard: true,
    });
    assert.equal(isError, true);
    assert.match(body.error, /Restore is running/);
  } finally {
    await node.close();
  }
});

test('files: a .json file is a file, a refusal is not, and a large or existing one is refused', async () => {
  const node = await ownerNode();
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-json-'));
  try {
    const read = (file: string, localPath?: string) =>
      call(configFor(node.base), 'flux_read_app_files', {
        name: 'vault',
        action: 'read',
        path: file,
        ...(localPath ? { localPath } : {}),
      });
    const json = await read('config.json');
    assert.equal(json.isError, false, JSON.stringify(json.body));
    assert.equal(json.body.text, '{"status":"error","data":"my own setting"}');
    const target = path.join(dir, 'out');
    for (const refused of [await read('gone'), await read('gone', target)]) {
      assert.equal(refused.isError, true);
      assert.match(refused.body.error, /File is not accessible/);
    }
    await assert.rejects(readFile(target), /ENOENT/);
    const big = await read('big');
    assert.equal(big.isError, true);
    assert.match(big.body.error, /over 1 MB/);
    await writeFile(target, 'mine');
    const existing = await read('config.json', target);
    assert.equal(existing.isError, true);
    assert.match(existing.body.error, /already exists/);
    assert.equal(await readFile(target, 'utf8'), 'mine');
  } finally {
    await node.close();
  }
});

test("files: a v1-v3 app's volume is addressed as the component null", async () => {
  const node = await ownerNode();
  try {
    const { isError, body } = await call(configFor(node.base), 'flux_read_app_files', {
      name: 'legacy',
      action: 'list',
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.equal(body.component, 'legacy');
    assert.equal(body.entries[0].name, 'appdata');
  } finally {
    await node.close();
  }
});

test('files: content that is not base64 is refused before it is written', async () => {
  const node = await ownerNode();
  try {
    const { isError, body } = await call(configFor(node.base), 'flux_change_app_files', {
      name: 'vault',
      action: 'write',
      path: 'x',
      encoding: 'base64',
      content: 'data:text/plain;base64,aGVsbG8=',
    });
    assert.equal(isError, true);
    assert.match(body.error, /not valid base64/);
    assert.equal(node.last('/ioutils/fileupload/'), undefined);
  } finally {
    await node.close();
  }
});

test("inspect leaves the environment out; processes and changes are the node's own answers", async () => {
  const node = await ownerNode();
  try {
    const inspect = await call(configFor(node.base), 'flux_inspect_app', { name: 'vault' });
    assert.equal(inspect.isError, false, JSON.stringify(inspect.body));
    assert.equal(inspect.body.data.restartCount, 2);
    assert.equal(inspect.body.data.cpus, 0.5);
    assert.equal(JSON.stringify(inspect.body).includes('s3cr3t'), false);
    const top = await call(configFor(node.base), 'flux_inspect_app', {
      name: 'vault',
      view: 'processes',
    });
    assert.deepEqual(top.body.data, { Titles: ['PID'], Processes: [['1']] });
    const changes = await call(configFor(node.base), 'flux_inspect_app', {
      name: 'vault',
      view: 'changes',
    });
    assert.deepEqual(changes.body.data, [{ Path: '/etc/x', Kind: 0 }]);
  } finally {
    await node.close();
  }
});

test('install errors come newest first; history comes oldest first with what each message paid', async () => {
  const node = await ownerNode();
  try {
    const errors = await call(configFor(node.base), 'flux_get_install_errors', { name: 'vault' });
    assert.deepEqual(
      errors.body.errors.map((e: { error: string }) => e.error),
      ['new', 'old'],
    );
    const history = await call(configFor(node.base), 'flux_get_app_history', { name: 'vault' });
    assert.equal(history.isError, false, JSON.stringify(history.body));
    assert.deepEqual(
      history.body.messages.map((m: { type: string; paidFlux: number }) => [m.type, m.paidFlux]),
      [
        ['fluxappregister', 24],
        ['fluxappupdate', 0],
      ],
    );
    assert.equal(
      node.last('/apps/permanentmessages')?.url,
      '/apps/permanentmessages?appname=vault',
    );
  } finally {
    await node.close();
  }
});

test('placement is asked with the spec as JSON from a signed-in Flux ID', async () => {
  const node = await ownerNode();
  try {
    const { isError, body } = await call(configFor(node.base), 'flux_check_placement', {
      spec: { instances: 3, geolocation: ['acEU'] },
    });
    assert.equal(isError, false, JSON.stringify(body));
    assert.deepEqual(body, { instances: 3, satisfiable: true });
    const sent = node.last('/apps/placementfeasibility');
    assert.equal(sent?.signed, true);
    assert.equal(sent?.contentType, 'application/json');
  } finally {
    await node.close();
  }
});

test('files: list a folder, read text and binary files, and save a file to a local path', async () => {
  const node = await ownerNode();
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-files-'));
  try {
    const config = configFor(node.base);
    const listed = await call(config, 'flux_read_app_files', {
      name: 'vault',
      action: 'list',
      path: 'conf',
    });
    assert.equal(listed.body.entries[0].name, 'a.conf');
    const text = await call(config, 'flux_read_app_files', {
      name: 'vault',
      action: 'read',
      path: 'conf/a.conf',
    });
    assert.equal(text.body.text, 'key=value\n');
    const binary = await call(config, 'flux_read_app_files', {
      name: 'vault',
      action: 'read',
      path: 'blob.bin',
    });
    assert.equal(binary.body.base64, Buffer.from([0, 1, 2, 255]).toString('base64'));
    const saved = path.join(dir, 'blob.bin');
    await call(config, 'flux_read_app_files', {
      name: 'vault',
      action: 'read',
      path: 'blob.bin',
      localPath: saved,
    });
    assert.deepEqual([...(await readFile(saved))], [0, 1, 2, 255]);
    const missing = await call(config, 'flux_read_app_files', {
      name: 'vault',
      action: 'read',
      path: 'missing',
    });
    assert.equal(missing.isError, true);
    assert.match(missing.body.error, /File not found/);
  } finally {
    await node.close();
  }
});

test('files: write uploads the content under its name and folder; mkdir, rename and move reach the node', async () => {
  const node = await ownerNode();
  try {
    const config = configFor(node.base);
    const written = await call(config, 'flux_change_app_files', {
      name: 'vault',
      action: 'write',
      path: 'conf/new.conf',
      content: 'a=1',
    });
    assert.equal(written.isError, false, JSON.stringify(written.body));
    const upload = node.last('/ioutils/fileupload/');
    assert.equal(upload?.url, '/ioutils/fileupload/volume/vault/web?folder=conf&filename=new.conf');
    assert.match(upload!.contentType, /^multipart\/form-data/);
    assert.match(upload!.body.toString(), /a=1/);

    await call(config, 'flux_change_app_files', { name: 'vault', action: 'mkdir', path: 'conf/d' });
    assert.equal(node.last('/apps/createfolder/')?.url, '/apps/createfolder/vault/web/conf%2Fd');
    await call(config, 'flux_change_app_files', {
      name: 'vault',
      action: 'rename',
      path: 'conf/d',
      newName: 'e',
    });
    assert.equal(node.last('/apps/renameobject/')?.url, '/apps/renameobject/vault/web/conf%2Fd/e');

    const moved = await call(config, 'flux_change_app_files', {
      name: 'vault',
      action: 'move',
      path: 'conf/e',
      destination: 'old/e',
    });
    assert.equal(moved.isError, false, JSON.stringify(moved.body));
    assert.deepEqual(JSON.parse(node.last('/apps/moveobject')!.body.toString()), {
      appname: 'vault',
      component: 'web',
      source: 'conf/e',
      destination: 'old/e',
      overwrite: false,
    });
    assert.ok(node.seen.filter((s) => s.url === '/apps/operations/op_move').length >= 2);
  } finally {
    await node.close();
  }
});

test("files: a job that fails is reported as the node's reason", async () => {
  const node = await ownerNode();
  try {
    const removed = await call(configFor(node.base), 'flux_change_app_files', {
      name: 'vault',
      action: 'remove',
      path: 'conf',
    });
    assert.equal(removed.isError, true);
    assert.match(removed.body.error, /read-only/);
  } finally {
    await node.close();
  }
});

test("backups: create, list, download and remove address the component's backup on its volume", async () => {
  const node = await ownerNode();
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-backup-'));
  try {
    const config = configFor(node.base);
    const created = await call(config, 'flux_backup_app', { name: 'vault', action: 'create' });
    assert.equal(created.isError, false, JSON.stringify(created.body));
    assert.match(created.body.progress, /Finalizing\.\.\.$/);
    assert.deepEqual(JSON.parse(node.last('/apps/appendbackuptask')!.body.toString()), {
      appname: 'vault',
      backup: [{ component: 'web', backup: true }],
    });
    const listed = await call(config, 'flux_backup_app', { name: 'vault', action: 'list' });
    assert.equal(listed.body.backups[0].entries[0].name, 'backup_web.tar.gz');
    assert.equal(
      decodeURIComponent(node.last('/backup/getlocalbackuplist/')!.url.split('/')[3]!),
      `${MOUNT}/backup/local`,
    );
    const saved = path.join(dir, 'web.tar.gz');
    await call(config, 'flux_backup_app', { name: 'vault', action: 'download', localPath: saved });
    assert.equal(await readFile(saved, 'utf8'), 'tarball');
    assert.equal(
      decodeURIComponent(node.last('/backup/downloadlocalfile/')!.url.split('/')[3]!),
      `${MOUNT}/backup/local/backup_web.tar.gz`,
    );
    const removed = await call(config, 'flux_backup_app', { name: 'vault', action: 'remove' });
    assert.deepEqual(removed.body.removed, ['web']);
  } finally {
    await node.close();
  }
});

test('restore: remote needs a url per component; upload sends the archive under the name FluxOS restores from', async () => {
  const node = await ownerNode();
  const dir = await mkdtemp(path.join(tmpdir(), 'owner-restore-'));
  try {
    const config = configFor(node.base);
    const missingUrl = await call(config, 'flux_restore_app', {
      name: 'vault',
      from: 'remote',
      components: [{ component: 'web' }],
    });
    assert.equal(missingUrl.isError, true);
    const unreachable = await call(config, 'flux_restore_app', {
      name: 'vault',
      from: 'remote',
      components: [{ component: 'web', url: 'http://unreachable.example/web.tar.gz' }],
    });
    assert.equal(unreachable.isError, true);
    assert.match(unreachable.body.error, /Failed to download/);
    const archive = path.join(dir, 'web.tar.gz');
    await writeFile(archive, 'tarball');
    const restored = await call(config, 'flux_restore_app', {
      name: 'vault',
      from: 'upload',
      components: [{ component: 'web' }],
      localPath: archive,
    });
    assert.equal(restored.isError, false, JSON.stringify(restored.body));
    assert.equal(
      node.last('/ioutils/fileupload/')?.url,
      '/ioutils/fileupload/backup/vault/web?filename=backup_web.tar.gz',
    );
    assert.deepEqual(JSON.parse(node.last('/apps/appendrestoretask')!.body.toString()), {
      appname: 'vault',
      type: 'upload',
      restore: [{ component: 'web', restore: true }],
    });
  } finally {
    await node.close();
  }
});

test('hosted mode never reads or writes a local path', async () => {
  const node = await ownerNode();
  try {
    const keys = { fluxIdPrivateKey: OWNER.wif };
    const config = loadConfig({ FLUX_API_URL: node.base, FLUX_NODE_URL: node.base });
    for (const [tool, args] of [
      [
        'flux_read_app_files',
        { name: 'vault', action: 'read', path: 'blob.bin', localPath: '/etc/passwd' },
      ],
      [
        'flux_change_app_files',
        { name: 'vault', action: 'write', path: 'x', localPath: '/etc/passwd' },
      ],
      ['flux_backup_app', { name: 'vault', action: 'download', localPath: '/tmp/x' }],
    ] as const) {
      const { isError, body } = await call(config, tool, { ...args, ...keys }, true);
      assert.equal(isError, true, tool);
      assert.match(body.error, /hosted server does not offer/, tool);
    }
    assert.equal(
      node.seen.some((s) => s.url.startsWith('/ioutils/fileupload/')),
      false,
    );
  } finally {
    await node.close();
  }
});
