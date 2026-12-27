import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../src/config.js';
import { createServer } from '../src/server.js';

const SPENDING_OR_CHANGING = [
  'flux_deploy_app',
  'flux_control_app',
  'flux_cancel_app',
  'flux_exec_in_app',
  'flux_change_app_files',
  'flux_backup_app',
  'flux_restore_app',
  'flux_transfer_app',
];

async function listTools(hosted: boolean) {
  const server = createServer(loadConfig({}), { hosted });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return tools;
}

for (const hosted of [false, true]) {
  test(`every tool says whether it is read-only or changes apps (${hosted ? 'hosted' : 'local'})`, async () => {
    const all = await listTools(hosted);
    const tools = all.filter((t) => t.name.startsWith('flux_'));
    assert.equal(tools.length, 25);
    assert.ok(
      all.some((t) => t.name === 'cloud_whoami'),
      'cloud tools are on by default',
    );
    for (const tool of tools) {
      if (tool.name === 'flux_read_app_files') {
        // It can save to the user's machine, except in hosted mode.
        assert.equal(tool.annotations?.readOnlyHint, hosted, tool.name);
        continue;
      }
      const changes = SPENDING_OR_CHANGING.includes(tool.name);
      assert.equal(tool.annotations?.readOnlyHint, !changes, tool.name);
      if (changes) assert.equal(tool.annotations?.destructiveHint, true, tool.name);
    }
  });
}

test('FLUX_MCP_TOOLSETS picks the tool groups', async () => {
  const only = async (value: string) => {
    const server = createServer(loadConfig({ FLUX_MCP_TOOLSETS: value }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const { tools } = await client.listTools();
    await client.close();
    return tools.map((t) => t.name);
  };
  const fluxos = await only('fluxos');
  assert.ok(fluxos.every((n) => n.startsWith('flux_')));
  const cloud = await only('cloud');
  assert.ok(cloud.every((n) => n.startsWith('cloud_')));
  assert.ok(cloud.includes('cloud_deploy_app'));
  const read = await only('cloud-read');
  assert.ok(!read.includes('cloud_deploy_app'));
  assert.ok(read.includes('cloud_list_apps'));
});
