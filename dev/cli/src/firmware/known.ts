/**
 * The firmware versions zoon knows, from teenage engineering's download page
 * (https://teenage.engineering/downloads/op-z), with initial research references in op-free's
 * `OPZ_FIRMWARE_MAP.md` §2 and `update-console.md` §8.
 */

/** The OS image inside an update package; the update installs it as /yaffs2/os.ldr. */
export const OS_IMAGE_ENTRY = "firmware/blackfin/bin/opz.ldr";

export interface KnownPackage {
  version: string;
  /** The file name on TE's download page. */
  name: string;
  size: number;
  sha256: string;
  /** SHA-256 of OS_IMAGE_ENTRY inside the decrypted ZIP. */
  osSha256: string;
}

/** An installed OS as read off a unit: /yaffs2/os.ldr, and /yaffs2/os.crc32 holding `crc32` in decimal. */
export interface KnownOs {
  version: string;
  size: number;
  crc32: number;
  sha256: string;
}

export const KNOWN_PACKAGES: readonly KnownPackage[] = [
  {
    version: "1.2.45",
    name: "z_firmware_1_2_45.zfw",
    size: 1_491_600,
    sha256: "ae76c1f3d7a3eb666dc7c29bdfee6dfa49150175929cfff28a57ca9c6f209fd5",
    osSha256: "5be99760c8797bdd4797ed20cfb9a92b6588889d3a81109bae5a45646a9bde07",
  },
];

export const KNOWN_OS: readonly KnownOs[] = [
  {
    version: "1.2.45",
    size: 828_136,
    crc32: 0x8f472bbd,
    sha256: "5be99760c8797bdd4797ed20cfb9a92b6588889d3a81109bae5a45646a9bde07",
  },
];

/** The text of /yaffs2/os.crc32 for a known OS: its CRC-32 in decimal (2403806141 for 1.2.45). */
export function crc32Text(os: KnownOs): string {
  return String(os.crc32 >>> 0);
}
