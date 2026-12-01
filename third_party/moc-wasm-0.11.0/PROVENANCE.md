# MOCWasm 0.11.0 — third-party files

- **Package:** `@fxpineau/moc-wasm` version **0.11.0**, from the official npm registry. It is the WebAssembly build of the CDS Rust MOC library (`cds-astro/cds-moc-rust`, crate `wasm`).
- **Copyright:** © 2020 Université de Strasbourg / CNRS.
- **License:** `Apache-2.0 OR MIT`. The texts are in `LICENSE-APACHE` and `LICENSE-MIT`. GRAWITA uses these files under the MIT terms.
- **Files:** exactly as published, not modified.
  - `moc_bg.js`: wasm-bindgen glue.
  - `moc_bg.wasm`.
  - `LICENSE-MIT`, `LICENSE-APACHE`.
  - `package.json`: the upstream manifest, kept for version and license metadata.
  - Not copied: `moc.js` (bundler entry point), `moc.d.ts`, `README.md`.
- **Use in GRAWITA:**
  - `tools/build_mocwasm_bundle.py` turns these files into `scripts/moc-wasm-bundle.js`, which `scripts/geometry-service.js` loads. Regenerate the bundle with the tool; check it with `--check`.
  - The conversion is mechanical: `export function` / `export class` become local declarations of a factory function, and the WebAssembly binary is embedded in base64.
  - It changes no logic.

## Verification (2026-11-20, SCI-TILING-REDESIGN-01 I-0)

**Sources:**
- `https://registry.npmjs.org/@fxpineau%2Fmoc-wasm/0.11.0` (metadata);
- `https://registry.npmjs.org/@fxpineau/moc-wasm/-/moc-wasm-0.11.0.tgz` (tarball).

**npm integrity of the tarball:** `sha512-8CnxaNwO3eZNaCXdXppMfiBrSwYYgeF8z/3myxiOkNR/8Dc92XWmx3F/bMdnT1DLsVi6TNhGEtIVpB3L6A3Cow==`. Recomputed: identical. The SHA-1 shasum `f7ddd8773d4559938caf32299cc5cda3de55571f` is also identical.

**Registry signature:** ECDSA P-256, keyid `SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U`, over `@fxpineau/moc-wasm@0.11.0:<integrity>`. Verified OK with the registry public key.

**Sigstore provenance attestations:** none for this version.

**File SHA-256:**

| File | SHA-256 |
|---|---|
| `moc_bg.wasm` | `f2dba8e5d2aea2439899c7d339cdd489a6c8c533de1e68f0243b4a5732a766a5` |
| `moc_bg.js` | `50e8a3c5490725da11f3be326bd1f75b261e45f92b699c7074f26c010e81512b` |
| `LICENSE-MIT` | `a1797f48a651affb0b97826d4bbebb860a749b5bc4501493d2bcab1a2c8ef462` |
| `LICENSE-APACHE` | `11b785b6d578b84fba7dce9973b214bc8e37a99ba4a47900cfde9b598a4c085a` |
| `package.json` | `30ec9d17c046868bc2a010be2f42005df58c5a02c82f1b4bf3e700a5fc4efb5c` |

**Glue and wasm match:**
- The 75 wasm imports, all from module `./moc_bg.js`, are exported by the glue.
- The 145 `wasm.*` uses of the glue are exported by the wasm.
- Toolchain: rustc 1.89.0, wasm-bindgen 0.2.104.
- Required WebAssembly features: mutable-globals, nontrapping-fptoint, bulk-memory, sign-ext, reference-types, multivalue.

These files are third-party material added on purpose. The `vendor/` directory stays git-ignored for the reasons in `.gitignore` (Aladin Lite, official image).
