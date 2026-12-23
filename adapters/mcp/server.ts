// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The agent-pack MCP server — run by the harness as `node <this file>`, in the
 * project's root. JSON-RPC 2.0 over stdio, one message a line, as the MCP stdio
 * transport carries it, with the handshake of the initialization-based
 * revisions (2025-11-25 and earlier).
 *
 * One tool per apx verb, the hook's `guard` aside: a call runs
 * `node <apx> <verb> <args…>` from the project root, without a shell — the
 * arguments reach the apx as they are, in order — with `stdin` on its standard
 * input when given. The apx is the project main's, or the one the call names.
 * The answer is what the shell would show: the apx's stdout; on a nonzero
 * exit, its stdout then its stderr, as an error result (run.ts).
 *
 * Calls run one at a time, in the order they came: two calls never write the
 * session's files at once. `notifications/cancelled` stops its call — waiting,
 * or running — and the call gets no answer, as the protocol asks.
 *
 * Each call's apx gets the server's environment: session variables need the
 * harness's session id in it, and fail closed without (index.ts).
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { APX_SERVICE_KINDS, APX_VERBS, type ApxVerb } from '../../src/apx/verbs.js';
import { apxPath } from '../../src/apx/paths.js';
import { VAR_NAME_RE } from '../../src/vars.js';
import { readMainFile } from '../../src/services/mainMetadata.js';
import { packageVersion } from '../../src/config.js';
import { errorMessage } from '../../src/errors.js';
import { fill } from '../../src/formulas.js';
import { JSONRPC_VERSION, RPC, RpcError, list, obj, str, type Params } from '../acp/rpc.js';
import { SERVER_NAME } from './index.js';
import { resultOf, runApx, type RunLimits, type ToolResult } from './run.js';

/** The protocol revisions the server speaks, the latest first: a client's is echoed, any other gets the latest. */
const PROTOCOL_VERSIONS: readonly string[] = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/** The methods the server answers, and the notification it acts on. */
const METHOD = {
  initialize: 'initialize',
  ping: 'ping',
  listTools: 'tools/list',
  callTool: 'tools/call',
  cancelled: 'notifications/cancelled',
} as const;

/** How far one call's apx may go: five minutes, and a megabyte on each of stdout and stderr. */
const LIMITS: RunLimits = { timeoutMs: 5 * 60 * 1000, outputBytes: 1024 * 1024 };

/** The verb a harness hook calls before each write — not a tool an agent calls. */
const HOOK_VERB: ApxVerb = 'guard';

/** The tools: every verb of an apx — the engine's and the kinds it serves — the hook's aside. */
const TOOL_VERBS: readonly string[] = [...APX_VERBS.filter(verb => verb !== HOOK_VERB), ...APX_SERVICE_KINDS];

const SAY = {
  tool: 'Run `node <apx> {verb} <args…>` — an agent-pack apx verb; `help` lists what each verb takes. The answer is what the shell shows.',
  args: 'the words after the verb, each passed to the apx as it is, in order',
  stdin: 'the text the apx reads on its standard input — the value of a `-` argument',
  apx: "the agent whose apx to run (`.agent-pack/apx/<agent>.apx`) — the project main's by default",
  unknownMethod: 'unknown method `{method}`',
  unknownTool: 'unknown tool `{name}` — the tools: {tools}',
  badArgs: '`args` is a list of strings',
  badStdin: '`stdin` is a string',
  badApx: '`apx` names an agent: letters, digits, `_` and `-` — got `{name}`',
  noMain: 'the project has no main: name the agent whose apx to run, in `apx`',
  noApx: 'no apx at {file} — run `agent-pack bundle all` first',
  notObject: 'a message is one JSON object — batches are not taken',
  badId: 'a request id is a string or a number',
};

/** A request's id, as JSON-RPC allows it; null only in the answer to a message whose id could not be read. */
type RequestId = string | number;

/** What every tool takes. */
const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    args: { type: 'array', items: { type: 'string' }, description: SAY.args },
    stdin: { type: 'string', description: SAY.stdin },
    apx: { type: 'string', description: SAY.apx },
  },
  additionalProperties: false,
};

const TOOLS = TOOL_VERBS.map(verb => ({ name: verb, description: fill(SAY.tool, { verb }), inputSchema: INPUT_SCHEMA }));

/** `initialize` — the client's revision when the server speaks it, else the latest. */
function initialized(params: Params): Params {
  const asked = str(params.protocolVersion);
  return {
    protocolVersion: asked !== null && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
    capabilities: { tools: {} },
    serverInfo: { name: SERVER_NAME, version: packageVersion() },
  };
}

/** The call's arguments, each a string — refused otherwise. */
function argsOf(value: unknown): string[] {
  if (value === undefined) return [];
  const given = list(value);
  const words = given.filter((word): word is string => typeof word === 'string');
  if (!Array.isArray(value) || words.length !== value.length) throw new RpcError(RPC.invalidParams, SAY.badArgs);
  return words;
}

/** The text for the apx's stdin — null when the call gives none. */
function stdinOf(value: unknown): string | null {
  if (value === undefined) return null;
  const text = str(value);
  if (text === null) throw new RpcError(RPC.invalidParams, SAY.badStdin);
  return text;
}

