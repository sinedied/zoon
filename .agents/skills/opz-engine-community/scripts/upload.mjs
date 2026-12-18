// Uploads images to GitHub's user attachments against a repository you can push to (your fork), and prints the
// Markdown that embeds them: the fallback when `gh pr create --attach` is refused on zoon-community (no push access
// there). Usage: node upload.mjs --repo OWNER/REPO <file.png>... Uses gh's login (gh auth token). Prints JSON.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const usage = "usage: node upload.mjs --repo OWNER/REPO <file.png>...";
let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { repo: { type: "string" } } });
} catch (e) {
  console.error(`${e.message}\n${usage}`);
  process.exit(2);
}
const repo = parsed.values.repo;
const files = parsed.positionals;
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || files.length === 0) {
  console.error(usage);
  process.exit(2);
}
const MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
for (const f of files) {
  if (!fs.existsSync(f)) {
    console.error(`no ${f}`);
    process.exit(2);
  }
  if (!MIME[path.extname(f).toLowerCase()]) {
    console.error(`${f}: only images (${Object.keys(MIME).join(", ")})`);
    process.exit(2);
  }
}

const gh = (args) => execFileSync("gh", args, { encoding: "utf8" }).trim();
let token;
let repoId;
try {
  token = gh(["auth", "token", "--hostname", "github.com"]);
  repoId = gh(["api", `repos/${repo}`, "--hostname", "github.com", "--jq", ".id"]);
} catch (e) {
  console.error(`gh could not read ${repo} (gh auth login?): ${String(e.message).split("\n")[0]}`);
  process.exit(1);
}
if (!/^\d+$/.test(repoId)) {
  console.error(`no repository id for ${repo}`);
  process.exit(1);
}

const out = [];
for (const file of files) {
  const name = path.basename(file);
  const query = new URLSearchParams({
    name,
    content_type: MIME[path.extname(file).toLowerCase()],
    repository_id: repoId,
  });
  const res = await fetch(`https://uploads.github.com/user-attachments/assets?${query}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: fs.readFileSync(file),
  });
  const text = await res.text();
  let url;
  try {
    url = JSON.parse(text).url;
  } catch {
    url = undefined;
  }
  if (!res.ok || typeof url !== "string" || !url.startsWith("https://")) {
    console.error(`${file}: upload failed (${res.status}): ${text.slice(0, 300)}`);
    process.exit(1);
  }
  const alt = name
    .replace(/\.[a-z]+$/i, "")
    .replace(/[-_]/g, " ")
    .replace(/[[\]\\]/g, "");
  out.push({ file, url, markdown: `![${alt}](${url})` });
}
console.log(JSON.stringify(out, null, 2));
