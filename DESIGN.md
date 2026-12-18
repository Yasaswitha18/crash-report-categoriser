# Architecture & Design Decisions (`DESIGN.md`)

## 1. Same Issue — How Two Reports Are Matched

### Chosen Approach
Reports flow through a deterministic, app-agnostic pipeline (`normalizer.ts` -> `fingerprinter.ts` -> `matcher.ts`) without reading any ground-truth label fields:

1. **Structural Normalization**: Excludes standard runtime/framework prefixes (`java.*`, `kotlin.*`, `android.*`, `androidx.*`, `kotlinx.coroutines.*`, `okhttp3.*`, `retrofit2.*`, etc.) to isolate app frames, while preserving non-boilerplate library frames (`JsonUtf8Reader`, `TransactionTooLargeException`, `RecyclerView`) on framework-only traces. Line numbers and numeric lambda suffixes (`$onTextChanged$1` -> `$onTextChanged`) are stripped, adjacent recursion cycles (`StackOverflowError`) collapsed, and `Caused by:` blocks ordered deepest-first (`Suppressed:` excluded from primary identity). Volatile message values (UUIDs, hex hashes, byte sizes, view bounds, query values, JSON indices `[*]`, dates, locale/pack slugs) are masked while **keeping structural discriminators** (HTTP status `401` vs `500`, URL paths, JSON field paths, parse offsets, `ComponentInfo`).
2. **Tier-1 Exact (`exact_fp`)**: SHA-256 over `(primaryException, rootException, messageShape, appFrameChain)` (or meaningful framework frames + embedded app hints).
3. **Tier-2 Variant (`variant_fp`, `tail`, `unwrapped`)**: Matches converging OOM leaf paths sharing >=3 trailing app frames, concurrency/DAO siblings (`SQLITE_BUSY`, `CONCURRENT_MOD`, `OOM`), and unwrapped causes.
4. **Tier-3 Indexed Similarity (`similarity`, threshold `>= 0.78`)**: Queries up to 25 candidates via SQLite-indexed blocking keys (`blk_exc_top`, `blk_app2`, `blk_exc_cls`, `blk_cls_method`, `blk_caller`, `blk_msg`, `blk_pkg_exc`, `blk_fw`) and scores `0.20*excMatch + 0.25*msgSim + 0.40*stackSim + 0.15*ctxAlign`, where `stackSim = max(weightedLCS, contiguousSuffixMatch)`. Hard guards block merges across conflicting HTTP/URL/JSON discriminators, shared helpers (`SHARED_ENTRY_METHOD_RE` / `SHARED_ENTRY_CLASS_RE`) with different callers, and unrelated top classes.

### Rejected Alternatives & Why
- **Top-Frame / Exception Hashing**: Merges unrelated bugs sharing helpers (`BaseFragment.getBinding`, `Dates.parseInstant`) and splits OOM/DAO variants.
- **Global Fuzzy Clustering / LLMs**: O(N) pairwise scans degrade at scale, risk transitive chaining, and violate offline determinism.

### Evidence & Limitations
- **Supplied Labelled Sample (`npm run eval`)**: On `labelled-sample.txt` (500 reports, 37 ground-truth issues), the engine achieved **100.00% pairwise precision, 100.00% recall, 100.00% F1** (`TP=6922, FP=0, FN=0`, `37/37` exact cluster match). Two 250-report **subset evaluations** of the same file (`first 250` and `second 250`, which share 31 of 37 issues) each yielded **100.00% F1** (`35/35`, `33/33`); these subsets measure slice stability rather than independent holdout validation, because `labelled-sample.txt` (and `reports-week1..4.txt`) was inspected during development and threshold tuning (`0.78`).
- **Unlabelled 4-Week Observation**: On `reports-week1.txt`–`reports-week4.txt` (24,410 valid reports), ingestion produced 40 distinct issues (`ISS-0001`–`ISS-0040`), consolidating observed OOM and lock variants without merging shared-helper callers.
- **Unfamiliar Frameworks**: Third-party libraries absent from `FRAMEWORK_PREFIXES` are treated conservatively as application frames; if several unfamiliar library frames sit above app code and shift depth across versions, similarity can drop below `0.78`. Unseen shared-helper classes outside `SHARED_ENTRY_*` rely on caller/stack divergence scoring rather than the explicit guard.

---

## 2. Importance — Measuring Current User Impact

