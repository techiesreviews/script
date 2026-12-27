# Shared suite files

`public/suite/suite-nav.js` and `public/suite/video-folder.js` are made by the techies-suite build, never edited here.
To change one: change techies-suite, run `npm test` there (it builds `dist/`), copy the file from `dist/`, and put its
new sha256 and the techies-suite commit below. `tests/suite-files.test.mjs` fails when a file here differs from this list.

| File | techies-suite commit | sha256 |
| --- | --- | --- |
| `suite-nav.js` | `6696161` | `87bc0c5c5a7ee22dda373a078459c05e54d20d0491e04bea1ac9b8a99166661e` |
| `video-folder.js` | `01a70cf` | `bbb5ce1265de3e61a8a1b05f217650d1d6b864f3a4f88e6129ff903b71a3410f` |
