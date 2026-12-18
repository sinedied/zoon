/**
 * Preferences kept in this browser (localStorage). Reads and writes never throw: a blocked or missing storage falls
 * back to the defaults.
 */

import type { KeyCaps } from "@zoon/core/play/keys.ts";
import type { Way } from "./platform.ts";

const UNLOCKED = "zoon:unlocked";
const DISCLAIMER = "zoon:disclaimer";
/** What an accepted disclaimer stores: raise it when the disclaimer changes, so it shows again. */
const DISCLAIMER_ACCEPTED = "accepted-2";
const BACKUP_PROJECTS = "zoon:backup-projects";
const CONNECT_WAY = "zoon:connect-way";
const KEY_CAPS = "zoon:key-caps";
const COMMUNITY = "zoon:community";
const COMMUNITY_NOTICE = "zoon:community-notice";
/** What an accepted community notice stores: raise it when the notice changes, so it shows again. */
const COMMUNITY_NOTICE_ACCEPTED = "accepted-1";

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

/** The intro was entered in this browser: it is skipped from then on. */
export function loadUnlocked(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(UNLOCKED, storage) === "yes";
}

export function saveUnlocked(storage: KeyValue | undefined = browserStorage()): void {
  save(UNLOCKED, "yes", storage);
}

/** The current disclaimer was accepted in this browser. */
export function loadDisclaimerAccepted(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(DISCLAIMER, storage) === DISCLAIMER_ACCEPTED;
}

export function saveDisclaimerAccepted(storage: KeyValue | undefined = browserStorage()): void {
  save(DISCLAIMER, DISCLAIMER_ACCEPTED, storage);
}

/** Backups also read the ten projects (default: no, they take minutes). */
export function loadBackupProjects(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(BACKUP_PROJECTS, storage) === "on";
}

export function saveBackupProjects(on: boolean, storage: KeyValue | undefined = browserStorage()): void {
  save(BACKUP_PROJECTS, on ? "on" : "off", storage);
}

/** The way the connection sheet showed last (usb or bluetooth), or null before the first choice. */
export function loadConnectWay(storage: KeyValue | undefined = browserStorage()): Way | null {
  const way = load(CONNECT_WAY, storage);
  return way === "usb" || way === "bluetooth" ? way : null;
}

export function saveConnectWay(way: Way, storage: KeyValue | undefined = browserStorage()): void {
  save(CONNECT_WAY, way, storage);
}

/** The computer keys' caps seen in this browser (code → cap, state/keycaps.ts), none at first. */
export function loadKeyCaps(storage: KeyValue | undefined = browserStorage()): KeyCaps {
  try {
    const caps = Object.entries(JSON.parse(load(KEY_CAPS, storage) ?? "{}") as object);
    return Object.fromEntries(caps.filter(([, cap]) => typeof cap === "string" && [...cap].length === 1));
  } catch {
    return {};
  }
}

export function saveKeyCaps(caps: KeyCaps, storage: KeyValue | undefined = browserStorage()): void {
  save(KEY_CAPS, JSON.stringify(caps), storage);
}

/** The community engines are shown (the engines page, the slot picker); default: no. */
export function loadCommunity(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(COMMUNITY, storage) === "on";
}

export function saveCommunity(on: boolean, storage: KeyValue | undefined = browserStorage()): void {
  save(COMMUNITY, on ? "on" : "off", storage);
}

/** The community engines' notice was accepted in this browser: turning them on again asks nothing. */
export function loadCommunityNoticeAccepted(storage: KeyValue | undefined = browserStorage()): boolean {
  return load(COMMUNITY_NOTICE, storage) === COMMUNITY_NOTICE_ACCEPTED;
}

export function saveCommunityNoticeAccepted(storage: KeyValue | undefined = browserStorage()): void {
  save(COMMUNITY_NOTICE, COMMUNITY_NOTICE_ACCEPTED, storage);
}
