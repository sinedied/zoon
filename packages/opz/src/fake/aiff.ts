/** Small OP-1 format AIFF files for the fake OP-Z's samples: 16-bit mono 44.1 kHz, an `APPL` `op-1` JSON chunk. */

import { concat, utf8 } from "../bytes.ts";

function chunk(id: string, body: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  head.set(utf8(id), 0);
  new DataView(head.buffer).setUint32(4, body.length, false);
  return body.length % 2 ? concat(head, body, Uint8Array.of(0)) : concat(head, body);
}

/** A short drum-pack-like AIFF: a decaying tone whose pitch depends on `seed`. */
export function demoAiff(seed: number, frames = 256): Uint8Array {
  const comm = new Uint8Array(18);
  const v = new DataView(comm.buffer);
  v.setUint16(0, 1, false);
  v.setUint32(2, frames, false);
  v.setUint16(6, 16, false);
  comm.set([0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0], 8); // 44100 as an 80-bit float
  const json = utf8(JSON.stringify({ type: "drum", drum_version: 2, name: `demo ${seed}`, start: [0], end: [frames] }));
  const appl = concat(utf8("op-1"), json);
  const ssnd = new Uint8Array(8 + frames * 2);
  const s = new DataView(ssnd.buffer);
  const step = (2 * Math.PI * (110 + (seed % 17) * 20)) / 44100;
  for (let i = 0; i < frames; i++) {
    const amp = 12000 * (1 - i / frames);
    s.setInt16(8 + i * 2, Math.round(amp * Math.sin(i * step)), false);
  }
  const body = concat(utf8("AIFF"), chunk("COMM", comm), chunk("APPL", appl), chunk("SSND", ssnd));
  const form = new Uint8Array(8);
  form.set(utf8("FORM"), 0);
  new DataView(form.buffer).setUint32(4, body.length, false);
  return concat(form, body);
}
