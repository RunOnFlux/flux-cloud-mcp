/** Guide texts served as MCP resources so a host can load them into context. */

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

1. Describe the app: name, Docker image(s), ports, cpu/ram/hdd per component,
   instance count, term. \`flux_build_spec\` turns that into a v8 spec.
2. \`flux_quote_app\` returns the price in USD and the FLUX to pay.
3. \`flux_deploy_app\` with \`confirm: true\` validates the spec on a node, signs it
   with the Flux ID, broadcasts it, and pays the quoted FLUX from the payment
   address. The transaction carries the message hash in an OP_RETURN.
4. \`flux_wait_for_app\` (or \`flux_get_app\`) reports acceptance and the IPs
   where instances run. Acceptance takes a few minutes; images then pull.

An existing app of the same owner is **updated** by the same call: the new
spec replaces the old, and the network credits the unused part of the old term.
To stop an app early, \`flux_cancel_app\` sends the update its specification
names as its cancellation: the shortest term the network sells.

## Reaching an app

Each instance is reachable at \`http://<node-ip>:<port>\` for every public port
in the spec. The network also serves \`https://<appname>.app.runonflux.io\`
(an alias for the first public port) and \`<appname>_<port>.app.runonflux.io\`
for every public port, load balanced across instances. Custom domains go in the component's
\`domains\` list, one per port, and need a CNAME to \`<appname>.app.runonflux.io\`.

## Rules of thumb

- Names are unique network-wide. The validating tools report any name, port,
  resource or term the network refuses, with the field and the reason; propose
  values and correct what they report.
- Some public ports are billed extra; the spec tools warn when one is used.
- Persisted paths must be prefixed \`r:\` (replicated) to survive instance moves.
- Give images an explicit tag: without one a node pulls whatever \`latest\` is when it installs. Images must be public unless \`repoauth\` is set.
- Terms are given in network months; \`flux_get_network_info\` shows how many
  blocks one month is at the current height. Longer terms are discounted.
- Flux sets only the container's Cmd, never Entrypoint.
`;

export const SPEC_FORMAT = `# Flux v8 application specification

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
a monthly minimum. \`flux_get_pricing\` returns the live rate card, the
pay-in-FLUX discount and estimates for reference sizes.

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
- **Node-local data disappears.** Instances move when nodes churn. Persist
  with \`r:\` and run 3+ instances if the data matters.
- **Entrypoint images.** Flux only sets Cmd, so an image whose ENTRYPOINT is a
  binary cannot be given a shell command through \`commands\`.
- **Ports must be unique per node.** Two apps using the same public port
  cannot share a node; pick unusual ports, as \`flux_build_spec\` does.
- **Non-streamed HTTP through the shared domain times out at 25 s.** Long
  requests must stream or use the direct \`ip:port\`.
- **Updates cost the difference.** The network credits the unused part of the
  previous term; a mid-term update with the same resources is nearly free.
- **Enterprise apps need ArcaneOS nodes.** Only they can decrypt and validate
  a private spec; this server selects one automatically.
`;
