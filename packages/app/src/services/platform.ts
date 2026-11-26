/** What this browser can do with an OP-Z. Drives what the app offers and how it explains the rest. */

export type OsFamily = "ios" | "android" | "desktop";

export interface Capabilities {
  /** Web MIDI with SysEx: quick backups, restores and installs over USB. */
  midi: boolean;
  /** Running as an installed app. */
  standalone: boolean;
  secure: boolean;
  os: OsFamily;
}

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
    standalone: globalThis.matchMedia?.("(display-mode: standalone)").matches ?? false,
    secure: globalThis.isSecureContext ?? false,
    os: detectOs(),
  };
}

/** One plain sentence on what this browser can't do, or null when everything works. */
export function capabilityNote(c: Capabilities): string | null {
  if (!c.midi && c.os === "ios") {
    return "Safari can't talk to MIDI devices. Open zoon in a Web MIDI browser app (for example “Web MIDI Browser”) to back up and restore; here you can still keep and download backups.";
  }
  if (!c.midi) {
    return "This browser has no Web MIDI, so it can't reach the OP-Z. Use Chrome or Edge (desktop or Android) to back up and restore; you can still keep and download backups here.";
  }
  if (!c.secure) return "Web MIDI needs a secure page (https or localhost).";
  return null;
}
