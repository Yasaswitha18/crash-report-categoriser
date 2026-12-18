# Crash Report Categoriser — BUILD_PLAN.md

## 1. Dataset Analysis Summary (Observed From Supplied Data)

Before designing the system, all supplied files in `sample-data.zip` were analyzed in a streaming pass without modifying the original archives:

| File | Size | Total Blocks | Valid Unique Reports | In-File Duplicates | Cross-File Duplicates | Invalid Reports | Reports Missing `user` | Releases |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `reports-week1.txt` | 11.6 MB | 5,598 | 5,525 | 54 | 0 | 19 | 49 | `4.1.0`, `4.2.0` |
| `reports-week2.txt` | 13.0 MB | 6,365 | 6,275 | 71 | 0 | 19 | 68 | `4.1.0`, `4.2.0`, `4.3.0` |
| `reports-week3.txt` | 13.7 MB | 6,343 | 6,272 | 52 | 0 | 19 | 60 | `4.2.0`, `4.3.0`, `4.4.0` |
| `reports-week4.txt` | 14.6 MB | 6,433 | 6,338 | 76 | 0 | 19 | 82 | `4.3.0`, `4.4.0` |
| `labelled-sample.txt` | 1.3 MB | 500 | 500 | 0 | 0 | 0 | 3 | `4.1.0`, `4.2.0` |

### Key Empirical Findings Driving Architecture
1. **Malformed & Adversarial Reports**:
   - Truncated reports mid-header or mid-field (`de`, `rel`, `devic`, `cra`, `time: 2026-11-26T03:11:`).
   - Empty report IDs (`=== report  ===`).
   - Semantically invalid timestamps (`time: yesterday`, `time: 2026-13-45T99:00:00Z` which matches a naive regex but fails real calendar validation).
   - Non-stack-trace payloads (`<html><body><h1>502 Bad Gateway</h1></body></html>`) and empty stack-trace bodies.
   - Missing required fields (`release`, `device`, `crashed`).
   - **Critical Duplicate-vs-Invalid Ordering**: In every weekly file, 12 report IDs appear twice where one copy is truncated/invalid and the other copy is valid (sometimes invalid appears *before* valid, e.g. `r_2752932b`, `r_a25f59dc`). Therefore, validity MUST be checked **before** recording an ID in `processed_report_ids` or classifying an entry as a duplicate.
