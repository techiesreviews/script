// Optional LexTop Studio Helper bridge for script.techies.tools.
// Connects only when <techies-suite enable-helper> reports the local daemon (127.0.0.1:47830).
// When absent, every call is a silent no-op and the editor keeps its browser/OPFS/picker behavior.
import { createHelperClient } from "./suite/video-folder.js";

export const isHelperHandle = (handle) => Boolean(handle && handle.helper === true && typeof handle.videoId === "string");

export const sameHelperHandle = (a, b) => isHelperHandle(a) && isHelperHandle(b) && a.videoId === b.videoId && a.role === b.role;

export const helperKeyOf = (handle) => `helper:${handle.videoId}:${handle.role || "script"}`;

/**
 * createStudioHelper({ client, getState, isDirty, isActivelyTyping, loadScript, showSwitchBanner, exportPrompter })
 * Coordinates loading the active video's `script` role and auto-saving edits back to `05 Script and notes/script.md`
 * (and `prompter` / `brollMd` roles when saving), without clobbering active typing or unsaved local edits.
 */
export function createStudioHelper({
  client = createHelperClient(),
  getState,
  isDirty,
  isActivelyTyping = () => false,
  loadScript,
  showSwitchBanner = () => {},
  exportPrompter = () => "",
} = {}) {
  let connected = false;
  let videos = [];
  let activeVideoId = "";
  const syncedPrompter = new Map(); // videoId -> last prompter text written by this tab

  function videoById(id) {
    return videos.find((v) => v.id === id) || null;
  }

  function makeHandle(videoId, { title = "", role = "script", name = "script.md" } = {}) {
    return {
      helper: true,
      videoId,
      role,
      name,
      title: title || videoId,
      async getFile() {
        const res = await client.readRole(videoId, role);
        const text = typeof res?.text === "string" ? res.text : "";
        return {
          lastModified: Date.now(),
          async text() { return text; },
        };
      },
    };
  }

  async function syncPrompterRole(videoId, doc) {
    if (!doc) return false;
    const nextPrompter = exportPrompter(doc);
    if (!nextPrompter) return false;
    try {
      const existing = await client.readRole(videoId, "prompter");
      const currentText = typeof existing?.text === "string" ? existing.text : null;
      const lastWritten = syncedPrompter.get(videoId);
      // Write prompter.md when it does not exist yet or still matches what this editor wrote;
      // leave hand-edited cue files intact.
      if (currentText == null || currentText === "" || currentText === lastWritten) {
        if (currentText !== nextPrompter) {
          await client.writeRole(videoId, "prompter", nextPrompter);
        }
        syncedPrompter.set(videoId, nextPrompter);
        return true;
      }
    } catch {
      // Optional sync failure never blocks the primary script save.
    }
    return false;
  }

  async function writeHandle(handle, text, { doc = null, brollMd = null, brollJson = null } = {}) {
    await client.writeRole(handle.videoId, handle.role || "script", text);
    if ((handle.role || "script") === "script") {
      if (doc) await syncPrompterRole(handle.videoId, doc);
      if (typeof brollMd === "string") {
        try { await client.writeRole(handle.videoId, "brollMd", brollMd); } catch { /* optional */ }
      }
      if (brollJson != null) {
        try { await client.writeRole(handle.videoId, "brollJson", brollJson); } catch { /* optional */ }
      }
    }
    return Date.now();
  }

  async function loadVideo(videoId, videoMeta = null, { createIfMissing = false } = {}) {
    const meta = videoMeta || videoById(videoId) || { id: videoId, title: videoId };
    let res = null;
    try {
      res = await client.readRole(videoId, "script");
    } catch {
      return { action: "error", videoId };
    }
    if (res == null || typeof res.text !== "string") {
      if (!createIfMissing) return { action: "missing", videoId };
      const title = meta.title || meta.name || videoId;
      const initial = `# ${title}\n\n`;
      const handle = makeHandle(videoId, { title, role: "script", name: "script.md" });
      activeVideoId = videoId;
      loadScript(initial, { handle, name: handle.name, modified: 0, fresh: true, video: meta });
      return { action: "created", videoId };
    }
    const handle = makeHandle(videoId, { title: meta.title || meta.name || videoId, role: "script", name: "script.md" });
    activeVideoId = videoId;
    loadScript(res.text, { handle, name: handle.name, modified: Date.now(), fresh: false, video: meta });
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
    return loadVideo(targetId, videoById(targetId), { createIfMissing: false });
  }

  async function onVideoSelect(detail = {}) {
    const id = detail?.id || "";
    if (!id) return { action: "none" };
    const meta = detail.video || videoById(id) || { id, title: id };
    const st = getState();
    if (st.guest) return { action: "skip", reason: "guest" };
    if (isHelperHandle(st.handle) && st.handle.videoId === id) {
      return { action: "skip", reason: "same-video" };
    }
    if (isActivelyTyping() || (st.doc && isDirty() && !st.handle)) {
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
    writeHandle,
    loadVideo,
    onHelperReady,
    onVideoSelect,
  };
}
