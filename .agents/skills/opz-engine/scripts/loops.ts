// Lists an engine's hardware loops whose instructions store to memory beside another memory access (the pattern that
// froze the OP-Z with buffer v6–v14 when the store goes to external memory: the pool, statics, per-voice memory).
// It reads the listing only: a store alone in its instruction, or through a pointer loaded from memory, isn't listed,
// yet a loop storing to external memory with no CSYNC after it can hang the OP-Z too (helix v7, dev/docs/engines.md
// rule 12): `npm run opz -- crashcheck <dir> --trace` checks every loop's stores at the addresses they write.
// Usage: node loops.ts <name|engines/name|dir|file.elf>... (a folder uses <dir>/build/<name>.elf).
// Each hit names its function, the loop, the instruction (LB: the loop's last) and the stored-to register: confirm
// in the source whether that register points into external memory (fix it) or L1 (in, out, the stack: fine).
// It also lists every hardware loop with a multiply (`R0 *= R1`, `R0 = R0.L * R1.L`, the accumulators): the hang trap,
// a short one that loads the engine's own tables and ends on a store to the stack or another pointer, hung the OP-Z
// with fuse v6–v11 and nioh v7–v12 (dev/docs/engines.md rule 11). `opz build` fails on that shape: the list is for
// review (a short loop with a multiply run every block is the first suspect of a hang).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const TOOLCHAIN = process.env.OPZ_BFIN_TOOLCHAIN ?? join(homedir(), "opt", "bfin-elf");
const OBJDUMP = join(TOOLCHAIN, "bin", "bfin-elf-objdump");
const ACCESS = /[BW]?\[\s*(?:P[0-5]|I[0-3]|SP|FP)\b[^\]]*\]/g;
const STORE = /^[BW]?\[/;

interface Row {
  addr: number;
  fn: string;
  text: string;
}

function rowsOf(elf: string): Row[] {
  const out = execFileSync(OBJDUMP, ["-d", "--no-show-raw-insn", elf], { encoding: "utf8", maxBuffer: 1 << 28 });
  const rows: Row[] = [];
  let fn = "";
  for (const line of out.split("\n")) {
    const head = /^([0-9a-f]{8}) <(\S+)>:/.exec(line);
    if (head) {
      fn = head[2];
      continue;
    }
    const ins = /^([0-9a-f]{8}):\s+(.*)$/.exec(line);
    if (ins)
      rows.push({
        addr: Number.parseInt(ins[1], 16),
        fn,
        text: ins[2]
          .replace(/\/\*.*?\*\//g, "")
          .trim()
          .replace(/;$/, ""),
      });
  }
  return rows;
}

function scan(arg: string): number {
  const dir = existsSync(arg) ? resolve(arg) : join(ROOT, "engines", arg);
  const name = basename(dir, ".elf");
  const elf = dir.endsWith(".elf") ? dir : join(dir, "build", `${name}.elf`);
  if (!existsSync(elf)) {
    console.error(`${name}: no ${elf} (run npm run opz -- build ${dir})`);
    return 2;
  }
  const rows = rowsOf(elf);
  const at = new Map(rows.map((r, i) => [r.addr, i]));
  let hits = 0;
  const mults: string[] = [];
  for (const r of rows) {
    const m = /LSETUP\s*\(0x([0-9a-f]+)[^,]*,\s*0x([0-9a-f]+)[^)]*\)\s*(LC\d)/.exec(r.text);
    if (!m) continue;
    const i0 = at.get(Number.parseInt(m[1], 16));
    const i1 = at.get(Number.parseInt(m[2], 16));
    if (i0 === undefined || i1 === undefined) continue;
    const mul = rows.slice(i0, i1 + 1).filter((x) => x.text.includes("*")).length;
    if (mul) mults.push(`  ${r.fn} ${r.addr.toString(16)} ${m[3]}, ${i1 - i0 + 1} instructions, ${mul} multiply`);
    const found: string[] = [];
    for (let i = i0; i <= i1; i++) {
      const parts = rows[i].text.split("||").map((p) => p.trim());
      const accesses = parts.flatMap((p) => p.match(ACCESS) ?? []);
      const stores = parts.filter((p) => STORE.test(p));
      if (accesses.length < 2 || !stores.length) continue;
      const regs = stores.map((p) => /\[\s*(\w+)/.exec(p)?.[1]).join(", ");
      found.push(`    ${rows[i].addr.toString(16)}${i === i1 ? " LB" : "   "}  stores via ${regs}: ${rows[i].text}`);
    }
    if (!found.length) continue;
    hits += found.length;
    console.log(`  ${r.fn} ${r.addr.toString(16)} ${m[3]}, ${i1 - i0 + 1} instructions`);
    for (const f of found) console.log(f);
  }
  console.log(`${name}: ${hits ? `${hits} instruction(s) store beside another access in a hardware loop` : "none"}`);
  if (mults.length) {
    console.log(`${name}: ${mults.length} hardware loop(s) with a multiply`);
    for (const x of mults) console.log(x);
  }
  return 0;
}

const args = process.argv.slice(2);
if (!args.length) {
  console.error("usage: node loops.ts <name|engines/name|dir|file.elf>...");
  process.exit(2);
}
if (!existsSync(OBJDUMP)) {
  console.error(`no ${OBJDUMP}: run dev/toolchain/setup.sh (or set OPZ_BFIN_TOOLCHAIN)`);
  process.exit(3);
}
process.exit(Math.max(...args.map(scan)));
