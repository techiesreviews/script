// The slim edit bar (step T, Lex 2026-11-04): the text input and B only. The old buttons are typed commands with a grey
// ghost of the rest of the suggestion; Tab takes it, Enter sends what was typed. The bar never sits on the selected words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveTyped, suggestions, rememberAsk, findWords, plainOffset, barSpot, phoneDock, popSpot, seenFrom } from "../public/edit-bar.js";
import { ACTIONS } from "../public/doc.js";
import { GUEST_ACTIONS } from "../public/together-adapter.js";

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const host = { spoken: true, addBroll: true, guest: false };
const guest = { spoken: true, addBroll: false, guest: true };

test("every old button is a typed command that makes the same ask", () => {
  const acts = { Shorter: "shorter", simpler: "simpler", "SOUND LIKE ME": "like", "b-roll": "broll", " shorter ": "shorter" };
  for (const [typed, action] of Object.entries(acts)) {
    assert.deepEqual(resolveTyped(typed, host), { kind: "act", action }, typed);
    assert.ok(ACTIONS[action].instruction, `${action} has its standard instruction`);
  }
  assert.deepEqual(resolveTyped("add b-roll", host), { kind: "add" });
  assert.deepEqual(resolveTyped("more", host), { kind: "more" });
});

test("anything else is an ask with the words as typed; nothing typed does nothing", () => {
  assert.deepEqual(resolveTyped("  make it funnier ", host), { kind: "ask", text: "make it funnier" });
  assert.deepEqual(resolveTyped("shorter please", host), { kind: "ask", text: "shorter please" });
  assert.deepEqual(resolveTyped("S", host), { kind: "ask", text: "S" }, "Enter sends what is typed, not the ghost");
  for (const empty of ["", "   ", "\t"]) assert.equal(resolveTyped(empty, host), null);
});

test("guests keep what they could do: asks and Suggest B-roll go through, adding a shot is the host's", () => {
  for (const typed of ["shorter", "simpler", "sound like me", "b-roll", "free words"]) {
    const r = resolveTyped(typed, guest);
    assert.ok(GUEST_ACTIONS.includes(r.action ?? "ask"), typed);
  }
  assert.equal(resolveTyped("add b-roll", guest).kind, "blocked");
  assert.equal(resolveTyped("add b-roll", guest).say, "Only the host can add B-roll.");
  assert.ok(!suggestions("a", { can: guest }).some((s) => /^add/i.test(s)));
});

test("B-roll needs spoken words, as its buttons did: it sends nothing, and only screen readers hear why", () => {
  const notSpoken = { ...host, spoken: false };
  assert.equal(resolveTyped("b-roll", notSpoken).kind, "blocked");
  assert.equal(resolveTyped("add b-roll", notSpoken).kind, "blocked");
  assert.equal(resolveTyped("b-roll", notSpoken).say, "B-roll needs spoken words.");
  assert.deepEqual(resolveTyped("shorter", notSpoken), { kind: "act", action: "shorter" });
  assert.ok(!suggestions("b", { can: notSpoken }).length);
  assert.equal(resolveTyped("add b-roll", { ...host, addBroll: false }).say, "The B-roll list isn't ready.");
});

test("suggestions: the commands first, then earlier asks; only longer than what is typed; any case", () => {
  assert.deepEqual(suggestions("s", { can: host }), ["Shorter", "Simpler", "Sound like me"]);
  assert.deepEqual(suggestions("SH", { can: host }), ["Shorter"]);
  assert.deepEqual(suggestions("b", { can: host }), ["B-roll"]);
  assert.deepEqual(suggestions("m", { can: host, earlier: ["Make it funnier", "more jokes"] }), ["More", "Make it funnier", "more jokes"]);
  assert.deepEqual(suggestions("shorter", { can: host, earlier: ["Shorter and punchier"] }), ["Shorter and punchier"]);
  assert.deepEqual(suggestions("", { can: host, earlier: ["x"] }), []);
  assert.deepEqual(suggestions("   ", { can: host, earlier: ["x"] }), []);
  assert.deepEqual(suggestions("zzz", { can: host }), []);
  // More's items are in its menu, not commands.
  assert.deepEqual(suggestions("e", { can: host }), []);
  assert.deepEqual(resolveTyped("check facts", host), { kind: "ask", text: "check facts" });
});

test("earlier asks: newest first, no repeats in any case, a short list, long ones and rubbish stay out", () => {
  assert.deepEqual(rememberAsk(["a", "b"], "c"), ["c", "a", "b"]);
  assert.deepEqual(rememberAsk(["a", "B"], "b"), ["b", "a"]);
  assert.equal(rememberAsk(Array.from({ length: 30 }, (_, i) => `x${i}`), "y").length, 20);
  assert.deepEqual(rememberAsk(["a"], "x".repeat(201)), ["a"]);
  assert.deepEqual(rememberAsk(null, "a"), ["a"]);
  assert.deepEqual(rememberAsk(["a", 3, null, "x".repeat(201)], "b"), ["b", "a"]);
});

