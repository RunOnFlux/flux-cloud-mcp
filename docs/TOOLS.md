# Tool reference

Generated from the tool definitions of flux-cloud-mcp 0.4.0 by `yarn docs:tools`. Do not edit by hand.

Two groups of tools:

- **Flux Cloud API tools (`cloud_*`)** act for a Flux Cloud account with its API key (`flx_...`) and pay in USD from the account balance. They work for custodial accounts (e-mail, Google or Apple sign-in). This is the recommended path.
- **FluxOS tools (`flux_*`)** sign with your own Flux ID key and pay in FLUX on-chain from your own payment key. No Flux Cloud account involved.

Flux Cloud tools: 27 read, 25 write. FluxOS tools: 25.

## Flux Cloud API tools: read

### `cloud_whoami`

**Who the API key acts for.** The account (or team) the Flux Cloud API key acts for: the person, their sign-in methods (custodial ones are held by flux-sso), the organisation and role, and which Flux identities sign apps here. Call this first. API key scope: read.

_read only; scope `read`_

No arguments.

### `cloud_get_balance`

**Account balance.** USD balance, promotional credit, burn rate per day, days covered and auto top-up state. Optionally the latest ledger lines and top-ups (read only: this server never starts a payment). API key scope: read.

_read only; scope `read`_

| Argument | Type    | Required | Description                     |
| -------- | ------- | -------- | ------------------------------- |
| `ledger` | integer | no       | Latest ledger lines to include. |
| `topUps` | integer | no       | Latest top-ups to include.      |

### `cloud_get_usage`

**Spending by day, key, member, rental or category.** What the account was charged and refunded over a date range, grouped as asked. API key scope: read.

_read only; scope `read`_

| Argument   | Type     | Required | Description                                        |
| ---------- | -------- | -------- | -------------------------------------------------- |
| `from`     | string   | no       | First day, YYYY-MM-DD (UTC). Default: 30 days ago. |
| `to`       | string   | no       | Last day, YYYY-MM-DD. Default: today.              |
| `groupBy`  | "day" \\ | "key" \\ | "member" \\                                        | "rental" \\ | "category"[] | no  | Default ["day"]. |
| `rentalId` | string   | no       |                                                    |
| `apiKeyId` | string   | no       |                                                    |

### `cloud_list_invoices`

**Invoices.** The account's invoices (one per paid top-up), newest first, or one invoice by id. Needs the billing.view permission. API key scope: read.

_read only; scope `read`_

| Argument | Type    | Required | Description                        |
| -------- | ------- | -------- | ---------------------------------- |
| `id`     | string  | no       | One invoice.                       |
| `limit`  | integer | no       |                                    |
| `cursor` | string  | no       | nextCursor from the previous page. |

### `cloud_get_statement`

**Monthly statements.** Without month: the months a statement exists for. With month (YYYY-MM): opening and closing balance, top-ups, charges by kind, refunds and per-rental lines. API key scope: read.

_read only; scope `read`_

| Argument | Type   | Required | Description |
| -------- | ------ | -------- | ----------- |
| `month`  | string | no       |             |

### `cloud_list_spending_alerts`

**Spending alerts and limits.** The organisation's spending alerts and hard limits (account, member or API key; per day or month) with what was spent so far. API key scope: read.

_read only; scope `read`_

| Argument | Type       | Required | Description |
| -------- | ---------- | -------- | ----------- |
| `kind`   | "alert" \\ | "limit"  | no          |     |

### `cloud_list_api_keys`

**API keys.** The organisation's API keys (owners and admins see all, others their own): name, scopes, daily limit and use today, expiry, IP allowlist. Never the secrets. Keys are created and revoked by a person in the console. API key scope: read.

_read only; scope `read`_

No arguments.

### `cloud_get_platform_status`

**Flux Cloud status.** Platform status (components, maintenance windows) and which products are offered now (serverless endpoints, reservations, interruptible, volumes, VMs). No API key needed.

_read only; no key needed_

No arguments.

### `cloud_list_apps`

**Flux apps on the account.** The Flux apps this account manages and pays for from its balance: state, owner (and whether a custodial identity holds it), expiry, auto-renew and the latest operation. API key scope: read.

_read only; scope `read`_

| Argument | Type             | Required    | Description  |
| -------- | ---------------- | ----------- | ------------ |
| `state`  | "registering" \\ | "active" \\ | "expired" \\ | "released" | no  |     |
| `limit`  | integer          | no          |              |
| `offset` | integer          | no          |              |

### `cloud_get_app`

**One Flux app.** One app of the account with its owner, expiry, auto-renew (with the estimated renewal price) and its latest operations (register, update, renew). For logs, instances and reachability use flux_get_app. API key scope: read.

_read only; scope `read`_

| Argument     | Type    | Required | Description                                  |
| ------------ | ------- | -------- | -------------------------------------------- |
| `name`       | string  | yes      | Flux app name, as listed by cloud_list_apps. |
| `operations` | integer | no       |                                              |

### `cloud_get_app_operation`

**Status of an app operation.** One register, update, renew or transfer operation: awaiting_signature, signed, submitted, paid, confirmed or failed, with its price and payment. API key scope: read.

_read only; scope `read`_

| Argument      | Type   | Required | Description                                  |
| ------------- | ------ | -------- | -------------------------------------------- |
| `name`        | string | yes      | Flux app name, as listed by cloud_list_apps. |
| `operationId` | string | yes      |                                              |

### `cloud_quote_app`

**Price of an app.** What registering a new app (or updating an existing one) costs in USD from the balance, for the given term. Writes nothing, but the backend asks for the deploy scope. API key scope: deploy.

_read only; scope `deploy`_

| Argument | Type          | Required | Description                                                                                                                          |
| -------- | ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `app`    | object        | no       | The app described simply (images, ports, resources); turned into a v8 specification.                                                 |
| `spec`   | object        | no       | A complete FluxOS v8 app specification instead of `app` (for example from flux_build_spec). Leave owner empty for custodial signing. |
| `kind`   | "register" \\ | "update" | no                                                                                                                                   |     |

### `cloud_inspect_image`

**Inspect a container image.** What a public container image declares: exposed ports, environment, data volumes, platforms and size. Useful before writing an app spec. No API key needed.

_read only; no key needed_

| Argument | Type   | Required | Description               |
| -------- | ------ | -------- | ------------------------- |
| `ref`    | string | yes      | e.g. "nginx:1.27-alpine". |

### `cloud_search_offers`

**Search GPU and CPU machines to rent.** Machines with room for the rental described, with the hourly USD price of exactly that rental. Name gpuCount (and optionally cpuCores, ramMb, diskGb) to rent part of a machine; with none, whole machines. No API key needed.

_read only; no key needed_

