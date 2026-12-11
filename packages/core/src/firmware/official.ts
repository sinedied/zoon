/**
 * The official engine files: every `.engine` in `/yaffs2/system/content/engines/` of an OP-Z that only ever ran
 * teenage engineering's content (the reference unit, OS 1.2.45, read with `opz firmware read --experimental-all` on
 * 2026-11-02). That folder holds the 1.2.45 package's engines (its upgrade wrote them there, `content -> OK`) and the
 * ones the factory installed: the catalogue engines and the files TE ships without registering them. `user/engines/`
 * of the same unit holds the same files, byte for byte. Names, sizes and SHA-256 only, no TE material.
 *
 * Builds differ between units (ministringshort, tapetwo and saw013a do on another 1.2.45 unit): a file with an
 * official name and another hash is still TE's, reported as another build and never touched.
 */

export interface OfficialEngine {
  /** The file name without `.engine`. */
  name: string;
  size: number;
  sha256: string;
}

export const OFFICIAL_ENGINES: readonly OfficialEngine[] = Object.freeze([
  { name: "add", size: 1440, sha256: "0a01903398c2cf1bfcfd3903b3bc1d5ed39ea1d432fd97c9096b7fb2529be19d" },
  { name: "analoga", size: 6752, sha256: "87214fdab48a0197f829f6a997e03a1293775c9ca8361dc5e1a1c34801bc8d9d" },
  { name: "apetape", size: 4256, sha256: "38f7228d2b3654ab524b5acbd19725d1c36b2d4dea6b1385f061b9ab09e94ec7" },
  { name: "arp", size: 1080, sha256: "e536b25f051a7f18192fc24fa265f40ec53baa6e7b6f42e05dab485ef8bbfadd" },
  { name: "blend", size: 2028, sha256: "170cdfb1f0a979785bb1fa5fc7cce8f23421cc5c6a12548f953f7cac3ab2efeb" },
  { name: "chord", size: 2664, sha256: "686133cd8dec584b78113749c63c431cffaf3b5c2302dfde7a3a372836909168" },
  { name: "chorus", size: 1900, sha256: "ed1683385d5a2d13e853779f0b995e40f3c91d36d1b74f4be131d507bc28d2d1" },
  { name: "chorus2", size: 1256, sha256: "86b10ef5681d5ff46916d3a327de9006046e2a64fb107b5a0408d47b0bdc835f" },
  { name: "cluster", size: 3964, sha256: "199c6f4e0881aa8d84f92f4802c55b2c0c3c3fcd4139ebc70753d6e385d82e75" },
  { name: "crush", size: 1212, sha256: "197fc3bc5d8abc52ff071c47eca50adbc341106df8a1e7b0bca614827b97cc70" },
  { name: "delay", size: 1664, sha256: "0cb8724196b04919df59d09b8d205dc265f1b5a1a0a8fee3453b722c96750fb1" },
  { name: "digital", size: 2688, sha256: "34ca58181d0d5ed59f0912aa9df1ff35cf63cb6f8db595bafcc639d31a3774a4" },
  { name: "dist", size: 1596, sha256: "755fc86a366e787be8636e64a8a2eeac2ef37592b798a20cc3c5d7a6c71e444e" },
  { name: "drumsynth", size: 11008, sha256: "9ddfed5ff86abd10fb59f689944c64b7f98f195718fcbaf0e11dde1166b9ba56" },
  { name: "dual", size: 968, sha256: "040981ce14ef8f11edb1c03b79dedd7dc660b6acf2f86c3099ead02a5b9506f6" },
  { name: "electric", size: 3152, sha256: "2a800af0a217116602c5ac548b13d2056010275058965362504f6409d621b933" },
  { name: "ep", size: 15172, sha256: "7371bdf1580d61e62f3caa07f65ec371f9eb68101db30cf98c8c667a0d1c1c8b" },
  { name: "fdnreverb", size: 3364, sha256: "f2ae5fc2a0016f66bdd01a2aad6a7da1fa9f4c25ee44aea972d312553907189c" },
  { name: "fm", size: 2648, sha256: "39683d8a11ea41cb614c199093ac11cc8b3baccbd19af6e49c29e92f9718ce19" },
  { name: "fm003b", size: 6644, sha256: "60a0c8679a7d6d9663c77d1f47a6b6311360666c3262d5ee2612a4a147da7dd0" },
  { name: "fmedit", size: 1320, sha256: "158ec002d49619fa0cae721e6fe07a63b472cd750dba54648b571ed31dae11d7" },
  { name: "master", size: 1064, sha256: "86a0211f8f8f5ca8fe55c75b5b78bbabc6db7b91b1b612c296c75c7122f5fa51" },
  { name: "ministringshort", size: 3964, sha256: "a4e636cd82a8ee5a7d814abff4017025cad326ee6196857e5952d04fe734fd87" },
  { name: "noise", size: 1204, sha256: "cd32729b85ea270658b6463f2d10d1f6875f2721b2bc81e0c9f125ea7a85cf61" },
  { name: "op1sampleplayer", size: 2600, sha256: "9b3fb34685e100a7dd16bb4cb3575c69d1052c8755d850c259ab1bc40abdb8d5" },
  { name: "organ", size: 10108, sha256: "00bdc841a4817abec8ad7f96444a247d70adf7b91b52e555cdb7b2c52b493860" },
  { name: "recplaytape", size: 4284, sha256: "0472e3fbe460b3693f65918de50c98be4f1a70561a4b8e2d2e231a8d849fe8eb" },
  { name: "reverb", size: 2520, sha256: "40ba08039c3d5e7cee60d1a10a48f2bfa1153d7da6136ca3f9890ca621877468" },
  { name: "sampleplayer", size: 1412, sha256: "88d4ea31d7b88aa00d299d5cdd0754c7280c71e38e2472b2d1e064e2cc1ba804" },
  { name: "sampleplayergain", size: 6084, sha256: "6af0213ad17406fd735baae4e43f47696469af778b4f46a81498804d87b1be3a" },
  { name: "saw", size: 1592, sha256: "2b9df6b399ef27a982927910b57fe8b8f5896a24c8fdce9f1fcdfa30bed35df8" },
  { name: "saw013a", size: 4808, sha256: "2373327452b0515afe2badea51f2a51def760bcb2c0485133cb000032f84c905" },
  { name: "synthsampler", size: 3988, sha256: "58b0e9974ed0be8d36e61b83eca580de33e99be2f57d2e9c8feb82fb817ab985" },
  { name: "tapetwo", size: 5292, sha256: "4d2d42d7655170a285394893f65cf13810a70ba649c6265c6c0d6b6ce13a7d57" },
  { name: "volt", size: 3176, sha256: "105f748b6894cb352de4254107572235e13a12cae80be91283faf5453a981864" },
]);

const BY_NAME: ReadonlyMap<string, OfficialEngine> = new Map(OFFICIAL_ENGINES.map((e) => [e.name, e]));

/** The official engine of that file name (without `.engine`), or undefined. */
export function officialEngine(name: string): OfficialEngine | undefined {
  return BY_NAME.get(name);
}
