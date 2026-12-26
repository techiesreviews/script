#!/usr/bin/env node
// Browser check for TOOLS-308: every way the editor saves a script, as it works on `dev` before saving moved into one
// module (and after: these checks must pass unchanged). Real typing and clicks over CDP at 1280 px.
// Files on the computer are stood in for by a folder "disk" in the browser's private file system: the page's
// `showOpenFilePicker` and `showSaveFilePicker` hand back real FileSystemFileHandles there, which the check reads back.
// Writes can be slowed down or refused per file name (window.__slow / window.__fail) to catch saves that cross, and
// the read of a file's time right after a write can be slowed down (window.__slowTime), which is where another tab's
// save once slipped in.
// Start the Worker with its assets first (`npx --yes wrangler@4 dev --port <port>`; Share to edit needs its rooms) and a
// headless Chrome, then: node scripts/smoke-saving.mjs <base URL> <Chrome debugging port>
// Its traffic goes to the base URL and the debugging port only.
const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const PORT = process.argv[3] || "9222";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "ok" : "FAIL"} ${label}${extra !== "" && !ok ? ` (${extra})` : ""}`);
  if (!ok) failures++;
};

const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
const cdp = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { cdp.addEventListener("open", resolve); cdp.addEventListener("error", reject); });
let nextId = 0;
const waiting = new Map();
cdp.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (!m.id || !waiting.has(m.id)) return;
  const { resolve, reject } = waiting.get(m.id);
  waiting.delete(m.id);
  if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result);
});
// "Leave site?" (an unsaved script on reload) is answered Leave, as a person reloading on purpose would.
cdp.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.method === "Page.javascriptDialogOpening" && m.sessionId) send("Page.handleJavaScriptDialog", { accept: true }, m.sessionId).catch(() => {});
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Chrome didn't answer ${method}`)); }, 20000);
  waiting.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
  cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
});

// Installed before the app's own scripts on every load (DevTools scripts are not subject to the page's CSP).
const STUBS = `(() => {
  const disk = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true });
  window.__pick = null; // the "disk" file the open picker hands back
  window.showOpenFilePicker = async () => { if (!window.__pick) throw new DOMException("", "AbortError"); return [await (await disk()).getFileHandle(window.__pick, { create: true })]; };
  window.showSaveFilePicker = async (o) => { window.__saveAsked = o?.suggestedName; return (await disk()).getFileHandle(window.__saveAs || o.suggestedName, { create: true }); };
  window.__slow = {}; window.__fail = {}; window.__writes = []; window.__slowTime = {};
  window.__writing = 0; // writes on their way (an auto-save shows nothing while it runs)
  let closed = null; // the file this tab just wrote: its next read is the save's read of the file's time
  const getFile = FileSystemFileHandle.prototype.getFile;
  FileSystemFileHandle.prototype.getFile = async function (...a) {
    const ms = window.__slowTime[this.name];
    if (ms && closed === this.name) { closed = null; await new Promise((r) => setTimeout(r, ms)); }
    return getFile.apply(this, a);
  };
  const create = FileSystemFileHandle.prototype.createWritable;
  FileSystemFileHandle.prototype.createWritable = async function (...a) {
    if (window.__fail[this.name]) throw new DOMException("The file could not be written.", "NotAllowedError");
    const w = await create.apply(this, a), name = this.name, ms = window.__slow[name];
    window.__writing++;
    const write = w.write.bind(w), close = w.close.bind(w);
    w.write = (data) => { window.__writes.push({ name, text: typeof data === "string" ? data : "(bytes)" }); return write(data); };
    w.close = async () => { try { if (ms) await new Promise((r) => setTimeout(r, ms)); await close(); closed = name; } finally { window.__writing--; } };
    return w;
  };
  window.__errors = [];
  addEventListener("error", (e) => window.__errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => window.__errors.push(String(e.reason?.message || e.reason)));
  document.addEventListener("securitypolicyviolation", (e) => window.__errors.push("CSP " + e.violatedDirective + " " + (e.blockedURI || "inline")));
})();`;

