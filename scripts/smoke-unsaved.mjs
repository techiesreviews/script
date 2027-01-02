#!/usr/bin/env node
// Browser check for the Unsaved changes page and the menus that lead to it: long titles, normal and larger text (up to double),
// at 390 and 320 px with real taps and at 1280 px without. It presses real buttons and reads the files Chrome saves.
// The scripts are made up and live in a fresh profile, put in the shapes a damaged record or a stopped Restore leaves.
// Start the Worker with its assets first (`npx --yes wrangler@4 dev --port <port>`) and a headless Chrome, then:
//   node scripts/smoke-unsaved.mjs <base URL> <Chrome debugging port> [screenshot folder]
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { attach, click, connectChrome, untilOn } from "./lib/cdp.mjs";

const BASE = (process.argv[2] || "http://127.0.0.1:8787").replace(/\/$/, "");
const PORT = process.argv[3] || "9222", SHOTS = process.argv[4] || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
let failures = 0;
const check = (ok, label, extra = "") => {
  console.log(`${ok ? "ok" : "FAIL"} ${label}${!ok && extra !== "" ? ` (${extra})` : ""}`);
  if (!ok) failures++;
};
const { send } = await connectChrome(PORT);

const LONG = "A made-up walk along the river with many stops, two dogs and one very long title that never seems to end.md";
const UNBROKEN = `${"Unbrokentitle".repeat(12)}.md`;
const [ONE, TWO, HELD] = ["a", "b", "c"].map((end) => `b3210000-0000-4000-8000-00000000000${end}`);
function seed({ LONG, UNBROKEN, ONE, TWO, HELD }) {
  const draft = (text, extra) => ({ text, at: 1700000000000, asks: [], ...extra });
  const put = (key, value) => localStorage.setItem("script-editor:" + key, JSON.stringify(value));
  const restored = (id, name) => "tabDraft:restore" + id.replaceAll("-", "") + "-0:" + name;
  const once = JSON.stringify(draft("Shown once"));
  put("draft:" + UNBROKEN, draft("Unbroken words", { broll: { handle: true }, at: 8.64e15 + 1 }));
  const back = (id) => "walk-restored-" + id.replaceAll("-", "") + ".md";
  put(restored(TWO, back(HELD)), draft("Shown once"));
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("script-editor", 1);
    open.onerror = reject;
    open.onupgradeneeded = () => open.result.createObjectStore("handles");
    open.onsuccess = () => {
      const tx = open.result.transaction("handles", "readwrite"), store = tx.objectStore("handles");
      const record = (id, item) => store.put({ id, date: 1700000000000, ...item }, "deletedScript:" + id);
      record(ONE, { name: LONG, local: [["draft:", JSON.stringify(draft("First words"))], ["draft:", JSON.stringify(draft("Second words"))]] });
      record(TWO, { name: "walk.md", history: { name: back(ONE), browser: true, at: 1 }, local: [[restored(ONE, ""), once]] });
      record(HELD, { name: LONG, history: "x", list: 1, local: [["brollList:", "{"]] }); // damaged, yet Restore brings its words back
      tx.onerror = reject;
      tx.oncomplete = async () => {
        open.result.close();
        const root = await navigator.storage.getDirectory(), folder = await root.getDirectoryHandle("deleted-scripts", { create: true });
        const writer = await (await folder.getFileHandle(HELD, { create: true })).createWritable();
        await writer.write("# Made up\n");
        await writer.close();
        const other = await (await (await root.getDirectoryHandle("scripts", { create: true })).getFileHandle("another.md", { create: true })).createWritable();
        await other.write("# Another\n");
        await other.close();
        resolve(true);
      };
    };
  });
}

