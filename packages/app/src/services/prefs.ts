/**
 * Preferences kept in this browser (localStorage). Reads and writes never throw: a blocked or missing storage falls
 * back to the defaults.
 */

const SAFETY_BACKUP = "op-zoo:safety-backup";

type KeyValue = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): KeyValue | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/** Whether a safety backup runs before every change to the OP-Z (default: yes). */
export function loadSafetyBackup(storage: KeyValue | undefined = browserStorage()): boolean {
  try {
    return storage?.getItem(SAFETY_BACKUP) !== "off";
  } catch {
    return true;
  }
}

export function saveSafetyBackup(on: boolean, storage: KeyValue | undefined = browserStorage()): void {
  try {
    storage?.setItem(SAFETY_BACKUP, on ? "on" : "off");
  } catch {
    // not remembered: the choice still holds until the page closes
  }
}
