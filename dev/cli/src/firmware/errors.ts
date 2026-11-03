/** An expected failure: printed as one line, exit code 1. Messages never carry key material or user-typed values. */
export class FirmwareError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FirmwareError";
  }
}

/** A frame or payload the update-mode console must never receive. */
export class RefusedError extends FirmwareError {
  constructor(message: string) {
    super(message.startsWith("REFUSED") ? message : `REFUSED: ${message}`);
    this.name = "RefusedError";
  }
}

/** Bad command-line arguments: exit code 2 with the usage text. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/** The error code of a Node fs error (`ENOENT`, …), without its message: fs messages repeat the path. */
export function fsCode(e: unknown): string {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" ? code : "unreadable";
}
