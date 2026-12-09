import { describe, expect, it } from "vitest";
import { effectiveLoop, sortLoops } from "../src/model/loops.ts";

describe("the loops folder", () => {
  it("plays the pick while the folder has it, else its first file, else the groove", () => {
    const loops = sortLoops(["b.wav", "notes.txt", "a 10.aiff", "a 9.wav"]);
    expect(loops).toEqual(["a 9.wav", "a 10.aiff", "b.wav"]);
    expect(effectiveLoop(null, loops)).toBe("a 9.wav");
    expect(effectiveLoop("b.wav", loops)).toBe("b.wav");
    expect(effectiveLoop("gone.wav", loops)).toBe("a 9.wav");
    expect(effectiveLoop("groove", loops)).toBeNull();
    expect(effectiveLoop(null, [])).toBeNull();
    expect(effectiveLoop("b.wav", [])).toBeNull();
  });
});
