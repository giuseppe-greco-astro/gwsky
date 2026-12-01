# GRAWITA DRY RUN

**An experimental web-based tool for gravitational-wave electromagnetic follow-up planning.**

GRAWITA DRY RUN is a prototype for testing interactive sky localization, astronomical survey coverage, and observational planning for multi-messenger astronomy.

### Features

- Gravitational-wave sky maps loaded from a multi-order FITS file or from GraceDB, with their credible regions.
- MOC-based intersections with astronomical survey footprints.
- MOC regions drawn by the user (circles, boxes and rings), with unions, intersections and FITS export.
- Probability-guided and contiguous field-of-view planning.
- Interactive coverage analysis and observational paths.
- GLADE+ galaxies inside the credible volume of the sky map, with a completeness curve, magnitude limits and FITS export.
- MOCs sent to Aladin Desktop through SAMP.

**This software is experimental and is not intended for operational observing decisions without independent scientific validation.**

### Network

The page has no backend of its own and no analytics. Files chosen on the computer are read in the browser and are never uploaded. The sky images come from the CDS and the other HiPS providers; VizieR and SkyBoT are asked only on request. "Load from GraceDB" goes through a proxy of the maintainer (a Cloudflare Worker) that relays public GraceDB files only. The SAMP buttons talk to the SAMP hub of the user's own computer.

### Technology

JavaScript · Aladin Lite · MOCWasm · HEALPix

### License

BSD 2-Clause. Third-party components retain their respective licenses: Aladin Lite 3.9.3 (LGPL-3.0-or-later; `third_party/aladin-lite-3.9.3/`), MOCWasm 0.11.0 (MIT or Apache-2.0; `third_party/moc-wasm-0.11.0/`) and sampjs 1.0.3 (CC0-1.0; `third_party/sampjs-1.0.3/`).

### Project background

GRAWITA DRY RUN is an experimental reworking of **GWsky**, serving as a testbed for multi-messenger observational planning and exploring **AI agent-assisted software development and testing**.