2. **Trace & Bug Characteristics (`labelled-sample.txt` & Weeks 1–4)**:
   - `labelled-sample.txt` contains 500 reports across 37 distinct ground-truth `issue_id` labels (`issue-01` .. `issue-39`, with `issue-03` and `issue-16` absent from the 500-item sample). All 500 labelled reports appear in `reports-week1.txt`.
   - Stack traces range from 9 lines to 1,025 lines (`StackOverflowError` recursion in `TagTree.visit`/`TagTree.flatten`).
   - Wrapped exceptions (`Caused by:` chains up to 4 levels deep, e.g. `RuntimeException -> ExecutionException -> IOException -> SocketTimeoutException -> SocketException`) and `Suppressed:` blocks (`ENOSPC`) appear frequently.
   - Multi-line exception messages appear (e.g. `ApiException` with a JSON payload line containing a UUID `request_id`).
   - **Same bug, different traces**:
     - Line numbers vary across releases/builds (`(MoodChart.kt:102)` vs missing line `(ContinuationImpl.kt)`).
     - Dynamic message payloads: UUIDs, memory allocation bytes, RecyclerView object hashes/positions, cursor/since query parameters, dates/timestamps, entry counts, PIDs/UIDs, resource hex IDs, JSON array indices (`$.entries[37].mood`).
     - Multi-entry branching inside the same issue: e.g., `issue-29` (`OutOfMemoryError` in `ImageLoader.readAll` / `decode` / `scale` sharing `ImageLoader.decode -> ImageCache.load -> ThumbnailView.bind`), `issue-14` (`SQLiteDatabaseLockedException` across `EntryDao_Impl.insert|update -> EntryRepository.save` from `EditorViewModel` or `SyncWorker`), `issue-37` (`ConcurrentModificationException` at `EntryCache.prune` from two callers).
     - Framework-only traces (`issue-18` Moshi JSON error, `issue-25` `TransactionTooLargeException`, `issue-28` RecyclerView inconsistency with app class inside error message).
     - Cross-release code refactoring (observed in `4.3.0`):
       - Extracted helper frame inserted above existing frame: `FeedAdapter.bindEntry` -> `FeedAdapter.bindAuthor -> FeedAdapter.bindEntry`.
       - Class + method rename + lambda index increment: `DraftStore.autosave -> EditorViewModel$onTextChanged$1.invokeSuspend` -> `DraftRepository.persistDraft -> EditorViewModel$onTextChanged$2.invokeSuspend`.
       - Null-handling shift at identical site: `SyncWorker.mergeRemote` (`NullPointerException` -> `IllegalArgumentException: Required value was null.`).
   - **Different bugs sharing top frames / exceptions**:
     - Shared base/helper top frames (`BaseFragment.getBinding`: `ProfileFragment.onDestroyView` vs `SearchFragment.onResume`; `Dates.parseInstant`: `EntryDto/pullEntries` vs `BackupEntry/readEntries`; `ApiException$Companion.from`: `HTTP 401 /v2/me` vs `HTTP 500 /v2/entries`; `ReminderScheduler.schedule`: `SecurityException` vs `IllegalArgumentException`).
     - Boilerplate coroutine/handler/looper/reflection frames must not drive similarity.

---

## 2. Requirements Checklist

### Core Processing & Validation
- [x] Streaming file reads (line-by-line / chunked stream; never load whole file into RAM).
- [x] Incremental report parsing extracting ID, timestamp, release, optional user ID, device, crashed (`yes`/`no`), exception type, message, complete stack trace.
- [x] Strict validation: valid `=== report <ID> ===`, valid calendar ISO-8601 `time`, `release`, `device`, `crashed` (`yes`/`no`), and non-empty real stack trace (reject HTML/truncated garbage).
- [x] Missing `user` allowed; contributes to report count, excluded from unique user count.
- [x] Malformed records never crash parser or block subsequent valid reports.

### Duplicate Detection
- [x] Enforce global uniqueness of `report_id` across session and all previous imports via SQLite `processed_report_ids`.
- [x] Detect both in-file and cross-file duplicates.
- [x] Validate before deduplicating; invalid reports never pollute `processed_report_ids` or issues.
- [x] Accurate per-import counters: added, duplicates, invalid, issues created, duration.

### Deterministic Offline Grouping Engine
- [x] Multi-signal extraction: exception hierarchy, root-cause (`Caused by:`), normalized messages, app-vs-framework frame classification (app-agnostic, works on unseen apps), ordered stack similarity, method/class tokens.
- [x] Multi-tier matching: exact structural fingerprint -> normalized/trimmed variant fingerprint -> indexed candidate retrieval + weighted similarity scoring (handling line changes, message variance, branching helpers, extracted frames, and refactored class/method names).
- [x] Anti-chaining / anti-over-merge safeguards: prevent merging on shared exceptions or generic framework/base helpers when callers or error semantics diverge.
- [x] Historical fingerprint/alias persistence in `issue_fingerprints`.
- [x] Developer-friendly stable issue titles (updated only when materially improved, e.g., resolving a non-generic title).
- [x] Record matching evidence (`exact_fp`, `variant_fp`, `similarity_score`, etc.) for debugging and evaluation.

### Stable Identity, Lifecycle, Statistics & Prioritisation
- [x] Persistent UUID/short stable issue ID (`ISS-0001` or `iss_<hash>` generated only on creation; never derived from mutable fingerprints).
- [x] Exact file-order lifecycle state transitions after every import across ALL existing issues:
  - `new`: in current file, never in earlier files.
  - `ongoing`: in current file and immediately previous file.
  - `back`: in current file and an earlier file, not immediately previous file.
  - `quiet`: in an earlier file, not in current file (never deleted).
