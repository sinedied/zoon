import { describe, expect, it } from "vitest";
import { parseListing, planReads } from "../../src/firmware/listing.ts";
import { checkReadName, MAX_NAME } from "../../src/firmware/protocol.ts";

const LISTING = [
  "/yaffs2/",
  "/yaffs2/system/",
  "/yaffs2/system/config.json: 812 ",
  "/yaffs2/os.ldr: 828136 ",
  "/yaffs2/tmp/",
  "/yaffs2/tmp/system.log: 4096 ",
  "/yaffs2/os.crc32: 10 ",
  "/yaffs2/user/samplepacks/1-kick/a very long sample name.aif: 123456 ",
  "/yaffs2/odd: name: 7 ",
  "garbage line",
  "/yaffs2/no-size",
  "",
].join("\n");

describe("parseListing", () => {
  it("separates folders, files with sizes and other lines", () => {
    const l = parseListing(LISTING);
    expect(l.folders).toEqual(["system", "tmp"]);
    expect(l.files).toEqual([
      { name: "system/config.json", size: 812 },
      { name: "os.ldr", size: 828136 },
      { name: "tmp/system.log", size: 4096 },
      { name: "os.crc32", size: 10 },
      { name: "user/samplepacks/1-kick/a very long sample name.aif", size: 123456 },
      { name: "odd: name", size: 7 },
    ]);
    expect(l.unparsed).toEqual(["garbage line", "/yaffs2/no-size"]);
    expect(l.cut).toBe(false);
  });

  it("drops the last line of a listing cut at 32 KB", () => {
    const l = parseListing("/yaffs2/os.ldr: 828136 \n/yaffs2/a.txt: 5 \n/yaffs2/b.t.....");
    expect(l.cut).toBe(true);
    expect(l.files.map((f) => f.name)).toEqual(["os.ldr", "a.txt"]);
    const cutInSize = parseListing("/yaffs2/os.ldr: 828136 \n/yaffs2/a.txt: 12.....\n");
    expect(cutInSize.files.map((f) => f.name)).toEqual(["os.ldr"]);
  });

  it("accepts CRLF and refuses sizes over 32 bits", () => {
    const l = parseListing("/yaffs2/a: 1 \r\n/yaffs2/b: 99999999999 \r\n");
    expect(l.files).toEqual([{ name: "a", size: 1 }]);
    expect(l.unparsed).toHaveLength(1);
  });
});

describe("checkReadName", () => {
  it("accepts short plain names", () => {
    for (const ok of ["os.ldr", "os.crc32", "tmp/system.log", "system/config.json", ".DS_Store", "a b/c-d_e+(1).txt"]) {
      expect(checkReadName(ok), ok).toBeNull();
    }
    expect(checkReadName("a".repeat(MAX_NAME))).toBeNull();
  });

  it("refuses anything that could reach outside /yaffs2/ or overrun the name field", () => {
    const refused: Array<[string, RegExp]> = [
      ["", /empty/],
      ["a".repeat(MAX_NAME + 1), /longer than 48/],
      ["/etc/passwd", /starts with/],
      ["../os.ldr", /\.\./],
      ["a/../b", /\.\./],
      ["a..b", /\.\./],
      ["a//b", /empty path segment/],
      ["dir/", /empty path segment/],
      ["./a", /'\.' path segment/],
      ["a\\b", /character/],
      ["odd: name", /character/],
      ["bad}name", /character/],
      ["100%", /character/],
      ["tab\there", /printable ASCII/],
      ["nul\0", /printable ASCII/],
      ["caf\u00e9", /printable ASCII/],
      ["\u00c0", /printable ASCII/],
      [" lead", /space/],
      ["trail. ", /space/],
      ["dot.", /dot/],
    ];
    for (const [name, why] of refused) expect(checkReadName(name), JSON.stringify(name)).toMatch(why);
  });
});

describe("planReads", () => {
  it("reads os.crc32 and os.ldr first, then the rest in listing order, and reports what it skips", () => {
    const plan = planReads(parseListing(`${LISTING}/yaffs2/tmp/system.log: 4096 \n/yaffs2/huge.bin: 4000000000 \n`));
    expect(plan.reads.map((f) => f.name)).toEqual(["os.crc32", "os.ldr", "system/config.json", "tmp/system.log"]);
    expect(plan.skipped).toEqual([
      { name: "user/samplepacks/1-kick/a very long sample name.aif", reason: "longer than 48 bytes" },
      { name: "odd: name", reason: expect.stringContaining("character") },
      { name: "tmp/system.log", reason: "listed twice" },
      { name: "huge.bin", reason: "larger than 64 MiB" },
    ]);
  });
});
