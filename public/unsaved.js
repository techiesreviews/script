import { readSlots } from "./unsaved-store.js";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const token = value => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
const uuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const only = (v, keys) => object(v) && Object.keys(v).every(k => keys.includes(k));
const named = s => typeof s === "string" && s.trim() !== "";
const excluded = s => /^(?:file:|helper:|demo-good-script\.md$)|-restored-[0-9a-f]{32}(?:\.[^.]*)?$/i.test(s);
const closed = v => v?.discarded || v?.deleted || v?.restoredAs || v?.recovered || v?.restoring;
const flags = v => object(v) && Object.values(v).every(b => b === true);
const asks = v => Array.isArray(v) && v.every(a => object(a) && named(a.id) &&
  (a.answer == null || (object(a.answer) && (a.answer.kind !== "note" || typeof a.answer.text === "string"))));

// A JSON snapshot must not silently drop a file handle, an unsupported
// value or an array entry. Never open a linked file to fill in missing data.
function plain(v) {
  if (v === null || typeof v === "boolean" || typeof v === "string" || Number.isFinite(v)) return true;
  if (Array.isArray(v)) return Object.keys(v).length === v.length && v.every(plain);
  return object(v) && Object.getPrototypeOf(v) === Object.prototype &&
    Object.keys(v).every(key => key !== "handle" && plain(v[key]));
}

function validData(d) {
  return only(d, ["name", "text", "asks", "flags", "link"]) && named(d.name) && !excluded(d.name) &&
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
    named(v.name) && !excluded(v.name) && typeof v.text === "string" &&
    (v.link == null || (object(v.link) && (v.link.none === true || named(v.link.name))));
}

async function scan(env, timeout) {
  const { local, db, busy } = await readSlots(env, timeout);
  const hidden = new Set();
  if (local.has("movedCopies")) {
    const moved = JSON.parse(local.get("movedCopies"));
    if (!Array.isArray(moved) || !moved.every(named)) throw Error();
    for (const n of moved) hidden.add(n);
  }
  for (const [k, item] of db) {
    if (k.startsWith("pendingRestore:") && item != null) hidden.add(k.slice("pendingRestore:".length));
    if (!k.startsWith("deletedScript:")) continue;
    if (!named(item?.name)) throw Error();
    for (const n of [item.name, item.history?.name, item.restoredAs]) if (named(n)) hidden.add(n);
  }

  const items = [];
  let invalid = 0, unsupported = 0, active = 0, withheld = 0, group = 0;
  function add(slot, key, v, local) {
    if (closed(v)) return;
    if (hidden.has(key)) { withheld++; return; }
    if (key.startsWith("pendingScript:")) {
      if (!/^pendingScript:v[12]:/.test(key) || (v?.version !== undefined && ![1, 2].includes(v.version))) {
        unsupported++;
        return;
      }
    } else if (v?.version !== undefined) { unsupported++; return; }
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
        items.push({ slot, kind: "uncertain", name: v.name ?? key, data: v });
      }
    } catch { invalid++; }
  }
  for (const [key, value] of db) if (key.startsWith("pendingScript:")) add(key, key, value, false);
  for (const [slot, raw] of local) {
    if (slot === "movedCopies") continue;
    const match = /^(?:draft:|tabDraft:([^:]+):)(.+)$/.exec(slot);
    if (!match) { invalid++; continue; }
    const [, owner, key] = match;
    if (excluded(key) || /^restore[0-9a-f]{32}-\d+$/.test(owner)) continue;
    if (owner && !/^[a-z][0-9a-z]{9}(-[1-9]\d*)?$/.test(owner)) { invalid++; continue; }
    if (owner && busy.has(owner.split("-")[0])) { active++; continue; }
    try { add(slot, key, JSON.parse(raw), true); } catch { invalid++; }
  }
  // A v1 fork can lose its forkOf marker after another edit. Never infer
  // lineage from a title, time or parent. Invalidate old previews as a set.
  const older = items.filter(item => item.kind === "uncertain");
  const witness = JSON.stringify([invalid, unsupported, active, withheld, older]);
  for (const item of older) item.witness = witness;
  return { items, active, invalid, unsupported, withheld };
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
