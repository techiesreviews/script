import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { label, previewHeaders, previewPage, verify } from "../scripts/preview.mjs";

// TOOLS-601: https://preview-script.techies.tools shows the newest tested commit of dev, with its own data.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const config = JSON.parse(read("wrangler.jsonc").replace(/^\s*\/\/.*$/gm, ""));
const index = read("public/index.html"), headers = read("public/_headers");
const sha = "0123456789abcdef0123456789abcdef01234567";
const LIVE = /(?<!preview-)script\.techies\.tools/;

test("preview: its own Worker, address and data, and nothing of the live one", () => {
  const { preview } = config.env;
  assert.equal(preview.name, "script-editor-preview");
  assert.deepEqual(preview.routes, [{ pattern: "preview-script.techies.tools", custom_domain: true }]);
  assert.equal(preview.workers_dev, false);
  assert.equal(preview.preview_urls, false);
  // A binding with a script_name would reach another Worker's objects; without it they belong to this Worker.
  assert.deepEqual(preview.durable_objects, config.durable_objects);
  assert.ok(config.durable_objects.bindings.every((b) => !("script_name" in b)));
  assert.equal(preview.assets.directory, "./.wrangler/preview-assets");
  assert.equal(preview.assets.binding, config.assets.binding);
  assert.deepEqual(preview.assets.run_worker_first, config.assets.run_worker_first);
  assert.equal(preview.build.command, "node scripts/preview.mjs build");
});

test("live: the same Worker, address and files as before, with no preview build", () => {
  assert.equal(config.name, "script-editor");
  assert.deepEqual(config.routes, [{ pattern: "script.techies.tools", custom_domain: true }]);
  assert.equal(config.workers_dev, true);
  assert.equal(config.assets.directory, "./public");
  assert.equal(config.build, undefined);
  assert.doesNotMatch(index, /preview/i);
  assert.doesNotMatch(headers, /preview|noindex/i);
});

test("preview: the page says Preview and its version in the top bar, and never names the live address", () => {
  const page = previewPage(index, sha);
  const top = page.slice(page.indexOf('<header class="top">'), page.indexOf("</header>"));
  assert.ok(top.includes(`<small class="preview-version" title="${sha}">Preview 01234567</small>`));
  assert.doesNotMatch(page, LIVE);
  assert.throws(() => previewPage("<main></main>", sha), /top bar/);
  assert.throws(() => label("0123456"), /full Git commit/);
});

test("preview: stays out of search engines, talks only to itself, keeps the live security headers", () => {
  const out = previewHeaders(headers);
  assert.match(out, /^\/\*\n {2}X-Robots-Tag: noindex$/m);
  assert.match(out, /connect-src 'self' wss:\/\/preview-script\.techies\.tools data:;/);
  assert.doesNotMatch(out, LIVE);
  const undo = out.replace("  X-Robots-Tag: noindex\n", "").replace("wss://preview-script.", "wss://script.");
  assert.equal(undo, headers);
  assert.throws(() => previewHeaders("/*\n"), /_headers/);
  // A blocked crawler never sees noindex, so robots.txt must let it read the pages.
  assert.match(read("public/robots.txt"), /^Allow: \/$/m);
});

test("preview check: only the new version, with noindex, passes", async () => {
  const answer = (version, init = {}) => new Response(previewPage(index, version), { headers: { "X-Robots-Tag": "noindex" }, ...init });
  await verify(answer(sha), sha);
  await assert.rejects(verify(answer("f".repeat(40)), sha), /not serving/);
  await assert.rejects(verify(answer(sha, { headers: {} }), sha), /noindex/);
  await assert.rejects(verify(answer(sha, { status: 503 }), sha), /503/);
});

test("workflow: only a tested push to dev updates the preview, at that commit, then it is checked", () => {
  const workflow = read(".github/workflows/checks.yml");
  const [unit, preview] = workflow.split(/^ {2}preview:\n/m);
  assert.ok(preview, "there is a preview job");
  assert.doesNotMatch(unit, /\{\{ secrets\.|wrangler/, "the tests, and so pull requests, get no secrets");
  assert.match(preview, /^ {4}needs: unit$/m);
  assert.match(preview, /^ {4}if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/dev'$/m);
  assert.match(preview, /ref: \$\{\{ github\.sha \}\}\n\s+persist-credentials: false/);
  const order = ["Preview unchanged. Missing GitHub Actions secrets", "actions/checkout@", "git ls-remote --exit-code origin refs/heads/dev", "deploy --env preview", 'scripts/preview.mjs check "$GITHUB_SHA"'].map((s) => preview.indexOf(s));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), order.join(" "));
  assert.equal(preview.match(/if: steps\.tip\.outputs\.current == 'true'/g)?.length, 2, "a newer commit on dev stops the deploy and the check");
  assert.doesNotMatch(preview, /continue-on-error|script-editor(?!-preview)/);
  for (const line of workflow.split("\n").filter((l) => /wrangler" /.test(l))) assert.match(line, /--env preview/);
});