// One browser profile (its own private file system, IndexedDB and local storage) with any number of tabs.
async function openProfile() {
  const { browserContextId } = await send("Target.createBrowserContext");
  return {
    tab: (width = 1280, height = 800) => openTab(browserContextId, width, height),
    close: () => send("Target.disposeBrowserContext", { browserContextId }),
  };
}
async function openTab(browserContextId, width, height) {
  const { targetId } = await send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = {
    send: (method, params) => send(method, params, sessionId),
    async eval(expression) {
      const r = await page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async until(expression, label, ms = 8000) {
      const end = Date.now() + ms;
      for (;;) {
        try { if (await page.eval(expression)) return true; } catch { /* the page is navigating */ }
        if (Date.now() > end) { check(false, `timed out: ${label}`); return false; }
        await sleep(60);
      }
    },
    async click(selector) {
      const box = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (!box) throw new Error(`nothing to press: ${selector}`);
      for (const type of ["mousePressed", "mouseReleased"]) await page.send("Input.dispatchMouseEvent", { type, ...box, button: "left", clickCount: 1 });
    },
    // Waits until the element stays put for a quarter of a second: the start screen adds "Reopen …" once it has looked up
    // the recent scripts, a moment after it shows, which moves the other buttons of its row.
    steady: (selector) => page.until(`new Promise((done) => { const at = () => JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect() ?? null), was = at(); setTimeout(() => done(was !== "null" && at() === was), 250); })`, `${selector} in place`),
    async press(key, code, vk, modifiers = 0) {
      for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk, modifiers });
    },
    saveKey: () => page.press("s", "KeyS", 83, 2),
    // Types at the end of the last paragraph that holds `inside` (or the last paragraph).
    async typeAtEnd(text, inside = "") {
      await page.eval(`(() => { const ps = [...document.querySelectorAll('#script .block[data-type="para"]')].filter((x) => x.textContent.includes(${JSON.stringify(inside)})); const el = ps[ps.length - 1]; el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
      await page.send("Input.insertText", { text });
    },
    async open(path = "/") {
      await page.send("Page.navigate", { url: `${BASE}${path}` });
      await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the start screen");
    },
    async reload() {
      await page.send("Page.reload", { ignoreCache: false });
      await sleep(300);
      await page.until(`document.readyState === "complete" && !!document.querySelector("#emptyNew")`, "the start screen after a reload");
    },
    settled: (label = "the script is saved") => page.until(`!document.querySelector("#layout").hidden && document.querySelector("#saveState").dataset.state === ""`, label),
    script: () => page.eval(`document.querySelector("#script").textContent`),
    errors: () => page.eval(`window.__errors`),
    // The renderer dies: nothing runs on the way out.
    crash: async () => {
      page.send("Page.crash").catch(() => {}); // safe to drop: a crashed tab never answers
      await sleep(500);
      await send("Target.closeTarget", { targetId });
    },
  };
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 500 });
  return page;
}

// Reads a file from the private file system: "disk" stands for the computer, "scripts" is the editor's own.
const read = (page, dir, name) => page.eval(`(async () => { try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(${JSON.stringify(dir)}); return await (await (await d.getFileHandle(${JSON.stringify(name)})).getFile()).text(); } catch { return null; } })()`);
const list = (page, dir) => page.eval(`(async () => { const out = []; try { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle(${JSON.stringify(dir)}); for await (const [n, h] of d.entries()) if (h.kind === "file") out.push(n); } catch { /* none */ } return out.sort(); })()`);
// Writes a file on "disk" as another program would (a newer time, other text).
const writeOutside = (page, name, text) => page.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true }); const h = await d.getFileHandle(${JSON.stringify(name)}, { create: true }); const w = await h.createWritable(); await w.write(${JSON.stringify(text)}); await w.close(); return true; })()`);
// The newest draft kept for a script (each tab keeps its own, drafts.js), as its text in local storage; null for none.
const KEPT = `((key) => Object.entries(localStorage).filter(([k]) => k === "script-editor:draft:" + key || k.startsWith("script-editor:tabDraft:") && k.split(":").slice(3).join(":") === key).map(([, v]) => v).sort((a, b) => JSON.parse(b).at - JSON.parse(a).at)[0] ?? null)`;
const banner = (page) => page.eval(`document.querySelector("#banner").hidden ? "" : document.querySelector("#banner").textContent`);
const clickBanner = (page, label) => page.eval(`(() => { const b = [...document.querySelectorAll("#banner button")].find((x) => x.textContent === ${JSON.stringify(label)}); if (b) b.click(); return !!b; })()`);
async function openDisk(page, name) {
  await page.eval(`window.__pick = ${JSON.stringify(name)}; true`);
  if (await page.eval(`!document.querySelector("#layout").hidden`)) {
    await page.click("#docSwitch");
    await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
    await page.eval(`document.querySelector("#menuOpen").click(); true`); // the menu may still be settling under a pointer click
  } else {
    await page.until(`document.querySelector("#emptyOpen").offsetParent !== null`, "Open a script on the start screen");
    await page.steady("#emptyOpen");
    await page.click("#emptyOpen");
  }
  await page.until(`document.querySelector("#fileName")?.textContent === ${JSON.stringify(name)} && !document.querySelector("#layout").hidden`, `${name} is open`);
}
async function switchTo(page, name) {
  await page.click("#docSwitch");
  // The list is drawn again on every open: wait for this open's rows (the open script is the current one).
  await page.until(`(() => { const rows = [...document.querySelectorAll("#scriptList .scripts__open")], now = document.querySelector("#fileName").textContent, n = (b) => b.querySelector(".scripts__name").textContent; return document.querySelector("#scriptMenu").matches(":popover-open") && rows.some((b) => n(b) === now && b.hasAttribute("aria-current")) && rows.some((b) => n(b) === ${JSON.stringify(name)} && !b.hasAttribute("aria-current")); })()`, `${name} in the switcher`);
  await page.eval(`[...document.querySelectorAll("#scriptList .scripts__open")].find((b) => b.querySelector(".scripts__name").textContent === ${JSON.stringify(name)}).click()`);
  await page.until(`document.querySelector("#fileName").textContent === ${JSON.stringify(name)}`, `${name} is open again`);
}
async function exportItem(page, kind) {
  await page.click("#exportBtn");
  await page.until(`document.querySelector("#exportMenu").matches(":popover-open")`, "the Export menu");
  await page.click(`[data-export="${kind}"]`);
}
const FILE = (title, line) => `# ${title}\n\n${line}\n`;
const noErrors = async (page, what) => { const e = await page.errors(); check(!e.length, `${what}: no page error or CSP violation`, e.join(" | ")); };

// A new script from the start screen, named after its title and saved in the browser; and the same script opened in
// another tab of the profile ("Reopen …" on its start screen).
async function newScript(page, title, line, name) {
  await page.steady("#emptyNew"); // "Reopen …" joins its row a moment after the start screen shows
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  await page.send("Input.insertText", { text: title });
  await page.typeAtEnd(line);
  await page.until(`document.querySelector("#fileName").textContent === ${JSON.stringify(name)}`, "named after its title", 6000);
  await page.settled();
}
async function reopenIn(page, name) {
  await page.open();
  await page.until(`!document.querySelector("#emptyReopen").hidden`, `Reopen ${name}`);
  await page.steady("#emptyReopen");
  await page.click("#emptyReopen");
  await page.until(`document.querySelector("#fileName")?.textContent === ${JSON.stringify(name)} && !document.querySelector("#layout").hidden`, `${name} is open in the other tab`);
}
// The tags of the switcher's rows for one name ("Browser", or "file"), once this open's list is drawn.
const rowTags = (name) => `[...document.querySelectorAll("#scriptList .scripts__open")].filter((b) => b.querySelector(".scripts__name").textContent === ${JSON.stringify(name)}).map((b) => b.querySelector(".scripts__tag")?.textContent || "file").sort()`;

// 1. A new script is saved in the browser at once, its file follows the title, typing auto-saves after a short pause
// and Ctrl+S saves at once.
async function runNewScript() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  check((await list(page, "scripts")).length === 1, "new script: saved in the browser at once", (await list(page, "scripts")).join());
  await page.send("Input.insertText", { text: "Saving plan" });
  await page.until(`document.querySelector("#fileName").textContent === "saving-plan.md"`, "the name follows the title", 6000);
  check(await page.eval(`document.querySelector("#fileName").textContent`) === "saving-plan.md", "new script: the file takes the title's name");
  check(JSON.stringify(await list(page, "scripts")) === '["saving-plan.md"]', "new script: the old name is gone from the browser", (await list(page, "scripts")).join());
  check((await read(page, "scripts", "saving-plan.md"))?.startsWith("# Saving plan"), "new script: the file holds the typed title");
  // Auto-save: not at once, but after about 1.5 s without typing.
  await page.typeAtEnd("First line typed.");
  const t0 = Date.now();
  await sleep(300);
  check(!(await read(page, "scripts", "saving-plan.md")).includes("First line typed."), "auto-save: nothing is written while typing goes on");
  check(await page.eval(`document.querySelector("#saveState").dataset.state === "dirty"`), "auto-save: the dot shows unsaved changes meanwhile");
  await page.until(`document.querySelector("#saveState").dataset.state === ""`, "auto-saved", 6000);
  const waited = Date.now() - t0;
  check((await read(page, "scripts", "saving-plan.md")).includes("First line typed."), "auto-save: the text is written after the pause");
  check(waited >= 1200, "auto-save: it waits about 1.5 s", waited);
  // Ctrl+S: written at once.
  await page.typeAtEnd(" Saved by key.");
  await page.saveKey();
  await sleep(400);
  check((await read(page, "scripts", "saving-plan.md")).includes("Saved by key."), "Ctrl+S: written at once, before the auto-save pause");
  // A new script left as it came is not kept when another one opens.
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await page.eval(`document.querySelector("#menuNew").click(); true`); // the menu may still be settling under a pointer click
  await page.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "a second new script");
  await switchTo(page, "saving-plan.md");
  await sleep(300);
  check(JSON.stringify(await list(page, "scripts")) === '["saving-plan.md"]', "a new script left untouched is not kept", (await list(page, "scripts")).join());
  // Reopen after a reload: the start screen offers the last script, with its saved text.
  await page.reload();
  check(await page.eval(`!document.querySelector("#emptyReopen").hidden && document.querySelector("#reopenLabel").textContent === "Reopen saving-plan.md"`), "reload: the start screen offers to reopen the browser script", await page.eval(`document.querySelector("#reopenLabel").textContent`));
  await page.click("#emptyReopen");
  await page.until(`document.querySelector("#fileName").textContent === "saving-plan.md"`, "reopened");
  check((await page.script()).includes("First line typed. Saved by key."), "reload: the reopened browser script has its saved text");
  check(await banner(page) === "", "reload: no unsaved-changes line for a saved script", await banner(page));
  await noErrors(page, "new script");
  await profile.close();
}

// 2. The demo (no file) keeps a draft in the browser; after a reload it offers "Unsaved changes from …" with Restore and
// Discard. Ctrl+S then saves it in the browser under its title's name.
async function runDraft() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await page.click("#emptySample");
  await page.until(`document.querySelectorAll(".shot-frame").length >= 8`, "the demo");
  await page.typeAtEnd(" Draft words here.", "page.");
  await page.until(`!!${KEPT}("demo-good-script.md")`, "the draft is kept", 3000);
  const draft = await page.eval(`JSON.parse(${KEPT}("demo-good-script.md"))`);
  check(draft?.text?.includes("Draft words here.") && draft.at > 0, "draft: kept in local storage with its time");
  check((await list(page, "scripts")).length === 0, "draft: the demo is not saved to a file by auto-save");
  await page.reload();
  await page.click("#emptySample");
  await page.until(`!document.querySelector("#banner").hidden`, "the unsaved-changes line");
  check(/^Unsaved changes from \d{1,2}:\d{2}/.test(await banner(page)) && (await banner(page)).includes("Restore") && (await banner(page)).includes("Discard"), "draft: after a reload the demo offers Restore and Discard", await banner(page));
  check(!(await page.script()).includes("Draft words here."), "draft: the script shows the file until Restore");
  await clickBanner(page, "Restore");
  await page.until(`document.querySelector("#script").textContent.includes("Draft words here.")`, "restored");
  check((await page.script()).includes("Draft words here."), "draft: Restore brings the typed words back");
  await page.reload();
  await page.click("#emptySample");
  await page.until(`!document.querySelector("#banner").hidden`, "the unsaved-changes line again");
  await clickBanner(page, "Discard");
  await sleep(300);
  check(!(await page.script()).includes("Draft words here.") && await banner(page) === "", "draft: Discard keeps the file's text");
  check(await page.eval(`${KEPT}("demo-good-script.md") === null`), "draft: Discard removes the kept draft");
  // Ctrl+S on the demo: into the browser, named after its title.
  await page.typeAtEnd(" Kept by key.", "page.");
  await page.saveKey();
  await page.until(`document.querySelector("#fileName").textContent !== "demo-good-script.md"`, "the demo saved under a new name");
  const name = await page.eval(`document.querySelector("#fileName").textContent`);
  check(/\.md$/.test(name) && (await list(page, "scripts")).includes(name), "Ctrl+S on the demo saves it in the browser", name);
  check((await read(page, "scripts", name))?.includes("Kept by key."), "Ctrl+S on the demo: the file holds what was typed");
  await noErrors(page, "draft");
  await profile.close();
}

