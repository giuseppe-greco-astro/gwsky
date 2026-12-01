# sampjs 1.0.3 — third-party files

- **Software:** sampjs, version **1.0.3**: a JavaScript library for the SAMP Web Profile, the way a web page exchanges data with astronomy programs on the same computer. Official repository: <https://github.com/astrojs/sampjs>.
- **Author:** Mark Taylor (2013), with a contribution by Daniel Garcia Briseno, as named in `package.json`.
- **License:** CC0 1.0 Universal (Public Domain Dedication), `CC0-1.0`.
  - The dedication is written at the top of `samp.js` and declared in `package.json`.
  - The upstream repository has no separate licence file: there is none to copy.
- **Files:** exactly as in the upstream repository, **not modified**.
  - `samp.js`: the library.
  - `package.json`: the upstream manifest, kept for the version, the authors and the licence.
  - `README.md`: the upstream description.
  - Not copied: the folder `examples`.
- **Use in GRAWITA:**
  - `scripts/samp-send.js` loads `samp.js` with a `<script>` element, only when a SAMP button is pressed for the first time. No sampjs code is loaded from the network.
  - `samp.js` is also an npm package and ends with the line `module.exports = { samp }`. A web page has no `module`: `scripts/samp-send.js` lends one while the file runs and removes it afterwards. The file itself is not changed.
  - The application uses `samp.register`, `samp.Message` and the methods of the connection (`declareMetadata`, `getSubscribedClients`, `getRegisteredClients`, `getMetadata`, `callAndWait`, `close`). The user-interface helpers of sampjs are not used.
  - The only address sampjs contacts is the SAMP hub of this computer, `http://localhost:21012/`.

## Verification (2026-11-30, SAMP-MOC-01)

**Source:** the upstream repository at the commit `3adcd01882bfcb417a78f7284b864b2d9f9d2d32` (2023-10-20), the head of the branch `master` on 2026-11-30. `package.json` at that commit declares version 1.0.3. The repository has no version tags.

| File | Bytes | SHA-256 | Git blob (SHA-1) |
|---|---:|---|---|
| `samp.js` | 49,051 | `399858fe6c10ab1c55c09217178135999b866433a9f3e0b1f0748d4e2abd61bf` | `519e49e9d4ddf85976ad0aba18568ce9b8d5603a` |
| `package.json` | 786 | `cea16246f020e2fc857a3105e3ee57a74c5f954189ca075a42e4216ea2965500` | `f668f94ace380281960a8262c96b8011151d773d` |
| `README.md` | 390 | `78d1c80969b17a5794386867265b2b87f41a7aa20c4bf6c8121e96643944c869` | `62ca3b30662b6a8624ebdfcaed3dfe20e5376555` |

The Git blob identifiers are those the GitHub interface reports for the three files at that commit; they were recomputed here from the copied files and are identical.

`tests/verify_samp_send_node.js` checks the SHA-256 of `samp.js` at every run.
