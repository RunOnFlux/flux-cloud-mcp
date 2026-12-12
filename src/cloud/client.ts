/**
 * Flux Cloud API client (https://api.compute.runonflux.io/v1).
 *
 * Authentication is one bearer token: a Flux Cloud API key, `flx_...`, sent as
 * `Authorization: Bearer flx_...`. The key acts for the organisation that made
 * it (a person's own account or a team), within its scopes (read, deploy, pay,
 * rent, provide), its expiry, its IP allowlist and its daily spending limit.
 *
 * Errors from the backend are `{ error: { code, message } }` with an HTTP
 * status; they come out as CloudApiError with the code and message intact and
 * a hint for the codes an agent can act on. The key never appears in an error
 * or a log line.
 */

import { randomUUID } from 'node:crypto';
import { redactWith } from './redact.js';

export type Scope = 'read' | 'deploy' | 'pay' | 'rent' | 'provide';

/** Where people create API keys in the console. */
export const API_KEYS_PAGE = 'https://cloud.runonflux.com/account#api-keys';

export class CloudApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly hint?: string,
    public readonly missingScope?: Scope,
    public readonly retryAfterSeconds?: number,
  ) {
    super(message);
    this.name = 'CloudApiError';
  }

  /** The shape tools return to the agent. */
  toJSON(): Record<string, unknown> {
    return {
      error: {
        status: this.status,
        code: this.code,
        message: this.message,
        ...(this.missingScope ? { missingScope: this.missingScope } : {}),
        ...(this.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: this.retryAfterSeconds }
          : {}),
        ...(this.hint ? { hint: this.hint } : {}),
      },
    };
  }
}

export interface CloudClientOptions {
  baseUrl: string;
  apiKey: string | undefined;
  /** Sent as Flux-Organization: a guard that the key belongs to this organisation. */
  organization?: string | undefined;
  timeoutMs?: number;
  /** Hosted mode changes the hint given when no key was sent. */
  hosted?: boolean;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined | null> | undefined;
  body?: unknown;
  /** POSTs get a fresh one unless given; the same key makes a retry safe. */
  idempotencyKey?: string | undefined;
  /** Public routes can be called without a key. */
  auth?: boolean;
  /** The scope the route needs, named in the error when the key lacks it. */
  scope?: Scope;
  timeoutMs?: number;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const KEY_SHAPE = /^flx_[A-Za-z0-9_-]{8,}$/;

/** True for something shaped like a Flux Cloud API key. */
export function looksLikeApiKey(value: string | undefined): value is string {
  return !!value && KEY_SHAPE.test(value);
}

/** Encodes one path segment (an app name, an id). */
export function seg(value: string): string {
  return encodeURIComponent(value);
}

function hintFor(
  status: number,
  code: string,
  message: string,
  scope: Scope | undefined,
): { hint?: string; missingScope?: Scope } {
  const lacks = /lacks the (read|deploy|pay|rent|provide) scope/i.exec(message);
  if (lacks) {
    const missingScope = lacks[1]!.toLowerCase() as Scope;
    return {
      missingScope,
      hint: `This API key does not have the "${missingScope}" scope. Create a key that has it in the Flux Cloud console (${API_KEYS_PAGE}) and use that one.`,
    };
  }
  switch (code) {
    case 'unauthorized':
    case 'invalid_token':
      return {
        hint: `The API key was not accepted: it may be mistyped, revoked or expired. Create a new key at ${API_KEYS_PAGE}.`,
      };
    case 'ip_not_allowed':
      return {
        hint: "The key has an IP allowlist and this server's address is not on it. Add the address in the console or use a key without the allowlist.",
      };
    case 'key_organization_mismatch':
      return {
        hint: 'The key belongs to a different organisation than the one this MCP server was told to act for (FLUX_CLOUD_ORGANIZATION or the Flux-Organization header). Remove that setting, or use a key made in that organisation.',
      };
    case 'role_forbidden':
      return {
        hint: "The key acts with its maker's role in the organisation, and that role cannot do this. Ask an owner or admin, or use a key made by one.",
      };
    case 'interactive_required':
      return {
        hint: 'Flux Cloud only allows this for a person signed in to the console, never for an API key. Do it at https://cloud.runonflux.com.',
      };
    case 'not_open_yet':
      return {
        hint: 'Flux Cloud is not open to this account yet: enter an invite code in the console.',
      };
    case 'terms_not_accepted':
      return {
        hint: 'A person must accept the current Flux Cloud terms in the console first (an API key cannot accept them).',
      };
    case 'billing_profile_required':
    case 'billing_country_unconfirmed':
      return {
        hint: 'The account needs a billing profile (country, for VAT) before it can buy anything. Set it in the console under Billing.',
      };
    case 'insufficient_balance':
    case 'vm_paid_money_short':
      return {
        hint: 'The balance is too low. A person tops up in the console (this MCP server never starts payments).',
      };
    case 'key_daily_limit':
      return {
        hint: "The key's daily spending limit is used up. Wait for tomorrow (UTC) or raise the limit in the console.",
      };
    case 'spending_limit':
      return {
        hint: 'A spending limit of the account, member or key is reached. See cloud_list_spending_alerts.',
      };
    case 'key_resource_limited':
      return {
        hint: 'This key is limited to one rental or endpoint and cannot be used for anything else.',
      };
    case 'rate_limited':
      return { hint: 'Too many requests. Wait for retryAfterSeconds and try again.' };
    case 'idempotency_in_progress':
      return {
        hint: 'The same request is still running. Retry with the same idempotencyKey in a few seconds.',
      };
    default:
      break;
  }
  if (status === 403 && code === 'forbidden' && scope) {
    return {
      hint: `Refused. This action needs the "${scope}" scope on the API key, and a role that allows it.`,
    };
  }
  return {};
}

export class CloudClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly organization: string | undefined;
  private readonly timeoutMs: number;
  private readonly hosted: boolean;
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CloudClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.apiKey = options.apiKey?.trim() || undefined;
    this.organization = options.organization?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 60000;
    this.hosted = options.hosted === true;
    this.userAgent = options.userAgent ?? 'flux-cloud-mcp';
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get hasKey(): boolean {
    return this.apiKey !== undefined;
  }

