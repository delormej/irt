# Phase 14 — Single-Source Documentation, PWA Deep-Linking & Mono-Repo CI

**Status:** 📝 Planned *(Mandatory follow-up extracted from Phase 7)*  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Components:** `docs/`, `scripts/`, `pwa/`, `cli/`, `.github/workflows/`, `README.md`

---

## Goal

Promote the remaining unimplemented optional items from [Phase 7](phase-7-cleanup-and-monorepo.md) into a single, mandatory phase so that:

1. Trainer settings documentation and locked physics parameters have a **single source of truth** under `docs/reference/` consumed directly by the PWA, generated into GitHub-readable Markdown, and cross-checked by tests.
2. Documentation (`README.md`, `plans/master_plan.md`, `docs/`) **links directly** to both the generated Markdown reference and the live interactive PWA views via URL hash deep links (`#settings`, `#model`).
3. Every pull request and push to `master` runs automated **mono-repo CI** across firmware, PWA, and CLI.

> **Not included here (already completed or tracked elsewhere):**
> - Scoped PWA `__APP_VERSION__` commit count (`git rev-list --count HEAD -- .`) — already implemented in [pwa/vite.config.ts](../../pwa/vite.config.ts).
> - Magnet Gap Offset (`gap_offset`) readback over FE-C Page `0xF5` — implemented in [Phase 8](phase-8-magnet-calibration-readback.md).

---

## Step 14.1 — Single-Source Settings Reference (`docs/reference/settings.json`)

Eliminate drift between the hardcoded `SETTINGS_REFERENCE` array in [pwa/src/components/SettingsReferenceCard.tsx](../../pwa/src/components/SettingsReferenceCard.tsx) and Markdown documentation:

- Create `docs/reference/settings.json` as the canonical schema for all trainer settings (migrating all existing entries from `SettingsReferenceCard.tsx`). Each entry carries structured fields matching both UI and Markdown needs:
  - `id`, `name`, `field_name` (firmware struct/symbol where applicable), `fec_page` / `whereFound`
  - `source` (`"calibration"` | `"manual"`), `sourceDetail`
  - `default`, `unit`, `range`, `defaultUnit` (formatted display summary for compact UI/table cells)
  - `description`, `when_to_adjust`
- Update `pwa/src/components/SettingsReferenceCard.tsx` to import `docs/reference/settings.json` natively via Vite (full TypeScript inference, zero new runtime dependencies; ensure `tsconfig.json` has `resolveJsonModule: true` and Vite/Vitest resolves the parent-directory import cleanly, or add a path alias in `pwa/vite.config.ts` if needed).
- Create `scripts/gen-docs.mjs` (zero external deps, plain Node ESM) to render `docs/reference/settings.json` into a clean GitHub-readable Markdown table at `docs/settings-reference.md`, including a header banner noting it is generated from `docs/reference/settings.json` and a link to the live interactive modal (`https://delormej.github.io/irt/#settings`).
- Support a `--check` flag (`node scripts/gen-docs.mjs --check`) that exits non-zero if `docs/settings-reference.md` is stale relative to `docs/reference/settings.json`.
- Add a lightweight schema/drift check in `cli/tests/` (or Vitest) verifying that required keys are present and key defaults/ranges match `irt_cli.protocol` and firmware expectations (e.g., `gap_offset` range & `-1` sentinel, `servo_offset`, `wheel_size_mm`, `min_adjust_speed_mps`).

## Step 14.2 — Shared Model Parameters (`docs/reference/model_params.json`)

Keep the locked eddy-current, inertia, and thermal constants synchronized between Python analysis (`cli/src/irt_cli/model/`) and the PWA Model Explorer (`pwa/src/model/magnetServoModel.ts`):

- Create `docs/reference/model_params.json` capturing the canonical deployed constants:
  - `K_drag`, `F_rr`, `M_eff` (`ROLLER_INERTIA_KG`), `v_pk0`, `MAG_LUT_A10` (33 points, `800..1600`, step `25`)
  - Thermal ODE constants (`C_drum`, `h0`, `h1`, `alpha_Al`)
  - Note: full calibration run diagnostics remain in [cli/src/irt_cli/model/fitted_params.json](../../cli/src/irt_cli/model/fitted_params.json); `docs/reference/model_params.json` stores only the clean, firmware-locked reference set.
- Update `pwa/src/model/magnetServoModel.ts` to import numeric constants and `MAG_LUT_A10` from `docs/reference/model_params.json` instead of duplicating literals.
- Add a unit test verifying `MAG_LUT_A10` length (33), monotonicity, and agreement between `docs/reference/model_params.json` and `cli/src/irt_cli/model/fitted_params.json` / firmware constants (where applicable).
- *(Optional stretch within this step)* Extract the 4-step Model Explorer explainer cards (`{ step, title, formula, explanation }`) into `docs/reference/model_steps.json` consumed by `ServoModelExplorerView.tsx` (keeping longer narrative/LaTeX prose in plain Markdown).

