# Flux Cloud MCP server

An [MCP](https://modelcontextprotocol.io) server that lets any AI agent use
[Flux Cloud](https://runonflux.com), the decentralized cloud: quote an app in
US dollars, deploy it, pay for it, watch it come up, read its logs, update it,
and cancel it. Works with Claude Code, Claude Desktop, Cursor, Windsurf,
OpenCode and every other MCP host.

It works in two ways. Pick one, or use both:

| Way                                  | Tools     | Credential                                        | Pays with                           |
| ------------------------------------ | --------- | ------------------------------------------------- | ----------------------------------- |
| **Flux Cloud account** (recommended) | `cloud_*` | A Flux Cloud API key, `FLUX_CLOUD_API_KEY`        | The account's USD balance           |
| **Own Flux ID**, no account          | `flux_*`  | `FLUX_ID_PRIVATE_KEY`, `FLUX_PAYMENT_PRIVATE_KEY` | FLUX on-chain from your own address |

With a Flux Cloud API key the agent can do what you do in the
[Flux Cloud console](https://cloud.runonflux.com): deploy and update Flux apps,
rent GPU and CPU machines, run serverless endpoints, read balance, invoices
and usage. It works for accounts that sign in with e-mail, Google or Apple,
whose Flux identity Flux holds for them (custodial accounts). See
[Flux Cloud API key tools](#flux-cloud-api-key-tools).

Without an account, two keys are the whole identity:

| Key                        | Address               | Role                                                                 |
| -------------------------- | --------------------- | -------------------------------------------------------------------- |
| `FLUX_ID_PRIVATE_KEY`      | Flux ID, `1...`       | Owns apps. Signs specifications and API sessions. Never holds funds. |
| `FLUX_PAYMENT_PRIVATE_KEY` | Flux address, `t1...` | Holds FLUX and pays deployment fees on-chain.                        |

The server generates a pair for you (`flux_generate_keys`); fund the payment
address with FLUX and deploy.

## Flux Cloud API key tools

The `cloud_*` tools call the Flux Cloud API (`https://api.compute.runonflux.io/v1`)
with your API key, sent as `Authorization: Bearer flx_...`. The key acts for the
account or team that made it, within its scopes, its daily spending limit, its
expiry and its IP allowlist. Everything is paid in USD from the account balance.

### Create a key

1. Sign in at [cloud.runonflux.com](https://cloud.runonflux.com).
2. Open **Account**, tab **Developer**, section **API keys**
   ([direct link](https://cloud.runonflux.com/account#api-keys)). For a team,
   switch to the team first: a key belongs to the organisation it was made in.
3. Give it a name, the scopes the agent needs, a daily USD limit and an expiry.
   Copy the key: it is shown once.

| Scope     | Lets the agent                                                           |
| --------- | ------------------------------------------------------------------------ |
| `read`    | Read apps, rentals, endpoints, balance, invoices, usage                  |
| `deploy`  | Quote, deploy, update, renew and hand over Flux apps; rental containers  |
| `rent`    | Rent, start, stop and destroy machines; volumes, reservations, endpoints |
| `pay`     | Spending alerts and limits                                               |
| `provide` | Provider machines and earnings (for people who rent out hardware)        |

Give the smallest set that does the job, a daily limit you are comfortable
with, and an expiry. The key's maker's role in the team still applies: a
viewer's key cannot deploy whatever its scopes say.

### Set it up

Claude Code:

```bash
claude mcp add flux-cloud -s user -e FLUX_CLOUD_API_KEY=flx_... -- npx -y @runonflux/flux-cloud-mcp
```

Claude Desktop, Cursor, Windsurf and other hosts with a JSON config:

```json
{
  "mcpServers": {
    "flux-cloud": {
      "command": "npx",
      "args": ["-y", "@runonflux/flux-cloud-mcp"],
      "env": { "FLUX_CLOUD_API_KEY": "flx_...", "FLUX_MCP_TOOLSETS": "cloud" }
    }
  }
}
```

Hosted (no install, for claude.ai connectors, ChatGPT and other remote MCP
clients): add `https://mcp.runonflux.com/mcp?toolsets=cloud` as a remote server
and have the client send the header `Authorization: Bearer flx_...` (or
`X-Flux-Cloud-Api-Key: flx_...`). The hosted server uses the key for that
request only and never stores or logs it; there is no server-side key to fall
back on. Claude Code example:

```bash
claude mcp add --transport http flux-cloud "https://mcp.runonflux.com/mcp?toolsets=cloud" \
  --header "Authorization: Bearer flx_..."
```

`FLUX_MCP_TOOLSETS` (or `?toolsets=` on the hosted URL) chooses the tools:
`cloud`, `fluxos`, `cloud-read` (only the read tools, for support or reporting
agents), or a comma separated mix. Both `cloud` and `fluxos` by default.

### What the agent can do

- **Account:** `cloud_whoami`, `cloud_get_balance`, `cloud_get_usage`,
  `cloud_list_invoices`, `cloud_get_statement`, `cloud_list_spending_alerts`,
  `cloud_manage_spending_alert`, `cloud_list_api_keys`, `cloud_get_platform_status`.
- **Flux apps:** `cloud_list_apps`, `cloud_get_app`, `cloud_quote_app`,
  `cloud_deploy_app`, `cloud_update_app`, `cloud_renew_app`,
  `cloud_set_app_auto_renew`, `cloud_transfer_app`, `cloud_release_app`,
  `cloud_link_app`, `cloud_get_app_operation`, `cloud_sign_app_operation`,
  `cloud_inspect_image`.
- **Machines:** `cloud_search_offers`, `cloud_get_machine`, `cloud_list_templates`,
  `cloud_rent_machine`, `cloud_list_rentals`, `cloud_get_rental`,
  `cloud_get_rental_logs`, `cloud_start_rental`, `cloud_stop_rental`,
  `cloud_destroy_rental`, `cloud_set_rental_ssh_keys`, `cloud_run_container`,
  `cloud_remove_container`, `cloud_list_volumes`, `cloud_manage_volume`,
  `cloud_list_reservations`, `cloud_reserve_machine`, `cloud_manage_reservation`.
- **Serverless endpoints:** `cloud_list_endpoints`, `cloud_get_endpoint`,
  `cloud_create_endpoint`, `cloud_update_endpoint`, `cloud_delete_endpoint`,
  `cloud_run_endpoint_job`, `cloud_get_endpoint_job`, `cloud_cancel_endpoint_jobs`.
- **Providers:** `cloud_get_provider_earnings`, `cloud_list_provider_machines`.
- **Anything else to read:** `cloud_api_request` (GET only, allow-listed paths).

Every argument is in [docs/TOOLS.md](docs/TOOLS.md).

### Safety

- Tools that spend money or destroy something (deploy, update, renew, rent,
  start, stop, destroy, reserve, delete, transfer, run a job) answer with a
  preview (price, balance, what changes) unless called with `confirm: true`.
  The server's instructions tell the agent to show the preview and wait for
  the user's agreement.
- The server never starts a payment: top-ups are made by a person in the
  console.
- Provider withdrawals are not exposed unless `FLUX_CLOUD_ENABLE_WITHDRAWALS=1`.
  Even then the Flux Cloud API currently refuses withdrawals made with an API
  key (they need a person signed in with a second factor).
- Errors carry the API's own code and message. A missing scope is named
  (`missingScope`), and common refusals come with a hint.
- Keys are redacted from every log line and error.
- `FLUX_CLOUD_ORGANIZATION` (or the `Flux-Organization` header when hosted)
  makes every request assert the team the key must belong to; a key of another
  team is refused with `key_organization_mismatch`.

### Custodial accounts and who signs

A Flux app is owned by a Flux identity that signs every change. In the console,
people who sign in with e-mail, Google or Apple have that identity held for
them by Flux (flux-sso), and teams have one of their own. With an API key:

- **Team apps** (owner kind `org`): the backend signs with the team's identity.
  Deploy, update, renew and transfer work fully. `signer: "auto"` picks this
  whenever the team has an identity.
- **Wallet apps** (owner kind `wallet`): the operation waits for the owner's
  signature. With `FLUX_ID_PRIVATE_KEY` set to that Flux ID (local server only)
  the MCP signs it at once; otherwise pass the signature to
  `cloud_sign_app_operation`.
- **Personal custodial apps** (owner kind `sso`): renewals and auto-renew work.
  New deployments, updates and transfers are signed by Flux only for the person
  signed in to the console, so with an API key they are refused
  (`interactive_required`). Move such apps to a team (in the console) to manage
  them fully with a key.

### Which tools to use

Use the `cloud_*` tools when you have a Flux Cloud account: the agent never
handles private keys or FLUX, spending is capped by the key's limits, and it
covers machines and serverless endpoints too. Use the `flux_*` tools when you
manage apps with your own Flux ID and pay in FLUX, or for what only FluxOS
nodes answer: container logs and stats of an app's instances, restarts, and
reachability checks (`flux_get_app`, `flux_get_app_logs`, `flux_control_app`).
Both sets can run in one server.

## Pricing policy

Every price this server shows is the **Flux Cloud USD price**, the same one
[home.runonflux.io](https://home.runonflux.io) charges, converted to FLUX at the
live market rate with the 5 percent pay-in-FLUX discount. Quotes come from the
network itself (`/apps/calculatefiatandfluxprice`), so they include the $0.99
minimum, hardware and term discounts, and update credits.

The blockchain's own acceptance threshold is several times lower. It is never
shown as a price; it is only checked as a guard before a payment is broadcast.

## Install

```bash
npm install -g @runonflux/flux-cloud-mcp     # or: yarn global add @runonflux/flux-cloud-mcp
```

Or run it without installing: `npx @runonflux/flux-cloud-mcp`.

### Claude Code

```bash
claude mcp add flux-cloud -s user \
  -e FLUX_ID_PRIVATE_KEY=<wif> -e FLUX_PAYMENT_PRIVATE_KEY=<wif> \
  -- npx -y @runonflux/flux-cloud-mcp
```

### Claude Desktop, Cursor, Windsurf (JSON config)

```json
{
  "mcpServers": {
    "flux-cloud": {
      "command": "npx",
      "args": ["-y", "@runonflux/flux-cloud-mcp"],
      "env": {
        "FLUX_ID_PRIVATE_KEY": "<wif of the Flux ID>",
        "FLUX_PAYMENT_PRIVATE_KEY": "<wif of the payment address>"
      }
    }
  }
}
```

Keys are optional. Without them every read-only tool works, and
`flux_generate_keys` will create a pair to put into the config.

### OpenCode

```json
{
  "mcp": {
    "flux-cloud": {
      "type": "local",
      "command": ["npx", "-y", "@runonflux/flux-cloud-mcp"],
      "environment": {
        "FLUX_ID_PRIVATE_KEY": "<wif>",
        "FLUX_PAYMENT_PRIVATE_KEY": "<wif>"
      }
    }
  }
}
```

## Tools

| Tool                      | What it does                                                                                                            | Spends FLUX    |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------- |
| `flux_get_identity`       | Flux ID, payment address, balance in FLUX and USD                                                                       | no             |
| `flux_generate_keys`      | New Flux ID + payment key pair with setup instructions                                                                  | no             |
| `flux_get_pricing`        | USD rate card, FLUX/USD rate, pay-in-FLUX discount, reference-size estimates                                            | no             |
| `flux_build_spec`         | Simple description (image, ports, cpu/ram/hdd, months) to a full v8 spec, until the network accepts v9                  | no             |
| `flux_validate_spec`      | flux-spec's rules, then verification on a FluxOS node, for a v8 or v9 document                                          | no             |
| `flux_quote_app`          | USD price and FLUX to pay, for a registration or an update                                                              | no             |
| `flux_deploy_app`         | Plan (default) or, with `confirm=true`, sign, broadcast and pay                                                         | with `confirm` |
| `flux_wait_for_app`       | Poll until accepted and instances run; returns URLs                                                                     | no             |
| `flux_get_app`            | Any app's spec, expiry, instances, URLs                                                                                 | no             |
| `flux_list_my_apps`       | Apps owned by the Flux ID, with instance counts and days left                                                           | no             |
| `flux_get_app_logs`       | Container logs from a running instance (owner only); component auto-selected, private apps decrypted with the owner key | no             |
| `flux_get_app_stats`      | Live CPU/memory/network of an instance (owner only)                                                                     | no             |
| `flux_control_app`        | Start, stop, restart, redeploy (also one component) or remove instances, per node or globally                           | no             |
| `flux_exec_in_app`        | Run a command in a container (owner only)                                                                               | no             |
| `flux_inspect_app`        | Container state, processes or changed files (owner only; environment left out)                                          | no             |
| `flux_get_install_errors` | Install errors nodes reported for the app                                                                               | no             |
| `flux_check_placement`    | How many nodes and fault domains can hold an app, before deploying                                                      | no             |
| `flux_get_app_history`    | Registration and every update, with owner, term and FLUX paid                                                           | no             |
| `flux_read_app_files`     | List a folder or read a file in a component's volume (owner only)                                                       | no             |
| `flux_change_app_files`   | Write, mkdir, rename, move or remove in a component's volume (owner only)                                               | no             |
| `flux_backup_app`         | Back up components on a node; list, download or remove backups (owner only)                                             | no             |
| `flux_restore_app`        | Restore components from the node's backup, a URL or an upload (owner only)                                              | no             |
| `flux_transfer_app`       | Hand an app to another Flux ID, keeping its spec and end date                                                           | with `confirm` |
| `flux_cancel_app`         | End an app early by shortening its term                                                                                 | with `confirm` |
| `flux_get_network_info`   | Node counts, height, FLUX/USD, deployment address                                                                       | no             |

The `cloud_*` tools, which act for a Flux Cloud account with its API key, are
listed under [Flux Cloud API key tools](#flux-cloud-api-key-tools). Every
argument of every tool is in [docs/TOOLS.md](docs/TOOLS.md).

Resources `flux://guide/overview`, `flux://guide/spec-format`,
`flux://guide/pricing` and `flux://guide/gotchas` give the agent the domain
knowledge; the `deploy_on_flux` prompt walks it through a deployment.

## A typical session

```
> deploy nginx on flux, 3 instances, one month

flux_get_identity      -> Flux ID 1Ab..., payer t1Cd..., 996.98 FLUX ($48.74)
flux_build_spec        -> v8 spec, port 39978 -> 80, r:/data, valid
flux_quote_app         -> $0.99 for 1 month, pay 19.24 FLUX (5% FLUX discount)
   user agrees
flux_deploy_app confirm=true
                       -> message hash 8d2f..., paid 19.24 FLUX, txid 0c41...
flux_wait_for_app      -> accepted at height 2941560, 3/3 instances running
                          https://myapp.app.runonflux.io
```

## How a deployment works

1. The spec is verified through `api.runonflux.io` exactly as it will be at
   registration (image reachable, architecture, ports, name free). If the
   balancer refuses, a few healthy nodes are probed and tried in turn.
2. The network quotes the USD price; the server checks the payer's balance.
3. With `confirm=true` the Flux ID signs the spec, the same endpoint
   broadcasts it to the network and returns a 64-character message hash.
4. The payment address sends the quoted FLUX to the network deployment
   address with the hash in an OP_RETURN output. Right before signing, the
   amount is re-checked against a freshly fetched price table, because an
   underpaid message is dropped silently and the FLUX is not refunded.
5. Nodes pair the confirmed payment with the message and publish the app.
   Instances then spawn and pull the image.

Private (enterprise) apps publish an empty component list, so `flux_get_app`,
`flux_get_app_logs` and `flux_get_app_stats` fetch the decrypted specification
from an ArcaneOS node with the owner key when it is configured or passed. Only
component names, images, ports and sizes are returned; environment variables,
commands and registry credentials never leave the server.

Updates use the same tool: an existing app of the same owner gets a
`fluxappupdate` message and the network credits the unused part of the old
term. Private (enterprise) apps are supported through the `enterprise`
argument: components are encrypted for the network and only ArcaneOS nodes
can run them.

## Hosted server: mcp.runonflux.com

The same server also runs on Flux Cloud itself, over Streamable HTTP, for
hosts that cannot start a local process (claude.ai connectors, ChatGPT,
browser and mobile agents). Add it as a remote MCP server:

```
https://mcp.runonflux.com/mcp   (also https://mcp.runonflux.io/mcp)
```

With a Flux Cloud account, send your API key with each request (see
[Flux Cloud API key tools](#flux-cloud-api-key-tools)); that is the simplest
and safest way to use the hosted server.

For the `flux_*` tools the hosted server holds no keys. Read-only tools need none. Tools that sign
or pay take `fluxIdPrivateKey` and `paymentPrivateKey` as call arguments,
used in memory for that call and never logged or stored. The server's
instructions tell agents to create a dedicated pair with `flux_generate_keys`
and to have the user fund only what a deployment needs, rather than asking
for the keys of a wallet used elsewhere. Anything typed into a chat passes
through the AI vendor and the host's history, so treat such a pair as
disposable and keep its balance small. For larger budgets, run the local
server, where keys never leave your machine.

Run your own copy with Docker:

```bash
docker run -p 3000:3000 runonflux/flux-cloud-mcp
```

It is stateless, so any number of instances can sit behind one load balancer.
`GET /healthz` reports liveness. The Flux app specification that runs the
public instance is in `deploy/cloudmcp.json`.

## Configuration

| Variable                        | Default                                            | Purpose                                                                  |
| ------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------ |
| `FLUX_ID_PRIVATE_KEY`           |                                                    | WIF of the Flux ID (owner)                                               |
| `FLUX_PAYMENT_PRIVATE_KEY`      |                                                    | WIF of the paying address                                                |
| `FLUX_API_URL`                  | `https://api.runonflux.io`                         | Load-balanced FluxOS API for reads and quotes                            |
| `FLUX_NODE_URL`                 | auto                                               | Pin one FluxOS node for registrations                                    |
| `FLUX_EXPLORER_URLS`            | `explorer.runonflux.io,flux-explorer.sspwallet.io` | Insight explorers for UTXOs and broadcast                                |
| `FLUX_STATS_URL`                | `https://stats.runonflux.io`                       | USD rate card                                                            |
| `FLUX_RATES_URL`                | `https://viprates.runonflux.io`                    | FLUX market rate                                                         |
| `FLUX_CHAIN`                    | `main`                                             | The chain: `main` or `labnet`                                            |
| `FLUX_APP_DOMAIN`               | `app.runonflux.io` on `main`, none elsewhere       | The network's shared app domain                                          |
| `FLUX_CLOUD_API_KEY`            |                                                    | Flux Cloud API key for the cloud tools (stdio only; ignored when hosted) |
| `FLUX_CLOUD_API_URL`            | `https://api.compute.runonflux.io/v1`              | Flux Cloud API base URL                                                  |
| `FLUX_CLOUD_ORGANIZATION`       |                                                    | Team id the key must belong to (sent as `Flux-Organization`)             |
| `FLUX_CLOUD_ENABLE_WITHDRAWALS` | off                                                | `1` registers `cloud_request_withdrawal`                                 |
| `FLUX_MCP_TOOLSETS`             | `fluxos,cloud`                                     | Tool groups: `fluxos`, `cloud`, `cloud-read`                             |

## Security notes

- Private keys stay in the server process. No tool ever returns a configured
  key; `flux_generate_keys` returns only the keys it just created.
- Nothing is spent unless a tool is called with `confirm=true`. Hosts that
  ask before tool calls will show the USD amount in the arguments' context.
- FluxOS sessions are self-issued signed phrases valid for a few hours; no
  password or token is stored anywhere.
- Use a dedicated payment address holding only what you intend to spend.

## Development

```bash
yarn install
yarn type-check && yarn lint && yarn format:check && yarn build && yarn test
yarn test:live      # differential test of the USD estimator against the network
yarn docs:tools     # regenerate docs/TOOLS.md after changing a tool (needs yarn build)
```

The USD estimator, the specification formatter and the consensus guard mirror
the FluxOS code (`appSpecHelpers.js`, `appUtilities.js`, `messageVerifier.js`)
and the live test checks the estimator against the network on every run.

## License

MIT
