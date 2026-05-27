/**
 * Connection lifecycle and packet dispatch.
 */

import {
  A_MAX_PAYLOAD,
  A_VERSION,
  AdbAuthType,
  commandName,
} from './protocol';
import { AdbCommand, pkt } from './packet';
import type { AdbPacket } from './packet';
import { AdbUsbTransport } from './transport';
import { AdbAuthKey, getOrCreateAuthKey, signAuthToken } from './auth';
import { AdbStream } from './stream';
import {
  AdbAuthError,
  AdbConnectionError,
  AdbStreamError,
  AdbTimeoutError,
} from './errors';

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });

export interface AdbBanner {
  systemIdentity: string;
  serial: string;
  properties: Record<string, string>;
  features: string[];
}

export type AdbStateListener = (state: AdbConnectionState) => void;

export type AdbConnectionState =
  | 'idle'
  | 'connecting'
  | 'authorizing'
  | 'connected'
  | 'closed';

export class AdbConnection {
  private streams = new Map<number, AdbStream>();
  private nextLocalId = 1;
  private readLoopRunning = false;
  private banner: AdbBanner | null = null;
  private authKey: AdbAuthKey | null = null;
  private closeReason: Error | null = null;
  private state: AdbConnectionState = 'idle';
  private listeners = new Set<AdbStateListener>();

  constructor(private readonly transport: AdbUsbTransport) {}

  get connected(): boolean { return this.state === 'connected'; }
  get currentState(): AdbConnectionState { return this.state; }
  get deviceBanner(): AdbBanner | null { return this.banner; }

  onState(fn: AdbStateListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  async connect(timeoutMs = 60_000): Promise<AdbBanner> {
    if (this.connected) return this.banner!;
    if (this.state === 'closed') {
      throw new AdbConnectionError('connection already closed');
    }
    this.setState('connecting');
    this.authKey = await getOrCreateAuthKey();

    const helloPayload = TEXT_ENCODER.encode('host::features=shell_v2,cmd\0');
    await this.transport.writePacket({
      command: AdbCommand.CNXN,
      arg0: A_VERSION,
      arg1: A_MAX_PAYLOAD,
      payload: helloPayload,
    });

    const deadline = Date.now() + timeoutMs;
    let signedTokens = 0;
    let sentPubkey = false;

    while (true) {
      if (Date.now() > deadline) {
        throw new AdbTimeoutError(`handshake timeout after ${timeoutMs} ms`);
      }
      const packet = await this.transport.readPacket();

      if (packet.command === AdbCommand.CNXN) {
        this.banner = parseBanner(packet);
        this.setState('connected');
        this.startReadLoop();
        return this.banner;
      }

      if (packet.command === AdbCommand.AUTH && packet.arg0 === AdbAuthType.TOKEN) {
        if (signedTokens === 0 || sentPubkey) {
          this.setState('authorizing');
          const sig = await signAuthToken(packet.payload, this.authKey.privateJwk);
          await this.transport.writePacket({
            command: AdbCommand.AUTH,
            arg0: AdbAuthType.SIGNATURE,
            arg1: 0,
            payload: sig,
          });
          signedTokens += 1;
        } else if (!sentPubkey) {
          sentPubkey = true;
          this.setState('authorizing');
          await this.transport.writePacket({
            command: AdbCommand.AUTH,
            arg0: AdbAuthType.RSAPUBLICKEY,
            arg1: 0,
            payload: this.authKey.androidPublicKey,
          });
        } else {
          throw new AdbAuthError('exhausted authentication attempts');
        }
        continue;
      }

      throw new AdbConnectionError(
        `unexpected packet during handshake: ${commandName(packet.command)}`,
      );
    }
  }

  async open(destination: string, openTimeoutMs = 10_000): Promise<AdbStream> {
    if (!this.connected) {
      throw new AdbConnectionError('open() called before connection ready');
    }
    if (destination.length > A_MAX_PAYLOAD - 1) {
      throw new AdbConnectionError('destination too long');
    }
    const localId = this.allocateLocalId();
    const stream = new AdbStream(localId, {
      sendPacket: (p) => this.transport.writePacket(p),
      removeStream: (id) => this.streams.delete(id),
    });
    this.streams.set(localId, stream);

    const payload = TEXT_ENCODER.encode(destination + '\0');
    try {
      await this.transport.writePacket(
        pkt(AdbCommand.OPEN, localId, 0, payload),
      );
      await stream.waitForOpen(openTimeoutMs);
    } catch (err) {
      this.streams.delete(localId);
      throw err;
    }
    return stream;
  }

  async close(reason?: Error): Promise<void> {
    if (this.state === 'closed') return;
    this.closeReason = reason ?? new AdbConnectionError('connection closed');
    this.setState('closed');
    this.readLoopRunning = false;
    for (const stream of this.streams.values()) {
      stream.failClose(this.closeReason);
    }
    this.streams.clear();
    await this.transport.close();
  }

  private allocateLocalId(): number {
    while (true) {
      const id = this.nextLocalId >>> 0;
      this.nextLocalId = (this.nextLocalId + 1) >>> 0;
      if (id === 0) continue;
      if (!this.streams.has(id)) return id;
    }
  }

  private startReadLoop(): void {
    if (this.readLoopRunning) return;
    this.readLoopRunning = true;
    void this.runReadLoop().catch((err) => {
      void this.close(err instanceof Error ? err : new Error(String(err)));
    });
  }

  private async runReadLoop(): Promise<void> {
    while (this.readLoopRunning) {
      const packet = await this.transport.readPacket();
      this.dispatch(packet);
    }
  }

  private dispatch(packet: AdbPacket): void {
    if (
      packet.command === AdbCommand.OKAY ||
      packet.command === AdbCommand.WRTE ||
      packet.command === AdbCommand.CLSE
    ) {
      const stream = this.streams.get(packet.arg1);
      if (!stream) return;
      stream.handlePacket(packet);
      return;
    }
    void this.close(
      new AdbConnectionError(
        `unexpected mid-session packet: ${commandName(packet.command)}`,
      ),
    );
  }

  private setState(state: AdbConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.listeners) {
      try { listener(state); } catch { /* swallow */ }
    }
  }
}

function parseBanner(packet: AdbPacket): AdbBanner {
  const raw = TEXT_DECODER.decode(packet.payload).replace(/\0+$/, '');
  const sep = raw.indexOf('::');
  const systemIdentity = sep < 0 ? raw : raw.slice(0, sep);
  const body = sep < 0 ? '' : raw.slice(sep + 2);
  const properties: Record<string, string> = {};
  let features: string[] = [];
  for (const entry of body.split(';')) {
    if (!entry) continue;
    const eq = entry.indexOf('=');
    if (eq < 0) continue;
    const key = entry.slice(0, eq);
    const value = entry.slice(eq + 1);
    if (key === 'features') {
      features = value.split(',').filter(Boolean);
    } else {
      properties[key] = value;
    }
  }
  const serial =
    properties['ro.serialno'] ??
    properties['device'] ??
    properties['ro.product.model'] ??
    '';
  return { systemIdentity, serial, properties, features };
}

export { AdbStream };
export { AdbStreamError };