## Step 14.3 — PWA URL Hash Deep-Linking & Docs Links

Enable direct linking into the live interactive guides with zero duplicated prose:

- Update `pwa/src/App.tsx`:
  - Read `window.location.hash` on mount and subscribe to `hashchange`:
    - `#model` → switch `activeTab` to `'explorer'` (`ServoModelExplorerView`).
    - `#settings` → open `SettingsReferenceModal` (`setShowSettingsRef(true)`). *(Either hoist `<SettingsReferenceModal>` above the `activeTab` conditional or switch to the tab that currently hosts it so `#settings` works regardless of the active tab.)*
  - Optionally update/clear `window.location.hash` when switching tabs or closing the Settings Reference modal (`history.replaceState` to avoid polluting back history).
  - Add unit tests covering hash parsing / tab & modal state transitions if factored into a small helper.
- Update documentation links:
  - [README.md](../../README.md): link to `[Settings Reference](docs/settings-reference.md)` under **User Guides & Reference (`docs/`)** and direct deep links to `https://delormej.github.io/irt/#settings` and `https://delormej.github.io/irt/#model`.
  - [plans/master_plan.md](../master_plan.md): replace the backticked `pwa/src/components/SettingsReferenceCard.tsx` reference with links to `docs/settings-reference.md`, `docs/reference/settings.json`, `https://delormej.github.io/irt/#settings`, and `https://delormej.github.io/irt/#model`.
  - Ensure `docs/settings-reference.md` links back to `https://delormej.github.io/irt/#settings` and `docs/reference/settings.json`.

## Step 14.4 — Mono-Repo CI Workflow (`.github/workflows/ci.yml`)

Add automated verification on push and pull request without modifying release deployment workflows:

- Create `.github/workflows/ci.yml` with parallel jobs:
  - **firmware:** build/run host-side CuTest suites (`./firmware/docker-build.sh test`) — or run native `gcc` host tests directly for faster CI, plus optionally verify ARM release build/size.
  - **pwa:** `npm ci`, `npm test`, `npm run build` (`working-directory: pwa`, `cache-dependency-path: pwa/package-lock.json`).
  - **cli:** `uv sync --extra analysis && uv run pytest` (`working-directory: cli`).
  - **docs:** `node scripts/gen-docs.mjs --check` to catch unregenerated `docs/settings-reference.md`.
- Keep `.github/workflows/deploy-pages.yml` and `.github/workflows/sync-pages-on-release.yml` intact (or add a `gen-docs --check` gate in `deploy-pages.yml` if desired).

## Step 14.5 — Hardware Reference Photos Decision

The 10 full-resolution hardware photos (~20.5 MB) were moved to gitignored `data/photos/` during Phase 7:

- Audit which photos are actually referenced in committed docs/plans (e.g., `IMG_2015*.jpg` in [magnet-servo-model-explorer.md](../research/magnet-servo-model-explorer.md), `magnet-calibration-{1,2,3}.jpg` in [docs/mag-calibration-cad/README.md](../../docs/mag-calibration-cad/README.md)).
- Generate downscaled web-friendly copies (~1200 px max edge, ~150–250 KB each, ~2 MB total) under `docs/hardware-photos/` for any referenced photos, commit them, and update relative Markdown image/file links. Keep full-resolution originals in `data/photos/` (gitignored).

---

## Verification & Acceptance Criteria

- [ ] `docs/reference/settings.json` exists and is the sole source of entries in `SettingsReferenceCard.tsx` (zero hardcoded `SETTINGS_REFERENCE` array).
- [ ] `node scripts/gen-docs.mjs` generates `docs/settings-reference.md` and `node scripts/gen-docs.mjs --check` exits `0`.
- [ ] `docs/reference/model_params.json` exists and is imported by `pwa/src/model/magnetServoModel.ts`, with tests confirming alignment against `cli/src/irt_cli/model/` and firmware constants.
- [ ] Opening `/#model` activates the Model Explorer tab and opening `/#settings` opens the Settings Reference modal in `pwa/`.
- [ ] `README.md` and `plans/master_plan.md` link to `docs/settings-reference.md`, `https://delormej.github.io/irt/#settings`, and `https://delormej.github.io/irt/#model`.
- [ ] `cd pwa && npm test && npm run build` passes (including verifying Vite bundles the `../docs/reference/*.json` imports cleanly for GitHub Pages deployment from `pwa/`).
- [ ] `cd cli && uv run pytest` passes (including any JSON reference consistency test).
- [ ] `.github/workflows/ci.yml` runs firmware, PWA, CLI, and docs drift checks on push/PR.
- [ ] Referenced hardware photos have committed web-sized copies in `docs/hardware-photos/` with working links (or are explicitly documented as local-only if skipped).