| Argument             | Type           | Required         | Description                                   |
| -------------------- | -------------- | ---------------- | --------------------------------------------- |
| `gpuCount`           | integer        | no               | GPUs per machine.                             |
| `cpuCores`           | integer        | no               | vCPUs per machine.                            |
| `ramMb`              | integer        | no               | RAM in MB per machine.                        |
| `diskGb`             | integer        | no               | Disk in GB per machine.                       |
| `vendor`             | "nvidia" \\    | "amd"            | no                                            | GPU vendor. |
| `gpuModel`           | string         | no               | e.g. "RTX 4090".                              |
| `minVramMb`          | integer        | no               | Per GPU.                                      |
| `maxPricePerHourUsd` | number         | no               |                                               |
| `region`             | string         | no               | e.g. eu, na.                                  |
| `country`            | string         | no               |                                               |
| `tier`               | "community" \\ | "verified" \\    | "wsl"                                         | no          |     |
| `minReliability`     | number         | no               |                                               |
| `runtime`            | "container" \\ | "vm"             | no                                            |             |
| `interruptible`      | boolean        | no               | Only interruptible offers, at their discount. |
| `templateId`         | string         | no               | Only machines that can run this template.     |
| `reservationTerm`    | "1w" \\        | "1m" \\          | "3m"                                          | no          |     |
| `diskEncrypted`      | boolean        | no               |                                               |
| `sort`               | "price" \\     | "pricePerGpu" \\ | "reliability" \\                              | "vram"      | no  |     |
| `limit`              | integer        | no               |                                               |
| `cursor`             | string         | no               |                                               |

### `cloud_get_machine`

**One machine, with a rental quote.** A machine (GPUs, CPU, RAM, location, reliability, prices, what is free) and, when resources are given, exactly what a rental of them would get and cost per hour. No API key needed.

_read only; no key needed_

| Argument    | Type        | Required | Description             |
| ----------- | ----------- | -------- | ----------------------- |
| `machineId` | string      | yes      |                         |
| `gpuCount`  | integer     | no       | GPUs per machine.       |
| `cpuCores`  | integer     | no       | vCPUs per machine.      |
| `ramMb`     | integer     | no       | RAM in MB per machine.  |
| `diskGb`    | integer     | no       | Disk in GB per machine. |
| `vendor`    | "nvidia" \\ | "amd"    | no                      | GPU vendor. |

### `cloud_list_templates`

**Rental templates.** Published templates for rentals and serverless workers (images with their ports, environment and requirements), e.g. PyTorch, Jupyter, vLLM. No API key needed.

_read only; no key needed_

| Argument | Type    | Required | Description                                      |
| -------- | ------- | -------- | ------------------------------------------------ |
| `worker` | boolean | no       | Only serverless worker templates.                |
| `search` | string  | no       | Filter by name, slug or category (case ignored). |

### `cloud_list_rentals`

**Rentals.** The account's machine rentals, newest first: status, machine, resources, price per hour and cost so far. API key scope: read.

_read only; scope `read`_

| Argument | Type      | Required | Description |
| -------- | --------- | -------- | ----------- |
| `status` | "live" \\ | "ended"  | no          |     |
| `limit`  | integer   | no       |             |
| `offset` | integer   | no       |             |

### `cloud_get_rental`

**One rental.** A rental with how to connect (SSH command, host, ports), what it runs, costs, storage price while stopped, and its extra containers. API key scope: read.

_read only; scope `read`_

| Argument   | Type   | Required | Description |
| ---------- | ------ | -------- | ----------- |
| `rentalId` | string | yes      |             |

### `cloud_get_rental_logs`

**Rental logs.** The last log lines of a rental's own app (or its VM console), or of one of its extra containers. API key scope: read.

_read only; scope `read`_

| Argument      | Type    | Required | Description |
| ------------- | ------- | -------- | ----------- |
| `rentalId`    | string  | yes      |             |
| `containerId` | string  | no       |             |
| `tail`        | integer | no       |             |

### `cloud_list_volumes`

**Volumes.** The organisation's persistent volumes: machine, size, price per hour, which rental they are attached to. API key scope: read.

_read only; scope `read`_

| Argument    | Type      | Required  | Description |
| ----------- | --------- | --------- | ----------- |
| `status`    | "live" \\ | "deleted" | no          |     |
| `machineId` | string    | no        |             |

### `cloud_list_reservations`

**Reservations.** The organisation's prepaid machine reservations, or one by id with the price of renewing it. API key scope: read.

_read only; scope `read`_

| Argument        | Type           | Required    | Description |
| --------------- | -------------- | ----------- | ----------- |
| `reservationId` | string         | no          |             |
| `status`        | "scheduled" \\ | "active" \\ | "ended"     | no  |                                      |
| `renewalTerm`   | "1w" \\        | "1m" \\     | "3m"        | no  | With reservationId: quote this term. |

### `cloud_list_endpoints`

**Serverless endpoints.** The organisation's serverless GPU endpoints: workers, queue, scaling, spend and the URLs jobs are sent to. API key scope: read.

_read only; scope `read`_

| Argument | Type      | Required  | Description |
| -------- | --------- | --------- | ----------- |
| `status` | "live" \\ | "deleted" | no          |     |

### `cloud_get_endpoint`

**One serverless endpoint.** An endpoint with its live workers and its latest jobs. API key scope: read.

_read only; scope `read`_

| Argument     | Type    | Required | Description |
| ------------ | ------- | -------- | ----------- |
| `endpointId` | string  | yes      |             |
| `jobs`       | integer | no       |             |

### `cloud_get_endpoint_job`

**One serverless job.** A job of an endpoint with its status and output. API key scope: read.

_read only; scope `read`_

| Argument     | Type   | Required | Description |
| ------------ | ------ | -------- | ----------- |
| `endpointId` | string | yes      |             |
| `jobId`      | string | yes      |             |

### `cloud_get_provider_earnings`

**Provider earnings.** For accounts that rent out machines: earnings balance (USD and FLUX), earning rate, held and available amounts, withdrawal limits, recent withdrawals and monthly statements. API key scope: provide.

_read only; scope `provide`_

| Argument | Type   | Required | Description          |
| -------- | ------ | -------- | -------------------- |
| `month`  | string | no       | One month in detail. |

### `cloud_list_provider_machines`

**My machines (provider).** The provider's own machines (or one) with listing state, rentals, earning rate, reliability and holds. API key scope: provide.

_read only; scope `provide`_

| Argument    | Type   | Required | Description |
| ----------- | ------ | -------- | ----------- |
| `machineId` | string | no       |             |

### `cloud_api_request`

