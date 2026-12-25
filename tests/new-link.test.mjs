// TOOLS-548: a link that opens a new script with words in it (the thumbnail canvas's "Send to script editor").
// The words travel after "#", so no server sees them; the page opens them as a new browser script and clears the address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { makeNewLink, readNewLink } from "../public/new-link.js";
import { parseLink } from "../public/together/link.js";
import { SCRIPT_LIMITS } from "../public/doc.js";

const OUTLINE = "# Why my desk is a mess\n\n## 1 · Cables everywhere\n\nThree chargers, one plug.\n\n## Not placed\n\nCafé · naïve — 🎬 ok\n";

test("new-script link: the words go after #new= and come back exactly, accents and emoji too", () => {
  const link = makeNewLink("https://script.techies.tools/", OUTLINE);
  assert.match(link, /^https:\/\/script\.techies\.tools\/#new=[A-Za-z0-9_-]+$/);
  const hash = link.slice(link.indexOf("#"));
  assert.deepEqual(readNewLink(hash), { markdown: OUTLINE });
});

test("new-script link: other addresses are not new-script links", () => {
  assert.equal(readNewLink(""), null);
  assert.equal(readNewLink("#"), null);
  assert.equal(readNewLink("#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43)), null);
  assert.equal(readNewLink(undefined), null);
});

test("new-script link: a link whose words can't be read says so in plain words", () => {
  for (const hash of ["#new=%%%", "#new=" + "_w", "#new=" + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64url")]) {
    const got = readNewLink(hash);
    assert.ok(got?.error, `${hash} gives an error`);
    assert.equal(got.markdown, undefined);
    assert.match(got.error, /^This link's script can't be read/);
  }
  for (const hash of ["#new=", "#new=" + Buffer.from("  \n\n ").toString("base64url")]) {
    assert.deepEqual(readNewLink(hash), { error: "This link has no script in it." }, `${hash} has no script`);
  }
});

test("new-script link: the limit is the editor's own, counted the same way", () => {
  const exact = "# L\n\n" + "a".repeat(SCRIPT_LIMITS.markdown - 5);
  assert.equal(exact.length, SCRIPT_LIMITS.markdown);
  assert.deepEqual(readNewLink("#new=" + Buffer.from(exact).toString("base64url")), { markdown: exact });
  // Accents take two bytes and emoji four, but the limit counts characters as the editor does.
  const accents = "# L\n\n" + "é".repeat(SCRIPT_LIMITS.markdown - 5);
  assert.deepEqual(readNewLink("#new=" + Buffer.from(accents).toString("base64url")), { markdown: accents });
  const over = "# L\n\n" + "🎬".repeat(SCRIPT_LIMITS.markdown / 2);
  assert.match(readNewLink("#new=" + Buffer.from(over).toString("base64url")).error, /too long/);
});

test("new-script link: a guest's edit link wins, because the page reads the new-script part only without one", () => {
  const hash = "#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43);
  assert.ok(parseLink(hash));
  assert.equal(readNewLink(hash), null);
  // Both in one address: each reader sees its own part, so the page's `roomLink ? null :` decides (checked below).
  const both = hash + "&new=" + Buffer.from("# Hi\n").toString("base64url");
  assert.ok(parseLink(both));
  assert.deepEqual(readNewLink(both), { markdown: "# Hi\n" });
});

const APP = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

test("new-script link: the page reads it at the end of startup and whenever the part after # changes", () => {
  assert.match(APP, /import \{ readNewLink \} from "\.\/new-link\.js";/);
  const at = APP.indexOf("\nfunction openNewLink() {");
  assert.ok(at > APP.indexOf("window.__scriptEditor = {"), "read after everything openScript needs is set up");
  // A link pasted into a tab already open changes only the part after "#", which does not reload the page.
  assert.match(APP.slice(at), /\nopenNewLink\(\);\naddEventListener\("hashchange", openNewLink\);\n/);
});

// Runs the page's openNewLink with the address, the page state and openScript's answer given. `question` is a
// question on screen (the file changed on disk, or an agent wants to open a script).
function linkFixture({ hash, answer, guest = false, room = false, sharing = false, doc = null, handle = null, dirty = false, pendingDraft = null, conflict = false, question = false, kept = true }) {
  const start = APP.indexOf("\nfunction openNewLink() {") + 1;
  const calls = [];
  const sandbox = {
    roomLink: room ? {} : null, state: { guest, doc, handle, pendingDraft, conflict }, together: sharing ? { sharing: true } : null, isDirty: () => dirty,
    askingToOpen: null, persistDraft: () => kept,
    parseLink: (h) => (h.startsWith("#room=") ? {} : null), readNewLink, location: { hash, pathname: "/", search: "" },
    history: { replaceState: (_, __, url) => { calls.push(["address", url]); sandbox.location.hash = ""; } },
    // A line with its own button records the button's label and what a click on it does.
    quietLine: (text, action) => calls.push(action ? ["line", text, action[0], action[1]] : ["line", text]),
    questionOnScreen: () => question,
    addToQuestion: (text) => question && calls.push(["question", text]) > 0,
    openHandle: (h) => calls.push(["openHandle", h]),
    openScript: (args) => { calls.push(["open", args.markdown]); return answer; },
  };
  // openNewLink reads what stops an open from openBlockers, so the page's own copy of it runs too.
  const blockers = APP.indexOf("\nfunction openBlockers() {") + 1;
  vm.runInContext(APP.slice(blockers, APP.indexOf("\n}\n", blockers) + 2), vm.createContext(sandbox));
  vm.runInContext(APP.slice(start, APP.indexOf("\n}\n", start) + 2), sandbox);
  vm.runInContext("openNewLink()", sandbox);
  return calls;
}
const go = async (opts) => {
  const calls = linkFixture(opts);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return calls;
};
const linkTo = (markdown) => "#new=" + Buffer.from(markdown).toString("base64url");

test("new-script link: the words leave the address first, then open as a new script; a bad link says why", async () => {
  assert.deepEqual(await go({ hash: linkTo("# Hi\n"), answer: Promise.resolve({ result: "Opened" }) }), [["address", "/"], ["open", "# Hi\n"]]);
  assert.deepEqual(await go({ hash: "#new=%%%" }), [["address", "/"], ["line", "This link's script can't be read. Send it again."]]);
  assert.deepEqual(await go({ hash: "" }), [], "an ordinary address is left alone");
});

test("new-script link: a refused or failed open says so, with what the person can do about it", async () => {
  const words = linkTo("# Hi\n"), refused = Promise.resolve({ error: "agent-worded reason" });
  assert.deepEqual((await go({ hash: words, answer: refused })).at(-1), ["line", "Couldn't open the new script. Send it again."]);
  assert.deepEqual((await go({ hash: words, answer: Promise.reject(new Error("x")) })).at(-1), ["line", "Couldn't open the new script. Send it again."]);
  assert.deepEqual((await go({ hash: words, answer: refused, doc: {}, dirty: true })).at(-1),
    ["line", "Couldn't open the new script. Save the script open now first (Ctrl/Cmd+S), then send it again."]);
  assert.deepEqual((await go({ hash: words, answer: refused, doc: {}, handle: {}, sharing: true })).at(-1),
    ["line", "Couldn't open the new script. Stop sharing first, then send it again."]);
  // Unsaved changes waiting for Restore or Discard: the line keeps those buttons (quietLine) and says to choose.
  assert.deepEqual((await go({ hash: words, answer: refused, doc: {}, handle: {}, pendingDraft: {} })).at(-1),
    ["line", "Couldn't open the new script. Choose Restore or Discard first, then send it again."]);
  // Words the browser has no room for (TOOLS-654): sending it again alone would be refused the same way.
  assert.match((await go({ hash: words, answer: refused, doc: {}, handle: {}, kept: false })).at(-1)[1], /can't keep the unsaved words here: save them as a file first/);
  // The file-changed answer still owed with its question gone ("Open that version" found no file): the line says so.
  assert.deepEqual((await go({ hash: words, answer: refused, doc: {}, handle: {}, conflict: true })).at(-1),
    ["line", "Couldn't open the new script. The file changed on disk: open another script, then send it again."]);
});

test("new-script link: a script kept out of sight because another opened meanwhile is named in one line that opens it", async () => {
  const words = linkTo("# Hi\n"), kept = { name: "hi.md", handle: { kind: "file" } };
  for (const [listed, text] of [[true, "hi.md is in your recent scripts"], [false, "hi.md is saved in this browser, but your recent scripts couldn't list it"]]) {
    const calls = await go({ hash: words, answer: Promise.resolve({ result: "Saved", kept: { ...kept, listed } }) });
    const [kind, said, label, click] = calls.at(-1);
    assert.deepEqual([kind, said, label], ["line", text, "Open hi.md"]);
    // Its one button opens that browser script, not the computer's file picker (which can't reach it).
    click();
    assert.deepEqual(calls.at(-1), ["openHandle", kept.handle]);
  }
});

test("new-script link: a question on screen stays there, and the link's words say to answer it first", async () => {
  const words = linkTo("# Hi\n"), refused = Promise.resolve({ error: "agent-worded reason" });
  // The file changed on disk (saving waits for that answer), or an agent wants to open a script (its open waits).
  for (const question of [{ doc: {}, handle: {}, question: true }, { question: true }]) {
    const calls = await go({ hash: words, answer: refused, ...question });
    assert.ok(!calls.some(([kind]) => kind === "line"), "no line replaces the question");
    assert.deepEqual(calls.at(-1), ["question", "Couldn't open the new script. Answer the question first, then send it again."]);
    // A link that can't be read leaves the question on screen too, and so does a kept script's line.
    assert.deepEqual((await go({ hash: "#new=%%%", ...question })).at(-1), ["question", "This link's script can't be read. Send it again."]);
    const kept = await go({ hash: words, answer: Promise.resolve({ result: "Saved", kept: { name: "hi.md", listed: true, handle: {} } }), ...question });
    assert.deepEqual(kept.at(-1), ["question", "hi.md is in your recent scripts"]);
    assert.ok(!kept.some(([kind]) => kind === "line"));
  }
});

// Runs the page's line helpers (lineOnScreen, markQuestion, questionOnScreen, addToQuestion) over a fake banner and
// start-screen note.
function questionFixture() {
  const from = APP.indexOf("\nfunction lineOnScreen(");
  const to = APP.indexOf("\n}\n", APP.indexOf("\nfunction addToQuestion(")) + 3;
  assert.ok(from > 0 && to > from);
  const banner = { hidden: true, span: { textContent: "", dataset: {} } };
  const note = { hidden: true, span: { textContent: "", dataset: {} } };
  const line = (el) => ({ get hidden() { return el.hidden; }, querySelector: () => el.span });
  const sandbox = { $: (sel) => line(sel === "#banner" ? banner : note) };
  vm.runInContext(APP.slice(from + 1, to).replace("const questionOnScreen", "var questionOnScreen"), vm.createContext(sandbox));
  const run = (code) => vm.runInContext(code, sandbox);
  // A new line on screen is a new span, as showBanner and emptyNote make one.
  const show = (el, text) => { [banner.hidden, note.hidden] = [el !== banner, el !== note]; el.span = { textContent: text, dataset: {} }; };
  return { banner, note, run, show };
}

test("new-script link: words added to a question keep it and its buttons, and a second link's words replace the first's", () => {
  const { banner, note, run, show } = questionFixture();
  show(banner, "The file changed on disk at 10:42");
  run("markQuestion()");
  assert.equal(run("questionOnScreen()"), true);
  assert.equal(run("addToQuestion('First. Send it again.')"), true);
  assert.equal(banner.span.textContent, "The file changed on disk at 10:42 · First. Send it again");
  run("addToQuestion('Second.')");
  assert.equal(banner.span.textContent, "The file changed on disk at 10:42 · Second");
  // On the start screen an agent's wants-to-open line is the empty screen's note.
  show(note, "Claude wants to open notes.md");
  run("markQuestion()");
  run("addToQuestion('Third.')");
  assert.equal(note.span.textContent, "Claude wants to open notes.md · Third");
});

test("new-script link: a line shown over a question is not a question, so the link's own line takes its place", () => {
  const { banner, run, show } = questionFixture();
  assert.equal(run("addToQuestion('x')"), false, "nothing on screen");
  show(banner, "The file changed on disk at 10:42");
  run("markQuestion()");
  // "Open that version" hides the question while the file is read again; another line replaces it.
  show(banner, "Couldn't save hi.md");
  assert.equal(run("questionOnScreen()"), false);
  assert.equal(run("addToQuestion('x')"), false);
  assert.equal(banner.span.textContent, "Couldn't save hi.md");
});

test("new-script link: both questions are marked when they are shown", () => {
  const conflict = APP.slice(APP.indexOf("\nfunction askConflict("), APP.indexOf("\n}\n", APP.indexOf("\nfunction askConflict(")));
  assert.match(conflict, /showBanner\(`The file changed on disk at[^]*\]\);\n  markQuestion\(\);/);
  assert.match(APP, /\n    conflict: \(at\) => askConflict\(at\),\n/);
  assert.match(APP, /else emptyNote\(text, \[\["Open", open\], \["Not now", notNow\]\]\);\n  markQuestion\(\);\n  line = lineSeq;/);
});

// Runs the page's quietLine with the open script and the banner faked.
function quietFixture({ doc = {}, pendingDraft = null }) {
  const from = APP.indexOf("\nfunction quietLine(");
  const calls = [];
  const sandbox = {
    state: { doc, pendingDraft },
    showBanner: (text, buttons) => calls.push(["banner", text, buttons]), emptyNote: (text, buttons) => calls.push(["note", text, buttons]),
    hideBanner: () => calls.push(["hide"]), openFile: () => calls.push(["openFile"]), restoreDraft: () => {}, discardDraft: () => {},
  };
  vm.runInContext(APP.slice(from + 1, APP.indexOf("\n}\n", from) + 2), vm.createContext(sandbox));
  return { calls, run: (code) => vm.runInContext(code, sandbox) };
}

test("quiet line: with the Restore/Discard choice open it keeps those buttons, with no full stop before the waiting part", () => {
  const { calls, run } = quietFixture({ pendingDraft: {} });
  run("quietLine('hi.md is in your recent scripts.', ['Open hi.md', () => {}])");
  const [kind, text, buttons] = calls.at(-1);
  assert.deepEqual([kind, text, [...buttons].map(([label]) => label)],
    ["banner", "hi.md is in your recent scripts · Unsaved changes are still waiting", ["Restore", "Discard", "Open hi.md"]]);
});

test("quiet line: over an open script its button hides the line, then does what it says", () => {
  const { calls, run } = quietFixture({});
  run("quietLine('This link\\'s script can\\'t be read. Send it again.')");
  const [kind, text, [[label, click]]] = calls.at(-1);
  assert.deepEqual([kind, text, label], ["banner", "This link's script can't be read. Send it again.", "Open a script"]);
  click();
  assert.deepEqual(calls.slice(-2), [["hide"], ["openFile"]]);
  // On the start screen it is the empty screen's note.
  const start = quietFixture({ doc: null });
  start.run("quietLine('x')");
  assert.equal(start.calls.at(-1)[0], "note");
});

test("new-script link: a guest's tab, or an address that is also an edit link, ignores it and keeps the address", async () => {
  const words = linkTo("# Hi\n");
  assert.deepEqual(await go({ hash: words, guest: true }), []);
  assert.deepEqual(await go({ hash: words, room: true }), []);
  assert.deepEqual(await go({ hash: "#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43) + "&" + words.slice(1) }), []);
});

test("new script from words: the open counter is wired into loadText", () => {
  // Both "meanwhile" checks rely on it; the vm tests replace openedNow, so this checks the real one.
  const from = APP.indexOf("\nfunction loadText(");
  assert.ok(from > 0);
  assert.match(APP.slice(from, APP.indexOf("\n}\n", from)), /\n  opens\+\+;\n/);
  assert.match(APP, /\nconst openedNow = \(\) => opens;\n/);
});

test("new script from words: a script the person opened meanwhile is never replaced", () => {
  // openScript waits for the names in use and the browser copy; a click on New script or Reopen in that gap wins,
  // and the new script waits in the recent scripts instead (TOOLS-548 review: the link opens right at page load).
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const from = app.indexOf("async function openScript(");
  const body = app.slice(from, app.indexOf("\n}\n", from));
  const branch = body.slice(body.indexOf("if (args.markdown != null) {"));
  assert.match(branch, /const was = openedNow\(\);/);
  const waits = branch.indexOf("await createBrowserScript(");
  const keep = branch.indexOf("if (made && (!safe || openedNow() !== was)) {");
  const refuse = branch.indexOf("if (openedNow() !== was) return { error:");
  const loads = [branch.indexOf("loadText(args.markdown, { name, handle: made.handle"), branch.indexOf("loadText(args.markdown, { name });")];
  assert.ok(waits > 0 && keep > waits && refuse > keep, "checked after the waits: a browser copy is kept, an unsaved one refused");
  assert.match(branch.slice(keep, refuse), /await remember\(made\.handle, true\)/, "the kept copy waits in the recent scripts");
  for (const at of loads) assert.ok(at > refuse, "both checks come before anything is opened");
});
