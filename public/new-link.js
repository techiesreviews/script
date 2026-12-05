// A link that opens a new script with words in it (TOOLS-548): <origin>/#new=<the Markdown as UTF-8, base64url>.
// The thumbnail canvas's "Send to script editor" makes one. The words stay after "#", so browsers never send them to a
// server; the page opens them as a new script and takes them out of the address bar.
import { SCRIPT_LIMITS } from "./doc.js";

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const NO_SCRIPT = "This link has no script in it.";

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function decode(value) {
  if (!B64URL_RE.test(value) || value.length % 4 === 1) return null;
  try {
    const bin = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The link that opens `markdown` as a new script on the editor at `origin`: the reference for other tools that make
 *  one (the thumbnail canvas builds the same link). */
export const makeNewLink = (origin, markdown) => `${String(origin).replace(/\/+$/, "")}/#new=${encode(markdown)}`;

/** A new-script link's words ({ markdown }), what is wrong with it ({ error }), or null when the address is not one. */
export function readNewLink(hash) {
  const p = new URLSearchParams(String(hash ?? "").replace(/^#/, ""));
  if (!p.has("new")) return null;
  if (!p.get("new")) return { error: NO_SCRIPT };
  const markdown = decode(p.get("new"));
  if (markdown == null) return { error: "This link's script can't be read. Send it again." };
  if (!markdown.trim()) return { error: NO_SCRIPT };
  if (markdown.length > SCRIPT_LIMITS.markdown) return { error: "This link's script is too long to open." };
  return { markdown };
}
