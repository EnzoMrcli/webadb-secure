/**
 * Vanilla TypeScript UI controller for webadb-secure.
 */

import {
  ADB_DEVICE_FILTERS,
  AdbUsbTransport,
  findAdbInterface,
} from '../adb/transport';
import {
  AdbConnection,
  AdbConnectionState,
} from '../adb/client';
import {
  InstalledPackage,
  PackageActionResult,
  disablePackage,
  enablePackage,
  listDisabledPackages,
  listPackages,
  reinstallSystemPackage,
  uninstallForUser,
} from '../pm/packages';

interface UiRefs {
  connState: HTMLElement;
  btnPick: HTMLButtonElement;
  btnDisconnect: HTMLButtonElement;
  deviceInfo: HTMLElement;
  packagesSection: HTMLElement;
  pkgFilter: HTMLInputElement;
  btnRefresh: HTMLButtonElement;
  showSystem: HTMLInputElement;
  pkgTable: HTMLElement;
  log: HTMLPreElement;
}

export class App {
  private refs: UiRefs;
  private connection: AdbConnection | null = null;
  private packages: InstalledPackage[] = [];
  private disabled = new Set<string>();
  private filterText = '';
  private showSystem = false;
  private busy = false;

  constructor(private readonly root: HTMLElement) {
    this.refs = this.queryRefs();
    this.bindEvents();
    this.checkSupport();
    void this.tryResumeDevice();
  }

  private queryRefs(): UiRefs {
    return {
      connState: this.must<HTMLElement>('#conn-state'),
      btnPick: this.must<HTMLButtonElement>('#btn-pick'),
      btnDisconnect: this.must<HTMLButtonElement>('#btn-disconnect'),
      deviceInfo: this.must<HTMLElement>('#device-info'),
      packagesSection: this.must<HTMLElement>('section.packages'),
      pkgFilter: this.must<HTMLInputElement>('#pkg-filter'),
      btnRefresh: this.must<HTMLButtonElement>('#btn-refresh'),
      showSystem: this.must<HTMLInputElement>('#show-system'),
      pkgTable: this.must<HTMLElement>('#pkg-table'),
      log: this.must<HTMLPreElement>('#log'),
    };
  }

  private must<T extends HTMLElement>(selector: string): T {
    const el = this.root.querySelector(selector);
    if (!el) throw new Error(`UI element ${selector} missing from DOM`);
    return el as T;
  }

  private bindEvents(): void {
    this.refs.btnPick.addEventListener('click', () => void this.pickDevice());
    this.refs.btnDisconnect.addEventListener('click', () => void this.disconnect());
    this.refs.btnRefresh.addEventListener('click', () => void this.refresh());
    this.refs.pkgFilter.addEventListener('input', () => {
      this.filterText = this.refs.pkgFilter.value.trim().toLowerCase();
      this.renderPackages();
    });
    this.refs.showSystem.addEventListener('change', () => {
      this.showSystem = this.refs.showSystem.checked;
      this.renderPackages();
    });
    if ('usb' in navigator) {
      navigator.usb.addEventListener('disconnect', (event) => {
        if (this.connection?.connected) {
          const name = (event.device as USBDevice).productName ?? 'unknown';
          this.log(`USB device disconnected (${name})`, 'warn');
          void this.disconnect();
        }
      });
    }
  }

  private checkSupport(): void {
    if (!('usb' in navigator)) {
      this.log(
        'WebUSB is not available in this browser. Use Chrome/Edge on desktop over HTTPS or http://localhost.',
        'err',
      );
      this.refs.btnPick.disabled = true;
    }
  }

  private async tryResumeDevice(): Promise<void> {
    if (!('usb' in navigator)) return;
    try {
      const devices = await navigator.usb.getDevices();
      const adb = devices.find((d) => findAdbInterface(d) !== null);
      if (adb) {
        this.log(`Found previously-authorised device ${labelDevice(adb)}`, 'dim');
        await this.attach(adb);
      }
    } catch (err) {
      this.log(`getDevices() failed: ${describeError(err)}`, 'err');
    }
  }

  private async pickDevice(): Promise<void> {
    if (this.busy) return;
    if (!('usb' in navigator)) return;
    try {
      const device = await navigator.usb.requestDevice({ filters: ADB_DEVICE_FILTERS });
      await this.attach(device);
    } catch (err: unknown) {
      const e = err as { name?: string; message?: string };
      if (e?.name === 'NotFoundError') return;
      this.log(`requestDevice failed: ${describeError(err)}`, 'err');
    }
  }

