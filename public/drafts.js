// The safety-net copies of scripts (TOOLS-654): words that are not in their file yet, open asks and "Check" flags, in
// local storage. Each tab keeps its own copy of a script, so no tab replaces or deletes what another one kept. A copy
// goes when its words are in the file, when the person discards it, or when a tab has taken it over.
// Versions before this one kept one copy per script, without a tab (`draft:<key>`): still found, offered and moved.

export const draftKey = (key) => `draft:${key}`;
const TAB = "tabDraft:"; // tabDraft:<tab>:<script key>; a tab's id has no ":" in it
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
  const mine = (key) => (tab ? tabKey(tab, key) : draftKey(key));
  const taken = new Map(); // place -> the copy (JSON) this tab took over: it goes once this tab's own copy is kept
  const refused = new Map(); // place -> words discarded here that an open tab still has: not offered here again
  const holds = (id, raw) => JSON.stringify(store.get(id)) === raw;
  const closed = async (id) => {
    const t = parts(id).tab;
    return !t || t === tab || gone(t).catch(() => false);
  };
  // Deletes a copy unless its tab is open or it changed meanwhile. An old copy without a tab goes at once.
  async function clear(id, raw) {
    if (parts(id).tab && !(await closed(id))) return false;
    if (holds(id, raw)) store.del(id);
    return true;
  }

  const get = (key) => store.get(mine(key));
  const set = (key, draft) => store.set(mine(key), draft);
  const del = (key) => store.del(mine(key));
  // A second place of this tab's, for words of a script it left while the same script is open again (a Studio video
  // picked anew): kept beside the open one's copy, and offered and let go like a closed tab's.
  const left = {
    get: (key) => store.get(tabKey(`${tab}-left`, key)),
    set: (key, draft) => store.set(tabKey(`${tab}-left`, key), draft),
  };
  // Every copy kept for a script, newest first. `own`: this tab's own, when the caller has it at hand (storage may
  // have refused it).
  function all(key, own = null) {
    const ids = new Set([draftKey(key), ...(store.keys?.(TAB) ?? []).filter((id) => parts(id).key === key)]);
    ids.delete(mine(key));
    return [{ id: mine(key), draft: own ?? get(key) }, ...[...ids].map((id) => ({ id, draft: store.get(id) }))]
      .filter((c) => c.draft).map((c) => ({ ...c, raw: JSON.stringify(c.draft) })).sort((a, b) => (b.draft.at || 0) - (a.draft.at || 0));
  }
  const differs = (c, words) => c.draft.text != null && c.draft.text !== words;
  // The newest copy whose words the file (`words`) does not hold. Its time decides nothing: a Studio file has none.
  const offer = (key, words, own) => all(key, own).find((c) => differs(c, words) && refused.get(c.id) !== c.draft.text) ?? null;
  // The copies with nothing to offer: their asks and flags come along with the script.
  const saved = (key, words, own) => all(key, own).filter((c) => !differs(c, words));
  // This tab goes on with another tab's copy, which goes once this tab's own is kept (`keep`).
  function take(copy) {
    if (parts(copy.id).tab !== tab || !tab) taken.set(copy.id, copy.raw);
  }
  // This tab's copy of a script as it is now (null: nothing to keep). What it took over then goes; a copy whose tab is
  // still open is tried again the next time.
  function keep(key, draft) {
    if (!draft) del(key);
    else if (set(key, draft) === false) return;
    for (const [id, raw] of taken) {
      if (id === mine(key)) taken.delete(id);
      else if (parts(id).key === key) clear(id, raw).then((done) => { if (done && taken.get(id) === raw) taken.delete(id); });
    }
  }
  // The person discarded this copy. One of a tab that is still open is that tab's to keep.
  function discard(copy) {
    if (parts(copy.id).tab === tab) return void store.del(copy.id);
    refused.set(copy.id, copy.draft.text);
    clear(copy.id, copy.raw);
  }
  // A script the person left reached its file with these words: they are never offered again.
  function wrote(key, text) {
    const own = get(key);
    if (own?.text !== text) return;
    if (own.asks?.length || own.broll) set(key, { ...own, text: null }); else del(key);
  }
  // Everything kept for a script that is gone (deleted, or its file written over), but for the copies of open tabs.
  function drop(key) {
    del(key);
    for (const c of all(key)) clear(c.id, c.raw);
  }
  // This tab's copy goes to the script's new key; false when it could not be kept there (it then stays). `clear`: the
  // old key goes away (a rename), so the copies of closed tabs go along.
  function move(from, to, { clear: every = false } = {}) {
    const own = get(from);
    if (own != null) {
      if (set(to, own) === false) return false;
      del(from);
    }
    if (every) for (const c of all(from)) carry(c, to);
    return true;
  }
  async function carry({ id, draft, raw }, to) {
    const { tab: t } = parts(id), place = t ? tabKey(t, to) : draftKey(to);
    if (t && !(await closed(id))) return;
    if (!holds(id, raw) || store.get(place) != null || store.set(place, draft) === false) return;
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
  return { get, set, del, left, all, offer, saved, take, keep, discard, wrote, drop, move, movable };
}
