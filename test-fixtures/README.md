# test-fixtures/

Fixtures for Phase 6 acceptance and offline tests.

## In-repo (no Studio required)

| File | Role |
|---|---|
| `synthetic-pull-items.json` | Hand-authored `PullItem[]` matching `docs/naming-convention.md` (scripts, folders, meta leaf, escaped name, unrepresentable Terrain). Used by `extension/dev/mock-plugin.mjs` and as a reference shape for writer tests. |

```bash
# Offline unit tests
cd extension && npm test

# Mock plugin → real extension bridge (start Extension Host + FER: Init first)
cd extension && npm run mock-plugin -- --project my-game
```

## Not yet created (needs Studio)

| File | Role |
|---|---|
| `sample-place.rbxl` / `.rbxlx` | Real place for live plugin walk + Phase 0 comparison (`docs/phase0-comparison.md`). Build in Studio with the inventory listed in `docs/phase6-acceptance.md`. |

Do not commit huge binaries without need; prefer `.rbxlx` (XML) if size stays reasonable, or document a generator script here once one exists.
