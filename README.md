# Crash Report Categoriser

An offline, deterministic crash-report ingestion, grouping, lifecycle-tracking, and triage dashboard built with **Node.js, Express, TypeScript, SQLite (`node:sqlite`), React, Vite, Tailwind CSS, Recharts, and Lucide Icons**.

---

## Overview & Key Features

- **Streaming Report Parser & Strict Validation**: Reads multi-megabyte crash report files incrementally in `64 KB` stream chunks without loading the entire file into memory, buffering only the current report block (capped at 5,000 lines by default) during parsing. Rejects truncated blocks, invalid headers, non-calendar ISO timestamps (e.g., `2026-13-45T99:00:00Z`), HTML error payloads, and missing required fields without interrupting subsequent valid reports. Optional `user:` fields contribute to report totals while preserving accurate unique-user counts.
- **Global Deduplication**: Validates reports *before* recording IDs in `processed_report_ids` (preventing truncated duplicates from poisoning later valid occurrences) and detects duplicates both within a file and across previously imported files.
- **Deterministic Offline Grouping Engine**: Multi-tier matching (exact structural fingerprint -> structural variant/tail/unwrapped fingerprints -> SQLite-indexed candidate retrieval with weighted LCS + token similarity and anti-false-merge guards). Handles varying line numbers, dynamic message values, wrapped `Caused by:` chains, `Suppressed:` blocks, and—when sufficient structural evidence remains (such as matching callers, module context, or preserved exception/message shapes)—inserted helper frames and renamed/moved symbols, without any LLM API keys; no supplied issue IDs, expected cluster mappings, or application package names are hardcoded in production logic.
- **Stable Issue Identity & Weekly Lifecycle**: Issues receive persistent IDs (`ISS-0001`, ...) upon creation and retain them across releases via learned fingerprint aliases. Every file import atomically updates `new`, `ongoing`, `back`, and `quiet` statuses across all issues.
- **Current-Impact Prioritisation**: Ranks active issues primarily by current-file unique affected users, fatal crashes, and sub-linear report volume so widespread active bugs outrank noisy single-user loops and `quiet` historical bugs.
- **Interactive Monitoring UI**: Dashboard KPIs & Recharts analytics, sequential multi-file / safe `.zip` chronological importer, paginated/searchable Issue List, Issue Detail view with syntax-highlighted stack traces & paginated associated reports, Import History, and Settings Reset.

---

## Architecture

```
crash-report-categoriser/
├── backend/
│   ├── src/
│   │   ├── api/            # Express routes, multipart upload config, request validation
│   │   ├── db/             # node:sqlite WAL client, relational DDL, transactional repository
│   │   ├── domain/         # Streaming parser, normalizer, fingerprinter, matcher, lifecycle, priority
│   │   ├── eval/           # Labelled-sample accuracy harness & synthetic scale benchmarks
│   │   ├── services/       # Sequential import mutex, chronological sort, safe ZIP extraction
│   │   ├── app.ts          # Express app factory & centralized error handler
│   │   ├── config.ts       # Port, DB path, upload dir, and size-limit configuration
│   │   └── server.ts       # HTTP server & graceful shutdown
│   └── tests/              # Vitest + Supertest unit, generalisation, DB, integration, and performance tests
├── frontend/
│   └── src/
│       ├── api/            # Typed REST API client
│       ├── components/     # Layout, StatusBadge, StackTraceViewer, EmptyState
│       ├── pages/          # Dashboard, Import, Issues, IssueDetail, ImportHistory, Settings
│       ├── types/          # Shared TypeScript API response types
│       ├── utils/          # Date and number formatting helpers
│       ├── App.tsx         # Client-side routes and navigation layout
│       └── main.tsx        # React root entrypoint
├── .gitignore
├── BUILD_PLAN.md           # Initial dataset analysis & architectural blueprint
├── DESIGN.md               # Design rationale, rejected alternatives, evaluation & scale analysis
└── README.md               # Setup, run, test, evaluation, and demo instructions
```

---

## Technology Stack

- **Backend**: Node.js `v24.19.0` (built-in `node:sqlite`), Express `4` (`^4.21.2`), TypeScript `5.7` (`^5.7.3`), Multer `2` (`^2.5.0`), AdmZip (`^0.5.16`)
- **Frontend**: React `19` (`^19.0.0`), Vite `6` (`^6.1.0`), TypeScript `5.7` (`^5.7.3`), Tailwind CSS `3` (`^3.4.17`), Recharts `2` (`^2.15.1`), Lucide React (`^0.475.0`)
- **Testing**: Vitest `3` (`^3.0.7`), Supertest `7` (`^7.0.0`)
- **Database**: SQLite via Node built-in `node:sqlite` (`DatabaseSync`, WAL mode, `PRAGMA foreign_keys = ON`, composite covering indexes)

