import { describe, expect, it } from "vitest";
import { workletError } from "../src/audio/errors.ts";

/** (module (func (export "f") unreachable)) */
const TRAP = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 5, 1, 3, 0, 0, 11,
]);
/** (module (func $f (export "f") call $f)): recursion without end */
const RECURSE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 6, 1, 4, 0, 16, 0, 11,
]);

const thrown = (f: () => void): unknown => {
  try {
    f();
  } catch (e) {
    return e;
  }
  return undefined;
};

describe("an exception in the worklet", () => {
  it("is the engine crashing when WebAssembly trapped", () => {
    const f = new WebAssembly.Instance(new WebAssembly.Module(TRAP)).exports.f as () => void;
    expect(workletError(thrown(f))).toEqual({
      kind: "engine",
      message: expect.stringMatching(/^RuntimeError: .*unreachable/),
    });
    expect(workletError(new WebAssembly.RuntimeError("memory access out of bounds")).kind).toBe("engine");
  });

  it("is the engine crashing when its recursion overflows the call stack", () => {
    const f = new WebAssembly.Instance(new WebAssembly.Module(RECURSE)).exports.f as () => void;
    const e = thrown(f);
    expect(e).toBeInstanceOf(RangeError);
    expect(workletError(e)).toEqual({ kind: "engine", message: expect.stringMatching(/^RangeError: .*call stack/) });
  });

  it("is the bench's own error otherwise", () => {
    expect(workletError(new TypeError("Buffer is already detached"))).toEqual({
      kind: "bench",
      message: "TypeError: Buffer is already detached",
    });
    expect(workletError(new RangeError("offset is out of bounds")).kind).toBe("bench");
    expect(workletError("odd")).toEqual({ kind: "bench", message: "odd" });
  });
});
