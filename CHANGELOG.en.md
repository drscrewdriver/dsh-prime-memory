## 0.39.0 (2027-01-02) — 0.4-only (official sessions; legacy L0 cleanup)

- **Official session fact source**: `OfficialFactSource` streams
  `sessionQuery.listSessions()` / `readSession()`; message IDs are
  `session:<sid>:<seq>`, with redaction at the exit. `rebuild.factSource`
  defaults to `official`; legacy `drsc` maps to `official`, and `local` is kept
  only for the frozen legacy L0. Missing official services abort rebuild without
  touching data.
- **DRSC removal**: deleted `src/clients/drsc*.ts` / `DrscFactSource`, the
  web-server origin helper and DRSC dependencies/pluginDependencies; runners and
  `conversation_search` use the official gateway. `engines.dsh` and peers are
  `>=0.4.0-rc.1 <0.5.0-0`.
- **Legacy L0 cleanup**: added `legacyL0Stats()` / `retireLegacyL0()` and RPCs
  `dsh-memory/legacy-l0-stats` / `legacy-l0-retire` (mutating RPC requires
  `memoryMutate`). Cleanup clears `l0_conversations`, `l0_fts` and `l0_vec` in
  one transaction then VACUUMs, leaving L1/L2/L3, vectors and graph untouched.
- **Client cleanup**: removed `DrscHealthBanner` and DRSC install/upgrade/disable
  guidance from `LlmNotice` and all ten locale dictionaries; added the legacy-L0
  maintenance card (dry-run → confirm modal).

## 0.37.0 (2026-12-25)

- **#5 In-process read-only facade (consumed by dsh-spirit 0.13.138):** with host authentication enabled, plugin HTTP requests to `/dsh-memory/rpc/*` receive 401 before reaching prime-memory's `apiFence`, so dsh-spirit skips owner-profile sync wholesale. Adds `PrimeReadFacade` and `primeReadFacade()` (`src/stats.ts`, re-exported from `src/index.ts`): a four-method whitelist — `graphPreview` / `graphSearch` / `graphNodeGet` / `embeddingStateGet` — all reusing the same `buildEndpointDeps` and `handleEndpoint` constructed inside `registerMemoryRpc` (HTTP dispatch and the facade share one deps shape), with no arbitrary invoke. The facade is published and cleaned up by an independent `ctx.effect` and does not depend on `webServer` existing or route registration succeeding; cleanup only clears its own instance, so an old instance cannot clear a newer one. Adds four cases in `tests/read-facade.test.ts`: undefined before registration; the four methods deep-equal `handleEndpoint` on the same stores (covering graph-disabled zero degradation and `mode:'full'`); undefined after dispose; still published without webServer or when registration throws; old cleanup does not clear a newer instance; only the four methods, no arbitrary invoke. BDD mirrors `bdd/src/stats.feature` and `bdd/src/index.feature` are refreshed; write endpoints, tool contracts, config surface and existing row shapes are unchanged.

## 0.36.7 (2026-12-23)

- **#94 DRSC empty-library guidance** (absorbs external PR #94, thanks @bellteresa409): the `DrscHealthBanner` `empty` state (non-schema-drift) now tells users to check that `dsh-reference-session-collector` is enabled before fully restarting DSH Desktop. When the collector is installed but not listed in `dsh.profile.bundles`, the old text sent users through restarts that could never produce a first sync; the new text reuses the existing ten-locale string from the `not-running` branch, with the BDD mirror synced.
- **#91 Remote embedding batch limits**: `RemoteEmbeddingService.embedBatch` now sends at most 32 inputs per request by default. When a provider rejects a batch as too large with HTTP 400 (e.g. Aliyun Bailian text-embedding-v3/v4 caps input at 10), it halves that request, retries, and remembers the smaller ceiling for later calls; other 400s (auth, model, etc.) still fail immediately. This fixes 16-item reindex batches all failing with 400, leaving vectors empty and periodic backfill never converging. Input order and the `written`/`failed`/`skipped` accounting are unchanged. Adds `tests/embedding-batch-limit.test.ts`.
- **#92 3D graph touch tap**: PR #90's touch panning calls `preventDefault` on `touchstart`, so the browser no longer synthesizes `mouseup`, while `touchend` only cleared state; tapping a node on a touchscreen did not open details. Mouse-up and touch-up now share an `activateHit` path (details + ego transition). A single-finger release within 4 px is recognized by `isTouchTap`, then `pickNearest` picks and activates the node; drags and pinch-zoom do not trigger it. Extends `tests/client-graph-touch.test.ts`.

## 0.36.6 (2026-12-19)

- **#70 Cross-volume archive moves** (absorbs external PR #70, thanks @raydoomed): `moveProjectionFiles` used `rename` alone to move projection files into the snapshot directory, but the snapshot directory lives under `dataDir` while projection files live in the user workspace — often on two different drives on Windows. A cross-volume `rename` raises `EXDEV`, the outer catch counted it as `failed` and warned "library deleted, files left in place", so archiving silently failed exactly where it matters most. It now falls back to `copyFile` + `unlink(source)` on `EXDEV`, still counting the file as `moved`; if `copyFile` itself fails, the possibly half-written target is removed before the error is rethrown to the outer catch. Every other errno (e.g. `EACCES`) behaves byte-for-byte as before: still `failed`, still warn-only, still no rollback of the deletion. New `tests/memory-md-archive-exdev.test.ts` pins the three cases — fallback succeeds, non-EXDEV still fails with the source untouched, and a failed copy cleans up the partial target; commenting out the fallback turns the first case red, restoring it makes all 11 pass. Compatibility: archive directory layout, `manifest.json` / `retired.md` formats, `engines.dsh`, tool contracts and the export surface are unchanged.

## 0.36.5 (2026-12-19)

- **#75 Touch gestures on graph views**: the 3D graph now supports one-finger touch panning (`touchstart`/`touchmove` registered with `passive:false`; a single finger calls `preventDefault()` and pans the camera via `touchPanDelta`, two fingers are left to the browser for zooming; `touchend`/`touchcancel`/leaving the canvas clears state and listeners are removed in pairs). The 2D graph's `zoom-canvas` now declares `trigger: ['pinch', 'wheel']`, enabling pinch zoom. Hints in 3D/2D mention touch gestures, with translations in all nine dictionaries.

## 0.36.4 (2026-12-19)

- **#83 Captured turns in the session pill**: the pill's session info no longer shows the retired L0 "session messages" count that is always 0 after L0 writes stopped. It now shows "Captured turns" from the local, zero-I/O `l0_watermark.max_turn` (the session-stats response gains `capturedTurns`; `l0Count` stays for compatibility), with translations added for all nine dictionaries.

## 0.36.3 (2026-12-19)

- **#81 Graph pump fairness and wake-up**: after a live task, a queued graph task runs next (bounded wait of one live pipeline). The startup, hot-enable and 30-minute periodic triggers now enqueue the graph pump even when `queueMissing()` enqueues nothing; when a claim finds no eligible job but failed jobs are still in backoff, a timer wakes the pump at `nextWakeAt()`, and `stop()` clears that timer.

## 0.36.2 (2026-12-19)

- **#80 Graph vector dimension rebuild**: when the embedding model or dimension changes, `graph_node_vec` / `graph_concept_vec` are rebuilt at the configured dimension (init compares the physical `float[N]`, and the live `swapProvider` resets both tables). Existing active/disputed nodes and concepts have their vectors backfilled on reindex and on the periodic coverage-gap pass, fixing dimension mismatch errors after switching models.

## 0.36.1 (2026-12-19)

- **#78 Graph/L2 session ownership**: graph projection jobs now capture the real session id at enqueue time, with an automatic `session_id` column migration for existing databases. Graph and L2 LLM calls always send an ownership header, preferring the real id and falling back to `dsh-memory-distill`, fixing gateway `400 MissingSessionID` failures.

## 0.36.0 (2026-12-19)

- **Complete ten-language UI**: six new full dictionaries (`de` / `es` / `fr` / `it` / `ja` / `ko`, 1483 keys each) join `en` / `ru` / `pt` and the runtime Chinese identity map to cover ten panel locales; registration, merge, audit and dictionary guards now span nine dictionaries. Japanese uses kanji normally, so the residual-Han guard covers the other eight locales and uses sampled "translation ≠ source" assertions for `ja`. The host language pack must register a locale before it appears in the picker.

## 0.35.2 (2026-12-19)

- **#85 vector index false alarm**: vector index state no longer uses `embedded=-1` to mean both "sqlite-vec unavailable / store degraded" and "runtime not ready / vector tables not built". `MemoryDb.vectorCapability()` adds read-only capability fields `vecLoaded` / `vecTablesReady` / `degraded`, and `embedding-state-get`'s `vectors` now carries them fresh on every snapshot. The panel adds a five-state `vectorIndexState` (`ok` / `installing` / `pending` / `unavailable` / `legacy`): during runtime installation it shows the installing state and "the vector index will be built and memories re-embedded automatically when it finishes" instead of the sqlite-vec error; when loaded but tables are not ready it shows "vector index not built yet"; only a real `degraded` store or sqlite-vec load failure shows the original error. Old hosts without the new fields fall back to `embedded>=0`; `embedded=-1` remains for compatibility.

## 0.35.1 (2026-12-19)

- **#77 sub-path RPC 404**: the client `makeRpc` no longer calls the site-root absolute `/dsh-memory/rpc/<method>`. It resolves endpoints against `document.baseURI` (trailing-slash directories, the directory of `index.html`, and dot-less directories without a trailing slash; falls back to the root-relative path without `document`). Root deployments are unchanged; sub-path deployments such as `/app/Harness/dsh/` now call under the same prefix.

## 0.35.0 (2026-12-19)

- **#76 Output language**: new `language.output` (default `auto`) makes L1 extraction/dedup, L2 scenes, L3 persona and graph free text share one target language. `auto` follows the user's main language (code/commands/paths/identifiers stripped; per-session voting at ≥0.6; sticky so weak signals do not flip it; fallback to Chinese), or lock one of ten languages explicitly. Existing memories are not migrated automatically.
- **#76 Existing-memory language re-distillation (second slice)**: new `memory_redistill_language` tool (`mutate` group). Default is a read-only preview for `{target}` returning `total` and `byLang` (current effective language stamps; missing = `zh`). Only `confirm:true` starts the single-flight background job (writes require `memoryMutate`), bounded by `backfill.maxRecords` / `timeBudgetMs`; poll `{status:true}` for `phase/done/total/detail` and abort with `{cancel:true}`. It changes natural language only: facts, code, identifiers, paths and numbers must pass a fidelity gate, successful writes re-embed/re-index and stamp `dsh_output_lang=target`, failures keep the original. Committed records dirty their family's L2/L3; the regular pipeline refreshes them in the target language on the next turn even without new messages. Upgrading never rewrites existing memories automatically.

## 0.31.5 (unreleased)

**Fixes #65: when `apply()` failed mid-way, every resource created before the failure leaked — the background Worker thread, the local embedding manager, the model download queue, external drivers, the graph-warmup/wake timers and the `memory.db` connection. The lazy read-only connection inside the `commands` sub-fiber was never closed either.**