---

## Prerequisites & Clean Windows Setup

- **OS Tested On**: Windows 11 (`win32`)
- **Node.js**: Tested and verified on **`Node.js v24.19.0`** with **`npm 11.17.0`**. Built-in `node:sqlite` (`DatabaseSync`) was added in Node.js `v22.13+` without native C++ build tools, so `v22.13+` may be compatible, though Node.js `v22.13+` compatibility has not been independently verified.
- **Git** (optional, for cloning).

### 1. Install Dependencies

Open **PowerShell** in the repository root:

```powershell
cd backend
npm install

cd ..\frontend
npm install
cd ..
```

### 2. Environment Setup (Optional)

Both backend and frontend work out of the box with sensible defaults. Optional environment variables for the backend:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | Express API port |
| `DB_PATH` | `./data/crash_categoriser.db` | SQLite database file location |
| `UPLOAD_DIR` | `./uploads` | Temporary disk directory for multipart uploads |
| `MAX_UPLOAD_MB` | `100` | Maximum single uploaded file size in MB |
| `MAX_ZIP_UNCOMPRESSED_MB` | `250` | Maximum extracted ZIP payload size in MB |
| `CORS_ORIGIN` | `*` | Allowed CORS origin |

Frontend environment variable (optional): `VITE_BACKEND_URL` (defaults to `http://localhost:3001` in Vite dev proxy).

### 3. Database Setup

No manual database installation or migration step is required. When the backend starts, `openDatabase` automatically creates the SQLite file (`backend/data/crash_categoriser.db`), enables WAL mode and foreign keys, and initializes all tables and indexes idempotently.

---

## Running the Application

Run the backend and frontend in two separate terminals:

**Terminal 1 — Backend API (`http://localhost:3001`):**
```powershell
cd backend
npm run dev
```
*(Or build & run production JS: `npm run build; npm start`)*

**Terminal 2 — Frontend Dashboard (`http://localhost:5173`):**
```powershell
cd frontend
npm run dev
```

Open **`http://localhost:5173`** in your browser.

---

## Importing Weekly Files & Resetting State

1. Open **Import Reports** (`http://localhost:5173/import`).
2. **Importing sequentially one-by-one**: Select `reports-week1.txt` and click **Process Sequentially**. Review the Dashboard/Issues, then return to **Import Reports** and upload `reports-week2.txt`, `reports-week3.txt`, and `reports-week4.txt` in order (without resetting).
3. **Importing multiple files at once in chronological order**: Select all four `.txt` files (or a `.zip` archive containing them). Leave **Auto-sort chronologically** checked (or arrange manually using the Up/Down controls) and click **Process Sequentially**. The app processes each file strictly sequentially so Week 1 → Week 2 → Week 3 → Week 4 lifecycle transitions (`new` → `ongoing` / `quiet` → `back`) are exact.
4. **Resetting state**: Navigate to **Settings** (`http://localhost:5173/settings`), click **Reset All Data**, and confirm in the dialog (or call `POST /api/reset`).

---

## Running Tests, Accuracy Evaluation & Scale Benchmarks

### Automated Test Suite (Unit, DB, Integration, API, Performance)
```powershell
cd backend
npm test
```
To include the real-dataset 4-week integration test, point `SAMPLE_DATA_DIR` to the directory containing `reports-week1.txt`–`reports-week4.txt`:
```powershell
cd backend
$env:SAMPLE_DATA_DIR="C:\path\to\data"
npm test
```

### Labelled-Sample Grouping Evaluation
Evaluates pairwise precision, recall, F1, cluster purity/completeness, and false merges/splits on the supplied `labelled-sample.txt` (500 reports, 37 ground-truth issues), plus two 250-report subset evaluations (first 250 and second 250 reports):
```powershell
cd backend
npm run eval -- "C:\path\to\labelled-sample.txt"
```
> **Note on Evaluation Scope**: Ground-truth `issue_id` labels are parsed **only** inside `evaluateLabelled.ts` to compute metrics and are stripped before feeding reports into the production `CrashRepository.ingestStream` pipeline—labels never enter production grouping, fingerprints, or candidate retrieval. On the supplied `labelled-sample.txt`, `npm run eval` measured **100.00% pairwise F1** (`TP=6922, FP=0, FN=0`, `37/37` exact clusters) and **100.00% F1** on both 250-report subsets (`35/35` and `33/33`). Because `labelled-sample.txt` was used during algorithm development and combined candidate matching threshold tuning (`0.78`), and because the first-250 and second-250 subsets share 31 of 37 issues from the same dataset, those numbers reflect performance on the supplied labelled sample and subset consistency rather than independent holdout validation.

