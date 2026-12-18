# Architecture & Design Decisions (`DESIGN.md`)

## 1. Same Issue — How Two Reports Are Matched

### Chosen Approach
Reports flow through a deterministic, app-agnostic pipeline (`normalizer.ts` -> `fingerprinter.ts` -> `matcher.ts`):

1. **Structural Normalization**:
   - Excludes known runtime/framework prefixes (`java.*`, `kotlin.*`, `android.*`, `androidx.*`, `kotlinx.coroutines.*`, `okhttp3.*`, `retrofit2.*`, etc.) to isolate app frames, while preserving non-boilerplate library frames (`JsonUtf8Reader`, `TransactionTooLargeException`, `RecyclerView`) for framework-only traces.
   - Strips line numbers and compiler lambda suffixes (`$onTextChanged$1` -> `$onTextChanged`), collapses adjacent recursion cycles (`StackOverflowError`), and orders `Caused by:` blocks deepest-first so wrapped exceptions expose their root cause (`Suppressed:` blocks are excluded from primary identity).
   - Replaces volatile tokens (UUIDs, hex hashes, byte sizes, view bounds, query parameter values, JSON indices `[*]`, dates, locale/pack slugs) while **keeping structural discriminators** (HTTP status `401` vs `500`, URL paths `/v2/me` vs `/v2/entries`, JSON field paths, parse index offsets `at index 0` vs `at index 19`, and `ComponentInfo` activities).
2. **Tier-1 Exact (`exact_fp`)**: SHA-256 of `(primaryException, rootException, messageShape, appFrameChain)` (or meaningful framework frames + embedded app hints).
3. **Tier-2 Variant (`variant_fp`, `tail`, `unwrapped`)**: Matches converging OOM leaf paths (`ImageLoader.readAll|decode|scale` sharing >=3 trailing app frames), concurrency/DAO siblings (`EntryDao_Impl.insert|update`, `EntryCache.prune`), and unwrapped root causes.
4. **Tier-3 Indexed Similarity (`similarity`, threshold `>= 0.78`)**: Retrieves up to 25 candidates via SQLite-indexed blocking keys (`blk_exc_top`, `blk_app2`, `blk_exc_cls`, `blk_cls_method`, `blk_caller`, `blk_msg`, `blk_pkg_exc`, `blk_fw`) and scores:
   `score = 0.20 * excMatch + 0.25 * msgSim + 0.40 * stackSim + 0.15 * ctxAlign`,
   where `stackSim = max(weightedLCS, contiguousSuffixMatch)` captures extracted helper frames (`FeedAdapter.bindAuthor -> bindEntry`) and moved/renamed symbols within a module. Hard guards block merges across conflicting HTTP/URL/JSON discriminators, shared utility helpers (`BaseFragment.getBinding`, `Dates.parseInstant`) with different callers, and unrelated top classes.

### Rejected Alternatives & Why
- **Top-Frame / Exception Hashing**: Merges distinct bugs sharing helpers (`BaseFragment.getBinding` in `ProfileFragment` vs `SearchFragment`) and splits OOM/DAO variants.
- **Global Fuzzy Clustering / LLMs**: O(N) scans fail to scale, cause transitive chaining, and violate offline determinism.

### Evidence
- On `labelled-sample.txt` (500 reports, 37 issues), `npm run eval` achieved **100.00% pairwise precision, 100.00% recall, 100.00% F1** (`TP=6922, FP=0, FN=0`, `37/37` exact clusters), and **100.00% F1** on both 250-report holdout halves (`35/35`, `33/33`).
- Across Weeks 1–4 (24,410 valid reports), all 40 distinct bugs grouped cleanly (`ISS-0001`–`ISS-0040`), including `ImageLoader` OOM variants (2,559 reports) and `EntryDao_Impl` locks (1,287).

---

## 2. Importance — Measuring Current User Impact

### Chosen Approach
After every file import, `priority.ts` computes each issue's `priority_score` from current-file impact (`issue_file_presence`):

- **Active (`new`, `ongoing`, `back`)**:
  `1000 + 12*U_curr + 3*C_curr + 15*sqrt(R_curr) + 80*(C_curr/R_curr) + 0.05*ln(1 + U_cum)`