- [x] Cumulative statistics (`report_count`, `unique_user_count` via distinct tracked user table/set, `first_seen`, `last_seen`, affected releases, example stack trace, all associated reports) + per-file impact (`issue_file_presence`).
- [x] Explainable current-impact priority score emphasizing current-file unique users, crash rate/count, report volume, and active vs quiet status with deterministic tie-breakers.

### Persistence, API & Frontend
- [x] SQLite (`node:sqlite` built into Node 24) with WAL mode, foreign keys, indexes, batch/transactional atomic file import (rollback on failure), and full `POST /api/reset`.
- [x] Sequential import serialization mutex (prevents concurrent lifecycle corruption).
- [x] REST API (`/api/health`, `/api/import`, `/api/import/batch`, `/api/dashboard`, `/api/issues`, `/api/issues/:id`, `/api/issues/:id/reports`, `/api/imports`, `/api/reset`) with Multer disk temp uploads, configurable size limits, centralized error handling.
- [x] React + Vite + Tailwind + Lucide + Recharts UI: Dashboard, Import Reports (multi-file chronological ordering + optional safe `.zip`), Issue List (search/filter/sort/pagination), Issue Detail (stack trace + paginated reports), Import History, Settings (Reset with confirmation).

### Verification, Evaluation & Docs
- [x] Comprehensive Vitest + Supertest tests (parser, duplicates, grouping, lifecycle, stats, DB persistence/rollback, full Week 1–4 integration, synthetic scale/memory/index benchmarks).
- [x] Labelled sample evaluation harness (`labelled-sample.txt`, pairwise P/R/F1, cluster metrics, error inspection, holdout split verification) kept strictly separate from production grouping.
- [x] `DESIGN.md` (<= 2 pages, answering all 4 assignment questions with rejected alternatives & evidence) and `README.md` (clean Windows setup, tested commands, AI disclosure, assumptions).

---

## 3. Proposed Architecture

```
crash-report-categoriser/
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   ├── src/
│   │   ├── app.ts                 # Express factory, middleware, error handler
│   │   ├── server.ts              # HTTP server startup + graceful shutdown
│   │   ├── config.ts              # Configurable port, DB path, upload limit, temp dir
│   │   ├── domain/
│   │   │   ├── types.ts           # Pure domain models
│   │   │   ├── parser.ts          # Streaming async-generator report parser & validator
│   │   │   ├── normalizer.ts      # Message normalizer, frame classifier, boilerplate filter
│   │   │   ├── fingerprinter.ts   # Tier-1 & Tier-2 fingerprints + candidate index keys
│   │   │   ├── matcher.ts         # Indexed candidate lookup, weighted similarity, alias updates
│   │   │   ├── lifecycle.ts       # Pure new/ongoing/back/quiet transition engine
│   │   │   └── priority.ts        # Explainable priority formula & deterministic sorting
│   │   ├── db/
│   │   │   ├── client.ts          # node:sqlite DatabaseSync connection, WAL & pragmas
│   │   │   ├── schema.ts          # Relational DDL, FKs, indexes
│   │   │   └── repository.ts      # Prepared statements, transactional import & queries
│   │   ├── services/
│   │   │   ├── importService.ts   # Sequential mutex, disk streaming, safe ZIP handler
│   │   │   └── queryService.ts    # Dashboard, paginated issues, details, import history
│   │   ├── api/
│   │   │   ├── routes.ts          # REST endpoints + Multer upload configuration
│   │   │   └── validation.ts      # Request query/param validation helpers
│   │   └── eval/
│   │       ├── evaluateLabelled.ts # Pairwise + cluster evaluation on labelled-sample.txt
│   │       └── benchmarkScale.ts   # Streaming memory & query scaling benchmarks
│   └── tests/
│       ├── parser.test.ts
│       ├── duplicates.test.ts
│       ├── grouping.test.ts
│       ├── lifecycle.test.ts
│       ├── statsPriority.test.ts
│       ├── database.test.ts
│       ├── integrationWeeks.test.ts
│       └── performance.test.ts
├── frontend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vite.config.ts
│   ├── tailwind.config.js
│   └── src/
│       ├── api/client.ts
│       ├── types/api.ts
│       ├── components/
│       ├── pages/
│       │   ├── DashboardPage.tsx
│       │   ├── ImportPage.tsx
│       │   ├── IssuesPage.tsx
│       │   ├── IssueDetailPage.tsx
│       │   ├── ImportsHistoryPage.tsx
│       │   └── SettingsPage.tsx
│       ├── App.tsx
│       └── main.tsx
├── BUILD_PLAN.md
├── DESIGN.md
├── README.md
└── .gitignore
```

