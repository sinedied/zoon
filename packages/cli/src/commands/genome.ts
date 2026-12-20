import { genomeFromSerial, genomeHex } from "@zoon/core";
import type { Command } from "../command.ts";
import { openOpz } from "../device/link.ts";
import { specimens } from "../engine/genomes.ts";
import { EXIT, guard, parse, UsageError } from "../engine/util.ts";

const usage = `usage: opz genome [--serial TEXT | --random N [--genome-seed S] | --midi NAME]

Print genomes for a genome engine (plug.json "genome": true, dev/sdk/include/opz_genome.h) as 64 hex digits: the
one an install writes into it for an OP-Z, a SHA-256 of its serial number. Without options, the connected OP-Z's:
its serial is read over USB-MIDI (StateSync, read only: nothing is written) and only the genome is printed.

  --serial TEXT     the genome for that serial number
  --random N        N specimens, the same ones opz sim, cycles and crashcheck --genomes N play for a --genome-seed
  --genome-seed S   the specimens' seed (default 1)
  --midi NAME       the OP-Z's MIDI ports by a part of their name (default "OP-Z")

Pass a genome to opz sim, cycles or crashcheck with --genome HEX (or --genome serial:TEXT).

exit: 0, 1 no OP-Z or it didn't say its serial number, 2 usage`;

export default {
  summary: "a genome engine's genomes: an OP-Z's (from its serial number) or specimens",
  usage,
  run: (args) =>
    guard(usage, async () => {
      const { values } = parse(
        args,
        {
          serial: { type: "string" },
          random: { type: "string" },
          "genome-seed": { type: "string" },
          midi: { type: "string" },
        },
        0,
      );
      if (values.serial !== undefined && values.random !== undefined)
        throw new UsageError("--serial or --random, not both");
      if (values["genome-seed"] !== undefined && values.random === undefined)
        throw new UsageError("--genome-seed goes with --random");
      if (values.serial !== undefined) {
        if (!values.serial.trim()) throw new UsageError("--serial needs a serial number");
        console.log(genomeHex(await genomeFromSerial(values.serial)));
        return EXIT.ok;
      }
      if (values.random !== undefined) {
        const n = Number(values.random);
        const seed = values["genome-seed"] === undefined ? 1 : Number(values["genome-seed"]);
        if (!Number.isInteger(n) || n < 1 || n > 1000) throw new UsageError("--random is 1..1000");
        if (!Number.isInteger(seed) || seed < 0) throw new UsageError("--genome-seed is a whole number");
        for (const s of specimens(n, seed)) console.log(s.hex);
        return EXIT.ok;
      }
      const link = await openOpz(values.midi, () => {});
      try {
        await link.opz.readSettings();
        const serial = link.opz.identity?.serial ?? "";
        if (!serial) {
          console.error(
            "opz genome: this OP-Z didn't say its serial number (an install gives it the reference genome)",
          );
          return EXIT.failed;
        }
        console.log(genomeHex(await genomeFromSerial(serial)));
        return EXIT.ok;
      } finally {
        await link.close();
      }
    }),
} satisfies Command;
