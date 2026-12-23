/** Guide texts served as MCP resources so a host can load them into context. */

import { BANNED_HOST_PORTS, FluxAppSpecV9, PREMIUM_HOST_PORTS } from '@runonflux/flux-spec';

export const OVERVIEW = `# Flux Cloud, for agents

Flux Cloud is a decentralized cloud: thousands of independently operated
nodes run Docker containers for a monthly price paid in FLUX. There is no
account to create. Two secp256k1 keys are all the identity there is:

- **Flux ID** (a "1..." address, also called ZelID): owns apps. It signs the
  app specification and API sessions. It never holds funds.
- **Payment address** (a "t1..." address): holds FLUX and pays deployment
  fees on-chain. It can be rotated without changing app ownership.

Both come from \`FLUX_ID_PRIVATE_KEY\` and \`FLUX_PAYMENT_PRIVATE_KEY\` in this
server's environment. \`flux_generate_keys\` creates a fresh pair.

## How a deployment works

1. Write the spec. Until the network accepts v9, describe the app (name,
   Docker images, ports, cpu/ram/hdd per component, instance count, term) and
   \`flux_build_spec\` turns that into a v8 spec. Once it accepts v9, write a v9
   document as \`flux://guide/spec-format-v9\` describes; \`flux_get_network_info\`
   says which the network takes.
2. \`flux_quote_app\` returns the price in USD and the FLUX to pay.
3. \`flux_deploy_app\` with \`confirm: true\` validates the spec on a node, signs it
   with the Flux ID, broadcasts it, and pays the quoted FLUX from the payment
   address. The transaction carries the message hash in an OP_RETURN.
4. \`flux_wait_for_app\` (or \`flux_get_app\`) reports acceptance and the IPs
   where instances run. Acceptance takes a few minutes; images then pull.

An existing app of the same owner is **updated** by the same call: the new
spec replaces the old and keeps the app's current end date, so a change that
buys nothing is free and the network pays it. With \`renew: true\` the update
buys the spec's term from now instead, crediting the unused part of the old one.
To stop an app early, \`flux_cancel_app\` sends the update its specification
names as its cancellation: the shortest term the network sells.

## Reaching an app

Each instance is reachable at \`http://<node-ip>:<port>\` for every public port
in the spec. On mainnet the network also serves \`https://<appname>.app.runonflux.io\`
(an alias for the first public port) and \`<appname>_<port>.app.runonflux.io\`
for every public port, load balanced across instances. Custom domains are set per port (a v8
component's \`domains\`, a v9 component's \`loadBalancing\`) and need a CNAME to
\`<appname>.app.runonflux.io\`.

## Rules of thumb

- Names are unique network-wide. The validating tools report any name, port,
  resource or term the network refuses, with the field and the reason; propose
  values and correct what they report.
- Some public ports are billed extra; the spec tools warn when one is used.
- Persisted data must be replicated to survive instance moves: \`r:\` in a v8
  \`containerData\`, the \`syncFirst\` sync mode in v9.
- Give images an explicit tag: without one a node pulls whatever \`latest\` is when it installs. Images must be public unless a registry login is set (v8 \`repoauth\`, v9 \`imageAuth\`).
- Terms are given in network months; \`flux_get_network_info\` shows how many
  blocks one month is at the current height. Longer terms are discounted.
- Flux sets only the container's Cmd, never Entrypoint.
`;

export const SPEC_FORMAT_V8 = `# Flux v8 application specification

\`\`\`json
{
  "version": 8,
  "name": "myapp",
  "description": "What it is",
  "owner": "1YourFluxIdAddress",
  "compose": [
    {
      "name": "web",
      "description": "Web front end",
      "repotag": "nginx:1.27-alpine",
      "ports": [31080],
      "domains": [""],
      "environmentParameters": ["KEY=value"],
      "commands": [],
      "containerPorts": [80],
      "containerData": "r:/usr/share/nginx/html",
      "cpu": 0.5,
      "ram": 500,
      "hdd": 5,
      "repoauth": ""
    }
  ],
  "instances": 3,
  "contacts": [],
  "geolocation": [],
  "expire": 88000,
  "nodes": [],
  "staticip": false,
  "enterprise": ""
}
\`\`\`

Field notes:

- \`compose\`: the components. Each is one container. Components of one app
  share a network and reach each other by component name.
- \`ports\` / \`containerPorts\` / \`domains\`: parallel arrays, one entry per
  exposed port. \`domains\` entries are "" or a custom domain.
- \`environmentParameters\`: "KEY=value" strings.
- \`commands\`: strings passed as the container Cmd.
- \`containerData\`: the path inside the container that persists. Prefixes:
  \`r:\` replicate across instances (Syncthing), \`g:\` primary/standby
  replication, \`s:\` sync only. Multiple paths: "r:/data|/config".
- \`cpu\`: cores. \`ram\`: MB. \`hdd\`: GB of persistent storage.
- \`instances\`: copies, each on a different node.
- \`expire\`: term in blocks. Omit it for one network month from now.
- \`geolocation\`: rules like "acEU" (allow continent EU), "acNA_US" (allow a
  country), "a!cAS" (deny a continent), "acALL". Empty means anywhere.
- \`nodes\`: pin to specific node IPs (adds the scope surcharge).
- \`staticip\`: only nodes with a static IP (surcharge).
- \`enterprise\`: "" for a normal app. For a private app the components are
  encrypted into this field and \`compose\` is published empty; only the node
  running it can decrypt. Use \`enterprise\` in \`flux_deploy_app\`.
`;

