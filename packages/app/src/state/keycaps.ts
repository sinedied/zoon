/**
 * What the computer keyboard's keys print, for the player's and the lab's hints. The keys play by position on any
 * layout; only their names change. Chrome and Edge read the layout (Keyboard Map API); other browsers learn it from
 * the keys pressed, remembered in this browser.
 */

import { type KeyboardMapApi, type KeyCaps, keyCaps, learnKey, readLayoutMap } from "@zoon/core/play/keys.ts";
import { loadKeyCaps, saveKeyCaps } from "../services/prefs.ts";
import { Store } from "./store.ts";

export class Keycaps {
  #seen: KeyCaps;
  #read = false;
  readonly store: Store<{ caps: KeyCaps }>;

  constructor(seen: KeyCaps = loadKeyCaps()) {
    this.#seen = seen;
    this.store = new Store({ caps: keyCaps(seen) });
  }

  /** Read the layout, once (Chrome, Edge). */
  async read(keyboard = (globalThis.navigator as { keyboard?: KeyboardMapApi } | undefined)?.keyboard): Promise<void> {
    if (this.#read) return;
    this.#read = true;
    const caps = await readLayoutMap(keyboard);
    if (caps) this.#set(caps);
  }

  /** A key pressed without shift or Caps Lock (they change what it types): its code and KeyboardEvent.key. */
  learn(code: string, key: string): void {
    const seen = learnKey(this.#seen, code, key);
    if (!seen) return;
    this.#set(seen);
    saveKeyCaps(seen);
  }

  #set(seen: KeyCaps): void {
    this.#seen = seen;
    this.store.set({ caps: keyCaps(seen) });
  }
}

export const keycaps = new Keycaps();
