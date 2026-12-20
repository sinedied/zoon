import type { Command } from "../command.ts";
import { DEFINE_RE, deviceBuild, formatReport } from "../engine/device.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { requireToolchain } from "../engine/toolchain.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz build <engine-dir> [--release-sdk] [--toolchain DIR] [--slot N] [--define NAME[=VALUE]]... [--json]

Build the engine for the OP-Z: bfin-elf-gcc links it into its memory slot window (plug.json memoryslot, linker
script dev/sdk/ld/engine.ld.in), the ELF is packed into the .engine LDR stream the OS loader reads, and the
stream is verified with the loader's checks. The build fails on the hang trap, a short hardware loop with a multiply
that loads the engine's own tables and ends on a store to the stack or another pointer (dev/docs/engines.md rule 11).
Writes <engine-dir>/build/<name>.engine, .elf, .map, .lst and prints how much of the slot the engine uses.
build/<name>.engine is what the dev app installs (opz check writes it too; opz cycles and opz crashcheck build apart,
in build/bench/engine/): a --slot or --define build stays there until the next plain build.

  --release-sdk     verify with plug.json's SDK in build/verify/ instead of replacing the development build
  --toolchain DIR   the bfin-elf toolchain (default: $OPZ_BFIN_TOOLCHAIN or ~/opt/bfin-elf)
  --slot N          link for another slot than plug.json's (SDK templates have none)
  --define NAME[=V] a C macro for a diagnostic build (repeatable): what the engine's source offers, e.g. space's
                    SPACE_NO_ASM. The build lands in build/ like any other: raise the versions to install it
  --json            print the verification report as JSON

exit: 0 built and verified, 1 compile, link or verification failed, 2 usage, 3 no toolchain (dev/toolchain/setup.sh)`;

export default {
  summary: "build an engine for the OP-Z (Blackfin) into its slot, pack and verify the .engine",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          "release-sdk": { type: "boolean" },
          toolchain: { type: "string" },
          slot: { type: "string" },
          define: { type: "string", multiple: true },
          json: { type: "boolean" },
        },
        1,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0], values["release-sdk"]);
      const tc = requireToolchain(values.toolchain);
      const slot = values.slot === undefined ? undefined : Number(values.slot);
      if (slot !== undefined && !Number.isInteger(slot)) throw new UsageError("--slot must be a number");
      if (slot === undefined && e.template) throw new UsageError("an SDK template has no slot: pass --slot N");
      const defines = values.define ?? [];
      for (const d of defines) if (!DEFINE_RE.test(d)) throw new UsageError(`--define ${d}: NAME or NAME=VALUE`);
      const b = deviceBuild(e, tc, slot, defines);
      if (values.json) {
        console.log(JSON.stringify({ engine: rel(b.engine), sizes: b.sizes, ...b.report, blocks: undefined }, null, 2));
        return b.report.ok ? EXIT.ok : EXIT.failed;
      }
      const s = b.sizes;
      console.log(`${e.name}: ${rel(b.elf)}${defines.length ? ` (${defines.map((d) => `-D${d}`).join(" ")})` : ""}`);
      console.log(
        `sections exports ${s.exports}, code ${s.text}, constants ${s.rodata}, data ${s.data}, bss ${s.bss} bytes`,
      );
      console.log(formatReport(b.report));
      if (b.report.ok) console.log(`wrote ${rel(b.engine)} (${b.bytes.length} bytes)`);
      return b.report.ok ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