export const PRICING = `# Flux Cloud pricing

Prices are set in US dollars and paid in FLUX. This server always quotes the
Flux Cloud USD price, converted at the live FLUX market rate, and paying in
FLUX earns a discount.

An app is priced from its resources (cpu, ram, storage), its instance count
and term, and surcharges for some public ports, node pinning, private apps and
static IP nodes. Small apps and longer terms are discounted, and every app has
a monthly minimum. \`flux_get_pricing\` returns the rate card in force and
the network's price for reference sizes.

\`flux_quote_app\` returns the authoritative figure from the network; the same
endpoint prices updates, crediting the unused part of the previous term.
`;

export const GOTCHAS = `# Things that are easy to get wrong on Flux

- **Underpaying burns FLUX.** Nodes drop an underpaid message silently and the
  payment is not refunded. This server pays the quoted amount and re-checks
  the network's minimum immediately before broadcasting.
- **The message lives one hour.** Payment has to be broadcast within an hour of
  registration; this server does both in one step.
- **Acceptance is not instant.** The payment needs a confirmation (about 30
  seconds per block), then nodes pair it with the message. Expect 2-10
  minutes, then image pull time.
- **Node-local data disappears.** Instances move when nodes churn. Replicate
  it (v8 \`r:\`, v9 \`syncFirst\`) and run 3+ instances if the data matters.
- **Entrypoint images.** Flux only sets Cmd, so an image whose ENTRYPOINT is a
  binary cannot be given a shell command through \`commands\`.
- **Ports must be unique per node.** Two apps using the same public port
  cannot share a node; pick unusual ports, as \`flux_build_spec\` does for v8.
- **Non-streamed HTTP through the shared domain times out at 25 s.** Long
  requests must stream or use the direct \`ip:port\`.
- **An update keeps the end date unless it renews.** One with the same
  resources is free; with \`renew: true\` it buys a new term, less the unused
  part of the old one.
- **Enterprise apps need ArcaneOS nodes.** Only they can decrypt and validate
  a private spec; this server selects one automatically.
`;

/** A JSON Schema node, as far as the guide reads it. */
interface SchemaNode {
  $ref?: string;
  type?: string | readonly string[];
  const?: unknown;
  enum?: readonly unknown[];
  oneOf?: readonly SchemaNode[];
  default?: unknown;
  description?: string;
  required?: readonly string[];
  properties?: Record<string, SchemaNode>;
  'x-secret'?: boolean;
  /** The schema's other keywords, which the guide does not read. */
  [keyword: string]: unknown;
}

/** A node's type in a few words: its `$ref`'s name, its constant, its choices or its JSON type. */
function typeOf(node: SchemaNode): string {
  if (node.$ref) return node.$ref.replace('#/$defs/', '');
  if (node.const !== undefined) return JSON.stringify(node.const);
  if (node.enum) return node.enum.map((v) => JSON.stringify(v)).join(' | ');
  if (typeof node.type === 'string') return node.type;
  if (node.type) return node.type.join(' | ');
  if (node.oneOf) return [...new Set(node.oneOf.map(typeOf))].join(' | ');
  return 'object';
}

/** One section of the guide: every property of `node`, as the schema states it. */
function section(title: string, node: SchemaNode | undefined): string {
  if (!node?.properties) return '';
  const required = new Set(node.required ?? []);
  const lines = Object.entries(node.properties).map(([name, field]) => {
    const notes = [typeOf(field)];
    if (required.has(name)) notes.push('required');
    if (field.default !== undefined) notes.push(`default ${JSON.stringify(field.default)}`);
    if (field['x-secret']) notes.push('private app only');
    return `- \`${name}\` (${notes.join(', ')})${field.description ? `: ${field.description}` : ''}`;
  });
  return `## ${title}\n\n${lines.join('\n')}\n`;
}

/** Port numbers as the constraints give them: single ports, then inclusive ranges. */
function portList(ports: typeof BANNED_HOST_PORTS | typeof PREMIUM_HOST_PORTS): string {
  return [...ports.individual.map(String), ...ports.ranges.map(([lo, hi]) => `${lo}-${hi}`)].join(
    ', ',
  );
}

/**
 * The v9 specification, field by field, from flux-spec's submission schema:
 * each field's type, whether it is required, its default and its description,
 * and the host ports the network refuses or bills extra.
 */
export function specFormatV9(): string {
  const schema: SchemaNode & { $defs: Record<string, SchemaNode> } = FluxAppSpecV9.submissionSchema;
  const defs = schema.$defs;
  return [
    '# Flux v9 application specification\n\n' +
      "Generated from flux-spec's v9 submission schema. A field with a default may be left out;\n" +
      'the network fills it in. Write the document as JSON and pass it as `spec`; validation\n' +
      'reports each field the network refuses, with its path and the reason. Components are\n' +
      "keyed by name in `components`, ports by name in each component's `ports`. A private\n" +
      'app (any `private app only` field, or `private: true`) is sealed for the network.\n',
    section('The app', schema),
    section('contacts', schema.properties?.contacts),
    section('placement', schema.properties?.placement),
    section('A component (`components.<name>`)', defs.component),
    section('persistentStorage', defs.persistentStorage),
    section('A mount (`persistentStorage.mounts.<path>`)', defs.mount),
    section('A port (`ports.<name>`)', defs.portEntry),
    section('A load balancer (`loadBalancing.<port name>`)', defs.loadBalancingEntry),
    '## Host ports\n\n' +
      `Refused: ${portList(BANNED_HOST_PORTS)}.\n\n` +
      `Billed extra: ${portList(PREMIUM_HOST_PORTS)}.\n`,
  ]
    .filter(Boolean)
    .join('\n');
}
