---
name: irt-firmware-release
description: >-
  Runs the end-to-end Inside Ride e-Motion nRF51 firmware release process:
  version bump, Docker CuTest suite, clean release and debug builds, map/RAM/DFU
  ceiling verification, optional hardware smoke test, CHANGELOG update, git tag,
  GitHub Release upload, and automatic PWA/GitHub Pages sync verification.
  Use whenever cutting, finishing, tagging, or publishing a firmware release so
  no step is missed.
---

# Inside Ride Firmware Release Process

Follow every step below when cutting or finishing an e-Motion (`nRF51422`) firmware release. The single source of truth for the release checklist is this skill, referenced from [AGENTS.md](../../../AGENTS.md).

## Fast Path: Partially Completed Release

If a release was already bumped in `firmware/emotion/Makefile`, documented in `firmware/CHANGELOG.txt`, and built in `firmware/emotion/_build/` (but not yet tagged/released or synced to the PWA), **still verify**:

1. `git status -s`, `git log -n 5 --oneline`, `git tag --sort=-v:refname | head -n 5`, and `gh release list --limit 5`.
2. Step 3 (`.Map` `__aeabi_d*` check, free RAM, `.bin` size ceiling, and `.zip` presence matching `firmware/CHANGELOG.txt`).
3. Steps 6–7 (tag & push, `gh release create` with `.zip`, verify GitHub Pages sync workflow).

Do **not** blindly skip Step 3 — confirm `firmware/emotion/_build/` actually contains the **release** build (not a leftover debug build).

## Full Release Checklist

Set shell variables mentally (or in bash) for readability:

```bash
VER="X.Y.Z"
TAG="$VER"           # tags have no 'v' prefix in this repo
UND="${VER//./_}"    # e.g., X_Y_Z
ART="IRT_V2_REV_A1_C_${UND}"
```

### 1. Pre-flight & Version Bump

1. Check repo state and prior releases:
   ```bash
   git status -s
   git tag --sort=-v:refname | head -n 5
   gh release list --limit 5
   ```
   Leave unrelated working-tree modifications untouched (do not commit them with release commits).
2. Update `SW_REVISION_MAJ`, `SW_REVISION_MIN`, and `SW_REVISION_BLD` in `firmware/emotion/Makefile`.
3. Confirm the version matches what you intend to tag:
   ```bash
   grep -E '^SW_REVISION_(MAJ|MIN|BLD)' firmware/emotion/Makefile
   ```

### 2. Test, Release Build, and Debug Build (Docker)

Run from `firmware/`:

```bash
cd firmware
./docker-build.sh test
./docker-build.sh clean && ./docker-build.sh
./docker-build.sh debug
# Always restore the clean release build afterward so _build/ is not left on debug:
./docker-build.sh clean && ./docker-build.sh
cd ..
```

### 3. Verify Map Symbols, RAM Headroom, and DFU Size Ceiling

Run from the repo root (replace `X_Y_Z` with the release version underscores):

```bash
ART="IRT_V2_REV_A1_C_X_Y_Z"
MAP="firmware/emotion/_build/${ART}.Map"
BIN="firmware/emotion/_build/${ART}.bin"
ZIP="firmware/emotion/_build/${ART}.zip"

echo "aeabi_d count (MUST be 0):"
grep -c '__aeabi_d' "$MAP" || true

echo "RAM limits:"
HEAP=$(awk '/__HeapLimit =/{print $1; exit}' "$MAP")
STACK=$(awk '/__StackLimit =/{print $1; exit}' "$MAP")
echo "  __HeapLimit  = $HEAP"
echo "  __StackLimit = $STACK"
python3 -c "print(f'  Free RAM     = {int(\"$STACK\", 16) - int(\"$HEAP\", 16)} B')"

echo "Artifact sizes (DFU .bin ceiling = 121856 B):"
BIN_SIZE=$(stat -c '%s' "$BIN")
ZIP_SIZE=$(stat -c '%s' "$ZIP")
python3 -c "b=$BIN_SIZE; z=$ZIP_SIZE; print(f'  .bin = {b:,} B (headroom: {121856 - b:,} B)\n  .zip = {z:,} B')"
test "$BIN_SIZE" -lt 121856 && echo "OK: .bin under DFU ceiling" || echo "FAIL: .bin exceeds DFU ceiling"
```

