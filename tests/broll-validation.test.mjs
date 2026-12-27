import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "../public/doc.js";
import { checkBrollAnswer, overFor, quoteSelection } from "../public/broll.js";

const ask = { scope: "broll", action: "plan", status: "waiting" };
const add = (quote) => ({ op: "add", kind: "broll", what: "Fox", quote });

function checkSharedReads(doc, changes) {
  const other = doc.blocks[1], text = other.text;
  let reads = 0;
  Object.defineProperty(other, "text", { get() { reads++; return text; } });
  const check = (changes) => checkBrollAnswer(ask, { changes }, { doc });
  assert.ok(check(changes.slice(0, 1)).answer);
  const once = reads;
  assert.ok(once > 0);
  reads = 0;
  const result = check(changes);
  assert.equal(reads, once);
  return result.answer.changes.map((c) => c.over);
}

test("one answer reads unrelated paragraphs just as often for twenty shots as for one", () => {
  const lines = Array.from({ length: 20 }, (_, i) => `Example ${i} shows the **quick** fox.`);
  const doc = parse(["# Title", "Unrelated paragraph.", ...lines].join("\n\n"));
  const changes = lines.map((line, i) => add(i % 2 ? line : line.replaceAll("**", "")));
  assert.deepEqual(checkSharedReads(doc, changes), lines.map((line) => `"${line.replaceAll("**", "")}"`));

  doc.blocks.at(-1).text = "Changed between answers.";
  assert.equal(checkBrollAnswer(ask, { changes }, { doc }).error, 'Change 20: the quote is not in the spoken text word for word: "Example 19 shows the **quick** fox.".');
});

test("one shared scan matches individual quotes across paragraphs, links and repeated words", () => {
  const link = "[the **quick** fox](https://x.test)";
  const repeated = "This line appears twice.";
  const longer = "One two three four five six seven eight ten.";
  const doc = parse([
    "# Title", "Unrelated paragraph.", "A **bold** start.", "Then it ran.", `See ${link} run.`,
    repeated, "One two three four five six seven eight nine.", longer, repeated,
  ].join("\n\n"));
  const quotes = ["A bold start. Then it ran.", link, "the quick fox", longer, repeated];
  const expected = quotes.map((quote) => overFor(doc, quoteSelection(doc, quote)));
  const changes = quotes.map(add);
  const overs = checkSharedReads(doc, changes);
  assert.deepEqual(overs, expected);
  assert.equal(overs[1], '"the quick fox"');
  changes.push(add("the quick fox run"));
  assert.match(checkBrollAnswer(ask, { changes }, { doc }).error, /Change 6: the quote is not in the spoken text/);
});