**Read any allowed Flux Cloud API path.** GET a Flux Cloud API path the other tools do not cover (e.g. /compute/rentals/{id}/telemetry, /orgs/{id}/members, /compute/pricing, /compute/available-gpus, /ledger). Read only. Allowed prefixes: /me, /balance, /ledger, /topups, /usage, /invoices, /statements, /spending-alerts, /alerts, /api-keys, /orgs, /apps, /app-identities, /container-images, /compute/, /endpoints, /provider/, /status, /config, /announcements, /notifications, /legal/documents, /promo, /referrals. Staff, auth, webhook, streaming and PDF paths are refused. Paths are relative to /v1.

_read only_

| Argument | Type   | Required | Description                                    |
| -------- | ------ | -------- | ---------------------------------------------- |
| `path`   | string | yes      | e.g. "/compute/pricing". No query string here. |
| `query`  | object | no       | Query parameters.                              |

## Flux Cloud API tools: write

Every tool here that spends money or destroys something returns a preview when `confirm` is missing. Show it to the user and call again with `confirm: true` only after they agree.

### `cloud_deploy_app`

**Deploy a Flux app, paid from the balance.** Registers a new Flux app paid in USD from the account balance. Without confirm: the price, the signer and the balance. With confirm: true it registers; a team identity (custodial) signs at once, a wallet signature is asked for otherwise. Auto-renew is on by default. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument         | Type      | Required | Description                                                                                                                          |
| ---------------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `app`            | object    | no       | The app described simply (images, ports, resources); turned into a v8 specification.                                                 |
| `spec`           | object    | no       | A complete FluxOS v8 app specification instead of `app` (for example from flux_build_spec). Leave owner empty for custodial signing. |
| `signer`         | "auto" \\ | "org" \\ | "wallet" \\                                                                                                                          | "sso" | no  | Who signs the FluxOS message. auto: the team identity flux-sso holds for this organisation when there is one (custodial, signed at once), else the owner wallet. org: the team identity. wallet: a Flux ID you hold; the operation waits for its signature (signed automatically when FLUX_ID_PRIVATE_KEY is that ID, stdio only). sso: a person's own custodial ID, which the backend only signs for a person signed in to the console. |
| `owner`          | string    | no       | Owner Flux ID for wallet signing. Default: the local FLUX_ID_PRIVATE_KEY identity.                                                   |
| `confirm`        | boolean   | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first.                        |
| `idempotencyKey` | string    | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.                               |

### `cloud_update_app`

**Update a Flux app, paid from the balance.** Changes an app's specification (image, resources, ports, environment, instances, term). Without confirm: the price. With confirm: true it sends the update, signed by the identity that owns the app. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument         | Type      | Required | Description                                                                                                                          |
| ---------------- | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`           | string    | yes      | Flux app name, as listed by cloud_list_apps.                                                                                         |
| `app`            | object    | no       | The app described simply (images, ports, resources); turned into a v8 specification.                                                 |
| `spec`           | object    | no       | A complete FluxOS v8 app specification instead of `app` (for example from flux_build_spec). Leave owner empty for custodial signing. |
| `signer`         | "auto" \\ | "org" \\ | "wallet" \\                                                                                                                          | "sso" | no  | Who signs the FluxOS message. auto: the team identity flux-sso holds for this organisation when there is one (custodial, signed at once), else the owner wallet. org: the team identity. wallet: a Flux ID you hold; the operation waits for its signature (signed automatically when FLUX_ID_PRIVATE_KEY is that ID, stdio only). sso: a person's own custodial ID, which the backend only signs for a person signed in to the console. |
| `confirm`        | boolean   | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first.                        |
| `idempotencyKey` | string    | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.                               |

### `cloud_renew_app`

**Renew a Flux app now.** Extends an app's term now, paid from the balance (the Flux renewal key signs; works for every owner kind, custodial included). Without confirm: the current expiry and estimate. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument         | Type     | Required | Description                                                                                                   |
| ---------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `name`           | string   | yes      | Flux app name, as listed by cloud_list_apps.                                                                  |
| `periodBlocks`   | 20160 \\ | 40320 \\ | 88000 \\                                                                                                      | 264000 \\ | 528000 \\ | 1056000 | no  | Term in blocks: 20160 (1 week), 40320 (2 weeks), 88000 (1 month), 264000 (3 months), 528000 (6 months), 1056000 (12 months). |
| `confirm`        | boolean  | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string   | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_set_app_auto_renew`

**Turn auto-renew on or off.** Auto-renew pays future renewals from the balance before the app expires. Turning it on needs confirm: true (it will spend); turning it off does not. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument       | Type     | Required | Description                                                                                                   |
| -------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `name`         | string   | yes      | Flux app name, as listed by cloud_list_apps.                                                                  |
| `enabled`      | boolean  | yes      |                                                                                                               |
| `periodBlocks` | 20160 \\ | 40320 \\ | 88000 \\                                                                                                      | 264000 \\ | 528000 \\ | 1056000 | no  | Term in blocks: 20160 (1 week), 40320 (2 weeks), 88000 (1 month), 264000 (3 months), 528000 (6 months), 1056000 (12 months). |
| `confirm`      | boolean  | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_transfer_app`

**Hand an app to another owner.** Changes the app's owner identity: to the team's custodial identity (org), or to a wallet Flux ID. Needs an owner or admin role. Without confirm: what would change. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument         | Type      | Required    | Description                                                                                                   |
| ---------------- | --------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `name`           | string    | yes         | Flux app name, as listed by cloud_list_apps.                                                                  |
| `to`             | "org" \\  | "wallet" \\ | "sso"                                                                                                         | yes   | New owner kind. |
| `address`        | string    | no          | With to=wallet: the new owner Flux ID.                                                                        |
| `signer`         | "auto" \\ | "org" \\    | "wallet" \\                                                                                                   | "sso" | no              | Who signs the FluxOS message. auto: the team identity flux-sso holds for this organisation when there is one (custodial, signed at once), else the owner wallet. org: the team identity. wallet: a Flux ID you hold; the operation waits for its signature (signed automatically when FLUX_ID_PRIVATE_KEY is that ID, stdio only). sso: a person's own custodial ID, which the backend only signs for a person signed in to the console. |
| `confirm`        | boolean   | no          | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string    | no          | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_release_app`

**Stop managing an app.** Removes the app from this account: no more renewals from the balance. The app keeps running on Flux until its term ends. Needs the apps.delete permission. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument  | Type    | Required | Description                                                                                                   |
| --------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `name`    | string  | yes      | Flux app name, as listed by cloud_list_apps.                                                                  |
| `confirm` | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_sign_app_operation`

**Give an operation its owner's signature.** For apps owned by a wallet Flux ID: sends the signature of an operation that awaits it, after which it is paid from the balance. Pass signature, or leave it out to sign with the local FLUX_ID_PRIVATE_KEY (stdio only). Without confirm: the operation and price. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument      | Type    | Required | Description                                                                                                   |
| ------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `name`        | string  | yes      | Flux app name, as listed by cloud_list_apps.                                                                  |
| `operationId` | string  | yes      |                                                                                                               |
| `signature`   | string  | no       | Base64 signature of the message.                                                                              |
| `confirm`     | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_link_app`

