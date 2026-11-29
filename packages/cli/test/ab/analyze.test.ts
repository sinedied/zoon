import { describe, expect, it } from "vitest";
import {
  alignLag,
  attackTime,
  balanceDb,
  bandDiffDb,
  blockRms,
  cents,
  correlation,
  decayT60,
  edcDb,
  envelopeDb,
  fft,
  ifft,
  lfoRate,
  octaveBands,
  onset,
  peak,
  pitchTrack,
  rms,
  spectrumDb,
  thirdOctaveBands,
  toDb,
} from "../../src/ab/analyze.ts";

const RATE = 48000;

const sine = (hz: number, n: number, amp = 1, rate = RATE) =>
  Float64Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / rate));

function noise(n: number, amp = 1, seed = 1): Float64Array {
  let s = seed;
  return Float64Array.from({ length: n }, () => {
    s = (s * 48271) % 2147483647;
    return amp * (2 * (s / 2147483647) - 1);
  });
}

describe("levels", () => {
  it("measures a full-scale sine at −3.01 dBFS RMS and 0 dBFS peak", () => {
    const x = sine(1000, RATE);
    expect(toDb(rms(x))).toBeCloseTo(-3.0103, 3);
    expect(toDb(peak(x))).toBeCloseTo(0, 3);
    expect(toDb(rms(x, 0, 48))).toBeCloseTo(-3.0103, 3);
    expect(toDb(0)).toBe(-120);
    expect(toDb(1e-9, -150)).toBe(-150);
  });

  it("computes block RMS, with a shorter last block", () => {
    const b = blockRms(Float64Array.of(1, -1, 1, -1, 0.5), 2);
    expect(Array.from(b)).toEqual([1, 1, 0.5]);
  });

  it("measures the balance of a right channel 6 dB down", () => {
    const l = sine(440, RATE);
    const r = l.map((v) => v * 10 ** (-6 / 20));
    expect(balanceDb(l, r)).toBeCloseTo(6, 9);
    expect(balanceDb(r, l, 1000, 2000)).toBeCloseTo(-6, 9);
  });

  it("measures stereo correlation", () => {
    const a = noise(10000);
    expect(
      correlation(
        a,
        a.map((v) => v * 0.3),
      ),
    ).toBeCloseTo(1, 12);
    expect(
      correlation(
        a,
        a.map((v) => -v),
      ),
    ).toBeCloseTo(-1, 12);
    expect(Math.abs(correlation(a, noise(10000, 1, 99)))).toBeLessThan(0.05);
    expect(correlation(a, new Float64Array(10000))).toBeNaN();
  });
});

describe("spectra", () => {
  it("fft and ifft agree with a direct DFT", () => {
    const x = noise(16, 1, 5);
    const re = x.slice();
    const im = new Float64Array(16);
    fft(re, im);
    for (const k of [0, 1, 5, 8, 15]) {
      let sr = 0;
      let si = 0;
      x.forEach((v, n) => {
        sr += v * Math.cos((2 * Math.PI * k * n) / 16);
        si -= v * Math.sin((2 * Math.PI * k * n) / 16);
      });
      expect(re[k]).toBeCloseTo(sr, 10);
      expect(im[k]).toBeCloseTo(si, 10);
    }
    ifft(re, im);
    for (const [i, v] of re.entries()) expect(v).toBeCloseTo(x[i], 12);
    expect(() => fft(new Float64Array(12), new Float64Array(12))).toThrow(/power of two/);
  });

  it("reads a full-scale sine on a bin at 0 dB, in the right bin", () => {
    const size = 8192;
    const hz = (100 * RATE) / size;
    const s = spectrumDb(sine(hz, RATE * 2), RATE, size);
    expect(s.hz).toHaveLength(size / 2 + 1);
    let best = 0;
    for (let k = 1; k < s.db.length; k++) if (s.db[k] > s.db[best]) best = k;
    expect(best).toBe(100);
    expect(s.hz[best]).toBeCloseTo(hz, 9);
    expect(s.db[best]).toBeCloseTo(0, 4);
    expect(s.db[200]).toBeLessThan(-100);
    const short = spectrumDb(sine(hz, 4000, 0.5), RATE, size);
    expect(short.db[100]).toBeGreaterThan(-6 - 1.5);
    expect(short.db[100]).toBeLessThan(-6 + 0.1);
  });

  it("puts a 1 kHz sine in the 1 kHz octave band at its RMS level", () => {
    const bands = octaveBands(sine(1000, RATE * 2, 0.5), RATE);
    expect(bands.map((b) => b.hz)).toEqual([31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]);
    const k = bands.findIndex((b) => b.hz === 1000);
    expect(bands[k].db).toBeCloseTo(-9.03, 1);
    for (const [i, b] of bands.entries()) if (i !== k) expect(b.db).toBeLessThan(bands[k].db - 80);
  });

  it("third-octave bands of white noise add up to its power and are flat per hertz", () => {
    const x = noise(RATE * 4, 0.5);
    const bands = thirdOctaveBands(x, RATE);
    expect(bands).toHaveLength(30);
    expect(bands[0].hz).toBe(25);
    expect(bands[29].hz).toBe(20000);
    const total = bands.reduce((sum, b) => sum + 10 ** (b.db / 10), 0);
    expect(10 * Math.log10(total)).toBeCloseTo(toDb(rms(x)), 0);
    const k = bands.findIndex((b) => b.hz === 1000);
    expect(bands[k + 3].db - bands[k].db).toBeCloseTo(3.01, 0);
    expect(thirdOctaveBands(x, 8000).at(-1)!.db).toBeNaN();
  });

  it("subtracts band lists with the same centres", () => {
    const a = [
      { hz: 63, db: -10 },
      { hz: 125, db: -12 },
    ];
    const b = [
      { hz: 63, db: -11 },
      { hz: 125, db: -10 },
    ];
    expect(bandDiffDb(a, b)).toEqual([
      { hz: 63, db: 1 },
      { hz: 125, db: -2 },
    ]);
    expect(() => bandDiffDb(a, b.slice(1))).toThrow(/centres/);
  });
});