  private async attach(device: USBDevice): Promise<void> {
    const endpoint = findAdbInterface(device);
    if (!endpoint) {
      this.log(
        `Device ${labelDevice(device)} has no ADB interface — enable USB debugging on the device.`,
        'err',
      );
      return;
    }
    this.setBusy(true);
    const transport = new AdbUsbTransport(endpoint);
    try {
      await transport.open();
    } catch (err) {
      this.log(`USB open failed: ${describeError(err)}`, 'err');
      this.suggestClaimFix(err);
      this.setBusy(false);
      return;
    }
    const connection = new AdbConnection(transport);
    connection.onState((state) => this.applyConnState(state));
    this.connection = connection;

    this.log(`Connecting to ${labelDevice(device)}…`, 'dim');
    this.log('If your device prompts to allow USB debugging, accept it.', 'warn');
    try {
      const banner = await connection.connect();
      this.log(
        `Connected: ${banner.systemIdentity} ${banner.serial ? `(serial=${banner.serial})` : ''} ` +
          `features=[${banner.features.join(',') || '∅'}]`,
        'ok',
      );
      this.refs.deviceInfo.textContent =
        `${banner.systemIdentity} • ${banner.properties['ro.product.model'] ?? labelDevice(device)} • ` +
        `Android ${banner.properties['ro.build.version.release'] ?? '?'}`;
      this.refs.btnDisconnect.disabled = false;
      this.refs.packagesSection.hidden = false;
      await this.refresh();
    } catch (err) {
      this.log(`Connect failed: ${describeError(err)}`, 'err');
      await connection.close().catch(() => {});
      this.connection = null;
      this.refs.deviceInfo.textContent = '';
    } finally {
      this.setBusy(false);
    }
  }

  /**
   * Platform-specific hints when claimInterface fails. The most common cause
   * on Windows is that the OEM driver (Samsung, etc.) or a local adb daemon
   * already owns the interface in exclusive mode.
   */
  private suggestClaimFix(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    if (!/claim/i.test(message) && !/access/i.test(message)) return;
    const platform = navigator.platform.toLowerCase();
    if (platform.includes('win')) {
      this.log('Windows fix:', 'warn');
      this.log('  1. Close Android Studio and any adb-using app.', 'warn');
      this.log('  2. In PowerShell: `adb kill-server` (if adb is installed).', 'warn');
      this.log('  3. If still failing, the OEM ADB driver is exclusive. Use Zadig (zadig.akeo.ie):', 'warn');
      this.log('       • Options → List All Devices', 'warn');
      this.log('       • Pick the entry showing "Interface 1" with class FF/42/01', 'warn');
      this.log('       • Replace driver with WinUSB, then unplug + replug the phone.', 'warn');
    } else if (platform.includes('mac')) {
      this.log('macOS fix: run `adb kill-server` in Terminal, then retry.', 'warn');
    } else if (platform.includes('linux')) {
      this.log('Linux fix:', 'warn');
      this.log('  1. `adb kill-server` if adb is installed.', 'warn');
      this.log('  2. Add a udev rule giving your user read/write on the device:', 'warn');
      this.log('       SUBSYSTEM=="usb", ATTRS{idVendor}=="04e8", MODE="0666", GROUP="plugdev"', 'warn');
      this.log('     (use lsusb to find your phone\'s vendor id, then `udevadm control --reload-rules`)', 'warn');
    }
  }

  private async disconnect(): Promise<void> {
    if (!this.connection) return;
    this.log('Disconnecting…', 'dim');
    await this.connection.close().catch(() => {});
    this.connection = null;
    this.refs.btnDisconnect.disabled = true;
    this.refs.packagesSection.hidden = true;
    this.refs.deviceInfo.textContent = '';
    this.refs.pkgTable.innerHTML = '';
    this.packages = [];
    this.disabled.clear();
  }

  private applyConnState(state: AdbConnectionState): void {
    const el = this.refs.connState;
    el.className = 'badge';
    el.classList.add(`badge-${state}`);
    el.textContent = state;
  }

  private async refresh(): Promise<void> {
    if (!this.connection || this.busy) return;
    this.setBusy(true);
    try {
      this.log('Listing installed packages…', 'dim');
      const [packages, disabled] = await Promise.all([
        listPackages(this.connection),
        listDisabledPackages(this.connection),
      ]);
      this.packages = packages;
      this.disabled = disabled;
      this.log(`Found ${packages.length} packages (${disabled.size} disabled).`, 'ok');
      this.renderPackages();
    } catch (err) {
      this.log(`Refresh failed: ${describeError(err)}`, 'err');
    } finally {
      this.setBusy(false);
    }
  }