**Manage an app registered elsewhere.** Brings an existing Flux app under this account so it is renewed and paid from the balance. Without signature: returns the message its owner must sign. With signer org it uses the team's custodial identity (when it owns the app). API key scope: deploy.

_changes things; scope `deploy`_

| Argument    | Type        | Required | Description                                  |
| ----------- | ----------- | -------- | -------------------------------------------- |
| `name`      | string      | yes      | Flux app name, as listed by cloud_list_apps. |
| `signer`    | "wallet" \\ | "org"    | no                                           |     |
| `message`   | string      | no       | The message from the first call.             |
| `signature` | string      | no       |                                              |

### `cloud_rent_machine`

**Rent machines.** Rents 1 to 10 machines (whole, or the GPUs/CPU/RAM named), billed per second from the balance while running. Runs a template, a custom image, or just an SSH container. Without confirm: the hourly price per machine and in total. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument             | Type              | Required          | Description                                                                                                   |
| -------------------- | ----------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `machineIds`         | string[]          | yes               |                                                                                                               |
| `gpuCount`           | integer           | no                | GPUs per machine.                                                                                             |
| `cpuCores`           | integer           | no                | vCPUs per machine.                                                                                            |
| `ramMb`              | integer           | no                | RAM in MB per machine.                                                                                        |
| `diskGb`             | integer           | no                | Disk in GB per machine.                                                                                       |
| `vendor`             | "nvidia" \\       | "amd"             | no                                                                                                            | GPU vendor.           |
| `templateId`         | string            | no                | Template id or slug (cloud_list_templates).                                                                   |
| `image`              | string            | no                | Custom public image instead of a template.                                                                    |
| `command`            | string[]          | no                |                                                                                                               |
| `ports`              | object[]          | no                |                                                                                                               |
| `env`                | object            | no                |                                                                                                               |
| `secretEnv`          | object            | no                | Never stored in clear.                                                                                        |
| `sshKeys`            | string[]          | no                | SSH public keys.                                                                                              |
| `runtime`            | "container" \\    | "vm"              | no                                                                                                            |                       |
| `vmImage`            | "ubuntu-24.04" \\ | "ubuntu-22.04" \\ | "ubuntu-24.04-nvidia" \\                                                                                      | "ubuntu-22.04-nvidia" | no  |     |
| `interruptible`      | boolean           | no                | Cheaper, may be preempted.                                                                                    |
| `reservationId`      | string            | no                |                                                                                                               |
| `maxPricePerHourUsd` | number            | no                | Refuse if the price rose above this.                                                                          |
| `confirm`            | boolean           | no                | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey`     | string            | no                | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_start_rental`

**Start a stopped rental.** Starts a stopped rental again on its machine and kept disk; billing resumes. Secret env values and registry credentials must be given again. Without confirm: the price. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type     | Required | Description                                                                                                   |
| ---------------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `rentalId`       | string   | yes      |                                                                                                               |
| `secretEnv`      | object   | no       |                                                                                                               |
| `sshKeys`        | string[] | no       |                                                                                                               |
| `confirm`        | boolean  | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string   | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_stop_rental`

**Stop a rental (keep its disk).** Stops a running rental. The disk is kept and billed at the storage price until it is started again or destroyed. Without confirm: what stopping costs. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type    | Required | Description                                                                                                   |
| ---------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `rentalId`       | string  | yes      |                                                                                                               |
| `confirm`        | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string  | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_destroy_rental`

**Destroy a rental.** Ends a rental for good: the machine wipes its disk (attached volumes keep their data). Cannot be undone. Without confirm: what is destroyed. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type    | Required | Description                                                                                                   |
| ---------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `rentalId`       | string  | yes      |                                                                                                               |
| `confirm`        | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string  | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_set_rental_ssh_keys`

**Replace SSH keys of a rental.** Replaces the SSH public keys that may log in to a rental. API key scope: rent.

_changes things; scope `rent`_

| Argument   | Type     | Required | Description |
| ---------- | -------- | -------- | ----------- |
| `rentalId` | string   | yes      |             |
| `sshKeys`  | string[] | yes      |             |

### `cloud_run_container`

**Run a container on a rental.** Starts an extra container on a running rental (no extra charge beyond the rental). API key scope: deploy.

_changes things; scope `deploy`_

| Argument       | Type     | Required | Description |
| -------------- | -------- | -------- | ----------- |
| `rentalId`     | string   | yes      |             |
| `image`        | string   | yes      |             |
| `command`      | string[] | no       |             |
| `env`          | object   | no       |             |
| `ports`        | object[] | no       |             |
| `registryAuth` | object   | no       |             |

### `cloud_remove_container`

**Remove a container from a rental.** Stops and removes one extra container of a rental. API key scope: deploy.

_changes things; scope `deploy`; needs `confirm: true` (previews otherwise)_

| Argument      | Type    | Required | Description                                                                                                   |
| ------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `rentalId`    | string  | yes      |                                                                                                               |
| `containerId` | string  | yes      |                                                                                                               |
| `confirm`     | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_manage_volume`

**Create, delete, attach or detach a volume.** Persistent volumes live on one machine and are billed per GB-hour. create: a new volume on machineId. delete: wipes it. attach/detach: to or from a stopped rental on the same machine. Without confirm: a preview. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type        | Required    | Description                                                                                                   |
| ---------------- | ----------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `action`         | "create" \\ | "delete" \\ | "attach" \\                                                                                                   | "detach" | yes |     |
| `machineId`      | string      | no          | create: the machine.                                                                                          |
| `sizeGb`         | integer     | no          | create: size.                                                                                                 |
| `name`           | string      | no          |                                                                                                               |
| `volumeId`       | string      | no          | delete, attach, detach.                                                                                       |
| `rentalId`       | string      | no          | attach, detach.                                                                                               |
| `mountPath`      | string      | no          | attach: where it is mounted, e.g. /data.                                                                      |
| `confirm`        | boolean     | no          | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string      | no          | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_reserve_machine`

**Reserve a machine for a term.** Prepays a machine (or part of it) for 1 week, 1 month or 3 months at its owner's discount; rentals on the reservation then cost nothing per hour. Paid at once from the balance. Without confirm: the quote. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type        | Required | Description                                                                                                   |
| ---------------- | ----------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `machineId`      | string      | yes      |                                                                                                               |
| `term`           | "1w" \\     | "1m" \\  | "3m"                                                                                                          | yes         |     |
| `gpuCount`       | integer     | no       | GPUs per machine.                                                                                             |
| `cpuCores`       | integer     | no       | vCPUs per machine.                                                                                            |
| `ramMb`          | integer     | no       | RAM in MB per machine.                                                                                        |
| `diskGb`         | integer     | no       | Disk in GB per machine.                                                                                       |
| `vendor`         | "nvidia" \\ | "amd"    | no                                                                                                            | GPU vendor. |
| `maxTotalUsd`    | number      | no       | Refuse if the total rose above this.                                                                          |
| `confirm`        | boolean     | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string      | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_manage_reservation`

