/**
 * Owner calls to one FluxOS node whose answers are not a single JSON envelope:
 * streamed text (exec, backup, restore, component redeploy), file bytes, a
 * multipart upload, and file operations that answer with a job to poll.
 */

import {
  FluxApiError,
  sessionHeader,
  type FluxClient,
  type Session,
} from '@runonflux/flux-apps-sdk';

interface NodeRequest {
  session: Session;
  /** JSON body; sent as text/plain unless `json` is set. */
  body?: unknown;
  json?: boolean;
  timeoutMs?: number;
}

async function send(
  node: FluxClient,
  method: 'GET' | 'POST',
  pathname: string,
  request: NodeRequest,
): Promise<Response> {
  const headers: Record<string, string> = { zelidauth: sessionHeader(request.session) };
  let body: string | undefined;
  if (request.body !== undefined) {
    headers['Content-Type'] = request.json ? 'application/json' : 'text/plain';
    body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
  }
  const url = `${node.baseUrl}${pathname}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(request.timeoutMs ?? 60000),
    });
  } catch (error) {
    throw new FluxApiError(`${url}: ${(error as Error).message}`, pathname);
  }
  return response;
}

/** The message of a FluxOS error envelope found in `text`, or null. */
export function errorIn(text: string): string | null {
  const at = text.indexOf('{"status":"error"');
  if (at < 0) return null;
  const tail = text.slice(at);
  for (let end = tail.indexOf('}'); end >= 0; end = tail.indexOf('}', end + 1)) {
    try {
      const envelope = JSON.parse(tail.slice(0, end + 1)) as {
        data?: { message?: string; name?: string } | string;
      };
      const data = envelope.data;
      if (typeof data === 'string') return data;
      return data?.message ?? data?.name ?? 'unknown FluxOS error';
    } catch {
      // not yet a complete object
    }
  }
  return 'unknown FluxOS error';
}

/** A call answered with text; a FluxOS error envelope in it is thrown. */
export async function nodeText(
  node: FluxClient,
  method: 'GET' | 'POST',
  pathname: string,
  request: NodeRequest,
): Promise<string> {
  const response = await send(node, method, pathname, request);
  const text = await response.text();
  if (!response.ok) {
    throw new FluxApiError(`${pathname}: HTTP ${response.status} ${text.slice(0, 200)}`, pathname);
  }
  const error = errorIn(text);
  if (error) throw new FluxApiError(`${pathname}: ${error}`, pathname);
  return text;
}

/** A call answered with a file; a JSON answer is FluxOS refusing it. */
export async function nodeBytes(
  node: FluxClient,
  pathname: string,
  request: NodeRequest,
): Promise<Uint8Array> {
  const response = await send(node, 'GET', pathname, request);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const type = response.headers.get('content-type') ?? '';
  if (!response.ok || type.includes('application/json')) {
    const text = new TextDecoder().decode(bytes);
    throw new FluxApiError(
      `${pathname}: ${errorIn(text) ?? `HTTP ${response.status} ${text.slice(0, 200)}`}`,
      pathname,
    );
  }
  return bytes;
}

/** Upload one file as FluxOS's file browser does; answers the name it was stored under. */
export async function nodeUpload(
  node: FluxClient,
  pathname: string,
  filename: string,
  bytes: Uint8Array,
  request: Omit<NodeRequest, 'body' | 'json'>,
): Promise<string> {
  const form = new FormData();
  form.append(filename, new Blob([bytes]), filename);
  const url = `${node.baseUrl}${pathname}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { zelidauth: sessionHeader(request.session) },
      body: form,
      signal: AbortSignal.timeout(request.timeoutMs ?? 600000),
    });
  } catch (error) {
    throw new FluxApiError(`${url}: ${(error as Error).message}`, pathname);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new FluxApiError(`${pathname}: HTTP ${response.status} ${text.slice(0, 200)}`, pathname);
  }
  const error = errorIn(text);
  if (error) throw new FluxApiError(`${pathname}: ${error}`, pathname);
  if (!text.includes(filename)) {
    throw new FluxApiError(`${pathname}: the node did not report storing ${filename}`, pathname);
  }
  return filename;
}

interface JobView {
  jobId: string;
  status: string;
  error?: { title?: string; detail?: string } | null;
}

const JOB_FINISHED = new Set(['Succeeded', 'Failed', 'Canceled', 'Evicted']);

/**
 * A file operation's outcome. FluxOS answers one either at once or with a job
 * (HTTP 202) to poll at /apps/operations/:jobId until it finishes.
 */
export async function nodeOperation(
  node: FluxClient,
  method: 'GET' | 'POST',
  pathname: string,
  request: NodeRequest & { pollMs?: number; deadlineMs?: number },
): Promise<{ status: string; jobId: string | null }> {
  const answer = await node.raw(method, pathname, {
    session: request.session,
    ...(request.body === undefined ? {} : { body: request.body }),
    ...(request.json ? { headers: { 'Content-Type': 'application/json' } } : {}),
    timeoutMs: request.timeoutMs ?? 60000,
  });
  const envelope = answer as { status?: string; data?: unknown };
  if (envelope.status === 'error') errorThrown(pathname, envelope.data);
  const data = envelope.data as Partial<JobView> | string | undefined;
  if (!data || typeof data === 'string' || !data.jobId) return { status: 'Succeeded', jobId: null };
  let view = data as JobView;
  const deadline = Date.now() + (request.deadlineMs ?? 600000);
  while (!JOB_FINISHED.has(view.status)) {
    if (Date.now() > deadline) {
      throw new FluxApiError(`${pathname}: job ${view.jobId} still ${view.status}`, pathname);
    }
    await new Promise((resolve) => setTimeout(resolve, request.pollMs ?? 2000));
    view = await node.get<JobView>(`/apps/operations/${encodeURIComponent(view.jobId)}`, {
      session: request.session,
      timeoutMs: 30000,
    });
  }
  if (view.status !== 'Succeeded') {
    const reason = view.error?.detail ?? view.error?.title ?? view.status;
    throw new FluxApiError(`${pathname}: ${reason}`, pathname);
  }
  return { status: view.status, jobId: view.jobId };
}

function errorThrown(pathname: string, data: unknown): never {
  const detail = data as { message?: string; name?: string } | string | undefined;
  const message =
    typeof detail === 'string'
      ? detail
      : (detail?.message ?? detail?.name ?? 'unknown FluxOS error');
  throw new FluxApiError(`${pathname}: ${message}`, pathname);
}
