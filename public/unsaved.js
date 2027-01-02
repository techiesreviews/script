import { restoredFrom, restoredKey } from "./restored-key.js";
import { readSlots } from "./unsaved-store.js";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const token = value => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
// The record's id and the draft's number in the beginning of a key (all but the script), when it is exactly as Restore
// writes it: written again, it is the same.
function byRestore(start) {
  const [, hex, number] = /^tabDraft:restore([0-9a-f]{32})-(\d+):$/.exec(start) ?? [];
  const id = hex?.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  // The number is a place in a list, and 2 ** 32 - 2 is the last one a list has.
  return uuid(id) && Number(number) < 2 ** 32 - 1 && restoredKey(id, Number(number), "") === start && { id, number: Number(number) };
}
// The same for every key the editor writes a draft under: without a tab, by a tab (drafts.js) or by Restore.
const whole = start => {
  const found = /^(?:draft|tabDraft:[a-z][0-9a-z]{9}(?:-([1-9]\d*))?):$/.exec(start);
  return found ? Number.isSafeInteger(Number(found[1] ?? 0)) : !!byRestore(start);
};
const only = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
const named = s => typeof s === "string" && s.trim() !== "";
// A Deleted scripts record exactly as Delete, Restore and the 30 days (deleted-scripts.js) leave it. Only such a record
// may join its copies to others or stand in for them. Anything else, however slightly off, hides nothing.
const FIELDS = ["id", "name", "date", "history", "local", "link", "list", "restoring", "restoredAs", "since", "checked"];
const moment = v => v === undefined || (Number.isSafeInteger(v) && v > 0);
function wholeRecord(id, r) {
  if (!uuid(id) || !only(r, FIELDS) || r.id !== id || !named(r.name) || !moment(r.since) || !moment(r.checked)) return false;
  if (r.date !== null && !(Number.isSafeInteger(r.date) && r.date > 0 && r.date <= 8.64e15)) return false;
  if (r.history !== undefined && !(object(r.history) && r.history.browser === true &&
      (r.history.name === r.name || restoredFrom(r.history.name, r.name)))) return false;
  if (r.restoring !== undefined && typeof r.restoring !== "boolean") return false;
  if (r.restoredAs !== undefined && !(r.restoring === false && restoredFrom(r.restoredAs, r.name))) return false;
  return Array.isArray(r.local) && Object.keys(r.local).length === r.local.length &&
    r.local.every(p => Array.isArray(p) && p.length === 2 && p.every(named) && (p[0] === "brollList:" || whole(p[0]))) &&
    new Set(r.local.map(p => p[0])).size === r.local.length;
}
const flags = v => object(v) && Object.values(v).every(b => b === true);
const asks = v => Array.isArray(v) && v.every(a => object(a) && named(a.id) &&
  (a.answer == null || (object(a.answer) && (a.answer.kind !== "note" || typeof a.answer.text === "string"))));

// A JSON snapshot must not silently drop a file handle, an unsupported
// value or an array entry. Never open a linked file to fill in missing data.
// A file handle is no plain object. What is left of one in a link is refused
// there: anywhere else "handle" can be a name, such as a shot's.
// Nothing the editor writes comes near 100 levels. Thousands would stop every later step that compares copies.
function plain(v, levels = 100) {
  if (!levels) return false;
  if (v === null || typeof v === "boolean" || typeof v === "string" || Number.isFinite(v)) return true;
  if (Array.isArray(v)) return Object.keys(v).length === v.length && v.every(x => plain(x, levels - 1));
  return object(v) && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).every(key => plain(v[key], levels - 1));
}

function validData(d) {
  return only(d, ["name", "text", "asks", "flags", "link"]) && named(d.name) &&
    typeof d.text === "string" && asks(d.asks) && flags(d.flags) && (d.link === null ||
      (only(d.link, ["name", "list"]) && named(d.link.name) && Array.isArray(d.link.list) && d.link.list.every(named)));
}

