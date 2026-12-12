// The preview at https://preview-script.techies.tools: `build` prepares its files, `check COMMIT` confirms it serves them.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ADDRESS = "https://preview-script.techies.tools/";
const ASSETS = ".wrangler/preview-assets";
const LIVE_HOST = /\bscript\.techies\.tools/g, PREVIEW_HOST = "preview-script.techies.tools";

export function label(sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Expected the full Git commit ID");
  return `<small class="preview-version" title="${sha}">Preview ${sha.slice(0, 8)}</small>`;
}

export function previewPage(html, sha) {
  const slot = "</header>";
  if (html.split(slot).length !== 2) throw new Error("index.html needs exactly one top bar (</header>)");
  return html.replace(slot, label(sha) + slot).replace(LIVE_HOST, PREVIEW_HOST);
}

export function previewHeaders(headers) {
  if (!headers.startsWith("/*\n") || !headers.includes("wss://script.techies.tools")) throw new Error("public/_headers changed; update the preview build");
  return headers.replace("/*\n", "/*\n  X-Robots-Tag: noindex\n").replace(LIVE_HOST, PREVIEW_HOST);
}

function build() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const sha = git("rev-parse", "HEAD").trim();
  if (process.env.GITHUB_SHA && sha !== process.env.GITHUB_SHA) throw new Error("The checkout is not the tested commit");
  git("diff", "--exit-code", "--stat", "HEAD", "--", "public", "worker", "wrangler.jsonc", "scripts/preview.mjs");
  rmSync(ASSETS, { recursive: true, force: true });
  for (const file of git("ls-files", "-z", "public/").split("\0").filter(Boolean)) {
    const target = join(ASSETS, file.slice("public/".length));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(file, target);
  }
  const change = (name, fn) => writeFileSync(join(ASSETS, name), fn(readFileSync(join(ASSETS, name), "utf8")));
  change("index.html", (html) => previewPage(html, sha));
  change("_headers", previewHeaders);
  change("samples/demo-good-script.md", (text) => text.replace(LIVE_HOST, PREVIEW_HOST));
}

export async function verify(response, sha) {
  if (response.status !== 200) throw new Error(`The preview answered ${response.status}`);
  if (response.headers.get("X-Robots-Tag") !== "noindex") throw new Error("The preview is missing its noindex header");
  if (!(await response.text()).includes(label(sha))) throw new Error(`The preview is not serving ${sha}`);
}

async function check(sha) {
  label(sha);
  for (let attempt = 1; ; attempt++) {
    try {
      await verify(await fetch(ADDRESS, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10000) }), sha);
      console.log(`Preview ready: ${sha}`);
      return;
    } catch (error) {
      if (attempt === 12) throw error;
      await delay(5000);
    }
  }
}

// Not `import.meta.main`: Node 24.0 and 24.1 lack it, and the command would do nothing and still succeed.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, sha] = process.argv.slice(2);
  if (command === "build") build();
  else if (command === "check") await check(sha);
  else throw new Error("Usage: node scripts/preview.mjs build | check COMMIT");
}
