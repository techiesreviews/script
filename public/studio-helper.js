// Optional LexTop Studio Helper bridge for script.techies.tools.
// Connects only when <techies-suite enable-helper> reports the local daemon (127.0.0.1:47830).
// When absent, every call is a silent no-op and the editor keeps its browser/OPFS/picker behavior.
import { createHelperClient } from "./suite/video-folder.js";
import { fingerprint } from "./saving.js";

export const isHelperHandle = (handle) => Boolean(handle && handle.helper === true && typeof handle.videoId === "string");

export const sameHelperHandle = (a, b) => isHelperHandle(a) && isHelperHandle(b) && a.videoId === b.videoId && a.role === b.role;

export const helperKeyOf = (handle) => `helper:${handle.videoId}:${handle.role || "script"}`;

/**
 * What the editor wrote last to each optional file, as { get(key), set(key, fingerprint) }. `storage` returns the
 * browser's local storage, so it outlives a reload; when that is full or blocked, this tab still remembers.
 */
export function writtenStore(storage, prefix = "") {
  const here = new Map();
  const unsaved = new Set(); // keys the storage refused: what it still holds for them is old
  return {
    get(key) {
      if (unsaved.has(key)) return here.get(key);
      try { return storage().getItem(prefix + key) ?? here.get(key); } catch { return here.get(key); }
    },
    set(key, value) {
      here.set(key, value);
      try { storage().setItem(prefix + key, value); unsaved.delete(key); } catch { unsaved.add(key); }
    },
  };
}

/**
 * createStudioHelper({ client, getState, isDirty, isActivelyTyping, loadScript, mayLeave, showSwitchBanner, exportPrompter, written, onPrompter })
 * Coordinates loading the active video's `script` role and auto-saving edits back to `05 Script and notes/script.md`
 * (and `prompter` / `brollMd` roles when saving), without clobbering active typing or unsaved local edits.
 * `loadScript(text, { handle, fresh, newest, … })` opens it, and gives false when it did not: `newest()` says whether it is
 * still the video picked last; `byItself`: it opens as the page connects, nobody picked it.
 * `mayLeave(title)`: whether the script open now may make way for the video `title` (its words are safe).
 * `written` ({ get(key), set(key, value) }) keeps the fingerprint of what this editor last wrote to those two files;
 * the app gives local storage, so it outlives a reload.
 * `onPrompter(handle, ok)`: after a script's save, whether its prompter file could be kept up to date.
 */
