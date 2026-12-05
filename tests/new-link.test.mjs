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
  for (const hash of ["#new=%%%", "#new=" + "_w", "#new=" + Buffer.from([0xff, 0xfe, 0xfd]).toString("base64url")]) {
    const got = readNewLink(hash);
    assert.ok(got?.error, `${hash} gives an error`);
    assert.equal(got.markdown, undefined);
    assert.match(got.error, /^This link's script can't be read/);
  }
  for (const hash of ["#new=", "#new=" + Buffer.from("  \n\n ").toString("base64url")]) {
    assert.deepEqual(readNewLink(hash), { error: "This link has no script in it." }, `${hash} has no script`);
  }
});

test("new-script link: the limit is the editor's own, counted the same way", () => {
  const exact = "# L\n\n" + "a".repeat(SCRIPT_LIMITS.markdown - 5);
  assert.equal(exact.length, SCRIPT_LIMITS.markdown);
  assert.deepEqual(readNewLink("#new=" + Buffer.from(exact).toString("base64url")), { markdown: exact });
  // Accents take two bytes and emoji four, but the limit counts characters as the editor does.
  const accents = "# L\n\n" + "é".repeat(SCRIPT_LIMITS.markdown - 5);
  assert.deepEqual(readNewLink("#new=" + Buffer.from(accents).toString("base64url")), { markdown: accents });
  const over = "# L\n\n" + "🎬".repeat(SCRIPT_LIMITS.markdown / 2);
  assert.match(readNewLink("#new=" + Buffer.from(over).toString("base64url")).error, /too long/);
});

test("new-script link: a guest's edit link wins, because the page reads the new-script part only without one", () => {
  const hash = "#room=abcdefghijklmnopqrstuv&k=" + "a".repeat(43);
  assert.ok(parseLink(hash));
  assert.equal(readNewLink(hash), null);
  // Both in one address: each reader sees its own part, so the page's `roomLink ? null :` decides (checked below).
  const both = hash + "&new=" + Buffer.from("# Hi\n").toString("base64url");
  assert.ok(parseLink(both));
  assert.deepEqual(readNewLink(both), { markdown: "# Hi\n" });
});

test("new-script link: the page opens it as a new script, clears the address, and never in a guest's tab", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(app, /import \{ readNewLink \} from "\.\/new-link\.js";/);
  const at = app.indexOf("const newLink = ");
  assert.ok(at > 0, "the page reads the link");
  const part = app.slice(at);
  assert.match(part, /roomLink \? null : readNewLink\(location\.hash\)/);
  assert.match(part, /history\.replaceState\(/, "the words leave the address bar, so a reload makes no second copy");
  assert.match(part, /openScript\(\{ markdown: newLink\.markdown \}/, "opened the way the agent's new scripts are");
  assert.match(part, /if \(newLink\.error\) emptyNote\(newLink\.error, /, "a bad link shows on the start screen");
  assert.match(part, /\.then\(\(r\) => \{ if \(r\.error\) failed\(\); \}, failed\)/, "a refused or failed open says so too");
  // Read after everything openScript needs is set up.
  assert.ok(at > app.indexOf("window.__scriptEditor = {"), "it runs at the end of startup");
});

test("new script from words: a script the person opened meanwhile is never replaced", () => {
  // openScript waits for the names in use and the browser copy; a click on New script or Reopen in that gap wins,
  // and the new script waits in the recent scripts instead (TOOLS-548 review: the link opens right at page load).
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const from = app.indexOf("async function openScript(");
  const body = app.slice(from, app.indexOf("\n}\n", from));
  const branch = body.slice(body.indexOf("if (args.markdown != null) {"));
  assert.match(branch, /const was = openedNow\(\);/);
  const waits = branch.indexOf("await createBrowserScript(");
  const keep = branch.indexOf("if (made && openedNow() !== was) {");
  const refuse = branch.indexOf("if (openedNow() !== was) return { error:");
  const loads = [branch.indexOf("loadText(args.markdown, { name, handle: made.handle"), branch.indexOf("loadText(args.markdown, { name });")];
  assert.ok(waits > 0 && keep > waits && refuse > keep, "checked after the waits: a browser copy is kept, an unsaved one refused");
  assert.match(branch.slice(keep, refuse), /await remember\(made\.handle, true\)/, "the kept copy waits in the recent scripts");
  for (const at of loads) assert.ok(at > refuse, "both checks come before anything is opened");
});
