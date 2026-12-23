/**
 * Owner calls to one FluxOS node whose answers are not a single JSON envelope:
 * streamed text (exec, backup, restore, component redeploy), file bytes, a
 * multipart upload, and file operations that answer with a job to poll.
 */

import { open, unlink } from 'node:fs/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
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

/**
 * Sends a request and answers once its headers are in. Not `fetch`, which gives
 * up after 300 seconds without a byte: FluxOS is silent for longer than that
 * while it archives or unpacks a volume. `timeoutMs` bounds the whole answer.
 */
async function send(
  node: FluxClient,
  method: 'GET' | 'POST',
  pathname: string,
  request: NodeRequest,
): Promise<IncomingMessage> {
  const headers: Record<string, string | number> = { zelidauth: sessionHeader(request.session) };
  let body: string | undefined;
  if (request.body !== undefined) {
    headers['Content-Type'] = request.json ? 'application/json' : 'text/plain';
    body = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  const url = `${node.baseUrl}${pathname}`;
  return new Promise((resolve, reject) => {
    const start = url.startsWith('https:') ? httpsRequest : httpRequest;
    const outgoing = start(
      url,
      { method, headers, signal: AbortSignal.timeout(request.timeoutMs ?? 60000) },
      resolve,
    );
    outgoing.on('error', (error) =>
      reject(new FluxApiError(`${url}: ${reasonOf(error)}`, pathname)),
    );
    outgoing.end(body);
  });
}

/** Why a request or its answer broke off; an abort here is always the timeout. */
function reasonOf(error: unknown): string {
  const { name, message } = error as Error;
  return name === 'AbortError' || name === 'TimeoutError' ? 'timed out' : message;
}

const succeeded = (response: IncomingMessage) =>
  (response.statusCode ?? 0) >= 200 && (response.statusCode ?? 0) < 300;

/** The most of a text answer that is kept: its end, where FluxOS puts the outcome. */
const TEXT_LIMIT = 1024 * 1024;

/** The last `limit` bytes of an answer as text, reading no more than `stopAfter` of it. */
async function readTail(
  response: IncomingMessage,
  pathname: string,
  limit: number,
  stopAfter = Infinity,
): Promise<{ text: string; total: number; stopped: boolean }> {
  let kept: Buffer[] = [];
  let size = 0;
  let total = 0;
  let stopped = false;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      kept.push(chunk);
      size += chunk.length;
      total += chunk.length;
      if (size > limit * 2) {
        kept = [Buffer.from(Buffer.concat(kept).subarray(-limit))];
        size = limit;
      }
      if (total > stopAfter) {
        stopped = true;
        break;
      }
    }
  } catch (error) {
    throw new FluxApiError(`${pathname}: ${reasonOf(error)}`, pathname);
  }
  return { text: Buffer.concat(kept).subarray(-limit).toString('utf8'), total, stopped };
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
  const { text } = await readTail(response, pathname, TEXT_LIMIT);
  if (!succeeded(response)) {
    throw new FluxApiError(
      `${pathname}: HTTP ${response.statusCode} ${text.slice(0, 200)}`,
      pathname,
    );
  }
  const error = errorIn(text);
  if (error) throw new FluxApiError(`${pathname}: ${error}`, pathname);
  return text;
}

const EXEC_KEPT = 65536;
const EXEC_READ = 16 * 1024 * 1024;

/**
 * A command's output. What the command prints is its own, whatever it looks
 * like: only an error envelope that ends the answer is FluxOS's, and the output
 * is kept beside it, since a command may print one too.
 */
export async function nodeExec(
  node: FluxClient,
  request: NodeRequest,
): Promise<{ output: string; truncated?: string }> {
  const pathname = '/apps/appexec';
  const response = await send(node, 'POST', pathname, request);
  const { text, total, stopped } = await readTail(response, pathname, EXEC_KEPT, EXEC_READ);
  if (!succeeded(response)) {
    throw new FluxApiError(
      `${pathname}: HTTP ${response.statusCode} ${text.slice(0, 200)}`,
      pathname,
    );
  }
  const at = text.lastIndexOf('{"status":"error"');
  if (at >= 0) {
    let envelope: { data?: { message?: unknown } } | undefined;
    try {
      envelope = JSON.parse(text.slice(at)) as typeof envelope;
    } catch {
      // more output follows it, so the command printed it
    }
    // FluxOS writes its envelope last, with nothing after it, not even a newline.
    if (envelope && typeof envelope.data?.message === 'string' && text.endsWith('}')) {
      const output = text.slice(0, at);
      throw new FluxApiError(
        `${pathname}: ${envelope.data.message}${output ? `\nOutput before it:\n${output}` : ''}`,
        pathname,
      );
    }
  }
  if (stopped)
    return {
      output: text,
      truncated: `reading stopped after ${EXEC_READ} bytes; only the last ${EXEC_KEPT} are here, and the command may still be running`,
    };
  return total > EXEC_KEPT
    ? { output: text, truncated: `only the last ${EXEC_KEPT} bytes` }
    : { output: text };
}

/**
 * The answer to a file request once it is known to be the file. FluxOS sends
 * every file as an attachment; anything else is an error, which it may write
 * with HTTP 200 and no content type. A file's own type says nothing: a .json
 * file is sent as application/json.
 */
async function fileAnswer(
  node: FluxClient,
  pathname: string,
  request: NodeRequest,
): Promise<IncomingMessage> {
  const response = await send(node, 'GET', pathname, request);
  if (succeeded(response) && /^\s*attachment/i.test(response.headers['content-disposition'] ?? ''))
    return response;
  const { text } = await readTail(response, pathname, TEXT_LIMIT);
  throw new FluxApiError(
    `${pathname}: ${errorIn(text) ?? `HTTP ${response.statusCode}, not a file: ${text.slice(0, 200)}`}`,
    pathname,
  );
}

/** A file's bytes, or null when it holds more than `maxBytes`, of which no more is read. */
export async function nodeBytes(
  node: FluxClient,
  pathname: string,
  request: NodeRequest & { maxBytes: number },
): Promise<Uint8Array | null> {
  const response = await fileAnswer(node, pathname, request);
  if (Number(response.headers['content-length'] ?? 0) > request.maxBytes) {
    response.destroy();
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > request.maxBytes) return null;
      chunks.push(chunk);
    }
  } catch (error) {
    throw new FluxApiError(`${pathname}: ${reasonOf(error)}`, pathname);
  }
  return Buffer.concat(chunks);
}

/**
 * Saves a file to a new local file as it arrives and answers its size. An
 * existing file is never replaced, and one cut short is removed.
 */
export async function nodeSave(
  node: FluxClient,
  pathname: string,
  localPath: string,
  request: NodeRequest,
): Promise<number> {
  const response = await fileAnswer(node, pathname, request);
  let file;
  try {
    file = await open(localPath, 'wx');
  } catch (error) {
    response.destroy();
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error(`${localPath} already exists; nothing was saved. Choose a new path.`, {
        cause: error,
      });
    throw error;
  }
  let size = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      await file.writeFile(chunk);
      size += chunk.length;
    }
    await file.close();
  } catch (error) {
    await file.close().catch(() => {});
    await unlink(localPath).catch(() => {});
    throw new FluxApiError(`${pathname}: ${reasonOf(error)}`, pathname);
  }
  return size;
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
