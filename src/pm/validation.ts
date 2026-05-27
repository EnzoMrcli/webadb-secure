/**
 * Strict whitelist validators. Every variable token spliced into a shell
 * command must pass through here first — that's our anti-injection line.
 */

import { AdbValidationError } from '../adb/errors';

export const PACKAGE_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;

export function validatePackageName(pkg: unknown): string {
  if (typeof pkg !== 'string') {
    throw new AdbValidationError('package name must be a string');
  }
  if (pkg.length === 0 || pkg.length > 255) {
    throw new AdbValidationError(`invalid package name length: ${pkg.length}`);
  }
  if (!PACKAGE_NAME_PATTERN.test(pkg)) {
    throw new AdbValidationError(`invalid package name: ${JSON.stringify(pkg)}`);
  }
  return pkg;
}

export function validateUserId(userId: unknown): number {
  if (typeof userId !== 'number' || !Number.isInteger(userId)) {
    throw new AdbValidationError('userId must be an integer');
  }
  if (userId < 0 || userId > 1_000_000) {
    throw new AdbValidationError(`userId out of range: ${userId}`);
  }
  return userId;
}
