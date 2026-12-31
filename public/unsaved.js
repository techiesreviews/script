import { restoredKey } from "./restored-key.js";
import { readSlots } from "./unsaved-store.js";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const token = value => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
// Whether this is the beginning of a key (all but the script) exactly as Restore writes it: written again, it is the same.
function byRestore(start) {
  const [, hex, number] = /^tabDraft:restore([0-9a-f]{32})-(\d+):$/.exec(start) ?? [];
  const id = hex?.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  // The number is a place in a list, and 2 ** 32 - 2 is the last one a list has.
  return uuid(id) && Number(number) < 2 ** 32 - 1 && restoredKey(id, Number(number), "") === start;
}
// The same for every key the editor writes a draft under: without a tab, by a tab (drafts.js) or by Restore.
const whole = start => {
  const found = /^(?:draft|tabDraft:[a-z][0-9a-z]{9}(?:-([1-9]\d*))?):$/.exec(start);
  return found ? Number.isSafeInteger(Number(found[1] ?? 0)) : byRestore(start);
};
const only = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
const named = s => typeof s === "string" && s.trim() !== "";
const flags = v => object(v) && Object.values(v).every(b => b === true);
const asks = v => Array.isArray(v) && v.every(a => object(a) && named(a.id) &&
  (a.answer == null || (object(a.answer) && (a.answer.kind !== "note" || typeof a.answer.text === "string"))));

// A JSON snapshot must not silently drop a file handle, an unsupported
// value or an array entry. Never open a linked file to fill in missing data.
// A file handle is no plain object. What is left of one in a link is refused
// there: anywhere else "handle" can be a name, such as a shot's.
function plain(v) {
  if (v === null || typeof v === "boolean" || typeof v === "string" || Number.isFinite(v)) return true;
  if (Array.isArray(v)) return Object.keys(v).length === v.length && v.every(plain);
  return object(v) && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).every(key => plain(v[key]));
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

// A script's own key (script-keys.js) as a name a person knows. A file goes by an id: its name is on the list of ids.
function nameOf(key, files, titles) {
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
  // more than once. Each draft in a Deleted scripts record has the key it came from and the one Restore gives it. The
  // same words under two keys joined that way are one draft, shown once. In any doubt nothing is joined: a copy shown
  // twice does no harm, a hidden one does.
  const gone = [], links = new Map(), seen = new Set();
  // `start`: the key without its script. Each try of one Restore uses the same start, with another script's name.
  const place = (start, name, raw) => JSON.stringify(byRestore(start) ? [start, raw] : [start + name, "", raw]);
  const origin = p => { while (links.has(p)) p = links.get(p); return p; };
  const link = (a, b) => { a = origin(a); b = origin(b); if (a !== b) links.set(a, b); };
  for (const [k, item] of db) {
    if (!k.startsWith("deletedScript:")) continue;
    if (!named(item?.name)) { invalid++; continue; }
    const name = named(item.history?.name) ? item.history.name : item.name;
    shared.add(name);
    const kept = item.local ?? [];
    if (!Array.isArray(kept)) { invalid++; continue; }
    const id = k.slice("deletedScript:".length);
    let number = 0, counted = uuid(id); // as Restore counts them, until an entry it could not have read
    for (const [index, pair] of kept.entries()) {
      if (!Array.isArray(pair) || !pair.every(named)) { invalid++; counted = false; continue; }
      const [prefix, raw] = pair;
      if (prefix === "brollList:") continue;
      const from = whole(prefix) ? place(prefix, name, raw) : JSON.stringify([k, index, "damaged", raw]);
      if (counted && whole(prefix)) link(from, place(restoredKey(id, number, ""), "", raw));
      number++;
      // Its unsaved words went along. Once it is restored they are in local storage again.
      if (!item.restoredAs) gone.push([k, index, prefix + name, raw, item.name, from]);
    }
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
  function draft(slot, stored, raw, deleted, copy, from) {
    const match = /^(?:draft:|tabDraft:([^:]+):)([^]+)$/.exec(stored);
    if (!match) { invalid++; return; }
    const [, owner, key] = match;
    if (owner && !/^(?:[a-z][0-9a-z]{9}(?:-\w+)?|restore[0-9a-f]{32}-\d+)$/.test(owner)) { invalid++; return; }
    if (owner && busy.has(owner.split("-")[0])) { active++; return; }
    const one = origin(from ?? place(stored.slice(0, -key.length), key, raw));
    if (seen.has(one)) return;
    seen.add(one);
    add(slot, copy, key, json(raw), true, deleted);
  }
  for (const [key, value] of db) if (key.startsWith("pendingScript:")) add(key, undefined, key, value, false);
  for (const [slot, raw] of local) if (/^(?:draft|tabDraft):/.test(slot)) draft(slot, slot, raw);
  for (const [slot, copy, stored, raw, name, from] of gone) draft(slot, stored, raw, name, copy, from);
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
      name, kind, group, at: data.at,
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
