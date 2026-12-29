# Shared suite files

`public/suite/suite-nav.js` and `public/suite/video-folder.js` are made by the techies-suite build, never edited here.
To change one: change techies-suite, run `npm test` there (it builds `dist/`), copy the file from `dist/`, and put its
new sha256 and the techies-suite commit below. `tests/suite-files.test.mjs` fails when a file here differs from this list.

| File | techies-suite commit | sha256 |
| --- | --- | --- |
| `suite-nav.js` | `92bfc39` | `f8ce3a8f6a08cd2416b571a62e4db955ca271176a1fbc3d5737fcff31a3c24cf` |
| `video-folder.js` | `92bfc39` | `e7842d742a3f236c96b1687edc98ce9e946b7bdb5a3fcc2972c9b668c4f0a39e` |