/**
 * The apx file a call runs: the named agent's, or the main's. A name that is
 * not an agent's name is refused — no path reaches outside the apx folder;
 * an apx that is not there is a failure the call says.
 */
function apxFileOf(projectRoot: string, requested: unknown): string {
  if (requested !== undefined && (typeof requested !== 'string' || !VAR_NAME_RE.test(requested))) {
    throw new RpcError(RPC.invalidParams, fill(SAY.badApx, { name: String(requested) }));
  }
  const main = readMainFile(projectRoot);
  const agent = typeof requested === 'string' ? requested : main?.name;
  if (agent === undefined) throw new Error(SAY.noMain);
  const file = resolve(projectRoot, apxPath(agent));
  if (!existsSync(file)) throw new Error(fill(SAY.noApx, { file: apxPath(agent) }));
  return file;
}

/** `tools/call` — the verb run on the call's apx, its answer as the shell shows it; null when the call was cancelled. */
async function callTool(projectRoot: string, params: Params, cancel: AbortSignal): Promise<ToolResult | null> {
  const verb = str(params.name);
  if (verb === null || !TOOL_VERBS.includes(verb)) {
    throw new RpcError(RPC.invalidParams, fill(SAY.unknownTool, { name: String(params.name), tools: TOOL_VERBS.join(', ') }));
  }
  const input = obj(params.arguments);
  const words = [verb, ...argsOf(input.args)];
  const stdin = stdinOf(input.stdin);
  let file: string;
  try {
    file = apxFileOf(projectRoot, input.apx);
  } catch (caught) {
    if (caught instanceof RpcError) throw caught;
    return resultOf(errorMessage(caught), true);
  }
  return runApx({ file, words, stdin, projectRoot, cancel, limits: LIMITS });
}

/** A request's answer, by its method — `tools/call` aside, run in turn (`enqueueCall`). */
function answer(method: string, params: Params): unknown {
  switch (method) {
    case METHOD.initialize: return initialized(params);
    case METHOD.ping: return {};
    case METHOD.listTools: return { tools: TOOLS };
    default: throw new RpcError(RPC.methodNotFound, fill(SAY.unknownMethod, { method }));
  }
}

function send(message: Params): void {
  const line = JSON.stringify(message);
  process.stdout.write(`${line}\n`);
}

function sendResult(id: RequestId, result: unknown): void {
  send({ jsonrpc: JSONRPC_VERSION, id, result });
}

function sendError(id: RequestId | null, caught: unknown): void {
  const code = caught instanceof RpcError ? caught.code : RPC.internal;
  send({ jsonrpc: JSONRPC_VERSION, id, error: { code, message: errorMessage(caught) } });
}

/** The calls waiting or running, by request id: what cancels each. */
const calls = new Map<RequestId, AbortController>();

/** The last call in line: the next one starts when it ends. It never rejects, so one failed call never stops the line. */
let lastCall: Promise<unknown> = Promise.resolve();

/** Put a `tools/call` in line: it runs when every call before it ended, and is answered — unless cancelled meanwhile. */
function enqueueCall(projectRoot: string, id: RequestId, params: Params): void {
  const cancel = new AbortController();
  calls.set(id, cancel);
  const call = lastCall.then(() => callTool(projectRoot, params, cancel.signal));
  const ended = (): boolean => {
    calls.delete(id);
    return !cancel.signal.aborted;
  };
  lastCall = call.then(
    result => { if (ended() && result !== null) sendResult(id, result); },
    (caught: unknown) => { if (ended()) sendError(id, caught); },
  );
}

/** A notification: a cancellation stops its call; any other asks nothing of the server. */
function notified(method: string, params: Params): void {
  if (method !== METHOD.cancelled) return;
  const { requestId } = params;
  if (typeof requestId !== 'string' && typeof requestId !== 'number') return;
  const call = calls.get(requestId);
  call?.abort();
}

/**
 * One line from the client: a request answered, a notification never. A line
 * that is not JSON, or not one JSON object, or a request whose id is neither a
 * string nor a number, is answered with an error whose id is null.
 */
function receive(projectRoot: string, line: string): void {
  if (line.trim() === '') return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (caught) {
    sendError(null, new RpcError(RPC.parseError, errorMessage(caught)));
    return;
  }
  // `obj` hands an object back as it is, anything else as a new empty one.
  const message = obj(parsed);
  if (message !== parsed) {
    sendError(null, new RpcError(RPC.invalidRequest, SAY.notObject));
    return;
  }
  const method = str(message.method);
  // A message without a method is a response — the server sends no request, so awaits none.
  if (method === null) return;
  const { id } = message;
  const params = obj(message.params);
  if (id === undefined) {
    notified(method, params);
    return;
  }
  if (typeof id !== 'string' && typeof id !== 'number') {
    sendError(null, new RpcError(RPC.invalidRequest, SAY.badId));
    return;
  }
  if (method === METHOD.callTool) {
    enqueueCall(projectRoot, id, params);
    return;
  }
  try {
    sendResult(id, answer(method, params));
  } catch (caught) {
    sendError(id, caught);
  }
}

const projectRoot = process.cwd();
const lines = createInterface({ input: process.stdin });
lines.on('line', line => receive(projectRoot, line));