test("the selected words after the line changed: marks don't lose them, and they never jump to another copy", () => {
  // Bold on part of them, and off again: found both ways, from each state.
  const marked = findWords("**Most** of us", "Most of", 0);
  assert.deepEqual(marked, { start: 2, end: 11, quote: "Most** of" });
  assert.deepEqual(findWords("Most of us", marked.quote, 0), { start: 0, end: 7, quote: "Most of" });
  assert.deepEqual(findWords("**Most of** us", marked.quote, 0), { start: 2, end: 9, quote: "Most of" });
  assert.deepEqual(findWords("**Most** **of** us", marked.quote, 0), { start: 2, end: 13, quote: "Most** **of" });
  // Repeated words: the copy nearest to where they were, marks or no marks, on or off.
  const near = plainOffset("**Most** of us wait. **Most** of them.", 23);
  assert.equal(near, 17);
  assert.equal(findWords("**Most** of us wait. **Most** of them.", "Most of", near).start, 23);
  assert.equal(findWords("**Most** of us wait. Most of them.", "Most** of", near).start, 21, "bold off the second: it stays the second");
  assert.equal(findWords("Most of us wait. **Most** of them.", "Most of", near).start, 19);
  assert.equal(findWords("Most of us wait. Most of them.", "Most** of", near).start, 17);
  // A mark before it moves another copy onto its old offset: still its own copy.
  const last = plainOffset("say the the the", 12);
  assert.equal(findWords("say **the** the the", "the", last).start, 16);
  // Several marks landing at once between the copies.
  const it = plainOffset("A B C it D E it", 13);
  assert.equal(findWords("A B C it **D** **E** it", "it", it).start, 21);
  // A quote that took in a whole stretch's marks, moved along the line.
  assert.deepEqual(findWords("So **go** now", "**go** now", 0), { start: 3, end: 13, quote: "**go** now" });
  // Plain text that only looks like marks stays as it is.
  assert.deepEqual(findWords("x a**b y", "a**b", 0), { start: 2, end: 6, quote: "a**b" });
  assert.equal(findWords("x a**b y ab", "a**b", 2).start, 2);
  assert.deepEqual(findWords("**go** a**b now", "go** a**b", 0), { start: 2, end: 11, quote: "go** a**b" });
  // Gone.
  assert.equal(findWords("nothing here", "Most of", 0), null);
  assert.equal(findWords("nothing here", "", 0), null);
  assert.equal(findWords("nothing here", "****", 0), null);
});

test("an offset without marks: nothing to count on a line with none; the marks before it don't count", () => {
  assert.equal(plainOffset("no marks", 3), 3);
  assert.equal(plainOffset("**go** now", 7), 3);
  assert.equal(plainOffset("**go** now", 2), 0);
});

const place = (o) => barSpot({ first: { left: 100, top: 300, bottom: 330 }, last: { left: 60, top: 300, bottom: 330 }, w: 400, h: 72, top: 50, vw: 1280, vh: 800, line: 32, ...o });
const clear = (spot, rect, h = 72) => spot.y + h <= rect.top || spot.y >= rect.bottom;

test("the bar goes below the selected words, so they and the line above stay readable", () => {
  const s = place({});
  assert.equal(s.y, 338);
  assert.equal(s.x, 56, "lined up with the last line, where it sits");
  assert.ok(clear(s, { top: 300, bottom: 330 }));
});

test("no room below: above, one line clear when it fits, else right above the words", () => {
  const atBottom = { first: { left: 100, top: 740, bottom: 770 }, last: { left: 60, top: 740, bottom: 770 } };
  const s = place(atBottom);
  assert.equal(s.y, 740 - 32 - 8 - 72, "the line above stays readable");
  assert.equal(s.x, 96);
  const short = place({ vh: 240, first: { left: 100, top: 150, bottom: 180 }, last: { left: 100, top: 150, bottom: 180 } });
  assert.equal(short.y, 70, "short window: right above the words, over the line above only because nothing else fits");
  assert.ok(clear(short, { top: 150, bottom: 180 }));
});

test("a selection taller than the window: the bar stays on screen, on the side with more room", () => {
  const huge = place({ vh: 400, first: { left: 100, top: 90, bottom: 120 }, last: { left: 60, top: 340, bottom: 370 } });
  assert.ok(huge.y >= 58 && huge.y + 72 <= 392);
  const up = place({ vh: 400, first: { left: 100, top: 300, bottom: 330 }, last: { left: 60, top: 380, bottom: 395 } });
  assert.equal(up.y, 300 - 32 - 8 - 72);
});