// 3. A file opened from the computer: auto-save writes to it; changed on disk shows "The file changed on disk at …"
// with "Save mine" and "Open that version"; reopening it after a reload; "Allow saving to …" when the browser has not
// given write access yet.
async function runDiskFile() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await writeOutside(page, "talk.md", FILE("Talk", "Opening line."));
  await openDisk(page, "talk.md");
  await page.typeAtEnd(" Added here.");
  await page.settled("talk.md saved");
  check(await read(page, "disk", "talk.md") === FILE("Talk", "Opening line. Added here."), "disk file: auto-save writes to the opened file", await read(page, "disk", "talk.md"));
  check(!(await list(page, "scripts")).length, "disk file: no copy in the browser");
  // Changed on disk: the next save stops and asks.
  await sleep(50);
  await writeOutside(page, "talk.md", FILE("Talk", "Edited elsewhere."));
  await page.typeAtEnd(" Mine.");
  await page.until(`!document.querySelector("#banner").hidden`, "the changed-on-disk line", 6000);
  check(/^The file changed on disk at \d{1,2}:\d{2}/.test(await banner(page)), "changed on disk: the line says when", await banner(page));
  check(await read(page, "disk", "talk.md") === FILE("Talk", "Edited elsewhere."), "changed on disk: the other version is not written over");
  await sleep(2000);
  check(await read(page, "disk", "talk.md") === FILE("Talk", "Edited elsewhere."), "changed on disk: auto-save waits for the person's choice");
  await clickBanner(page, "Save mine");
  await page.settled("saved after Save mine");
  check(await read(page, "disk", "talk.md") === FILE("Talk", "Opening line. Added here. Mine."), "changed on disk: Save mine writes this version", await read(page, "disk", "talk.md"));
  // Open that version: the file's text shows, and what was on screen waits as a draft.
  await sleep(50);
  await writeOutside(page, "talk.md", FILE("Talk", "Second outside edit."));
  await page.typeAtEnd(" Not kept.");
  await page.until(`!document.querySelector("#banner").hidden`, "the changed-on-disk line again", 6000);
  await clickBanner(page, "Open that version");
  await page.until(`document.querySelector("#script").textContent.includes("Second outside edit.")`, "that version opens");
  check(/^Unsaved changes from/.test(await banner(page)), "Open that version: the screen's text waits as unsaved changes", await banner(page));
  await clickBanner(page, "Restore");
  await page.until(`document.querySelector("#script").textContent.includes("Not kept.")`, "restored");
  await page.settled("saved after Restore");
  check((await read(page, "disk", "talk.md")).includes("Not kept."), "Open that version, then Restore: saved to the file again");
  // Reopen after a reload.
  await page.reload();
  check(await page.eval(`document.querySelector("#reopenLabel").textContent === "Reopen talk.md" && !document.querySelector("#emptyReopen").hidden`), "reload: the start screen offers to reopen the file");
  await page.click("#emptyReopen");
  await page.until(`document.querySelector("#fileName").textContent === "talk.md"`, "talk.md reopened");
  check((await page.script()).includes("Not kept."), "reload: the reopened file shows its saved text");
  await noErrors(page, "disk file");
  // No write access yet: auto-save shows "Allow saving to talk.md" and writes nothing until it is clicked.
  await page.eval(`window.__grant = false; FileSystemHandle.prototype.queryPermission = async function () { return window.__grant ? "granted" : "prompt"; }; FileSystemHandle.prototype.requestPermission = async function () { return window.__grant ? "granted" : "denied"; }; true`);
  await page.typeAtEnd(" Needs access.");
  await page.until(`!document.querySelector("#allowSave").hidden`, "Allow saving", 6000);
  check(await page.eval(`document.querySelector("#allowSave").textContent`) === "Allow saving to talk.md", "permission: auto-save asks with Allow saving to talk.md");
  check(!(await read(page, "disk", "talk.md")).includes("Needs access."), "permission: nothing is written without access");
  await page.eval(`window.__grant = true; true`);
  await page.click("#allowSave");
  await page.settled("saved after Allow");
  check((await read(page, "disk", "talk.md")).includes("Needs access.") && await page.eval(`document.querySelector("#allowSave").hidden`), "permission: Allow saving writes the file and goes away");
  // Ctrl+S without access is an error on the save state, not a silent loss.
  await page.eval(`window.__grant = false; true`);
  await page.typeAtEnd(" Refused.");
  await page.saveKey();
  await page.until(`document.querySelector("#saveState").dataset.state === "error"`, "Not saved");
  check(await page.eval(`document.querySelector("#saveState").textContent === "Not saved" && document.querySelector("#saveState").title === "No permission to write this file."`), "permission: a refused Ctrl+S shows Not saved with the reason");
  await profile.close();
}

// 4. Export → "Markdown file (.md)" moves a browser script to a file on the computer: the browser copy goes and later
// typing saves to the file. The prompter link and Save to video folder carry the saved script.
async function runMoveToFile() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  await page.send("Input.insertText", { text: "Move me" });
  await page.typeAtEnd("A line to move.");
  await page.until(`document.querySelector("#fileName").textContent === "move-me.md"`, "named after its title", 6000);
  await page.settled();
  // While an auto-save runs, the item can't be chosen and says why; the next click after it works.
  await page.eval(`window.__slow["move-me.md"] = 2500; true`);
  await page.typeAtEnd(" More.");
  await page.click("#exportBtn");
  await page.until(`document.querySelector("#exportMenu").matches(":popover-open")`, "the Export menu before the save");
  const below = `document.querySelector('[data-export="broll"]').getBoundingClientRect().top`, was = await page.eval(`document.querySelector("#saveAsAction").focus(); ${below}`);
  await page.until(`window.__writing > 0`, "the auto-save runs");
  await page.click(`[data-export="markdown"]`);
  check(await page.eval(`document.querySelector("#saveAsAction").textContent === "Markdown file · Saving…" && document.querySelector("#exportMenu").matches(":popover-open") && !window.__saveAsked`),
    "Save as: during an auto-save the Markdown file item says Saving… and a click leaves the menu open");
  check(await page.eval(`${below} === ${was} && document.activeElement.id === "saveAsAction"`), "Save as: the menu does not move, and the item keeps its focus");
  await page.eval(`delete window.__slow["move-me.md"]; true`);
  await page.until(`document.querySelector("#saveAsAction").textContent === "Markdown file (.md)"`, "the item is back after the save");
  await page.click(`[data-export="markdown"]`);
  await page.until(`document.querySelector("#saveAsAction").hidden`, "the script is a file now");
  check(await page.eval(`window.__saveAsked`) === "move-me.md", "Save as: the picker suggests the script's name", await page.eval(`window.__saveAsked`));
  check((await read(page, "disk", "move-me.md"))?.includes("A line to move."), "Save as: the file on the computer holds the script");
  await page.until(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); for await (const x of d.keys()) return false; return true; })()`, "the browser copy goes");
  check(!(await list(page, "scripts")).length, "Save as: the browser copy is gone", (await list(page, "scripts")).join());
  await page.typeAtEnd(" After the move.");
  await page.settled("saved after the move");
  check((await read(page, "disk", "move-me.md")).includes("After the move."), "Save as: later typing saves to the new file");
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  check(await page.until(`(() => { const r = [...document.querySelectorAll("#scriptList .scripts__open")].find((b) => b.querySelector(".scripts__name").textContent === "move-me.md"); return !!r && !r.querySelector(".scripts__tag"); })()`, "the switcher row"), "Save as: the switcher no longer tags it Browser");
  await page.press("Escape", "Escape", 27);
  // The prompter link carries the script as it is now.
  await page.eval(`window.open = (u) => { window.__opened = u; return null; }; true`);
  await sleep(400);
  await exportItem(page, "prompter-open");
  await page.until(`!!window.__opened`, "the prompter link");
  const carried = await page.eval(`(async () => { const q = new URLSearchParams(new URL(window.__opened).hash.slice(1)); const s = q.get("s"); const b = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4); const st = new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("deflate-raw")); return new TextDecoder().decode(await new Response(st).arrayBuffer()); })()`);
  check(carried.includes("After the move."), "prompter link: carries the script's latest text", carried.slice(0, 80));
  // Save to video folder: script.md is the saved script.
  await page.eval(`window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("video", { create: true }); true`);
  await exportItem(page, "folder");
  await page.until(`/^Saved /.test(document.querySelector("#folderNote").textContent)`, "the folder save");
  check(await read(page, "video", "script.md") === await read(page, "disk", "move-me.md"), "video folder: script.md is the saved script");
  check(/^https:\/\/prompter\.techies\.tools\/#s=/.test(await read(page, "video", "prompter-link.txt") || ""), "video folder: prompter-link.txt is written");
  await noErrors(page, "move to file");
  await profile.close();
}

// 4b. The browser copy can't be deleted when the script moves to a file (TOOLS-315): the switcher still lists the script
// once, as a file; no other script takes the copy's name while it is there, also with the file off the list; the copy
// goes on a later visit.
async function runMoveCopyStays() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await page.click("#emptyNew");
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  await page.send("Input.insertText", { text: "Stuck copy" });
  await page.typeAtEnd("A line to move.");
  await page.until(`document.querySelector("#fileName").textContent === "stuck-copy.md"`, "named after its title", 6000);
  await page.settled();
  // The browser refuses to delete its copy this time.
  await page.eval(`(() => { const remove = FileSystemDirectoryHandle.prototype.removeEntry; FileSystemDirectoryHandle.prototype.removeEntry = function (name, ...a) { return name === "stuck-copy.md" ? Promise.reject(new DOMException("The file is in use.", "NoModificationAllowedError")) : remove.call(this, name, ...a); }; return true; })()`);
  await exportItem(page, "markdown");
  await page.until(`document.querySelector("#saveAsAction").hidden`, "the script is a file now");
  await sleep(400);
  check((await list(page, "scripts")).includes("stuck-copy.md"), "copy stays: the browser kept its copy", (await list(page, "scripts")).join());
  await page.click("#docSwitch");
  await page.until(`document.querySelector("#scriptMenu").matches(":popover-open") && [...document.querySelectorAll("#scriptList .scripts__open[aria-current]")].some((b) => b.querySelector(".scripts__name").textContent === "stuck-copy.md")`, "the switcher");
  await sleep(300);
  const rows = await page.eval(`[...document.querySelectorAll("#scriptList .scripts__open")].filter((b) => b.querySelector(".scripts__name").textContent === "stuck-copy.md").map((b) => b.querySelector(".scripts__tag")?.textContent || "file")`);
  check(JSON.stringify(rows) === '["file"]', "copy stays: the switcher lists the script once, as a file", JSON.stringify(rows));
  // The file taken off the list, a new script with the same title gets another name: the copy keeps its own.
  await page.eval(`document.querySelector('#scriptList [aria-label="Remove stuck-copy.md from the list"]').click(); true`);
  await page.until(`!document.querySelector('#scriptList [aria-label="Remove stuck-copy.md from the list"]')`, "the file off the list");
  await page.eval(`document.querySelector("#menuNew").click(); true`);
  await page.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "a new script");
  await page.send("Input.insertText", { text: "Stuck copy" });
  await page.typeAtEnd("The second script.");
  await page.until(`document.querySelector("#fileName").textContent !== "untitled-script.md"`, "named after its title", 6000);
  await page.settled();
  await sleep(400);
  check(await page.eval(`document.querySelector("#fileName").textContent`) === "stuck-copy-2.md", "copy stays: a new script with the same title takes another name", await page.eval(`document.querySelector("#fileName").textContent`));
  await noErrors(page, "copy stays");
  // The next visit deletes the copy (the browser lets it now) and keeps the new script.
  await page.reload();
  check(await page.until(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); for await (const n of d.keys()) if (n === "stuck-copy.md") return false; return true; })()`, "the copy goes"), "copy stays: a later visit deletes the browser copy", (await list(page, "scripts")).join());
  check((await read(page, "scripts", "stuck-copy-2.md"))?.includes("The second script."), "copy stays: the new script stays in the browser", (await list(page, "scripts")).join());
  check((await read(page, "disk", "stuck-copy.md"))?.includes("A line to move."), "copy stays: the file on the computer holds the moved script");
  await noErrors(page, "copy deleted later");
  await profile.close();
}

