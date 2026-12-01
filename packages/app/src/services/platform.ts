/** What this browser can do with an OP-Z. Drives what the app offers and how it explains the rest. */

export type OsFamily = "ios" | "android" | "desktop";

export interface Capabilities {
  /** Web MIDI with SysEx: quick backups, restores and installs over USB. */
  midi: boolean;
  /** Web Bluetooth: the same over Bluetooth MIDI. */
  bluetooth: boolean;
  /** Running as an installed app. */
  standalone: boolean;
  secure: boolean;
  os: OsFamily;
}

/** How zoon reaches an OP-Z. */
export type Way = "usb" | "bluetooth";

export function detectOs(
  ua = navigator.userAgent,
  platform = navigator.platform,
  touchPoints = navigator.maxTouchPoints,
): OsFamily {
  if (/iPhone|iPad|iPod/.test(ua) || (platform === "MacIntel" && touchPoints > 1)) return "ios";
  if (/Android/.test(ua)) return "android";
  return "desktop";
}

export function detectCapabilities(): Capabilities {
  return {
    midi: typeof navigator.requestMIDIAccess === "function",
    bluetooth: typeof navigator.bluetooth?.requestDevice === "function",
    standalone: globalThis.matchMedia?.("(display-mode: standalone)").matches ?? false,
    secure: globalThis.isSecureContext ?? false,
    os: detectOs(),
  };
}

/** One plain sentence on why this browser can't reach the OP-Z that way, or null when it can. */
export function capabilityNote(c: Capabilities, way: Way): string | null {
  if (way === "bluetooth") {
    if (!c.bluetooth && c.os === "ios") return "Safari has no Web Bluetooth. Open zoon in the Bluefy browser app.";
    if (!c.bluetooth) return "This browser has no Web Bluetooth. Use Chrome or Edge (desktop or Android).";
    if (!c.secure) return "Web Bluetooth needs a secure page (https or localhost).";
    return null;
  }
  if (!c.midi && c.os === "ios") {
    return "Safari has no Web MIDI, so it can't reach the OP-Z over USB. Open zoon in a Web MIDI browser app.";
  }
  if (!c.midi) {
    return "This browser has no Web MIDI, so it can't reach the OP-Z over USB. Use Chrome or Edge (desktop or Android).";
  }
  if (!c.secure) return "Web MIDI needs a secure page (https or localhost).";
  return null;
}

/**
 * The way the connection sheet opens on: the one chosen last if this browser can use it, else Bluetooth (no cable),
 * else USB if this browser can only use that.
 */
export function preferredWay(c: Capabilities, last: Way | null): Way {
  const works = (way: Way) => capabilityNote(c, way) === null;
  if (last && works(last)) return last;
  if (works("bluetooth")) return "bluetooth";
  if (works("usb")) return "usb";
  return last ?? "bluetooth";
}