---

## 4. Database Design (SQLite via `node:sqlite`)

Using `node:sqlite` (`DatabaseSync`, built into Node 24 LTS) ensures zero native compilation dependencies on Windows while providing synchronous prepared statements, `WAL` mode, foreign key enforcement, and ACID `BEGIN IMMEDIATE` transactions.

Core tables:
1. **`imported_files`**:
   - `id` (TEXT PK), `filename` (TEXT), `import_order` (INTEGER UNIQUE), `imported_at` (TEXT), `added_count` (INTEGER), `duplicate_count` (INTEGER), `invalid_count` (INTEGER), `issues_created` (INTEGER), `duration_ms` (INTEGER), `min_report_time` (TEXT), `max_report_time` (TEXT).
2. **`issues`**:
   - `id` (TEXT PK, e.g. `ISS-0001`), `title` (TEXT), `title_quality` (INTEGER), `created_at` (TEXT), `first_seen` (TEXT), `last_seen` (TEXT), `status` (TEXT CHECK IN `('new','ongoing','back','quiet')`), `priority_score` (REAL), `report_count` (INTEGER), `crash_count` (INTEGER), `unique_user_count` (INTEGER), `primary_exception` (TEXT), `root_exception` (TEXT), `example_stack_trace` (TEXT), `example_report_id` (TEXT), `canonical_signature_json` (TEXT — compact normalized signature used by matcher without storing thousands of traces in RAM).
3. **`issue_releases`**:
   - `(issue_id, release)` PK, `first_seen` (TEXT), `last_seen` (TEXT), `report_count` (INTEGER) — O(1) indexed release aggregation without scanning all reports.
4. **`issue_users`**:
   - `(issue_id, user_id)` PK — guarantees exact cumulative unique-user counts across files in O(1) insert/check without storing user sets in memory!
5. **`issue_file_presence`**:
   - `(issue_id, file_id)` PK, `report_count` (INTEGER), `unique_user_count` (INTEGER), `crash_count` (INTEGER).
6. **`issue_file_users`** (or temporary in-transaction set / table keyed by `(file_id, issue_id, user_id)`):
   - Tracks per-file distinct users cleanly even on huge streams (if using an indexed `SQLite` or per-issue bounded tracking).
7. **`issue_fingerprints`**:
   - `fingerprint` (TEXT), `fp_type` (TEXT: `'exact' | 'broad' | 'root_frame' | 'msg_shape' | 'token_bucket'`), `issue_id` (TEXT FK -> `issues(id)` ON DELETE CASCADE), `evidence` (TEXT), `created_at` (TEXT), `PRIMARY KEY (fingerprint, fp_type, issue_id)`.
   - Indexed by `(fp_type, fingerprint)` for fast O(log N) indexed candidate retrieval!
8. **`processed_report_ids`**:
   - `report_id` (TEXT PK), `first_processed_at` (TEXT), `file_id` (TEXT FK -> `imported_files(id)` ON DELETE CASCADE).