test("words scrolled out of the window: the bar stays on screen and reachable", () => {
  const above = place({ first: { left: 100, top: -500, bottom: -470 }, last: { left: 60, top: -500, bottom: -470 } });
  assert.equal(above.y, 58);
  const below = place({ first: { left: 100, top: 1500, bottom: 1530 }, last: { left: 60, top: 1500, bottom: 1530 } });
  assert.equal(below.y, 800 - 8 - 72);
});

test("never past the sides of the window", () => {
  assert.equal(place({ last: { left: 1200, top: 300, bottom: 330 } }).x, 1280 - 400 - 8);
  assert.equal(place({ last: { left: -50, top: 300, bottom: 330 } }).x, 8);
});

test("phone: docked at the bottom, at the top when it would sit on the words and they are clear of the top", () => {
  const dock = (first, last, o = {}) => phoneDock({ first: { top: first }, last: { bottom: last }, h: 90, top: 50, vh: 760, ...o });
  assert.equal(dock(200, 230), "bottom");
  assert.equal(dock(640, 670), "top");
  assert.equal(dock(100, 700), "bottom", "words on the whole screen: it stays where it is");
  assert.equal(dock(300, 330, { lift: 400 }), "top", "the keyboard pushes the bar up onto the words");
  assert.equal(dock(500, 530, { lift: 400 }), "bottom", "words under the keyboard: nothing to clear");
});

// The bold colours (Lex 2026-11-07, Variant A): a small popover by B, never on the selected words, always on screen.
const bx = (top, bottom, left = 56, right = 472) => ({ top, bottom, left, right });
const pop = (o) => popSpot({ bar: bx(338, 410), x: 60, words: bx(300, 330, 60, 400), w: 280, h: 200, top: 50, vw: 1280, vh: 800, ...o });
const off = (s, words, w = 280, h = 200) => s.y + h <= words.top || s.y >= words.bottom || s.x + w <= words.left || s.x >= words.right;

test("bold colours: below the bar when the bar is below the words, lined up with B", () => {
  const s = pop({});
  assert.deepEqual(s, { side: "below", x: 60, y: 416 });
  assert.ok(off(s, bx(300, 330, 60, 400)));
});

test("bold colours: above the bar when the bar is above the words, so they stay readable", () => {
  const words = bx(480, 510, 60, 400), s = pop({ bar: bx(400, 472), words });
  assert.deepEqual(s, { side: "above", x: 60, y: 400 - 6 - 200 });
  assert.ok(off(s, words));
});

test("bold colours: no room under the bar: over it only if that stays off the words, else beside it", () => {
  const s = pop({ vh: 560 });
  assert.equal(s.side, "right", "below would leave the window; over the bar would cover the words just above it");
  const far = pop({ vh: 560, words: bx(80, 110, 60, 400) });
  assert.deepEqual(far, { side: "above", x: 60, y: 338 - 6 - 200 }, "words higher up: right over the bar");
});

test("bold colours: a short window: beside the bar, off the words", () => {
  const words = bx(150, 180, 60, 400), s = pop({ vh: 420, bar: bx(188, 260), words });
  assert.equal(s.side, "right");
  assert.equal(s.x, 472 + 6);
  assert.ok(off(s, words));
});

test("bold colours: a phone with the bar docked at the bottom: at the top of the screen when over the bar would cover the words", () => {
  const words = bx(420, 446, 20, 300), s = pop({ vw: 390, vh: 760, w: 374, h: 290, bar: bx(660, 750, 8, 382), x: 16, words });
  assert.equal(s.side, "top");
  assert.equal(s.y, 58);
  assert.ok(off(s, words, 374, 290));
  const low = bx(200, 226, 20, 300), up = pop({ vw: 390, vh: 760, w: 374, h: 290, bar: bx(660, 750, 8, 382), x: 16, words: low });
  assert.equal(up.side, "above", "words high on the screen: right over the bar");
});

test("bold colours: the bar against the right edge with no room under or over it: on its left", () => {
  const words = bx(150, 180, 900, 1200), s = pop({ vh: 420, bar: bx(188, 260, 860, 1272), x: 864, words });
  assert.deepEqual(s, { side: "left", x: 860 - 6 - 280, y: 188 });
  assert.ok(off(s, words));
});

test("bold colours: only the bottom of the window clear of the words: there", () => {
  const words = bx(60, 330, 8, 1272), s = pop({ vh: 600, bar: bx(338, 410, 8, 1272), words });
  assert.deepEqual(s, { side: "bottom", x: 60, y: 600 - 8 - 200 });
  assert.ok(off(s, words));
});

