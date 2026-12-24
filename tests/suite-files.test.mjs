import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("the shared suite files are the ones techies-suite built, with no change by hand", () => {
  const listed = [...read("docs/suite-files.md").matchAll(/^\| `([\w.-]+)` \| `([0-9a-f]{7,40})` \| `([0-9a-f]{64})` \|$/gm)];
  assert.deepEqual(listed.map(([, file]) => file), ["suite-nav.js", "video-folder.js"]);
  for (const [, file, , sum] of listed) assert.equal(createHash("sha256").update(read(`public/suite/${file}`)).digest("hex"), sum, file);
});
