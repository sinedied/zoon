import { resolve } from "node:path";
import type { Command } from "../command.ts";
import { loadEngine, rel } from "../engine/engine-dir.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";
import { buildWasm } from "../engine/wasm.ts";

const usage = `usage: opz wasm <engine-dir> [-o out.wasm] [--json]

Build the engine with op-zoo's model of the OP-Z host as one WebAssembly module (make -C dev/sim wasm), for the
engine workbench (npm run bench). The host is the same code as opzsim, so it plays the same bits; its tweaks
(plug.json "tweaks", dev/sdk/include/opz_tweak.h) are live: the page sets them while the engine plays.
Writes <engine-dir>/build/wasm/<name>.wasm. Needs clang with wasm32, wasm-ld and a WASI sysroot
(brew install llvm lld wasi-libc wasi-runtimes; dev/sim/README.md).

  -o, --out FILE   write the module there
  --json           print { ok, wasm, log } as JSON

exit: 0 built, 1 compile or link failed, 2 usage, 3 no WebAssembly toolchain`;

export default {
  summary: "build an engine with the host model as WebAssembly, for the workbench (npm run bench)",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values, positionals } = parse(
        args,
        { out: { type: "string", short: "o" }, json: { type: "boolean" } },
        1,
      );
      if (!positionals[0]) throw new UsageError("missing <engine-dir>");
      const e = loadEngine(positionals[0]);
      const b = buildWasm(e, values.out ? resolve(values.out) : undefined);
      if (values.json) console.log(JSON.stringify({ ok: b.ok, wasm: rel(b.wasm), log: b.log }, null, 2));
      else {
        if (b.log) console.error(b.log);
        if (b.ok) console.log(`wrote ${rel(b.wasm)}`);
      }
      return b.ok ? EXIT.ok : EXIT.failed;
    }),
} satisfies Command;