test("bold colours: always on screen and never past the sides", () => {
  const tiny = pop({ vh: 300, bar: bx(120, 190, 8, 1270), words: bx(60, 300, 8, 1270) });
  assert.ok(tiny.y >= 58 && tiny.y + 200 <= 292, JSON.stringify(tiny));
  assert.equal(pop({ x: 1200 }).x, 1280 - 280 - 8);
  assert.equal(pop({ x: -40 }).x, 8);
});

test("the bar's markup: the word count, B, then the input with its ghost, Accept and Send; no old buttons", () => {
  const html = file("public/index.html");
  const bar = html.slice(html.indexOf('<div class="edit-bar" id="editBar"'), html.indexOf('<div class="slash-menu"'));
  const order = ['id="ebLabel"', 'id="boldBtn"', 'id="boldPop"', 'id="askForm"', 'id="askGhost"', 'id="askInput"', 'id="askSending"', 'id="askTab"', 'type="submit"'].map((k) => bar.indexOf(k));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), `order: ${order}`);
  for (const gone of ["edit-bar__button--voice", 'id="brollBtn"', 'id="moreBtn"', 'id="suggestBroll"', 'id="brollMenu"', 'id="addBroll"', 'data-act="shorter"', 'data-act="simpler"', 'data-act="like"']) assert.ok(!bar.includes(gone), gone);
  assert.ok(bar.includes('id="askTab" data-icon="check"'));
  assert.ok(!html.includes("<kbd>Tab") && !html.includes("try Shorter") && !html.includes("Link a B-roll list first"));
  assert.ok(!file("public/app.js").includes("Type / for parts"));
  assert.match(bar, /<input id="askInput"[^>]*maxlength="500"/);
  assert.match(bar, /<input id="askInput"[^>]*aria-label="[^"]+"/);
  assert.match(bar, /<input id="askInput"[^>]*enterkeyhint="send"/);
  // What More did stays in reach, with the typed command "more".
  const menu = bar.slice(bar.indexOf('id="moreMenu"'));
  assert.deepEqual([...menu.matchAll(/data-act="(\w+)"/g)].map((m) => m[1]), ["explain", "facts", "links"]);
});

test("every command is named for screen readers", () => {
  const html = file("public/index.html");
  const hint = html.slice(html.indexOf('id="askHint"'), html.indexOf("</span>", html.indexOf('id="askHint"')));
  for (const name of ["Shorter", "Simpler", "Sound like me", "B-roll", "Add B-roll", "More"]) assert.ok(hint.includes(name), name);
});

test("the accept button takes its room all the time, so showing it never changes the input's size", () => {
  const css = file("public/app.css");
  const slot = css.match(/\.edit-bar__tab \{[^}]*\}/)?.[0] ?? "";
  assert.match(slot, /flex: none/);
  assert.match(slot, /inline-size: 3\.1rem/);
  assert.match(css, /\.edit-bar__tab\[data-on="false"\] \{ visibility: hidden; \}/);
  assert.doesNotMatch(css, /\.edit-bar__tab\[data-on="false"\] \{[^}]*display: none/);
  assert.doesNotMatch(css, /--ask-max/);
  assert.doesNotMatch(css, /edit-bar__ask input:focus \{ inline-size/);
});

test("phone: no zoom on focus, room for the thumb, and the bar clear of the home bar", () => {
  const css = file("public/app.css");
  const at = css.indexOf("@media (width < 40rem) {\n  .edit-bar {");
  const phone = css.slice(at, css.indexOf("\n}\n", at));
  assert.match(phone, /--ask-fs: 16px/);
  assert.match(phone, /min-block-size: 2\.75rem/);
  assert.match(phone, /env\(safe-area-inset-bottom/);
});

test("a panned phone page: the first free spot is the lower of the top bar's end and the pan, not their sum (TOOLS-52, step T follow-up)", () => {
  // The top bar is sticky, so it already sits inside what is seen; only a pan lower than its end moves the spot down.
  assert.equal(seenFrom(56, 0), 56);
  assert.equal(seenFrom(56, 30), 56, "a pan of 30 is under the top bar: 86 would leave a gap");
  assert.equal(seenFrom(56, 100), 100);
  assert.equal(seenFrom(56, undefined), 56);
  // The words just below that spot get the top dock, and the sum would have sent them to the bottom.
  const words = { first: { top: 170 }, last: { bottom: 190 } };
  assert.equal(phoneDock({ ...words, h: 90, top: seenFrom(56, 30), vh: 200 }), "top");
  assert.equal(phoneDock({ ...words, h: 90, top: 56 + 30, vh: 200 }), "bottom", "what the sum did");
});
