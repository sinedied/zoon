import { describe, expect, it } from "vitest";
import { prettyJson } from "../src/json.ts";

describe("prettyJson", () => {
  it("writes objects one key per line and short scalar arrays on one line", () => {
    const text = prettyJson({ name: "kit", names: ["pitch", "shape"], plug: { id: 1 }, empty: [], none: {} });
    expect(text).toBe(
      '{\n  "name": "kit",\n  "names": ["pitch", "shape"],\n  "plug": {\n    "id": 1\n  },\n  "empty": [],\n  "none": {}\n}\n',
    );
  });

  it("puts each row of a table on its own line and breaks arrays that don't fit", () => {
    expect(
      prettyJson({
        values: [
          [1, 2],
          [3, 4],
        ],
      }),
    ).toBe('{\n  "values": [\n    [1, 2],\n    [3, 4]\n  ]\n}\n');
    const long = Array.from({ length: 40 }, (_, i) => 1000 + i);
    expect(prettyJson({ v: long }, 120).split("\n").length).toBe(45);
  });

  it("drops undefined members as JSON.stringify does", () => {
    expect(JSON.parse(prettyJson({ a: 1, b: undefined }))).toEqual({ a: 1 });
  });
});