9. **`reports`**:
   - `report_id` (TEXT PK), `issue_id` (TEXT FK -> `issues(id)` ON DELETE CASCADE), `file_id` (TEXT FK -> `imported_files(id)` ON DELETE CASCADE), `reported_at` (TEXT), `release` (TEXT), `user_id` (TEXT NULL), `device` (TEXT), `crashed` (INTEGER 0/1), `exception_type` (TEXT), `root_exception_type` (TEXT), `error_message` (TEXT), `stack_trace` (TEXT), `match_method` (TEXT), `match_confidence` (REAL).
   - Indexes on `(issue_id, reported_at DESC)`, `(file_id)`, `(reported_at)`, `(release)`.
10. **`app_meta`**:
    - Key-value metadata (`next_issue_seq` counter for stable sequential IDs `ISS-0001`, `ISS-0002`, etc., and `last_import_order`).

---

## 5. Streaming Report Parsing Strategy

- Use `fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 64 * 1024 })` + `readline.createInterface` (or incremental newline chunker) wrapped in an `async function* streamParseReports(readable)`.
- Memory footprint remains `O(single_report_size)` (~1–50 KB), never `O(file_size)`.
- State machine tracks `preamble` (noise before first `===`) vs `header` vs `metadata` vs `trace`:
  - A line starting with `===` always begins a new block (flushing the prior block).
  - Header must match `/^===\s*report\s+([^\s=]+)\s*===$/`.
  - Metadata parses `time`, `release`, `user`, `device`, `crashed` (and ignores/captures `issue_id` only if requested by offline eval mode). Unexpected/unknown metadata or truncated lines never throw.
  - Validation checks:
    1. Valid report ID.
    2. Strict ISO-8601 regex + real calendar verification (rejects `yesterday`, `2026-13-45T99:00:00Z`, truncated timestamps).
    3. Non-empty `release` and `device`.
    4. `crashed` case-insensitively `yes` or `no`.
    5. Stack trace has non-empty lines, does not begin with HTML tags (`<html`, `<!doctype`), and contains at least one recognizable stack frame (`at ...`, `#NN pc ...`, or `File "..."`, or `Caused by:`).
- Maximum line cap safety guard per single trace (e.g. cap stored/analyzed frames safely while keeping raw trace up to configurable limit) prevents pathological inputs from exhausting heap.

---

## 6. Grouping Algorithm Strategy

1. **App vs Framework Classification (App-Agnostic)**:
   - Maintain a clean, extensible set of known stdlib/runtime/third-party framework prefixes (`java.`, `javax.`, `sun.`, `jdk.`, `kotlin.`, `kotlinx.`, `android.`, `androidx.`, `com.android.`, `libcore.`, `dalvik.`, `okhttp3.`, `okio.`, `retrofit2.`, `com.squareup.`, `com.google.`, `org.jetbrains.`, `org.apache.`, `org.json.`, `com.bumptech.`, `io.reactivex.`, `io.ktor.`, `node:`, `internal/`, etc.).
   - Also distinguish **boilerplate dispatch frames** (`Looper.loop`, `ActivityThread.main`, `Handler.*`, `ZygoteInit.main`, `Method.invoke`, `CoroutineScheduler`, `DispatchedTask.run`, `BaseContinuationImpl.resumeWith`, `ThreadPoolExecutor`, `Thread.run`, `Choreographer.doFrame`, etc.) from meaningful library frames (like `JsonUtf8Reader.beginObject`, `RecyclerView$Recycler.validateViewHolderForOffsetPosition`, `PendingTransactionActions$StopInfo.run`).
   - Treat any frame not in the framework prefix list as an **application frame** (and extract embedded app-package class hints from messages like `adapter:com.pkg.Foo@1234` or `ComponentInfo{com.pkg/...}` when traces are purely framework-level).
