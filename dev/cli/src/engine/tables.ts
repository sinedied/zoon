/**
 * The host tables for the device bench (dev/sim/device/driver.c): the OS's five shared tables in their device formats
 * and the ADSR rate curves, from the same formulas as dev/sim/src/callbacks.c (Math instead of the sim's libm-free
 * maths: within an LSB, which the bench does not need to match).
 */

const FS = 44100;
const q31 = (x: number) => {
  const v = Math.round(x * 2147483648);
  return Math.max(-2147483648, Math.min(2147483647, v));
};

const RF_FREQS = [
  25, 31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000,
  5000, 6300, 8000, 10000, 12500, 16000, 20000,
];
const RF_Q_LP = [0.2, 0.4, 0.6, 0.8, 1.0, 4.0, 8.0, 16.0, 16.0];
const RF_Q_HP = [0.2, 0.4, 0.6, 0.8, 1.0, 2.0, 3.0, 4.0, 4.0];

function rfColumn(col: number, row: number): number[] {
  if (col >= 30 && col <= 34) return [1, 0, 0, 0, 0];
  const lp = col < 30;
  const f = RF_FREQS[lp ? col : col - 35]!;
  const q = (lp ? RF_Q_LP : RF_Q_HP)[row]!;
  const w = (2 * Math.PI * f) / FS;
  const cw = Math.cos(w);
  const al = Math.sin(w) / (2 * q);
  const a0 = 1 + al;
  const b0 = lp ? (1 - cw) / 2 : (1 + cw) / 2;
  return [b0 / a0, (lp ? 1 - cw : -(1 + cw)) / 2 / a0, b0 / a0, -cw / a0, (1 - al) / a0];
}

export interface HostTables {
  attackStep: number[];
  decayCoef: number[];
  klp: number[];
  sine: number[];
  sine16: number[];
  rf: number[][];
  release: number[];
}

export function hostTables(): HostTables {
  const attackStep: number[] = [];
  const decayCoef: number[] = [];
  for (let i = 0; i < 128; i++) {
    const step = i === 0 ? 0.052614294 : 2 ** (-7.444 - (16 * i) / 127);
    attackStep.push(Math.trunc(step * 2147483648));
    const tau = i === 0 ? 33.6 : 250 * i + 11.5 * 2 ** (0.115 * i);
    const c = Math.exp(-1 / tau);
    decayCoef.push(c >= 1 ? 0x7fffffff : Math.trunc(c * 2147483648));
  }
  const g2 = Math.SQRT1_2;
  const klp = Array.from({ length: 129 }, (_, i) => {
    const w = (2 * Math.PI * 10 * 2000 ** (i / 128)) / FS;
    const a = (1 - g2 * Math.cos(w)) / (1 - g2);
    return q31(1 - (a - Math.sqrt(a * a - 1)));
  });
  const sine = Array.from({ length: 8193 }, (_, i) => Math.round(0x7fff0000 * Math.sin((2 * Math.PI * i) / 8192)));
  const sine16 = Array.from({ length: 256 }, (_, k) =>
    Math.max(-32768, Math.min(32767, Math.round(32768 * Math.sin((2 * Math.PI * k) / 256)))),
  );
  const rf = [0, 1, 2, 3, 4].map(() => new Array<number>(9 * 65).fill(0));
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 65; col++) {
      const c = rfColumn(col, row);
      for (let k = 0; k < 5; k++) rf[k]![row * 65 + col] = q31(c[k]!);
    }
  }
  const release = Array.from({ length: 128 }, (_, i) => {
    const tau = i === 0 ? 33.64711 : 0.9581 + 248.8227 * i + 11.72398 * Math.exp(0.079528 * i);
    return q31(Math.exp(-1 / tau));
  });
  return { attackStep, decayCoef, klp, sine, sine16, rf, release };
}

export function cArray(type: string, name: string, values: readonly (number | string)[], perLine = 12): string {
  const rows: string[] = [];
  for (let i = 0; i < values.length; i += perLine) rows.push(values.slice(i, i + perLine).join(", "));
  return `static const ${type} ${name}[${values.length}] = {\n    ${rows.join(",\n    ")}\n};\n`;
}

/** C source of the tables, as bench.h declares them. */
export function tablesSource(t = hostTables()): string {
  const i32 = (v: number) => (v === -2147483648 ? "INT32_MIN" : String(v));
  return [
    cArray("int32_t", "bench_attack_step", t.attackStep),
    cArray("int32_t", "bench_decay_coef", t.decayCoef),
    cArray("fract32", "bench_klp", t.klp.map(i32)),
    cArray("fract32", "bench_sine", t.sine.map(i32)),
    cArray("int16_t", "bench_sine16", t.sine16),
    ...t.rf.map((r, k) => cArray("fract32", `bench_rf${k}`, r.map(i32))),
    cArray("fract32", "bench_release", t.release.map(i32)),
  ].join("\n");
}
