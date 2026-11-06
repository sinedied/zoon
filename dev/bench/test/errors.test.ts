import { describe, expect, it } from "vitest";
import { workletError } from "../src/audio/errors.ts";

/** (module (func (export "f") unreachable)) */
const TRAP = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 5, 1, 3, 0, 0, 11,
]);

describe("an exception in the worklet", () => {
  it("is the engine crashing only when WebAssembly trapped", () => {
    const f = new WebAssembly.Instance(new WebAssembly.Module(TRAP)).exports.f as () => void;
    let trap: unknown;
    try {
      f();
    } catch (e) {
      trap = e;
    }
    expect(workletError(trap)).toEqual({
      kind: "engine",
      message: expect.stringMatching(/^RuntimeError: .*unreachable/),
    });
    expect(workletError(new WebAssembly.RuntimeError("memory access out of bounds")).kind).toBe("engine");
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
