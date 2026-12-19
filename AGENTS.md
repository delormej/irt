# AGENTS.md

See [firmware/AGENTS.md](firmware/AGENTS.md) for nRF51 hardware, RAM, LTO, and error-handling constraints.

## Build & Test

- **Firmware (Docker):** Run from `firmware/`
  - `./docker-build.sh test` — run all host-side CuTest suites
  - `./docker-build.sh clean && ./docker-build.sh` — clean release build + DFU `.zip` (`firmware/emotion/_build/`)
  - `./docker-build.sh debug` — verify debug build compiles cleanly (restore release afterward)
  - `./docker-build.sh bootloader` — build BLE DFU bootloader v1.3.1
- **CLI:** `cd cli && uv run pytest`
- **PWA:** `cd pwa && npm test && npm run build`

## Firmware Release Checklist

1. **Bump version** in `firmware/emotion/Makefile` (`SW_REVISION_MAJ`/`MIN`/`BLD`).
2. **Test & clean-build** in Docker: run `./docker-build.sh test`, clean release build, and debug build (then restore release). Verify zero `__aeabi_d*` symbols in `emotion/_build/*.Map`, free RAM (`__StackLimit - __HeapLimit`), and `.bin` size under the `121,856 B` DFU ceiling.
3. **Update `firmware/CHANGELOG.txt`** with changes, artifact sizes/deltas, flash/RAM headroom, and test counts.
4. **Tag & publish GitHub Release** (e.g., `2.1.3`) with `IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip` attached.
5. **PWA sync (automatic):** Publishing the GitHub Release triggers `.github/workflows/deploy-pages.yml` (`release: [published]`), which runs `pwa/scripts/fetch-github-releases.mjs` to mirror `.zip` assets into `pwa/public/firmware/` and deploys GitHub Pages.
6. **Docs:** Update OTA example `.zip` filenames (`docs/bootloader-ota-update.md`, `cli/README.md`, `.agents/skills/irt-bootloader-ota/SKILL.md`) once the release is published.