export function createStudioHelper({
  client = createHelperClient(),
  getState,
  isDirty,
  isActivelyTyping = () => false,
  loadScript,
  mayLeave = async () => true,
  showSwitchBanner = () => {},
  exportPrompter = () => "",
  written = new Map(),
  onPrompter = () => {},
} = {}) {
  let connected = false;
  let videos = [];
  let activeVideoId = "";
  let loads = 0; // the newest loadVideo; an older one that answers later opens nothing
  const recognising = new Map(); // words that are the editor's own when a file holds them: what recognise() looks for right now, or a write under way

  // A missing file has a version too: "none", so a save never lands on one that appeared meanwhile.
  const versionIn = (res) => (res ? res.version || "" : "none");

  function videoById(id) {
    return videos.find((v) => v.id === id) || null;
  }

  // `absent`: the video had no script when it opened here, and no file was seen or written since. Only then is a file
  // that is still missing no change: one that was there and is gone was deleted by someone (saving.js diskConflict).
  // `version`: which text this handle last read or wrote, as the helper named it. A save sends it along, so the helper
  // refuses it (409) when another page or agent wrote in between. An older helper names none and refuses nothing.
  function makeHandle(videoId, { title = "", role = "script", name = "script.md", version = "", absent = false } = {}) {
    return {
      helper: true,
      absent,
      videoId,
      role,
      name,
      title: title || videoId,
      version,
      async getFile() {
        const res = await client.readRole(videoId, role);
        this.version = versionIn(res);
        if (res) this.absent = false;
        const text = typeof res?.text === "string" ? res.text : "";
        return {
          lastModified: Date.now(),
          missing: !res,
          unchanged: this.absent, // nothing there yet, as when the script opened
          async text() { return text; },
        };
      },
    };
  }

  // prompter.md and b-roll.md are also written by hand and by agents. Write one only when it is missing, empty or
  // still what this editor wrote last. A failure never blocks the script's own save. False: it could not be read or
  // written, so it may hold older words; a file that is someone else's (also since the look at it, 409) is no failure.
  async function syncRole(videoId, role, next) {
    const key = `${videoId}:${role}`;
    try {
      const read = await client.readRole(videoId, role);
      const current = read?.text || "";
      const print = await fingerprint(current);
      if (current && current !== recognising.get(key) && print !== written.get(key)) return true;
      if (current !== next) {
        // Ours, and so is `next` from here on: the answer to a write that did land can get lost.
        if (current) written.set(key, print);
        recognising.set(key, next);
        await client.writeRole(videoId, role, next, { base: versionIn(read) });
      }
      written.set(key, await fingerprint(next));
      recognising.delete(key);
      return true;
    } catch (e) { return e?.status === 409; }
  }

  // Files from before the editor kept that record: one that still holds exactly what this script gives, before anything
  // in it changed, is the editor's own (also when someone else wrote the same words). One that is older than the list
  // can't be told from one changed by hand, so it stays; delete it and the next save writes it anew.
  // Call it when a script opens and when its B-roll list is ready.
  async function recognise(handle, { doc = null, brollMd = null } = {}) {
    const key = (role) => `${handle.videoId}:${role}`;
    const files = Object.entries({ prompter: doc && exportPrompter(doc), brollMd }).filter(([role, text]) => text && !written.get(key(role)));
    for (const [role, text] of files) recognising.set(key(role), text); // a save can come before the reads below
    for (const [role, text] of files) {
      try {
        const same = (await client.readRole(handle.videoId, role))?.text === text;
        const print = same && await fingerprint(text);
        if (print && !written.get(key(role))) written.set(key(role), print); // a save while this read was on its way knows better
      } catch {
        // Not read: the words it is expected to hold stay known, so that a later save can still tell it is the editor's own.
        const print = await fingerprint(text);
        if (!written.get(key(role))) written.set(key(role), print);
      }
      if (recognising.get(key(role)) === text) recognising.delete(key(role));
    }
  }

  async function writeHandle(handle, text, { doc = null, brollMd = null } = {}) {
    // saving.js takes the extras at the same moment as the text, so they are this script's own, also when another
    // script is open by now.
    try {
      const res = await client.writeRole(handle.videoId, handle.role || "script", text, { base: handle.version });
      handle.version = res?.version || "";
      handle.absent = false;
    } catch (e) {
      // The person now chooses. Keeping their own version replaces the words that are there at this moment.
      // When that read fails, "Save mine" is refused and asked again: it never goes out without a version, over words
      // nobody saw.
      if (e?.status === 409) await handle.getFile().catch(() => {}); // safe to drop: the last version read stays
      throw e;
    }
    if ((handle.role || "script") === "script") {
      const cues = doc && exportPrompter(doc);
      if (cues) onPrompter(handle, await syncRole(handle.videoId, "prompter", cues));
      if (typeof brollMd === "string") await syncRole(handle.videoId, "brollMd", brollMd);
    }
    return Date.now();
  }

  async function loadVideo(videoId, videoMeta = null, { createIfMissing = false, byItself = false } = {}) {
    const meta = videoMeta || videoById(videoId) || { id: videoId, title: videoId };
    const load = ++loads;
    let res = null;
    try {
      res = await client.readRole(videoId, "script");
    } catch {
      return { action: "error", videoId };
    }
    const newest = () => load === loads;
    if (!newest()) return { action: "skip", reason: "newer-pick", videoId };
    // The script open now stays when its words can be neither saved nor kept (the app says so).
    if (!(await mayLeave(meta.title || meta.name || videoId))) return { action: "skip", reason: "unsaved", videoId };
    if (!newest()) return { action: "skip", reason: "newer-pick", videoId };
    if (res == null || typeof res.text !== "string") {
      if (!createIfMissing) return { action: "missing", videoId };
      const title = meta.title || meta.name || videoId;
      const initial = `# ${title}\n\n`;
      const handle = makeHandle(videoId, { title, role: "script", name: "script.md", version: "none", absent: true });
      if ((await loadScript(initial, { handle, name: handle.name, modified: 0, fresh: true, video: meta, newest, byItself })) === false) return { action: "skip", reason: "not-opened", videoId };
      activeVideoId = videoId;
      return { action: "created", videoId };
    }
    const handle = makeHandle(videoId, { title: meta.title || meta.name || videoId, role: "script", name: "script.md", version: versionIn(res) });
    if ((await loadScript(res.text, { handle, name: handle.name, modified: Date.now(), fresh: false, video: meta, newest, byItself })) === false) return { action: "skip", reason: "not-opened", videoId };
    activeVideoId = videoId;
    return { action: "loaded", videoId };
  }

  async function onHelperReady(detail = {}) {
    connected = true;
    if (Array.isArray(detail.videos)) videos = detail.videos;
    const targetId = detail.activeId || videos[0]?.id || "";
    if (!targetId) return { action: "none" };
    activeVideoId = targetId;

    const st = getState();
    if (st.guest || st.hasRoomLink) return { action: "skip", reason: "guest" };
    if (st.doc) {
      if (isHelperHandle(st.handle) && st.handle.videoId === targetId) {
        return { action: "skip", reason: "same-video" };
      }
      return { action: "skip", reason: "editor-busy" };
    }
    if (isActivelyTyping()) return { action: "skip", reason: "typing" };
    return loadVideo(targetId, videoById(targetId), { createIfMissing: false, byItself: true });
  }

  async function onVideoSelect(detail = {}) {
    const id = detail?.id || "";
    if (!id) return { action: "none" };
    const meta = detail.video || videoById(id) || { id, title: id };
    const st = getState();
    if (st.guest) return { action: "skip", reason: "guest" };
    if (isHelperHandle(st.handle) && st.handle.videoId === id) {
      loads++; // back to the open video is the newest pick too
      return { action: "skip", reason: "same-video" };
    }
    if (isActivelyTyping() || (st.doc && isDirty() && !st.handle)) {
      loads++; // this pick is the newest: an older one still on its way opens nothing
      showSwitchBanner(meta, () => loadVideo(id, meta, { createIfMissing: true }));
      return { action: "prompted", videoId: id };
    }
    return loadVideo(id, meta, { createIfMissing: true });
  }

  return {
    client,
    isConnected: () => connected,
    activeVideoId: () => activeVideoId,
    makeHandle,
    recognise,
    writeHandle,
    loadVideo,
    onHelperReady,
    onVideoSelect,
  };
}