**Cancel or renew a reservation.** cancel: ends it and refunds the unused part less the cancel fee. renew: buys the next term of the same hardware now. Without confirm: the cancel rule or renewal quote. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type        | Required | Description                                                                                                   |
| ---------------- | ----------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `reservationId`  | string      | yes      |                                                                                                               |
| `action`         | "cancel" \\ | "renew"  | yes                                                                                                           |     |
| `term`           | "1w" \\     | "1m" \\  | "3m"                                                                                                          | no  | renew: the new term (default: the same). |
| `maxTotalUsd`    | number      | no       |                                                                                                               |
| `confirm`        | boolean     | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string      | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_create_endpoint`

**Create a serverless endpoint.** A serverless GPU endpoint: jobs sent to it run on workers that scale between minWorkers and maxWorkers; workers are billed like rentals while they run. Without confirm: what it would run and the most it may cost. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument             | Type           | Required      | Description                                                                                                   |
| -------------------- | -------------- | ------------- | ------------------------------------------------------------------------------------------------------------- |
| `name`               | string         | no            |                                                                                                               |
| `templateId`         | string         | no            | A worker template (cloud_list_templates worker=true).                                                         |
| `image`              | string         | no            | A custom worker image instead of a template.                                                                  |
| `command`            | string[]       | no            |                                                                                                               |
| `env`                | object         | no            |                                                                                                               |
| `secretEnv`          | object         | no            |                                                                                                               |
| `gpuCount`           | integer        | no            |                                                                                                               |
| `gpuModels`          | string[]       | no            |                                                                                                               |
| `minVramMb`          | integer        | no            |                                                                                                               |
| `cpuCores`           | integer        | no            |                                                                                                               |
| `ramMb`              | integer        | no            |                                                                                                               |
| `diskGb`             | integer        | no            |                                                                                                               |
| `region`             | string         | no            |                                                                                                               |
| `tier`               | "community" \\ | "verified" \\ | "wsl"                                                                                                         | no  |     |
| `maxPricePerHourUsd` | number         | no            | Most a worker may cost per hour.                                                                              |
| `interruptible`      | boolean        | no            |                                                                                                               |
| `minWorkers`         | integer        | no            | Workers kept running (billed) when idle.                                                                      |
| `maxWorkers`         | integer        | no            |                                                                                                               |
| `idleTimeoutSeconds` | integer        | no            |                                                                                                               |
| `concurrency`        | integer        | no            |                                                                                                               |
| `jobTimeoutSeconds`  | integer        | no            |                                                                                                               |
| `maxQueue`           | integer        | no            |                                                                                                               |
| `cacheGb`            | integer        | no            |                                                                                                               |
| `confirm`            | boolean        | no            | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey`     | string         | no            | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_update_endpoint`

**Change a serverless endpoint.** Changes an endpoint (image, resources, scaling, price cap). Workers pick up the change. Without confirm: the change. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument             | Type           | Required      | Description                                                                                                   |
| -------------------- | -------------- | ------------- | ------------------------------------------------------------------------------------------------------------- |
| `endpointId`         | string         | yes           |                                                                                                               |
| `name`               | string         | no            |                                                                                                               |
| `templateId`         | string         | no            | A worker template (cloud_list_templates worker=true).                                                         |
| `image`              | string         | no            | A custom worker image instead of a template.                                                                  |
| `command`            | string[]       | no            |                                                                                                               |
| `env`                | object         | no            |                                                                                                               |
| `secretEnv`          | object         | no            |                                                                                                               |
| `gpuCount`           | integer        | no            |                                                                                                               |
| `gpuModels`          | string[]       | no            |                                                                                                               |
| `minVramMb`          | integer        | no            |                                                                                                               |
| `cpuCores`           | integer        | no            |                                                                                                               |
| `ramMb`              | integer        | no            |                                                                                                               |
| `diskGb`             | integer        | no            |                                                                                                               |
| `region`             | string         | no            |                                                                                                               |
| `tier`               | "community" \\ | "verified" \\ | "wsl"                                                                                                         | no  |     |
| `maxPricePerHourUsd` | number         | no            | Most a worker may cost per hour.                                                                              |
| `interruptible`      | boolean        | no            |                                                                                                               |
| `minWorkers`         | integer        | no            | Workers kept running (billed) when idle.                                                                      |
| `maxWorkers`         | integer        | no            |                                                                                                               |
| `idleTimeoutSeconds` | integer        | no            |                                                                                                               |
| `concurrency`        | integer        | no            |                                                                                                               |
| `jobTimeoutSeconds`  | integer        | no            |                                                                                                               |
| `maxQueue`           | integer        | no            |                                                                                                               |
| `cacheGb`            | integer        | no            |                                                                                                               |
| `confirm`            | boolean        | no            | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_delete_endpoint`

**Delete a serverless endpoint.** Deletes an endpoint: its workers stop and queued jobs are cancelled. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument     | Type    | Required | Description                                                                                                   |
| ------------ | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `endpointId` | string  | yes      |                                                                                                               |
| `confirm`    | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_run_endpoint_job`

**Send a job to a serverless endpoint.** Queues a job (the input your worker expects). With wait, waits up to that many seconds for the result. Workers that start for it are billed. Without confirm: the endpoint and its scaling. API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument         | Type    | Required | Description                                                                                                   |
| ---------------- | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `endpointId`     | string  | yes      |                                                                                                               |
| `input`          | any     | yes      | Job input, any JSON.                                                                                          |
| `wait`           | integer | no       | Seconds to wait for the result.                                                                               |
| `confirm`        | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string  | no       | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

### `cloud_cancel_endpoint_jobs`

**Cancel a job or purge the queue.** Cancels one job (jobId), or every queued job of the endpoint (no jobId). API key scope: rent.

_changes things; scope `rent`; needs `confirm: true` (previews otherwise)_

| Argument     | Type    | Required | Description                                                                                                   |
| ------------ | ------- | -------- | ------------------------------------------------------------------------------------------------------------- |
| `endpointId` | string  | yes      |                                                                                                               |
| `jobId`      | string  | no       |                                                                                                               |
| `confirm`    | boolean | no       | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_manage_spending_alert`