  private renderPackages(): void {
    const table = this.refs.pkgTable;
    table.innerHTML = '';

    const visible = this.packages.filter((p) => {
      if (!this.showSystem && p.isSystem) return false;
      if (!this.filterText) return true;
      return p.packageName.toLowerCase().includes(this.filterText);
    });

    if (visible.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = this.packages.length
        ? 'No packages match the current filter.'
        : 'No packages — refresh after connecting.';
      table.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const pkg of visible) {
      fragment.appendChild(this.renderPackageRow(pkg));
    }
    table.appendChild(fragment);
  }

  private renderPackageRow(pkg: InstalledPackage): HTMLElement {
    const row = document.createElement('div');
    row.className = 'pkg-row';
    if (pkg.isSystem) row.classList.add('system');
    const isDisabled = this.disabled.has(pkg.packageName);
    if (isDisabled) row.classList.add('disabled');

    const left = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'pkg-name';
    name.textContent = pkg.packageName;
    const meta = document.createElement('div');
    meta.className = 'pkg-meta';
    meta.textContent = [
      pkg.isSystem ? 'system' : 'user',
      isDisabled ? 'disabled' : null,
      pkg.apkPath ?? null,
    ].filter(Boolean).join(' • ');
    left.appendChild(name);
    left.appendChild(meta);
    row.appendChild(left);

    const actions = document.createElement('div');
    actions.className = 'pkg-actions';

    if (isDisabled) {
      actions.appendChild(this.button('Enable', 'ok', () => this.actionEnable(pkg.packageName)));
    } else {
      actions.appendChild(
        this.button('Disable', 'warning', () => this.actionDisable(pkg.packageName)),
      );
    }
    actions.appendChild(
      this.button('Uninstall (user 0)', 'danger', () =>
        this.actionUninstall(pkg.packageName),
      ),
    );
    if (pkg.isSystem) {
      actions.appendChild(
        this.button('Reinstall', 'primary', () =>
          this.actionReinstall(pkg.packageName),
        ),
      );
    }
    row.appendChild(actions);

    return row;
  }

  private button(
    label: string,
    variant: 'primary' | 'danger' | 'warning' | 'ok',
    handler: () => Promise<void>,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = variant;
    btn.textContent = label;
    btn.addEventListener('click', () => {
      void handler().catch((err) => this.log(describeError(err), 'err'));
    });
    return btn;
  }

  private async actionUninstall(pkg: string): Promise<void> {
    if (!this.connection) return;
    if (!confirm(`Uninstall ${pkg} for user 0?\n\nThis hides the app from the primary user. Reinstall is only possible if it ships in /system.`)) return;
    await this.runAction(() => uninstallForUser(this.connection!, pkg));
  }

  private async actionDisable(pkg: string): Promise<void> {
    if (!this.connection) return;
    if (!confirm(`Disable ${pkg}? The app will be hidden and stopped.`)) return;
    await this.runAction(() => disablePackage(this.connection!, pkg));
  }

  private async actionEnable(pkg: string): Promise<void> {
    if (!this.connection) return;
    await this.runAction(() => enablePackage(this.connection!, pkg));
  }

  private async actionReinstall(pkg: string): Promise<void> {
    if (!this.connection) return;
    await this.runAction(() => reinstallSystemPackage(this.connection!, pkg));
  }

  private async runAction(fn: () => Promise<PackageActionResult>): Promise<void> {
    if (this.busy) return;
    this.setBusy(true);
    try {
      const result = await fn();
      this.log(`> ${result.command}`, 'dim');
      if (result.stdout) this.log(result.stdout.trim(), result.ok ? 'ok' : 'warn');
      if (result.stderr) this.log(result.stderr.trim(), 'warn');
      if (result.exitCode !== null) {
        this.log(
          `exit=${result.exitCode} ${result.ok ? '✓' : '⚠'}`,
          result.ok ? 'ok' : 'warn',
        );
      }
      await this.refresh();
    } catch (err) {
      this.log(describeError(err), 'err');
    } finally {
      this.setBusy(false);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.root.setAttribute('aria-busy', busy ? 'true' : 'false');
    this.refs.btnPick.disabled = busy;
    this.refs.btnRefresh.disabled = busy || !this.connection;
    this.refs.btnDisconnect.disabled = busy || !this.connection;
  }

  private log(message: string, level: 'ok' | 'warn' | 'err' | 'dim' = 'dim'): void {
    const line = document.createElement('div');
    line.className = `log-line ${level}`;
    const ts = new Date().toISOString().slice(11, 19);
    line.textContent = `[${ts}] ${message}`;
    this.refs.log.appendChild(line);
    this.refs.log.scrollTop = this.refs.log.scrollHeight;
  }
}

function describeError(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

function labelDevice(device: USBDevice): string {
  const vendor = device.manufacturerName ?? `vendor 0x${device.vendorId.toString(16)}`;
  const product = device.productName ?? `product 0x${device.productId.toString(16)}`;
  return `${vendor} ${product}`;
}
