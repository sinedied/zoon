import { lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { engineSource, linkSource, syncSource } from "../../src/engine/sources.ts";

const linkInternal = (root: string) => linkSource("internal", root);

import { run } from "../../src/engine/util.ts";
import { removeScratch, scratchDir } from "./helpers.ts";

let root = "";
const exclude = () => readFileSync(join(root, ".git/info/exclude"), "utf8");
const engine = (name: string) => {
  mkdirSync(join(root, "internal/engines", name), { recursive: true });
  writeFileSync(join(root, "internal/engines", name, "plug.json"), "{}");
};

beforeEach(() => {
  root = scratchDir("internal");
  run("git", ["init", "--quiet", root]);
  writeFileSync(join(root, ".gitignore"), "/internal/\n");
  mkdirSync(join(root, "engines/supasaw"), { recursive: true });
  engine("aaa");
  engine("bbb");
  mkdirSync(join(root, "internal/engines/notes"));
  writeFileSync(join(root, "internal/TODO.md"), "- [ ] x\n");
});
afterEach(() => removeScratch(root));

describe("opz internal", () => {
  it("links internal/'s engines and TODO.md, relative, and lists only the links in info/exclude", () => {
    const r = linkInternal(root);
    expect(r.linked.map((f) => f.slice(root.length + 1))).toEqual(["engines/aaa", "engines/bbb", "TODO.md"]);
    expect(readlinkSync(join(root, "engines/aaa"))).toBe(join("..", "internal", "engines", "aaa"));
    expect(readlinkSync(join(root, "TODO.md"))).toBe(join("internal", "TODO.md"));
    expect(exclude()).toMatch(/\n\/engines\/aaa\n\/engines\/bbb\n\/TODO\.md\n/);
    const status = run("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root }).stdout;
    expect(status).toBe("?? .gitignore\n");
  });

  it("is idempotent, removes the links whose engine is gone and keeps the rest of info/exclude", () => {
    writeFileSync(join(root, ".git/info/exclude"), "*.local\n");
    linkInternal(root);
    const once = exclude();
    expect(linkInternal(root).linked).toHaveLength(3);
    expect(exclude()).toBe(once);
    rmSync(join(root, "internal/engines/bbb"), { recursive: true });
    const r = linkInternal(root);
    expect(r.removed).toEqual([join(root, "engines/bbb")]);
    expect(lstatSync(join(root, "engines/bbb"), { throwIfNoEntry: false })).toBeUndefined();
    expect(exclude()).toMatch(/^\*\.local\n\n# .*\n\/engines\/aaa\n\/TODO\.md\n# .*\n$/);
  });

  it("never replaces a real folder or file: it reports it in the way", () => {
    mkdirSync(join(root, "engines/aaa"));
    writeFileSync(join(root, "TODO.md"), "mine\n");
    const r = linkInternal(root);
    expect(r.blocked).toEqual([join(root, "engines/aaa"), join(root, "TODO.md")]);
    expect(r.linked).toEqual([join(root, "engines/bbb")]);
    expect(readFileSync(join(root, "TODO.md"), "utf8")).toBe("mine\n");
  });

  it("skips the private engines when the clone is denied, leaving no internal/", () => {
    rmSync(join(root, "internal"), { recursive: true });
    const s = syncSource("internal", root, join(root, "no-such-repo.git"));
    expect(s.action).toBe("skipped");
    expect(lstatSync(join(root, "internal"), { throwIfNoEntry: false })).toBeUndefined();
    expect(linkInternal(root).linked).toEqual([]);
  });
});

describe("opz community", () => {
  const community = (name: string) => {
    mkdirSync(join(root, "community/engines", name), { recursive: true });
    writeFileSync(join(root, "community/engines", name, "plug.json"), "{}");
  };

  it("links the community's engines beside the private ones, each source in its own info/exclude block", () => {
    community("ccc");
    writeFileSync(join(root, "community/engines/README.md"), "# Engines\n");
    linkInternal(root);
    const r = linkSource("community", root);
    expect(r.linked.map((f) => f.slice(root.length + 1))).toEqual(["engines/ccc"]);
    expect(readlinkSync(join(root, "engines/ccc"))).toBe(join("..", "community", "engines", "ccc"));
    expect(exclude()).toMatch(
      /# zoon's private engines.*\n\/engines\/aaa\n\/engines\/bbb\n\/TODO\.md\n# end.*\n\n# zoon-community's.*\n\/engines\/ccc\n# end.*\n$/,
    );
    expect(lstatSync(join(root, "engines/README.md"), { throwIfNoEntry: false })).toBeUndefined();
    // linking one source again keeps the other's links
    expect(linkInternal(root).removed).toEqual([]);
    expect(readlinkSync(join(root, "engines/ccc"))).toBe(join("..", "community", "engines", "ccc"));
  });

  it("refuses a community engine named like a private one", () => {
    community("aaa");
    linkInternal(root);
    expect(linkSource("community", root).blocked).toEqual([join(root, "engines/aaa")]);
    expect(readlinkSync(join(root, "engines/aaa"))).toBe(join("..", "internal", "engines", "aaa"));
  });

  it("tells where an engine folder really lives", () => {
    community("ccc");
    linkInternal(root);
    linkSource("community", root);
    expect(engineSource(join(root, "engines/ccc"), root)).toBe("community");
    expect(engineSource(join(root, "engines/aaa"), root)).toBe("internal");
    expect(engineSource(join(root, "engines/supasaw"), root)).toBeNull();
  });
});
