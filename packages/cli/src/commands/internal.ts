import type { Command } from "../command.ts";
import { rel } from "../engine/engine-dir.ts";
import { INTERNAL_REPO, linkSource, syncSource } from "../engine/sources.ts";
import { EXIT, guard, parse } from "../engine/util.ts";

const usage = `usage: opz internal [--link]

zoon's private engines (sinedied/zoon-internal, for its maintainers): clones the repository into internal/ (git-ignored)
or pulls it when it is there, then links each internal/engines/<name>/ as engines/<name> and internal/TODO.md as
TODO.md, so every command, page and skill finds them where the other engines are. The links are listed in the
repository's info/exclude, never committed: commit their changes in internal/ (git -C internal). Without access to the
repository (a fork) nothing is cloned or linked: the private engines are skipped, everything else works.

  --link    only link what internal/ holds, no clone or pull (CI checks it out itself)

env: ZOON_INTERNAL_REPO, the repository's URL (default ${INTERNAL_REPO})
exit: 0 linked or skipped, 1 a file or folder in a link's way, 2 usage`;

export default {
  summary: "clone or pull the private engines into internal/ and link them into engines/",
  usage,
  run: (args) =>
    guard(usage, () => {
      const { values } = parse(args, { link: { type: "boolean" } }, 0);
      let skipped = false;
      if (!values.link) {
        const s = syncSource("internal");
        skipped = s.action === "skipped";
        if (s.action === "skipped") {
          console.log(`internal: no access to the private engines (${s.message}): skipped`);
        } else if (s.action === "pull failed") {
          console.error(`internal: git pull failed (${s.message}): linking internal/ as it is`);
        } else if (s.action !== "not a clone") console.log(`internal: ${s.action} internal/`);
      }
      const r = linkSource("internal");
      for (const f of r.removed) console.log(`internal: removed the stale link ${rel(f)}`);
      if (r.linked.length) console.log(`internal: linked ${r.linked.map(rel).join(", ")}`);
      else if (!skipped) console.log("internal: nothing to link in internal/: the private engines are skipped");
      for (const f of r.blocked) {
        console.error(`internal: ${rel(f)} is in the way (not a link into internal/): move it, then run again`);
      }
      return r.blocked.length ? EXIT.failed : EXIT.ok;
    }),
} satisfies Command;
