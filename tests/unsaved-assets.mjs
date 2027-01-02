import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { previewHeaders } from "../scripts/preview.mjs";

export function checkReaderLinks(index) {
  for (const id of ["emptyUnsaved", "menuUnsaved"]) {
    const link = index.match(new RegExp('<a [^>]*id="' + id + '"[^>]*>'))?.[0];
    assert.match(link, /href="unsaved\.html"/, id);
    assert.match(link, /target="_blank" rel="noopener noreferrer"/, id);
  }
}

// Use the same checks for the in-memory preview and the isolated build.
export function checkReaderAssets(read) {
  const source = file => readFileSync(new URL("../public/" + file, import.meta.url), "utf8");
  checkReaderLinks(read("index.html"));

  const reader = read("unsaved.html");
  assert.equal(reader, source("unsaved.html"));
  assert.match(reader, /<meta name="robots" content="noindex">/);
  const styles = [...reader.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(styles, ["suite/tokens.css", "app.css", "unsaved.css"]);
  for (const file of styles) assert.equal(read(file), source(file), file);

  assert.match(reader, /<script type="module" src="unsaved-page\.js">/);
  const modules = {
    "unsaved-page.js": ["unsaved.js", "suite/suite-nav.js"],
    "suite/suite-nav.js": [],
    "unsaved.js": ["restored-key.js", "unsaved-store.js"],
    "restored-key.js": [],
    "unsaved-store.js": [],
  };
  for (const [file, dependencies] of Object.entries(modules)) {
    const body = read(file);
    assert.equal(body, source(file), file);
    const imports = [...body.matchAll(/from ["']\.\/([^"']+)["']/g)].map(m => m[1]);
    assert.deepEqual(imports, dependencies, file);
  }

  const headers = read("_headers");
  assert.equal(headers, previewHeaders(source("_headers")));
  assert.match(headers, /^\/\*\n  X-Robots-Tag: noindex\n  Cache-Control: no-cache\n/);
  assert.match(headers, /script-src 'self'; style-src 'self';/);
}