### Synthetic Scale & Index Benchmarks
Measures streaming throughput, heap memory delta across 1k–50k reports, and indexed lookup vs full-table scan speedups:
```powershell
cd backend
npm run bench
```

### Frontend Production Typecheck & Build
```powershell
cd frontend
npm run build
```

---

## Reproducing the Demonstration & Screen-Recording Checklist

Follow these steps to verify or record the complete end-to-end demonstration:

1. **Start fresh**: Open the application at `http://localhost:5173`, navigate to **Settings**, and click **Reset All Data** (confirm deletion).
2. **Import Week 1**: Navigate to **Import Reports**, select `reports-week1.txt`, and click **Process Sequentially**. Verify the processing summary: `5,525` added, `54` duplicates, `19` invalid, `37` new issues created.
3. **Verify Week 1 Issues & Statuses**: Open **Dashboard** and **Issues**; confirm all `37` issues have status `NEW`, are ranked by current user impact, and show accurate counts/releases.
4. **Import Week 2 without resetting**: Return to **Import Reports**, upload `reports-week2.txt`, and verify its summary (`6,275` added, `71` duplicates, `19` invalid, `2` new issues created).
5. **Verify Lifecycle & Identity Updates**: Open **Issues**; verify existing issues retained their `ISS-XXXX` IDs and updated to `ONGOING` (`36`), `QUIET` (`1` — `ThemeManager.apply`), and `NEW` (`2`), including refactored `FeedAdapter.bindEntry` and `DraftStore.autosave` across `4.2.0` → `4.3.0`.
6. **Optional Weeks 3 & 4**: Import `reports-week3.txt` and `reports-week4.txt` sequentially to confirm `ThemeManager.apply` transitions `NEW` → `QUIET` → `BACK` → `ONGOING`.
7. **Inspect Issue Details**: Click any issue (e.g., `ISS-0005`) to inspect its persistent ID, title, status, priority, affected releases, weekly presence history, highlighted example stack trace, and paginated associated reports.
8. **Review Processing Summaries**: Open **Import History** to inspect every processed file's chronological import order, report span, added/duplicate/invalid counts, and processing duration.

---

## Assumptions, Limitations & AI Disclosure

### Assumptions & Limitations
- **Operating System Tested**: Windows 11 (`Node.js v24.19.0`, `npm 11.17.0`).
- **Format Assumption**: Reports begin with `=== report <ID> ===`, metadata precedes the blank line/trace, and `time` follows ISO-8601 UTC/offset syntax. Reports lacking `user:` remain valid and increment report/crash counts without inflating unique user counts.
- **Renamed & Moved Symbols**: Method renames within the same class/module and class moves within the same app namespace can be matched when sufficient structural evidence remains (overlapping domain/method tokens, shared callers, or consistent exception and message shapes) and the combined weighted candidate score meets the matching threshold (`>= 0.78`, combining exception, message, ordered stack LCS/suffix, and context weights—not an LCS-only threshold). Not every rename can be matched: if a release simultaneously renames both class and method across unrelated packages, lacks sufficient token overlap, or alters exception types/messages with no shared caller frame, the conservative `0.78` combined matching threshold creates a separate issue rather than risking false merges.
- **Unfamiliar Application Frameworks & Helper Conventions**: `FRAMEWORK_PREFIXES` and `BOILERPLATE_SYMBOL_PATTERNS` cover common JVM/Android/Kotlin/Square/JetBrains libraries, and `SHARED_ENTRY_*` covers common helper patterns (`Base*`, `get*`, `is*`, `check`, `parse*`, `ApiClient`, `Dates`). Unfamiliar third-party SDKs outside `FRAMEWORK_PREFIXES` are treated conservatively as application frames, which can reduce similarity if multiple shifting third-party frames sit above app code, and unseen helper naming conventions rely on general stack divergence rather than the explicit shared-helper guard.
- **Language Scope**: Primarily designed for JVM/Android/Kotlin/Java stack traces (matching the assignment format), with basic fallback frame regexes for Python (`File "...", line N`) and native (`#NN pc ...`) frames.
- **Tuning Scope**: Although no supplied issue IDs, expected cluster mappings, or application package names are hardcoded in production logic, `labelled-sample.txt` and `reports-week1..4.txt` were used during development and combined candidate matching threshold tuning (`0.78`); synthetic tests verify independent package/class patterns in isolation, not real-world unseen app accuracy.

### AI Tool Usage Disclosure
AI coding assistance (Google DeepMind Antigravity) was used to accelerate dataset profiling scripts, design and implement the TypeScript backend/frontend modules, generate unit/integration/benchmark tests, and verify documentation. All grouping logic, threshold tuning, test runs, and evaluation results were empirically executed and verified locally against the supplied dataset and automated test suite.
