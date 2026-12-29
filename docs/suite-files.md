# Shared suite files

`public/suite/suite-nav.js` and `public/suite/video-folder.js` are made by the techies-suite build, never edited here.
To change one: change techies-suite, run `npm test` there (it builds `dist/`), copy the file from `dist/`, and put its
new sha256 and the techies-suite commit below. `tests/suite-files.test.mjs` fails when a file here differs from this list.

| File | techies-suite commit | sha256 |
| --- | --- | --- |
| `suite-nav.js` | `e6007e9` | `3cf510e7f1347796bf85207d6dbbe7642d547506c6c8f8f072255870493e2169` |
| `video-folder.js` | `e6007e9` | `7bf6d9d3ad1142c5485e339aea362f76e49da2e5a27a5f66c378742fc8bc6183` |
