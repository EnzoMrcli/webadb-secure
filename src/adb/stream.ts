/**
 * A single logical ADB stream.
 *
 * Flow control:
 *   ADB allows exactly one outstanding WRTE per direction per stream. After
 *   sending WRTE we must wait for OKAY before sending the next. Receivers
 *   reply with OKAY immediately on every received WRTE so the sender can
 *   keep going.
 */

import { AdbCommand, pkt } from './packet';
import type { AdbPacket } from './packet';
import { AdbStreamError, AdbTimeoutError } from './errors';

export interface StreamHost {
  sendPacket(packet: AdbPacket): Promise<void>;
  removeStream(localId: number): void;
}

interface OpenWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export class AdbStream {
  remoteId = 0;
  private opened = false;
  private closedByRemote = false;
  private closedByLocal = false;

  private openWaiter: OpenWaiter | null = null;

  private readQueue: Array<Uint8Array<ArrayBuffer> | null> = [];
  private readWaiters: Array<(v: Uint8Array<ArrayBuffer> | null) => void> = [];

  private writeAck: Promise<void> = Promise.resolve();
  private writeAckResolve: (() => void) | null = null;

  constructor(public readonly localId: number, private readonly host: StreamHost) {}

  get isOpen(): boolean { return this.opened && !this.isClosed; }
  get isClosed(): boolean { return this.closedByRemote || this.closedByLocal; }

  waitForOpen(timeoutMs = 10_000): Promise<void> {
    if (this.opened) return Promise.resolve();
    if (this.isClosed) {
      return Promise.reject(new AdbStreamError('stream closed before opening'));
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.openWaiter) {
          this.openWaiter = null;
          reject(new AdbTimeoutError(`open timeout after ${timeoutMs} ms`));
        }
      }, timeoutMs);
      this.openWaiter = { resolve, reject, timer };
    });
  }

  handlePacket(packet: AdbPacket): void {
    switch (packet.command) {
      case AdbCommand.OKAY:
        if (!this.opened) {
          this.opened = true;
          this.remoteId = packet.arg0;
          this.resolveOpenWaiter();
        } else if (this.writeAckResolve) {
          const resolve = this.writeAckResolve;
          this.writeAckResolve = null;
          resolve();
        }
        break;

      case AdbCommand.WRTE: {
        if (!this.opened) {
          this.opened = true;
          this.remoteId = packet.arg0;
          this.resolveOpenWaiter();
        }
        const copy = new Uint8Array(packet.payload);
        this.enqueueRead(copy);
        void this.host
          .sendPacket(pkt(AdbCommand.OKAY, this.localId, this.remoteId))
          .catch(() => {});
        break;
      }

      case AdbCommand.CLSE:
        this.closedByRemote = true;
        if (!this.opened && this.openWaiter) {
          const w = this.openWaiter;
          this.openWaiter = null;
          if (w.timer) clearTimeout(w.timer);
          w.reject(new AdbStreamError('rejected by device (CLSE before OKAY)'));
        }
        if (this.writeAckResolve) {
          const r = this.writeAckResolve;
          this.writeAckResolve = null;
          r();
        }
        this.enqueueRead(null);
        this.host.removeStream(this.localId);
        break;

      default:
        break;
    }
  }

  read(): Promise<Uint8Array<ArrayBuffer> | null> {
    if (this.readQueue.length > 0) {
      return Promise.resolve(this.readQueue.shift() as Uint8Array<ArrayBuffer> | null);
    }
    if (this.closedByRemote || this.closedByLocal) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      this.readWaiters.push(resolve);
    });
  }

  async write(data: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.isClosed) throw new AdbStreamError('write on closed stream');
    if (!this.opened) throw new AdbStreamError('write before stream is open');
    await this.writeAck;
    if (this.isClosed) throw new AdbStreamError('write on closed stream');
    this.writeAck = new Promise<void>((resolve) => {
      this.writeAckResolve = resolve;
    });
    await this.host.sendPacket(
      pkt(AdbCommand.WRTE, this.localId, this.remoteId, data),
    );
  }

  async close(): Promise<void> {
    if (this.closedByLocal) return;
    this.closedByLocal = true;
    try {
      await this.host.sendPacket(
        pkt(AdbCommand.CLSE, this.localId, this.remoteId),
      );
    } catch { /* transport already gone */ }
    if (this.writeAckResolve) {
      const r = this.writeAckResolve;
      this.writeAckResolve = null;
      r();
    }
    this.enqueueRead(null);
    this.host.removeStream(this.localId);
  }

  failClose(err: Error): void {
    this.closedByRemote = true;
    if (this.openWaiter) {
      const w = this.openWaiter;
      this.openWaiter = null;
      if (w.timer) clearTimeout(w.timer);
      w.reject(err);
    }
    if (this.writeAckResolve) {
      const r = this.writeAckResolve;
      this.writeAckResolve = null;
      r();
    }
    this.enqueueRead(null);
  }

  private resolveOpenWaiter(): void {
    if (!this.openWaiter) return;
    const w = this.openWaiter;
    this.openWaiter = null;
    if (w.timer) clearTimeout(w.timer);
    w.resolve();
  }

  private enqueueRead(value: Uint8Array<ArrayBuffer> | null): void {
    const waiter = this.readWaiters.shift();
    if (waiter) {
      waiter(value);
    } else {
      this.readQueue.push(value);
    }
  }
}
