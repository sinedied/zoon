import { resolve } from "node:path";
import type { Command } from "../command.ts";
import { loadEngine, offeredOn, rel } from "../engine/engine-dir.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";
import { buildDistWasm, buildWasm, PLAYER_SOURCE, type WasmBuild, wasmPath } from "../engine/wasm.ts";

const usage = `usage: opz wasm <engine-dir> [--source <synth-dir>] [--fx1 <fx-dir>] [--fx2 <fx-dir>] [-o out.wasm] [--json]
       opz wasm <engine-dir> --dist [--json]

Build the engine with zoon's model of the OP-Z host as one WebAssembly module (make -C dev/sim wasm), for the
engine lab (npm run lab). The host is the same code as opzsim, so it plays the same bits; its tweaks
(plug.json "tweaks", dev/sdk/include/opz_tweak.h) are live: the page sets them while the engine plays.
Writes <engine-dir>/build/wasm/<name>.wasm. Needs clang with wasm32, wasm-ld and a WASI sysroot
(brew install llvm lld wasi-libc wasi-runtimes; dev/sim/README.md).

  --source DIR     link a synth engine in too, for an effect: it plays a synth track into the effect (websim's
                   ws_source); writes <name>+<source>.wasm
  --fx1 DIR        link a zoon effect in to run on FX1 instead of TE's (websim's ws_fx_engine): one the OP-Z
  --fx2 DIR        offers there (trackmask 0x100 / 0x200), not the engine built; adds +fx1-<name>, +fx2-<name>
  -o, --out FILE   write the module there
  --dist           the app player's module, committed beside the released binary: dist/<name>.wasm (an effect
                   with ${PLAYER_SOURCE} linked in as its source). Pinned releases need the current SDK, as for opz catalog
  --json           print { ok, wasm, log } as JSON

exit: 0 built, 1 compile or link failed, 2 usage, 3 no WebAssembly toolchain`;

export default {
  summary: "build an engine with the host model as WebAssembly, for the lab (npm run lab)",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        {
          out: { type: "string", short: "o" },
          source: { type: "string" },
          fx1: { type: "string" },
          fx2: { type: "string" },
          dist: { type: "boolean" },
          json: { type: "boolean" },
        },
        1,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0]);
      if (values.dist && (values.out || values.source || values.fx1 || values.fx2)) {
        throw new UsageError("--dist links what the app's player needs: no --source, --fx1, --fx2 or --out");
      }
      if (values.dist) return report(buildDistWasm(e), values.json);
      const source = values.source ? loadEngine(values.source) : undefined;
      if (source && e.kind !== "fx") throw new UsageError("--source plays into an effect engine");
      if (source && source.kind !== "synth") throw new UsageError("--source is a synth engine");
      const fx = ([8, 9] as const).map((track, k) => {
        const dir = k ? values.fx2 : values.fx1;
        if (!dir) return undefined;
        const f = loadEngine(dir);
        const flag = `--fx${k + 1}`;
        const mask = `0x${(1 << track).toString(16)}`;
        if (!offeredOn(f, track))
          throw new UsageError(`${flag}: ${f.name} is no effect for FX${k + 1} (trackmask ${mask})`);
        if (f.dir === e.dir) throw new UsageError(`${flag}: ${f.name} is the engine built (it plays on its own track)`);
        return f;
      });
      const linked = { source, fx1: fx[0], fx2: fx[1] };
      return report(buildWasm(e, values.out ? resolve(values.out) : wasmPath(e, linked), linked), values.json);
    }),
} satisfies Command;

function report(b: WasmBuild, json?: boolean): number {
  if (json) console.log(JSON.stringify({ ok: b.ok, wasm: rel(b.wasm), log: b.log }, null, 2));
  else {
    if (b.log) console.error(b.log);
    if (b.ok) console.log(`wrote ${rel(b.wasm)}`);
  }
  return b.ok ? EXIT.ok : EXIT.failed;
}
