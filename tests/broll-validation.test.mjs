import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../public/doc.js";
import { checkBrollAnswer } from "../public/broll.js";

const ask = { scope: "broll", action: "plan", status: "waiting" };
const add = (quote) => ({ op: "add", kind: "broll", what: "Fox", quote });

test("one answer reads unrelated paragraphs just as often for twenty shots as for one", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `Example ${i} shows the **quick** fox.`);
  const doc = parse(["# Title", "Unrelated paragraph.", ...lines].join("\n\n"));
  const other = doc.blocks[1], text = other.text;
  let reads = 0;
  Object.defineProperty(other, "text", { get() { reads++; return text; } });
  const changes = lines.map((line, i) => add(i % 2 ? line : line.replaceAll("**", "")));
  const check = (changes) => checkBrollAnswer(ask, { changes }, { doc });
  assert.ok(check(changes.slice(0, 1)).answer);
  const once = reads;
  reads = 0;
  const result = check(changes);
  assert.deepEqual(result.answer.changes.map((c) => c.over), lines.map((line) => `"${line.replaceAll("**", "")}"`));
  assert.equal(reads, once);

  doc.blocks.at(-1).text = "Changed between answers.";
  assert.equal(check(changes).error, 'Change 20: the quote is not in the spoken text word for word: "Example 19 shows the **quick** fox.".');
});
