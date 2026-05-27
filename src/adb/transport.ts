/**
 * USB framing for ADB.
 *
 * Responsibilities:
 *   - Locate the bulk IN/OUT endpoints on an ADB-class interface.
 *   - Open the device, claim the interface, release on close.
 *   - Send and receive raw `AdbPacket`s, validating magic + checksum.
 *   - Serialize concurrent writes.
 */

import {
  ADB_HEADER_SIZE,
  ADB_USB_CLASS,
  ADB_USB_PROTOCOL,
  ADB_USB_SUBCLASS,
  A_MAX_PAYLOAD,
} from './protocol';
import {
  AdbPacket,
  decodeHeader,
  encodeHeader,
  verifyPayloadChecksum,
} from './packet';
import { AdbProtocolError, AdbTransportError } from './errors';

export interface AdbEndpoint {
  device: USBDevice;
  configurationValue: number;
  interfaceNumber: number;
  alternateSetting: number;
  endpointIn: number;
  endpointOut: number;
  packetSize: number;
}

/** Walk USB descriptors to locate the ADB interface (class FF / subclass 42 / protocol 01). */
export function findAdbInterface(device: USBDevice): AdbEndpoint | null {
  for (const cfg of device.configurations) {
    for (const iface of cfg.interfaces) {
      for (const alt of iface.alternates) {
        if (
          alt.interfaceClass !== ADB_USB_CLASS ||
          alt.interfaceSubclass !== ADB_USB_SUBCLASS ||
          alt.interfaceProtocol !== ADB_USB_PROTOCOL
        ) {
          continue;
        }
        const inEp = alt.endpoints.find(
          (e) => e.direction === 'in' && e.type === 'bulk',
        );
        const outEp = alt.endpoints.find(
          (e) => e.direction === 'out' && e.type === 'bulk',
        );
        if (!inEp || !outEp) continue;
        return {
          device,
          configurationValue: cfg.configurationValue,
          interfaceNumber: iface.interfaceNumber,
          alternateSetting: alt.alternateSetting,
          endpointIn: inEp.endpointNumber,
          endpointOut: outEp.endpointNumber,
          packetSize: Math.max(inEp.packetSize, outEp.packetSize) || 512,
        };
      }
    }
  }
  return null;
}

export const ADB_DEVICE_FILTERS: USBDeviceFilter[] = [
  {
    classCode: ADB_USB_CLASS,
    subclassCode: ADB_USB_SUBCLASS,
    protocolCode: ADB_USB_PROTOCOL,
  },
];

export class AdbUsbTransport {
  private writeChain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(public readonly endpoint: AdbEndpoint) {}

  get isClosed(): boolean {
    return this.closed;
  }

  async open(): Promise<void> {
    const dev = this.endpoint.device;
    if (!dev.opened) {
      await dev.open();
    }
    if (dev.configuration?.configurationValue !== this.endpoint.configurationValue) {
      await dev.selectConfiguration(this.endpoint.configurationValue);
    }
    await dev.claimInterface(this.endpoint.interfaceNumber);
    await dev.selectAlternateInterface(
      this.endpoint.interfaceNumber,
      this.endpoint.alternateSetting,
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const dev = this.endpoint.device;
    try {
      if (dev.opened) {
        await dev.releaseInterface(this.endpoint.interfaceNumber);
      }
    } catch { /* device may already be gone */ }
    try {
      if (dev.opened) {
        await dev.close();
      }
    } catch { /* ignore */ }
  }

  async writePacket(packet: AdbPacket): Promise<void> {
    if (this.closed) throw new AdbTransportError('transport closed');
    if (packet.payload.length > A_MAX_PAYLOAD) {
      throw new AdbProtocolError(
        `payload ${packet.payload.length} exceeds A_MAX_PAYLOAD`,
      );
    }
    const previous = this.writeChain;
    let release: () => void = () => {};
    this.writeChain = new Promise<void>((r) => { release = r; });
    try {
      await previous;
      await this.transferOut(encodeHeader(packet));
      if (packet.payload.length > 0) {
        await this.transferOut(packet.payload);
      }
    } finally {
      release();
    }
  }

  async readPacket(): Promise<AdbPacket> {
    if (this.closed) throw new AdbTransportError('transport closed');
    const headerBuf = await this.readExact(ADB_HEADER_SIZE);
    const header = decodeHeader(headerBuf.buffer, headerBuf.byteOffset);
    let payload = EMPTY;
    if (header.dataLength > 0) {
      if (header.dataLength > A_MAX_PAYLOAD) {
        throw new AdbProtocolError(`payload too large: ${header.dataLength}`);
      }
      payload = await this.readExact(header.dataLength);
      verifyPayloadChecksum(header.dataCheck, payload);
    }
    return {
      command: header.command,
      arg0: header.arg0,
      arg1: header.arg1,
      payload,
    };
  }

  private async readExact(length: number): Promise<Uint8Array<ArrayBuffer>> {
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const remaining = length - offset;
      const request = Math.max(remaining, this.endpoint.packetSize);
      const result = await this.endpoint.device.transferIn(
        this.endpoint.endpointIn,
        request,
      );
      if (result.status !== 'ok') {
        throw new AdbTransportError(`transferIn status=${result.status}`);
      }
      if (!result.data || result.data.byteLength === 0) {
        await Promise.resolve();
        continue;
      }
      const take = Math.min(result.data.byteLength, remaining);
      const view = new Uint8Array(
        result.data.buffer,
        result.data.byteOffset,
        take,
      );
      out.set(view, offset);
      offset += take;
      if (result.data.byteLength > take) {
        throw new AdbProtocolError(
          `surplus ${result.data.byteLength - take} bytes on bulk read`,
        );
      }
    }
    return out;
  }

  private async transferOut(data: BufferSource): Promise<void> {
    const result = await this.endpoint.device.transferOut(
      this.endpoint.endpointOut,
      data,
    );
    if (result.status !== 'ok') {
      throw new AdbTransportError(`transferOut status=${result.status}`);
    }
  }
}

const EMPTY: Uint8Array<ArrayBuffer> = new Uint8Array(0);