2. **Trace & Message Normalization**:
   - Parse exception chain (`primary` + `Caused by:` root cause, plus ignore `Suppressed:` secondary noise for primary grouping except as supporting context).
   - Map semantic null-checks (`NullPointerException` / `IllegalArgumentException: Required value was null.`) to a secondary `exceptionFamily` (`NULL_CHECK`) while preserving exact `exceptionType` and `rootCauseType`.
   - Normalize volatile tokens in messages: UUIDs, hex addresses/resource IDs (`0x...`, `@hex`), timestamps/dates, `since=...`/`cursor=...` query values, byte counts/allocations, PIDs/UIDs, ViewHolder position/bounds numbers, JSON array indices (`[37]` -> `[*]`), entry counts, quoted dynamic IDs (`Draft <UUID>`, `tag-<X>` -> `<KEY>` or locale `<LOCALE>`), while **preserving** structural discriminators such as HTTP status codes (`401` vs `500`), URL path roots (`/v2/me` vs `/v2/entries`), error codes (`SQLITE_BUSY`), JSON field names (`.mood`), and parse failure shape (`at index 0` vs `at index 19`).
3. **Multi-Level Matching**:
   - **Level 1 — Exact Structural Fingerprint (`O(1)` indexed lookup)**:
     Hash of `(rootOrPrimaryException, normalizedMessageShape, normalizedAppFramesWithoutLineNumbers, topCallerFrame)`. Note: if the top app frame is a generic shared utility/base-class/adapter pattern or if multiple distinct callers exist, the full app frame stack (including immediate caller) is part of the Level 1 fingerprint so `BaseFragment.getBinding` (`ProfileFragment` vs `SearchFragment`) and `Dates.parseInstant` (`EntryDto` vs `BackupEntry`) NEVER falsely merge!
   - **Level 2 — Variant / Collapsed Structural Fingerprint (`O(1)` indexed lookup)**:
     Handles known structural variations:
     - Tail-converging frames (e.g., `ImageLoader.readAll|scale|decode` -> tail `ImageLoader.decode -> ImageCache.load -> ThumbnailView.bind` for OOM/allocation errors).
     - Same-package DAO / cache sibling variance (e.g., `EntryDao_Impl.insert|update -> EntryRepository.save`, or `ConcurrentModificationException` inside `EntryCache.prune` where the failing collection-mutation method is identical).
     - Wrapper-stripped root-cause signature (unwrapping generic `RuntimeException` / `ExecutionException` when `Caused by:` identifies the true cause).
     - Lambda-index stripped signatures (`$onTextChanged$1` -> `$onTextChanged$*`).
   - **Level 3 — Indexed Candidate Retrieval & Weighted Similarity (for Refactors, Renames, Moved Code)**:
     Query `issue_fingerprints` by indexed keys (`root_exception`, `exception_family`, `msg_shape`, `app_package_tokens`, `enclosing_class_tokens`, `tail_frame`) to retrieve a small bounded set of candidate issues (avoiding `O(N)` full scans!).
     Compute deterministic weighted score combining:
     - Exception / semantic-family match (with hard incompatibility blocks against merging completely unrelated exceptions!).
     - Normalized message similarity (exact / token Jaccard / Levenshtein similarity).
     - Ordered Longest Common Subsequence (LCS) similarity on app frames + soft frame similarity (package + class/method token Dice similarity + lambda-normalized enclosing class match, catching `DraftStore.autosave` -> `DraftRepository.persistDraft` when `EditorViewModel$onTextChanged$*` + `IllegalStateException: Draft <UUID> already committed` match!).
     - Inserted-helper detection (e.g. `FeedAdapter.bindAuthor -> FeedAdapter.bindEntry -> FeedAdapter.onBindViewHolder` matching `FeedAdapter.bindEntry -> FeedAdapter.onBindViewHolder` because the full old trace appears as a contiguous suffix + identical NPE message!).
     - Anti-false-merge guards: reject if a shared leaf utility/base frame has conflicting feature callers AND conflicting message shapes, or if confidence is below a conservative threshold (`>= 0.78`).
   - **Fallback**: Create a new issue with a brand-new stable `ISS-XXXX` ID, register its Level 1, Level 2, and candidate index keys in `issue_fingerprints`. Whenever a Level 2 or Level 3 match succeeds (e.g., refactored code in a new release), also register the new variant's fingerprint as an **alias** on that existing `issue_id` so subsequent reports from the new release match in `O(1)` at Level 1!

