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

Follow the [irt-firmware-release](.agents/skills/irt-firmware-release/SKILL.md) skill for the full end-to-end procedure (including exact verification commands, fast-path checks for partially completed releases, and Cloud Run firmware mirror sync). Summary:

1. **Bump version** in `firmware/emotion/Makefile` (`SW_REVISION_MAJ`/`MIN`/`BLD`).
2. **Test & clean-build** in Docker: run `./docker-build.sh test`, clean release build, and debug build (then restore release). Verify zero `__aeabi_d*` symbols in `emotion/_build/*.Map`, free RAM (`__StackLimit - __HeapLimit`), and `.bin` size under the `121,856 B` DFU ceiling.
3. **Hardware smoke test** (recommended before tagging): run the [irt-release-smoke-test](.agents/skills/irt-release-smoke-test/SKILL.md) skill.
4. **Update `firmware/CHANGELOG.txt`** with changes, artifact sizes/deltas, flash/RAM headroom, test counts, and smoke-test results; commit and push `master`.
5. **Tag & publish GitHub Release** (bare semver `<X.Y.Z>`, no `v` prefix) with `IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip` attached.
6. **Verify PWA sync:** Trigger (or confirm) Cloud Build on `master` so `backend/Dockerfile` mirrors the new `.zip` release asset and deploys `https://irt-emotion.cloud.run/`: `gcloud builds triggers run github-irt-push-trigger --branch=master --project=irt-emotion-cloud --region=us-east1`.
