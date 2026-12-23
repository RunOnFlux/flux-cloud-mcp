# Flux Cloud MCP server: using Flux Cloud from an AI agent

## What it is

The Flux Cloud MCP server lets an AI assistant (Claude, ChatGPT, Cursor, Grok and any other app that speaks the Model Context Protocol) work with Flux Cloud for you. It can deploy and update apps, rent GPU and CPU machines, run serverless GPU endpoints, and read your balance, invoices and usage.

It is open source: https://github.com/RunOnFlux/flux-cloud-mcp. It runs on your own computer (the npm package `@runonflux/flux-cloud-mcp`) or as a hosted service at `https://mcp.runonflux.com/mcp`.

## Two ways to connect

1. **With a Flux Cloud API key (recommended).** The assistant acts for your Flux Cloud account and pays in US dollars from your account balance. It works for every kind of account, including accounts that sign in with e-mail, Google or Apple. These are the tools whose names start with `cloud_`.
2. **With your own Flux ID keys.** For people who manage apps with their own Flux wallet and pay in FLUX on the blockchain, without a Flux Cloud account. These are the tools whose names start with `flux_`.

If you have a Flux Cloud account, use the API key.

## How to create an API key

1. Sign in at https://cloud.runonflux.com.
2. Open **Account**, then the **Developer** tab, then **API keys**. The direct link is https://cloud.runonflux.com/account#api-keys.
3. If the key is for a team, switch to that team first (team switcher at the top). A key always belongs to the account or team it was made in.
4. Choose a name, the scopes, a daily spending limit in USD, and an expiry (never, 30, 90 or 365 days). You can also limit the key to some IP addresses.
5. Copy the key. It starts with `flx_` and is shown only once. If you lose it, revoke it and make a new one.

Only a person signed in to the console can create or revoke keys. An API key cannot make other keys.

## Scopes

A scope is a permission on the key. Give the assistant only what it needs.

| Scope     | What it allows                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| `read`    | See apps, rentals, endpoints, volumes, reservations, balance, invoices, statements and usage.               |
| `deploy`  | Get prices for apps, deploy, update, renew, hand over and stop managing Flux apps; containers on rentals.   |
| `rent`    | Rent, start, stop and destroy machines; volumes; reservations; create, change and run serverless endpoints. |
| `pay`     | Add, change and delete spending alerts and spending limits.                                                 |
| `provide` | For people who rent out their own hardware: machines, earnings and statements.                              |

The key can never do more than the person who made it. In a team, a member with the Viewer role cannot deploy or rent, whatever scopes the key has.

The daily limit caps what the key may spend per UTC day. When it is used up, new spending is refused and rentals started with that key stop.

## Setting it up

**Claude Code:**

```bash
claude mcp add flux-cloud -s user -e FLUX_CLOUD_API_KEY=flx_... -- npx -y @runonflux/flux-cloud-mcp
```

**Claude Desktop, Cursor, Windsurf** (JSON settings):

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

**Hosted, nothing to install:** add `https://mcp.runonflux.com/mcp?toolsets=cloud` as a remote MCP server and set the request header `Authorization: Bearer flx_...`. The hosted server uses the key only for that request. It never stores or logs it.

`FLUX_MCP_TOOLSETS=cloud-read` (or `?toolsets=cloud-read`) gives the assistant read-only tools. That suits support, reporting or monitoring.

## Custodial accounts

Every Flux app has an owner: a Flux identity (Flux ID) that signs each change to it on the Flux network.

- If you sign in to Flux Cloud with **e-mail, Google or Apple**, Flux holds that identity for you. This is a custodial account. You never see or handle a private key.
- A **team** (organisation) can have its own identity, also held by Flux.
- If you sign in with a **wallet** (ZelCore, SSP and others), you hold the key yourself.

What the API key can do depends on who owns the app:

