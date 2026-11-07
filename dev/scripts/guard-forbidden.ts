/**
 * Fails when git tracks anything that must never leave a developer's machine: teenage engineering firmware
 * packages and OS images, firmware keys, or anything from dev/firmware-dump/ (except its README).
 * Run by CI and by `npm run guard`.
 */

import { execFileSync } from "node:child_process";

const FORBIDDEN: Array<[RegExp, string]> = [
  [/^dev\/firmware-dump\/(?!README\.md$)/, "firmware dump"],
  [/\.zfw$/i, "firmware package"],
  [/\.ldr$/i, "Blackfin loader image (OS or bootloader)"],
  [/\.key$/i, "key file"],
  [/(^|\/)keys\//i, "keys folder"],
];

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean);

const hits = files.flatMap((file) => FORBIDDEN.filter(([re]) => re.test(file)).map(([, what]) => `${file} (${what})`));

if (hits.length > 0) {
  console.error("guard: these files must never be committed:\n" + hits.map((h) => `  ${h}`).join("\n"));
  process.exit(1);
}
console.log(`guard: ok (${files.length} files checked)`);