**Add, change or delete a spending alert or limit.** Alerts e-mail when spend passes a threshold; limits stop new spending (rentals stop) when reached. For the account, one API key or one member, per day or month. Deleting needs confirm: true. API key scope: pay.

_changes things; scope `pay`_

| Argument       | Type        | Required    | Description                                                                                                   |
| -------------- | ----------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| `action`       | "create" \\ | "update" \\ | "delete"                                                                                                      | yes     |     |
| `id`           | string      | no          | update, delete.                                                                                               |
| `kind`         | "alert" \\  | "limit"     | no                                                                                                            |         |
| `period`       | "day" \\    | "month"     | no                                                                                                            | create. |
| `thresholdUsd` | number      | no          | create, update.                                                                                               |
| `apiKeyId`     | string      | no          | create: for one key.                                                                                          |
| `memberId`     | string      | no          | create: for one member.                                                                                       |
| `confirm`      | boolean     | no          | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |

### `cloud_request_withdrawal`

**Request a payout of provider earnings.** Requests a FLUX payout of provider earnings to an address. Registered only because FLUX_CLOUD_ENABLE_WITHDRAWALS=1. Note: the backend currently accepts withdrawals only from a person signed in with a second factor, so an API key is refused with interactive_required. Without confirm: earnings and limits. API key scope: provide.

_changes things; scope `provide`; needs `confirm: true` (previews otherwise); registered only with `FLUX_CLOUD_ENABLE_WITHDRAWALS=1`_

| Argument         | Type      | Required   | Description                                                                                                   |
| ---------------- | --------- | ---------- | ------------------------------------------------------------------------------------------------------------- |
| `network`        | "MAIN" \\ | "ERC20" \\ | "BEP20"                                                                                                       | yes |     |
| `address`        | string    | yes        |                                                                                                               |
| `amountUsd`      | number    | no         |                                                                                                               |
| `amountFlux`     | number    | no         |                                                                                                               |
| `confirm`        | boolean   | no         | Must be true to act. Without it the tool only returns a preview (price, what changes) to show the user first. |
| `idempotencyKey` | string    | no         | Optional. Reuse the same value when retrying the same request after a timeout, so it never runs twice.        |

## FluxOS tools (own Flux ID and payment keys)

### `flux_get_identity`

**Show the configured Flux identity and balance.** Returns the Flux ID (app owner address), the payment address and its spendable FLUX balance with its USD value. Explains what to configure if keys are missing. Never returns private keys.

_read only_

No arguments.

### `flux_generate_keys`

**Generate a new Flux ID and payment key pair.** Creates two fresh private keys (WIF): one for the Flux ID that will own apps, one for the address that pays. The response contains the secrets; store them in the MCP server environment as FLUX_ID_PRIVATE_KEY and FLUX_PAYMENT_PRIVATE_KEY, then restart the server. Nothing is stored or sent anywhere by this tool.

_read only_

No arguments.

### `flux_get_pricing`

**Get the Flux Cloud rate card.** Returns the rate card in force and the network's price for a few reference sizes: under v9 the on-chain rates, FLUX/USD rate and price modifiers, under v8 the USD rate card. Use flux_quote_app for the exact price of a specific app.

_read only_

No arguments.

### `flux_build_spec`

**Build a Flux app specification from a simple description.** Turns images, ports, resources and a term into a complete v8 specification, with public ports auto-picked and data replication enabled. Returns the spec plus local validation errors and warnings. Once the network accepts v9 it refuses: write a v9 document as flux://guide/spec-format-v9 describes.

_read only_

| Argument       | Type     | Required | Description                                                              |
| -------------- | -------- | -------- | ------------------------------------------------------------------------ |
| `name`         | string   | yes      | Unique app name.                                                         |
| `description`  | string   | no       |                                                                          |
| `components`   | object[] | yes      |                                                                          |
| `instances`    | integer  | no       | Copies on distinct nodes. Default 3.                                     |
| `months`       | number   | no       | Term in network months. Default 1.                                       |
| `expireBlocks` | integer  | no       | Exact term in blocks; overrides months.                                  |
| `contacts`     | string[] | no       |                                                                          |
| `geolocation`  | string[] | no       |                                                                          |
| `nodes`        | string[] | no       |                                                                          |
| `staticip`     | boolean  | no       |                                                                          |
| `owner`        | string   | no       | Flux ID that will own the app. Defaults to the configured or passed key. |

### `flux_validate_spec`

**Validate a specification locally and on the network.** Runs the local rule checks, then asks a FluxOS node to verify the specification exactly as it would at registration (image reachable, architecture, ports, name availability). Returns the spec in the form its owner signs.

_read only_

| Argument  | Type      | Required | Description                                                                                                                                               |
| --------- | --------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`    | object \\ | object   | yes                                                                                                                                                       | A v8 document, or a v9 one once the network accepts v9 (flux_get_network_info says which). |
| `private` | boolean   | no       | A private v9 app, sealed for the network: required for imageAuth, secretEnvironment or telemetry. A private v8 app takes `enterprise` on flux_deploy_app. |
| `network` | boolean   | no       | Also verify on a FluxOS node.                                                                                                                             |

### `flux_quote_app`

**Quote the price of an app in USD and FLUX.** Returns the Flux Cloud price for registering the given specification, or for updating it if an app of that name already exists. An update is priced as keeping the app's current end date; with renew=true as buying the spec's term from now. Pass the same renew to flux_deploy_app. Price is in USD with the FLUX amount at market rate.

_read only_

| Argument  | Type      | Required | Description                                                                                                                                               |
| --------- | --------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spec`    | object \\ | object   | yes                                                                                                                                                       | A v8 document, or a v9 one once the network accepts v9 (flux_get_network_info says which). |
| `private` | boolean   | no       | A private v9 app, sealed for the network: required for imageAuth, secretEnvironment or telemetry. A private v8 app takes `enterprise` on flux_deploy_app. |
| `renew`   | boolean   | no       | For an update: true prices buying the spec's term from now.                                                                                               |

### `flux_deploy_app`

**Deploy (register or update) an app and pay for it.** Validates the specification on a node, quotes it, and with confirm=true signs it with the Flux ID, broadcasts it and pays the quoted FLUX from the payment address. Without confirm it only returns the plan (price, balance, warnings) and spends nothing. Registers a new name or updates an existing app of the same owner. An update keeps the app's current end date, so a change that buys nothing is free and the network pays it; with renew=true it buys the spec's term from now instead. Then call flux_wait_for_app with the returned txid.

_changes apps or spends FLUX_