- **Root cause**: teardown was registered only by the single `ctx.effect` at the **end** of `apply()`. But the failure window starts much earlier — a dozen `await`s (`roomRegistry.init()`, `memorySources.init()`, `skillStore.init()`, `recallUsage.init()`, …) plus tool registration. When one of them rejects, that trailing effect was never registered, so cordis rollback cannot reach it either: the Worker thread is never terminated, embedding subprocess/remote connections and drivers stay open, timers become orphan callbacks, and the `memory.db` handle leaks (on Windows it also keeps the `-wal` file locked). On the host this shows up as `ECONNRESET` / `EPIPE` at the connection layer and as "the process still hangs after restart".
- **Fix**: new `src/shutdown.ts` (`TeardownChain` + `ShutdownSeq`). Teardown is registered **at each resource's creation point**, and the order comes from an explicit `seq` — not from registration order and not from cordis' LIFO. A **first-registered** bail-out `ctx.effect` sits at the top of `apply()`: cordis rolls effects back in reverse registration order, so the earliest one runs last — tool seals and timers go first, the resources are torn down after. The failure path and the normal shutdown path share the same code.
- **Order** (`ShutdownSeq`): `timers → stopRunner → embed → flushCapture → downloader → backend → ext → closeDb → trace`. `backend < closeDb` is a hard constraint (the Worker holds its own connection; without `terminate` the host cannot shut the process down). `flushCapture` now runs before `backend`, which also removes the previous race of `void backend.dispose()` followed by `await flushL0()`.
- **Idempotency**: `drain()` memoizes a single promise, so the failure path and the normal path can each call it and the disposers still run once. Idempotency is **not** delegated to `db.close()` — it only wraps the inner `close()` in a try, while `l0Watermark.close()` / `extSync.close()` are bare, so a second close throws.
- **Side-effect fix**: the `disposed` flag is now set by the bail-out effect. Previously it was only set by the trailing effect, i.e. it stayed `false` on the failure path and fire-and-forget closures kept touching released resources.
- **`commands` read-only connection**: the `inject('commands')` callback now registers `scope.effect` to close the lazily opened read-only `DatabaseSync` and null the reference (second part of #65).
- **Trace write chain**: with `trace.enabled`, "drop the singleton → `TraceStore.flush()` pending writes" is registered at the tail of the chain, so shutdown no longer loses the last trace lines.
- **Tests**: new `tests/shutdown-chain.test.ts` (chain semantics: seq ordering, idempotency, a throwing item does not stop later items, async disposers are awaited in order) and `tests/apply-teardown.test.ts` (a real cordis `Context` proves the two premises "apply rejection rolls back registered effects" and "rollback runs in reverse registration order"; shutdown-order regression; a source-level registration invariant over `src/index.ts` — each creation point must have a matching `teardowns.add` within 20 lines). Red/green self-proof: commenting out `sort` → 1 red; commenting out the `extAssembly` registration → 1 red; setting `backend`'s seq to 55 → 2 red.
- **Compatibility**: the `engines.dsh` range is unchanged; the `apply` signature, tool contracts, config keys and defaults are unchanged; normal shutdown only becomes more thorough and explicitly ordered.

## 0.32.0 (2026-12-12)

**Fixes #71 (final): the `conversation_search` kind filter is now pushed down before the collector's `LIMIT`. The 0.31.6 oversampling only mitigated the bug — `git` / `npm` / `pnpm-lock.yaml` still had zero message hits in the top 100.**

- **collector 0.2.13**: the flat arm's `search()` takes an optional `kinds`. It defaults to **no filtering** (the flat arm is shared with CCI; changing the default is a regression); when supplied, `AND s.kind IN (?,...)` is inserted after `WHERE ... MATCH ?` and before `ORDER BY rank LIMIT ?` — filter first, truncate second. The route parses `kinds` exactly like the grouped arm (comma split / trim / drop empties).
- **prime-memory**: `DrscClient.search(query, limit, kinds?)` omits `&kinds=` when absent, so the verbatim URL assertions are unchanged; `drsc-inproc`'s `op=search` branch parses and forwards `kinds` (empty means the key is absent); `conversation_search` passes `MESSAGE_KINDS = ['user/message','assistant/message']`.
- **Old-collector fallback**: 0.31.6's oversampling and two-outcome notice are kept. An older collector ignores the unknown `kinds` parameter and degrades to the 0.31.6 behaviour (never silently empty).
- **Measured on the real DB** (331k segments, `limit=5`): all five queries were BROKEN before the pushdown and **broken=0 / ok=5** after it.
- **Assertions**: collector `tests/surface.spec.ts` (kinds keeps only message segments; omitting it is byte-identical to before) and `tests/route.spec.ts`; prime-memory `tests/drsc-client.test.ts`, `tests/drsc-inproc.test.ts` and `tests/tools.test.ts`.
- **Red/green self-proof**: removing `${kindsClause}` from the SQL turns 2 collector cases red (2 failed / 50 passed); restoring it gives 52 passed.
- **Dependency floor**: `dsh-reference-session-collector` `>=0.2.5 <0.3.0` → `>=0.2.13 <0.3.0`.
- **Compatibility**: the `engines.dsh` range, the tool parameters, `output.schema`, the `limit` clamp and `redact=1` are unchanged.

## 0.31.6 (2026-12-12)

**Fixes #71: `conversation_search` truncated before filtering, so common technical-term queries silently returned nothing. Now it oversamples and distinguishes two different empty outcomes.**

- **Root cause**: the collector's flat arm already truncates in SQL (`ORDER BY rank LIMIT ?`), and the BM25 top-N is usually saturated by `tool/call` / `tool/result`; prime-memory then filters by role, leaving nothing. Measured against the real projection DB (331k segments): at `limit=5` all five of `pnpm-lock.yaml` / `git` / `npm` / `better-sqlite3 gyp ERR` / `projection.db WAL` were BROKEN (12–14,559 message-level hits, 0 returned).
- **Oversampling**: `drsc.search(query, Math.min(limit * 5, 100))`; 100 is the collector's hard clamp. Measured: `better-sqlite3 gyp ERR` and `projection.db WAL` recover, while `git` / `npm` / `pnpm-lock.yaml` still have zero message hits in the top 100 — oversampling only mitigates; the full fix is the collector kinds pushdown in 0.32.0.
- **Two-outcome empty result**: `hits.length === 0` adds no notice and keeps the existing `(没有找到相关对话)`; when hits exist but all were filtered out, a notice reports "N hits, but the candidate window is all tool segments". The wording says *candidate window*, not "all", because `hits` is a truncated top-N.
- **No contract change**: `parameters`, `output.schema`, the `limit` 1..20 clamp and `redact=1` are untouched; `DrscClient.search` keeps its signature and URL, so the verbatim URL assertions in `tests/drsc-client.test.ts` are unchanged.
- **Assertions** (3 new cases in `tests/tools.test.ts`): oversampling (`limit=3` requests `limit=15`, keeps 3); filtered-out hits (`items: []` plus a notice); genuine no-match (`notice === undefined`).
- **Red/green self-proof**: reverting the oversampling turns 1 case red (1 failed / 21 passed); removing the notice branch turns 1 case red; both green again afterwards (22 passed).

## 0.31.2 (2026-12-06)

**Fixes #63: two tool receipts were rejected wholesale because their declared output schema disagreed with the values actually returned — `memory_room_admin` declared no keys for its merge/rename branches, and `memory_ruminate` returned `undefined` timestamps (not lossless JSON). The guard now covers both drift classes.**

- **Root cause 1 (undeclared keys)**: `memory_room_admin`'s `output.schema.properties` declared only `notice/rooms/slug/created` with `additionalProperties: false`, while the dryRun preview branch returns `affected` and the real merge/rename run returns `applied` and `id` → the host rejected the receipt with `is not a declared property`, **after the write had already landed**. The three keys are now declared, and **`required` is deliberately omitted** (each action returns its own key set; adding `required` would immediately make the other branch fail as "missing required property").
- **Root cause 2 (non-lossless JSON)**: `startedAt`/`finishedAt`/`error` were declared as `{ type: 'string' }`, but the four early-return/failure paths of `run` and the "not started" state of `status` returned `undefined` → the host rejected the receipt with `value is not lossless JSON`. The returns now use `null` (matching the `number | null` contract in `pipeline/ruminate.ts`) and the declarations use `oneOf: [{ type: 'string' }, { type: 'null' }]` (`type: ['string','null']` is rejected by the schema subset: a node may carry a single scalar `type` or `oneOf`).
- **Guard extension** (`tests/tool-output-view-sync.test.ts`): the previous guard only caught undeclared keys (#23), which is exactly the gap #63's second root cause slipped through. A recursive `collectUndefinedPaths` predicate now asserts **both** "every key is declared" and "no `undefined` value" for every read-only tool. `setup()` injects minimal `roomRegistry` and `RuminateController` fakes so that `room_admin`'s `list`/`merge(dryRun)` and `ruminate`'s five `run` paths plus both `status` states are covered (without the fakes, `list` takes the `!roomRegistry` early return and `status` the `!ruminate` early return — both return only a `notice`, so the real key sets are never exercised).
- **Red/green self-proof**: removing the three `room_admin` keys turns 1 `merge` case red; restoring `startedAt: undefined` in `status` turns 1 case red; restoring `undefined` in the four `run` early returns turns 4 cases red; all green again after reverting the reverts.
- **Tests**: `npm run typecheck` clean across all three configs; `npx vitest run` — 256 files passed / 1 skipped, 2695 tests passed / 2 skipped, 0 failures; the guard file itself runs 20 cases.
- **Compatibility**: the `engines.dsh` range is unchanged; tool argument semantics and returned key sets are unchanged (declarations were completed and `undefined` became `null`), so consumers need no changes.

## 0.31.0 (2026-12-05)

**Fixes #62: the semantic-search remote connection is now genuinely configurable (no restart needed); adds asymmetric-retrieval `input_type`.**

- **Root cause**: `EmbeddingManagerDeps.getEff` had been declared since inception but never assigned (`grep getEff src/` only hits the declaration and the `eff()` fallback), so `eff()` always returned the static `deps.cfg`, and `resolveInitialEmbedding(config, …)` consumed the static config too — even though `embedOverride` in `pipeline/runner.ts` already implemented the full runtime override. Consequence: values written from the settings page landed in live settings and the config file but were never read back, so “Remote” stayed disabled, inputs were overwritten with empty values by the 5 s poll, and after a restart the log still said `embedding disabled, searching by keyword`.
- **Wiring**: `src/index.ts` now passes `getEff: () => effectiveCfg(config, live)` into `EmbeddingManager` and calls `resolveInitialEmbedding(effectiveCfg(config, live), …)`. A settings write becomes the effective value inside the same process (visible through `embedding-state-get`) with no restart. The `remoteCeiling` predicate is untouched (`enabled && baseUrl && model && dimensions > 0`, key optional).
- **Static stays static**: `embedding.allowLocalModels` (deployment ceiling), `maxInputChars`/`maxInputTokens`/`respawnOnCrash` (local inference params) still read `deps.cfg` — they are outside this coverage.
- **input_type (new capability)**: `embedding.inputType: '' | 'query' | 'document'` (default `''` = the field is **not sent**, keeping existing request bodies byte-identical). Full chain: config schema (`Schema.union`) → new live key `embedRemoteInputType` (ALWAYS_ON default + `sanitizeSettings` whitelist) → contract live view and `SettingsSetRequest` → `settings-set` whitelist gate (invalid values throw) → `effectiveCfg` injection (configuring only input_type still counts as an override) → conditional `input_type` expansion in `RemoteEmbeddingService` → value passed through the remote branch of `applyChain`. It deliberately does **not** enter `EmbeddingProviderInfo`: that structure feeds `swapProvider` comparison, and putting it there would make “change input_type only” wipe and rebuild the vector table.
- **Panel**: a tri-state `input_type` dropdown in the remote section (Follow (do not send) / query / document, committed on select); when the remote configuration is incomplete (`ceilings.remote=false` and remote not selected) the area under the option now **lists each missing field** (endpoint URL / model name / dimensions) — turning “a grey option” into actionable information — plus a hint that endpoint/model changes require re-selecting “Remote” and that rebuilding the index is recommended after changing input_type. Copy registered in keys.json + en/ru/pt (also closing historic gaps the extractor surfaced, so dictionaries and the extraction set are fully aligned again).
- **Not done (YAGNI)**: no automatic reconnect/re-embed (batch embedding cost on large libraries — separate milestone); no remote connectivity test button.
- **Tests**: `embedding-subsystem.test.ts` gains getEff-effective-value and incomplete-config cases (the existing `remote ceiling requires baseUrl+model+dims+enabled (key optional)` assertion unchanged); new `tests/embedding-input-type.test.ts` pins request bodies with/without `input_type` and providerInfo zero-drift; `pipeline.test.ts` covers “input_type alone enables the remote override”; `rpc.test.ts` covers rejecting/reading back `embedRemoteInputType`; `contract-keys.test.ts` live key registry 30 → 31 with a two-sided guard.
- **Compatibility**: `engines.dsh` range unchanged; `EmbeddingStateView.remote` gains an `inputType` field (backward-compatible shape addition); older deployment YAML without `embedding.inputType` resolves to the schema default `''` = byte-identical behaviour.

## 0.30.2 (2026-12-05)

**Fixes #61: a dedupe merge product no longer inherits an `ext_key` that is still occupied — removing the `UNIQUE constraint failed: l1_records.ext_key` whole-batch rollback that silently dropped merge results.**

- **Root cause**: the merge branch in `src/pipeline/l1.ts` inherited the target's `extKey` unconditionally (P0-c) while the write order is **`appendNew(merged)` first, `retire(target)` after**; `retire` is a soft delete — the main-table row and its `ext_key` both stay in the table, and the partial unique index `l1_records_ext_key_uidx` applies to retired rows too, so inserting the same key always collides and the whole transaction rolls back (90 collisions on real machines, `still failing 2/12 after per-row fallback`).
- **Fix (occupied ⇒ do not inherit)**: `candidateExtKey` → `store.findIdByExtKey()` to look up the owner → inherit only when nothing holds it. Same policy as this repo's existing `src/tools/index.ts` decision that “`extKey` does not travel along the lineage”: the anchor stays on the original record, the idempotency pre-check does not filter retired rows, so re-importing the same (source, stable identity) is still blocked and the “empty ext_key = no anchor anywhere” problem P0-c addressed does not return.
- **Observability**: the `extKey` slot of the `[memory] merge propagates identity(...)` log became tri-state — `(none)` / the inherited value / `(occupied by <id>, not inherited)`; it can no longer claim to have inherited an anchor it did not inherit, and no new silent path was added.
- **Zero-touch surface**: `retireL1Batch`, the DDL/index definitions (`git diff src/store/sqlite.ts` is empty) and the `appendNew` write order are unchanged; the `name` column keeps using `assignMissingNames`' `foreignName` rename branch — this round only adds regression guards.
- **Tests**: four new real-database cases in `tests/l1-merge-inherit.test.ts` (do not inherit an occupied anchor / `findIdByExtKey` still hits the target after merge / name collision renames and keeps both rows / reverse pin that a raw same-key write must collide), plus one source-level property assertion pinning the “inheritance must go through the occupancy check” rule; `l1-name-column`/`l1-retire`/`l1-supersede-path`/`intra-dedupe` show zero regression.
- **Compatibility**: `engines.dsh` range unchanged; record shape, JSONL source of truth and retire/restore semantics stay byte-identical (only the merge product may omit `extKey` — a value it should never have carried).

## 0.30.1 (2026-12-05)

**2D star-map performance optimization (four "constellation-ization" measures + full-view down-sampling): default view falls to ego by graph size, force layout goes offline / freezes geometry, large graphs drop rendering extras, large graphs drop force-drag — eliminating the per-tick repaint that caused jank and CPU fan spin-up; when the full block hits its cap it is now sampled down to ~500 representative nodes, removing the first-frame synchronous force freeze.**

- **Root cause**: the old `GraphCanvas` `layout.animation:true` made d3-force repaint the whole canvas on every tick (≤1500 nodes × ≤3000 edges × per-edge arrow polygons × causal-edge `fillText`), all on the main thread; `drag-element-force` re-heating the whole simulation on every drag was a hidden amplifier.
- **1 — Offline force (`GraphCanvas.tsx`)**: `animation:false` runs 300 iterations synchronously and draws a single frame; geometry is frozen. Convergence params (alphaMin/alphaDecay/velocityDecay) retained for final layout quality. Any motion should be re-added via CSS-transform compositing, no longer coupled to physics (the old "constant drift" lesson).
- **3 — Default ego (`GraphTab.tsx` + `graph-canvas-data.ts:defaultViewFor`)**: when nodes ≥ 400 the tab first lands on the ego neighborhood (seed = top of the server seed board); full graph becomes an explicit switch. A `userViewTouched` ref prevents a refresh from yanking the user back to ego after they manually switched. Seed chip row is now visible in both full/ego (with default ego it is the only entity-selection entry).
- **4 — Rendering subtraction (`edgeLabelMode`/`showArrows`)**: edges ≤ 220 label all, ≤ 1000 label causal only, > 1000 label none; nodes > 400 drop arrows (and omit the endArrow* sub-properties). Eliminates large-graph per-frame `fillText` and arrow polygons.
- **5 — Interaction triage (`allowForceDrag`)**: nodes > 400 use plain `drag-element` (movable, not persistent), so a single drag no longer restarts the whole simulation; ≤ 400 keeps `drag-element-force` pinning. Full-graph hint text is emitted conditionally by `allowForceDrag` so pin/simplified-draw wording matches actual capability.
- **Single-source thresholds**: `DEFAULT_EGO_NODE_THRESHOLD/EDGE_LABEL_MAX/GRAPH_STYLED_EDGE_MAX/ARROW_NODE_MAX/FORCE_DRAG_NODE_MAX` plus the 4 predicate functions all live in the `graph-canvas-data.ts` pure layer; render/panel layers only consume. The old local `LABEL_ALL_EDGES_MAX` constant is removed.
- **Compatibility**: `engines.dsh` range unchanged; `GraphPreviewResponse.full` shape and `truncated` semantics untouched (only the server-side default caps and the sampling rule changed — see below); the `graph.destroy()` unload red line not crossed.
- **i18n**: full-graph hint split; 4 new inline `tr()` keys registered into keys.json + en/ru/pt; `locale-guard`/`i18n-dict` pass.
- **Tests**: new `tests/client-graph-perf-pure.test.ts` (threshold boundary / equality-direction cases); `graph-canvas-data`/`graph-ego-subgraph`/`graph-seed-layout`/`graph-preview`/`graph-budget` zero regression.
- **Gates**: typecheck 3 configs 0 errors; eslint 0; full vitest green (8 flaky files green in isolation); client bundle gzip +1086B (≤600KB).

### Follow-up: full-view sampling down to a representative set (folded into the same release after field testing at 1554 nodes still showed a long entry freeze)

The previous `animation:false` only spread the load out; it did not remove the one-shot first-frame freeze from 300 synchronous force iterations, nor the 1500-element repaint base. This batch reduces the scale itself:

- **Two cap regimes (`src/graph/types.ts`)**: new `GRAPH_PREVIEW_2D_NODES=500` / `GRAPH_PREVIEW_2D_EDGES=1200` for the force view ("animatable size", same order as `EGO_SUBGRAPH_CAP`); `GRAPH_PREVIEW_FULL_NODES/EDGES` **stay at 1500/3000** for static-render consumers (3D memory sea, memory-library view) — those are hand-written Canvas2D projection with no first-frame freeze, benchmarked at 1500 points / 60 fps.
- **Caps travel in the request (`src/contract.ts` + `src/stats.ts`)**: `GraphPreviewRequest` gains optional `fullNodeCap`/`fullEdgeCap` (**response shape unchanged, zero drift**), clamped server-side to `[1, static cap]` so a client can never inflate it; `buildPreview` takes a trailing `fullCaps`. The 2D tab sends 500/1200, the 3D view sends nothing and keeps 1500/3000; old clients degrade to previous behaviour naturally.
- **Representative sampling (`src/graph/preview.ts:buildFullView`)**: truncation changes from "first N rows" to importance Top-K — `rankByImportance()` is now the **single source** shared with the seed board (`score = degree + causal × WEIGHT`, tie-chain `score↓→causal↓→sources↓→updatedAt↓→id↑`), so stale leaves are no longer what gets drawn. Selected nodes are then **restored to the original row order** before shipping (client seed-layout coordinates depend on input order: sampling decides *who*, not *where*); no Math.random/Date.now — identical input yields bit-identical output.
- **Node label LOD (`graph-canvas-data.ts:shouldLabelNode` + `GraphCanvas.tsx`)**: in full view only nodes with degree ≥ `FULL_LABEL_MIN_DEGREE`(6) get a name (`isEgo` derived from `fit==='view'`, no new prop); ego view keeps all labels. Hover popover still shows full names, while per-frame `fillText` drops by an order of magnitude.
- **Wording**: truncation hint changes from "only the first N nodes drawn" to "sampled to N core entities (search or click a star point for neighborhood detail)" so under-drawing is not read as a bug; new keys registered in keys.json + en/ru/pt.
- **Relation to the memory-library quota**: `select.ts` deliberately keeps its skeleton/fresh/tail three-layer quota (the library view must always show what you just recorded), which is intentionally *not* the pure Top-K used by the 2D sample — the file header now states that only shape and order are aligned, not the selection rule.
- **Tests**: `graph-preview.test.ts` gains representativeness / order-restoration / determinism / causal-weighting-shares-the-seed-source / cap-regimes / default-still-1500 cases; `graph-canvas-data.test.ts` gains 4 `shouldLabelNode` boundary cases; `rpc.test.ts` gains an endpoint cap-clamping case (default ships all, caps honored, 1e9 never inflates, 0/negative clamp to 1, non-numeric ignored).
- **Gates**: full vitest green (3 known flaky files green when isolated: 27 cases); typecheck 3 configs 0 errors; eslint 0; bundle raw +988B / gzip +465B; the four earlier measures verified intact.

## 0.30.0 (2026-12-04)

**Workspace identity layering (#52): the main checkout of a git repository and all of its worktrees now share work memory; different repositories stay invisible to each other; default behaviour is byte-identical to 0.29.13.**

- **New config axis** `workspaceIdentity: 'cwd' | 'git-common'` (default `'cwd'` = zero drift). Schema uses `Schema.string()` with consumer-side `normWorkspaceIdentity` (schemastery unions throw on invalid values; ADR-0008 rule 4, same precedent as `scope`).
- **Resolver kernel** (`src/repo-identity.ts`): pure synchronous file reads — `.git` directory → itself; `.git` file → `gitdir:` pointer → `commondir` (layout fallback when absent). Submodules do **not** merge into the parent repo; every failure falls back to the cwd key. No subprocess, never throws, ≤256-entry LRU per cwd; fallback counters surface in the stats panel instead of scattered logs.
- **Layered identity (L1/L2/L3)**: current directory (`workingDirectory.get(session)` first, `header.cwd` fallback — and a session with no `header.cwd` is treated as "no directory = no isolation", never bucketed into the host's `defaultDirectory` launch dir); repository identity = git main root as the work-memory grouping key; branch/worktree as a soft label only.
- **Legacy data, not silently split**: read-side dual keys (search / dedup candidates / browse all match "new key + same-repo legacy cwd keys"), so pre-migration records stay recallable; plus a new `memory_migrate_workspace_identity` tool (mutate group) — dry-run by default (old→new→count mapping + `PRAGMA user_version` snapshot), `apply="true"` gated behind `memoryMutate`, per-row `metadata_json.migrated_from` trail, transactional rollback, `updated_time` deliberately untouched.
- **Host compatibility**: unchanged `engines.dsh` range; the `workingDirectory` service (only since 0.2.1-alpha.2) is always read via `ctx.get()` with a `typeof === 'function'` probe — never injected, so 0.1.x hosts load the plugin as before.
- **Gates**: typecheck (3 configs) clean; lint 0 new errors; full `vitest run` green; `npm pack` artifacts source-consistent (V6a).

## 0.29.12 (2026-12-03)

**Settings first screen: the "memory distillation uses LLM" card becomes three paged cards — page 3 is neutral, and it lists the plugins that actually connect to this one. It only disappears on "Got it".**

- **Why**: the old card was one permanent red block mixing three different kinds of information (cost facts, local-endpoint advice, host-channel warning). The red edge painted a recommendation as a fault, so nothing read as the one real warning.
- **Three pages (`client/src/LlmNotice.tsx`)**: (1) cost facts, (2) local endpoint advice, (3) connectable plugins. Footer prev/next plus page dots; the page number is shown truthfully (`step n / 3`).
- **Four-value verdict tiers mapped to color**: the red edge is now reserved for the cost and endpoint pages (they really do affect wallet/privacy); the third page is a nice-to-have recommendation and uses a neutral token (`--dsh-mem-text-3`). No evidence, no alarm — and a recommendation should never impersonate one.
- **Single dismissal condition**: only "Got it" hides it, persisted at `dsh.llm-notice.prime-memory.hidden.v1`. No auto-collapse, no timed fade. "Re-open the guide" in `panel.tsx` calls `resetLlmNotice()` and remounts the card via `key`, so the first screen and the guide come back together.
- **Connectable plugins (display + copy only, never installs)**: lists the three packages that have a real interface today — `dsh-reference-session-collector` (an actual npm dependency; missing it makes distillation/recall silently empty), `dsh-brief-sidebar` (consumes this package's `projection/{recall,slots}`), `dsh-spirit` (read-only consumer of its persona vocabulary). Each row shows the package name, a copy button, and points at the DRSC banner instructions.
- **Why it does not install them**: the desktop profile is owned exclusively by the Electron app, and a plugin rewriting that `package.json` (concurrent writes / BOM) has caused incidents before. So the UI stays at copy, and the install action stays with the user.
- **i18n**: 11 new keys merged into en/ru/pt plus `keys.json` (original codepoint order preserved); `tests/i18n.test.ts` green at 1456 keys with no missing entries.
- **Gates**: `npm run typecheck` clean; `npm run lint` 0 errors; `npx vitest run` green; `npm run build` output `dist/client.js` hashes identically to the copy installed into the profile (V6a).

- **Session exclusion gate (persistent excluded mode)**: a fourth persistent session mode joins on / off / bypass. Once marked, every memory path for that session is short-circuited — capture, runner distillation, rebuild, ruminate, and stats — along with panel-side class counts. A full bypass, not a partial reduction.
- **Persistence and compatibility**: ModeEntry.excluded is stored with the session-mode JSON; readers degrade defensively on old data and test doubles (missing field means not excluded), and version-file compat reads do not fall back to read-only because of the new field.
- **Three-state panel**: MemoryModePill / WingWheel now offers Enable / Off / Exclude; the exclude state commits through setExcluded and is never overwritten by setRecall / setOff.
- **i18n**: exclude-state copy keys merged into en / ru / pt and keys.json.
- **Gates**: typecheck clean, vitest green (2606), isExcluded present in dist (V6a).

# Changelog (English)

- [中文更新日志](./CHANGELOG.md)
- [English Changelog](./CHANGELOG.en.md)
- [日本語 changelog](./CHANGELOG.ja.md)
- [한국어 changelog](./CHANGELOG.ko.md)
- [Changelog em português](./CHANGELOG.pt.md)

This file covers the **0.12.0** release notes and the current **unreleased** changes in English. For the full history, see [CHANGELOG.md](./CHANGELOG.md) (Chinese).

## 0.26.72

- **Register the pt dictionary — fixing the silent fallback where 1,412 maintained Portuguese translations never reached pt users (BUG-2).** `client/src/locales/pt.ts` has been maintained by the merge pipeline and guard tests since 0.26.65 (full coverage / no extra entries / placeholder parity / no CJK — all green), yet `i18n.ts`'s `adopt()` only registered `{en, ru}` — the dictionary file existing is not the same as being registered, and esbuild tree-shook the unreferenced pt.ts out of the bundle, so pt users silently fell back to English via the host's fallback chain. Fix: import pt and pass `{en, ru, pt}` to `registerDictionaries`; new behavioral guard drives `installLocale` through a fake locale service (after `vi.resetModules()`) and asserts all four languages register with real pt translations; smoke now requires the pt-only fragment `repositório de sessões de referência` in dist/client.js (absent before the fix — tree-shaken). Gates: typecheck clean; vitest 239 files green (2472 passed / 1 skipped); build + dist smoke pass.

## 0.26.71

- **Line-by-line localization of the DRSC install guide — fixing the "translation sits in the dict but the UI stays Chinese" dead-link chain, plus a tr() call-site reachability guard.** Root cause (BUG-1): the extractor normalizes every key by collapsing whitespace to a single line, while `makeTr` looks up the raw runtime argument without normalizing — a multi-line template constant can never match its own single-line dict key, so the merged full-text translations were dead letters. Fix: the banner's `guideLines()` renders the guide as seven individually-translated lines (numbering/indent are structural literals; the pinned version goes through `{p1}` + `COLLECTOR_PIN` so future collector bumps cause zero dict churn); `<pre>` and clipboard copy share the same localized join. Dicts: +7 keys (1,406 → 1,412), translations split mechanically from the reviewed merged text; the dead merged key retired from keys.json and all three dicts. New guard suite in `tests/i18n-dict.test.ts`: ① every `tr(<literal>)` argument, normalized, must be in keys.json (1,469 sites); ② multi-line backtick template literals (inline or const-bound) must never reach `tr()` — the GUIDE failure shape, pinned both ways; ③ zero `tr(<template with ${…}>)` args. The reachable set is extractor-homologous (esbuild metafile from entry.tsx), so dead files stay out of scope. Gates: typecheck clean; vitest 239 files green (2471 passed / 1 skipped); build + dist smoke pass.

> Erratum (recorded with this release): the previous section's "0.26.69 could not land" was wrong — 0.26.69 **did publish**. The registry's 409 staged error and the initial 404 view were a propagation-window illusion; 0.26.69 appeared on the source minutes later (shasum `c3797bbf…`, byte-identical to the locally packed tgz — the owner's parallel publish succeeded). 0.26.70 is the same-code parallel re-publish with only the manifests/CHANGELOG renumbered; latest settles at 0.26.70.

## 0.26.70

> 0.26.69 could not land due to npm staged-publish residue (`409 Cannot publish over previously staged version`, cf. npm/cli#9889, same as the 0.26.64→0.26.65 precedent); 0.26.70 is its re-publish — code identical to 0.26.69, only the two manifests and CHANGELOG renumbered.

- **Fix the DRSC health banner's triple misdiagnosis — an empty projection store no longer reports "synced_at unparseable", and the install guide now appears only when the package is genuinely missing.** Field report (desktop profile with collector 0.2.12 installed, bundled and npm-latest) exposed a chain of false alarms: the banner claimed the store was unreadable and told the user to install ^0.2.5, which was both older than the installed version and a no-op. Two real causes: ① the probe conflated "no data" with "unparseable" — `MAX(synced_at)` on an empty table always returns NULL; ② the store schema was stuck at v5 (0.2.12 expects v6; its first build never ran), which the old probe could not see at all. Probe: new sixth state `empty` (neutral, no error), plus `schemaVersion` / `expectedSchemaVersion` surfaced by reading `meta.schema_version` and comparing against the collector's exported `PROJECTION_SCHEMA_VERSION`. Banner: the copyable install guide renders only for `missing`; `empty` shows a neutral message (and the v5/v6 drift explicitly); not-running/stale each get an actionable next step; the stale `^0.2.5` hardcode updated to `^0.2.12` with an "npm latest" note. Locale dicts: +5 keys, 1 dead key removed (1,402 → 1,406) in en/ru/pt. Cross-audit of the other drsc consumers (search-index doctor, spirit DrscClient, ccp selector reconciliation face) found no similar violations — no changes needed. Gates: typecheck clean; vitest 239 files green (2469 passed / 1 skipped; probe +3 cases); build + dist smoke pass; `0.2.5` zero residue in dist/client.js.

## 0.26.68

- **Absorb PR #30 (flikos): panel UI wired to the host locale service — en / ru / pt dictionaries at full coverage (1,402 keys each).** Pipeline ported (extract/codemod/merge/audit + guard tests), codemod re-run onto 0.26.67, wiring redone for the current code, zh-fallback semantics verified against the shipped host locale runtime (zh never degrades; a missing ru/pt key falls back to English — docs corrected). Logs and the /memory terminal face stay Chinese — documented boundary. Gates: typecheck clean; vitest 239 files green (2466 passed); i18n audit 0 error.

## [0.26.11] — 2026-10-27

> Closes four external issues: #12 (two-level Room slugs silently dropped), #13 (the default route table hard-coded the author's local paths), #14 (rebuild used the retired L0 table as its fact source), #16 (graph projection only switchable via YAML). Detailed notes for 0.26.2–0.26.10 live in the Chinese CHANGELOG — this file lags behind by design.

### Fixed
- `memory_room_review` accepts two-level Room slugs (`major/minor`) in both candidate parsing and `confirmReview`; the annotation prompt was also teaching the model single-level only.
- Rebuild no longer loses memories captured after L0 was retired: records whose source messages are outside the current snapshot are preserved under the new `post-watermark` reason (set-based test, not a time threshold — the latter would lock rebuild forever).

### Added
- Knowledge-graph projection is switchable from the overview panel (`live.graphEnabled`, OR-ed with `graph.enabled`), with a cost confirmation derived from the pending-record count before the first enable.

### Changed
- Default `workspaceSource.routes` is now `[]`; users relying on the old defaults must write their own `{path, anyOf}` rules.
- Rebuild gained two gates: a hard stop when L0 has no messages but the store is non-empty, and a `force` confirmation when more than half of the records postdate the fact-source watermark.

## [0.26.1] — 2026-10-15

### Added

- **Backfill panel: auto-resumed progress + scan progress + honest summary.** The three backfill endpoints are trigger-plus-status hybrids, so a bare call while idle **starts a run**. New request body `BackfillTriggerRequest { probe?: boolean }` — `probe:true` returns the current snapshot and never starts anything; `BackfillSection` probes all three on mount and re-attaches polling if one is running (leaving and returning to the overview no longer needs a manual re-click). `BackfillProgress` gains `scanned/scanTotal` ("scanning 1252/1252 rows…"), and a 0-candidate scan now reports "no records missing keywords, nothing to backfill" instead of "0 updated", which read as a failure.
- **Cancel switch for the three batch actions (bounded hard-stop).** The contract gains `cancel?: boolean` and `BackfillProgress.cancelled`; each module exports `cancelXBackfill()`. Cancellation is **bounded**: after the signal a one-shot grace timer fires `runAbort.abort()` to cut in-flight requests. The hard bound is clamped by `backfill.cancelGraceMs` (schema max 30_000, default 15s) — no YAML value can exceed it.
- **Skill tool-group seal `toolSkills`.** The four `memory_skill_*` tools now go through the host seal mechanism (`reg('skills', …)`, ANDed with the `skillsEnabled` feature switch); both hot-apply on `loader/volatile-update` (toggling in the panel registers/unregisters immediately, no restart). Previously they gated once at registration, sat unconditionally in the model tool list once enabled, and did not hot-update on toggle.

### Changed

- **All LLM batch sites unified to one-record-at-a-time serial.** The remaining three merged batches — wing (`labelWingOne`/`tagOne`), `pipeline/relabel.ts`, `room-review.ts` (`roomCandidateOne`) — were converted; all five batch sites now send exactly one memory per request and await it before the next (`concurrency` defaults to 1). Rationale: a single 35B record measures ~2.6s, while a multi-record batch loses the whole batch to one truncation or empty output.
- **Reshape exclusion now keyed by a version stamp.** `dsh_reshape_ver` (=2) with `isReshapedAtCurrentVersion(meta, content)` — the stamp is written **only on a successful write-back**; a record left unchanged gets **no marker** and stays retryable next run (the legacy boolean `dsh_reshape_tried` is read only for legacy compatibility). Bumping the schema version re-runs earlier outputs automatically.
- **`backfill.maxRecords` defaults to 300** (was wrongly set to 40, so a real 251-record target only advanced 40 per run).

### Fixed

- **Bare-call polling hot loop (the real cause of "it doesn't start").** The UI tick called the trigger+status hybrid endpoints bare, so while idle it started a new run every 3s and the panel stayed on "scanning". The tick now sends `{ probe: true }`.
- **Batch scans returning empty output: thinking models used as direct-answer models.** `LlmCallOptions` gains a **call-level `reasoningEffort` override** and all five batch labelers pass `'off'`. With the route effort at `""` (auto) a thinking model defaulted to thinking on, the budget went to reasoning and the body came back at 0 characters (156 of 162 real failures were `local-9b` empty output).
- **`client/src/ui/MarkdownBody.tsx` typecheck failure.** The four `string | undefined` regex captures brought in with 0.26.0 failed under `noUncheckedIndexedAccess`; added non-null assertions.

## [0.26.0] — 2026-10-14

### Added

- **Existing-memory re-distillation reshaping (`redistill`)**: new independent batch scan `src/redistill-backfill.ts` (mirrors wing/keyword backfill: single-flight / background / bounded / failures leave records untouched) rewrites the body of **active, skeleton-incomplete** L1 records into the G2 per-type "cause→effect" sectioned form, and produces `metadata.dsh_keywords` / `metadata.dsh_usage_scenario` in the same pass. New endpoint `dsh-memory/redistill-backfill` (returns `{started,running,enabled,updated,skipped,failed}` immediately); a "Re-distill & Reshape" button in the WingWheel panel. Config `redistill.enabled` defaults **off** — off means no reshaping and content/FTS/projection byte-for-byte unchanged (zero drift).
  - **Quality gate**: writes back only when the reshaped body's `scoreSkeleton` hit count is **strictly better**, and stamps the reshape version `dsh_reshape_ver` (excluded from later runs); otherwise it keeps the original **unstamped** so it stays eligible for a retry — never fakes a label or fabricates content just to "look structured".
  - **Active only**: retired/superseded records are not touched.
- **Durable write-back for content edits**: reshaping writes via `L1Store.appendNew`, which in one shot appends to the JSONL fact source, recomputes the embedding, re-indexes `l1_fts`, and overwrites the `.memory.md` projection (the exporter re-renders from the DB and overwrites on any difference). Entry requires `vectorsReady()` — the whole run is skipped when embeddings aren't ready, to avoid silently dropping a record's vector.
- **`dsh-memory/records-meta` endpoint**: batch lookup (≤50) by `record_id` returning full metadata *and* body (name/type/priority/content/maturity/createdAt/updatedAt/scene/scope/workspaceId/keywords/usageScenario/filePath/retired) straight from SQLite via `stores.l1.getByIds`. The memory viewer therefore **no longer reads `.memory.md` files** — the earlier fileViewer approach (a fake `<id>.memory` path) was resolved by the host's EditorHost as a physical file and always hit ENOENT. Contract lives in `contract.ts`; endpoint count 62→63 (`tests/contract-keys.test.ts` pins it).
- **Display titles stop guessing from the body**: `memoryRecall` and slot `refViews` prefer the record's `name` (the short title the name-distillation produces) and only fall back to the first body line. `firstLine()` is now markdown-aware: H1 (`# xxx`) is a document title and is kept, H2+ (`## Findings`) is a section marker and is skipped — previously `## Findings` was rendered as the memory's "name" although it is plainly body text.
- **Single source of truth for projection paths, `relPathFor()`**: `renderRecord` (disk write), `records-meta`'s `filePath` and slot `refViews.filePath` now share one algorithm. The projection had copied its own sanitizing regex, so a single record could yield two different file names — the address the projection reports would not match the file on disk, which is exactly what those three consumers exist to cross-check. `refViews` also carry `filePath`/`workspaceId` so callers can build `<workspaceId>/.agents/memory/<filePath>` (workspace scope) or resolve against the projection root (global).
- **Markdown-rendered bodies in the records panel** (client): expanded record bodies go through the new `client/src/ui/MarkdownBody.tsx` (heading levels / bold / inline code / lists, zero external deps), so `## Findings` is no longer a bare line of text.

### Fixed

- **`client-session-recalled-bundle` regression guard**: after 0.25.0 handed the pill's "this-session recalled" rendering to dsh-brief-sidebar, this test still asserted the pill contained the recalled strings (missed in that release). Now asserts the prime-memory pill does **not** re-render recalled, keeping the projection-wiring assertions.

## [0.25.0] — 2026-10-14

### Added

- **Keyword-distillation backfill (producer for `metadata.dsh_keywords`)**: the `keywords` axis reserved in `l1_fts` had no producer and stayed dormant. New independent batch scan `src/keyword-backfill.ts` (mirrors wing-backfill: single-flight / background / bounded / failures leave records untouched) sends existing L1 records missing `dsh_keywords` to the LLM in chunks, normalizes via `normKeywords` (≤5, dedupe, length clamp) and writes back. New endpoint `dsh-memory/keyword-backfill`; a "Keyword Backfill" button in the WingWheel panel. Config `keyword.enabled` defaults **off** — off means no backfill and `l1_fts` byte-for-byte unchanged (zero drift).
- **`patchMetadataAndReindex`**: `patchMetadata` only updates `l1_records`, never `l1_fts`, so backfilling through it would write keywords BM25 never sees. Added per-row FTS re-indexing (threaded through MemoryDb→L1Store→backend→InProc/Worker→worker dispatch) so new keywords enter the retrieval axis immediately. Test includes a reverse control (plain patchMetadata does not match; AndReindex does).

### Changed

- **Input-area popup no longer renders the session recall list**: WingWheel drops `SessionRecalledArea` — recall display is now owned by brief-sidebar, so a second copy in the input popup was redundant (component file kept for rollback).

## [0.24.2] — 2026-10-14

### Added

- **Projection identity fields in the records panel**: card headers now show "Name" and "Scope" badges, and the expanded detail adds three rows (Name / Keywords / Scope), so users can directly verify the "memory ↔ projection filename" mapping. The `UiRecord` contract (`contract.ts`) gains optional `name`/`scope`/`workspaceId`/`keywords`; `stats.ts::hitToUiRecord` reads them from the record and the `metadata.dsh_keywords` reserved key.
- **FTS keyword axis as a separate, reserved column (dormant)**: `l1_fts` is ordered `keywords → content`, so keywords form an independent BM25 axis rather than being diluted into body-text term frequency. No keyword-distillation producer exists yet ⇒ the column is always empty and retrieval behaves byte-for-byte as before (zero drift); when distillation ships, no schema change is needed (FTS5 cannot ALTER).

### Changed

- **Hook-consolidation comment cleanup**: the retired factory name `makeSuffixSync` no longer appears anywhere in `src/` (acceptance grep = 0), leaving a single source of truth for the consolidation conclusion.

## [0.24.1] — 2026-10-14

### Added

- **Suffix invariant for the projection (`convergeDisabledSuffix`)**: `.memory.md` vs `.memory.md.disable` is decided solely by "is this record retired in the library" — independent of `name` and of which path retired it. Every record is reconciled through three checks (file existence, current suffix, fingerprint match). A hand-made `.disable` is a file-side retirement proof (the library cannot see it while P2 is off), so it is only reported as `both`, never touched.
- **The library→file hook moved into `L1Store` (`store/memory-md-sync.ts`)**: `setFileSyncHook` fires at the four confluence points (`appendNew` / `retire` / `restore` / `rename`) instead of the eight call sites where event hooks used to hang — on a real machine 920 retired records had only 8 `.disable` files, all from the recall panel path. Machine-side retirements (merge supersede, conflict loss) and model-side `memory_add` now follow automatically, and new call sites cannot be forgotten.
- **Rename follows the file**: after `rename()` the projection moves to the new name (the `.disable` sibling travels with it) and the ledger key is rewritten; if the old path had no file the new name is written instead, and an occupied target is reported rather than overwritten.
- **Rolling projection with a progress bar (`store/memory-md-run.ts`, new endpoint `dsh-memory/mem-run-status`)**: one click pushes the export cursor to the end of the table and then the suffix cursor, with cross-round `maxPasses` / `totalBudgetMs` guards; if the budget runs out it says how many files remain instead of stopping silently. The panel reuses the ruminate/rebuild progress bar.

### Changed

- **Per-click file-update budget**: `memExport.maxRecords` default 300 → **2000**, plus a runtime knob `live.mdExportMaxRecords` (0 = follow the deployment default, no restart). The panel's misleading "single-action guardrail" is renamed to **"per-click file update budget"**, counted in files, and echoed from the server's actually applied `appliedMaxRecords`.

### Fixed

- **The quota counted traversal, not disk actions** — unchanged entries consumed budget, so a second click rescanned the same first N; at 1210 records backfilling meant four clicks.
- **O(n²) ledger writes**: the converger flushed the ledger per rename (the ledger is one atomic JSON rewrite), so 300 records meant 300 full rewrites and the wall-clock budget split the job into several clicks. Now: mark dirty in the loop, flush once at the end.
- **Adjacent fires stepping on each other**: projection work is now serialized in the background. Previously each fire opened its own promise, so `appendNew` followed immediately by `retire` overlapped — the second task's converger saw "no such file" before the first one wrote it, and the retired record stayed on `.memory.md` until the next full export.
- **Permanent duplicates after revival**: the "both files exist" case for a live record only reported and never reconciled. The stale `.disable` is now removed only when all three hold: same ledger id, its bytes unchanged since we wrote it, and the `.memory.md` copy is exactly the current render.

## [0.24.0] — Unreleased (local line `0.24.0-local.0…3`, 2026-10-13)

### Added

- **Single source of truth for the type vocabulary (`src/memory-types.ts`)**: the 29 original names of the host memory taxonomy + the plugin's legacy 7 types + the `unclassified` fallback, 37 types in total. The projection-directory whitelist, the `memory_add` write whitelist, the panel labels, the enum strings in the extraction and dedup prompts, and the type codes in memport's TS/Python dual implementations are **all derived from it**. Previously the "full set of types" was hand-copied in four places that each evolved on its own: `memory_add` **silently rewrote** external classifications into `episodic`, while the memport copy promised "passed through as-is" — two contradictory accounts of the same thing.
- **Name distillation (`cfg.naming`)**: extraction produces a `title` on the spot, **defined separately from** `content` (the title is the noun phrase answering "what is this entry about", the content is the full narrative body); the dedup merge also produces a `merged_title`. On write, `title` is only a **name candidate** and must pass the `validateTitle` shape gate — if it fails, the naming engine still handles it; the source of truth for name uniqueness does not split into two sets of criteria just because one more source appears.
- **few-shot standard-format example set (`src/prompts/examples.ts`)**: per-type positive and negative examples, with a cap on the total length budget (examples are a fixed cost paid on every distillation round); the positive examples themselves must pass the gate and carry a complete skeleton, and the test cases consume `auditFewShot()` directly instead of hand-copying the criteria.
- **Executable skeleton criteria (`SKELETON_ELEMENTS` + `scoreSkeleton`)**: turning "no cause-and-effect chain, an incomplete write does not count as usable" from a wish inside the prompt into a criterion that can be measured and used to set defaults. Declared limitation: a keyword heuristic, usable only for relative comparison between two arms on the same input — not an absolute quality score.
- **Directory skeleton + a per-type `_index.md` (`memory-md-skeleton.ts`)**: each type directory holds one index file (type name + entry count in the library). Empty directories get dropped by git and by archives, while "there is no such directory" and "this type has 0 entries" look identical to a human. Idempotent: unchanged content means zero writes and no mtime bump; zero action while the projection surface is off.

### Changed

- **Three defaults flipped per A/B measurement** (`narrativeTemplates.enabled` / `naming.enabled` / `naming.fewShot`). The basis is two measurements in **opposite directions**: on the real-session distillation path, skeleton completeness is **0.000** (0/23) without examples and **0.703** (26/37) with them; while for the naming task of renaming existing entries, adding examples actually **−0.113** (18/160 missed answers). Conclusion: **examples must not cross tasks** — they only enter the extraction prompt, never the naming script.
- **md projection on by default** (`memExport.enabled`): the whole plan rests on "files are the authority on content + the database is the index"; defaulting it off means defaulting it unused. `mdSync.enabled` **still defaults off** — it writes to the database, and the risk is asymmetric.
- **The workspace-attribution config key renamed `workspaceHints` → `workspaceSource`**: a hard rename with no compatibility alias (the key has never shipped externally with any release; adding an alias means nurturing a second source of truth). On by default; the routing `path` now stores the **workspace root** (old values were written as `E:\test\rewrite-agently\.agents`, and `targetFor` appends `.agents/memory` again → producing a `.agents\.agents\memory\` orphan tree; the guardrail "fall back to a single root only when the root does not exist" cannot catch this shape). Backfill on a real machine gave **724/1166** existing records their attribution, with `hashRecords` byte-for-byte unchanged.

### Fixed

- **The ledger loader overwrote absolute keys into `relPath`**: since N10 the ledger keys are absolute paths, and the "on mismatch, rewrite from the key" line fired on every single load, measurably contaminating **1167/1241** entries; downstream symptoms were orphan archiving assembling an illegal directory containing a colon, and 75 moves all failing with ENOENT. Now derived from `root` + key (new `deriveRelPath`); the archiving side no longer trusts the stored `relPath`.
- **`--revert` did not fall back to hooks**: `findArchivedOld` touched `deps.hooks.exists` directly, while `runCli` does not pass hooks when calling revert (the apply side has `deps.hooks ?? defaultHooks`, the revert side omitted it). The first rollback run in the sandbox errored out on all 74 entries. The point is the asymmetric harm: an apply failure is escaped via `--revert`, so **a broken rollback means the backup is the only way out**.
- **Cross-root duplicate files bypassed "if both sides changed, touch neither"**: `roots = the record's landing root ∪ the roots the ledger has recorded`, so one record can have one file under each of two roots; the decision used the old root's copy while the write went to the new root's copy computed by `targetFor` — a human edit in the old root overwrote the authoritative copy, and the report looked entirely compliant. Now only the current landing root is acknowledged; the rest are counted in the new field `staleRootFiles` and displayed on the panel.
- **A name collision pushed the whole memory out of the retrieval library**: the `{ ...old record, id: new id }` idiom wrote to the database carrying "a name already belonging to another row" → hit the partial unique index → the batch write fell back to per-row and still failed → that entry's merged product **silently vanished** (the old record had already retired, so this supersede left nothing behind). The naming criterion changed from "name is empty" to "**this name does not belong to it**".
- **The vector "N pending" counter never reached zero while "rebuild index" said there was nothing to do**: the display-side `missing = total − embedded` denominator included retired rows, while retired rows legitimately have no vectors by design; the two SQL statements driving the backfill both exclude retired rows, so "pending 114" and "nothing to do" appeared on the same screen. The denominator is now unified on active rows.
- **The projection guardrail was counting "traversal" instead of "action"**: `maxRecords` also charged entries judged "unchanged" against the quota, so the second click scanned the same first N — the panel's "click again to continue" was a lie (real-machine symptom: `已写 9 · 未变 291 · 剩余 866` stayed constant). Now only entries that touched disk are counted; total scan volume is bounded by `timeBudgetMs`.
- **O(n²) ledger flush**: `set()` serialized the whole ledger to JSON and atomically rewrote it once per entry. On 1200 entries on the same disk, measured **9442ms → 1954ms** (dirty flag + batch window + forced `flush()`).
- **`NAME_MAX`(40) and `NAME_CLIP_MAX`(28) split into two numbers**: the character counter priced ASCII and Han characters the same, so `dsh-agent-teams` / `Python-3.13` ate 15 units in a single word, and legitimate names of just one or two words were judged `too-long`; while setting both to 40 lets `deriveName` copy a narrative sentence into a sentence tail (observed in practice). Also removed the hard-coded 28 inside `validateTitle` (one threshold, two sources of truth).
- **Three false kills by the name gate**: the preamble-strip table and the name-reject table were **separated** (the bare subjects 「用户/团队」 no longer mistakenly kill noun phrases like 「用户npm账号用户名」, 10 real-machine entries); `has-id-fragment` narrowed to "4+ digits following a non-ASCII character" (`ADR-0006`, `Han-1413141` now pass, 4 real-machine entries).

### Known boundaries

- Incremental projection at the end of rumination relies on an `id→updatedAt` baseline diff, while relabel / retirement go through `patchMetadata` and do not touch `updated_time` ⇒ **a metadata-only rewrite is not re-projected in that round**.
- P2 reverse sync still owes two items: the startup automatic hook (changed to endpoint + button only) and the batch of `pending` entries not yet on the `conflicts` adjudication surface.
- **The 8-language translations have not been kept up since 0.20.0** (this pass only backfilled the entries from 0.22.0 onward; the 0.20/0.21 gap remains, noted separately).

## [0.23.0] — Unreleased (local line `0.23.0-local.1…8`, 2026-10-12…13)

### Added

- **md authoritative projection surface (P0/P1/U/N10/N11)**: the `l1_records.name` column (file identity key + partial unique index); `renderRecord` + the dual-fingerprint ledger (`dbDigest`/`fileDigest`) + the `mem-export` / `mem-reconcile` endpoints; the panel's "external archive" section; the projection root switched to **workspace-first** (`<ws>/.agents/memory/<类型>/<名>.memory.md`); staleness judgment now also couples with `.memory.md.disable`.
- **P2 reverse sync (file → index)**: a **three-way quadrant** computed from the ledger's dual digest — only the file changed → backfill into the database and rewrite with the canonical render (breaking the write-back loop); only the database changed → reuse `exportRecords` to rewrite the file; **both changed → neither side is touched**, only `pending` is raised; `.disable` goes through retirement without deleting the file; unrecognized new files are only counted, never imported (import must pass through the write kernel). Endpoint `dsh-memory/mem-sync`.
- **P3 archive + physical delete**: the `exportThenPurge` gate moved from a whole-database hash to a **batch-level projection** (with concurrent distillation, as soon as any record unrelated to the batch is changed, the old implementation made cleanup never able to delete anything); after deletion a human-readable `retired.md` is written + the batch's projected files (including `.disable`) moved into a snapshot directory; `cleanup-retired` dry run returns a **preview of the to-delete list**; the graph projection index table gained `forgetRecords` (previously the whole repo only ever added and never removed — records restored from a snapshot were treated as "already projected" because the projection row was still there, so **they were never re-projected**, and the retrieval graph silently lacked one entry without raising an error).
- **P4.1 default class `unclassified` + P4.2 body layout standardization** (`normalizeContentMd`). Idempotence is a hard requirement: without it the ledger's `fileDigest` changes every round, and the write-back loop is introduced by the renderer itself. Layout only, no semantics (no bulletizing prose, no inserting an H1, no stuffing metadata into the body).
- **Orphan projection file archive `dsh-memory/mem-orphans`**: only moves files "the ledger records us as having written, and that no record currently claims this path for"; unrecognized files absent from the ledger are **left alone** (they may be input a human placed in the projection directory waiting to be synced back). Never deleted, only moved, preserving the relative shape and the original text.

### Behavior fixes (recall display surface)

- Recall entries no longer vanish instantly: the view carries `body` / `retired`, the removal of `session_recalled` rows stopped, and the pill shows a "judged stale" strikethrough annotation.
- Startup cleans up existing retirement residue (725 rows still dirty in `l1_fts` on this machine); the retirement invariant gained two bypass write paths (fixing "after marking invalid, it revives on the retrieval surface").
- Recall scoring end to end: `-1..5` (0..5 relevance; `-1` declares stale and retires), scores feed the maturity metric (`-1/1/2` pull down and sink, `4/5` push up and float).
- Workspace content routing landed for the first time (dsh ecosystem → `rewrite-agently`, non-dsh → `agent-no-dsh`; **only writes `workspace_id`, does not touch `scope`, does not touch `updated_time`**, and syncs the attribution columns carried by the `l1_fts` rows).

### Discipline

- Two giant memport functions split over two rounds (Extract Function, behavior preserved, CLI gold standard byte-for-byte regression).
- The endpoint-contract **five-places-changed-together** discipline stayed in force (`MEMORY_ENDPOINTS ≡ switch ≡ contract dual map ≡ contract-keys count ≡ config`), count chain 55→56→57→58→59.

## [0.22.2] — 2026-10-12

### Added

- Skin tri-state (auto/light/dark) + token override block; the panel's 11 Tabs tightened onto a single row.
- `ext_key` idempotence for `memory_import` (`l1_records.ext_key` + partial unique index + `deduped` receipt).
- **Memport Connect**: `.mem` parsing / pre-filtering / scanning + source registry + Connect Tab (cross-implementation sha256 gold-standard alignment).
- **Skill crystallization**: skill-store (JSON sidecar) + candidate detection + skill recall injection + the board switch `skillsEnabled`.
- G4 graph causal edges (导致 / 因为 / 修复了 / 取代, without bumping `projectorVersion`).
- G3 maturity derived at read time (record-card badge + contradiction-adjudication view annotation, not part of automatic adjudication).
- G1 `usageScenario` gating end to end (extraction → landing in `metadata.dsh_usage_scenario` → recall fine ranking; off stays byte-for-byte unchanged).
- G2 per-type narrative templates (gated prompt variant; off is a prefix of on).
- wing / cognition hall two axes do not cross (orthogonal accessors + disjoint value-domain regression lock).
- **G-live live recall set of this session**: persistent sidecar + the `session-recalled` read-only endpoint + the pill read-only list.
- `memoryRecall` session-aware projection (the data source of the brief sidebar's "recalled this session" section, `init(header).id`).
- `cfg.slots.migrateLegacy` (off by default): softly retires rule slots that are "pinned as resident while their content is already carried by live L1".

### Fixed

- Rumination re-feed resetting or inflating the pending count (ruminate now passes empty messages, same semantics as `enqueueSessionSlices`).
- The rumination finalize and `doLightRefresh`'s L3 forced real run + count zeroing + `state.save()` flush (fixing "pending L2/L3 not cleared after rumination, bouncing back on restart").

### Discipline

- All new capabilities off by default; in the off state the artifacts and injections are byte-for-byte unchanged; the cross-plugin display contract (the `memorySlots` projection) stays wired.

## [0.22.1] — 2026-10-09

### Fixed

- **Popover underlay made opaque**: the memory popover in the input bar (`.dsh-mem-popover`) and the dropdown / filter panels (`.dsh-mem-pop`) previously followed the host's `--dsw-specific-menu`, which the host resolves to a translucent glass value ⇒ the panel let the background show through. Now an alias layer is stacked on an **opaque `bg-primary` underlay** (the underlay technique), so the panel is solid regardless of the host's alpha.

## [0.22.0] — 2026-10-09

### Changed

- **Declaration surface adapted to 15rc**: 9 dsh peers covering all published host rcs (`0.1.0-rc.2..0.2.0-rc.2`, evidenced entry by entry via `npm view` and consistent across the line sets), all optional; `engines >= 0.1.0-rc.2` as a coarse fence (the precise gate is peers), `package.json` and `dsh.plugin.json` in sync.
- **Dual-manifest version restored**: `dsh.plugin.json` had drifted at `0.20.0-beta.6-dsh0.2.0.1`, this batch aligned it byte-for-byte with `package.json` (the V1 gate).
- **`dsh.client.inject` shrunk to `ui-primitives` only**: `dsh-client-connection` only exists as a package from 0.1.2 on, and declaring it would hang the entire client entry on 0.1.0/0.1.1 (`rpc.ts` has long lazily `ctx.get`s that connection).

### Discipline

- All build-type repos inject `prepack: npm run build` — `npm pack` only triggers prepack, not `prepublishOnly`; this is one of the three defense layers against the stale-build miscarriage.

## [0.21.0] — 2026-10-04

### Added

- **Tool-group sealing (memory panel → Memory → Tool Sealing)**: 5 toggles (room management / graph / ruminate / conflict / mutate write-delete, covering 13 tools). Off = that group's tools **are not registered**, vanishing straight from the model's tool list (not a rejection at execution time). A flip takes effect instantly via a volatile hot update, no restart needed. The core reads (memory_search / memory_read_scene / memory_receipts / conversation_search) and the three slot tools are not under control. Background: most grouped tools (e.g. Room governance, rumination) are used extremely rarely day to day, so keeping them resident in the tool list only wastes attention and lures the model into mis-invoking them.
- **Existence check on mem_ references in memory_slot_write**: L1 record_ids of the `mem_*` shape in refs are run through a `getByIds` existence check before writing; a hallucinated or misspelled id is rejected outright with a prompt to go through memory_search — guaranteeing that "memories activated by search" entering a slot reference are necessarily real records (the brief side's name-summary resolution therefore has reliable input). File-path / URL refs are not checked.

## [0.20.4] — 2026-10-04 (local build, unreleased)

### Fixed

- **Full fault tolerance for projection refViews resolution**: the call to L1 `getByIds` inside `resolveRefViews` is wrapped in try/catch — the registry's drive has no exception protection, so any throw at the resolution layer (sqlite busy / backend degradation / abnormal record state) would take down the whole session-event driver and even the host process. On failure it degrades to that frame carrying no refViews (the front end falls back to the raw refs).

## [0.20.3] — 2026-10-03

### Fixed

- **The `memory_search` render text now carries the id**: v0.20.2 added record_id to the output JSON and the schema, but the model sees the render product, not the raw JSON — the rendered line had no id, which for the model is as good as no return (found on real-machine retest). Each result now ends in `— id: mem_xxx`, directly writable into slot refs.

## [0.20.2] — 2026-10-03

### Fixed

- **Projection `memorySlots` dirtiness loosened to any event**: previously dirtiness was judged by store rev only on `tool/result` (settled, non-error) — after a write it relied on "another tool result happening to come in" to refresh, and cross-session viewing had to wait for the viewing session's own tool calls; the real machine exposed the sidebar sitting on an empty frame long after a write. Changed to an O(1) rev comparison on any committed event — when rev changes, rebuild and push; the isError guard is removed (rev only increments after a real change; the event is just a trigger, not the data source).
- **Resident injection moved to a `<system-reminder>` tag frame** (aligning with the dsh-agent-instructions AGENTS.md injection house style): the user-role carrier is unchanged, but it now presents as a tag box + authority declaration (no reply needed / do not echo / does not override system prompts or the user's direct instructions) — fixing weak models that echoed slot content verbatim as if it were the user's own speech and disrupted normal replies; closing tags inside the slot body are escaped (`</system-reminder>`) to prevent slot content from forging the frame boundary.

### Added

- **`memory_search` results expose `id` (L1 record_id)**: breaking the deadlock of "retrieval can't get an id → can't write slot refs / feed memory_receipts"; the schema description notes the two destinations of id.
- **wire view exposes `refs` + `refViews`**: `mem_*` references are resolved at projection-frame build time via L1 `getByIds` into `[type] 名称简述` (first line of content, truncated at 80 chars), rendered directly by brief-sidebar (≥0.5.0-beta.2); path / URL references stay literal; missing or retired records produce no entry. Resolution happens at frame-build time — the reference set is frozen when the slot is written, so later edits to the L1 record do not flow back into old frames. The self-implemented schema only validates extra fields "if present", so old checkpoint rows pass wholesale (stateVersion untouched).

## [0.20.1] — 2026-10-03 (promoted to stable; the beta channel's full capability set since beta.1 finalized)

The complete Hall·Room classification-management chain (two-level registry / merge / rename / retire / update / adoption / retirement-with-records / retiring an unregistered entry adds a registry record), independent Hall and Room management pages (search filter, default-collapsed, pointer drag-and-drop classification, retirement filter), aging-weight display + recall usage stats (only entering topN counts as used). The last beta before promotion was 0.20.0-beta.26, identical in content to 0.20.1; the `dsh-0.2.0-beta` channel continues to receive subsequent betas.

## [0.20.0-beta.26] — 2026-10-03

### Added (usability after Hall/Room growth)

- **Hall/Room name search filter**: a new search box on the Hall page (slug, display name, alias, case-insensitive) — a hit on the hall itself shows all its child rooms, otherwise only the matching child rooms are kept, and a group with no match at all is hidden; while searching, matching groups auto-expand (the collapsed state no longer hides results); the self-grown unregistered area is filtered the same way. The Room page has the same search box, composing with the retirement-filter chips.
- **Hall grouping collapse, default all collapsed**: the hall header only shows "total N entries · M rooms"; tap the header or the ▸/▾ button to expand/collapse child rooms; "expand all / collapse all" batch buttons; the expanded state is remembered in localStorage (`dsh.memory.halls.open`). The click-to-classify priority (tap the hall header to finish classifying) is unchanged.

## [0.20.0-beta.25] — 2026-10-02

> Fix for self-grown rooms becoming state-invisible after retirement + the Hall child-room display rule (user ruling).

### Fixed / Changed

- **Self-grown unregistered rooms become "retired / restore" on retirement**: previously retirement only soft-deleted records, the vocabulary had no entry to change, and the button was always "adopt / retire". Now retire withRecords, for an unregistered slug, **auto-adds a grown registration entry and sets it retired** — the panel row instantly switches to the "retired" state, and "restore" (active:true) brings it back into the vocabulary. Persisted, survives restart.
- **Hall page child rooms show only active**: retired rooms no longer appear under the hall grouping (see them on the Room page, which includes a "retired" filter); the group aggregate count accordingly includes only active subtypes.

## [0.20.0-beta.24] — 2026-10-02

### Fixed

- **Hall page expand/retire aligned with the Room page**: expanding a room row on the Hall page also pulls only active records (`retired:false`); after a retirement confirmation, if that room is expanded, the expanded area auto-refreshes. (beta.23 only patched the Room page, the Hall page missed the sync — the other spot behind the user-observed "retire but I see no effect".)

## [0.20.0-beta.23] — 2026-10-02

> **Room page retirement filter completed** (beta.22's filter chips never landed due to a patch script failing mid-way, only the badge made it into the package — this pass writes each item to disk via Edit and verifies all green).

### Fixed / Added

- **Retirement-filter chips** (Room page, above the registration form): all / active (vocabulary not retired) / retired.
- **Instant retirement effect**: expanding an entry pulls only **active** records (`retired:false`) — after retirement the expanded area shows "no memory entries"; if the room is expanded after a retirement confirmation it **auto-refreshes**; [retired] badge + grey-out fallback (already in beta.22).

## [0.20.0-beta.22] — 2026-10-02

> Retirement-effect visibility + Room page retirement filter (real-machine feedback: after a retirement confirmation the UI showed no change and there was no way to filter).

### Fixed / Added

- **Instant retirement effect**: expanding a Room-page entry pulls only **active** records (`retired:false`) — after retirement the expanded area shows "this Room has no memory entries"; if that room is expanded after a retirement confirmation its entries **auto-refresh**; mixed-listing fallback: retired entries show a [retired] badge and are greyed out.
- **Retirement filter**: the Room page gains "all / active / retired" chips (a vocabulary retirement-state filter).

## [0.20.0-beta.21] — 2026-10-02

> **Retire with records**: retiring a room can optionally **retire all its active memories along with it** (previously there was only the verb table, and self-grown rooms especially had no way to be handled).

### Added

- **`retire withRecords`** (the Room/Hall page "retire" button, red): vocabulary retirement + batch soft-delete of all **active** records under that room (each batch ≤200, the same primitive as records-delete; reason=manual) — records can be restored one by one in the memory page's "retired" section. A self-grown unregistered row also gets a "retire" (records only, no vocabulary entry to touch). The response carries a `retiredRecords` count.
- The "export orphans" button is relocated back to the **memory query panel** (inline in the orphan-filter row).

### Fixed

- recall-usage test isolation (a persisted-roundtrip case racing under parallelism); the literal `\n` display fix in the RoomTab retirement confirm dialog.

## [0.20.0-beta.20] — 2026-10-02

> **Room on its own tab** (separated from Hall): a room's existence, name, and entries each have their own management surface; the memory page no longer piles up Room tags.

### Added

- **The "Room" tab** (after Hall): a flat list of all rooms (registered entries ∪ self-grown unregistered) — **existence** (register a two-level slug / adopt grown / retire·restore), **name** (edit the display name + classification note; renaming can use a two-level slug, records follow), **entries** (▸ expand to browse that room's memory entries, default collapsed, first pull of 10); the orphan export / high-privilege toggles ride along.
- **Re-editable after registration**: a new `room-admin update` (rewrite label/description, fields not provided are left untouched) + store `RoomRegistryStore.update` + tool `memory_room_admin action=update` + a panel "edit" entry — previously, after registration the label/description could only fill in blanks, not be rewritten.
- **Room-row content expansion** (same as Hall-page room rows): default collapsed, ▸ expand to view entries.
- **Memory-page Room block separated**: removed the slug chips / paging / expand block (duplicating the Hall/Room pages), keeping only the "no binding · N" orphan filter and the guidance text — room tag browsing/management belongs to the Hall/Room pages.

### Changed

- The merge/classify/rename forms and preview sticky-follow scroll (with many halls you no longer swipe up and down hunting for the confirm dialog).
- Pointer-based custom drag-and-drop (the same pointer scheme as ego-browser, a fallback for webviews where HTML5 DnD does not fire).

## [0.20.0-beta.19] — 2026-10-02

> Classification interaction redone (real-machine feedback: HTML5 drag-and-drop does not fire in some webviews; after tapping a hall the preview was buried inside the source row and looked like "no response").

### Changed

- **Pointer-based custom drag-and-drop** (the same pure-pointer scheme as ego-browser): hold a room / self-grown slug → a floating ghost chip follows the finger → hover a hall header for a dashed highlight → release to classify. Not dependent on HTML5 DnD, works in any webview. Click-to-classify ("classify" / "assign" → selection state → tap the hall header) is kept.
- **Global action bar**: the merge/classify/rename forms and the dryRun preview are **permanently at the page head** (the red confirm dialog does not scroll with the row and is no longer buried inside the source room row) — after tapping a hall you always see it.
- **Room-row layout**: buttons pinned to one row no longer wrap (Export is no longer stranded on its own line); name/alias wrap naturally in the left info area (aliases can break mid-word).

## [0.20.0-beta.18] — 2026-10-02

### Maintenance

- lint cleanup: the two dead imports left in stats.ts / rooms-registry.ts by beta.17's isTag→isRoomSlug replacement (missed by the release gate — after the pipe `$?` took the tail's exit code, the D2 pitfall recurring). No functional change.

## [0.20.0-beta.17] — 2026-10-02

> **Fix for hall/room relations lost after restart**: the loader of `rooms-registry.json` was still filtering slugs with `isTag` — on restart-from-disk all `major/minor` two-level entries were treated as illegal and **silently dropped** (single-segment halls passed, so they survived). This is the third spot of the isTag/isRoomSlug mixup; the same batch cleared the identical landmine in `normTags`.

### Fixed

- **Loader dropping two-level entries** (`store/rooms-registry.ts` init): the filter changed to `isRoomSlug`. **Your on-disk rooms-registry.json data was intact** (the two-level entries were always in the file, only dropped at startup) — after upgrading and reloading the relations recover automatically, no repair action needed.
- **normTags washing out slash tags** (`metadata-validators.ts`): the gate "every tags write-back point must pass through here" used isTag, so a `hall/minor` tag written back by classification would be silently stripped the next time distillation or relabeling touched it. Now two-level room slugs pass (three-level still rejected); the `isRoomSlug` source of truth was moved into this file (to avoid a dependency cycle), and the rooms-registry re-export stays compatible.
- **list-records two-level tag filter wrongly rejected** (same shape as stats.ts tagSel): changed to `isRoomSlug` — tapping a two-level room's record filter on the Hall page used to 400.
- Red-test-first ×3 (two-level persistence roundtrip / normTags passing / integration two-level tag filter), verified red then fixed back to green.

## [0.20.0-beta.16] — 2026-10-02

> **Self-grown unregistered slugs classified straight into a hall**: each chip in the bottom "self-grown unregistered" area can now be dragged onto a hall header — adoption + becoming its subtype in one step.

### Added

- **grown chip drag / click classify**: drag an unregistered slug (e.g. `git-commits`) onto a hall header (or tap the "assign" button on the chip to enter selection state, then tap the target hall) → dryRun preview → confirm to run for real. Semantics = **adopt in place (from, source=grown) → rename to `hall/子类`**: record tags follow, the old name goes into the target's aliases, the entry is active and does not wear ⭐ (adoption identity). Falling back to a two-level slug under its own hall (e.g. `dsh-plugin/xxx`) = adopt in place.
- The composition order is pinned in an integration test (markMered early-exits on an unregistered from — you must adopt from first, then rename); execMerge auto-adopts an unregistered from.

## [0.20.0-beta.15] — 2026-10-02

> Two back-to-back fixes from real classification feedback: ① a renamed entry wrongly carrying "retired" (it would fall out of the annotation vocabulary); ② HTML5 drag-and-drop not working in some webviews → a **click-to-classify** main path added.

### Fixed

- **Entry wrongly marked retired after classify (rename)**: renameRoom reuses the merge orchestration, and `markMerged`'s "turn the old entry retired" came along — the newly-classified room displayed "retired" and **fell out of the annotator vocabulary** (the listActive filter). Now rename's tail restores the prior state (an active entry stays active after rename); a real merge (union semantics) is unaffected. Red-test-first (unit + HTTP-surface integration).

### Changed

- **Click-to-classify as the main path**: tap the room row's "classify" → enter selection state (the button becomes "pick hall…", all hall headers dashed-highlight) → tap the target hall header → dryRun preview → confirm to run. Drag-and-drop is kept (still usable in supporting environments) but no longer depended on.

## [0.20.0-beta.14] — 2026-10-02

> Memory cards gain **aging weight** and **recall usage** display, and start accumulating data for "aging-weight effect statistics". Definitions (user ruling): **only entering topN (being injected into context) counts as used**; a participation attempt that did not enter = attempt only.

### Added

- **Card fields**: an "aging N%" chip (the read-path decay coefficient `max(0.5, 0.5^(Δ天/半衰期))`, same formula and same source as the recall ranking; ≤60% turns red = aging) + a "used/attempts" counter (the title carries last-used / last-attempt times). The toolbar gains a summary "recall usage used/attempted(rate%)".
- **Stats surface**: `RecallUsageStore` (a recall-usage.json sidecar, the same discipline family as rooms-registry — a corrupt file falls back to read-only degrade, never blocking the recall read path); each recall round records at the three terminal states (inject / all-suppressed / budget-zeroed) (candidates attempts++, injected used++, timestamp takes the latest); in-memory immediate + a debounced 5s atomic flush, 50k entries evicted by most-recent-attempt; un-assembled = a zero-cost bypass.
- Contract: UiRecord gains `agingWeight`/`usage`, ListRecordsResponse gains `usageSummary` (optional fields, zero breakage for old clients); the contract key count is unchanged.

### Effect-statistics definitions (for later analysis)
- usageSummary: tracked (memories with usage stats) / attempted (Σ attempts) / used (Σ used) / rate (usage %)
- Fine-grained analysis (usage distribution by type/age band, half-life tuning basis) accumulates data from this version; the analysis view is to be discussed separately.

## [0.20.0-beta.13] — 2026-10-02

> Classification logic completed: putting a room under an existing hall (previously you could only add a new hall, or merge into another room and erase its identity). The panel supports **drag-and-drop classification** — drag a room and drop it on a hall header.

### Added

- **Hall-page drag-to-classify**: a room row is draggable (grab cursor when hiPriv is on), hall headers are drop targets (dashed highlight); release = a pre-filled rename (major/minor) straight to a dryRun preview, confirm to run — records follow, the old name goes to aliases, the grouped view hangs it under that hall. Touchscreens / environments without drag use the room-row "classify" button or the hall quick-select chips in the rename form as fallback.
- Backend fix: `renameSlug` target validation `isTag` → `isRoomSlug` — previously two-level targets (major/minor) were wrongly rejected, so "classify under a hall" was actually broken (and the rename orchestration would rewrite records first, then throw when renaming the registry, leaving a half-done state). Per the C3 removal/change discipline: red-test-first (unit + HTTP-surface integration, one each), verified red then fixed to green.

### Fixed

- Same as above: the `renameSlug` two-level target validation (a gap introduced in beta.5).

## [0.20.0-beta.12] — 2026-10-02

> lint cleanup + the removal discipline written down (C3 added to ENGINEERING-NOTES). **No functional change**.

### Maintenance

- **eslint cleanup (13 error → 0)**: longtask removal residue (stats.ts dead imports ×2, RecordsTab dead state) + older batches' debt (recluster.ts dead interface and let, rooms-registry.ts / ruminate.ts / room-review.ts / two test files' dead imports and let). The remaining 4 warnings are pre-existing baseline (the any in primitives/tools).
- **C3 "removal is also TDD" added to ENGINEERING-NOTES**: removal first changes tests to express the new expectation (red) → then removes the implementation (green); lint is a must-run gate for deletion-type changes (an unused import = an auto-detector for "not fully removed").

## [0.20.0-beta.11] — 2026-10-02

> Hall·Room **integration tests** landed (`tests/hall-room.integration.test.ts`: HTTP-surface full chain × real-storage user journey, 9 cases); the first integration run caught and fixed a unit-test blind spot.

### Fixed

- **rooms-get merged view hardcoding source `pre-registered`** (introduced in beta.4): when registry entries were merged into the count list the source was written fixed, so an adopted (source=grown) entry always wore the ⭐ pre-registered badge in the panel count chips — identity distortion. Now it uses the entry's real source (⭐ belongs only to pre-registered; adoption shows grown). Cause of the unit-test blind spot: the rooms-registry unit tests only tested the store layer, and no one asserted the source of a grown entry on the endpoint's merged row.

### Tests

- `hall-room.integration.test.ts`: empty-table self-grown count → two-level registration / illegal slug rejection → adoption → export three kinds → merge dryRun zero-write → run for real (backup to disk / retirement row rewrite / metadata preservation / scene recompute enqueue source='room-merge') → rename aliases → retire/restore → big-class 200 cap + small-class not counting against quota → corrupt read-only degrade red line (rooms-get not blocking, disk not written back).

## [0.20.0-beta.10] — 2026-10-02

> **Full removal of longtask (long-task mode)**: this family's home was on the context-compression side ("suggest starting compaction" is its domain), pm carried it by mistake — beta.8 removed the floating ball, this version removes the remaining backend. pm returns to the pure memory domain. Should "immediately distill the tail" and the like be needed later, redesign it from pm's own standpoint and re-charter it.

### Removed

- **Endpoints `longtask-hint-get` / `longtask-compress-tail`** (contract keys 48 → 46) and the `compressTailTurns` / debounced ruminate loop: context metering (`ContextUsageStore`), todo drift detection (`TodoRefStore`), the suggestion decision — all removed together; `hooks/long-task.ts`, `store/context-usage.ts`, `store/todo-ref.ts` three files deleted (including the todo/write-event declare module augmentation).
- **The `cfg.longTask.*` config block** (defaults + two Schema sites): longTask keys in old config files are ignored by the schema, no migration needed.
- **The session-level `longTask` flag and the tail-compression watermark `lastTailCompressedTurn`** (session-modes): leftover keys in old session-modes.json are naturally ignored by the load filter.
- **`session-mode-set`'s `mode` restored to required** (that optionalization existed only for the longTask either-or); the `longTask` request/response fields deleted.
- Kept: beta.9's roomRegistry RPC wiring fix (stands on its own); the Hall management page and Room classification management surface unchanged.

## [0.20.0-beta.9] — 2026-10-02

> Fix for deps being dropped across the whole panel RPC chain: `roomRegistry` and `longTaskDeps` were lost when rpcHandler assembled sources, so panel-side Room-management / long-task endpoints always read "not assembled" (the tool surface passes them directly and was unaffected, hence tools worked since beta.4 while panel registration kept erroring).

### Fixed

- **`registerMemoryRpc`'s rpcHandler dropped `roomRegistry`/`longTask`** (introduced in beta.4): HTTP dispatch uniformly goes through `buildEndpointDeps`, but sources carried only 7 items — `rooms-get` did not send down the registry, `room-register`/`room-admin` threw "Room registry not assembled (needs a plugin reload to initialize)", `longtask-hint-get`/`longtask-compress-tail` were always disabled. Now they are sent down with sources; a regression test pins the whole HTTP surface (register → rooms-get merge → room-admin, rpc.test.ts).

## [0.20.0-beta.8] — 2026-10-02

> Remove the floating-ball UI: the floating suggestion panel's home was on the context-compression side ("suggest starting compaction" is its domain), pm carried it by mistake — the FAB shipped since beta.1 is removed in this version.

### Removed

- **Floating ball + suggestion card (`client/src/longtask-fab.ts`, shipped since beta.1)**: entirely removed, the client reverts to two surfaces — `settings.section` (memory panel) + `conversation.input.left` (tier pill), no more application-wide floating UI. The long-task mode itself (context metering / todo reference / tail turn compression) is unaffected; the `longtask-hint-get` / `longtask-compress-tail` endpoints are kept as the backend surface, and the long-task toggle and manual-compaction entry will land in the memory settings section at finalize time.

## [0.20.0-beta.7] — 2026-10-02

> Room classification management third voyage (the **management-panel volume**): a dedicated "Hall" tab, hall (big class) + room (small class) managed together — manually viewing/managing Rooms no longer has to borrow the agent tool.

### Added

- **The "Hall" management tab** (after "Scene"): a hall grouping tree — `major/minor` go under their prefix big-class, a standalone slug forms its own hall (it is both a hall and the only room under it); the hall header row aggregates counts + a one-click "+small class" (pre-filled `hall/`); room rows show ⭐pre-registered / source / state / aliases / counts, retired greyed out. The UI terms Hall/Room are the grouping view, unrelated to Wing (the `metadata.hall` domain) and to cognition hall (ADR-0020 §7 disambiguation).
- **Full-operation UI entry (high-privilege memoryMutate gate)**: two-level slug registration (a controlled form, placeholder `dsh-plugin` / `dsh-plugin/merge`); self-grown slug **adoption** (`source=grown`); **rename/merge** via the new RPC — dryRun preview (affected count + samples) → "confirm run", the same orchestration as the memory_room_admin tool (auto-backup before execution + scene recompute enqueued on completion); retire/restore one click (restore has no second confirm, retire does confirm); a per-room record-list CSV export; vocabulary / orphan export consolidated onto this page; merge/rename carry an "execute when rumination is idle" hint.
- **New endpoint `dsh-memory/room-admin`** (merge/rename/retire; memoryMutate gate, endpoint-side throw semantics): contract keys 47 → 48. `rooms-export` gains `kind='records'` (export a record list by Room, `tag` required); `room-register` gains an optional `source` (adoption passes `grown`).
- The memory Tab Room block slimmed: the management sub-panel removed (orphan export moved to the header row), the hint points to the Hall page.

### Fixed

- The `rooms-export` records branch kind type narrowing (TS2322) and a garbled historical error string; the CHANGELOG beta.1-beta.5 duplicate header line fix.

## [0.20.0-beta.6] — 2026-10-01

### Fixed

- **Annotator vocabulary wired to the registry (beta.5's missing item completed)**: beta.5's merge/rename/retire landed, but the candidate annotator's (`annotateOrphanCandidates`) vocabulary was still a pure self-grown aggregate — pre-registered Rooms could not enter candidates at all. Now OrphanAnnotateIO carries a registry: the merged vocabulary = registry entries ordered first (count=0, with label/description) + the self-grown directory, capped at 120; both the ruminate and memory_room_admin annotate paths pass the argument. **Pre-registered Rooms now genuinely influence candidate annotation.**

## [0.20.0-beta.5] — 2026-10-01

> Room classification management second voyage (the **destructive surface**). dryRun defaults to true — merge/rename preview the impact first, run only after confirmation; auto-backup to `rooms-merge-backups/` before execution.

### Added

- **Room registry two-level system**: slugs support a `major` or `major/minor` two-level shape (e.g. `dsh-plugin`, `dsh-plugin/merge`); **big-class cap 200**, small-class subdivisions do not count against the big-class quota (an overall insurance of 2000). The isTag vocabulary is not loosened (slash is only allowed at the registry layer).
- **merge/rename/retire (tool `memory_room_admin`, high-privilege)**: merge rewrites the tags of all matching records via a cursor (re-read-merge-write before writing, keys preserved across roomCandidates/roomReview/hall/anchors etc.; includes already-retired rows, consistent with the count definition); rename = 1:1 merge + registry rename (aliases absorb the old name); retire is vocabulary retirement only (existing data untouched). merge/rename running concurrently with rumination overwrite each other — stagger them (both the tool hint and ADR-0020 declare this).
- **Rewrite-safety trio**: dryRun by default returns only affected + preview with zero writes; auto-backup matching records to `rooms-merge-backups/<ts>-<slug>.json` before running; on completion auto `invalidateRooms` + enqueue scene recompute by affected (family, scene) (`source='room-merge'`).
- **Panel Room management sub-panel** (appears after high-privilege is enabled): a registration form (slug/name/description, via the new RPC `room-register`), orphan-list export; merge/retirement suggestions go through the agent tool (dryRun preview is more detailed).
- Endpoint surface 46 → 47 (`room-register`).

## [0.20.0-beta.4] — 2026-10-01

> Room classification management first voyage (the **zero-drift surface**): an empty registry = behavior byte-identical to beta.3. The merge/rename/retire destructive surface comes with beta.5 (dryRun default true held back one version).

### Added

- **Room registry (`rooms-registry.json` sidecar)**: pre-register curated Rooms (slug/label/description); corrupt/empty → degrade back to a pure self-grown directory, never blocking the panel or the annotator; cap 200 to prevent spam. The `rooms-get` endpoint layer merges: a registered entry enters the vocabulary even at count=0 and carries `source`/`label`, the response gains a full `registry` field (optionally read by the client).
- **Export endpoint `dsh-memory/rooms-export`** (kind=rooms|orphans, CSV direct out): rooms = registry ∪ self-grown vocabulary with counts; orphans = the active-record list with no Room binding (including candidate/recheck state columns).
- **Tool `memory_room_admin`** (action=list|register): list shows the registry + self-grown overview; register pre-registers a Room (high-privilege gate, idempotent completion) — paired with `memory_room_review`'s per-item recheck, the agent gains a full "register → pre-mark → confirm one by one" classification-management entry.
- Client: Room chips carry a "pre-registered / self-grown" source badge; orphan chips carry a pending-recheck semantics.

## [0.20.0-beta.3] — 2026-10-01

### Added

- **Record panel Room classification improvements**: ① expand/collapse (collapse = header + a preview of the top 8 high-frequency Rooms, open/close state persisted); ② full paging in the expanded state (40 per page, ◀▶ to page), replacing the old hard cut of "only the first 40 shown"; ③ **orphan memory filter** — a leading "no binding · N" chip that shows only memories with no Room binding at all (`list-records` gains an `untagged` filter channel, `rooms-get` gains `orphanCount`, same definition as the Room count); ④ filter conditions instantly visible + one-click clear. The retrieval path has the same orphan filter.

## [0.20.0-beta.2] — 2026-10-01

> dsh-0.2.0-beta channel +1: full-context rumination optimization (repo soft fence / per-project scene migration / closed loop). Packaged with longtask (see beta.1), real-machine feedback merged in.

### Added

- **Repo soft fence (ADR-0015, `recall.scopeFence.*`, default off)**: repoKey=basename(normalized cwd) computed at write time into L1 metadata (repo_key_name/repo_key_owner/applicability, DEFAULT zero backfill, not entering FTS or the snapshot hash); recall and memory_search exits soft-downrank by `this-repo`/`cross-project` (×0.2 tunable, **only downrank, never exclude**, the chat family and unattributed records are not fenced, a dedup-path sentinel guards against mis-entry). Zero drift: when off by default, the recall order sha1 roundtrips identical.
- **Per-project scene migration (L2 repo awareness + re-clustering)**: the L2 consolidation prompt sees repoKeyName/applicability — this-repo records are no longer merged into cross-project scenes; a `scene_recluster_jobs` queue + a rumination idle-tier consumer (snapshot → delete-summary projection → full rollback on failure, zero new LLM channel); after a repo attribution patch it auto-queries affected scenes by repoKey and enqueues a recompute.
- **Compaction closed loop**: a 10-minute debounced rumination after a tail-compaction enqueue succeeds (flush → L2 → L3 → relabel → re-clustering consumption), fixing the break of "compacted records stranded in the distillation bucket".

## [0.20.0-beta.1] — 2026-10-01

> The first beta-channel release of the dsh-0.2.0 line (`dsh-0.2.0-beta` tag): long-task mode real-machine preview. Beyond the items below, this version also carries all prior main changes parked in `[Unreleased]` (activation slots / source anchors / evidence reader / memory retirement loop / three-axis conflicts etc.) — they shipped with the 0.1.7 line but the main line had no corresponding version number.

### Added

- **Long-task mode (`longTask.*`, default off) — the three-piece set for "long-running sessions": context metering, task reference, tail compression, plus a non-blocking floating suggestion panel.**
  - **Context usage (`store/context-usage.ts`)**: listens to the input side of `assistant/message`'s official `usage` (input + cache read/write), taking the **most-recent value** semantics (each round's input side already contains all history, no accumulation); zeroed and recounted after `compaction/summary`. A pure in-memory per-session Map — the first assistant message after a restart can rebuild it; persistence would only resurrect stale samples.
  - **todo reference (`store/todo-ref.ts` + `hooks/long-task.ts`)**: listens to the host's structured `todo/write` event (a full snapshot; the package types had not declared it as of 0.2.0-rc.1, so the plugin self-augments via declare module — the same precedent as §E's dsh-compaction). **Long-task sessions only**: the snapshot is flushed into one pinned `todo` slot (`SlotStore.refreshByTitle` managed refresh — repeated writes by the same subject must update in place, otherwise within the ≤8 slot cap you pile up closed-slot trails), injected residently via slot-recall — after compaction evicts the old context, the task north-star is still there. Adjacent snapshots get a lexical Jaccard drift detection (repeated writes of the same snapshot do not dilute the signal); body ≤512 bytes, truncation stated.
  - **Tail turn compression (`longtask-compress-tail` endpoint + `compressTailTurns`)**: immediately `enqueue(force:true)`-distills the most recent N turns within (compaction watermark, latest captured turn] into memory — landing the tail conversation into searchable memory right away rather than waiting for the distillation threshold. The watermark (`SessionModeStore.lastTailCompressedTurn`) only moves forward, and repeated presses are naturally idempotent; the off tier is fully invisible; un-anchored old data is only included on the first compression (watermark 0) — rather take less than re-distill.
  - **Suggestion state (`longtask-hint-get`) + floating ball (`client/src/longtask-fab.ts`)**: an ego-browser-style vanilla overlay (FAB + panel, drag / position persistence / viewport clamping), **the suggestion does not block** — the glow lights only when "context occupancy reaches `contextThresholdPct`" or "todo drift reaches `driftThreshold`" and long-task is off; inside the panel: the long-task toggle (temporary, per-session, **carries no mode** — flipping the switch does not reset the user's tier), the occupancy / drift progress bars, a manual tail-compaction button (only usable when long-task is on). Polling busy 2s / idle 5s, RPC failures silent; the seat contract is unchanged (settings.section exactly one, the body singleton occupies no seat).
  - **`session-mode-set`'s `mode` made optional**: either it or `longTask` is required — flipping only the long-task switch is no longer forced to send a tier (old clients always send mode, behavior unchanged). The response `mode` is changed back to the currently effective value.

## [0.19.0] — 2026-09-29

### Changed

- **DSH 0.2.0 adaptation (compat/0.2.0)**: peerDependencies and engines.dsh (package.json + dsh.plugin.json) moved wholesale to `>=0.2.0-rc.1 <0.2.1-0` (single-range replacement; the 0.1.7 line remains served by the compat/0.1.7 branch); the 9 dsh-* devDependencies re-pinned 0.1.1-rc.2 → 0.2.0-rc.1 and the type-only dependency `@deepseek-ai/dsh-compaction` added. Code-level adaptation to 0.2.0 host API drift: the `agent/session-start` event merged into `agent/created` (listeners made async to satisfy the serial contract); session event reads switched from `session.events` to `session.snapshotEvents()` (host deprecated synchronous full reads; degradation chain preserved); test stubs updated (projection cursor offset semantics).
- **Release metadata**: version 0.18.4 → 0.19.0; publishConfig.tag `dsh-0.1.7` → `dsh-0.2.0`; dsh.plugin.json version → `0.19.0-dsh0.2.0.1`.

## [0.17.0-dsh0.1.7.1] — 2026-09-25

> First release of the **host 0.1.7** compatibility line (dist-tag `dsh-0.1.7`, based on main @ 85d9b05). **Requires host ≥0.1.7-rc.1**; hosts 0.1.5 / 0.1.6 should stay on the `dsh-0.1.5` tag. Contains everything from main plus the adaptation below.

### Changed

- **Runtime toggles moved into a Config volatile section (0.1.7 declarative settings).** Host 0.1.7 removed both generations of imperative registration APIs (`settings.register` / `installSection`). The runtime toggles (master/capture/distill/recall, distill route chains, remote-embedding overrides, write-delete gate — 20 keys) are now carried by a whole-section `.volatile()` on `memorySchema.live`: the host projects volatile fields into a settings form automatically, and runtime changes flow through `ctx.settings.update` → configEditor → profile patch → loader volatile-only commit (no plugin remount). The `LiveSettingsHandle` contract is unchanged; RPC and all consumers untouched. The plugin ships its own custom settings page, so the host's auto-generated form page is suppressed (`suppressAutoSettingsForm`).
- **⚠️ Old setting values do not migrate automatically**: the legacy `dsh-memory` section in `settings.yaml` holds flat top-level keys that do not match the new `live.*` paths (and its boolean `conflictFreeze` collides with the same-named object section in the new Config), so the host importer rejects the whole section. After upgrading, hand-write the old values into the profile patch as `- id: dsh-memory / config: { live: {…} }` (key names are identical to the old namespace, just one `live.` level deeper).
- devDeps bumped to the 0.1.7 stack (cordis 4.0.4 / schemastery 3.18.4 / cordis-plugin-loader 1.0.5); not shipped to consumers.

### Fixed

- **Silent first-write loss regression**: lock files are created before the write; when the target's parent directory did not exist yet, `open('wx')` failed with ENOENT and stores swallowed it as a warn. `rmwJson` now `ensureDir`s before acquiring the lock (included from the main line).
- Also includes everything from the main line: file-layer hardening (atomic writes / read-side classification / version fail-closed / file locking / path safety — see [Unreleased] entries).

## [0.18.4] — 2026-09-28

### Added

- **Crash recovery (§A)**: a turn interrupted by a host crash was previously lost forever with the in-memory capture buffer (the resume cold-start floor discarded all history). On `agent/session-start(resume)` the plugin now reconciles against the host's persisted event log: with the max L0-persisted turn as watermark it recovers complete trailing turns (cap 2; crash-orphaned turns are closed by the host with `turn/end{reason:'interrupted'}` — 98 instances found on this machine). Idempotency = watermark + per-turn existence check; when host read services are unavailable it degrades stepwise (`sessionQuery.readSession` → `sessionPersistence.readFrom` → current behavior + one-time notice), always fail-open and never blocking session startup.
- **Payload redaction (§C, `capture.redactSecrets`, default on)**: the capture boundary replaces 8 classes of secrets (PEM keys / Authorization headers / Bearer & JWT / Cookies / vendor API key shapes / emails / ≥9-digit numbers with dates excluded / high-entropy IDs) with typed `[REDACTED:<KIND>]` placeholders — a single choke point covering L0 JSONL, L0 SQLite, distill input and manual `memory_add`/`memory_import`. Safe values (`example` / `$VAR` / `${{…}}`) are kept; placeholders preserve the category so keyword search still matches. Note: once enabled the original L0 text is changed (rebuild cannot recover it); `false` restores plaintext.
- **Distill prompt anti-injection (§B)**: all six distill prompt files (L1 extract ×3 / L1 dedup ×3 / L2 scene ×2 / L3 persona ×2 / graph projection / reconcile) now carry a "content boundary (anti-injection)" declaration plus data-delimiter notes — conversation text, existing memory pools and scene contents embedded in prompts are data, not instructions, so instruction-like text in conversations can no longer hijack distillation, dedup or adjudication. Decision vocabularies and output contracts are unchanged.

### Improved

- **Injection acknowledgment (§D)**: recall injection no longer marks the dedupe store on return; it is now a two-phase "pending → log receipt" — the mark happens only when the host actually writes the injected message into the session log (`user/message` with the `plugin:memory` signature and stable id). Injections overwritten or cancelled no longer suppress memories (they can be re-injected next turn); after 5 minutes without a receipt the mark is applied anyway (guards against an ack-chain failure disabling dedupe), unconfirmed-expired entries are dropped.
- **Compaction-aware re-injection (§E)**: after `compaction/end` (no error), the session's next turn performs one targeted enhanced recall — dedupe suppression is skipped (compaction evicted prior injections from context), the persona section is re-delivered immediately, and the occupancy ledger resets; consumed on use. The existing compact/clear full reset remains as a fallback; both paths are idempotent.
- **Structured trace (§F, `trace.*`)**: recall and distill events are persisted as daily JSONL under `<dataDir>/trace/` (14-day retention by default; 5 MB per-day cap with a marker). Recall events carry a query fingerprint (metadata-only by default: length + sha256; `trace.captureContent` stores the text ≤200 chars), hit/injected ids, scores, latency and four outcomes; distill events carry runId, the six-value decision aggregation (same source as `l1_receipts`, cross-auditable), latency and success. New `dsh-memory/trace-tail` endpoint; the Log tab gains a three-source switch (system log / recall trace / distill trace).

## [0.18.2] — 2026-09-27

### Fixed

- **Session format v4 signature adaptation (host >= 0.1.7-rc.1)**: the two memory-recall injection sites (cross-session recall in `hooks/recall.ts`, slot persistent injection in `hooks/slot-recall.ts`) no longer use the legacy signature `source: { kind: 'plugin', plugin: 'memory', form: 'recall' }` that the v4 host rejects (`SessionFormatError`, whole round fails — the source of "error on memory recall"). They now use the producer-owned `{ kind: 'plugin:memory', form: 'recall' }`. `form`, content and timing unchanged. Evidence: `source()` in `@deepseek-ai/dsh-session-format-v3-to-v4@0.1.7-rc.2` only checks that kind is non-empty and not `'plugin'`; companion fields are not validated.
- **Dual-shape read side**: the recall-share signature predicate `isOwnRecallSource` accepts both the new signature and legacy v3 rows — fixing only the write side would silently zero the "memory recall share" in the occupancy panel. `MessageSourceMap` is augmented via module merging to register `plugin:memory` (dsh-llm 0.1.7's map is `user|model|tool|'system-prompt'` with no plugin catch-all; merge-extensible per producer).
- **tool-result v4 native adaptation (N1)**: evidence text reading in `store/evidence-source.ts` gains a native branch (v4 first-class `role:'tool'` message: content is text/reasoning blocks directly, `isError` at message top level; the host's `assertBlock` hard-rejects legacy `tool-result` wrapper blocks). The legacy block-descend path is kept for historical logs — otherwise evidence text would be silently empty on v4. The isError guard in `projection/slots.ts` is natively adapted as well.

## [Unreleased]

### Added

- **Source anchors (R7) — a memory can now be traced back to a real position in the session.** Until now the traceability chain was broken: L1 carried `source_message_ids`, but those are **L0 message ids** (`msg_<epoch_ms>_<hex>`) while the L0 table had no `turn`/`step` columns, and the id list was never written to the retrieval DB at all (the store kept only `metadata`, silently dropping the field). Result: **no memory could be located in the original conversation**.
  - `l0_conversations` gains `turn`/`step` columns (idempotent `ALTER TABLE`; old rows stay NULL = "no anchor", never back-filled with a guess) plus an `(session_id, turn)` index.
  - The capture hook now folds `step/start`, so `user/message` events — which do not carry `step` in the kernel payload — still get their **same-turn** coordinate. `assistant/message` uses the `{turn, step}` it already carries. Messages before the first `step/start` keep `step` empty on purpose: **a missing coordinate is never invented.**
  - Anchors live under the reserved `metadata_json` key `dsh_source_anchors` (rendered as `t12 s3` in the UI). No new column, no disk-contract change. Both the fresh-store path and the **merge/update** path carry anchors — otherwise a single merge would lose the coordinate.
  - New host API `MemoryDb.l0ByAnchor(sessionId, turn, step?)` fetches L0 messages **by coordinate** instead of by recency; this is the single read entry point for the upcoming evidence reader.
- **The records panel now shows the source anchor** where it previously always showed a dash.

- **Memory retirement (soft delete) and a real cleanup round-trip: deleting no longer means losing data.** "Delete" used to be a **physical** delete — a mistake could only be undone by hand from the `records/*.jsonl` fact source. Deletion now has two tiers, and **the reversible one is the default**.
  - **Retirement (soft delete)**: the main-table row is kept, `valid_to` is closed, and a supersede marker is written (reserved `metadata` key `dsh_superseded`, carrying time / reason / verdict / conflict-pair id). Only the `l1_fts` and `l1_vec` rows are dropped. **The retrieval SQL is untouched** — zero query drift. All three retirement paths (conflict verdict / dedup supersede via `update`·`merge` / manual delete) **share one primitive**, so "delete" means the same thing everywhere.
  - **Endpoints 33 → 38**: `records-retired` / `records-restore` / `cleanup-retired` / `snapshots-list` / `snapshot-restore`. Three lists (the `contract.ts` map, the `MEMORY_ENDPOINTS` allow-list in `stats.ts`, and the dispatcher `case` table) plus the endpoint-count assertion were updated together — missing any one makes an endpoint permanently 404 while the client `rpc` catch swallows the error silently and the whole panel block disappears.
  - **`memory_delete` now retires 1 record by default** (was 3) and gained an exact `ids` path that skips semantic matching. The old semantic top-N batch delete **actually removed two unrelated real memories** during testing: precision has to come from exact ids, not from similarity.
  - **Physical cleanup defaults to dry-run**: omitting `dryRun` means `true`. Even when explicitly executed it first writes a **full-library snapshot**, verifies it **by content hash**, and aborts with zero deletions on any mismatch. To make that impossible to bypass, `deleteL1Batch` was reduced to a **single caller** (`exportThenPurge`), pinned by a source-level guard test — "there is no physical-delete path that skips the export" is now a structural fact rather than a convention.
  - **The return ticket was missing.** `restoreL1Snapshot` had **no production caller at all**, so "export before cleanup" was only half true: the export existed, the way back did not. `snapshots-list` / `snapshot-restore` now wire it up — snapshot **directory names only** (paths and `..` are rejected), dry-run by default, and `stillRetired` reported honestly. That field is not optional: cleanup only ever removes **already-retired** records and the snapshot is taken **before** deletion, so every record it can bring back carries a retirement marker. **Back in the main table ≠ back in recall**, and staying silent about it makes people believe recovery finished. Pass `unretire: true` for a genuine one-call rollback (it reuses the existing `restore`, no new write path).
  - **Panel**: the records tab gained a collapsed "retired (recoverable)" section that only fetches when expanded, and delete confirmations now state that the action is reversible. **Physical cleanup deliberately has no panel entry** — irreversible actions stay on the RPC/model surface.
- **§C conflict freeze: same-batch contradictions can now be frozen (fixing "the only thing the model ever says is exactly what gets rejected").** Investigation showed that `validateConflictPair`'s third condition required the other side to be a known record from the candidate pool — and **ids of memories created in the same batch are not in it** (they were just generated and are not stored yet). So the most typical "the machine cannot decide" case, two fresh contradictory memories in one batch, was **necessarily rejected and fell back to `store`** even when the model correctly emitted `conflict`. Evidence: the model emits it 7/7 at the model level, yet that hop never reached the database (`conflict_pending` has had 0 rows since the DB was created, and `conflict` receipts are 0 across `store 381 / merge 204 / update 172 / skip 7`). Fix: `validateConflictPair` takes an optional `batchIds` (omitted = previous behaviour) while still requiring exactly one side to be the current record, which keeps pairing unique; plus a queue-full guard so that **a loser belonging to the current batch is never auto-resolved** (otherwise freshly extracted output would be retired immediately with nobody informed) — it is simply not parked and stored as usual.

- **§C conflict freeze now understands the "three time axes": a content contradiction that is ordered in time is no longer always handed to a human.** A memory already carried three non-substitutable time axes (record time `createdAt/updatedAt`, fact validity `validFrom/validTo`, persistence `persistence`), yet conflict detection only used record time — the detector could not see validity or persistence when deciding `conflict`, so "an old fact was superseded by a new one" was routinely parked for a human; and the verdict panel showed only the two texts, leaving people to decide blind. Both ends of the freeze now carry the axes:
  - **Detection side**: with freeze **on**, the unified candidate pool passes each memory's `valid_from_ms` / `valid_to_ms` / `persistence` to the detector, and the `conflict` action clause gained a "three-axis first pass" — when content contradicts, compare validity and persistence first, and when one side has expired or is clearly later, prefer `update` / `merge` over `conflict`. **The three keys and the clause are both gated by `conflictFreeze`**: in the closed state the user prompt is **byte-identical** to the pre-change one (see Fixed below and [ADR-0012](./docs/adr/0012-conflict-3axis-advisory-time-axes.md)).
  - **Verdict side**: `ConflictPairView` gained optional `winner_*` / `loser_*` axis fields (backwards compatible); the pending list and its rendering attach a "valid from / valid to, persistence" comparison to each pair, so a person can see at a glance which side is newer and which has expired.
  - The machine **still does not auto-adjudicate**: the axes are advisory facts only, and the final verdict is still written by a human (or by the safety valve on timeout / full queue) — `ConflictResolution` values are unchanged.

### Fixed

- **Closed-state prompts silently gained the three axis fields (affects deployments with freeze off — the default).** The first version injected `valid_from_ms` / `valid_to_ms` / `persistence` into the candidate pool **unconditionally**, while that LLM call only read the switch for the system prompt — so with `conflictFreeze=false` (the deployment default) the model saw 3 extra keys per candidate, **explained by no clause at all**: extra tokens and a changed input. The keys are now gated by `conflictFreeze`, so the closed-state user prompt is **byte-identical** to the pre-change one, and the criterion was upgraded from "does not contain substring X" to a **sha1 golden anchor plus reverse verification** (breaking the gate turns that case red).
- **The panel reported "conflict freeze is off" while the switch was clearly on.** The `conflicts` / `conflict-resolve` endpoints read the **static deployment config** `cfg.conflictFreeze.enabled`, whereas the panel writes the **live runtime setting**. The deployment default is always `false`, so with the switch on and `true` persisted to `settings.yaml` the page still said it was off. It now resolves through `effectiveCfg(cfg, live)`, the same resolution the dedup pipeline uses: there is exactly **one** source of truth, and the read and write sides must see the same state — otherwise you get "the list says it is on while the verdict says it is off".
- **`dsh-memory/embedding-reindex` was declared but permanently 404.** The endpoint existed in the contract yet was missing from both the `MEMORY_ENDPOINTS` allow-list and the dispatcher `case` table, and `startReindex()` was **dead code** — which is why the settings "vector index" block only ever offered Cancel and never Start. Allow-list, `case`, and tests added.
- **`UiRecord.sourceMessageIds` was a dead field.** It read a column `l1_records` never had, so it always resolved to `[]` and the panel's source row **never rendered**. Replaced by `sourceAnchors`, which reads real data.

## [0.12.0] — 2026-09-17

### Added

- **Manual vector-index rebuild (`dsh-memory/embedding-reindex` + the "Vector index" block in settings).** A rebuild previously had exactly two triggers: the `db.init` change-detection chain at startup, and the periodic backfill that fills in missing vectors — **there was no manual entry point**. The settings page showed only "Cancel" (and only while a rebuild was already running): no "Start", no count of what was embedded versus outstanding.
  - **Endpoint surface 31 → 32.** New `EmbeddingReindexStartResponse` (`{accepted:true}`). **Accepting returns immediately and does not carry progress** — the client keeps polling `reindex` on `embedding-state-get`. Two progress vocabularies eventually disagree, so there is deliberately only one. All four places were updated together (`contract.ts` maps / the `MEMORY_ENDPOINTS` allowlist / the dispatcher `case` / the endpoint-count assertion) — **missing any one pins the endpoint at a permanent 404**, and since the client `rpc` catch swallows that silently, the whole panel just vanishes.
  - **`EmbeddingStateView` gained `vectors`**: `embedded` / `total` / `missing` / `skipped` for L1 and L0, which is where "X of Y embedded" comes from. The db layer's **`-1` sentinel passes through verbatim** — "vector capability unavailable" and "nothing embedded yet" must stay two different sentences; collapsing them into one number sends the user to click a button that can never respond.

### Fixed

- **Rebuild requests that would be accepted but never actually run are now rejected.** The first line of `L1Store.reindex` / `L0Store.reindex` **silently short-circuits** to `0/0/0` when vector capability is not ready. Ungated, the UI would report "rebuild complete, nothing outstanding" while the rebuild **never started**. That trap was already documented at `src/index.ts:240`, but only for the startup chain; the manual entry point was a new hole. `startReindex()` hoists all five gates, each with an **actionable** message: unloaded / already running / source switch holds the lock / **embedding source off** (`currentInfo` empty) / **service not ready**. ("Turn it on first" and "wait a bit" are different instructions and must not be merged.) This required a `vectorsReady()` accessor on both stores — `helper` is private, so nothing outside could ask.
- **Incomplete `db` test double in `embedding-subsystem.test.ts`.** It carried only `swapProvider` / `markEmbeddingSynced` and bypassed type checking via `as never`, so the gap never surfaced; once `snapshot()` began including vector counts it crashed (`getVecSkipSet is not a function`). **The double was completed rather than making `vectorCounts` defensive**: the signature declares a full `MemoryDb`, and swallowing missing methods swallows real wiring errors with them.

### Tests

- 5 new cases: rejected when off / rejected when not ready / accepted and drives L1+L0 with an immediate concurrent rejection / rejected after unload / `snapshot` count semantics. **Every rejection path asserts both "throws" and "downstream never called"** — asserting only the throw would let an implementation that calls downstream *and then* throws pass.
- **Falsified**: temporarily removing the readiness guard turns `向量能力未就绪 → 拒绝` red (`expected [Function] to throw an error`); restored and green again.
- Full suite **39 files / 403 cases**; `typecheck` (three tsconfigs), `build` and `smoke` all green.

## [Unreleased]

### Added

- **§E Storage scope `scope` (visibility range, orthogonal to `family`)**. Until now every project shared one memory store: `work`-family memories distilled in project A were recalled in project B. New `scope` setting (`global` default / `workspace`), **orthogonal** to `family` — `family` answers "what kind of content is this", `scope` answers "how far should it be visible". "In `workspace` mode the `work` family is isolated per workspace while `chat` stays global" is a **default, not a derivation rule** (personal memories are meant to cross projects; contamination lives between projects).
  - **Zero drift is constructed, not compared**: when `cfg.scope` is not `workspace`, the shared `scopeFilterOf` always returns `undefined` (= no filtering), so no call site can accidentally pass a workspace id. Existing deployments (key absent) behave **byte-identically**.
  - **Isolation sits on the same layer as family isolation**: not just the retrieval exit — **dedup candidate recall** is filtered too. The candidate pool decides the next dedup decision; leaving it cross-workspace produces memories that are "invisible in project B yet already decided project A's fate", which is worse than no isolation ([`ADR-0008`](./docs/adr/0008-storage-scope-vs-family.md)). The graph lane filters on the **source record's** ownership at the same layer; all write paths share one `resolveRecordScope`.
  - **The workspace identifier is the canonical cwd, not the host's `dsh-workspace` `WorkspaceId` (uuid)**: same header channel as §A's `parentSession`, synchronously available; declaring `inject` would fail the whole plugin tree on hosts lacking the service; the host's own membership rule is "session header's canonical cwd == workspace path"; a uuid requires a *registered* workspace, so unregistered directories would silently lose isolation. Known boundary: **symlinks are not resolved**, which over-isolates (the safe direction) rather than leaking ([`ADR-0009`](./docs/adr/0009-workspace-identity-source.md)).
  - **Migration labels ownership only, never moves or deletes**: `l1_records` / `l1_fts` each gain `scope` + `workspace_id`; existing data is graded `global` by the `ALTER` default — row count, id, content and created_time stay byte-identical.
  - **Two real defects caught during execution**: ① an FTS rebuild backfill that dropped scope would **silently erase isolation** (its per-row `catch` swallows the column-count mismatch, leaving `count=0` and an empty index); ② a missing **shape normalization** on the write side meant memories could be written and then be unreachable (retrieval passes a normalized lower-case path while the store kept the caller's upper-case string). Both were caught by end-to-end tests and mutation probes.
- **§F Graph node vector column `graph_node_vec` (storage and degradation groundwork)**. The graph only had lexical weighted scoring, so semantically equivalent but literally different entities ("云深处" vs "DeepRobotics") could not resolve to each other. Adds a vec0 virtual table **same-pattern** as `l1_vec` (one shared encoding, one `float[N] distance_metric=cosine` declaration); dimensions **reuse** the existing capability probe rather than adding a second one.
  - **Degradation is absorbed in an inner `try/catch`**: a missing vec0 makes table creation throw, and if that reached `GraphStore.init`'s outer catch the graph would degrade from "vector lane unavailable" to "**the entire graph domain unavailable**", taking lexical retrieval, projection and adjudication with it ([`ADR-0011`](./docs/adr/0011-graph-node-vector-storage-and-degradation.md)).
  - **This wave ships a door, not a producer or consumer**: projection does not yet compute embeddings. Recorded as incomplete — it is §F's starting point, not its end.

- **§B L1 decision-receipt chain (traceability infrastructure)**. Every L1 record is the *result* of a dedup decision (store / update / merge / skip), but the decision itself left no trace — you could see the outcome, never what it was based on. New `l1_receipts` table records one receipt per decision (`run_id` / `record_id` / `kind` / **a sha256 digest of the ordered candidate pool** / `decided_at`), with the new **`memory_receipts`** tool and **`dsh-memory/receipts`** RPC endpoint for **two-dimensional backtracking** (by record or by run; both = AND). Receipts must exist *before* the event — input snapshots **cannot be backfilled**, so this shipped as a prerequisite rather than waiting for a symptom ([ADR-0006](./docs/adr/0006-l1-decision-receipts.md)).
  - Retention is **by run count** (`RECEIPTS_MAX_RUNS = 1000`) — a time window **cannot bound the row count**. Trimming is **per run, not per row**: cutting rows yields *half batches*, which produce conclusions that look complete but silently omit entries — worse than finding nothing.
  - Hard line: trimming **touches `l1_receipts` only, never `l1_records`** (discardable observation data vs. the user's source of truth).
  - Failure isolation: receipts are a side channel — a write failure logs a warning and **never interrupts L1 distillation**.

- **§C conflict freeze (opt-in, off by default)**. The dedup **action vocabulary** was `store` / `update` / `merge` / `skip` — so the "conflict detector" adjudicated contradictions itself (`update` overwrite or `merge`), with **no "stop and ask a human" option**. With `conflictFreeze.enabled`, the vocabulary gains `conflict`: when the model judges that both sides look right and it cannot tell, the pair is **parked** in `conflict_pending` — **the new memory is still stored and neither side is rewritten** — and a human adjudicates via the new **`memory_resolve_conflict`** tool (RPC: `dsh-memory/conflict-resolve`) with `winner` / `loser` / `both`.
  - **Freeze is not "block the write", it is "do not auto-adjudicate"** — the former loses information, which is worse than the problem it solves.
  - **Safety valves**: `maxPending` (queue cap) and `timeoutDays` (timeout fallback). The semantics are "**stop taking new ones**", not "quietly delete old ones" — auto-settled pairs **are still written to the queue** with `resolution = auto`, distinguishable from a human verdict.
  - **Graph side**: nodes whose sources hit a frozen record are marked `disputed` (an existing status; still a retrieval candidate, i.e. "recalled as usual but visibly contested"). The mark is a **derived sync**, not a one-way flag: adjudication **cancels** the dispute, and a one-way flag would leave resolved nodes stuck at `disputed` — a derived graph lying about the facts.
  - **Zero drift**: while off, the dedup prompt is **byte-identical** to before. This is **structural** (the off path returns the base constant directly), not a manual diff ([ADR-0010](./docs/adr/0010-conflict-freeze-default-off-and-timeout.md)).

### Changed

- **New settings** `conflictFreeze.enabled` (off) / `conflictFreeze.maxPending` (100) / `conflictFreeze.timeoutDays` (30; `0` = no timeout fallback). **New endpoints** `dsh-memory/receipts` and `dsh-memory/conflict-resolve` (endpoint surface 26 → 28).
- **`L1ReceiptKind` gains `conflict`**. Extending an action vocabulary requires checking **every consumer of that vocabulary** (receipt normalisation, stats logs, rendered text, schema descriptions) — measured during this work: a missed registration recorded "the model **explicitly** said it cannot tell" as `skip_missing` ("the model **did not answer**"), and since §C's auditability depends **entirely** on the receipt chain, the audit conclusion was the exact opposite of the facts.

### Fixed

- **Unrecognised actions silently absorbed by the fallback branch.** The apply loop in `pipeline/l1.ts` branches explicitly only on `store` / `skip`; **every other action falls through to the update/merge branch**. A `conflict` decision carries no `target_ids` by design, so `targets=[]` and the record was appended as a "merged product that replaced 0 rows" with `version = 1`. **No error, no data loss — the only trace was a version number**, i.e. `conflict` had been silently downgraded to merge/update: exactly the behaviour §C exists to remove. **Fix**: an explicit `conflict` branch; when validation fails or the switch is off it falls back to `store`, never to the fallback branch.
- **The endpoint gate was a hand-copied list.** `tests/contract-keys.test.ts` duplicated the real registry instead of importing it, so both assertions were self-consistent with the copy. When §B added `receipts` the real registry went to 27 while the copy stayed at 26 and the count assertion stayed at `toBe(26)` — it went green regardless. Adding `conflict-resolve` this round **still** went green. **Fix**: assert the local list equals `MEMORY_ENDPOINTS` item by item.

## [0.11.0] — 2026-09-13

### Compatibility (adapted to the DSH plugin framework docs)

- **Cross-version settings registration (0.1.1-rc.2 ~ 0.1.5-rc.2)**. `src/settings.ts` previously **value-imported** `settingsNamespace()` from `@deepseek-ai/dsh-settings`, an export that v0.1.3+ removed — on newer hosts the module fails at load time with `Failed to load plugins`, taking down the whole plugin tree. Now:
  - The namespace is the string literal `'dsh-memory'` (the browser half only reads the raw string; equivalent on old and new hosts). Only type imports remain (erased at compile time, no load risk).
  - Registration uses a three-way runtime branch: prefer `settings.register()` (present in every target version; returns a get/watch/update scope used by the live toggles and UI writes); fall back to an `settings.installSection()` bridge (v0.1.2+ service surface, only when `register` is absent; runtime writes reject with a business error); if neither exists, degrade to always-on — the "settings failure must never take down the host" rule is unchanged.
  - `SettingsScope` is now a local structural type, no longer tied to package-level type exports.
- **Added `dsh.plugin.json`** (DSH discovery manifest: id / `engines.dsh` `>=0.1.1-rc.2 <0.2.0-0` / components pointing at `dist/` artifacts), aligned with the `dsh-plugin-template` standard file structure.
- **`@deepseek-ai/dsh-*` peerDependencies are now optional with widened ranges** (`^0.1.1-rc.2 || ^0.1.2-rc.1 || ^0.1.3-rc.1 || ^0.1.5-rc.2`); `@deepseek-ai/cordis` stays required — per awesome-dsh-plugin submission requirement B.3.
- **Added `screenshots.json`** (8 entries referencing `assets/img/`) for the submission card.

### Changed

- `package.json` version bumped to 0.11.0; npm `files` adds `dsh.plugin.json` (`screenshots.json` stays git-only per the awesome-dsh-plugin probe convention, not shipped in the npm package).

### Pending field verification

- The `conversation.input.left` / `settings.section` slots and the Session V3 `session.surface.nodes` semantics (occupancy estimate) on v0.1.5-rc.2 are not yet field-tested; see the compatibility matrix in the README.