| App owner                        | Deploy, update, hand over     | Renew, auto-renew | Read |
| -------------------------------- | ----------------------------- | ----------------- | ---- |
| Team identity (custodial)        | Yes, signed by Flux at once   | Yes               | Yes  |
| Your own wallet Flux ID          | Yes, after the wallet signs   | Yes               | Yes  |
| Your personal custodial identity | Not with a key (console only) | Yes               | Yes  |

Apps owned by your personal custodial identity can be changed only by you, signed in to the console. To let an assistant manage them fully, move them into a team in the console. The team's identity then signs, and API keys made in that team can deploy and update.

For wallet-owned apps, the assistant gets a message to sign. Sign it in your wallet and give the signature back (tool `cloud_sign_app_operation`). If you run the server yourself with `FLUX_ID_PRIVATE_KEY` set to that wallet's key, it signs on its own.

Machine rentals, volumes, reservations and serverless endpoints need no signature. They work the same for every account.

## Safety

- **Preview first.** Anything that costs money or deletes something returns a preview first: the price, your balance and what will change. The assistant must show you the preview and only act when you agree. It acts only when it calls the tool again with `confirm: true`.
- **No payments.** The server never adds money to your account. Top-ups are made by you in the console.
- **Withdrawals off.** Provider withdrawals are not available unless the server operator turns them on. Even then, Flux Cloud only accepts withdrawals from a person signed in with two-factor authentication.
- **Limits.** Use the key's daily limit, an expiry, and spending limits (tool `cloud_manage_spending_alert`, or the Usage page) to cap spending.
- **Revoking.** Revoke a key in the console at any time. Rentals the key started stop when it is revoked.
- **Secrets.** Keys are hidden from all logs and error messages.

## Examples of what to ask

- "What is my Flux Cloud balance and how many days does it cover?"
- "Show me RTX 4090 offers in Europe with at least 24 GB VRAM, sorted by price, and rent the one I pick with the PyTorch template. Show me the price first."
- "Deploy nginx:1.27-alpine as a Flux app called mysite with 3 instances for one month."
- "Stop all my running rentals that have been idle today."
- "Create a serverless endpoint from the vLLM template with at most 2 workers and a cap of $1 per hour."
- "Set a daily spending limit of $20 on this API key."
- "Show my invoices from November."

## Common errors

| Error code                   | Meaning and fix                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| `no_api_key`                 | No key was given. Set `FLUX_CLOUD_API_KEY`, or send the `Authorization` header to the hosted server. |
| `invalid_token`              | The key is wrong, revoked or expired. Make a new one.                                                |
| `forbidden` + `missingScope` | The key lacks that scope. Make a key with it.                                                        |
| `role_forbidden`             | The key maker's role in the team cannot do this. Ask a team owner or admin.                          |
| `interactive_required`       | Only a person signed in to the console can do this (for example, changing a personal custodial app). |
| `key_organization_mismatch`  | The key belongs to a different team than the one configured.                                         |
| `insufficient_balance`       | Top up in the console.                                                                               |
| `key_daily_limit`            | The key's daily limit is used up.                                                                    |
| `terms_not_accepted`         | Accept the current terms in the console.                                                             |
| `billing_profile_required`   | Add your billing country in the console (Billing profile).                                           |
| `ip_not_allowed`             | The key has an IP allowlist that does not include the server's address.                              |

## The other tool set: your own Flux ID

The `flux_` tools are for people who do not use a Flux Cloud account. They need `FLUX_ID_PRIVATE_KEY` (the app owner) and `FLUX_PAYMENT_PRIVATE_KEY` (a Flux address holding FLUX). They pay in FLUX on the blockchain, priced from the same USD rates. They can also read the logs and stats of an app's running instances, restart instances, and check whether an app's address answers. The `cloud_` tools cannot do those things yet.

Full tool reference: https://github.com/RunOnFlux/flux-cloud-mcp/blob/master/docs/TOOLS.md
