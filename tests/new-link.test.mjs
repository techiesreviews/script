// TOOLS-548: a link that opens a new script with words in it (the thumbnail canvas's "Send to script editor").
// The words travel after "#", so no server sees them; the page opens them as a new browser script and clears the address.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeNewLink, readNewLink } from "../public/new-link.js";
import { parseLink } from "../public/together/link.js";
import { SCRIPT_LIMITS } from "../public/doc.js";

const OUTLINE = "# Why my desk is a mess\n\n## 1 · Cables everywhere\n\nThree chargers, one plug.\n\n## Not placed\n\nCafé · naïve — 🎬 ok\n";

test("new-script link: the words go after #new= and come back exactly, accents and emoji too", () => {
  const link = makeNewLink("https://script.techies.tools/", OUTLINE);
  assert.match(link, /^https:\/\/script\.techies\.tools\/#new=[A-Za-z0-9_-]+$/);
  const hash = link.slice(link.indexOf("#"));
  assert.deepEqual(readNewLink(hash), { markdown: OUTLINE });
});

test("new-script link: other addresses are not new-script links", () => {
  assert.equal(readNewLink(""), null);
  assert.equal(readNewLink("#"), null);
  assert.equal(readNewLink("#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43)), null);
  assert.equal(readNewLink(undefined), null);
});

test("new-script link: a link whose words can't be read says so in plain words", () => {
  for (const hash of ["#new=", "#new=%%%", "#new=" + "_w", "#new=" + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64url")]) {
    const got = readNewLink(hash);
    assert.ok(got?.error, `${hash} gives an error`);
    assert.equal(got.markdown, undefined);
    assert.match(got.error, /^This link/);
  }
  const blank = readNewLink("#new=" + Buffer.from("  \n\n ").toString("base64url"));
  assert.ok(blank?.error, "only spaces is no script");
});

test("new-script link: a script over the editor's limit is refused, not cut", () => {
  const long = "# Long\n\n" + "a".repeat(SCRIPT_LIMITS.markdown);
  const got = readNewLink("#new=" + Buffer.from(long).toString("base64url"));
  assert.ok(got?.error);
  assert.match(got.error, /too long/);
});

test("new-script link: a guest's edit link still wins", () => {
  const hash = "#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43);
  assert.ok(parseLink(hash));
  assert.equal(readNewLink(hash), null);
});

test("new-script link: the page opens it as a new script, clears the address, and never in a guest's tab", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /import \{ readNewLink \} from "\.\/new-link\.js";/);
  const at = app.indexOf("const newLink = ");
  assert.ok(at > 0, "the page reads the link");
  const part = app.slice(at, at + 900);
  assert.match(part, /roomLink \? null : readNewLink\(location\.hash\)/);
  assert.match(part, /history\.replaceState\(/, "the words leave the address bar, so a reload makes no second copy");
  assert.match(part, /openScript\(\{ markdown: newLink\.markdown \}/, "opened the way the agent's new scripts are");
  assert.match(part, /emptyNote\(/, "a problem shows on the start screen");
  // Read after everything openScript needs is set up.
  assert.ok(at > app.indexOf("window.__scriptEditor = {"), "it runs at the end of startup");
});
