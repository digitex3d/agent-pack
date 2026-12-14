// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The mcp ADAPTER — the project's apx files, served to any harness that speaks
 * the Model Context Protocol: one tool per apx verb (server.ts).
 *
 * It writes no file per agent: the apx `bundle all` writes for every agent is
 * what the server runs. Once per build it registers the server in the
 * project's `.mcp.json` — `mcpServers["agent-pack"]`, its own key alone, every
 * other server kept as it is.
 *
 * The harness starts the server in the project's root: the server takes its
 * working folder as the project root, and runs each apx from there.
 *
 * The limit of session variables: each call runs the apx in a child process
 * that gets the server's environment, as the harness started it. Without the
 * harness's session id in that environment (`AdapterPlugin.sessionEnv`, e.g.
 * `CLAUDE_CODE_SESSION_ID`), the apx finds no session, and session variables
 * cannot be read or written: they fail closed.
 */
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterPlugin, Emitter } from '../types.js';
import { obj } from '../acp/rpc.js';
import { jsonText, readJsonObject, writeWhenChanged, type JsonObject } from '../project-file.js';
import { fill } from '../../src/formulas.js';

/** The server's name: its key in `.mcp.json`, and the name it gives on `initialize`. */
export const SERVER_NAME = 'agent-pack';

/** The project file the harnesses read their MCP servers from. */
export const MCP_CONFIG_FILE = '.mcp.json';

/** The key of `.mcp.json` that holds the servers, by name. */
export const SERVERS_KEY = 'mcpServers';

/** The server's entry, beside this module — in the installed package, `dist/adapters/mcp/server.js`. */
export const SERVER_ENTRY = resolve(dirname(fileURLToPath(import.meta.url)), 'server.js');

/** The command the harness starts the server with. */
export const SERVER_COMMAND = 'node';

/** The separator of a path `.mcp.json` holds, on every system. */
const PORTABLE_SEPARATOR = '/';

/** The folder a relative path climbs out with. */
const PARENT = '..';

const SAY = {
  unreadable: '{file} is not a readable JSON object — the agent-pack MCP server was not registered; fix the file and bundle again',
  notServers: '{file}: `{key}` is not an object — the agent-pack MCP server was not registered; fix the file and bundle again',
};

/** The adapter writes no file per agent or skill: the server runs the apx the build writes for each. */
const NO_FILES: Emitter = () => [];

/**
 * The server's entry as `.mcp.json` names it: from the project root when the
 * server lies inside the project — the project's own `node_modules`, or this
 * repository's `dist` — so the file holds on every machine; its absolute path
 * otherwise, the harness starting the server in the project's root. A package
 * linked from outside (`file:`, `npm link`) lies outside: absolute.
 */
export function serverPath(projectRoot: string): string {
  const fromRoot = relative(projectRoot, SERVER_ENTRY);
  const outside = fromRoot === PARENT || fromRoot.startsWith(`${PARENT}${sep}`) || isAbsolute(fromRoot);
  if (outside) return SERVER_ENTRY;
  const parts = fromRoot.split(sep);
  return parts.join(PORTABLE_SEPARATOR);
}

/**
 * Register the server in the project's `.mcp.json`: its own entry set, every
 * other key kept. Writes nothing when the file already says so. A file that
 * cannot be read as a JSON object is left untouched, and said.
 */
export function registerServer(projectRoot: string): { touched: string[]; problem: string | null } {
  const file = resolve(projectRoot, MCP_CONFIG_FILE);
  let settings: JsonObject | null;
  try {
    settings = readJsonObject(file);
  } catch {
    // The reason is the file itself, named in the problem: the build reports it.
    return { touched: [], problem: fill(SAY.unreadable, { file: MCP_CONFIG_FILE }) };
  }
  const servers = settings?.[SERVERS_KEY];
  if (servers !== undefined && obj(servers) !== servers) {
    return { touched: [], problem: fill(SAY.notServers, { file: MCP_CONFIG_FILE, key: SERVERS_KEY }) };
  }
  const entry = { command: SERVER_COMMAND, args: [serverPath(projectRoot)] };
  const next = { ...settings, [SERVERS_KEY]: { ...obj(servers), [SERVER_NAME]: entry } };
  const written = writeWhenChanged(file, jsonText(next));
  return { touched: written ? [MCP_CONFIG_FILE] : [], problem: null };
}

export default function mcpAdapter(): AdapterPlugin {
  return {
    type: 'adapter',
    apiVersion: 2,
    name: 'mcp',
    emitters: { agent: NO_FILES, skill: NO_FILES },
    projectSettings: projectRoot => registerServer(projectRoot),
  };
}
