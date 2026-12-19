# Phase 12 (Future) — Hosted Calibration Analysis API

**Status:** 💡 Idea (Future Consideration)  
**Master Plan:** [master_plan.md](../master_plan.md)  
**Target Components:** `cli/` (`irt-cli[analysis]` / `irt_cli.model`, migrated from `irt/python/model_v2/` in Phase 7), `pwa/`, Serverless Container (e.g., Google Cloud Run)

---

## Concept & Rationale

Keep the full `numpy`/`scipy` fitting pipeline (`irt_cli.model` — `analyze.py` and `analyze_coastdown.py`, packaged via `irt-cli[analysis]`) in Python rather than porting nonlinear optimization to TypeScript.

In a future phase, wrap `irt-cli[analysis]` as a lightweight REST API hosted on Cloud Run (or similar serverless container) so the PWA can upload Calibration Lab CSV/JSONL logs directly and display/apply fitted parameters with no local Python setup.

*(The lightweight 2-parameter linear coastdown math in `analyze_coastdown.py` remains an optional candidate for pure-TS in-browser execution.)*