describe("pitch", () => {
  it("tracks a 220 Hz saw within 1 cent and marks silence unvoiced", () => {
    const n = RATE;
    const saw = new Float64Array(2 * n);
    for (let h = 1; h * 220 < RATE / 2; h++) {
      for (let i = 0; i < n; i++) saw[i] += (0.5 / h) * Math.sin((2 * Math.PI * h * 220 * i) / RATE);
    }
    const track = pitchTrack(saw, RATE);
    const voiced = track.filter((f) => f.t < 0.9);
    expect(voiced.length).toBeGreaterThan(50);
    for (const f of voiced) {
      expect(Math.abs(cents(f.hz, 220))).toBeLessThan(0.2);
      expect(f.clarity).toBeGreaterThan(0.85);
    }
    const silent = track.filter((f) => f.t > 1.1);
    expect(silent.length).toBeGreaterThan(10);
    for (const f of silent) expect(f.hz).toBeNaN();
  });

  it.each([41.2, 1760, 1975.5])("tracks a %f Hz sine within 0.2 cent", (hz) => {
    const track = pitchTrack(sine(hz, RATE, 0.3), RATE);
    expect(track.length).toBeGreaterThan(80);
    for (const f of track) expect(Math.abs(cents(f.hz, hz))).toBeLessThan(0.2);
  });

  it("ignores noise", () => {
    const voiced = pitchTrack(noise(RATE), RATE).filter((f) => !Number.isNaN(f.hz));
    expect(voiced.length).toBeLessThan(5);
  });

  it("converts frequency ratios to cents", () => {
    expect(cents(440 * 2 ** (1 / 12), 440)).toBeCloseTo(100, 9);
    expect(cents(220, 440)).toBeCloseTo(-1200, 9);
  });
});

