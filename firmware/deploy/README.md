# DFU Packager (`firmware/deploy/`)

Packages a compiled nRF51 application firmware binary (`.bin`) into a **Nordic Legacy DFU `.zip` archive** for over-the-air updates.

## Contents

- `deploy.py` — Takes a `<path_to_bin>` argument and creates a `.zip` next to it (replacing `.bin` with `.zip`) containing `application.bin`, `application.dat`, and `manifest.json`.
- `application.dat` — 20-byte DFU init packet (zeroed/wildcard metadata with trailing CRC).
- `manifest.json` — Nordic DFU manifest referencing `application.bin` and `application.dat`.

## Usage

Normally invoked automatically by `firmware/emotion/Makefile` during `make package` / `make deploy` (and `cd firmware && ./docker-build.sh`):

```bash
python3 firmware/deploy/deploy.py firmware/emotion/_build/<name>.bin
```

The resulting `.zip` is consumed by both `cli/` (`irt_cli.dfu`) and `pwa/` (`src/dfu/dfuPackage.ts`).

> **Note:** `deploy.py` only packages application firmware (not bootloader or SoftDevice `.dat` files). The commented-out `deploy` target in `firmware/bootloader/Makefile` still references it, but isn't used.