| Argument     | Type      | Required | Description                                                                                                                                                                    |
| ------------ | --------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `spec`       | object \\ | object   | yes                                                                                                                                                                            | A v8 document, or a v9 one once the network accepts v9 (flux_get_network_info says which). |
| `private`    | boolean   | no       | A private v9 app, sealed for the network: required for imageAuth, secretEnvironment or telemetry. A private v8 app takes `enterprise` on flux_deploy_app.                      |
| `enterprise` | object    | no       | Make the app private: these components and contacts are encrypted so only the nodes running the app can read them. When set, spec.compose should be [] and spec.enterprise "". |
| `renew`      | boolean   | no       | For an update: true buys the spec's term from now; false keeps the app's current end date. A new app always buys its spec's term.                                              |
| `confirm`    | boolean   | no       | Set true to actually sign, broadcast and pay.                                                                                                                                  |

### `flux_wait_for_app`

**Wait for a deployment to be accepted and its instances to run.** Polls the network for up to timeoutSeconds (default 45 to fit hosts with a 60 s tool timeout, max 600). Returns payment confirmations, whether the spec was accepted, and the running instances with URLs. Safe to call repeatedly until done=true.

_read only_

| Argument         | Type    | Required | Description                                                                 |
| ---------------- | ------- | -------- | --------------------------------------------------------------------------- |
| `name`           | string  | yes      |                                                                             |
| `txid`           | string  | no       | Payment txid from flux_deploy_app, to report confirmations.                 |
| `previousHash`   | string  | no       | For updates: the hash of the previous spec, so acceptance means a new hash. |
| `timeoutSeconds` | integer | no       |                                                                             |

### `flux_get_app`

**Get a deployed app: spec, status, instances, URLs.** Looks up any app on the network by name and returns its published specification, expiry, running instances, URLs and a reachability check: probes the shared domain (HTTP) and each instance port (TCP and HTTP) and explains what a 503 means, including when it is expected for non-web apps.

_read only_

| Argument | Type      | Required | Description                                                                     |
| -------- | --------- | -------- | ------------------------------------------------------------------------------- |
| `name`   | string    | yes      |                                                                                 |
| `ports`  | integer[] | no       | Ports to probe on instances; needed for private apps whose ports are encrypted. |

### `flux_list_my_apps`

**List apps owned by the configured Flux ID.** Lists every app registered by the owner (or a given Flux ID) with expiry and instance counts.

_read only_

| Argument       | Type   | Required | Description                                      |
| -------------- | ------ | -------- | ------------------------------------------------ |
| `owner`        | string | no       | Flux ID to list; defaults to the configured one. |
| `nameContains` | string | no       | Only apps whose name contains this text.         |

### `flux_get_app_logs`

**Read container logs from a running instance.** Fetches the last N log lines of an app from one of the nodes running it. Requires the owner key. The component is picked automatically when the app has one (private apps are decrypted with the owner key); otherwise the available names are listed.

_read only_

| Argument    | Type    | Required | Description                                                                 |
| ----------- | ------- | -------- | --------------------------------------------------------------------------- |
| `name`      | string  | yes      |                                                                             |
| `component` | string  | no       | Component name for multi-component apps.                                    |
| `lines`     | integer | no       |                                                                             |
| `nodeIp`    | string  | no       | ip[:port] of one of the app's running instances; defaults to the first one. |

### `flux_get_app_stats`

**Get live resource usage of a running instance.** CPU, memory and network stats of the containers of an app on one node. Requires the owner key.

_read only_

| Argument    | Type   | Required | Description                                                                 |
| ----------- | ------ | -------- | --------------------------------------------------------------------------- |
| `name`      | string | yes      |                                                                             |
| `component` | string | no       | Component name for multi-component apps.                                    |
| `nodeIp`    | string | no       | ip[:port] of one of the app's running instances; defaults to the first one. |

### `flux_control_app`

**Start, stop, restart, redeploy or remove app instances.** start / stop: starts or stops containers; a stopped app stays stopped until started. restart: restarts containers. redeploy: pulls the image again and recreates containers (hard=true also wipes data); with component, only that component on one node. remove: uninstalls from nodes; the registration stays and the network re-spawns it elsewhere, so use flux_cancel_app to stop paying. Scope is one node (nodeIp) or every node running the app (global). Requires the owner key.

_changes apps or spends FLUX_

| Argument    | Type       | Required  | Description                                                                                                               |
| ----------- | ---------- | --------- | ------------------------------------------------------------------------------------------------------------------------- |
| `name`      | string     | yes       |                                                                                                                           |
| `action`    | "start" \\ | "stop" \\ | "restart" \\                                                                                                              | "redeploy" \\ | "remove" | yes |     |
| `component` | string     | no        | redeploy: only this component, on one node (scope=node).                                                                  |
| `scope`     | "node" \\  | "global"  | no                                                                                                                        |               |
| `nodeIp`    | string     | no        | ip[:port] of one of the app's running instances. Required for scope=node; also the node a global command is sent through. |
| `hard`      | boolean    | no        | For redeploy: also delete the app data.                                                                                   |

### `flux_exec_in_app`

**Run a command inside a running container.** Runs a command in one instance's container (docker exec, no shell unless you call one: ["sh", "-c", "..."]) and returns its output. It acts on that instance only. Requires the owner key.

_changes apps or spends FLUX_

| Argument    | Type     | Required | Description                                                                 |
| ----------- | -------- | -------- | --------------------------------------------------------------------------- |
| `name`      | string   | yes      |                                                                             |
| `component` | string   | no       | Component name for multi-component apps.                                    |
| `nodeIp`    | string   | no       | ip[:port] of one of the app's running instances; defaults to the first one. |
| `command`   | string[] | yes      | Program and arguments, e.g. ["ls", "-la", "/data"].                         |
| `env`       | string[] | no       | Extra "KEY=value" variables for this command.                               |

### `flux_inspect_app`

**Inspect a running container: its state, processes or changed files.** inspect: the container state, restarts, image, command, ports, mounts and resource limits (its environment is left out, as it may hold secrets). processes: the processes running in it. changes: the files changed since the container was created. One instance; requires the owner key.

_read only_

| Argument    | Type         | Required       | Description                                                                 |
| ----------- | ------------ | -------------- | --------------------------------------------------------------------------- |
| `name`      | string       | yes            |                                                                             |
| `component` | string       | no             | Component name for multi-component apps.                                    |
| `nodeIp`    | string       | no             | ip[:port] of one of the app's running instances; defaults to the first one. |
| `view`      | "inspect" \\ | "processes" \\ | "changes"                                                                   | no  |     |

### `flux_get_install_errors`

**Why an app is not running: install errors by node.** The errors nodes reported when they tried to install the app, newest first, with the node and the spec hash each tried. Empty when no node failed. Needs no key.

_read only_

| Argument | Type   | Required | Description |
| -------- | ------ | -------- | ----------- |
| `name`   | string | yes      |             |

### `flux_check_placement`

