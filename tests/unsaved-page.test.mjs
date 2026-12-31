import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { previewHeaders, previewPage } from "../scripts/preview.mjs";
import { checkReaderAssets, checkReaderLinks } from "./unsaved-assets.mjs";
import { fixture, openReader } from "./unsaved-controls.mjs";

const page = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");

test("the opening screen and script menu reach the same isolated reader without taking over the editor", () => {
  checkReaderLinks(page("index.html"));
  const scripts = [...page("unsaved.html").matchAll(/<script[^>]+src="([^"]+)"/g)];
  assert.deepEqual(scripts.map(m => m[1]), ["unsaved-page.js"]);
  assert.doesNotMatch(page("unsaved-page.js"), /innerHTML|location\.|fetch\(|\.setItem\(|\.removeItem\(/);
});

async function setup(items, extra = {}) {
  const result = { items, ...extra };
  return { ...await openReader(async () => result), result };
}

const words = "# <img onerror=alert()>\r\n\r\n" + "e\u0301 🐝 ".repeat(6000) + "\n";
const name = "<b>untrusted.md</b>";
const payload = { name, text: words, asks: [{ id: "ask", answer: { kind: "note", text: "Other tab" } }],
  flags: { B4: true }, link: { name: "Shots", list: ["B4"] } };
const item = data => ({ name, kind: "choice", read: async () => structuredClone(data) });

test("no default choice, exact words and separate details, both copies still available after export", async () => {
  const p = await setup([item({ ...payload, text: "First" }), item(payload)]);
  assert.equal(p.preview.hidden, true);
  assert.equal(p.buttons().length, 2);
  assert.equal(p.downloads.length, 0);
  await p.buttons()[1].click();
  assert.equal(p.words.textContent, words);
  assert.match(p.heading.textContent, /<b>untrusted.md<\/b>/);
  assert.match(p.notes.textContent, /Other tab/);
  assert.equal(p.preview.hidden, false);
  await p.markdown.click();
  await p.details.click();
  assert.equal(p.downloads.length, 2);
  const [md, json] = p.downloads;
  assert.equal(md.filename, "-b-untrusted.md--b- (copy 2).md");
  assert.equal(json.filename, "-b-untrusted.md--b- (copy 2).json");
  assert.ok(Buffer.from(await md.blob.arrayBuffer()).equals(Buffer.from(words)));
  assert.deepEqual(JSON.parse(await json.blob.text()), payload);
  await p.back.click();
  assert.equal(p.buttons().length, 2);
  await p.buttons()[0].click();
  assert.equal(p.words.textContent, "First");
});

test("a missing or changed copy blocks both kinds of download and clears the old preview", async () => {
  for (const action of ["markdown", "details"]) {
    const chosen = item(payload);
    const p = await setup([chosen]);
    await p.buttons()[0].click();
    chosen.read = async () => null;
    await p[action].click();
    assert.equal(p.downloads.length, 0);
    assert.equal(p.preview.hidden, true);
    assert.equal(p.words.textContent, "");
    assert.match(p.status.textContent, /changed|read/i);
  }
});

test("a refresh cancels a late selection or download", async () => {
  for (const exporting of [false, true]) {
    const chosen = item(payload);
    const p = await setup([chosen]);
    if (exporting) await p.buttons()[0].click();
    const deferred = Promise.withResolvers();
    chosen.read = () => deferred.promise;
    const pending = exporting ? p.markdown.click() : p.buttons()[0].click();
    p.result.items = [];
    await p.refresh.click();
    deferred.resolve(payload);
    await pending;
    assert.equal(p.preview.hidden, true);
    assert.equal(p.downloads.length, 0);
    assert.equal(p.buttons().length, 0);
  }
});

test("two quick downloads both arrive, and Back still cancels one on its way", async () => {
  for (const cancel of [false, true]) {
    const chosen = item(payload), p = await setup([chosen]);
    await p.buttons()[0].click();
    const gate = Promise.withResolvers();
    chosen.read = () => gate.promise;
    const pending = [p.markdown.click(), p.details.click()];
    if (cancel) p.back.click();
    gate.resolve(payload);
    await Promise.all(pending);
    assert.deepEqual(p.downloads.map(d => d.filename.split(".").at(-1)), cancel ? [] : ["md", "json"]);
  }
});

test("a download is named after its script, also when the name cannot be a file name", async () => {
  for (const [title, file] of [["Launch talk.md", "Launch talk (copy 1).md"], ["notes.v2.markdown", "notes.v2 (copy 1).md"],
    ["../a:b\\c?.txt", "-a-b-c- (copy 1).md"], [".md", "script (copy 1).md"], ["🐝".repeat(200), "🐝".repeat(50) + " (copy 1).md"]]) {
    const p = await setup([{ ...item(payload), name: title }]);
    await p.buttons()[0].click();
    await p.markdown.click();
    assert.equal(p.downloads[0].filename, file);
  }
});

test("Refresh keeps the focus, and opening the page takes none", async () => {
  const p = await setup([item(payload)]);
  assert.ok(!p.refresh.focused);
  await p.refresh.click();
  assert.ok(p.refresh.focused);
});

test("the page takes the light or dark theme chosen in the editor and never writes it", async () => {
  const cookies = [], root = { dataset: {} };
  const parts = {};
  const node = () => ({ replaceChildren() {}, append() {}, focus() {} });
  globalThis.document = { documentElement: root, dispatchEvent() {}, getElementById: id => parts[id] ??= node(), createElement: node,
    get cookie() { return "techies_theme=dark"; }, set cookie(v) { cookies.push(v); } };
  globalThis.window = { addEventListener() {} };
  try { await import("../public/unsaved-page.js?theme"); } finally { delete globalThis.document; delete globalThis.window; }
  assert.equal(root.dataset.theme, "dark");
  assert.deepEqual(cookies, []);
});

test("a browser that refuses cookies still gets the list, in the system's theme", async () => {
  const root = { dataset: {} }, parts = {};
  const node = () => ({ replaceChildren() {}, append() {}, focus() {}, textContent: "" });
  globalThis.document = { documentElement: root, dispatchEvent() {}, getElementById: id => parts[id] ??= node(), createElement: node,
    get cookie() { throw new DOMException("Refused", "SecurityError"); } };
  globalThis.window = { addEventListener() {} };
  try {
    await import("../public/unsaved-page.js?refused");
    for (let i = 0; i < 20 && parts.status?.textContent !== "Couldn’t read all copies."; i++) await new Promise(r => setTimeout(r, 5));
  } finally { delete globalThis.document; delete globalThis.window; }
  assert.equal(parts.status.textContent, "Couldn’t read all copies.");
  assert.deepEqual(root.dataset, {});
});

test("choosing Unsaved changes in the script menu closes the menu and leaves the link to the browser", () => {
  const line = page("app.js").split("\n").find(l => l.startsWith('$("#menuUnsaved")'));
  assert.ok(line, "the link has no listener");
  let closed = 0, chosen;
  const $ = id => id === "#scriptMenu" ? { hidePopover() { closed++; } } : { addEventListener(type, run) { if (id === "#menuUnsaved" && type === "click") chosen = run; } };
  new Function("$", line)($);
  chosen({ preventDefault() { assert.fail("the page would not open"); } });
  assert.equal(closed, 1);
});

test("notes without words and unpaired surrogates get no misleading Markdown download", async () => {
  for (const text of [null, "\ud800"]) {
    const p = await setup([item({ ...payload, text })]);
    await p.buttons()[0].click();
    assert.equal(p.markdown.hidden, true);
    await p.details.click();
    assert.deepEqual(JSON.parse(await p.downloads[0].blob.text()), { ...payload, text });
  }
});

test("incomplete, active and unreadable copies are not reported as an empty list", async () => {
  for (const warning of [{ unavailable: true }, { invalid: 2 }, { unsupported: 1 }, { active: 3 }]) {
    const p = await setup([], warning);
    assert.ok(p.status.textContent);
    assert.doesNotMatch(p.status.textContent, /No unsaved/i);
  }
});

test("a date is shown only when it is one", async () => {
  const last = 8.64e15;
  const p = await setup([last, last + 1, Number.MAX_SAFE_INTEGER].map(at => ({ ...item(payload), at })));
  assert.deepEqual(p.buttons().map(b => b.children[1].textContent), ["Copy 1 · " + new Date(last).toLocaleString(), "Copy 2", "Copy 3"]);
});

test("the preview keeps both recovery links and every reader dependency", () => {
  const files = {
    "index.html": previewPage(page("index.html"), "a".repeat(40)),
    "_headers": previewHeaders(page("_headers")),
  };
  checkReaderAssets(file => files[file] ?? page(file));
});

test("an open copy shows its words and notes, never code", async () => {
  const note = { id: "n", answer: { kind: "note", text: "Check this" } };
  const page = await openReader(fixture([], [["draft:a.md", { text: "Words", at: 1, asks: [note], broll: { B1: true } }]]).scan);
  await page.buttons()[0].click();
  assert.equal(page.words.textContent + "|" + page.notes.textContent, "Words|Check this");
  for (const [id, part] of Object.entries(page)) assert.doesNotMatch(part.textContent ?? "", /[{}]/, id);
});
