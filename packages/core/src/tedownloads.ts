/**
 * teenage engineering's downloadable sample packs that a factory reset leaves off the OP-Z: TE's app installs them
 * from TE's pack list (`TE_PACK_LIST`), and zoon puts one back from the owner's own download of TE's file. What zoon
 * keeps is what recognises that file and registers its plug as TE's app does: names, sizes and SHA-256, no TE material.
 */

import { sha256Hex } from "./hash.ts";
import { deviceJson } from "./json.ts";

/** TE's list of the OP-Z's downloadable content (TE's app: `DLCListProducts`). Public, but only TE's sites may read it. */
export const TE_PACK_LIST = "https://teenage.engineering/_api/id/products/597caf1a-f7e1-4d86-8881-7b17a79adfb1/dlcs";

/** The engine that plays TE's drum packs, on every OP-Z (factory memory slot 10). */
export const TE_PACK_ENGINE = "engines/sampleplayergain.engine";

export interface TeDownload {
  plugId: number;
  /** TE's name for the pack. */
  name: string;
  /** The file on the OP-Z: `samplepacks/<file>`. */
  file: string;
  /** TE's download (saved under a generated name: zoon recognises the file by its size and SHA-256). */
  url: string;
  size: number;
  sha256: string;
  /** The plug's version as TE's app registers it. */
  version: number;
  /** The drum track it is made for (bit n = track n). */
  trackmask: number;
}

const RDMT = `${TE_PACK_LIST}/288ecfdc-9a3c-41c9-b0ef-6ce9b2ea32a9/files`;

/** redmount studios' "redmount samples vol.1" (TE's list, version 20, checked 2026-12-09). */
export const TE_DOWNLOADS: readonly TeDownload[] = [
  {
    plugId: 150,
    name: "rdmt kicks",
    file: "redmountKicks.aif",
    url: `${RDMT}/c4068e82-bd45-4afd-8cb3-6bf9608ccd3f`,
    size: 891_612,
    sha256: "1b51cbd647f9913abdaf5ad6f0390595db467073611edcc9b432eccfb2654085",
    version: 20,
    trackmask: 0x1,
  },
  {
    plugId: 151,
    name: "rdmt snares",
    file: "redmountSnares.aif",
    url: `${RDMT}/fc55a747-5fb4-4126-9092-78d838c92716`,
    size: 817_450,
    sha256: "6e741435ebdbd36fc550baf86a6a8775a6fffb0342789e1013828a398645a9e3",
    version: 20,
    trackmask: 0x2,
  },
  {
    plugId: 152,
    name: "rdmt perc",
    file: "redmountPerc.aif",
    url: `${RDMT}/a7baf1ed-313b-4655-9d2e-f51ebc3683e4`,
    size: 944_000,
    sha256: "601362097a6cf83435502717c9e9f551b8623af8ec7916c581e08e0622e1946b",
    version: 20,
    trackmask: 0x4,
  },
  {
    plugId: 153,
    name: "rdmt fx",
    file: "redmountFX.aif",
    url: `${RDMT}/bb35293e-bf77-4e81-b66c-2d0aae65b25e`,
    size: 1_028_170,
    sha256: "2c22ca93f94f342a197d9701b3d4a045e5f6de35731dd311ee022398867db2e4",
    version: 20,
    trackmask: 0x8,
  },
];

/** A downloadable pack and the owner's copy of its file. */
export interface TePackFile {
  download: TeDownload;
  data: Uint8Array;
}

/** The downloadable pack behind a plug id, if it is one. */
export function teDownload(plugId: number): TeDownload | undefined {
  return TE_DOWNLOADS.find((d) => d.plugId === plugId);
}

/** The pack's path on the OP-Z, as its plug names it. */
export function tePackPath(download: TeDownload): string {
  return `samplepacks/${download.file}`;
}

/** Which downloadable pack `data` is, byte for byte (size, then SHA-256); null when it is none of them. */
export async function matchTeDownload(data: Uint8Array): Promise<TeDownload | null> {
  const bySize = TE_DOWNLOADS.filter((d) => d.size === data.length);
  if (!bySize.length) return null;
  const hash = await sha256Hex(data);
  return bySize.find((d) => d.sha256 === hash) ?? null;
}

/** settings/patch.json registering the packs' plugs as TE's app does: top-level `plugs[]`, no engine, no slot. */
export function buildTePacksPatch(downloads: readonly TeDownload[], options: { nonce?: number } = {}): Uint8Array {
  const doc: Record<string, unknown> = {
    plugs: downloads.map((d) => ({
      id: d.plugId,
      version: d.version,
      name: d.name,
      engine: TE_PACK_ENGINE,
      samples: tePackPath(d),
      trackmask: d.trackmask,
      flags: 0,
      parameter_names: ["pitch", "reverse"],
      presets: [],
    })),
  };
  if (options.nonce !== undefined) doc.nonce = options.nonce;
  return deviceJson(doc);
}