// Everything a finger or a mouse can press, that is on screen in this part of the page.
// Measured against the phone's own width: a page that runs off the side makes innerWidth grow along.
const measure = (part, width) => `(() => {
  const inside = [...document.querySelectorAll(${JSON.stringify(part)} + " :is(button, a)")].filter((el) => el.checkVisibility({ visibilityProperty: true }) && el.getClientRects().length);
  const rows = inside.map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent.trim().slice(0, 40) || el.getAttribute("aria-label"), height: r.height, width: r.width, left: r.left, right: r.right, cut: !!el.textContent.trim() && el.scrollWidth > el.clientWidth + 1 }; });
  return { rows, wide: document.documentElement.scrollWidth - ${width} };
})()`;

const total = Date.now();
async function round({ width, height, touch, size }) {
  const at = `${width} px${size > 16 ? `, text ${size / 16} times as large` : ""}`, name = `${width}-${size}`;
  const { browserContextId } = await send("Target.createBrowserContext");
  const folder = mkdtempSync(join(tmpdir(), "smoke-unsaved-"));
  await send("Browser.setDownloadBehavior", { behavior: "allow", browserContextId, downloadPath: folder });
  const page = await attach(send, browserContextId);
  const until = untilOn(page, (label) => check(false, `${at}: timed out: ${label}`));
  const shot = async (what) => {
    if (SHOTS) writeFileSync(join(SHOTS, `${name}-${what}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64"));
  };
  const sizes = async (part, what) => {
    const { rows, wide } = await page.eval(measure(part, width));
    const own = rows;
    check(own.length > 0, `${at}: ${what} has something to press`);
    if (touch) check(own.every((r) => r.height >= 43.99), `${at}: everything to press in ${what} is at least 44 px high`, JSON.stringify(own.filter((r) => r.height < 43.99)));
    if (touch) check(own.every((r) => r.width >= 43.99), `${at}: everything to press in ${what} is at least 44 px wide`, JSON.stringify(own.filter((r) => r.width < 43.99)));
    check(wide <= 0 && rows.every((r) => r.left >= 0 && r.right <= width + 0.5 && !r.cut), `${at}: nothing in ${what} runs off the side`, JSON.stringify([wide, rows.filter((r) => r.cut || r.right > width)]));
    return own;
  };
  const grows = async (rows, what) => {
    const px = await page.eval(`[...document.querySelectorAll(${JSON.stringify(rows)})].filter((el) => el.checkVisibility()).map((el) => parseFloat(getComputedStyle(el).fontSize))`);
    check(px.length > 0 && px.every((n) => n === size * 0.875), `${at}: the text of ${what} grows with the browser's text size`, px.join());
  };
  try {
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: touch });
    if (touch) await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Page.setFontSizes", { fontSizes: { standard: size } });

    // The seed must be there before the page's own script reads it.
    await page.send("Page.navigate", { url: `${BASE}/unsaved.html` });
    await until(`document.readyState === "complete" && document.querySelector("#status").textContent !== "Reading copies…"`, "the page");
    await page.eval(`(${seed})(${JSON.stringify({ LONG, UNBROKEN, ONE, TWO, HELD })})`);
    check(await page.eval(`parseFloat(getComputedStyle(document.documentElement).fontSize)`) === size, `${at}: the text size is set`);
    await click(page, "#refresh");
    await until(`document.querySelectorAll("#copies button").length > 0`, "the list");
    const list = await page.eval(`[...document.querySelectorAll("#copies button")].map((b) => b.textContent)`);
    check(list.length === 4 && !list.join().includes("Invalid Date"), `${at}: four copies are listed, one of them for the draft that was restored twice`, JSON.stringify(list));
    await sizes("main", "the list");
    await grows("#copies button", "the list");
    await shot("list");

    // Open and save each copy. The two under one storage key must each give their own words.
    const got = [];
    for (let i = 0; i < list.length; i++) {
      await click(page, `#copies li:nth-child(${i + 1}) button`);
      await until(`!document.querySelector("#preview").hidden`, `copy ${i + 1}`);
      const shown = await page.eval(`document.querySelector("#words").textContent`);
      if (i === 0) {
        await sizes("main", "an open copy");
        check(!/[{}[\]]/.test(await page.eval(`document.querySelector("main").innerText`)), `${at}: an open copy shows words, no code`);
        await shot("copy");
      }
      const before = readdirSync(folder).length;
      await click(page, "#markdown");
      for (let n = 0; n < 60 && !(readdirSync(folder).length > before && readdirSync(folder).every((f) => f.endsWith(".md"))); n++) await sleep(50);
      const file = readdirSync(folder).find((f) => f.endsWith(` (copy ${i + 1}).md`));
      got.push([shown, file ? readFileSync(join(folder, file), "utf8") : "no file"]);
      await click(page, "#back");
    }
    check(got.every(([shown, saved]) => shown === saved) && got.map(([shown]) => shown).sort().join() === "First words,Second words,Shown once,Unbroken words",
      `${at}: every copy shows and saves its own words`, JSON.stringify(got));

    // The menus that lead here, with a script open.
    await page.send("Page.navigate", { url: `${BASE}/` });
    await until(`document.querySelector("#emptyNew")?.checkVisibility() && document.querySelector("#emptyDeleted")?.checkVisibility()`, "the opening screen");
    await sizes(".empty__actions", "the opening screen");
    const split = await page.eval(`(() => { const text = document.querySelector("#reopenLabel").firstChild, range = document.createRange();
      return [...text.data.matchAll(/\\S+/g)].filter((m) => { range.setStart(text, m.index); range.setEnd(text, m.index + m[0].length); return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1; }).map((m) => m[0]); })()`);
    check(split.length === 0, `${at}: Reopen keeps its words whole`, split.join());
    await shot("opening");
    await click(page, "#emptyNew");
    // The top bar's buttons come in one after another and move the name: press it once it has its place.
    await until(`document.querySelector("#docSwitch").checkVisibility() && document.querySelector("#fileName").textContent && new Promise((done) => {
      const at = () => JSON.stringify(document.querySelector("#docSwitch").getBoundingClientRect()), was = at();
      setTimeout(() => done(at() === was), 400);
    })`, "a new script");
    await shot("bar");
    if (touch) {
      // Nothing may cover the script's name or another button: the middle of each one is its own.
      const covered = await page.eval(`(() => { const seen = [...document.querySelectorAll(".top :is(button, a)")].filter((el) => el.checkVisibility() && !el.closest("[popover]"));
        return seen.filter((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !el.contains(hit) || r.left < 0 || r.right > ${width} + 0.5; }).map((el) => el.id || el.textContent.trim()); })()`);
      check(covered.length === 0, `${at}: nothing in the top bar is covered or off the side`, covered.join());
      const name = await page.eval(`(() => { const r = document.querySelector("#docSwitch").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width }; })()`);
      if (size > 16) check(name.width >= 5 * size, `${at}: the top bar has room for the script's name`, name.width);
      await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: name.x, y: name.y }] });
      await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else await click(page, "#docSwitch");
    await until(`document.querySelector("#scriptMenu").matches(":popover-open") && document.querySelector("#menuDeleted").checkVisibility() && document.querySelector("#scriptList .scripts__open")`, "the script menu");
    await sleep(250); // its fade
    const menu = await sizes("#scriptMenu", "the script menu");
    // With larger text a script's row takes a second line for its Browser tag, so its name stays readable.
    const heights = await page.eval(`[...document.querySelectorAll("#scriptMenu ${size > 16 ? ".menu-action" : ":is(.menu-action, .scripts__open)"}")].filter((el) => el.checkVisibility()).map((el) => el.getBoundingClientRect().height)`);
    check(heights.length > 2 && new Set(heights.map((h) => Math.round(h))).size === 1, `${at}: the rows of the script menu have one height`, JSON.stringify(heights));
    check(menu.some((r) => r.text === "Delete another.md"), `${at}: the menu has a script with its ×`, JSON.stringify(menu.map((r) => r.text)));
    await grows("#scriptMenu :is(.menu-action, .scripts__open)", "the script menu");
    const name = await page.eval(`document.querySelector("#scriptList .scripts__name").getBoundingClientRect().width`);
    check(name >= 6 * size, `${at}: the script menu shows the script's name`, name);
    if (!touch) check(menu[0].height === 2.25 * size, `${at}: the script menu keeps its height without touch`, menu[0].height);
    await shot("menu");
    await click(page, "#menuDeleted");
    await until(`document.querySelector("#deletedMenu").matches(":popover-open") && document.querySelector("#deletedList .scripts__recover")`, "Deleted scripts");
    await sleep(250);
    await sizes("#deletedMenu", "Deleted scripts");
    const [seen, over] = await page.eval(`(() => { const list = document.querySelector("#deletedList"); return [list.querySelector(".scripts__name").getBoundingClientRect().width, list.scrollWidth - list.clientWidth]; })()`);
    check(seen >= 6 * size && over <= 0, `${at}: Deleted scripts shows which script each row restores`, `${seen} px of the name, ${over} px over`);
    await grows("#deletedMenu .scripts__recover", "Deleted scripts");
    if (size === 32) check(await page.eval(`(() => { const a = document.querySelector("#scriptMenu"), r = a.getBoundingClientRect(), d = document.querySelector("#deletedMenu").getBoundingClientRect(); return !a.checkVisibility({ visibilityProperty: true }) || r.bottom <= d.top; })()`), `${at}: Deleted scripts does not lie over the open menu`);
    await shot("deleted");
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await until(`!document.querySelector("#deletedMenu").matches(":popover-open")`, "Deleted scripts closes");
    check(await page.eval(`document.querySelector("#scriptMenu").checkVisibility({ visibilityProperty: true })`), `${at}: Esc on Deleted scripts brings the menu back`);
    await click(page, "#menuDeleted");
    await until(`document.querySelector("#deletedMenu").matches(":popover-open") && document.querySelector("#deletedList .scripts__recover")`, "Deleted scripts again");
    await sleep(250);
    await click(page, "#deletedList .scripts__recover");
    await until(`!document.querySelector("#deletedList .scripts__recover[aria-busy=true]")`, "Restore ends");
    const back = await page.eval(`(async () => { const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("scripts"), words = [];
      for await (const file of folder.values()) if (file.name.includes("-restored-")) words.push(await (await file.getFile()).text());
      return words; })()`);
    check(back.join("|") === "# Made up\n", `${at}: Restore brings back the words of a script whose details are damaged`, JSON.stringify(back));
    check(!(await page.eval(`document.querySelector("#deletedList")?.textContent ?? ""`)).includes("Try again"), `${at}: Restore works at the first try`);
  } finally {
    await send("Target.disposeBrowserContext", { browserContextId });
    rmSync(folder, { recursive: true, force: true });
  }
}

