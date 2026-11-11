import { describe, expect, it } from "vitest";
import {
  docKeyTable,
  type EngineManifest,
  engineGroup,
  isEngineStatus,
  parseEngineStatus,
  setEngineStatus,
} from "../../src/engine/index.ts";

const README = `# Engines

## Status

| Engine | Kind | Status | CPU |
|---|---|---|---|
| \`supasaw\` | synth | experimental | 121 per voice |
| \`gater\` | tape fx | in development | |

## Next
`;

describe("the status table", () => {
  it("reads every row", () => {
    expect(parseEngineStatus(README)).toEqual([
      { engine: "supasaw", kind: "synth", status: "experimental", cpu: "121 per voice" },
      { engine: "gater", kind: "tape fx", status: "in development", cpu: "" },
    ]);
    expect(parseEngineStatus("# nothing")).toEqual([]);
  });

  it("updates a row in place and appends a new one", () => {
    const released = setEngineStatus(README, { engine: "gater", status: "released", cpu: "172" });
    expect(released).toContain("| `gater` | tape fx | released | 172 |");
    expect(released).toContain("| `supasaw` | synth | experimental | 121 per voice |");
    const added = setEngineStatus(README, { engine: "fuzz", kind: "fx" });
    expect(added).toContain("| `gater` | tape fx | in development | |\n| `fuzz` | fx | in development | |\n\n## Next");
    expect(parseEngineStatus(added)).toHaveLength(3);
    expect(() => setEngineStatus("# nothing", { engine: "fuzz" })).toThrow(/no status table/);
  });

  it("knows the three states", () => {
    expect(isEngineStatus("experimental")).toBe(true);
    expect(isEngineStatus("scaffolded")).toBe(false);
  });
});

describe("engine docs helpers", () => {
  const m = (over: Partial<EngineManifest>, trackmask = 0xf0) =>
    ({ kind: "synth", plug: { trackmask }, ...over }) as EngineManifest;

  it("groups effects for the tape track alone as tape fx", () => {
    expect(engineGroup(m({}))).toBe("synth");
    expect(engineGroup(m({ kind: "drum" }, 0xf))).toBe("drum");
    expect(engineGroup(m({ kind: "fx" }, 0x300))).toBe("fx");
    expect(engineGroup(m({ kind: "fx", tape: true }, 0x400))).toBe("tape fx");
    expect(engineGroup(m({ kind: "fx", tape: true }, 0x700))).toBe("fx");
  });

  it("finds the key table", () => {
    const kit = { name: "kit", follow: "key" as const, rows: [], columns: [], values: [] };
    const zones = { name: "zones", rows: [], columns: [], values: [] };
    expect(docKeyTable({ tables: [zones, kit] })).toBe(kit);
    expect(docKeyTable({ tables: [zones, kit], doc: { keys: "zones" } as EngineManifest["doc"] })).toBe(zones);
    expect(docKeyTable({ tables: [kit], doc: { keys: false } as EngineManifest["doc"] })).toBeNull();
    expect(docKeyTable({})).toBeNull();
  });
});