---

## 7. Prioritisation Formula

Current-impact priority score (`priority_score`) evaluated per issue after every file import:
- If issue is active in the current file (`status` in `new | ongoing | back`):
  `score = 1000 + (currentUniqueUsers * 12) + (currentCrashes * 3) + (Math.sqrt(currentReports) * 15) + (crashRatio * 80) + (0.05 * Math.log1p(cumulativeUniqueUsers))`
  (where `crashRatio = currentCrashes / currentReports`, and reports without `user` still contribute via `currentCrashes` and `Math.sqrt(currentReports)` while distinct affected users carry the dominant weight `12x`!).
- If issue is `quiet`:
  `score = 50 + (Math.log1p(cumulativeUniqueUsers) * 10) + (Math.log1p(cumulativeReports) * 2)` — strictly bounded well below `1000`, ensuring quiet historical issues NEVER outrank active issues!
- Deterministic tie-breakers: `priority_score DESC, current_unique_users DESC, current_reports DESC, last_seen DESC, id ASC`.

---

## 8. Testing Strategy & Risks

### Testing Strategy
- **Unit tests** (Vitest): parser/validator edge cases, duplicate-before/after-invalid rules, normalization stability, multi-tier grouping (same trace, shifted lines, dynamic messages, wrapped causes, OOM tail variants, caller-split guard, extracted/renamed functions, framework-only traces), lifecycle state machine (`new/ongoing/back/quiet` across multi-week returns), priority & stats calculations.
- **Database & API tests** (Vitest + Supertest): SQLite persistence across reopen/restart, atomic transaction rollback on forced mid-import failure, `POST /api/reset`, multipart upload & sequential batch import, pagination/search/filter endpoints.
- **Full-Dataset Integration**: Run `reports-week1.txt` -> `week2` -> `week3` -> `week4` sequentially in a test/verification run, verify exact counts (`5525/54/19`, etc.), status transitions (`ThemeManager.apply` going `new -> quiet -> back -> ongoing`, `ReminderSettingsFragment` going `new -> ongoing -> quiet -> quiet`, `FeedAdapter` staying `ongoing` across `4.2 -> 4.3` refactor!).
- **Evaluation Harness**: Compute pairwise Precision, Recall, F1, Adjusted Rand / cluster purity, and inspect every false merge and false split on `labelled-sample.txt` (including holdout split validation to prevent threshold overfitting).
- **Scale & Performance Tests**: Generate synthetic datasets up to 50,000+ reports, verify constant/bounded RSS heap usage during streaming import, verify throughput and indexed candidate query speed vs unindexed baseline.

### Potential Edge Cases & Risks
1. **Unseen Apps in Grading**: Must NOT rely on `com.driftwood.*` anywhere in production code. Mitigated via vendor/stdlib prefix exclusion + message package extraction.
2. **Transitive Clustering Drift**: Controlled by comparing new reports against canonical issue signatures/fingerprints rather than arbitrary nearest-neighbor chaining across distant reports, plus strict shared-utility caller checks.
3. **Large File Memory / Windows Path Quirks**: Mitigated via streaming `readline`, disk-backed `multer` temp storage (cleaned up in `finally`), `node:sqlite` (zero native C++ build dependency on Windows), and sequential mutex around imports.
4. **Zip Safety**: If optional `.zip` upload is used, enforce path traversal checks (zip-slip protection), uncompressed size limits, and deterministic chronological sorting of inner `.txt` files.