// Larger text on a phone, with a file on the computer whose name is long and that may not be written yet.
const FILE_NAME = "a-long-file-name-for-a-made-up-walk-along-the-river-with-two-dogs.md";
const FILE = "# A made-up walk\n\n" + Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the walk, which goes on along the river.\n\n`).join("");
async function fileRound({ width, height, size }) {
  const at = `file, ${width} px, text ${size / 16} times as large`;
  const { browserContextId } = await send("Target.createBrowserContext");
  const page = await attach(send, browserContextId);
  const until = untilOn(page, (label) => check(false, `${at}: timed out: ${label}`));
  const shot = async (what) => { if (SHOTS) writeFileSync(join(SHOTS, `file-${width}-${size}-${what}.png`), Buffer.from((await page.send("Page.captureScreenshot", { format: "png" })).data, "base64")); };
  // Where a finger lands on a button: its middle, when the button itself is there and inside the screen.
  const tap = async (selector, what) => {
    const spot = await page.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}), r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
      return { x, y, box: [r.left, r.top, r.right, r.bottom].map(Math.round), free: r.width > 0 && el.contains(document.elementFromPoint(x, y)), fits: r.left >= 0 && r.right <= ${width} + 0.5 && el.scrollWidth <= el.clientWidth + 1 }; })()`);
    check(spot.fits, `${at}: ${what} fits on the screen`, spot.box.join());
    check(spot.free, `${at}: nothing covers ${what}`, spot.box.join());
    await page.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: spot.x, y: spot.y }] });
    await page.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  try {
    await page.send("Page.enable");
    await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true });
    await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await page.send("Page.setFontSizes", { fontSizes: { standard: size } });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `
      window.__may = "prompt"; window.__asked = 0;
      FileSystemHandle.prototype.queryPermission = async () => window.__may;
      FileSystemHandle.prototype.requestPermission = async () => { window.__asked++; return window.__may; };
      window.showOpenFilePicker = async () => {
        const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk", { create: true });
        const file = await disk.getFileHandle(${JSON.stringify(FILE_NAME)}, { create: true }), writer = await file.createWritable();
        await writer.write(${JSON.stringify(FILE)}); await writer.close();
        return [file];
      };` });
    await page.send("Page.navigate", { url: `${BASE}/` });
    await until(`document.querySelector("#emptyOpen")?.checkVisibility() && !!window.__scriptEditor`, "the opening screen");
    await click(page, "#emptyOpen");
    await until(`document.querySelector("#docSwitch").checkVisibility()`, "the file");

    // An agent's change ends once the person has scrolled past it, also when the top bar has scrolled away.
    check(await page.eval(`(() => { const { ask, answer } = window.__scriptEditor, id = ask(9, 0, 6); return answer(id, { kind: "replace", text: "Part 9" }); })()`), `${at}: the agent's change goes in`);
    await until(`!!document.querySelector("#script .agent-change")`, "the agent's mark");
    const scroll = async (y) => {
      await page.eval(`dispatchEvent(new WheelEvent("wheel")); scrollBy({ top: ${y}, behavior: "instant" }); true`);
      await sleep(350);
    };
    const mark = () => page.eval(`(() => { const r = document.querySelector("#script .agent-change")?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom, bar: document.querySelector(".top").getBoundingClientRect().bottom } : null; })()`);
    await scroll((await mark()).top - height * 0.7);
    check((await mark())?.bar < 0, `${at}: the bar has scrolled away and the mark below the middle stays`, JSON.stringify(await mark()));
    const now = await mark();
    if (now) await scroll(now.bottom - height * 0.45);
    for (let n = 0; n < 40 && await mark(); n++) await sleep(50); // it fades first
    check(await mark() === null, `${at}: the mark goes once it is above the middle of the screen`, JSON.stringify(await mark()));

    // Now the words differ from the file, which may not be written yet.
    await page.eval(`scrollTo(0, 0); true`);
    await until(`document.querySelector("#allowSave").checkVisibility()`, "Allow saving");
    await sleep(300);
    await shot("allow");
    await tap("#docSwitch", "the script's name");
    await until(`document.querySelector("#scriptMenu").matches(":popover-open")`, "the script menu");
    await page.eval(`document.querySelector("#scriptMenu").hidePopover(); window.__may = "granted"; window.__asked = 0; true`);
    await sleep(250);
    await tap("#allowSave", "Allow saving");
    await until(`document.querySelector("#allowSave").hidden`, "the file may be written");
    await until(`(async () => { const disk = await (await navigator.storage.getDirectory()).getDirectoryHandle("disk"); return (await (await (await disk.getFileHandle(${JSON.stringify(FILE_NAME)})).getFile()).text()).includes("Part 9"); })()`, "the change in the file");
  } finally { await send("Target.disposeBrowserContext", { browserContextId }); }
}

const phone = { height: 844, touch: true };
await Promise.all([...[320, 390].map((width) => fileRound({ width, height: 844, size: 32 })), ...[{ width: 390, size: 16, ...phone }, { width: 390, size: 32, ...phone }, { width: 320, size: 16, ...phone },
  { width: 320, size: 32, ...phone }, { width: 390, size: 20, ...phone }, { width: 390, size: 24, ...phone }, { width: 1280, height: 900, touch: false, size: 16 }].map(round)]);
console.error(`took ${Math.round((Date.now() - total) / 1000)} s`);
console.log(`RESULT: ${failures ? "fail" : "ok"} smoke-unsaved, ${failures} failed`);
process.exit(failures ? 1 : 0);