- **Quiet (`quiet`)**:
  `50 + 10*ln(1 + U_cum) + 2*ln(1 + R_cum)`
- Deterministic tie-breakers: `(priority_score DESC, current_unique_users DESC, current_reports DESC, last_seen DESC, id ASC)`.

### Rejected Alternatives & Why
- **Cumulative Counts Alone**: Fixed historical issues (`quiet`) or old spikes outrank live regressions.
- **Linear Report Counts**: Single-user retry loops outweigh broad user pain. Weighting `12*U_curr` over `sqrt(R_curr)` prioritizes affected user breadth while still counting anonymous reports (`user` omitted) via `C_curr` and `R_curr`.

### Evidence
- After Week 4, `MoodWidgetRenderer.render` (`ISS-0009`: 886 W4 reports, 3,014 total, only **2 users**, `prio=4208.5`) ranks below `ExifReader.readOrientation` (`ISS-0017`: 320 W4 reports, **831 users**, `prio=5992.7`) and `FeedAdapter.bindEntry` (`ISS-0005`: 1,046 W4 reports, **2,757 users**, `prio=15863.5`). All 4 `quiet` issues (`prio` 66.6–125.3) rank below every active issue (`>=1078.1`).

---

## 3. Identity — Surviving Releases, Moves, and Renames

### Chosen Approach
1. **Surrogate Primary Key**: New issues receive a sequential persistent ID (`ISS-0001`, ...) from `app_meta.next_issue_seq` on creation only—never derived from mutable hashes.
2. **Self-Learning Alias Index (`issue_fingerprints`)**: When a new release inserts a helper (`FeedAdapter.bindAuthor -> bindEntry` in `4.3.0`), renames a class/lambda (`DraftStore.autosave` + `$onTextChanged$1` -> `DraftRepository.persistDraft` + `$onTextChanged$2`), or shifts null checks (`SyncWorker.mergeRemote` NPE -> `IllegalArgumentException`), Tier-2/3 links the report to the existing `issue_id` and records the new `exact_fp` as an alias so subsequent reports match in O(1).
3. **Limitation**: If a release simultaneously changes exception class, message, *and* every app class/method with no shared caller, stack traces lack sufficient evidence; the conservative `0.78` cutoff opens a new issue rather than risking false merges.

### Rejected Alternatives & Why
- **Fingerprint-as-ID**: Breaks ID stability whenever code lines or signatures evolve.
- **Unbounded Signature Drift**: Overwriting canonical signatures on weak matches causes transitive cluster chaining.

### Evidence
- `integrationWeeks.test.ts` confirms `FeedAdapter.bindEntry` (`ISS-0005`), `DraftStore.autosave` (`ISS-0007`), and `SyncWorker.mergeRemote` (`ISS-0018`) keep their Week-1 IDs across `4.1.0`–`4.4.0`.

---

## 4. Scale — What Breaks First at 1,000x Volume

At 1,000x volume (~6M reports/week, ~50 GB/month):

### Implemented Optimizations
- **64 KB Streaming**: `streamParseReports` keeps heap usage O(single report). `benchmarkScale.ts` ingested 50,000 reports (19.37 MB) in **5,357 ms (~9,334 reports/sec)** with **4.74 MB** heap delta.
- **Indexed Retrieval**: Covering index `(fp_type, fingerprint)` runs in **0.0105 ms/query** vs **0.8024 ms/query** full scan (**76.6x faster** at 400 issues).

### Bottlenecks at 1,000x & Mitigations
1. **SQLite Single-Writer & File Size**: 24M raw stack traces (~50 GB) and `processed_report_ids` exceed single-node B-tree memory cache and serialize behind SQLite's write lock. *Fix*: Move to partitioned PostgreSQL/ClickHouse, deduplicate identical trace blobs by `stack_hash`, and front dedup with Redis/Bloom filters.
2. **Exact `issue_users` Cardinality Storage**: Millions of distinct user rows per issue inflate disk/indexes. *Fix*: Replace exact user rows with HyperLogLog sketches per `(issue_id, window)`.
3. **Synchronous HTTP Multipart Upload**: Multi-GB uploads hit proxy timeouts. *Fix*: Direct pre-signed object-storage uploads processed by async workers with SSE progress.
