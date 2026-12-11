/**
 * The OS's own serial port (debug mode, its live log) has the same USB ids as the update console, and only the OS
 * has MIDI ports: a port picked while an OP-Z MIDI port is present is refused before any frame is sent, as the dev
 * CLI does. Checked when this site may already use MIDI (the app asked), without a new permission prompt.
 */

async function midiGranted(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "midi" as PermissionName });
    return status.state === "granted";
  } catch {
    return false;
  }
}

/** True when an OP-Z is running its OS (its MIDI ports are present). */
export async function opzOsRunning(): Promise<boolean> {
  if (typeof navigator.requestMIDIAccess !== "function" || !(await midiGranted())) return false;
  try {
    const midi = await navigator.requestMIDIAccess();
    const names = [...midi.inputs.values(), ...midi.outputs.values()].map((p) => p.name ?? "");
    return names.some((n) => n.toLowerCase().includes("op-z"));
  } catch {
    return false;
  }
}