Pass criteria:
- `__aeabi_d*` count is `0` (no accidental double-precision soft-float).
- Free RAM (`__StackLimit - __HeapLimit`) is positive and matches expectations (no unexpected regression).
- `.bin` size is strictly under `121,856 B`.
- `.zip` exists at `firmware/emotion/_build/IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip`.

### 4. Hardware Smoke Test (Recommended Before Tagging)

When hardware is available, run the `irt-release-smoke-test` skill (`.agents/skills/irt-release-smoke-test/SKILL.md`):

```bash
./cli/.venv/bin/python \
  .agents/skills/irt-release-smoke-test/scripts/smoke_test_roller.py \
  --flash "firmware/emotion/_build/IRT_V2_REV_A1_C_${UND}.zip" \
  --expect-fw "${VER}" \
  --test-dfu-trigger
```

Record the tested roller MAC and pass summary for `firmware/CHANGELOG.txt`.

### 5. Update `firmware/CHANGELOG.txt` & Commit

Add a new top section (newest first) in `firmware/CHANGELOG.txt` following the existing format:
- Version header: `Version <X.Y.Z>  (YYYY-MM-DD)  [<Short Title>]`
- Added / Changed / Fixed bullets
- `Verification & Artifacts`:
  - Release `.bin` size, delta vs previous release, `.zip` size, and headroom under `121,856 B`
  - Free RAM and delta vs previous release
  - `__aeabi_d*` symbols: `0`
  - Host tests: `<N>/<N>` CuTest passing; debug build clean (release restored)
  - Live hardware smoke test result (or explicitly note if skipped)

Commit the release changes (do not commit `_build/` or unrelated files) and push `master`:

```bash
git push origin master
```

### 6. Tag & Publish GitHub Release

Use bare semver tags (`<X.Y.Z>`, no `v` prefix) to match repository history:

```bash
git tag -a "$VER" -m "v${VER} — <Short Title>"
git push origin "$VER"

gh release create "$VER" \
  "firmware/emotion/_build/IRT_V2_REV_A1_C_${UND}.zip" \
  --title "v${VER} — <Short Title>" \
  --notes-file <(sed -n '<START>,<END>p' firmware/CHANGELOG.txt)
```

Replace `<START>,<END>` with the line range of the new version's section in `firmware/CHANGELOG.txt`. Verify the release URL and attached `.zip` asset:

```bash
gh release view "$VER" --json tagName,url,assets
```

### 7. Confirm PWA Sync & GitHub Pages Deployment

Publishing the GitHub Release automatically triggers `.github/workflows/sync-pages-on-release.yml`, which dispatches `.github/workflows/deploy-pages.yml` on `master`. That workflow runs `pwa/scripts/fetch-github-releases.mjs` to mirror `.zip` release assets into `pwa/public/firmware/` and deploys GitHub Pages.

Confirm both workflows run and succeed:

```bash
gh run list --limit 5
# Optional: watch the dispatched deploy-pages.yml run
gh run watch <RUN_ID>
```

If `sync-pages-on-release.yml` succeeded or was missed and the new `.zip` is still not live in the PWA, manually trigger `deploy-pages.yml`:

```bash
gh workflow run deploy-pages.yml --ref master
```

## Common Pitfalls

- **Leaving `_build/` on debug:** Always run `./docker-build.sh clean && ./docker-build.sh` after `./docker-build.sh debug`.
- **Stopping after CHANGELOG + local build:** A release is not complete until the tag is pushed, `gh release create` uploads the `.zip`, and `sync-pages-on-release.yml` → `deploy-pages.yml` succeeds.
- **Wrong tag prefix:** Use bare semver (`<X.Y.Z>`), not `v<X.Y.Z>`.
- **Missing `gh release` asset:** Without `IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip` attached, `fetch-github-releases.mjs` cannot mirror it into the PWA.
- **Hardcoding transient versions in docs/skills:** Keep OTA/CLI/smoke-test examples generic (`IRT_V2_REV_A1_C_<X>_<Y>_<Z>.zip`, `<X.Y.Z>`) instead of bumping them on every release.
- **Dirty working tree:** Double-check `git status -s` before committing so unrelated local edits are not bundled into the release commit.
