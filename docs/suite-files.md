# Shared suite files

`public/suite/suite-nav.js` and `public/suite/video-folder.js` are made by the techies-suite build, never edited here.
To change one: change techies-suite, run `npm test` there (it builds `dist/`), copy the file from `dist/`, and put its
new sha256 and the techies-suite commit below. `tests/suite-files.test.mjs` fails when a file here differs from this list.

| File | techies-suite commit | sha256 |
| --- | --- | --- |
| `suite-nav.js` | `01a70cf` | `105d3d0a41ce9551a11b0ead145d2605e686ed664d25e9fe7cc0e9c3ed950465` |
| `video-folder.js` | `01a70cf` | `bbb5ce1265de3e61a8a1b05f217650d1d6b864f3a4f88e6129ff903b71a3410f` |
