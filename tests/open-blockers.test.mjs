// What stops another script from opening now (openBlockers in app.js). Three places ask it: the agent's open_script,
// the Open button on an agent's "wants to open" line, and the new-script link. Each keeps its own order and words;
// the list of blockers is written once, so a new one reaches all three.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const APP = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

function functionSource(name) {
  const start = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(APP)?.index;
  assert.notEqual(start, undefined, name);
  return APP.slice(start, APP.indexOf("\n}", start) + 2);
}

// The page's own openBlockers, busyChoice and openScript, run on plain values. `doc` is whether a script is open.
function page({ asking = null, sharing = false, doc = false, handle = false, pendingDraft = false, conflict = false, dirty = false } = {}) {
  const dirtyReads = [];
  const sandbox = {
    askingToOpen: asking,
    together: sharing ? { sharing: true } : null,
    state: { name: "a.md", doc: doc ? {} : null, handle: handle ? {} : null, pendingDraft: pendingDraft ? {} : null, conflict },
    isDirty: () => (dirtyReads.push(1), dirty),
  };
  vm.runInContext(["openBlockers", "busyChoice", "openScript"].map(functionSource).join("\n"), vm.createContext(sandbox));
  return { run: (code) => vm.runInContext(code, sandbox), dirtyReads };
}
const blockersOf = (opts) => ({ ...page(opts).run("openBlockers()") });

test("open blockers: nothing holds on an empty page, and with no script open only an agent's question and sharing count", () => {
  assert.deepEqual(blockersOf(), { asking: false, sharing: false, draft: false, conflict: false, unsaved: false });
  // A Restore/Discard choice or a changed file left from a script that is no longer open stops nothing.
  assert.deepEqual(blockersOf({ pendingDraft: true, conflict: true, dirty: true }), { asking: false, sharing: false, draft: false, conflict: false, unsaved: false });
  assert.deepEqual(blockersOf({ asking: "b.md", sharing: true }), { asking: true, sharing: true, draft: false, conflict: false, unsaved: false });
});

test("open blockers: every blocker that holds is named, not only the first", () => {
  assert.deepEqual(blockersOf({ asking: "b.md", sharing: true, doc: true, pendingDraft: true, conflict: true, dirty: true }),
    { asking: true, sharing: true, draft: true, conflict: true, unsaved: true });
});

test("open blockers: unsaved means a script with no file and changes; one with a file is saved on the way out", () => {
  assert.equal(blockersOf({ doc: true, dirty: true }).unsaved, true);
  assert.equal(blockersOf({ doc: true, dirty: false }).unsaved, false);
  const withFile = page({ doc: true, handle: true, dirty: true });
  assert.equal(withFile.run("openBlockers()").unsaved, false);
  assert.equal(withFile.dirtyReads.length, 0, "a script with a file is never compared with its saved text");
});

test("open blockers: the agent's open_script says the first in its own order: question, sharing, Restore or Discard, changed file, no file", async () => {
  const all = { asking: "b.md", sharing: true, doc: true, pendingDraft: true, conflict: true, dirty: true };
  const said = async (opts) => (await page(opts).run("openScript({ markdown: '# Hi' }, { name: 'Claude' })")).error;
  assert.match(await said(all), /^The editor is waiting for the person to answer whether to open b\.md\./);
  assert.match(await said({ ...all, asking: null }), /^The person is sharing this script with others/);
  assert.match(await said({ ...all, asking: null, sharing: false }), /^The editor is waiting for the person to choose Restore or Discard/);
  assert.match(await said({ ...all, asking: null, sharing: false, pendingDraft: false }), /^The script's file changed on disk/);
  assert.match(await said({ doc: true, dirty: true }), /^The script open now \(a\.md\) is not saved yet\./);
});

test("open blockers: the agent's other tools wait only for a question on screen, never for sharing or a script with no file", () => {
  assert.equal(page({ sharing: true, doc: true, dirty: true }).run("busyChoice()"), "");
  assert.match(page({ doc: true, pendingDraft: true, conflict: true }).run("busyChoice()"), /Restore or Discard/);
  assert.match(page({ doc: true, conflict: true }).run("busyChoice()"), /changed on disk/);
});

test("open blockers: the three places that open a script read them from openBlockers, not from the page's state", () => {
  const openScript = functionSource("openScript");
  const askLine = openScript.slice(openScript.indexOf("const open = async () => {"));
  const linkFailed = functionSource("openNewLink");
  for (const [where, source] of [["open_script's checks", openScript.slice(0, openScript.indexOf("if (args.markdown != null)"))],
    ["the Open button", askLine.slice(0, askLine.indexOf("\n  };"))], ["the new-script link", linkFailed]]) {
    for (const read of ["state.pendingDraft", "state.conflict", "together?.sharing", "isDirty(", "askingToOpen"]) {
      assert.ok(!source.includes(read), `${where} reads ${read} itself`);
    }
    assert.ok(source.includes("openBlockers()"), `${where} asks openBlockers`);
  }
});
