export { FirmwareError, RefusedError } from "@zoon/core/firmware/errors.ts";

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
