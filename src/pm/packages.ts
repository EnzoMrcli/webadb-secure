/**
 * Package-manager operations. Every variable input passes through a
 * validator before being concatenated into the command string.
 */

import type { AdbConnection } from '../adb/client';
import { runShellV2Command, ShellResult } from '../adb/shell';
import { validatePackageName, validateUserId } from './validation';
import { AdbValidationError } from '../adb/errors';

export interface InstalledPackage {
  packageName: string;
  apkPath?: string;
  isSystem?: boolean;
}

export interface PackageActionResult extends ShellResult {
  ok: boolean;
  command: string;
}

const PACKAGE_LINE = /^package:(.+)=([A-Za-z][A-Za-z0-9_.]*)$/;

export async function listPackages(connection: AdbConnection): Promise<InstalledPackage[]> {
  const result = await runShellV2Command(connection, 'pm list packages -f');
  return parsePackageList(result.stdout);
}

export async function listDisabledPackages(connection: AdbConnection): Promise<Set<string>> {
  const result = await runShellV2Command(connection, 'pm list packages -d');
  const out = new Set<string>();
  for (const line of result.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('package:')) {
      out.add(trimmed.slice('package:'.length));
    }
  }
  return out;
}

export async function uninstallForUser(
  connection: AdbConnection,
  pkg: string,
  userId = 0,
): Promise<PackageActionResult> {
  validatePackageName(pkg);
  validateUserId(userId);
  const command = `pm uninstall --user ${userId} ${pkg}`;
  return runAndJudge(connection, command, /^Success/m);
}

export async function disablePackage(
  connection: AdbConnection,
  pkg: string,
  userId = 0,
): Promise<PackageActionResult> {
  validatePackageName(pkg);
  validateUserId(userId);
  const command = `pm disable-user --user ${userId} ${pkg}`;
  return runAndJudge(connection, command, /new state: disabled/i);
}

export async function enablePackage(
  connection: AdbConnection,
  pkg: string,
  userId = 0,
): Promise<PackageActionResult> {
  validatePackageName(pkg);
  validateUserId(userId);
  const command = `pm enable --user ${userId} ${pkg}`;
  return runAndJudge(connection, command, /new state: enabled/i);
}

export async function reinstallSystemPackage(
  connection: AdbConnection,
  pkg: string,
  userId = 0,
): Promise<PackageActionResult> {
  validatePackageName(pkg);
  validateUserId(userId);
  const command = `cmd package install-existing --user ${userId} ${pkg}`;
  return runAndJudge(connection, command, /installed for user/i);
}

export async function getProp(
  connection: AdbConnection,
  key: string,
): Promise<string> {
  if (!/^[a-z0-9._-]+$/.test(key)) {
    throw new AdbValidationError(`invalid getprop key: ${key}`);
  }
  const r = await runShellV2Command(connection, `getprop ${key}`);
  return r.stdout.trim();
}

async function runAndJudge(
  connection: AdbConnection,
  command: string,
  successPattern: RegExp,
): Promise<PackageActionResult> {
  const result = await runShellV2Command(connection, command);
  const ok =
    result.exitCode === 0 ||
    (result.exitCode === null && successPattern.test(result.stdout));
  return { ...result, ok, command };
}

function parsePackageList(text: string): InstalledPackage[] {
  const out: InstalledPackage[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('package:')) continue;
    const match = PACKAGE_LINE.exec(trimmed);
    if (match) {
      const apkPath = match[1];
      const packageName = match[2];
      out.push({
        packageName,
        apkPath,
        isSystem:
          apkPath.startsWith('/system/') ||
          apkPath.startsWith('/product/') ||
          apkPath.startsWith('/vendor/'),
      });
    } else {
      const name = trimmed.slice('package:'.length);
      if (/^[A-Za-z][A-Za-z0-9_.]*$/.test(name)) {
        out.push({ packageName: name });
      }
    }
  }
  out.sort((a, b) => a.packageName.localeCompare(b.packageName));
  return out;
}