// Replay a single complete family. A new copy can start from an older
// revision, but an existing copy can advance only from its own latest one.
function headsOf(key, v) {
  if (!only(v, ["version", "family", "count", "rows", "decision"]) || !token(v.family) ||
      key !== "pendingScript:v2:" + v.family || !Array.isArray(v.rows) || !v.count || v.count !== v.rows.length) return null;
  const heads = new Map(), seen = new Set();
  for (const r of v.rows) {
    if (!only(r, ["copy", "rev", "parent", "data"]) || !token(r.copy) || !token(r.rev) ||
        seen.has(r.rev) || !validData(r.data) || (seen.size ? !seen.has(r.parent) : r.parent !== null) ||
        (heads.has(r.copy) && heads.get(r.copy).rev !== r.parent)) return null;
    heads.set(r.copy, r);
    seen.add(r.rev);
  }
  // An earlier decision must describe every current head. Even then the
  // reader offers both copies. Only a click here can choose a preview.
  const d = v.decision;
  if (d !== null) {
    if (!only(d, ["family", "pick", "heads"]) || d.family !== v.family || !heads.has(d.pick) ||
        heads.size < 2 || !Array.isArray(d.heads) || d.heads.length !== heads.size) return null;
    const remaining = new Map(heads);
    for (const pair of d.heads) {
      if (!Array.isArray(pair) || pair.length !== 2 || !remaining.has(pair[0]) ||
          remaining.get(pair[0]).rev !== pair[1]) return null;
      remaining.delete(pair[0]);
    }
  }
  return heads;
}

function legacy(key, v, local) {
  if (!object(v) || !asks(v.asks)) return false;
  if ((local || v.at !== undefined) && (!Number.isSafeInteger(v.at) || v.at < 0)) return false;
  if (!key.startsWith("pendingScript:")) {
    return only(v, ["at", "text", "asks", "broll"]) && (v.text === null || typeof v.text === "string") &&
      (v.broll == null || flags(v.broll));
  }
  // Keep the earlier bundled list intact, separate from a map of Check flags.
  const b = v.broll;
  const bundle = only(b, ["link", "list", "flags"]) && typeof b.link === "string" &&
    Array.isArray(b.list) && b.list.every(named) && Array.isArray(b.flags) && b.flags.every(named);
  return only(v, ["version", "id", "rev", "parent", "forkOf", "name", "text", "at", "asks", "broll", "link"]) &&
    v.version === 1 && uuid(v.id) && key === "pendingScript:v1:" + v.id && uuid(v.rev) &&
    (v.parent === null || (uuid(v.parent) && v.parent !== v.rev)) &&
    (v.forkOf === undefined || (uuid(v.forkOf) && v.forkOf !== v.id)) &&
    (b == null || flags(b) || bundle) &&
    named(v.name) && typeof v.text === "string" &&
    (v.link == null || (object(v.link) && !Object.hasOwn(v.link, "handle") && (v.link.none === true || named(v.link.name))));
}

// Whether a person can still read something in a draft, whatever else in it is damaged.
const notes = v => (Array.isArray(v.asks) ? v.asks : []).filter(a => a?.answer?.kind === "note" && named(a.answer.text));
const readable = v => object(v) && (named(v.text) || notes(v).length > 0);
// Only those words and notes, for a draft whose other details can't be compared.
const wordsOf = v => ({ text: typeof v.text === "string" ? v.text : null, at: Number.isFinite(v.at) ? v.at : undefined,
  asks: notes(v).map(a => ({ answer: { kind: "note", text: a.answer.text } })) });

// A script's own key (script-keys.js) as a name a person knows. A file goes by an id: its name is on the list of ids.
function nameOf(key, files, titles) {
  const blank = /^new:[a-z0-9]{20}:(.+)$/.exec(key);
  if (blank) return blank[1];
  if (key.startsWith("file:")) return files.get(key.slice(5)) ?? "File on this computer";
  const video = /^helper:(.+):script$/.exec(key);
  if (video) return "Studio script " + video[1];
  return titles.get(key) ?? key.replace(/-restored-[0-9a-f]{32}(?=\.[^.]+$)/i, "");
}

