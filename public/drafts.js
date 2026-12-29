// The safety-net copies of scripts (TOOLS-654): words that are not in their file yet, open asks and "Check" flags, in
// local storage. Each tab keeps its own copy of a script, so no tab replaces or deletes what another one kept. A copy
// goes when its words are in the file, when the person discards it, or when a tab has taken it over.
// Versions before this one kept one copy per script, without a tab (`draft:<key>`): still found, offered and moved.

export const draftKey = (key) => `draft:${key}`;
const TAB = "tabDraft:"; // tabDraft:<tab>:<script key>; a tab's id has no ":" or "-" in it
const tabKey = (tab, key) => `${TAB}${tab}:${key}`;
const parts = (id) => {
  if (!id.startsWith(TAB)) return { tab: "", key: id.slice(draftKey("").length) };
  const at = id.indexOf(":", TAB.length);
  return { tab: id.slice(TAB.length, at), key: id.slice(at + 1) };
};

/**
 * createDrafts({ store, tab, gone }). A copy is { id: its place in storage, draft: { text, at, asks, broll? }, raw:
 * the draft as it was read (its asks change as a script takes them in) }, with `text` null when the file holds the
 * words; `key` is a script's own key (script-keys.js).
 * - store: { get(k), set(k, value) → false when it can't be kept, del(k), keys(prefix) (optional) }
 * - tab: this page's id, new at every load ("": one copy for all tabs, as before TOOLS-654)
 * - gone(tab) → whether that tab is closed; when it can't be told, false: its copies then stay
 */
