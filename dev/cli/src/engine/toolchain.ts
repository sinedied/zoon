/** The Blackfin toolchain (bfin-elf-gcc, binutils, bfin-elf-run) built by dev/toolchain/setup.sh. */

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { exists, paths, rel, ToolchainMissing } from "./util.ts";

export interface Toolchain {
  dir: string;
  gcc: string;
  objdump: string;
  nm: string;
  run: string;
}

export const DEFAULT_TOOLCHAIN = join(homedir(), "opt", "bfin-elf");

/** --toolchain DIR, else $OPZ_BFIN_TOOLCHAIN, else ~/opt/bfin-elf. */
export function toolchainDir(option?: string): string {
  return resolve(option || process.env.OPZ_BFIN_TOOLCHAIN || DEFAULT_TOOLCHAIN);
}

/** The toolchain, or null when bfin-elf-gcc (and, with `needRun`, bfin-elf-run) is missing. */
export function findToolchain(option?: string, needRun = false): Toolchain | null {
  const dir = toolchainDir(option);
  const tool = (n: string) => join(dir, "bin", `bfin-elf-${n}`);
  const t = { dir, gcc: tool("gcc"), objdump: tool("objdump"), nm: tool("nm"), run: tool("run") };
  const needed = [t.gcc, t.objdump, t.nm, ...(needRun ? [t.run] : [])];
  return needed.every(exists) ? t : null;
}

/** The toolchain, or a ToolchainMissing error (exit 3) with the one-line way to get it. */
export function requireToolchain(option?: string, needRun = false): Toolchain {
  const t = findToolchain(option, needRun);
  if (!t) {
    const dir = toolchainDir(option);
    throw new ToolchainMissing(
      `no Blackfin toolchain in ${dir} (bfin-elf-gcc${needRun ? ", bfin-elf-run" : ""}): run ${rel(paths().setup)} ` +
        "(about 10 minutes), or pass --toolchain DIR / set OPZ_BFIN_TOOLCHAIN",
    );
  }
  return t;
}
