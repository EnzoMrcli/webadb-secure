/**
 * Typed error hierarchy. Every failure inside the ADB stack throws one of these
 * so callers (and the UI) can branch on intent instead of parsing strings.
 */

export class AdbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdbError';
  }
}

export class AdbProtocolError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbProtocolError';
  }
}

export class AdbTransportError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbTransportError';
  }
}

export class AdbAuthError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbAuthError';
  }
}

export class AdbConnectionError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbConnectionError';
  }
}

export class AdbStreamError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbStreamError';
  }
}

export class AdbTimeoutError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbTimeoutError';
  }
}

export class AdbValidationError extends AdbError {
  constructor(message: string) {
    super(message);
    this.name = 'AdbValidationError';
  }
}