describe("timing", () => {
  it("finds the onset of a burst", () => {
    const x = new Float64Array(RATE);
    x.set(noise(10000, 0.1), 10000);
    const at = onset(x);
    expect(at).toBeGreaterThan(10000 - 64);
    expect(at).toBeLessThanOrEqual(10000);
    expect(onset(new Float64Array(1000))).toBe(-1);
  });

  it.each([-1234, 0, 777])("aligns noise shifted by %i samples", (shift) => {
    const a = noise(RATE, 0.5, 3);
    const b = new Float64Array(RATE);
    for (let i = 0; i < b.length; i++) {
      const j = i - shift;
      if (j >= 0 && j < a.length) b[j] = a[i];
    }
    const r = alignLag(a, b, 2000);
    expect(r.lag).toBe(shift);
    expect(r.corr).toBeGreaterThan(0.999);
  });

  it("aligns a delayed copy across several correlation blocks, with gain and added noise", () => {
    const a = noise(RATE * 3, 0.5, 8);
    const b = new Float64Array(a.length + 5000);
    const extra = noise(b.length, 0.05, 21);
    for (let i = 0; i < b.length; i++) b[i] = (i >= 4321 && i - 4321 < a.length ? 0.7 * a[i - 4321] : 0) + extra[i];
    const r = alignLag(a, b, 6000);
    expect(r.lag).toBe(-4321);
    expect(r.corr).toBeGreaterThan(0.98);
  });

  it("builds an RMS envelope in dB with block start times", () => {
    const env = envelopeDb(Float64Array.of(0, 0, 1, -1), 1000, 2);
    expect(Array.from(env.t)).toEqual([0, 0.002]);
    expect(Array.from(env.db)).toEqual([-120, 0]);
  });

  it("measures the attack of a linear ramp", () => {
    const ramp = 0.2;
    const x = Float64Array.from({ length: RATE }, (_, i) => Math.min(1, i / (ramp * RATE)));
    const block = 64;
    const env = envelopeDb(x, RATE, block);
    const t = attackTime(env.db, block / RATE, 0);
    expect(Math.abs(t - ramp * 10 ** (-0.1 / 20))).toBeLessThan(block / RATE);
    expect(attackTime(Float64Array.of(-60, -40, -20, 0, 0), 0.01, 1, -10)).toBeCloseTo(0.015, 12);
  });
});

describe("decay", () => {
  const decaying = (t60: number, seconds: number, floor = 0) => {
    const n = Math.round(seconds * RATE);
    const hiss = noise(n, floor, 17);
    return Float64Array.from(
      { length: n },
      (_, i) => Math.sin((2 * Math.PI * 440 * i) / RATE) * 10 ** ((-3 * i) / RATE / t60) + hiss[i],
    );
  };

  it("measures T60 = 1.5 s within 2 %", () => {
    const r = decayT60(decaying(1.5, 3), RATE, 0);
    expect(r.fit).toEqual([-5, -25]);
    expect(Math.abs(r.t60 / 1.5 - 1)).toBeLessThan(0.02);
  });

  it("measures T60 over a noise floor, starting later in the signal", () => {
    const x = new Float64Array(RATE * 4);
    x.set(decaying(0.8, 3.5, 10 ** (-60 / 20)), RATE / 2);
    const r = decayT60(x, RATE, RATE / 2);
    expect(r.fit).toEqual([-5, -25]);
    expect(Math.abs(r.t60 / 0.8 - 1)).toBeLessThan(0.03);
  });

  it("falls back to −5..−15 dB over a high noise floor", () => {
    const r = decayT60(decaying(1, 3, 10 ** (-30 / 20)), RATE, 0);
    expect(r.fit).toEqual([-5, -15]);
    expect(Math.abs(r.t60 / 1 - 1)).toBeLessThan(0.1);
    expect(decayT60(noise(RATE), RATE, 0).t60).toBeNaN();
  });

  it("returns the energy decay curve for plotting", () => {
    const x = new Float64Array(RATE * 3);
    x.set(decaying(1.5, 2), RATE);
    const edc = edcDb(x, RATE, RATE);
    expect(edc.length).toBeGreaterThan(RATE * 1.5);
    expect(edc.length).toBeLessThanOrEqual(RATE * 2);
    expect(edc[0]).toBeCloseTo(0, 9);
    expect(edc[RATE / 2]).toBeCloseTo(-20, 0);
    expect(edc[RATE]).toBeCloseTo(-40, 0);
  });
});

describe("modulation", () => {
  it("measures a 5.4 Hz amplitude modulation within 0.5 %", () => {
    const x = Float64Array.from(
      { length: RATE * 3 },
      (_, i) => (1 + 0.5 * Math.sin((2 * Math.PI * 5.4 * i) / RATE)) * 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE),
    );
    const block = 480;
    const rate = lfoRate(blockRms(x, block), RATE / block);
    expect(Math.abs(rate / 5.4 - 1)).toBeLessThan(0.005);
  });

  it("measures vibrato from a pitch track with unvoiced gaps, despite a drift", () => {
    const fps = 100;
    const track = Float64Array.from(
      { length: 400 },
      (_, i) => 220 + 0.01 * i + 3 * Math.sin((2 * Math.PI * 6.2 * i) / fps),
    );
    track.fill(Number.NaN, 120, 130);
    expect(Math.abs(lfoRate(track, fps) / 6.2 - 1)).toBeLessThan(0.005);
    expect(lfoRate(new Float64Array(100).fill(1), fps)).toBeNaN();
  });
});