// 4c. Two tabs have one browser script open and one moves it to a file (TOOLS-315): the copy stays for the other tab,
// which keeps saving into it; no later visit deletes it; once that tab leaves it, it shows again as a browser script
// with that tab's words. A copy nobody saved into goes once the other tab has left it.
async function runMoveOpenElsewhere() {
  const profile = await openProfile();
  const one = await profile.tab();
  await one.open();
  await newScript(one, "Two tabs", "First words.", "two-tabs.md");
  const two = await profile.tab();
  await reopenIn(two, "two-tabs.md");
  // Tab one moves the script to a file; tab two still has the browser copy open.
  await one.send("Page.bringToFront");
  await exportItem(one, "markdown");
  await one.until(`document.querySelector("#saveAsAction").hidden`, "the script is a file now");
  await sleep(500);
  check((await read(one, "scripts", "two-tabs.md"))?.includes("First words."), "open elsewhere: the move leaves the copy the other tab has open", (await list(one, "scripts")).join());
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" Tab two's words.");
  await two.settled("tab two saved");
  check((await read(two, "scripts", "two-tabs.md"))?.includes("Tab two's words."), "open elsewhere: the other tab keeps saving into its copy", await two.eval(`document.querySelector("#saveState").textContent`));
  // A later visit in tab one (its start screen lists the scripts and cleans up) leaves the copy alone.
  await one.send("Page.bringToFront");
  await one.reload();
  await one.until(`!document.querySelector("#emptyReopen").hidden`, "the start screen's scripts");
  await sleep(500);
  check((await read(one, "scripts", "two-tabs.md"))?.includes("Tab two's words."), "open elsewhere: a later visit does not delete the copy in use", (await list(one, "scripts")).join());
  // Tab two leaves the script: its own switcher shows the copy again, as a browser script, beside the file.
  await two.send("Page.bringToFront");
  await two.click("#docSwitch");
  await two.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await two.eval(`document.querySelector("#menuNew").click(); true`);
  await two.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "a new script in tab two");
  await two.click("#docSwitch");
  await two.until(`document.querySelector("#scriptMenu").matches(":popover-open") && [...document.querySelectorAll("#scriptList .scripts__open")].some((b) => b.querySelector(".scripts__name").textContent === "two-tabs.md")`, "the switcher");
  check(await two.until(`JSON.stringify(${rowTags("two-tabs.md")}) === '["Browser","file"]'`, "the copy back in the switcher"), "open elsewhere: once the other tab leaves it, the copy shows again as a browser script", JSON.stringify(await two.eval(rowTags("two-tabs.md"))));
  check((await read(two, "scripts", "two-tabs.md"))?.includes("Tab two's words."), "open elsewhere: with the other tab's words");
  check((await read(one, "disk", "two-tabs.md"))?.includes("First words.") && !(await read(one, "disk", "two-tabs.md")).includes("Tab two's words."), "open elsewhere: the file on the computer holds what tab one moved");
  await two.press("Escape", "Escape", 27);
  // A copy the other tab only had open, and never saved into, goes once that tab leaves it.
  await one.send("Page.bringToFront");
  await newScript(one, "Just open", "Nothing more.", "just-open.md");
  await two.send("Page.bringToFront");
  await switchTo(two, "just-open.md");
  await one.send("Page.bringToFront");
  await exportItem(one, "markdown");
  await one.until(`document.querySelector("#saveAsAction").hidden`, "the second script is a file now");
  await sleep(500);
  check((await list(one, "scripts")).includes("just-open.md"), "open elsewhere: an unchanged copy stays too while the other tab has it open", (await list(one, "scripts")).join());
  await two.send("Page.bringToFront");
  await two.open(); // tab two leaves it: its start screen lists the scripts and cleans up
  check(await two.until(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); for await (const n of d.keys()) if (n === "just-open.md") return false; return true; })()`, "the unchanged copy goes"), "open elsewhere: an unchanged copy goes once the other tab has left it", (await list(two, "scripts")).join());
  check((await read(two, "scripts", "two-tabs.md"))?.includes("Tab two's words."), "open elsewhere: the copy with words stays");
  await noErrors(one, "open elsewhere (one)");
  await noErrors(two, "open elsewhere (two)");
  await profile.close();
}

// 4c. Two tabs save into one browser script at the same moment (the P0 of PR #75's second look). Tab two's write
// takes a while; tab one's save starts meanwhile, and tab one reads the file's time late. Before, tab one's save
// ran alongside: its words were written over, it took tab two's file time for its own, and its later move to a file
// deleted the browser copy with tab two's words. Now saves into one script run one at a time in every tab: tab one's
// save waits, finds tab two's words and says the file changed; its move to a file leaves the copy with those words.
async function runSameMoment() {
  const profile = await openProfile();
  const one = await profile.tab();
  await one.open();
  await newScript(one, "Same moment", "First words.", "same-moment.md");
  const two = await profile.tab();
  await reopenIn(two, "same-moment.md");
  // Tab two's Ctrl+S and the auto-save behind it take a second each; tab one reads the file's time after both.
  await two.eval(`window.__slow["same-moment.md"] = 1000; true`);
  await one.eval(`window.__slowTime["same-moment.md"] = 6000; true`);
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" Tab two's words.");
  await two.saveKey();
  await two.until(`window.__writes.some((w) => w.text.includes("Tab two's words."))`, "tab two's write is on its way");
  await one.send("Page.bringToFront");
  await one.typeAtEnd(" Tab one's words.");
  await one.saveKey();
  await sleep(600);
  check(!(await one.eval(`window.__writes`)).some((w) => w.text.includes("Tab one's words.")), "same moment: tab one's save waits while tab two's save runs", JSON.stringify(await one.eval(`window.__writes`)));
  check(await one.until(`/^The file changed on disk at/.test(document.querySelector("#banner").hidden ? "" : document.querySelector("#banner").textContent)`, "tab one's changed-on-disk line", 12000), "same moment: tab one is told the file changed, once tab two's save is through");
  // Tab two's auto-save (the typing's own, behind its Ctrl+S) ran after tab one's look at the file: wait it out.
  await two.until(`new Promise((done) => { if (window.__writing) return done(false); setTimeout(() => done(!window.__writing), 400); })`, "tab two's saves are through");
  check((await read(one, "scripts", "same-moment.md"))?.endsWith("First words. Tab two's words.\n"), "same moment: the script holds tab two's words, not written over", await read(one, "scripts", "same-moment.md"));
  check(!(await one.eval(`window.__writes`)).some((w) => w.text.includes("Tab one's words.")), "same moment: tab one wrote nothing over them");
  // Tab two leaves the script; tab one moves its own version to a file.
  await two.send("Page.bringToFront");
  await two.click("#docSwitch");
  await two.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await two.eval(`document.querySelector("#menuNew").click(); true`);
  await two.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "a new script in tab two");
  await one.send("Page.bringToFront");
  await one.eval(`window.__slowTime = {}; true`);
  await exportItem(one, "markdown");
  await one.until(`document.querySelector("#saveAsAction").hidden`, "tab one's script is a file now");
  await sleep(800);
  check((await read(one, "disk", "same-moment.md"))?.includes("Tab one's words."), "same moment: the file on the computer holds tab one's words", await read(one, "disk", "same-moment.md"));
  check((await read(one, "scripts", "same-moment.md"))?.includes("Tab two's words."), "same moment: the move leaves the browser copy with tab two's words", (await list(one, "scripts")).join());
  await one.click("#docSwitch");
  check(await one.until(`document.querySelector("#scriptMenu").matches(":popover-open") && JSON.stringify(${rowTags("same-moment.md")}) === '["Browser","file"]'`, "both rows in tab one's switcher"), "same moment: the copy shows in the switcher as a browser script, beside the file");
  await one.press("Escape", "Escape", 27);
  // A later visit (the start screen lists the scripts and cleans up) leaves it too.
  await one.reload();
  await one.until(`!document.querySelector("#emptyReopen").hidden`, "the start screen's scripts");
  await sleep(500);
  check((await read(one, "scripts", "same-moment.md"))?.includes("Tab two's words."), "same moment: a later visit does not delete it");
  await noErrors(one, "same moment (one)");
  await noErrors(two, "same moment (two)");
  await profile.close();
}

// 5. Switching scripts while a save runs: every save goes to the script it was made for, a script whose write fails
// keeps its words as unsaved changes, and a B-roll link never moves to another script.
async function runSwitch() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await writeOutside(page, "alpha.md", FILE("Alpha", "Alpha start."));
  await writeOutside(page, "bravo.md", FILE("Bravo", "Bravo start."));
  await openDisk(page, "alpha.md");
  await openDisk(page, "bravo.md");
  await switchTo(page, "alpha.md");
  // Alpha's write is slow: Ctrl+S starts it, more typing waits for it, then the person switches to Bravo and saves.
  await page.eval(`window.__slow["alpha.md"] = 900; true`);
  await page.typeAtEnd(" Alpha one.");
  await page.saveKey();
  await sleep(100);
  await page.typeAtEnd(" Alpha two.");
  await switchTo(page, "bravo.md");
  await page.typeAtEnd(" Bravo one.");
  await page.saveKey();
  await page.until(`(async () => { const t = (n) => navigator.storage.getDirectory().then((r) => r.getDirectoryHandle("disk")).then((d) => d.getFileHandle(n)).then((h) => h.getFile()).then((f) => f.text()); return (await t("alpha.md")).includes("Alpha two.") && (await t("bravo.md")).includes("Bravo one."); })()`, "both files written", 8000);
  check(await read(page, "disk", "alpha.md") === FILE("Alpha", "Alpha start. Alpha one. Alpha two."), "switch: alpha.md gets all of Alpha's words", await read(page, "disk", "alpha.md"));
  check(await read(page, "disk", "bravo.md") === FILE("Bravo", "Bravo start. Bravo one."), "switch: bravo.md gets only Bravo's words", await read(page, "disk", "bravo.md"));
  const crossed = (await page.eval(`window.__writes`)).filter((w) => (w.name === "alpha.md" && w.text.includes("Bravo")) || (w.name === "bravo.md" && w.text.includes("Alpha")));
  check(!crossed.length, "switch: no write ever went to the other script's file", JSON.stringify(crossed));
  await page.eval(`window.__slow = {}; true`);
  await page.settled("Bravo settled");
  await switchTo(page, "alpha.md");
  check(await banner(page) === "", "switch: Alpha reopens with no unsaved changes", await banner(page));
  // A left script whose write fails keeps its words: reopening offers them back.
  await page.eval(`window.__fail["alpha.md"] = true; true`);
  await page.typeAtEnd(" Alpha lost?");
  await switchTo(page, "bravo.md");
  await sleep(500);
  check(!(await read(page, "disk", "alpha.md")).includes("Alpha lost?"), "failed write: alpha.md could not be written");
  check(await banner(page) === "" && await page.eval(`document.querySelector("#saveState").dataset.state !== "error"`), "failed write: Alpha's problem does not show on Bravo");
  await page.eval(`window.__fail = {}; true`);
  await switchTo(page, "alpha.md");
  await page.until(`!document.querySelector("#banner").hidden`, "Alpha's unsaved changes");
  check(/^Unsaved changes from/.test(await banner(page)), "failed write: reopening Alpha offers its unsaved words", await banner(page));
  await clickBanner(page, "Restore");
  await page.settled("Alpha saved after Restore");
  check((await read(page, "disk", "alpha.md")).includes("Alpha lost?"), "failed write: Restore saves the words to alpha.md");
  await noErrors(page, "switch");
  await profile.close();
}

// 6. A B-roll link stays with its own script: with the B-roll part loaded (the demo), another script opens while its
// link lookup is held, and is saved under a new name before the lookup ends; it must not take the demo's list.
async function runBrollLink() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await page.click("#emptySample");
  await page.until(`document.querySelectorAll(".shot-frame").length >= 8`, "the demo with its list");
  // Hold every IndexedDB read of a "broll:talk.md" key until the check lets it go.
  await page.eval(`(() => { window.__held = []; const get = IDBObjectStore.prototype.get; IDBObjectStore.prototype.get = function (k) { const r = get.call(this, k); if (k === "broll:talk.md" && !window.__let) { let done = null; Object.defineProperty(r, "onsuccess", { configurable: true, set(f) { done = f; window.__held.push(() => f.call(r, { target: r })); }, get() { return done; } }); } return r; }; return true; })()`);
  await page.eval(`(() => { const i = document.querySelector("#fileInput"), d = new DataTransfer(); d.items.add(new File([${JSON.stringify(FILE("Talk notes", "No list here."))}], "talk.md", { type: "text/markdown" })); i.files = d.files; i.dispatchEvent(new Event("change")); return true; })()`);
  await page.until(`document.querySelector("#fileName").textContent === "talk.md"`, "talk.md (no file handle) is open");
  await page.until(`window.__held.length > 0`, "the link lookup is held");
  await page.typeAtEnd(" Saved meanwhile.");
  await page.saveKey();
  await sleep(600);
  await page.eval(`window.__let = true; window.__held.forEach((f) => f()); true`);
  await page.until(`document.querySelector("#fileName").textContent === "talk-notes.md"`, "saved under the title's name");
  await page.settled("talk saved");
  const name = await page.eval(`document.querySelector("#fileName").textContent`);
  check((await read(page, "scripts", name))?.includes("Saved meanwhile."), "B-roll link: the script is saved in the browser under its title's name", name);
  await sleep(400);
  const link = await page.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get("broll:" + ${JSON.stringify(name)}); q.onsuccess = () => res(q.result ?? null); q.onerror = () => res("error"); }; r.onerror = () => res("error"); })`);
  check(link === null || link?.none === true, "B-roll link: the saved script does not take the demo's list", JSON.stringify(link));
  check(await page.eval(`document.querySelectorAll(".shot-frame").length === 0`), "B-roll link: no demo shots beside the saved script");
  await profile.close();
}

