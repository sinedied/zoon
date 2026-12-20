/** Release verification compiles the engine, never the host or the bench driver, with the SDK it shipped with. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineDir } from "./engine-dir.ts";
import { engineRange } from "./ranges.ts";
import { exists, paths, ROOT, UsageError } from "./util.ts";

const blackfin = {
  cflags: [
    "-std=c11",
    "-O2",
    "-Wall",
    "-Wextra",
    "-mcpu=bf592-none", // classic Blackfin ISA without silicon-anomaly workarounds
    "-ffreestanding",
    "-fno-builtin",
    "-fno-common",
    "-fno-asynchronous-unwind-tables",
    "-ffunction-sections",
    "-fdata-sections",
  ],
  ldflags: ["-nostdlib", "-nostartfiles", "-Wl,--gc-sections", "-Wl,--no-undefined"],
} as const;

export interface Sdk {
  include: string;
  linkerScript: string;
  cflags: readonly string[];
  ldflags: readonly string[];
}

export const workingSdk: Sdk = { include: paths().include, linkerScript: paths().linkerScript, ...blackfin };
export const CURRENT_SDK = 2;

// Append a snapshot, don't edit an existing recipe. See dev/sdk/README.md.
const snapshots = new Map<number, { flags: Pick<Sdk, "cflags" | "ldflags">; digest: string }>([
  [1, { flags: blackfin, digest: "a94cc0ef37bf09c2b5ba8700ea276756582e1e13e2d4b0be6a90ccc04f34f686" }],
  [2, { flags: blackfin, digest: "e58a97faeb4c7c648d26817fef9997d097a2c9bf0a4dd385bd0dcf929a3b96f6" }],
]);

export function sdkDigest(sdk: Sdk): string {
  const hash = createHash("sha256").update(JSON.stringify({ cflags: sdk.cflags, ldflags: sdk.ldflags }));
  for (const name of readdirSync(sdk.include)
    .filter((f) => f.endsWith(".h"))
    .sort()) {
    hash
      .update(`include/${name}\0`)
      .update(readFileSync(join(sdk.include, name)))
      .update("\0");
  }
  return hash.update("ld/engine.ld.in\0").update(readFileSync(sdk.linkerScript)).update("\0").digest("hex");
}

export function snapshot(version: number): Sdk {
  const recipe = snapshots.get(version);
  if (!recipe) throw new UsageError(`Unknown sdk_version ${JSON.stringify(version)}. Update zoon or check plug.json.`);
  const dir = join(paths().sdk, "versions", String(version));
  const sdk = { include: join(dir, "include"), linkerScript: join(dir, "ld/engine.ld.in"), ...recipe.flags };
  if (!exists(sdk.include) || !exists(sdk.linkerScript)) throw new UsageError(`SDK ${version} snapshot is missing`);
  if (sdkDigest(sdk) !== recipe.digest) throw new UsageError(`SDK ${version} differs from its released snapshot`);
  return sdk;
}

export function forVerification(e: EngineDir, root = ROOT): EngineDir {
  const version = e.manifest.sdk_version;
  if (version === undefined && engineRange(e.dir, root) === "community") {
    throw new UsageError(`${e.name}: missing sdk_version in plug.json. Run opz release for a new community engine.`);
  }
  return {
    ...e,
    sdk: version === undefined ? workingSdk : snapshot(version),
    build: join(e.dir, "build", "verify", String(version ?? "current")),
  };
}

/** Publishing from a development build is distinct from checking an existing release. */
export function publicationProblem(e: EngineDir, root = ROOT): string | undefined {
  const version = e.manifest.sdk_version;
  if (version === undefined && engineRange(e.dir, root) !== "community") return;
  if (version !== CURRENT_SDK) {
    return `Set sdk_version to ${CURRENT_SDK} in plug.json to publish a new release, rebuild and retest. Keep the old pin to verify an existing release.`;
  }
  if (sdkDigest(workingSdk) !== sdkDigest(snapshot(CURRENT_SDK))) {
    return `The working SDK differs from SDK ${CURRENT_SDK}. Snapshot the new SDK before publishing.`;
  }
}
