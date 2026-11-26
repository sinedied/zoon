/**
 * Preferences kept in this browser (localStorage). Reads and writes never throw: a blocked or missing storage falls
 * back to the defaults.
 */

const UNLOCKED = "zoon:unlocked";
const DISCLAIMER = "zoon:disclaimer";
const BACKUP_PROJECTS = "zoon:backup-projects";

/** The code that opens the beta, typed on the intro. */
export const UNLOCK_CODE = "zoonbeta";

type KeyValue = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): KeyValue | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function load(key: string, storage: KeyValue | undefined): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function save(key: string, value: string, storage: KeyValue | undefined): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // not remembered: the choice still holds until the page closes
  }
}

/** The beta code was typed in this browser. */
export function loadUnlocked(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(UNLOCKED, storage) === "yes";
}

export function saveUnlocked(storage: KeyValue | undefined = browserStorage()): void {
  save(UNLOCKED, "yes", storage);
}

/** The disclaimer was accepted in this browser. */
export function loadDisclaimerAccepted(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(DISCLAIMER, storage) === "accepted";
}

export function saveDisclaimerAccepted(storage: KeyValue | undefined = browserStorage()): void {
  save(DISCLAIMER, "accepted", storage);
}

/** Backups also read the ten projects (default: no, they take minutes). */
export function loadBackupProjects(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(BACKUP_PROJECTS, storage) === "on";
}

export function saveBackupProjects(on: boolean, storage: KeyValue | undefined = browserStorage()): void {
  save(BACKUP_PROJECTS, on ? "on" : "off", storage);
}