// 6b. Hiding the page (switching apps, closing the tab) saves at once, without the auto-save pause. Added after GPT's
// second look; it passed on the code from before the move too (evidence).
async function runPageHide() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.open();
  await writeOutside(page, "hide.md", FILE("Hide", "Before."));
  await openDisk(page, "hide.md");
  await page.typeAtEnd(" Hidden.");
  await page.eval(`dispatchEvent(new PageTransitionEvent("pagehide")); true`);
  await sleep(400);
  check((await read(page, "disk", "hide.md")) === FILE("Hide", "Before. Hidden."), "page hide: the file is written at once", await read(page, "disk", "hide.md"));
  await noErrors(page, "page hide");
  await profile.close();
}

// 7. Two tabs on one file: the second tab's save sees the first tab's write and asks instead of writing over it.
async function runTwoTabs() {
  const profile = await openProfile();
  const one = await profile.tab();
  await one.open();
  await writeOutside(one, "shared.md", FILE("Shared", "Both tabs."));
  await openDisk(one, "shared.md");
  const two = await profile.tab();
  await two.open();
  await two.until(`!document.querySelector("#emptyReopen").hidden`, "Reopen shared.md"); // the recent scripts are looked up
  await openDisk(two, "shared.md");
  await one.send("Page.bringToFront");
  await one.typeAtEnd(" From tab one.");
  await one.settled("tab one saved");
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" From tab two.");
  await two.until(`!document.querySelector("#banner").hidden`, "tab two's changed-on-disk line", 6000);
  check(/^The file changed on disk at/.test(await banner(two)), "two tabs: the second tab sees the first tab's save", await banner(two));
  check(await read(two, "disk", "shared.md") === FILE("Shared", "Both tabs. From tab one."), "two tabs: the first tab's words are not written over");
  // The first tab saves again and hides; then the second one crashes. Its words are offered when the file opens next
  // (TOOLS-654).
  await one.send("Page.bringToFront");
  await one.typeAtEnd(" More from one.");
  await one.settled("tab one saved again");
  await one.eval(`dispatchEvent(new PageTransitionEvent("pagehide")); true`);
  await noErrors(one, "two tabs (one)");
  await noErrors(two, "two tabs (two)");
  await two.crash();
  const three = await profile.tab();
  await three.open();
  await openDisk(three, "shared.md");
  check(/^Unsaved changes from/.test(await banner(three)), "two tabs: a crashed tab's words are offered in the next one", await banner(three));
  check(!(await three.script()).includes("From tab two."), "two tabs: they are not put back by themselves");
  await clickBanner(three, "Restore");
  await three.until(`document.querySelector("#script").textContent.includes("From tab two.")`, "Restore brings the crashed tab's words back");
  await three.settled("saved after Restore");
  check((await read(three, "disk", "shared.md")).includes("From tab two."), "two tabs: the restored words reach the file");
  const key = await three.eval(`(async () => { const h = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("disk")).getFileHandle("shared.md"); const list = await new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const q = r.result.transaction("handles").objectStore("handles").get("fileIds"); q.onsuccess = () => res(q.result || []); }; }); for (const r of list) if (await r.handle.isSameEntry(h)) return "file:" + r.id; return null; })()`);
  check(!!key, "two tabs: the file has a key of its own");
  await three.until(`${KEPT}(${JSON.stringify(key)}) === null`, "no copy is left once the words are in the file");
  await noErrors(three, "two tabs (three)");
  await profile.close();
}