export function createDrafts({ store, tab = "", gone = async () => false }) {
  // Where this tab writes: its own place for a script, or the numbered one after it (`<tab>-<n>`) once the words there
  // were set aside. A number is used once, and setting aside writes nothing, so a full storage can't refuse it.
  const places = new Map(), writers = new Map(); // script key -> where this tab writes; who (a file handle) wrote there
  let count = 0;
  const fresh = () => `${tab}-${++count}`;
  const mine = (key) => (tab ? tabKey(places.get(key) ?? tab, key) : draftKey(key));
  const setAside = (key) => { if (tab) places.set(key, fresh()); };
  const owner = (id) => parts(id).tab.split("-")[0]; // the tab a copy is of, "" for an old copy without one
  const taken = new Map(); // place -> the copy (JSON) this tab took over: it goes once this tab's own copy is kept
  const refused = new Map(); // place -> words discarded here that an open tab still has: not offered here again
  const holds = (id, raw) => JSON.stringify(store.get(id)) === raw;
  const closed = async (id) => {
    const t = owner(id);
    // Recovered copies have a deletion id instead of a live tab. They never hold locks.
    return !t || t === tab || /^restore[0-9a-f]{32}$/.test(t) || gone(t).catch(() => false);
  };
  // What happened last to a script's words here, counted: a save asked for before that may not bring older words back.
  let steps = 0;
  const step = () => ++steps;
  const settled = new Map(), dropped = new Map(); // script key -> its last keep; script key and words -> their last discard
  const discarded = (key, text, since) => (dropped.get(`${key}\n${text}`) ?? 0) > since;
  // Deletes a copy unless its tab is open or it changed meanwhile. An old copy without a tab goes at once.
  async function clear(id, raw) {
    if (parts(id).tab && !(await closed(id))) return false;
    if (holds(id, raw)) store.del(id);
    return true;
  }

  const get = (key) => store.get(mine(key));
  const set = (key, draft) => store.set(mine(key), draft);
  const del = (key) => store.del(mine(key));
  // Every copy kept for a script, newest first. `own`: this tab's own, when the caller has it at hand. One the storage
  // refused comes before them all: it is the only copy of its words, in memory until it is on offer.
  function all(key, own = null) {
    const ids = new Set([draftKey(key), ...(store.keys?.(TAB) ?? []).filter((id) => parts(id).key === key)]);
    ids.delete(mine(key));
    const kept = get(key);
    return [{ id: mine(key), draft: own ?? kept, stored: !own || kept?.text === own.text }, ...[...ids].map((id) => ({ id, draft: store.get(id), stored: true }))]
      .filter((c) => c.draft).map((c) => ({ ...c, raw: JSON.stringify(c.draft) })).sort((a, b) => a.stored - b.stored || (b.draft.at || 0) - (a.draft.at || 0));
  }
  const differs = (c, words) => c.draft.text != null && c.draft.text !== words;
  // The newest copy whose words the file (`words`) does not hold. Its time decides nothing: a Studio file has none.
  const offer = (key, words, own) => all(key, own).find((c) => differs(c, words) && refused.get(c.id) !== c.draft.text) ?? null;
  // The copies with nothing to offer: their asks and flags come along with the script.
  const saved = (key, words, own) => all(key, own).filter((c) => !differs(c, words));
  // This tab goes on with another tab's copy, which goes once this tab's own is kept (`keep`).
  function take(copy) {
    const { key } = parts(copy.id);
    if (copy.id === mine(key)) writers.delete(key); else taken.set(copy.id, copy.raw);
  }
  // The person chose this copy. Other words this tab kept itself were not on offer yet: they stay, set aside.
  function restore(copy) {
    const { key } = parts(copy.id), own = get(key);
    if (copy.id !== mine(key) && own?.text != null && own.text !== copy.draft.text) setAside(key);
    take(copy);
  }
  // A file can hold the script text but cannot hold an agent’s note.
  function needsCopy(draft, requireDetails = false) {
    return !!draft && (requireDetails || draft.text != null ||
      !!draft.asks?.some(a => a.status === "answered" && a.answer?.kind === "note"));
  }
  // This tab's copy of a script as it is now (null: nothing to keep); false when the storage refused its words. What it
  // took over then goes; a copy whose tab is still open is tried again the next time. `by`: the handle the script is
  // open under. Words another handle of the same script left here are not this one's to replace.
  function keep(key, draft, by, { requireDetails = false } = {}) {
    const own = get(key);
    if (own?.text != null && writers.has(key) && writers.get(key) !== by && own.text !== draft?.text) {
      if (!draft) return true;
      setAside(key);
    }
    if (!draft) del(key);
    else if (set(key, draft) === false) {
      // A refused timestamp update does not put an already stored reply at risk.
      if (own && JSON.stringify(own) === JSON.stringify({ ...draft, at: own.at })) return true;
      return !needsCopy(draft, requireDetails);
    }
    writers.set(key, by);
    settled.set(key, step());
    for (const [id, raw] of taken) {
      if (id === mine(key)) taken.delete(id);
      else if (parts(id).key === key) clear(id, raw).then((done) => { if (done && taken.get(id) === raw) taken.delete(id); });
    }
    return true;
  }
  // The person discarded this copy, and with it the saves of its words asked for before. One of another tab that is
  // still open is that tab's to keep.
  function discard(copy) {
    dropped.set(`${parts(copy.id).key}\n${copy.draft.text}`, step());
    if (tab && owner(copy.id) === tab) return void store.del(copy.id);
    refused.set(copy.id, copy.draft.text);
    clear(copy.id, copy.raw);
  }
  const ours = (key, text) => all(key).filter((c) => (c.id === mine(key) || (tab && owner(c.id) === tab)) && c.draft.text === text);
  // A script the person left reached its file with these words: they are never offered again.
  function wrote(key, text) {
    for (const { id, draft } of ours(key, text)) {
      if (draft.asks?.length || draft.broll) store.set(id, { ...draft, text: null }); else store.del(id);
    }
  }
  // Words of a script this tab left could not be written; `since` is the step they were asked to be saved at. Discarded
  // since, or replaced by newer words of the same script, they stay away. Otherwise they are stamped `at` and offered
  // when it opens again. `open`: the same script is open under another handle (a Studio video picked anew). Then, and
  // where another handle's words are kept, these go beside them, each handle's at one place of its own, with the asks
  // and flags of `draft`.
  const besides = new WeakMap();
  function failed(key, by, { text, at, since, open = false, draft = null }) {
    if (discarded(key, text, since)) return;
    if (tab && (open || (writers.has(key) && writers.get(key) !== by))) {
      if (ours(key, text).length) return;
      if (!besides.has(by)) besides.set(by, fresh());
      return void store.set(tabKey(besides.get(by), key), { text, at, asks: draft?.asks ?? [], ...(draft?.broll ? { broll: draft.broll } : {}) });
    }
    if ((settled.get(key) ?? 0) > since) return;
    const own = get(key);
    set(key, { text, at, asks: own?.asks ?? [], ...(own?.broll ? { broll: own.broll } : {}) });
  }
  // Everything kept for a script that is gone (deleted, or its file written over), but for the copies of open tabs.
  function drop(key) {
    del(key);
    for (const c of all(key)) clear(c.id, c.raw);
  }
  // This tab's copy goes to the script's new key; false when it could not be kept there (it then stays). `clear`: the
  // old key goes away (a rename), so the copies of closed tabs go along.
  function move(from, to, { clear: every = false } = {}) {
    const own = get(from), there = placeFor(mine(from), to);
    // Written by `ready`, and let go of since.
    if (own == null && holds(there, readied.get(there))) store.del(there);
    const done = own == null || store.set(there, own) !== false;
    if (own != null && done) del(from);
    // Also without a copy of its own now: words set aside go along, and stay apart from where this tab writes.
    if (tab && places.has(from)) places.set(to, places.get(from));
    else if (own != null) places.delete(to);
    for (const m of [writers, settled]) if (m.has(from)) m.set(to, m.get(from));
    if (every) for (const c of all(from)) if (c.id !== mine(from)) carry(c, to);
    return done;
  }
  const readied = new Map(); // place -> the copy (JSON) `ready` wrote there last
  const placeFor = (id, to) => (parts(id).tab ? tabKey(parts(id).tab, to) : draftKey(to));
  // Before a rename: every copy that goes along, written under the new key as well. Gives the undo for a rename that
  // does not come; null when the storage refuses one: the script then keeps its name, so its words are still found.
  async function ready(from, to) {
    const made = [], undo = () => { for (const [id, raw] of made) if (holds(id, raw)) store.del(id); };
    for (const c of all(from)) {
      const place = placeFor(c.id, to);
      if (!(await closed(c.id)) || store.get(place) != null) continue;
      if (store.set(place, c.draft) === false) { undo(); return null; }
      made.push([place, c.raw]);
      readied.set(place, c.raw);
    }
    return undo;
  }
  async function carry({ id, draft, raw }, to) {
    const place = placeFor(id, to);
    if (!(await closed(id)) || !holds(id, raw)) return;
    if (!holds(place, raw) && (store.get(place) != null || store.set(place, draft) === false)) return;
    store.del(id);
    if (taken.delete(id)) taken.set(place, raw);
  }
  // For the hand-over of a name's keys to a file (script-keys.js): where the copies of this tab and of closed tabs
  // are, and where they go.
  async function movable(from, to) {
    const out = [];
    for (const { id } of all(from)) if (parts(id).tab && (await closed(id))) out.push({ from: id, to: tabKey(parts(id).tab, to) });
    return out;
  }
  // Whether a copy on offer is in storage; one a full storage refused is tried again.
  const stored = (copy) => (copy.stored ||= store.set(copy.id, copy.draft) !== false);
  return { get, set, del, step, discarded, all, offer, saved, stored, take, restore, needsCopy, keep, discard, wrote, failed, drop, move, ready, movable };
}