**Check where an app can be placed before deploying it.** Asks the network how many nodes and independent fault domains can hold an app of this size, instance count and geolocation, whether the instance count is satisfiable, and the geolocation it evaluated. Takes the same v8 spec as flux_deploy_app (instances, geolocation, compose). Requires the owner key (a signed-in Flux ID).

_read only_

| Argument | Type   | Required | Description |
| -------- | ------ | -------- | ----------- |
| `spec`   | object | yes      |             |

### `flux_get_app_history`

**An app's message history: registration and every update.** Every permanent message for the app, oldest first: registration or update, block height, time, owner, spec version and term. Shows when an app changed hands or was renewed. Needs no key.

_read only_

| Argument | Type   | Required | Description |
| -------- | ------ | -------- | ----------- |
| `name`   | string | yes      |             |

### `flux_read_app_files`

**List or read files in an app's volume.** list: the entries of a folder in one component's data volume on one instance ('' is the volume root; its appdata folder is what the container sees at its data path, e.g. appdata/x is /data/x). read: a file's content, as text when it is text and base64 otherwise, up to 1 MB; larger files need localPath, a new file on this machine to save it to (not in hosted mode; an existing file is never replaced). Requires the owner key.

_changes apps or spends FLUX_

| Argument    | Type      | Required | Description                                                                 |
| ----------- | --------- | -------- | --------------------------------------------------------------------------- |
| `name`      | string    | yes      |                                                                             |
| `component` | string    | no       | Component name for multi-component apps.                                    |
| `nodeIp`    | string    | no       | ip[:port] of one of the app's running instances; defaults to the first one. |
| `action`    | "list" \\ | "read"   | yes                                                                         |     |
| `path`      | string    | no       | Folder (list) or file (read), relative to the volume root.                  |
| `localPath` | string    | no       | read: save the file here on this machine; must not exist yet.               |

### `flux_change_app_files`

**Write, create, rename, move or delete files in an app's volume.** Changes one component's data volume on one instance; paths are from the volume root, whose appdata folder is what the container sees at its data path (appdata/x is /data/x). write: puts a file at path from content (text, or base64 with encoding=base64) or from localPath on this machine (not in hosted mode). mkdir: creates a folder. rename: gives path a new name in its folder. move: moves path to destination (overwrite to replace what is there). remove: deletes a file or folder. A replicated volume (r:/g:) carries the change to the other instances. Requires the owner key.

_changes apps or spends FLUX_

| Argument      | Type       | Required   | Description                                                                 |
| ------------- | ---------- | ---------- | --------------------------------------------------------------------------- |
| `name`        | string     | yes        |                                                                             |
| `component`   | string     | no         | Component name for multi-component apps.                                    |
| `nodeIp`      | string     | no         | ip[:port] of one of the app's running instances; defaults to the first one. |
| `action`      | "write" \\ | "mkdir" \\ | "rename" \\                                                                 | "move" \\                      | "remove" | yes |     |
| `path`        | string     | yes        | The file or folder, relative to the volume root.                            |
| `content`     | string     | no         | write: the file content.                                                    |
| `encoding`    | "utf8" \\  | "base64"   | no                                                                          | write: how content is encoded. |
| `localPath`   | string     | no         | write: upload this file from this machine.                                  |
| `newName`     | string     | no         | rename: the new name, without a folder.                                     |
| `destination` | string     | no         | move: where path goes.                                                      |
| `overwrite`   | boolean    | no         | move: replace an existing destination.                                      |

### `flux_backup_app`

**Back up an app's data on a node, and list, download or delete those backups.** create: archives each named component's volume on one instance into backup_<component>.tar.gz on that node. FluxOS stops every component of the app on that instance until the archives are done, so tell the user. list: the backups on that node. download: saves a component's backup to localPath, a new file on this machine (not in hosted mode). remove: deletes a component's backup from the node. Restore with flux_restore_app. Requires the owner key.

_changes apps or spends FLUX_

| Argument     | Type        | Required  | Description                                                                 |
| ------------ | ----------- | --------- | --------------------------------------------------------------------------- |
| `name`       | string      | yes       |                                                                             |
| `nodeIp`     | string      | no        | ip[:port] of one of the app's running instances; defaults to the first one. |
| `action`     | "create" \\ | "list" \\ | "download" \\                                                               | "remove" | yes |     |
| `components` | string[]    | no        | Components to act on; defaults to every component of the app.               |
| `localPath`  | string      | no        | download: where to save the archive (one component); must not exist yet.    |

### `flux_restore_app`

**Restore an app's data from a backup.** Replaces each named component's volume on one instance with a backup archive (.tar.gz of the volume). from=local: the backup flux_backup_app made on that node. from=remote: an archive at a URL per component. from=upload: an archive from localPath on this machine (not in hosted mode; one component). A replicated volume (r:/g:) carries the restored data to the other instances. FluxOS stops every component of the app on that instance until the restore is done. Requires the owner key.

_changes apps or spends FLUX_

| Argument     | Type       | Required    | Description                                                                 |
| ------------ | ---------- | ----------- | --------------------------------------------------------------------------- |
| `name`       | string     | yes         |                                                                             |
| `nodeIp`     | string     | no          | ip[:port] of one of the app's running instances; defaults to the first one. |
| `from`       | "local" \\ | "remote" \\ | "upload"                                                                    | yes |     |
| `components` | object[]   | yes         |                                                                             |
| `localPath`  | string     | no          | from=upload: the archive to upload.                                         |

### `flux_transfer_app`

**Hand an app to another Flux ID.** Updates the app so that newOwner owns it, keeping its specification and end date. The configured owner key signs; once the network accepts the update only newOwner can update or cancel the app, and each node lets newOwner control its instance once it has applied the update, within minutes. A private app is resealed for the new owner. A v1-v5 app must first be updated to v8 with flux_deploy_app. With confirm=true this signs and pays the update (usually free); without it, returns the plan.

_changes apps or spends FLUX_

| Argument   | Type    | Required | Description                        |
| ---------- | ------- | -------- | ---------------------------------- |
| `name`     | string  | yes      |                                    |
| `newOwner` | string  | yes      | The Flux ID that will own the app. |
| `confirm`  | boolean | no       |                                    |

### `flux_cancel_app`

**Cancel an app (stop it and stop paying).** Ends an app early with the update its specification names as its cancellation: the shortest term the network sells. The network then uninstalls it everywhere. A private app is read and resealed with the owner key. With confirm=true this signs and pays the (usually minimal) update; without it, returns the plan.

_changes apps or spends FLUX_

| Argument  | Type    | Required | Description |
| --------- | ------- | -------- | ----------- |
| `name`    | string  | yes      |             |
| `confirm` | boolean | no       |             |

### `flux_get_network_info`

**Network overview.** Node counts by tier, current block height, FLUX/USD rate and the deployment payment address.

_read only_

No arguments.
