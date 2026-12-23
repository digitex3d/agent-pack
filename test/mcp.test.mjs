// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * The mcp adapter: the server, driven over stdio by a real MCP client against a
 * compiled apx — each answer the text the shell shows for the same call — and
 * its registration in `.mcp.json`.
 */
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const { loadConfig } = await import('../dist/src/config.js');
const { bundleAndEmit } = await import('../dist/src/bundlers/run.js');
const { default: claudeCodeAdapter } = await import('../dist/adapters/claude-code/index.js');
const {
  default: mcpAdapter, registerServer, serverPath, SERVER_ENTRY, SERVER_COMMAND, SERVER_NAME, SERVERS_KEY, MCP_CONFIG_FILE,
} = await import('../dist/adapters/mcp/index.js');
const { runApx } = await import('../dist/adapters/mcp/run.js');
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

const write = (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, 'utf-8'); return path; };
const SESSION = 'mcp-test-session';
const APX = '.agent-pack/apx/note-keeper.apx';

// --- the server's path in .mcp.json: from the project root when inside it, absolute otherwise ---
{
  assert.equal(serverPath(REPO), 'dist/adapters/mcp/server.js', 'inside the project: relative, with forward slashes');
  assert.equal(serverPath(join(REPO, 'test')), SERVER_ENTRY, 'a project the server lies outside of: absolute');
  assert.equal(serverPath(join(REPO, '..', 'elsewhere')), SERVER_ENTRY, 'a project beside it: absolute');
  // the relative path, run from the project root as the harness starts it: the server answers
  const started = spawnSync(SERVER_COMMAND, [serverPath(REPO)], {
    cwd: REPO, encoding: 'utf-8', input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`,
  });
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual(JSON.parse(started.stdout), { jsonrpc: '2.0', id: 1, result: {} });
  console.log('mcp: the server path passed.');
}

// --- .mcp.json: the server's own entry, every other key kept ---
{
  const project = mkdtempSync(join(tmpdir(), 'ap-mcp-json-'));
  try {
    const file = join(project, MCP_CONFIG_FILE);
    const adapter = mcpAdapter();
    assert.equal(adapter.name, 'mcp');
    assert.deepEqual(adapter.projectSettings(project, { guarded: false }), { touched: [MCP_CONFIG_FILE], problem: null }, 'created');
    const first = readFileSync(file, 'utf-8');
    assert.deepEqual(JSON.parse(first), { [SERVERS_KEY]: { [SERVER_NAME]: { command: SERVER_COMMAND, args: [SERVER_ENTRY] } } });
    assert.ok(existsSync(SERVER_ENTRY), `the registered entry exists: ${SERVER_ENTRY}`);
    assert.deepEqual(registerServer(project), { touched: [], problem: null }, 'a second run writes nothing');
    assert.equal(readFileSync(file, 'utf-8'), first, 'and the bytes are the same');

    write(file, JSON.stringify({ other: true, [SERVERS_KEY]: { tabeli: { command: 'tabeli', args: ['serve'] }, [SERVER_NAME]: { command: 'old' } } }));
    assert.deepEqual(registerServer(project), { touched: [MCP_CONFIG_FILE], problem: null });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf-8')), {
      other: true,
      [SERVERS_KEY]: { tabeli: { command: 'tabeli', args: ['serve'] }, [SERVER_NAME]: { command: SERVER_COMMAND, args: [SERVER_ENTRY] } },
    }, 'other servers and keys kept, its own entry replaced');

    for (const broken of ['{ not json', '[1, 2]', '{"mcpServers": []}']) {
      write(file, broken);
      const result = registerServer(project);
      assert.deepEqual(result.touched, [], `${broken}: nothing written`);
      assert.match(result.problem, /\.mcp\.json.*not registered/, `${broken}: the problem is said`);
      assert.equal(readFileSync(file, 'utf-8'), broken, `${broken}: the file is left untouched`);
    }
    console.log('mcp: .mcp.json registration passed.');
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

// --- one run of an apx: bounded in time and output, stopped when cancelled, a failure to start an error result ---
{
  const folder = mkdtempSync(join(tmpdir(), 'ap-mcp-run-'));
  try {
    const slow = write(join(folder, 'slow.apx'), "process.stdout.write('begun\\n'); setInterval(() => {}, 1000);\n");
    const loud = write(join(folder, 'loud.apx'), "process.stdout.write('x'.repeat(5000)); process.stderr.write('y'.repeat(5000)); process.exit(1);\n");
    const limits = { timeoutMs: 60_000, outputBytes: 1000 };
    const runOf = (file, extra = {}) => ({ file, words: [], stdin: null, projectRoot: folder, cancel: new AbortController().signal, limits, ...extra });

    const begun = Date.now();
    const timedOut = await runApx(runOf(slow, { limits: { ...limits, timeoutMs: 300 } }));
    assert.ok(Date.now() - begun < 10_000, 'answered soon after the limit');
    assert.equal(timedOut.isError, true);
    assert.match(timedOut.content[0].text, /^begun\n[\s\S]*ran longer than 0\.3 seconds/, timedOut.content[0].text);

    const cut = await runApx(runOf(loud));
    assert.equal(cut.isError, true);
    const note = '\n[the rest of this output was cut: past 1000 bytes]\n';
    assert.equal(cut.content[0].text, `${'x'.repeat(1000)}${note}${'y'.repeat(1000)}${note}`, 'stdout then stderr, each kept up to the limit, each with its note');

    const cancel = new AbortController();
    const cancelled = runApx(runOf(slow, { cancel: cancel.signal }));
    setTimeout(() => cancel.abort(), 200);
    assert.equal(await cancelled, null, 'a cancelled run: no answer');
    const before = new AbortController();
    before.abort();
    assert.equal(await runApx(runOf(slow, { cancel: before.signal })), null, 'cancelled before it starts: never run');

    const failed = await runApx(runOf(slow, { projectRoot: join(folder, 'no-such-folder') }));
    assert.equal(failed.isError, true, 'a run that cannot start: an error result');
    assert.match(failed.content[0].text, /the apx could not be started: .*ENOENT/, failed.content[0].text);
    console.log('mcp: the bounded run passed.');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

// --- the server: a real client over stdio, against a compiled apx ---
const project = mkdtempSync(join(tmpdir(), 'ap-mcp-server-'));
const prevCwd = process.cwd();
let server;
try {
  write(join(project, 'library', 'vars', 'site.ap'), 'EXPORT SESSION VAR notes\n');
  write(join(project, 'agents', 'standalone', 'note-keeper.ap'), [
    'IMPORT notes FROM @main.vars', '',
    'EXPORT AGENT note-keeper:', '    ABOUT    keeps short notes', '    MANDATE  keep one note per topic', '',
  ].join('\n'));
  process.chdir(project);
  const config = await loadConfig([]);
  config.adapters = [claudeCodeAdapter()];
  const built = await bundleAndEmit('note-keeper', config, config.adapters[0], { projectRoot: project, outputDir: join(project, '.agent-pack', 'compiled') });
  for (const file of built.files) write(file.path, file.content);
  process.chdir(prevCwd);
  registerServer(project);

  const env = { ...process.env, CLAUDE_CODE_SESSION_ID: SESSION };
  /** The same call, run by the shell: what it shows — stdout, then stderr. */
  const shell = (command, input) => {
    const run = spawnSync('sh', ['-c', `node ${APX} ${command}`], { cwd: project, env, encoding: 'utf-8', input });
    return { code: run.status, stdout: run.stdout, shown: run.stdout + run.stderr };
  };

  // The client: the server started as .mcp.json registers it, one JSON-RPC message a line.
  const entry = JSON.parse(readFileSync(join(project, MCP_CONFIG_FILE), 'utf-8'))[SERVERS_KEY][SERVER_NAME];
  server = spawn(entry.command, entry.args, { cwd: project, env, stdio: ['pipe', 'pipe', 'inherit'] });
  const received = [];
  const waiting = new Map();
  /** Answers with a null id — to a line that was no request — in the order they came. */
  const unrouted = [];
  createInterface({ input: server.stdout }).on('line', line => {
    const message = JSON.parse(line);
    received.push(message);
    if (message.id === null) { unrouted.shift()?.(message); return; }
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 0;
  /** A request sent, its id handed back, its answer awaited apart. */
  const send = (method, params) => {
    const id = ++next;
    const answered = new Promise(resolveAnswer => waiting.set(id, resolveAnswer));
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return { id, answered };
  };
  const request = (method, params) => send(method, params).answered;
  /** A raw line, answered with a null id. */
  const rawLine = line => new Promise(resolveAnswer => {
    unrouted.push(resolveAnswer);
    server.stdin.write(`${line}\n`);
  });
  const notify = (method, params) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  const call = async (name, args) => {
    const answer = await request('tools/call', { name, arguments: args });
    assert.equal(answer.error, undefined, `${name}: ${JSON.stringify(answer.error)}`);
    assert.equal(answer.result.content.length, 1);
    assert.equal(answer.result.content[0].type, 'text');
    return { text: answer.result.content[0].text, isError: answer.result.isError };
  };

  // initialize: a revision it speaks is echoed, any other gets its latest
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.equal(init.result.serverInfo.name, 'agent-pack');
  assert.equal((await request('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion, '2025-11-25');
  notify('notifications/initialized', {});
  notify('notifications/whatever', {});
  assert.deepEqual((await request('ping', {})).result, {});

  // tools/list: one tool per verb, the hook's guard aside
  const tools = (await request('tools/list', {})).result.tools;
  const names = tools.map(tool => tool.name);
  for (const verb of ['start', 'scope', 'get', 'set', 'version', 'help', 'store', 'delegate']) assert.ok(names.includes(verb), `tool ${verb}`);
  assert.ok(!names.includes('guard'), 'no guard tool');
  assert.deepEqual(tools[0].inputSchema.properties.args, { type: 'array', items: { type: 'string' }, description: tools[0].inputSchema.properties.args.description });

  // a verb: the shell's very text
  const scope = await call('scope', { apx: 'note-keeper' });
  assert.equal(scope.isError, false);
  assert.equal(scope.text, shell('scope').stdout, 'scope: byte-identical to the shell');
  assert.ok(scope.text.includes('agent note-keeper'), scope.text);

  // a nonzero exit: an error result, with the shell's text; arguments with spaces and quotes reach the apx as they are
  const missing = await call('get', { apx: 'note-keeper', args: ['no pe "x" \'y\''] });
  const shellMissing = shell(`get 'no pe "x" '"'"'y'"'"''`);
  assert.equal(shellMissing.code, 1);
  assert.equal(missing.isError, true);
  assert.equal(missing.text, shellMissing.shown, 'get of no block: the shell text');
  assert.ok(missing.text.includes('no pe "x" \'y\''), missing.text);

  // stdin: the value of a `-` argument, as the shell pipes it
  const value = 'hello "x"\nsecond line $HOME `id`';
  const set = await call('set', { apx: 'note-keeper', args: ['notes', '-'], stdin: value });
  assert.equal(set.isError, false, set.text);
  const viaShell = shell('get notes');
  assert.ok(viaShell.stdout.includes(value), `the value reached the apx: ${viaShell.stdout}`);
  assert.equal((await call('get', { apx: 'note-keeper', args: ['notes'] })).text, viaShell.stdout, 'get notes: the shell text');
  assert.equal(set.text, shell('set notes -', value).stdout, 'set with stdin: the shell text');

  // an apx that cannot be started — here an argument with a null byte, which spawn refuses at once: an error result, not a protocol error
  const unstartable = await call('get', { apx: 'note-keeper', args: ['a\u0000b'] });
  assert.equal(unstartable.isError, true);
  assert.match(unstartable.text, /the apx could not be started: .*null bytes/, unstartable.text);

  // unknown method: -32601, and the server keeps answering
  const unknown = await request('resources/list', {});
  assert.equal(unknown.error.code, -32601);
  assert.deepEqual((await request('ping', {})).result, {});
  assert.equal((await request('tools/call', { name: 'guard', arguments: {} })).error.code, -32602, 'guard is no tool');
  assert.equal((await request('tools/call', { name: 'get', arguments: { args: 'notes' } })).error.code, -32602, 'args is a list');

  // the apx: a name, never a path; one that is missing, or no main, is a failure said
  for (const bad of ['../note-keeper', 'a/b', '.hidden', 42]) {
    assert.equal((await request('tools/call', { name: 'version', arguments: { apx: bad } })).error.code, -32602, `apx ${bad} refused`);
  }
  const ghost = await call('version', { apx: 'ghost' });
  assert.equal(ghost.isError, true);
  assert.match(ghost.text, /no apx at \.agent-pack\/apx\/ghost\.apx/);
  const noMain = await call('version', {});
  assert.equal(noMain.isError, true);
  assert.match(noMain.text, /no main/);
  // with a main, the main's apx by default
  write(join(project, 'note-keeper.ap'), 'MAIN:\n    ABOUT  the notes project\n');
  const version = await call('version', {});
  assert.equal(version.isError, false, version.text);
  assert.equal(version.text, shell('version').stdout, 'version of the main: the shell text');

  // a line that is not one JSON object, or a request with an id that is none: an error with a null id
  const parseError = await rawLine('{ not json');
  assert.equal(parseError.error.code, -32700);
  const invalid = ['42', '"ping"', '[{"jsonrpc":"2.0","id":99,"method":"ping"}]', '{"jsonrpc":"2.0","id":null,"method":"ping"}', '{"jsonrpc":"2.0","id":{},"method":"ping"}'];
  for (const line of invalid) {
    const refused = await rawLine(line);
    assert.equal(refused.error.code, -32600, `${line}: invalid request`);
    assert.equal(refused.id, null, `${line}: answered with a null id`);
  }
  assert.deepEqual((await request('ping', {})).result, {}, 'and the server keeps answering');

  // apx files of the test's own: one that marks its start and end, one that never ends, one that says a lot
  const apxDir = join(project, '.agent-pack', 'apx');
  const markers = join(project, 'markers.log');
  write(join(apxDir, 'marker.apx'), [
    "const { appendFileSync } = require('node:fs');",
    `const log = ${JSON.stringify(markers)};`,
    'const tag = process.argv[3];',
    "appendFileSync(log, 'start ' + tag + '\\n');",
    "setTimeout(() => { appendFileSync(log, 'end ' + tag + '\\n'); process.stdout.write('done ' + tag); }, 300);",
  ].join('\n'));
  const pids = join(project, 'slow.pid');
  write(join(apxDir, 'slow.apx'), `require('node:fs').writeFileSync(${JSON.stringify(pids)}, String(process.pid)); setInterval(() => {}, 1000);\n`);
  write(join(apxDir, 'loud.apx'), "process.stdout.write('x'.repeat(3 * 1024 * 1024));\n");

  // calls run one at a time, in the order they came
  const [first, second] = await Promise.all([call('version', { apx: 'marker', args: ['a'] }), call('version', { apx: 'marker', args: ['b'] })]);
  assert.deepEqual([first.text, second.text], ['done a', 'done b']);
  assert.equal(readFileSync(markers, 'utf-8'), 'start a\nend a\nstart b\nend b\n', 'the second call began after the first ended');

  // stdout past a megabyte: cut, with a note
  const loud = await call('version', { apx: 'loud' });
  assert.equal(loud.isError, false);
  assert.ok(loud.text.startsWith('x'.repeat(1024 * 1024)), 'the first megabyte kept');
  assert.match(loud.text.slice(1024 * 1024), /^\n\[the rest of this output was cut: past 1048576 bytes\]\n$/);

  // a cancelled call: its apx stopped, no answer; a call waiting behind it, cancelled too, never runs
  rmSync(markers, { force: true });
  const slow = send('tools/call', { name: 'version', arguments: { apx: 'slow' } });
  const queued = send('tools/call', { name: 'version', arguments: { apx: 'marker', args: ['never'] } });
  while (!existsSync(pids)) await new Promise(wake => setTimeout(wake, 50));
  const pid = Number(readFileSync(pids, 'utf-8'));
  notify('notifications/cancelled', { requestId: queued.id, reason: 'test' });
  notify('notifications/cancelled', { requestId: slow.id, reason: 'test' });
  const after = await call('version', { apx: 'marker', args: ['after'] });
  assert.equal(after.text, 'done after', 'the line moved on past the cancelled calls');
  assert.ok(!existsSync(markers) || !readFileSync(markers, 'utf-8').includes('never'), 'the cancelled waiting call never ran');
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let tries = 0; alive() && tries < 40; tries++) await new Promise(wake => setTimeout(wake, 50));
  assert.ok(!alive(), 'the cancelled call\'s apx was stopped');
  const cancelledIds = [slow.id, queued.id];
  assert.ok(received.every(message => !cancelledIds.includes(message.id)), 'no answer to a cancelled call');

  // notifications were never answered: every message has the id of a request, or null for a line that was none
  const nullAnswers = 1 + invalid.length;
  assert.ok(received.every(message => message.id === null || (typeof message.id === 'number' && message.id <= next)), JSON.stringify(received.filter(message => typeof message.id !== 'number')));
  assert.equal(received.filter(message => message.id === null).length, nullAnswers, 'one null-id answer per line that was no request');
  assert.equal(received.length - nullAnswers, next - cancelledIds.length, 'one answer per request not cancelled, none for a notification');

  console.log('mcp: the server passed.');
} finally {
  process.chdir(prevCwd);
  server?.kill();
  rmSync(project, { recursive: true, force: true });
}

// --- no new dependency: the server is hand-written JSON-RPC ---
{
  const manifest = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf-8'));
  const names = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
  assert.ok(!names.some(name => /modelcontextprotocol|mcp/i.test(name)), `no MCP dependency: ${names.join(', ')}`);
  console.log('mcp: no new dependency passed.');
}