### Chosen Approach
After every import, `priority.ts` computes `priority_score` from current-file impact (`issue_file_presence`):
- **Active (`new`, `ongoing`, `back`)**: `1000 + 12*U_curr + 3*C_curr + 15*sqrt(R_curr) + 80*(C_curr/R_curr) + 0.05*ln(1 + U_cum)`
- **Quiet (`quiet`)**: `50 + 10*ln(1 + U_cum) + 2*ln(1 + R_cum)`
- Deterministic tie-breakers: `(priority_score DESC, current_unique_users DESC, current_reports DESC, last_seen DESC, id ASC)`.

### Rejected Alternatives & Why
- **Cumulative Counts Alone / Linear Volume**: Either lets old `quiet` bugs outrank live regressions or lets single-user retry loops outweigh broad user impact. Weighting `12*U_curr` above `sqrt(R_curr)` prioritizes distinct affected users while letting anonymous reports (`user` absent) contribute via `C_curr` and `R_curr`.

### Evidence
- After Week 4, `ISS-0009` (`MoodWidgetRenderer.render`: 886 W4 reports, 3,014 cumulative, **2 users**, `prio=4208.5`) ranks below `ISS-0017` (`ExifReader.readOrientation`: 320 W4 reports, **831 users**, `prio=5992.7`) and `ISS-0005` (`FeedAdapter.bindEntry`: 1,046 W4 reports, **2,757 users**, `prio=15863.5`). All 4 `quiet` issues (`66.6–125.3`) sort below every active issue (`>=1078.1`).

---

## 3. Identity — Surviving Releases, Moves, and Renames

### Chosen Approach
1. **Surrogate Primary Key**: New issues receive a sequential persistent ID (`ISS-0001`, …) from `app_meta.next_issue_seq` only on creation—never derived from mutable hashes.
2. **Self-Learning Alias Index (`issue_fingerprints`)**: When a release inserts a helper frame, renames a method/lambda within a module, or shifts a null check (`NullPointerException` / `IllegalArgumentException`), Tier-2/3 links to the existing `issue_id` and records the new `exact_fp` alias for subsequent O(1) lookup.
3. **Limitation on Renamed Symbols**: Method renames within the same class/module are matched via domain-token Dice + `weightedLcsFrames`, and cross-package moves of the same class/method via `sameAppRoot`. However, if a release simultaneously renames both class and method across unrelated packages, or renames symbols alongside materially different messages/exceptions with no shared caller, stack traces lack safe matching evidence and the `0.78` cutoff conservatively opens a new issue.

### Rejected Alternatives & Why
- **Fingerprint-as-ID / Unbounded Signature Drift**: Either breaks ID stability on code edits or risks transitive cluster chaining across unrelated bugs.

### Evidence
- Verified in `integrationWeeks.test.ts` (synthetic 4-week refactor sequence and supplied `reports-week1..4.txt`) and `generalisation.test.ts`.

---

## 4. Scale — What Breaks First at 1,000x Volume

At 1,000x weekly volume (~6M reports/week, ~50 GB/month):

### Implemented Optimizations
- **64 KB Streaming**: `streamParseReports` holds O(single report) in RAM. `benchmarkScale.ts` ingested 50,000 synthetic reports (19.37 MB) in **5,357 ms (~9,334 reports/sec)** with **4.74 MB** heap delta.
- **Indexed Retrieval**: Covering index `(fp_type, fingerprint)` ran 500 lookups in **5.24 ms** (`0.0105 ms/query`) vs **401.19 ms** full scan (`0.8024 ms/query`, **76.6x faster** at 400 issues).

### Bottlenecks at 1,000x & Mitigations
1. **SQLite Single-Writer & File Growth**: 24M raw stack traces (~50 GB) and `processed_report_ids` exceed single-node cache and serialize behind SQLite's write lock. *Mitigation*: Partition `reports` in PostgreSQL/ClickHouse, deduplicate trace blobs by `stack_hash`, and front deduplication with Redis/Bloom filters.
2. **Exact `issue_users` Table Size**: Millions of distinct user rows per issue inflate index memory. *Mitigation*: Use HyperLogLog sketches per `(issue_id, window)`.
3. **Synchronous Multipart Uploads**: Multi-GB HTTP uploads time out. *Mitigation*: Direct object-storage pre-signed uploads processed asynchronously by workers.