async function scan(env, timeout) {
  const { local, db, busy, others } = await readSlots(env, timeout);
  const items = [];
  let invalid = 0, unsupported = others, active = 0, group = 0;
  const json = raw => { try { return JSON.parse(raw); } catch { return undefined; } };

  // Names that more than one script had. A copy kept under one can belong to either script, so it says so.
  const shared = new Set(), titles = new Map(), files = new Map();
  if (local.has("movedCopies")) {
    const moved = json(local.get("movedCopies"));
    if (Array.isArray(moved) && moved.every(named)) for (const n of moved) shared.add(n); else invalid++;
  }
  for (const [slot, raw] of local) {
    if (slot.startsWith("restoredTitle:") && named(json(raw))) titles.set(slot.slice("restoredTitle:".length), json(raw));
  }
  const ids = db.get("fileIds");
  if (Array.isArray(ids)) for (const f of ids) if (named(f?.handle?.name)) files.set(f.id, f.handle.name);
  // Delete and Restore copy a draft byte for byte, each try of a Restore does so again, and a script can go through both
  // more than once. A whole Deleted scripts record tells which key each of its drafts came from and which keys Restore
  // gives it. The same words under keys joined that way are one draft, shown once. In any doubt nothing is joined: a
  // copy shown twice does no harm, a hidden one does.
  const gone = [], stored = new Map(), links = new Map(), seen = new Set(), opened = new Set();
  const origin = p => { while (links.has(p)) p = links.get(p); return p; };
  const link = (a, b) => { a = origin(a); b = origin(b); if (a !== b) links.set(a, b); };
  const at = (key, raw) => JSON.stringify([key, raw]), entry = (id, number, raw) => JSON.stringify([id, number, raw]);
  const keys = [...local].map(([slot, raw]) => [slot, raw]); // every key a draft is or was under
  for (const [k, item] of db) {
    if (!k.startsWith("deletedScript:")) continue;
    if (!object(item)) { invalid++; continue; }
    const id = k.slice("deletedScript:".length), sure = wholeRecord(id, item);
    const own = named(item.history?.name) ? item.history.name : undefined, name = named(item.name) ? item.name : own ?? "Script without a name";
    if (!named(item.name) || !Array.isArray(item.local)) invalid++;
    shared.add(own ?? name);
    if (!Array.isArray(item.local)) continue;
    let number = 0; // as Restore counts them
    for (const [index, pair] of item.local.entries()) {
      const [prefix, raw] = Array.isArray(pair) ? pair : [];
      if (typeof raw !== "string") { invalid++; continue; }
      if (prefix === "brollList:" && !readable(json(raw))) continue;
      const node = sure && prefix !== "brollList:" ? entry(id, number++, raw) : JSON.stringify([k, index, "in doubt", raw]);
      if (sure && prefix !== "brollList:") stored.set(node, item.name);
      // Without its recent row the record does not say what the script's own key was.
      if (sure && own) { link(node, at(prefix + own, raw)); keys.push([prefix + own, raw]); }
      // Its unsaved words went along. Once it is restored they are in local storage again.
      if (!(sure && item.restoredAs)) gone.push([k, index, own ?? name, raw, name, node]);
    }
  }
  for (const [key, raw] of keys) {
    const [, start, name] = /^(tabDraft:restore[^:]*:)([^]+)$/.exec(key) ?? [], from = start && byRestore(start);
    const node = from && entry(from.id, from.number, raw); // the draft kept at that place, with these very words
    if (stored.has(node) && restoredFrom(name, stored.get(node))) link(at(key, raw), node);
  }

  function add(slot, copy, key, v, local, deleted) {
    if (key.startsWith("pendingScript:") ? !/^pendingScript:v[12]:/.test(key) || (v?.version !== undefined && ![1, 2].includes(v.version)) :
      v?.version !== undefined) {
      unsupported++;
      return;
    }
    try {
      if (!plain(v)) { invalid++; return; }
      if (!local && v?.version === 2) {
        const heads = headsOf(key, v);
        if (!heads) { invalid++; return; }
        const witness = JSON.stringify(v);
        const related = heads.size > 1 ? ++group : undefined;
        for (const r of heads.values()) {
          items.push({ slot, copy: r.copy, witness, group: related, kind: related ? "choice" : "copy", name: r.data.name, data: r.data });
        }
      } else {
        if (!legacy(key, v, local)) { invalid++; return; }
        const known = key.startsWith("helper:") || (key.startsWith("file:") && files.has(key.slice(5)));
        items.push({ slot, copy, older: true, kind: deleted ? "deleted" : shared.has(key) ? "shared" : known ? "file" : "uncertain",
          name: deleted ?? v.name ?? nameOf(key, files, titles), data: v });
      }
    } catch { invalid++; }
  }
  // One draft from local storage, or one that went along with a deleted script (`deleted`: that script's name).
  // `copy` is its position in that script's list: a damaged list can hold one storage key twice.
  // One with damaged details still shows its words, as they are.
  function draft(slot, copy, key, raw, deleted) {
    const v = json(raw), comparable = plain(v);
    if ((comparable && legacy(key, v, true)) || !readable(v)) return add(slot, copy, key, v, true, deleted);
    if (v.version !== undefined) unsupported++; else if (!comparable) invalid++;
    items.push({ slot, copy, raw: comparable ? undefined : raw, older: true, kind: deleted ? "deleted" : shared.has(key) ? "shared" : "uncertain", name: deleted ?? nameOf(key, files, titles), data: comparable ? v : wordsOf(v) });
  }
  for (const [key, value] of db) if (key.startsWith("pendingScript:")) add(key, undefined, key, value, false);
  const waiting = [];
  for (const [slot, raw] of local) {
    if (!/^(?:draft|tabDraft):/.test(slot)) continue;
    const [, start, key] = /^(draft:|tabDraft:[^:]*:)([^]+)$/.exec(slot) ?? [], node = origin(at(slot, raw));
    // Only a key the editor writes says whose tab it is. That tab shows and saves the words itself.
    const owner = start && whole(start) && /^tabDraft:([^:-]+)/.exec(start)?.[1];
    if (owner && busy.has(owner)) { opened.add(node); active++; continue; }
    waiting.push([slot, key ?? (slot.slice(slot.indexOf(":") + 1) || "Script without a name"), raw, node]);
  }
  for (const [slot, key, raw, node] of waiting) {
    if (seen.has(node)) continue;
    seen.add(node);
    draft(slot, undefined, key, raw);
  }
  for (const [slot, copy, key, raw, name, its] of gone) {
    const node = origin(its);
    if (seen.has(node) || opened.has(node)) continue;
    seen.add(node);
    draft(slot, copy, key, raw, name);
  }
  // A v1 fork can lose its forkOf marker after another edit. Never infer
  // lineage from a title, time or parent. Invalidate old previews as a set.
  const older = items.filter(item => item.older);
  const witness = JSON.stringify([invalid, unsupported, active, older]);
  for (const item of older) item.witness = witness;
  return { items, active, invalid, unsupported };
}

// Choices live only on this page. Recheck the whole source before preview
// and again before download. Never pass a script to the editor or mark it saved.
export async function readUnsaved(env, timeout = 3000) {
  try {
    const result = await scan(env, timeout);
    result.items = result.items.map(({ slot, copy, witness, name, kind, group, data }) => ({
      name, kind, group, at: Number.isFinite(data.at) ? data.at : undefined,
      async read() {
        try {
          const fresh = await scan(env, timeout);
          const found = fresh.items.find(r => r.slot === slot && r.copy === copy);
          if (found && found.witness === witness) return found.data;
        } catch { /* The list can be refreshed without replacing anything. */ }
        return null;
      },
    }));
    return result;
  } catch {
    return { items: [], unavailable: true };
  }
}