  private noKey(): CloudApiError {
    return new CloudApiError(
      401,
      'no_api_key',
      'No Flux Cloud API key was given to this MCP server.',
      this.hosted
        ? `Send the key with every request to the MCP endpoint as "Authorization: Bearer flx_..." (or the X-Flux-Cloud-Api-Key header). Create one at ${API_KEYS_PAGE}.`
        : `Set FLUX_CLOUD_API_KEY=flx_... in the MCP server's environment. Create a key at ${API_KEYS_PAGE}.`,
    );
  }

  private url(path: string, query: RequestOptions['query']): string {
    if (!path.startsWith('/') || path.startsWith('//') || /(^|\/)\.\.?(\/|$)/.test(path)) {
      throw new CloudApiError(400, 'invalid_path', `Not an API path: ${path}`);
    }
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  async request<T = unknown>(
    method: HttpMethod,
    path: string,
    options: RequestOptions = {},
  ): Promise<T> {
    const auth = options.auth !== false;
    if (auth && !this.apiKey) throw this.noKey();
    if (this.apiKey && !looksLikeApiKey(this.apiKey)) {
      throw new CloudApiError(
        401,
        'invalid_api_key_format',
        'The configured Flux Cloud API key is not shaped like one (flx_...).',
        `Copy the whole key from ${API_KEYS_PAGE}; it is shown once when it is created.`,
      );
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': this.userAgent,
    };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;
    if (this.organization) headers['Flux-Organization'] = this.organization;
    let body: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    if (method === 'POST') headers['Idempotency-Key'] = options.idempotencyKey ?? randomUUID();

    const target = this.url(path, options.query);
    let response: Response;
    try {
      response = await this.fetchImpl(target, {
        method,
        headers,
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(options.timeoutMs ?? this.timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new CloudApiError(
        0,
        /abort|timeout/i.test(message) ? 'timeout' : 'network_error',
        redactWith(`Flux Cloud API did not answer ${method} ${path}: ${message}`, this.apiKey),
      );
    }

    const text = await response.text();
    let payload: unknown = undefined;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }
    if (response.ok) return payload as T;

    const err = (payload as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
    const code = typeof err?.code === 'string' ? err.code : `http_${response.status}`;
    const rawMessage =
      typeof err?.message === 'string'
        ? err.message
        : typeof payload === 'string'
          ? payload.slice(0, 300)
          : `HTTP ${response.status}`;
    const message = redactWith(rawMessage, this.apiKey);
    const retry = Number(response.headers.get('retry-after'));
    const { hint, missingScope } = hintFor(response.status, code, message, options.scope);
    throw new CloudApiError(
      response.status,
      code,
      message,
      hint,
      missingScope,
      Number.isFinite(retry) && retry > 0 ? retry : undefined,
    );
  }

  get<T = unknown>(path: string, options: Omit<RequestOptions, 'body'> = {}): Promise<T> {
    return this.request<T>('GET', path, options);
  }

  post<T = unknown>(path: string, body: unknown, options: RequestOptions = {}): Promise<T> {
    return this.request<T>('POST', path, { ...options, body });
  }
}