// 7b. A Studio video, with a stand-in for the Studio helper that can be switched off: words that could not be saved are
// offered after a crash, and "Open that version" offers the person's own words (TOOLS-654).
const HELPER = String.raw`(() => {
  const KEY = "smoke:studio", real = window.fetch;
  const files = () => JSON.parse(localStorage.getItem(KEY)) ?? { v: "# Video\n\nOld line.\n" };
  window.fetch = async (url, o = {}) => {
    const at = /^http:\/\/127\.0\.0\.1:47830(.*)$/.exec(String(url))?.[1];
    if (at === undefined) return real(url, o);
    const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { "Content-Type": "application/json" } });
    const [, id, role] = /^\/api\/videos\/([^/]+)\/role\/([^?]+)/.exec(at) || [];
    if (!id) return json({}, 404);
    if (localStorage.getItem("smoke:helperOff") && o.method === "PUT") throw new TypeError("Failed to fetch");
    const all = files(), key = role === "script" ? id : id + ":" + role;
    if (o.method !== "PUT") return key in all ? json({ text: all[key], version: "v" + all[key].length }) : json({}, 404);
    all[key] = o.body;
    localStorage.setItem(KEY, JSON.stringify(all));
    return json({ version: "v" + o.body.length });
  };
})();`;
async function runStudioVideo() {
  const profile = await openProfile();
  const openVideo = async (page) => {
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: HELPER });
    await page.open();
    await page.eval(`document.dispatchEvent(new CustomEvent("techies:videoselect", { detail: { id: "v", video: { id: "v", title: "Video" } } })); true`);
    await page.until(`!document.querySelector("#layout").hidden && document.querySelector("#script").textContent.includes("line.")`, "the video's script");
  };
  const one = await profile.tab();
  await openVideo(one);
  await one.eval(`localStorage.setItem("smoke:helperOff", "1"); true`);
  await one.typeAtEnd(" Typed while the helper is off.");
  await one.until(`document.querySelector("#saveState").dataset.state === "error"`, "the save fails", 6000);
  await one.crash();
  const two = await profile.tab();
  await openVideo(two);
  check(/^Unsaved changes from/.test(await banner(two)), "Studio video: unsaved words are offered after a crash", await banner(two));
  await two.eval(`localStorage.removeItem("smoke:helperOff"); true`);
  await clickBanner(two, "Restore");
  await two.settled("the video's script is saved after Restore");
  check(await two.eval(`JSON.parse(localStorage.getItem("smoke:studio")).v.includes("Typed while the helper is off.")`), "Studio video: Restore saves them to the video's script");
  // Another app changes the script; the person opens that version and gets their own words offered.
  await two.eval(`localStorage.setItem("smoke:studio", JSON.stringify({ v: "# Video\\n\\nAnother app's line.\\n" })); true`);
  await two.typeAtEnd(" My own words.");
  await two.until(`document.querySelector("#banner").textContent.startsWith("The file changed")`, "the changed-on-disk line", 6000);
  // Another line may cover the question; it is back when that line ends (TOOLS-655).
  const pick = (id, title) => two.eval(`document.dispatchEvent(new CustomEvent("techies:videoselect", { detail: { id: ${JSON.stringify(id)}, video: { id: ${JSON.stringify(id)}, title: ${JSON.stringify(title)} } } })); true`);
  await two.typeAtEnd(" ");
  await pick("w", "Next one");
  await two.until(`document.querySelector("#banner").textContent.startsWith("Unsaved edits")`, "a video picked while typing asks first");
  await clickBanner(two, "Stay here");
  check(/^The file changed on disk at .*Save mineOpen that version$/.test(await banner(two)), "Studio video: the changed-on-disk question is back after Stay here", await banner(two));
  // With the browser's storage full, those words are only on screen: no other script takes their place.
  await two.eval(`(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("script-editor:tabDraft:")) localStorage.removeItem(k);
    let n = 0; for (let size = 1 << 20; size;) { try { localStorage.setItem("smoke:fill" + n, "x".repeat(size)); n++; } catch { size >>= 1; } } return n; })()`);
  await sleep(2100); // a video picked while someone types asks first
  await two.eval(`document.dispatchEvent(new CustomEvent("techies:videoselect", { detail: { id: "w", video: { id: "w", title: "Next one" } } })); true`);
  await two.until(`document.querySelector("#banner").textContent.includes("Couldn't open Next one")`, "the line says why the next video doesn't open");
  check(await two.eval(`document.querySelector("#script").textContent.includes("My own words.") && document.querySelectorAll("#banner button").length === 2`),
    "Storage full: the script with unsaved words stays open, and its question keeps its two answers", await banner(two));
  await two.eval(`for (const k of Object.keys(localStorage)) if (k.startsWith("smoke:fill")) localStorage.removeItem(k); true`);
  await clickBanner(two, "Open that version");
  await two.until(`document.querySelector("#script").textContent.includes("Another app's line.")`, "that version opens");
  check(/^Unsaved changes from/.test(await banner(two)), "Studio video: Open that version offers your own words", await banner(two));
  await clickBanner(two, "Restore");
  await two.until(`document.querySelector("#script").textContent.includes("My own words.")`, "Restore brings your own words back");
  await two.settled("your own words are saved");
  // A video without a script yet: its first save makes the file (TOOLS-655).
  await sleep(2100); // a video picked while someone types asks first
  await pick("n", "New one");
  await two.until(`document.querySelector("#script").textContent.includes("New one")`, "the new video's script");
  await two.eval(`(() => { const el = document.querySelector("#script .block"); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  await two.send("Input.insertText", { text: " first words" });
  await two.until(`JSON.parse(localStorage.getItem("smoke:studio")).n?.includes("New one first words")`, "Studio video: the first save writes the file");
  check(await banner(two) === "", "Studio video: the first save asks nothing", await banner(two));
  await noErrors(two, "Studio video");
  await profile.close();
}

// 7b2. The script asked for last is the one that opens (TOOLS-657): a double click on New script makes one script, with
// its file, and a demo that arrives late replaces nothing.
async function runAskedLast() {
  const profile = await openProfile();
  const page = await profile.tab();
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => { const real = window.fetch; window.fetch = async (url, o) => { if (String(url).includes("demo-good-script.md")) await new Promise((go) => { window.__demo = go; }); if (String(url).includes("/videos/slow/")) { if (!window.__answers) await new Promise((go) => { window.__video = go; }); return Response.json({ text: "# Slow video\\n", version: "v1" }); } return real(url, o); }; })();` });
  await page.open();
  await page.eval(`(() => { const b = document.querySelector("#emptyNew"); b.click(); b.click(); })()`);
  await page.until(`!document.querySelector("#layout").hidden`, "the new script");
  await sleep(500);
  check((await list(page, "scripts")).length === 1, "double click on New script: one script", (await list(page, "scripts")).join());
  await page.send("Input.insertText", { text: "Clicked twice" });
  await page.until(`document.querySelector("#fileName").textContent === "clicked-twice.md"`, "it saves itself under its title's name", 6000);
  check((await read(page, "scripts", "clicked-twice.md"))?.startsWith("# Clicked twice"), "double click on New script: the script has a file that saves itself");
  await page.settled();
  await page.reload();
  await page.steady("#emptySample");
  await page.click("#emptySample");
  await page.until(`!!window.__demo`, "the demo is on its way");
  await page.click("#emptyReopen");
  await page.until(`document.querySelector("#fileName").textContent === "clicked-twice.md" && !document.querySelector("#layout").hidden`, "the person's own script opens meanwhile");
  await page.eval(`window.__demo(); true`);
  await sleep(700);
  check(await page.eval(`document.querySelector("#fileName").textContent`) === "clicked-twice.md", "a demo that arrives late leaves the open script alone", await page.eval(`document.querySelector("#fileName").textContent`));
  check(await banner(page) === "", "and says nothing", await banner(page));
  // A Studio video that is slow to answer holds up nothing, and does not come over the script asked for after it.
  await page.eval(`document.dispatchEvent(new CustomEvent("techies:videoselect", { detail: { id: "slow", video: { id: "slow", title: "Slow video" } } })); true`);
  await page.until(`!!window.__video`, "the video is on its way");
  await page.eval(`document.querySelector("#menuNew").click(); true`);
  check(await page.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "New script opens while the video hangs", 3000), "a script asked for after a slow Studio video opens at once");
  await page.eval(`window.__answers = true; window.__video(); true`);
  await sleep(700);
  check(await page.eval(`document.querySelector("#fileName").textContent`) === "untitled-script.md" && await banner(page) === "", "and stays when the video answers", `${await page.eval(`document.querySelector("#fileName").textContent`)} ${await banner(page)}`);
  await noErrors(page, "The script asked for last");
  await profile.close();
}

