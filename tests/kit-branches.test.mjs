import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Step O (kitchen 89/90): changes land on dev and main only takes dev; the docs agents read say the same.
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("kit.json lands on dev, releases to main, and the docs agree", () => {
  assert.deepEqual(JSON.parse(read("scripts/agents/kit.json")).branches, { land: "dev", release: "main", ci: "dev" });
  for (const doc of ["AGENTS.md", "docs/agents/kitchen-extras.md"]) {
    const text = read(doc);
    assert.match(text, /lands? on `dev`/, doc);
    assert.match(text, /kit pr --release --base main`/, doc);
    assert.doesNotMatch(text, /lands? in `main`|[Ll]anding branch `main`/, doc);
    assert.match(text, /`kit deploy` runs from `main` after the release|kit deploy`, run from `main` after the release/, doc);
    assert.match(text, /starts with `(scripts\/agents\/)?kit release-check`/, doc);
  }
});

// The GitHub workflow runs the same unit tests as the kit, on every pull request and on pushes to dev. Those tests get no secrets; only the preview job does (tests/preview.test.mjs).
test("the GitHub checks workflow runs the kit's test command on pull requests and on dev", () => {
  const workflow = read(".github/workflows/checks.yml");
  assert.ok(workflow.split("\n").some(line => line.trim() === `- run: ${JSON.parse(read("scripts/agents/kit.json")).checks.test}`));
  assert.match(workflow, /^on:\n {2}push:\n {4}branches: \[dev\]\n {2}pull_request:\n/m);
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.doesNotMatch(workflow.split("\n  preview:\n")[0], /\{\{ secrets\.|wrangler/);
});

// The deploy script itself, run with a stub kit and a stub npx: only the commit Lex tried reaches wrangler (TOOLS-601).
const deployScript = fileURLToPath(new URL("../scripts/agents/project.d/deploy", import.meta.url));
const runDeploy = (t, { checkStatus = 0, liveStatus = 0, args, after } = {}) => {
  const root = mkdtempSync(join(tmpdir(), "script-deploy-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...a) => {
    const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const put = (path, body, mode) => { mkdirSync(join(root, path, ".."), { recursive: true }); writeFileSync(join(root, path), body); if (mode) chmodSync(join(root, path), mode); };
  git("init", "-q");
  put(".gitignore", "*.log\n/bin/\n/scripts/\n/kit-args\n/wrangler-ran\n");
  put("public/index.html", "tried\n");
  git("add", ".");
  git("commit", "-qm", "tried");
  const tried = git("rev-parse", "HEAD");
  after?.({ git, put });
  put("scripts/agents/kit", `#!/bin/sh\necho "$@" > "${join(root, "kit-args")}"; echo "RESULT: ${checkStatus ? "fail" : "ok"} release-check: stub"; exit ${checkStatus}\n`, 0o755);
  const marker = join(root, "wrangler-ran");
  put("bin/npx", `#!/bin/sh\necho "$* | $(ls public | tr '\\n' ' ')" >> "${marker}"\ncase "$*" in *" deployments status "*) exit ${liveStatus};; esac\necho "https://script-editor.example.workers.dev"\n`, 0o755);
  const result = spawnSync(deployScript, args ?? [tried], { encoding: "utf8", env: { ...process.env, KIT_ROOT: root, PATH: `${join(root, "bin")}:${process.env.PATH}` } });
  const text = (path) => existsSync(path) ? readFileSync(path, "utf8").trim() : null;
  return { result, tried, wrangler: text(marker)?.split("\n") ?? [], kitArgs: text(join(root, "kit-args")), last: result.stdout.trimEnd().split("\n").at(-1) };
};

test("kit deploy stops before wrangler when kit release-check fails", t => {
  const { result, wrangler, last } = runDeploy(t, { checkStatus: 1 });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(last, /^RESULT: fail deploy: release-check/);
  assert.deepEqual(wrangler, []);
});

test("kit deploy shows the live version first, then uploads exactly the tried commit to the live Worker", t => {
  // main's merge commit is newer than the tried commit but holds the same files.
  const { result, tried, wrangler, kitArgs, last } = runDeploy(t, { after: ({ git, put }) => { git("commit", "-qm", "release", "--allow-empty"); put("public/debug.log", "ignored by git\n"); } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(kitArgs, "release-check");
  assert.equal(wrangler.length, 2);
  assert.match(wrangler[0], /deployments status --env {2}--name script-editor/);
  assert.equal(wrangler[1].split(" wrangler@")[1].replace(/^\S+ /, ""), `deploy --env  --name script-editor --message ${tried} | index.html`);
  assert.match(last, new RegExp(`^RESULT: ok deploy ${tried} https://script\\.techies\\.tools`));
});

test("kit deploy refuses when main holds anything else than the tried commit", t => {
  const { result, wrangler, last } = runDeploy(t, { after: ({ git, put }) => { put("public/index.html", "newer\n"); git("commit", "-qam", "newer"); } });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(last, "RESULT: fail deploy: main is not the commit Lex tried");
  assert.deepEqual(wrangler, []);
});

test("kit deploy stops when it can't show the version to go back to", t => {
  const { result, wrangler, last } = runDeploy(t, { liveStatus: 1 });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(last, /^RESULT: fail deploy: no live version/);
  assert.equal(wrangler.length, 1);
});

test("kit deploy needs the full commit ID and nothing else", t => {
  for (const args of [[], ["0123456"], ["--waive", "x"], ["0".repeat(40), "x"]]) {
    const { result, wrangler, kitArgs, last } = runDeploy(t, { args });
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.equal(last, "RESULT: fail deploy: usage");
    assert.equal(kitArgs, null);
    assert.deepEqual(wrangler, []);
  }
});
