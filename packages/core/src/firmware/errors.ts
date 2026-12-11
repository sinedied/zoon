/** An expected failure of a firmware tool: shown as one line. Messages never carry key material or typed values. */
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
