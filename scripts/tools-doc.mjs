#!/usr/bin/env node
/**
 * Writes docs/TOOLS.md from the tool definitions the server registers, so the
 * reference never drifts from the code. Run after `yarn build`:
 *
 *   yarn docs:tools
 *
 * Uses an in-memory MCP client; no network, no keys.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { loadConfig } from '../dist/config.js';
import { createServer, SERVER_VERSION } from '../dist/server.js';
import { CLOUD_TOOLS } from '../dist/cloud/tools.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Withdrawals are documented too, marked as off by default.
const server = createServer(loadConfig({ FLUX_CLOUD_ENABLE_WITHDRAWALS: '1' }));
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const client = new Client({ name: 'tools-doc', version: '0' });
await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
const { tools } = await client.listTools();
await client.close();

const info = new Map(CLOUD_TOOLS.map((t) => [t.name, t]));

function typeOf(schema) {
  if (!schema) return 'any';
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(' \\| ');
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf) return schema.anyOf.map(typeOf).join(' \\| ');
  if (schema.type === 'array') return `${typeOf(schema.items)}[]`;
  if (schema.type) return Array.isArray(schema.type) ? schema.type.join(' \\| ') : schema.type;
  return 'any';
}

function cell(text) {
  return String(text ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\n/g, ' ');
}

function section(tool) {
  const t = info.get(tool.name);
  const lines = [
    `### \`${tool.name}\``,
    '',
    `**${tool.title ?? tool.name}.** ${tool.description ?? ''}`,
    '',
  ];
  const facts = [];
  if (t) {
    facts.push(t.kind === 'read' ? 'read only' : 'changes things');
    if (t.scope !== 'varies')
      facts.push(t.scope === 'public' ? 'no key needed' : `scope \`${t.scope}\``);
    if (t.confirm) facts.push('needs `confirm: true` (previews otherwise)');
    if (tool.name === 'cloud_request_withdrawal')
      facts.push('registered only with `FLUX_CLOUD_ENABLE_WITHDRAWALS=1`');
  } else {
    facts.push(tool.annotations?.readOnlyHint ? 'read only' : 'changes apps or spends FLUX');
  }
  lines.push(`_${facts.join('; ')}_`, '');
  const props = tool.inputSchema?.properties ?? {};
  const required = new Set(tool.inputSchema?.required ?? []);
  const names = Object.keys(props);
  if (names.length) {
    lines.push('| Argument | Type | Required | Description |', '| --- | --- | --- | --- |');
    for (const name of names) {
      const p = props[name];
      lines.push(
        `| \`${name}\` | ${cell(typeOf(p))} | ${required.has(name) ? 'yes' : 'no'} | ${cell(p.description)} |`,
      );
    }
    lines.push('');
  } else {
    lines.push('No arguments.', '');
  }
  return lines.join('\n');
}

const cloudRead = tools.filter((t) => info.get(t.name)?.kind === 'read');
const cloudWrite = tools.filter((t) => info.get(t.name)?.kind === 'write');
const fluxos = tools.filter((t) => t.name.startsWith('flux_'));

const out = [
  '# Tool reference',
  '',
  `Generated from the tool definitions of flux-cloud-mcp ${SERVER_VERSION} by \`yarn docs:tools\`. Do not edit by hand.`,
  '',
  'Two groups of tools:',
  '',
  '- **Flux Cloud API tools (`cloud_*`)** act for a Flux Cloud account with its API key (`flx_...`) and pay in USD from the account balance. They work for custodial accounts (e-mail, Google or Apple sign-in). This is the recommended path.',
  '- **FluxOS tools (`flux_*`)** sign with your own Flux ID key and pay in FLUX on-chain from your own payment key. No Flux Cloud account involved.',
  '',
  `Flux Cloud tools: ${cloudRead.length} read, ${cloudWrite.length} write. FluxOS tools: ${fluxos.length}.`,
  '',
  '## Flux Cloud API tools: read',
  '',
  ...cloudRead.map(section),
  '## Flux Cloud API tools: write',
  '',
  'Every tool here that spends money or destroys something returns a preview when `confirm` is missing. Show it to the user and call again with `confirm: true` only after they agree.',
  '',
  ...cloudWrite.map(section),
  '## FluxOS tools (own Flux ID and payment keys)',
  '',
  ...fluxos.map(section),
].join('\n');

writeFileSync(path.join(root, 'docs/TOOLS.md'), out);
console.log(`docs/TOOLS.md: ${tools.length} tools`);