// 7c. Two tabs never overwrite each other (TOOLS-656). A file on the computer open in both: tab two's save waits for
// the whole of tab one's, finds other words and asks.
async function runDiskTwoTabs() {
  const profile = await openProfile();
  const one = await profile.tab(), two = await profile.tab();
  await one.open();
  await writeOutside(one, "talk.md", FILE("Talk", "Start."));
  await openDisk(one, "talk.md");
  await two.open();
  await openDisk(two, "talk.md");
  await one.eval(`window.__slow["talk.md"] = 1500; true`);
  await one.send("Page.bringToFront");
  await one.typeAtEnd(" Tab one's words.");
  await one.saveKey();
  await one.until(`window.__writes.some((w) => w.text.includes("Tab one's words."))`, "tab one's write is on its way");
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" Tab two's words.");
  await two.saveKey();
  await sleep(500);
  check(!(await two.eval(`window.__writes`)).length, "disk file, two tabs: tab two's save waits while tab one's runs");
  check(await two.until(`/^The file changed on disk at/.test(document.querySelector("#banner").textContent)`, "tab two's changed-on-disk line"), "disk file, two tabs: tab two is asked");
  check(await read(two, "disk", "talk.md") === FILE("Talk", "Start. Tab one's words."), "disk file, two tabs: tab one's words are in the file", await read(two, "disk", "talk.md"));
  check((await two.script()).includes("Tab two's words."), "disk file, two tabs: tab two still has its own");
  await clickBanner(two, "Open that version");
  await two.until(`document.querySelector("#script").textContent.includes("Tab one's words.")`, "tab one's version opens in tab two");
  check(/^Unsaved changes from/.test(await banner(two)), "disk file, two tabs: tab two's words wait as unsaved changes", await banner(two));
  await noErrors(one, "disk file, two tabs (one)");
  await noErrors(two, "disk file, two tabs (two)");
  await profile.close();
}
// A browser script open in both tabs keeps its name when tab one changes its title, and can't be deleted from tab one;
// when its file goes anyway, tab two keeps its words and saves a copy.
async function runScriptGone() {
  const profile = await openProfile();
  const one = await profile.tab(), two = await profile.tab();
  await one.open();
  await newScript(one, "Shared name", "First words.", "shared-name.md");
  await reopenIn(two, "shared-name.md");
  await one.send("Page.bringToFront");
  await one.eval(`(() => { const el = document.querySelector("#script .block"); el.focus(); getSelection().selectAllChildren(el); getSelection().collapseToEnd(); })()`);
  await one.send("Input.insertText", { text: " changed" });
  await one.saveKey();
  await one.settled("tab one saved under the new title");
  await sleep(400);
  check(JSON.stringify(await list(one, "scripts")) === '["shared-name.md"]', "title changed: the script keeps its name while tab two has it open", (await list(one, "scripts")).join());
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" From tab two.");
  await two.until(`/^The file changed on disk at/.test(document.querySelector("#banner").textContent)`, "tab two sees tab one's title");
  await clickBanner(two, "Save mine");
  await two.settled("tab two saved");
  check((await read(two, "scripts", "shared-name.md")).includes("From tab two."), "title changed: tab two still saves into it");
  // Tab one opens another script and asks to delete this one.
  await one.send("Page.bringToFront");
  await one.click("#docSwitch");
  await one.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await one.eval(`document.querySelector("#menuNew").click(); true`);
  await one.until(`document.querySelector("#fileName").textContent === "untitled-script.md"`, "a new script in tab one");
  await one.click("#docSwitch");
  const X = `[...document.querySelectorAll("#scriptList .scripts__row")].find((li) => li.textContent.includes("shared-name.md"))?.querySelector(".scripts__remove, .scripts__delete")`;
  await one.until(`!!${X}`, "the row's delete button");
  await one.eval(`${X}.focus(); ${X}.click(); ${X}.click(); true`);
  check(await one.until(`${X}.textContent === "In use elsewhere"`, "the button's answer"), "delete: refused on the button while tab two has the script open", await one.eval(`${X}.textContent`));
  if (process.env.SHOTS) await shot(one, "delete-refused");
  check((await list(one, "scripts")).includes("shared-name.md"), "delete: the script is still there");
  await one.eval(`${X}.blur(); true`);
  check(await one.eval(`${X}.getAttribute("aria-label") === "Delete shared-name.md" && !${X}.textContent.trim()`), "delete: leaving the button brings its × back");
  await one.press("Escape", "Escape", 27);
  // Its file goes some other way (a tab from before this release).
  await one.eval(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"); await d.removeEntry("shared-name.md"); return true; })()`);
  await two.send("Page.bringToFront");
  await two.typeAtEnd(" After it went.");
  check(await two.until(`document.querySelector("#banner").textContent.startsWith("shared-name.md is gone: it was renamed or deleted elsewhere")`, "the line that says so"), "file gone: tab two says so", await banner(two));
  check(await two.eval(`document.querySelector("#saveState").textContent`) === "Not saved" && (await two.script()).includes("After it went."), "file gone: the words stay on screen, marked Not saved");
  check(!(await list(two, "scripts")).includes("shared-name.md"), "file gone: it is not made again by itself", (await list(two, "scripts")).join());
  if (process.env.SHOTS) await shot(two, "file-gone");
  await two.click("#docSwitch");
  await two.until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
  await two.eval(`document.querySelector("#menuNew").click(); true`);
  check(await two.until(`document.querySelector("#banner").textContent.includes("save a copy of shared-name.md first")`, "why nothing opens"), "file gone: another script doesn't take its words' place", await banner(two));
  await clickBanner(two, "Save a copy");
  await two.settled("the copy is saved");
  const name = await two.eval(`document.querySelector("#fileName").textContent`);
  check(name !== "shared-name.md" && (await read(two, "scripts", name))?.includes("After it went.") && await banner(two) === "", "file gone: Save a copy keeps the words under a free name", `${name} ${await banner(two)}`);
  await two.typeAtEnd(" And on.");
  await two.settled("the copy saves itself");
  await sleep(300); // it may take its title's name now, as any browser script does
  check((await read(two, "scripts", await two.eval(`document.querySelector("#fileName").textContent`)))?.includes("And on."), "file gone: the copy saves itself from then on", (await list(two, "scripts")).join());
  await noErrors(one, "script gone (one)");
  await noErrors(two, "script gone (two)");
  await profile.close();
}
// The B-roll list kept in the browser, the script open in both tabs: both tabs' shots stay, and a change of a shot the
// other tab changed says so in the card.
async function runBrollTwoTabs() {
  const profile = await openProfile();
  const one = await profile.tab(), two = await profile.tab();
  const card = `!document.querySelector("#shotCard").hidden`;
  const addShot = async (page, what) => {
    await page.send("Page.bringToFront");
    await page.eval(`(() => { const el = [...document.querySelectorAll('#script .block[data-type="para"]')].at(-1), r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`);
    await page.until(`!document.querySelector("#editBar").hidden`, "the edit bar");
    await page.click("#askInput");
    await page.send("Input.insertText", { text: "add b-roll" });
    for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
    await page.until(card, "the shot card");
    await page.send("Input.insertText", { text: what });
    await page.click("#scSave");
    await page.until(`document.querySelector("#shotCard").hidden`, `${what} is added`);
  };
  const shots = (page) => page.eval(`[...document.querySelectorAll(".shot-frame__jump")].map((b) => b.title).join(" | ")`);
  await one.open();
  await newScript(one, "Two lists", "A spoken line.", "two-lists.md");
  await reopenIn(two, "two-lists.md");
  await addShot(one, "Shot from one");
  await addShot(two, "Shot from two");
  check(await shots(two) === "Shot from one | Shot from two", "B-roll, two tabs: the first shot in each tab goes into one list", await shots(two));
  await addShot(one, "Another from one");
  check(await shots(one) === "Shot from one | Shot from two | Another from one", "B-roll, two tabs: tab one's next shot leaves tab two's alone", await shots(one));
  // Tab two still shows the first shot as it was; tab one changes it.
  const edit = async (page, words) => {
    await page.send("Page.bringToFront");
    await page.click(".shot-frame__jump");
    await page.until(card, "the shot's card");
    await page.eval(`(() => { const f = document.querySelector("#scWhat"); f.value = ${JSON.stringify(words)}; f.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.click("#scSave");
  };
  await edit(one, "Changed by one");
  await one.until(`document.querySelector("#shotCard").hidden`, "tab one's change is saved");
  await edit(two, "Changed by two");
  check(await two.until(`!document.querySelector("#scProblem").hidden && document.querySelector("#scProblem").textContent === "Not saved: B1 was changed elsewhere. Press again to go on"`, "the card says so"), "B-roll, two tabs: a shot changed in the other tab is not written over", await two.eval(`document.querySelector("#scProblem").textContent`));
  check((await shots(two)).startsWith("Changed by one") && await two.eval(`document.querySelector("#scWhat").value`) === "Changed by two", "B-roll, two tabs: the frame shows the newer shot, the card keeps the typed words", await shots(two));
  if (process.env.SHOTS) await shot(two, "shot-changed");
  await two.click("#scSave");
  await two.until(`document.querySelector("#shotCard").hidden`, "the second press saves it");
  await two.reload();
  await two.steady("#emptyReopen");
  await two.click("#emptyReopen");
  await two.until(`document.querySelectorAll(".shot-frame__jump").length === 3`, "the kept list");
  check(await shots(two) === "Changed by two | Shot from two | Another from one", "B-roll, two tabs: after a reload the list has it all", await shots(two));
  // Tab two leaves the script; its title changes in tab one: the file and the whole list take the new name together.
  await two.open();
  await one.send("Page.bringToFront");
  await one.eval(`(() => { const el = document.querySelector('#script .block[data-type="title"]'); el.focus(); getSelection().selectAllChildren(el); })()`);
  await one.send("Input.insertText", { text: "One list" });
  await one.saveKey();
  await one.until(`document.querySelector("#fileName").textContent === "one-list.md"`, "the script takes its title's name");
  await one.settled();
  const kept = (name) => one.eval(`new Promise((res) => { const r = indexedDB.open("script-editor", 1); r.onsuccess = () => { const s = r.result.transaction("handles").objectStore("handles"), a = s.get("broll:${name}"), b = s.get("brollList:${name}"); b.onsuccess = () => res(JSON.stringify([!!a.result, (b.result ?? "").match(/Changed by two|Shot from two|Another from one/g)?.length ?? 0])); }; })`);
  check(await kept("one-list.md") === "[true,3]" && await kept("two-lists.md") === "[false,0]", "B-roll, two tabs: a renamed script takes its link and list along", `${await kept("one-list.md")} ${await kept("two-lists.md")}`);
  // Tab two adds a shot tab one has not seen: Unlink there changes nothing, says so and shows it. The next Unlink goes.
  await reopenIn(two, "one-list.md");
  await addShot(two, "Unseen in one");
  const unlink = async () => { await one.send("Page.bringToFront"); await one.click(`#viewSwitch [data-view="board"]`); await one.click(`#board [data-act="unlink"]`); };
  await unlink();
  const line = `document.querySelector("#board .board__problem")`;
  check(await one.until(`${line}?.checkVisibility() && ${line}.textContent === "Not saved: the B-roll list was changed in another tab"`, "the Storyboard says so"), "B-roll, two tabs: Unlink leaves a list with shots it has not shown", await one.eval(`document.querySelector(".board__bar").textContent`));
  check(await one.eval(`document.querySelector("#board").textContent.includes("Unseen in one")`), "B-roll, two tabs: and shows them");
  if (process.env.SHOTS) await shot(one, "unlink-refused");
  await unlink();
  await one.until(`!document.querySelector('#board [data-act="unlink"]')`, "the second Unlink goes");
  check(await kept("one-list.md") === "[false,0]", "B-roll, two tabs: then the link and the list go together", await kept("one-list.md"));
  await noErrors(one, "B-roll, two tabs (one)");
  await noErrors(two, "B-roll, two tabs (two)");
  await profile.close();
}
// SHOTS=<folder>: pictures of what is new on screen, at 1280 and 390 px.
async function shot(page, name) {
  const { writeFileSync } = await import("node:fs");
  for (const width of [1280, 390]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 800, deviceScaleFactor: 1, mobile: width < 500 });
    await sleep(300);
    writeFileSync(`${process.env.SHOTS}/${name}-${width}.png`, Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  }
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
}

// 8. Share to edit: a guest's typing reaches the host's file through the host's own save; the guest's browser keeps
// no copy and Ctrl+S there writes nothing.
async function runShare() {
  const host = await openProfile();
  const page = await host.tab();
  await page.open();
  await writeOutside(page, "joint.md", FILE("Joint", "Host line."));
  await openDisk(page, "joint.md");
  await page.eval(`Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.__link = t; } } }); true`);
  await page.click("#shareBtn");
  await page.until(`!!window.__link`, "the share link");
  const guestProfile = await openProfile();
  const guest = await guestProfile.tab();
  await guest.send("Page.navigate", { url: await page.eval(`window.__link`) });
  await guest.until(`!document.querySelector("#joinForm").hidden`, "the Join form", 10000);
  await guest.eval(`document.querySelector("#joinName").value = "Guest"; true`);
  await guest.click("#joinForm button");
  await guest.until(`document.querySelector("#script").textContent.includes("Host line.")`, "the guest's copy", 12000);
  await guest.send("Page.bringToFront");
  await guest.typeAtEnd(" Guest words.", "Host line.");
  await guest.saveKey();
  await page.until(`(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); return (await (await (await d.getFileHandle("joint.md")).getFile()).text()).includes("Guest words."); })()`, "the host's file has the guest's words", 10000);
  check((await read(page, "disk", "joint.md")).includes("Host line. Guest words."), "share: the guest's words are saved to the host's file");
  check(!(await list(guest, "scripts")).length && !(await list(guest, "disk")).length, "share: the guest's browser keeps no copy");
  check(!(await guest.eval(`window.__writes`)).length, "share: the guest's Ctrl+S writes nothing");
  check(await guest.eval(`Object.keys(localStorage).every((k) => !/^script-editor:(draft|tabDraft):/.test(k))`), "share: the guest keeps no draft");
  await noErrors(page, "share (host)");
  await noErrors(guest, "share (guest)");
  await guestProfile.close();
  await host.close();
}

const only = process.env.ONLY ? process.env.ONLY.split(",") : null;
for (const run of [runNewScript, runDraft, runDiskFile, runMoveToFile, runMoveCopyStays, runMoveOpenElsewhere, runSameMoment, runSwitch, runBrollLink, runPageHide, runTwoTabs, runStudioVideo, runAskedLast, runDiskTwoTabs, runScriptGone, runBrollTwoTabs, runShare]) {
  if (only && !only.includes(run.name)) continue;
  try { await run(); } catch (e) { check(false, `${run.name} stopped`, e.message); }
}
cdp.close();
console.log(failures ? `FAIL ${failures}` : "ok all");
process.exit(failures ? 1 : 0);
