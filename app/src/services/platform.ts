/** What this browser can do with an OP-Z. Drives what the app offers and how it explains the rest. */

export type OsFamily = "ios" | "android" | "desktop";

export interface Capabilities {
  /** Web MIDI with SysEx: quick backups, restores and installs over USB. */
  midi: boolean;
  /** File System Access directory picker: read and write the content-mode disk (full backups). */
  disk: boolean;
  /** Web Share with files: send a backup zip to Files, Drive, mail… */
  shareFiles: boolean;
  /** Can ask the browser not to evict stored backups. */
  persist: boolean;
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
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  let shareFiles = false;
  try {
    shareFiles =
      typeof nav.canShare === "function" &&
      nav.canShare({ files: [new File([new Uint8Array(1)], "probe.zip", { type: "application/zip" })] });
  } catch {
    shareFiles = false;
  }
  return {
    midi: typeof nav.requestMIDIAccess === "function",
    disk: typeof (globalThis as { showDirectoryPicker?: unknown }).showDirectoryPicker === "function",
    shareFiles,
    persist: typeof navigator.storage?.persist === "function",
    standalone: globalThis.matchMedia?.("(display-mode: standalone)").matches ?? false,
    secure: globalThis.isSecureContext ?? false,
    os: detectOs(),
  };
}

/** One plain sentence on what this browser can't do, or null when everything works. */
export function capabilityNote(c: Capabilities): string | null {
  if (!c.midi && c.os === "ios") {
    return "Safari can't talk to MIDI devices. Open op-zoo in a Web MIDI browser app (for example “Web MIDI Browser”) to back up and restore; here you can still keep, share and inspect backups.";
  }
  if (!c.midi) {
    return "This browser has no Web MIDI, so it can't reach the OP-Z. Use Chrome or Edge (desktop or Android) to back up and restore; you can still keep, share and inspect backups here.";
  }
  if (!c.secure) return "Web MIDI needs a secure page (https or localhost).";
  return null;
}
