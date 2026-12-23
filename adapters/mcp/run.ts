// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Giuseppe Federico
/**
 * One run of an apx for the MCP server (server.ts): `node <apx> <words…>` from
 * the project root, without a shell, its answer as a tool result — the text
 * the shell would show. The run is bounded: stopped past a time limit, each of
 * its outputs cut past a size limit, and stopped when the call is cancelled.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { errorMessage } from '../../src/errors.js';
import { fill } from '../../src/formulas.js';

const SAY = {
  killed: 'the apx was stopped by {signal}',
  timedOut: 'the apx was stopped: it ran longer than {seconds} seconds',
  cut: '\n[the rest of this output was cut: past {bytes} bytes]\n',
  failed: 'the apx could not be started: {reason}',
};

const TEXT_TYPE = 'text';
const STDIO = 'pipe';
const ENCODING = 'utf-8';
const MILLISECONDS_PER_SECOND = 1000;

/** The event of the call's AbortSignal that says it was cancelled. */
const CANCEL_EVENT = 'abort';

/** The signal a run past its time limit is stopped with: one it cannot catch. */
const TIMEOUT_SIGNAL = 'SIGKILL';

/** A tool's answer, as `tools/call` returns it. */
export interface ToolResult {
  content: { type: typeof TEXT_TYPE; text: string }[];
  isError: boolean;
}

export const resultOf = (text: string, isError: boolean): ToolResult => ({ content: [{ type: TEXT_TYPE, text }], isError });

/** How far one run may go: its time, and the size of each of its two outputs. */
export interface RunLimits {
  timeoutMs: number;
  outputBytes: number;
}

/** One run: the apx, the words after it, the text on its stdin, where it runs, what cancels it and how far it may go. */
export interface ApxRun {
  file: string;
  words: string[];
  stdin: string | null;
  projectRoot: string;
  cancel: AbortSignal;
  limits: RunLimits;
}

/** One output of the run, kept up to `limit` bytes — the rest read and dropped, so the apx never blocks on a full pipe. */
function outputCollector(limit: number): { keep: (chunk: Buffer) => void; text: () => string } {
  const chunks: Buffer[] = [];
  let kept = 0;
  let cut = false;
  return {
    keep: chunk => {
      const room = limit - kept;
      if (chunk.length > room) cut = true;
      if (room <= 0) return;
      const part = chunk.subarray(0, room);
      chunks.push(part);
      kept += part.length;
    },
    text: () => {
      const joined = Buffer.concat(chunks);
      const text = joined.toString(ENCODING);
      return cut ? text + fill(SAY.cut, { bytes: limit }) : text;
    },
  };
}

/**
 * Run the apx. The answer: its stdout on a zero exit; else its stdout then its
 * stderr, as an error — and, when it was stopped, why. A run that cannot start
 * is an error result too. A cancelled run answers null: the call gets no answer.
 */
export function runApx(run: ApxRun): Promise<ToolResult | null> {
  return new Promise(settle => {
    if (run.cancel.aborted) {
      settle(null);
      return;
    }
    const failed = (caught: unknown): ToolResult => resultOf(fill(SAY.failed, { reason: errorMessage(caught) }), true);
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(process.execPath, [run.file, ...run.words], { cwd: run.projectRoot, env: process.env, stdio: [STDIO, STDIO, STDIO] });
    } catch (caught) {
      // Some failures spawn throws at once — an argument with a null byte — others it emits as `error`, below.
      settle(failed(caught));
      return;
    }
    const stdout = outputCollector(run.limits.outputBytes);
    const stderr = outputCollector(run.limits.outputBytes);
    const finish = (result: ToolResult | null): void => {
      clearTimeout(timer);
      run.cancel.removeEventListener(CANCEL_EVENT, onCancel);
      settle(result);
    };
    // Past the limit the call is answered at once: a child of the apx holding its pipes cannot keep the next calls waiting.
    const timer = setTimeout(() => {
      child.kill(TIMEOUT_SIGNAL);
      const seconds = run.limits.timeoutMs / MILLISECONDS_PER_SECOND;
      finish(resultOf(`${stdout.text()}${stderr.text()}${fill(SAY.timedOut, { seconds })}`, true));
    }, run.limits.timeoutMs);
    const onCancel = (): void => {
      child.kill();
      finish(null);
    };
    run.cancel.addEventListener(CANCEL_EVENT, onCancel, { once: true });
    child.stdout.on('data', stdout.keep);
    child.stderr.on('data', stderr.keep);
    child.on('error', caught => finish(failed(caught)));
    child.on('close', (code, signal) => {
      if (code === 0) {
        finish(resultOf(stdout.text(), false));
        return;
      }
      const stopped = signal === null ? '' : fill(SAY.killed, { signal });
      finish(resultOf(`${stdout.text()}${stderr.text()}${stopped}`, true));
    });
    // A verb that never reads its stdin may exit before it is written (EPIPE): its answer is the call's, not this.
    child.stdin.on('error', () => undefined);
    child.stdin.end(run.stdin ?? undefined);
  });
}
