/**
 * Shell helpers — legacy `shell:` and modern `shell,v2,raw:`.
 */

import { AdbConnection } from './client';
import { AdbStream } from './stream';
import { AdbStreamError, AdbTimeoutError } from './errors';

const DECODER = new TextDecoder('utf-8', { fatal: false });

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export async function runShellCommand(
  connection: AdbConnection,
  command: string,
  options: { timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const stream = await connection.open(`shell:${command}`);
  try {
    return DECODER.decode(await drain(stream, timeoutMs));
  } finally {
    await stream.close().catch(() => {});
  }
}

export async function runShellV2Command(
  connection: AdbConnection,
  command: string,
  options: { timeoutMs?: number } = {},
): Promise<ShellResult> {
  const features = connection.deviceBanner?.features ?? [];
  if (!features.includes('shell_v2')) {
    const stdout = await runShellCommand(connection, command, options);
    return { stdout, stderr: '', exitCode: null };
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  const stream = await connection.open(`shell,v2,raw:${command}`);
  try {
    const buf = await drain(stream, timeoutMs);
    return parseShellV2(buf);
  } finally {
    await stream.close().catch(() => {});
  }
}

async function drain(stream: AdbStream, timeoutMs: number): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new AdbTimeoutError(`shell command timed out after ${timeoutMs} ms`);
    }
    const chunk = await raceTimeout(stream.read(), remaining);
    if (chunk === null) break;
    chunks.push(chunk);
    total += chunk.length;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function raceTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new AdbTimeoutError(`stream read timed out after ${ms} ms`));
    }, ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (err) => { clearTimeout(timer); reject(err); },
    );
  });
}

const enum V2 {
  STDIN = 0,
  STDOUT = 1,
  STDERR = 2,
  EXIT = 3,
}

function parseShellV2(buf: Uint8Array<ArrayBuffer>): ShellResult {
  let stdout = '';
  let stderr = '';
  let exitCode: number | null = null;

  let offset = 0;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  while (offset + 5 <= buf.length) {
    const id = view.getUint8(offset);
    const length = view.getUint32(offset + 1, true);
    if (offset + 5 + length > buf.length) {
      throw new AdbStreamError('truncated shell_v2 frame');
    }
    const dataStart = offset + 5;
    const data = buf.subarray(dataStart, dataStart + length);
    switch (id) {
      case V2.STDOUT: stdout += DECODER.decode(data); break;
      case V2.STDERR: stderr += DECODER.decode(data); break;
      case V2.EXIT: exitCode = length > 0 ? data[0] : null; break;
      default: break;
    }
    offset = dataStart + length;
  }
  return { stdout, stderr, exitCode };
}
