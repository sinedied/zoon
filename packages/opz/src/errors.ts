/**
 * Typed errors. Every message is written for the person holding the OP-Z: plain words, what went wrong, and whether
 * anything changed on the device (`deviceChange` says the same for code).
 */

export type OpzErrorCode = "timeout" | "conflict" | "verify" | "refused" | "protocol" | "format";

/**
 * What the failed operation left on the OP-Z: `none` (nothing written), `rolled-back` (written, then put back and
 * verified), `partial` (something was written and stays), `unknown` (it could not be checked).
 */
export type DeviceChange = "none" | "rolled-back" | "partial" | "unknown";

export interface OpzErrorOptions {
  deviceChange?: DeviceChange;
  /** Technical lines for a log or a "details" disclosure. */
  details?: string[];
  cause?: unknown;
}

export class OpzError extends Error {
  override name = "OpzError";
  readonly code: OpzErrorCode;
  readonly deviceChange: DeviceChange;
  readonly details: string[];

  constructor(code: OpzErrorCode, message: string, options: OpzErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.deviceChange = options.deviceChange ?? "none";
    this.details = options.details ?? [];
  }
}

/** The OP-Z did not answer in time. */
export class OpzTimeoutError extends OpzError {
  override name = "OpzTimeoutError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("timeout", message, options);
  }
}

/** The OP-Z changed since it was read (on the device, or by another app): nothing was written. */
export class OpzConflictError extends OpzError {
  override name = "OpzConflictError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("conflict", message, options);
  }
}

/** A write did not read back as written. `deviceChange` says whether the previous state was put back. */
export class OpzVerifyError extends OpzError {
  override name = "OpzVerifyError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("verify", message, { deviceChange: "unknown", ...options });
  }
}

/** A safety rule refused the operation before anything was sent. */
export class OpzRefusedError extends OpzError {
  override name = "OpzRefusedError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("refused", message, options);
  }
}

/** The OP-Z sent something this library does not understand. */
export class OpzProtocolError extends OpzError {
  override name = "OpzProtocolError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("protocol", message, { deviceChange: "unknown", ...options });
  }
}

/** A file (settings, project, preset store) is not in the format the OP-Z writes. */
export class OpzFormatError extends OpzError {
  override name = "OpzFormatError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("format", message, options);
  }
}

/** A backup file can't be used (damaged, changed, or not an op-zoo backup). */
export class BackupError extends OpzError {
  override name = "BackupError";
  constructor(message: string, options?: OpzErrorOptions) {
    super("format", message, options);
  }
}

export const NOTHING_CHANGED = "Nothing was changed on your OP-Z.";

const BY_CODE: Record<OpzErrorCode, new (message: string, options?: OpzErrorOptions) => OpzError> = {
  timeout: OpzTimeoutError,
  conflict: OpzConflictError,
  verify: OpzVerifyError,
  refused: OpzRefusedError,
  protocol: OpzProtocolError,
  format: OpzFormatError,
};

/**
 * The same error (same class and code) after something was already written: the message gets `lead` before and
 * `trail` after it and no longer claims that nothing changed; `deviceChange` says what is left.
 */
export function afterWrite(e: unknown, deviceChange: DeviceChange, lead: string, trail = ""): OpzError {
  const base = e instanceof OpzError ? e : null;
  const original = base?.message ?? `Something went wrong: ${(e as Error)?.message ?? String(e)}`;
  const kept = original.replace(` ${NOTHING_CHANGED}`, "").replace(NOTHING_CHANGED, "");
  const message = `${lead} ${kept} ${trail}`.replace(/\s+/g, " ").trim();
  const Ctor = BY_CODE[base?.code ?? "protocol"];
  return new Ctor(message, { deviceChange, details: base?.details ?? [], cause: e });
}
