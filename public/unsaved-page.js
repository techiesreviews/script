import { readUnsaved } from "./unsaved.js";
import { initTheme } from "./suite/suite-nav.js";

function download(blob, filename) {
  const link = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    link.href = url;
    link.download = filename;
    link.click();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

const ORIGINS = { uncertain: "Original unknown", shared: "Name also used by a moved or deleted script", deleted: "In Deleted scripts" };

function notice(result) {
  if (result.unavailable) return "Couldn’t read all copies.";
  const messages = [];
  if (result.active) messages.push("Open in another tab (" + result.active + ")");
  if (result.invalid) messages.push("Unreadable copies (" + result.invalid + ")");
  if (result.unsupported) messages.push("Unsupported format (" + result.unsupported + ")");
  return messages.join(" · ") || (result.items.length ? "" : "No unsaved changes found.");
}

// "Launch talk.md", copy 2 → "Launch talk (copy 2).md", without what a file name can't hold.
function fileName(name, number, format) {
  const base = name.replace(/\.(?:md|markdown|txt)$/i, "").replace(/[\p{Cc}\\/:*?"<>|]/gu, "-").replace(/^[.\s]+/, "");
  return ([...base].slice(0, 50).join("").trim() || "script") + " (copy " + number + ")." + format;
}

const canDownloadWords = text => typeof text === "string" && !/[\ud800-\udfff]/u.test(text);

// A preview is a choice for this page only. A slower read must never replace
// a later choice or start a download after Back or Refresh.
export function mountUnsaved(page, load, save = download) {
  const el = id => page.getElementById(id);
  const copies = el("copies"), status = el("status");
  let request = 0;

  function reset() {
    request++;
    el("preview").hidden = true;
    copies.hidden = false;
    for (const id of ["words", "heading", "notes", "metadata"]) el(id).textContent = "";
    el("more").open = false;
    el("markdown").onclick = el("details").onclick = el("back").onclick = null;
  }

  async function choose(item, number, button, format) {
    // A download never cancels another one. Back, Refresh and another choice do.
    const mine = format ? request : ++request;
    const data = await item.read();
    if (mine !== request) return;
    if (!data) {
      reset();
      copies.replaceChildren();
      status.textContent = "Copies changed or couldn’t be read. Refresh to try again.";
      el("refresh").focus();
      return;
    }
    const { text, ...metadata } = data;
    if (format) {
      const markdown = format === "md";
      if (markdown && !canDownloadWords(text)) return;
      try {
        const blob = markdown ? new Blob([text], { type: "text/markdown;charset=utf-8" }) :
          new Blob([JSON.stringify(data)], { type: "application/json" });
        save(blob, fileName(item.name, number, format));
      } catch { status.textContent = "Couldn’t download this copy."; }
      return;
    }

    copies.hidden = true;
    el("heading").textContent = item.name + " · Copy " + number;
    el("words").textContent = typeof text === "string" ? text : "No words in this copy.";
    // A damaged copy can hold anything in the place of its asks.
    const notes = (Array.isArray(data.asks) ? data.asks : []).filter(a => a?.answer?.kind === "note" && typeof a.answer.text === "string").map(a => a.answer.text);
    el("notes").textContent = notes.join("\n\n");
    el("noteSection").hidden = !notes.length;
    el("metadata").textContent = JSON.stringify(metadata, null, 2);
    el("markdown").hidden = !canDownloadWords(text);
    el("markdown").onclick = () => choose(item, number, button, "md");
    el("details").onclick = () => choose(item, number, button, "json");
    el("back").onclick = () => { reset(); button.focus(); };
    el("preview").hidden = false;
    el("heading").focus();
  }

  async function refresh() {
    reset();
    const mine = request;
    status.textContent = "Reading copies…";
    copies.replaceChildren();
    const result = await load();
    if (mine !== request) return;
    status.textContent = notice(result);
    result.items.forEach((item, index) => {
      const li = page.createElement("li"), button = page.createElement("button");
      const title = page.createElement("bdi"), info = page.createElement("small");
      button.type = "button";
      button.className = "scripts__recover";
      title.textContent = item.name;
      const label = ["Copy " + (index + 1)];
      if (ORIGINS[item.kind]) label.push(ORIGINS[item.kind]);
      if (item.group) label.unshift("Script " + item.group);
      const date = new Date(item.at || NaN); // a damaged time can lie outside what a date can hold
      if (!Number.isNaN(date.getTime())) label.push(date.toLocaleString());
      info.textContent = label.join(" · ");
      button.append(title, info);
      button.onclick = () => choose(item, index + 1, button);
      li.append(button);
      copies.append(li);
    });
  }
  el("refresh").onclick = () => { el("refresh").focus(); return refresh(); };
  return refresh();
}

if (typeof document !== "undefined") {
  // A browser can refuse cookies. The page then follows the system's theme.
  try { initTheme(); } catch { /* the words matter more */ }
  mountUnsaved(document, () => readUnsaved({
    get localStorage() { return window.localStorage; },
    get indexedDB() { return window.indexedDB; },
    get locks() { return navigator.locks; },
  }));
}
