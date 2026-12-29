import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountUnsaved } from "../public/unsaved-page.js";

const page = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");

test("the opening screen and script menu reach the same isolated reader without taking over the editor", () => {
  const html = page("index.html");
  for (const id of ["emptyUnsaved", "menuUnsaved"]) {
    const link = html.match(new RegExp('<a [^>]*id="' + id + '"[^>]*>'))?.[0];
    assert.match(link, /href="unsaved.html"/);
    assert.match(link, /target="_blank" rel="noopener noreferrer"/);
  }
  const scripts = [...page("unsaved.html").matchAll(/<script[^>]+src="([^"]+)"/g)];
  assert.deepEqual(scripts.map(m => m[1]), ["unsaved-page.js"]);
  assert.doesNotMatch(page("unsaved-page.js"), /innerHTML|location\.|fetch\(|\.setItem\(|\.removeItem\(/);
});

function control() {
  return {
    children: [], hidden: false, textContent: "", focus() { this.focused = true; },
    append(...values) { this.children.push(...values); },
    replaceChildren(...values) { this.children = values; },
    click() { return this.onclick(); },
  };
}

async function setup(items, extra = {}) {
  const controls = Object.fromEntries([...page("unsaved.html").matchAll(/ id="([^"]+)"/g)].map(m => [m[1], control()]));
  const doc = { getElementById: id => controls[id], createElement: control };
  const downloads = [];
  const result = { items, ...extra };
  await mountUnsaved(doc, async () => result, (blob, filename) => downloads.push({ blob, filename }));
  const buttons = () => controls.copies.children.map(li => li.children[0]);
  return { ...controls, buttons, result, downloads };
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
  assert.match(md.filename, /^script-copy-2\.md$/);
  assert.match(json.filename, /^script-copy-2\.json$/);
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
  for (const warning of [{ unavailable: true }, { invalid: 2 }, { unsupported: 1 }, { active: 3 }, { withheld: 1 }]) {
    const p = await setup([], warning);
    assert.ok(p.status.textContent);
    assert.doesNotMatch(p.status.textContent, /No unsaved/i);
  }
});
