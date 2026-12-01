# Aladin Lite 3.9.3 — third-party files

- **Software:** Aladin Lite, version **3.9.3**, developed at the Centre de Données astronomiques de Strasbourg (CDS). Official repository: <https://github.com/cds-astro/aladin-lite>.
- **Copyright:** © 2013 UDS/CNRS (Université de Strasbourg / CNRS), as stated in the source files. Authors named by the upstream package: Thomas Boch and Matthieu Baumann.
- **License:** GNU Lesser General Public License, version 3 or (at your option) any later version (`LGPL-3.0-or-later`).
  - `LICENSE` is the text of the GNU LGPL version 3.
  - `COPYING` is the text of the GNU GPL version 3, which the LGPL incorporates.
  - Both are the files of the upstream repository at the tag `v3.9.3`.
- **Files:**
  - `aladin.js`: the file `dist/aladin.umd.cjs` of the official release, **not modified**. Only its name was changed, so that web servers serve it as JavaScript. It holds the JavaScript of Aladin Lite, its WebAssembly module, its style sheet and its icons.
  - `LICENSE`, `COPYING`.
  - Not copied: `dist/aladin.js` (the ES-module build) and `dist/assets/core_bg.wasm` (the same WebAssembly module as a separate file).
- **Use in GRAWITA:**
  - `index.html` and `smoke_test_aladin.html` load `aladin.js` with a `<script>` element. No Aladin Lite code is loaded from the network.
  - The application calls the public interface of Aladin Lite (`A.init`, `A.aladin`, `A.MOCFromJSON` and the other documented functions). No code of Aladin Lite is copied into the application, and no file of GRAWITA is copied into Aladin Lite.
  - `aladin.js` can be replaced by another build of Aladin Lite with the same interface, without changing the application.

## Source code

`aladin.js` is a compiled file. Its source is the upstream repository at the tag `v3.9.3`:

- commit `6fe79a4e24a5b7e8b1305cddb42bbc7c33dac297` (annotated tag object `72e66e52900e92acab74a205cd2ead120f588d81`);
- source archive: <https://github.com/cds-astro/aladin-lite/archive/refs/tags/v3.9.3.tar.gz>;
- build instructions: the section "How to build" of the `README.md` in that archive (Node, Rust and `wasm-pack`, then `npm run build`).

The copy of that archive downloaded on 2026-11-26 has 19,620,241 bytes and SHA-256 `90aab65ed43876a1ecbe42fd82ec1aa24cbc4991fba54f098b4ae58b4c441be4`. GitHub builds such archives on request, so the commit is the reference and the checksum describes the copy that was examined.

A copy of the source archive is kept with the records of the GRAWITA project. If the upstream location is no longer available, ask for it through the issue tracker of the repository that distributes this file.

## How the terms of the LGPL are met

| Requirement (LGPL v3, section 4; GPL v3, section 6) | Where it is met |
|---|---|
| Notice that the library is used and that it is covered by the LGPL | `README.md` (section "License"), this file |
| A copy of the GNU GPL and of the LGPL accompanies the work | `COPYING` and `LICENSE` in this folder; `tools/build_pages_site.py` copies this folder into the published site and the release package |
| Copyright notice of the library where the application shows notices, with a reference to the licence texts | `README.md` (section "License") and this file; since 2026-11-26 the footer of `index.html` no longer carries the notice (owner decision, DRYRUN3) |
| The user can run the application with a modified version of the library | `aladin.js` is a separate file loaded at run time; replacing it needs no change to the application, whose source is public |
| Access to the corresponding source of the library | section "Source code" above |
| The terms of the application do not restrict modification of the library or reverse engineering to debug such modifications | the application is under the BSD 2-Clause License, which has no such restriction |
| Installation information for consumer devices | not applicable: nothing is installed on a device that restricts the software it runs |

The library is used unmodified. If a modified build is ever shipped, the modification, its date and its source must be stated here, and the modified source made available in the same way.

## Verification (2026-11-26, stage ALADIN-LOCAL-01)

**Source of the files:** the release `v3.9.3` of `cds-astro/aladin-lite` on GitHub (published 2026-11-17T13:44:07Z, not a pre-release), asset `aladin-3.9.3.zip`, from <https://github.com/cds-astro/aladin-lite/releases/download/v3.9.3/aladin-3.9.3.zip>.

**Integrity of the asset:** 1,902,937 bytes. GitHub publishes the digest `sha256:634bb4b17e06bee31df9f73491a01f9ea17133828df08dacb712644fc172522f` for it. The asset was downloaded twice on 2026-11-26 and both copies have that SHA-256.

**File SHA-256:**

| File | Bytes | SHA-256 |
|---|---|---|
| `aladin.js` (= `dist/aladin.umd.cjs` of the asset) | 1,859,965 | `029aace0d7f4980c212ad35fe25cff1ac98e101ad7a1b6fe55ae82c9a3fbe845` |
| `LICENSE` | 7,651 | `a5681bf9b05db14d86776930017c647ad9e6e56ff6bbcfdf21e5848288dfaf1b` |
| `COPYING` | 35,147 | `8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903` |
| WebAssembly module embedded in `aladin.js` | 1,009,043 | `593d3c44ee30950fadf822abd33f105afedddb9fec8906cb1a48423b8fe163ed` |

- The embedded WebAssembly module is identical to `dist/assets/core_bg.wasm` of the same asset.
- The version string inside `aladin.js` is `3.9.3`.
- `LICENSE` and `COPYING` are identical in the tag `v3.9.3` of the repository and in the npm package `aladin-lite@3.9.3`.
- `tests/security_aladin_local_node.js` (mandatory in CI) checks the three checksums above on every run.

**What was not verified:**

- There is no signature: the tag is not signed and the asset has no attestation. The integrity check rests on the digest published by GitHub over HTTPS.
- The release file was not rebuilt from the source of the tag.
- Aladin Lite includes third-party components (for example the files under `src/js/libs/` and the Rust crates of its core). The compiled file carries no notice for them; their notices are in the source archive.

**Other builds with the same version number.** The script the CDS served at `api/v3/latest/aladin.js` on 2026-11-24 and the file of the npm package `aladin-lite@3.9.3` also declare version 3.9.3, but their bytes differ from the release asset. This folder holds the file of the GitHub release.

## Citation

The upstream `codemeta.json` names this reference publication: <http://aspbooks.org/publications/532/007.pdf>, and the Zenodo identifier `10.5281/zenodo.7638833`. The HiPS standard is described in A&A 578, A114 (2015) and in the IVOA HiPS Recommendation, as the upstream `README.md` indicates.
