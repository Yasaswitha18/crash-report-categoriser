import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { computeIssueStatus } from '../domain/lifecycle.js';
import {
  buildFingerprints,
  FingerprintLookup,
  generateIssueTitle,
  matchReportToIssue,
  StoredIssueCandidate,
} from '../domain/matcher.js';
import { normalizeReport } from '../domain/normalizer.js';
import { ParserOptions, streamParseReports } from '../domain/parser.js';
import { computePriority } from '../domain/priority.js';
import { IssueStatus, NormalizedReportSignature } from '../domain/types.js';

export interface ImportSummary {
  fileId: string;
  filename: string;
  importOrder: number;
  importedAt: string;
  addedCount: number;
  duplicateCount: number;
  invalidCount: number;
  issuesCreated: number;
  durationMs: number;
  minReportTime: string | null;
  maxReportTime: string | null;
  statusBreakdown: {
    new: number;
    ongoing: number;
    back: number;
    quiet: number;
  };
}

export interface IssueListItem {
  id: string;
  title: string;
  status: IssueStatus;
  priorityScore: number;
  currentReports: number;
  currentUniqueUsers: number;
  currentCrashes: number;
  reportCount: number;
  crashCount: number;
  uniqueUserCount: number;
  firstSeen: string;
  lastSeen: string;
  createdAt: string;
  primaryException: string;
  rootException: string;
  releases: string[];
}

export interface IssueDetail extends IssueListItem {
  exampleStackTrace: string;
  exampleReportId: string;
  releaseDetails: Array<{
    release: string;
    firstSeen: string;
    lastSeen: string;
    reportCount: number;
  }>;
  filePresenceHistory: Array<{
    fileId: string;
    filename: string;
    importOrder: number;
    importedAt: string;
    reportCount: number;
    uniqueUserCount: number;
    crashCount: number;
  }>;
  fingerprints: Array<{
    fpType: string;
    fingerprint: string;
    evidence: string;
  }>;
}

export interface ReportListItem {
  reportId: string;
  issueId: string;
  fileId: string;
  filename: string;
  reportedAt: string;
  release: string;
  userId: string | null;
  device: string;
  crashed: boolean;
  exceptionType: string;
  rootExceptionType: string;
  errorMessage: string;
  stackTrace: string;
  matchMethod: string;
  matchConfidence: number;
}

export interface DashboardData {
  totals: {
    totalIssues: number;
    totalReports: number;
    totalAffectedUsers: number;
    totalFilesImported: number;
    newIssues: number;
    ongoingIssues: number;
    backIssues: number;
    quietIssues: number;
  };
  topIssues: IssueListItem[];
  recentImports: ImportSummary[];
  reportsOverTime: Array<{
    fileId: string;
    filename: string;
    importOrder: number;
    importedAt: string;
    minReportTime: string | null;
    maxReportTime: string | null;
    addedCount: number;
    duplicateCount: number;
    invalidCount: number;
    issuesCreated: number;
    newIssues: number;
    ongoingIssues: number;
    backIssues: number;
    quietIssues: number;
  }>;
  statusDistribution: Array<{
    status: IssueStatus;
    count: number;
  }>;
}

interface IssueRunningState {
  id: string;
  title: string;
  titleQuality: number;
  firstSeen: string;
  lastSeen: string;
  reportCount: number;
  crashCount: number;
  uniqueUserCount: number;
  dirty: boolean;
}

interface FileIssueDelta {
  reportCount: number;
  uniqueUserCount: number;
  crashCount: number;
  newlyCreated: boolean;
}

export interface IngestOptions {
  parserOptions?: ParserOptions;
  /** Optional internal hook used by tests to simulate mid-transaction failure and verify rollback. */
  onAfterRecordsParsed?: () => void;
}

const SIGNATURE_CACHE_LIMIT = 1500;

export class CrashRepository {
  constructor(private readonly db: DatabaseSync) {}

  async ingestStream(
    filename: string,
    stream: Readable,
    options: IngestOptions = {},
  ): Promise<ImportSummary> {
    const startMs = Date.now();
    const importedAt = new Date().toISOString();
    const fileId = `imp_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const metaSeqRow = this.db
        .prepare(`SELECT value FROM app_meta WHERE key = 'next_issue_seq'`)
        .get() as { value: string } | undefined;
      const metaOrderRow = this.db
        .prepare(`SELECT value FROM app_meta WHERE key = 'last_import_order'`)
        .get() as { value: string } | undefined;

      let nextIssueSeq = Number(metaSeqRow?.value ?? '1');
      const lastOrder = Number(metaOrderRow?.value ?? '0');
      const importOrder = lastOrder + 1;

      const prevFileRow =
        lastOrder > 0
          ? (this.db
              .prepare(`SELECT id FROM imported_files WHERE import_order = ?`)
              .get(lastOrder) as { id: string } | undefined)
          : undefined;
      const previousFileId = prevFileRow?.id ?? null;

      this.db
        .prepare(
          `INSERT INTO imported_files (id, filename, import_order, imported_at) VALUES (?, ?, ?, ?)`,
        )
        .run(fileId, filename, importOrder, importedAt);

      const previousFileIssueIds = new Set<string>();
      if (previousFileId) {
        const prevRows = this.db
          .prepare(`SELECT issue_id FROM issue_file_presence WHERE file_id = ?`)
          .all(previousFileId) as Array<{ issue_id: string }>;
        for (const r of prevRows) {
          previousFileIssueIds.add(r.issue_id);
        }
      }

      const existingIssues = new Map<string, IssueRunningState>();
      const issueRows = this.db
        .prepare(
          `SELECT id, title, title_quality, first_seen, last_seen, report_count, crash_count, unique_user_count FROM issues`,
        )
        .all() as Array<{
        id: string;
        title: string;
        title_quality: number;
        first_seen: string;
        last_seen: string;
        report_count: number;
        crash_count: number;
        unique_user_count: number;
      }>;

      for (const row of issueRows) {
        existingIssues.set(row.id, {
          id: row.id,
          title: row.title,
          titleQuality: row.title_quality,
          firstSeen: row.first_seen,
          lastSeen: row.last_seen,
          reportCount: row.report_count,
          crashCount: row.crash_count,
          uniqueUserCount: row.unique_user_count,
          dirty: false,
        });
      }

      const signatureCache = new Map<string, StoredIssueCandidate>();
      const setCachedSignature = (cand: StoredIssueCandidate): void => {
        if (signatureCache.size >= SIGNATURE_CACHE_LIMIT) {
          const firstKey = signatureCache.keys().next().value;
          if (firstKey) signatureCache.delete(firstKey);
        }
        signatureCache.set(cand.issueId, cand);
      };

      const stmtCheckProcessed = this.db.prepare(
        `SELECT 1 AS found FROM processed_report_ids WHERE report_id = ?`,
      );
      const stmtInsertProcessed = this.db.prepare(
        `INSERT INTO processed_report_ids (report_id, first_processed_at, file_id) VALUES (?, ?, ?)`,
      );
      const stmtFindFp = this.db.prepare(
        `SELECT issue_id FROM issue_fingerprints WHERE fp_type = ? AND fingerprint = ?`,
      );
      const stmtInsertFp = this.db.prepare(
        `INSERT OR IGNORE INTO issue_fingerprints (fingerprint, fp_type, issue_id, evidence, created_at) VALUES (?, ?, ?, ?, ?)`,
      );
      const stmtInsertIssue = this.db.prepare(
        `INSERT INTO issues (
          id, title, title_quality, created_at, first_seen, last_seen, status,
          priority_score, current_reports, current_unique_users, current_crashes,
          report_count, crash_count, unique_user_count,
          primary_exception, root_exception, example_stack_trace, example_report_id, canonical_signature_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'new', 0, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?)`,
      );
      const stmtInsertIssueUser = this.db.prepare(
        `INSERT OR IGNORE INTO issue_users (issue_id, user_id) VALUES (?, ?)`,
      );
      const stmtInsertFileUser = this.db.prepare(
        `INSERT OR IGNORE INTO issue_file_users (file_id, issue_id, user_id) VALUES (?, ?, ?)`,
      );
      const stmtUpsertRelease = this.db.prepare(
        `INSERT INTO issue_releases (issue_id, release, first_seen, last_seen, report_count)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(issue_id, release) DO UPDATE SET
           first_seen = MIN(first_seen, excluded.first_seen),
           last_seen = MAX(last_seen, excluded.last_seen),
           report_count = report_count + 1`,
      );
      const stmtInsertReport = this.db.prepare(
        `INSERT INTO reports (
          report_id, issue_id, file_id, reported_at, release, user_id, device,
          crashed, exception_type, root_exception_type, error_message, stack_trace,
          match_method, match_confidence
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const stmtGetCandidateById = this.db.prepare(
        `SELECT id, title, title_quality, canonical_signature_json FROM issues WHERE id = ?`,
      );

      const lookup: FingerprintLookup = {
        findByFingerprint: (fpType: string, fingerprint: string): string[] => {
          const rows = stmtFindFp.all(fpType, fingerprint) as Array<{ issue_id: string }>;
          return rows.map((r) => r.issue_id);
        },
        findCandidatesByKeys: (
          keys: Array<{ fpType: string; value: string }>,
          priorityIssueIds: string[] = [],
          limit = 25,
        ): StoredIssueCandidate[] => {
          const candidateIds = new Set<string>(priorityIssueIds);
          for (const k of keys) {
            if (candidateIds.size >= limit) break;
            const rows = stmtFindFp.all(k.fpType, k.value) as Array<{ issue_id: string }>;
            for (const r of rows) {
              candidateIds.add(r.issue_id);
              if (candidateIds.size >= limit) break;
            }
          }

          const results: StoredIssueCandidate[] = [];
          for (const id of candidateIds) {
            const cached = signatureCache.get(id);
            if (cached) {
              results.push(cached);
              continue;
            }
            const row = stmtGetCandidateById.get(id) as
              | {
                  id: string;
                  title: string;
                  title_quality: number;
                  canonical_signature_json: string;
                }
              | undefined;
            if (row) {
              const cand: StoredIssueCandidate = {
                issueId: row.id,
                title: row.title,
                titleQuality: row.title_quality,
                signature: JSON.parse(row.canonical_signature_json) as NormalizedReportSignature,
              };
              setCachedSignature(cand);
              results.push(cand);
            }
          }
          return results;
        },
      };

      const filePresence = new Map<string, FileIssueDelta>();
      let addedCount = 0;
      let duplicateCount = 0;
      let invalidCount = 0;
      let issuesCreated = 0;
      let minReportTime: string | null = null;
      let maxReportTime: string | null = null;

      for await (const rec of streamParseReports(stream, options.parserOptions)) {
        if (!rec.valid) {
          invalidCount += 1;
          continue;
        }

        const report = rec.report;
        const already = stmtCheckProcessed.get(report.reportId) as { found: number } | undefined;
        if (already) {
          duplicateCount += 1;
          continue;
        }

        stmtInsertProcessed.run(report.reportId, importedAt, fileId);
        addedCount += 1;

        if (!minReportTime || report.reportedAt < minReportTime) {
          minReportTime = report.reportedAt;
        }
        if (!maxReportTime || report.reportedAt > maxReportTime) {
          maxReportTime = report.reportedAt;
        }

        const sig = normalizeReport(report);
        const fps = buildFingerprints(sig);
        const match = matchReportToIssue(sig, fps, lookup);

        let issueId = match.issueId;
        const { title: candidateTitle, titleQuality: candidateQuality } = generateIssueTitle(sig);

        if (!issueId) {
          issueId = `ISS-${String(nextIssueSeq++).padStart(4, '0')}`;
          issuesCreated += 1;

          stmtInsertIssue.run(
            issueId,
            candidateTitle,
            candidateQuality,
            importedAt,
            report.reportedAt,
            report.reportedAt,
            report.exceptionType,
            report.rootExceptionType,
            report.stackTrace,
            report.reportId,
            JSON.stringify(sig),
          );

          existingIssues.set(issueId, {
            id: issueId,
            title: candidateTitle,
            titleQuality: candidateQuality,
            firstSeen: report.reportedAt,
            lastSeen: report.reportedAt,
            reportCount: 0,
            crashCount: 0,
            uniqueUserCount: 0,
            dirty: true,
          });
          setCachedSignature({
            issueId,
            title: candidateTitle,
            titleQuality: candidateQuality,
            signature: sig,
          });
          filePresence.set(issueId, {
            reportCount: 0,
            uniqueUserCount: 0,
            crashCount: 0,
            newlyCreated: true,
          });
        } else if (!filePresence.has(issueId)) {
          filePresence.set(issueId, {
            reportCount: 0,
            uniqueUserCount: 0,
            crashCount: 0,
            newlyCreated: false,
          });
        }

        const issueState = existingIssues.get(issueId)!;
        const delta = filePresence.get(issueId)!;

        if (candidateQuality > issueState.titleQuality) {
          issueState.title = candidateTitle;
          issueState.titleQuality = candidateQuality;
          issueState.dirty = true;
        }

        if (match.shouldRegisterAlias) {
          stmtInsertFp.run(fps.exactFp, 'exact', issueId, match.evidence, importedAt);
          for (const v of fps.variantFps) {
            stmtInsertFp.run(v.value, v.fpType, issueId, match.evidence, importedAt);
          }
          for (const k of fps.indexKeys) {
            stmtInsertFp.run(k.value, k.fpType, issueId, match.evidence, importedAt);
          }
        }

        if (report.userId) {
          const cumUserRes = stmtInsertIssueUser.run(issueId, report.userId);
          if (cumUserRes.changes > 0) {
            issueState.uniqueUserCount += 1;
          }
          const fileUserRes = stmtInsertFileUser.run(fileId, issueId, report.userId);
          if (fileUserRes.changes > 0) {
            delta.uniqueUserCount += 1;
          }
        }

        stmtUpsertRelease.run(issueId, report.release, report.reportedAt, report.reportedAt);

        issueState.reportCount += 1;
        if (report.crashed) {
          issueState.crashCount += 1;
        }
        if (report.reportedAt < issueState.firstSeen) {
          issueState.firstSeen = report.reportedAt;
        }
        if (report.reportedAt > issueState.lastSeen) {
          issueState.lastSeen = report.reportedAt;
        }
        issueState.dirty = true;

        delta.reportCount += 1;
        if (report.crashed) {
          delta.crashCount += 1;
        }

        stmtInsertReport.run(
          report.reportId,
          issueId,
          fileId,
          report.reportedAt,
          report.release,
          report.userId,
          report.device,
          report.crashed ? 1 : 0,
          report.exceptionType,
          report.rootExceptionType,
          report.errorMessage,
          report.stackTrace,
          match.method,
          match.confidence,
        );
      }

      if (options.onAfterRecordsParsed) {
        options.onAfterRecordsParsed();
      }

      // Finalize lifecycle status & priority score across ALL existing issues
      const stmtUpdateIssue = this.db.prepare(
        `UPDATE issues SET
          title = ?,
          title_quality = ?,
          first_seen = ?,
          last_seen = ?,
          status = ?,
          priority_score = ?,
          current_reports = ?,
          current_unique_users = ?,
          current_crashes = ?,
          report_count = ?,
          crash_count = ?,
          unique_user_count = ?
         WHERE id = ?`,
      );
      const stmtInsertPresence = this.db.prepare(
        `INSERT INTO issue_file_presence (issue_id, file_id, report_count, unique_user_count, crash_count)
         VALUES (?, ?, ?, ?, ?)`,
      );

      const statusBreakdown = { new: 0, ongoing: 0, back: 0, quiet: 0 };

      for (const [issueId, issueState] of existingIssues.entries()) {
        const delta = filePresence.get(issueId);
        const presentInCurrentFile = Boolean(delta && delta.reportCount > 0);
        const presentInAnyEarlierFile = !(delta?.newlyCreated ?? false);
        const presentInPreviousFile = previousFileIssueIds.has(issueId);

        const status = computeIssueStatus({
          presentInCurrentFile,
          presentInPreviousFile,
          presentInAnyEarlierFile,
        });
        statusBreakdown[status] += 1;

        const currentReports = delta?.reportCount ?? 0;
        const currentUniqueUsers = delta?.uniqueUserCount ?? 0;
        const currentCrashes = delta?.crashCount ?? 0;

        const priority = computePriority({
          status,
          currentUniqueUsers,
          currentReports,
          currentCrashes,
          cumulativeUniqueUsers: issueState.uniqueUserCount,
          cumulativeReports: issueState.reportCount,
        });

        stmtUpdateIssue.run(
          issueState.title,
          issueState.titleQuality,
          issueState.firstSeen,
          issueState.lastSeen,
          status,
          priority.score,
          currentReports,
          currentUniqueUsers,
          currentCrashes,
          issueState.reportCount,
          issueState.crashCount,
          issueState.uniqueUserCount,
          issueId,
        );

        if (delta && delta.reportCount > 0) {
          stmtInsertPresence.run(
            issueId,
            fileId,
            delta.reportCount,
            delta.uniqueUserCount,
            delta.crashCount,
          );
        }
      }

      this.db.prepare(`DELETE FROM issue_file_users WHERE file_id = ?`).run(fileId);

      const durationMs = Date.now() - startMs;

      this.db
        .prepare(`UPDATE app_meta SET value = ? WHERE key = 'next_issue_seq'`)
        .run(String(nextIssueSeq));
      this.db
        .prepare(`UPDATE app_meta SET value = ? WHERE key = 'last_import_order'`)
        .run(String(importOrder));

      this.db
        .prepare(
          `UPDATE imported_files SET
            added_count = ?,
            duplicate_count = ?,
            invalid_count = ?,
            issues_created = ?,
            duration_ms = ?,
            min_report_time = ?,
            max_report_time = ?,
            new_issues_count = ?,
            ongoing_issues_count = ?,
            back_issues_count = ?,
            quiet_issues_count = ?
           WHERE id = ?`,
        )
        .run(
          addedCount,
          duplicateCount,
          invalidCount,
          issuesCreated,
          durationMs,
          minReportTime,
          maxReportTime,
          statusBreakdown.new,
          statusBreakdown.ongoing,
          statusBreakdown.back,
          statusBreakdown.quiet,
          fileId,
        );

      this.db.exec('COMMIT');

      return {
        fileId,
        filename,
        importOrder,
        importedAt,
        addedCount,
        duplicateCount,
        invalidCount,
        issuesCreated,
        durationMs,
        minReportTime,
        maxReportTime,
        statusBreakdown,
      };
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore rollback failure if transaction was already aborted
      }
      throw error;
    }
  }

  resetAll(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec(`
        DELETE FROM reports;
        DELETE FROM processed_report_ids;
        DELETE FROM issue_fingerprints;
        DELETE FROM issue_file_users;
        DELETE FROM issue_file_presence;
        DELETE FROM issue_users;
        DELETE FROM issue_releases;
        DELETE FROM issues;
        DELETE FROM imported_files;
        UPDATE app_meta SET value = '1' WHERE key = 'next_issue_seq';
        UPDATE app_meta SET value = '0' WHERE key = 'last_import_order';
      `);
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // Ignore secondary rollback error
      }
      throw error;
    }
  }

  private getReleasesForIssueIds(issueIds: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (issueIds.length === 0) return map;
    const placeholders = issueIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT issue_id, release FROM issue_releases WHERE issue_id IN (${placeholders}) ORDER BY release ASC`,
      )
      .all(...issueIds) as Array<{ issue_id: string; release: string }>;
    for (const row of rows) {
      let arr = map.get(row.issue_id);
      if (!arr) {
        arr = [];
        map.set(row.issue_id, arr);
      }
      arr.push(row.release);
    }
    return map;
  }

  private mapIssueRows(
    rows: Array<{
      id: string;
      title: string;
      status: IssueStatus;
      priority_score: number;
      current_reports: number;
      current_unique_users: number;
      current_crashes: number;
      report_count: number;
      crash_count: number;
      unique_user_count: number;
      first_seen: string;
      last_seen: string;
      created_at: string;
      primary_exception: string;
      root_exception: string;
    }>,
  ): IssueListItem[] {
    const releaseMap = this.getReleasesForIssueIds(rows.map((r) => r.id));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      priorityScore: r.priority_score,
      currentReports: r.current_reports,
      currentUniqueUsers: r.current_unique_users,
      currentCrashes: r.current_crashes,
      reportCount: r.report_count,
      crashCount: r.crash_count,
      uniqueUserCount: r.unique_user_count,
      firstSeen: r.first_seen,
      lastSeen: r.last_seen,
      createdAt: r.created_at,
      primaryException: r.primary_exception,
      rootException: r.root_exception,
      releases: releaseMap.get(r.id) ?? [],
    }));
  }

  getDashboard(): DashboardData {
    const countsRow = this.db
      .prepare(
        `SELECT
          COUNT(*) AS totalIssues,
          COALESCE(SUM(report_count), 0) AS totalReports,
          SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS newIssues,
          SUM(CASE WHEN status = 'ongoing' THEN 1 ELSE 0 END) AS ongoingIssues,
          SUM(CASE WHEN status = 'back' THEN 1 ELSE 0 END) AS backIssues,
          SUM(CASE WHEN status = 'quiet' THEN 1 ELSE 0 END) AS quietIssues
         FROM issues`,
      )
      .get() as {
      totalIssues: number;
      totalReports: number;
      newIssues: number | null;
      ongoingIssues: number | null;
      backIssues: number | null;
      quietIssues: number | null;
    };

    const userCountRow = this.db
      .prepare(`SELECT COUNT(DISTINCT user_id) AS count FROM issue_users`)
      .get() as { count: number };

    const filesCountRow = this.db
      .prepare(`SELECT COUNT(*) AS count FROM imported_files`)
      .get() as { count: number };

    const topIssueRows = this.db
      .prepare(
        `SELECT id, title, status, priority_score, current_reports, current_unique_users, current_crashes,
                report_count, crash_count, unique_user_count, first_seen, last_seen, created_at,
                primary_exception, root_exception
         FROM issues
         ORDER BY priority_score DESC, current_unique_users DESC, current_reports DESC, last_seen DESC, id ASC
         LIMIT 10`,
      )
      .all() as Array<{
      id: string;
      title: string;
      status: IssueStatus;
      priority_score: number;
      current_reports: number;
      current_unique_users: number;
      current_crashes: number;
      report_count: number;
      crash_count: number;
      unique_user_count: number;
      first_seen: string;
      last_seen: string;
      created_at: string;
      primary_exception: string;
      root_exception: string;
    }>;

    const allImports = this.listImports('asc');
    const recentImports = [...allImports].reverse().slice(0, 8);

    const newCount = countsRow.newIssues ?? 0;
    const ongoingCount = countsRow.ongoingIssues ?? 0;
    const backCount = countsRow.backIssues ?? 0;
    const quietCount = countsRow.quietIssues ?? 0;

    return {
      totals: {
        totalIssues: countsRow.totalIssues,
        totalReports: countsRow.totalReports,
        totalAffectedUsers: userCountRow.count,
        totalFilesImported: filesCountRow.count,
        newIssues: newCount,
        ongoingIssues: ongoingCount,
        backIssues: backCount,
        quietIssues: quietCount,
      },
      topIssues: this.mapIssueRows(topIssueRows),
      recentImports,
      reportsOverTime: allImports.map((imp) => ({
        fileId: imp.fileId,
        filename: imp.filename,
        importOrder: imp.importOrder,
        importedAt: imp.importedAt,
        minReportTime: imp.minReportTime,
        maxReportTime: imp.maxReportTime,
        addedCount: imp.addedCount,
        duplicateCount: imp.duplicateCount,
        invalidCount: imp.invalidCount,
        issuesCreated: imp.issuesCreated,
        newIssues: imp.statusBreakdown.new,
        ongoingIssues: imp.statusBreakdown.ongoing,
        backIssues: imp.statusBreakdown.back,
        quietIssues: imp.statusBreakdown.quiet,
      })),
      statusDistribution: [
        { status: 'new', count: newCount },
        { status: 'ongoing', count: ongoingCount },
        { status: 'back', count: backCount },
        { status: 'quiet', count: quietCount },
      ],
    };
  }

  listIssues(params: {
    search?: string;
    status?: IssueStatus | 'all';
    sort?: 'priority' | 'last_seen' | 'first_seen' | 'reports' | 'users';
    order?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }): {
    items: IssueListItem[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  } {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 25));
    const offset = (page - 1) * pageSize;

    const whereClauses: string[] = [];
    const bindParams: Array<string | number> = [];

    if (params.status && params.status !== 'all') {
      whereClauses.push(`status = ?`);
      bindParams.push(params.status);
    }

    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim()}%`;
      whereClauses.push(
        `(id LIKE ? OR title LIKE ? OR primary_exception LIKE ? OR root_exception LIKE ?)`,
      );
      bindParams.push(q, q, q, q);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const dir = params.order === 'asc' ? 'ASC' : 'DESC';

    let orderSql: string;
    switch (params.sort) {
      case 'last_seen':
        orderSql = `last_seen ${dir}, id ASC`;
        break;
      case 'first_seen':
        orderSql = `first_seen ${dir}, id ASC`;
        break;
      case 'reports':
        orderSql = `report_count ${dir}, priority_score DESC, id ASC`;
        break;
      case 'users':
        orderSql = `unique_user_count ${dir}, priority_score DESC, id ASC`;
        break;
      case 'priority':
      default:
        orderSql =
          params.order === 'asc'
            ? `priority_score ASC, current_unique_users ASC, id ASC`
            : `priority_score DESC, current_unique_users DESC, current_reports DESC, last_seen DESC, id ASC`;
        break;
    }

    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM issues ${whereSql}`)
      .get(...bindParams) as { total: number };

    const rows = this.db
      .prepare(
        `SELECT id, title, status, priority_score, current_reports, current_unique_users, current_crashes,
                report_count, crash_count, unique_user_count, first_seen, last_seen, created_at,
                primary_exception, root_exception
         FROM issues
         ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .all(...bindParams, pageSize, offset) as Array<{
      id: string;
      title: string;
      status: IssueStatus;
      priority_score: number;
      current_reports: number;
      current_unique_users: number;
      current_crashes: number;
      report_count: number;
      crash_count: number;
      unique_user_count: number;
      first_seen: string;
      last_seen: string;
      created_at: string;
      primary_exception: string;
      root_exception: string;
    }>;

    const total = countRow.total;
    return {
      items: this.mapIssueRows(rows),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  getIssueById(issueId: string): IssueDetail | null {
    const row = this.db
      .prepare(
        `SELECT id, title, status, priority_score, current_reports, current_unique_users, current_crashes,
                report_count, crash_count, unique_user_count, first_seen, last_seen, created_at,
                primary_exception, root_exception, example_stack_trace, example_report_id
         FROM issues WHERE id = ?`,
      )
      .get(issueId) as
      | {
          id: string;
          title: string;
          status: IssueStatus;
          priority_score: number;
          current_reports: number;
          current_unique_users: number;
          current_crashes: number;
          report_count: number;
          crash_count: number;
          unique_user_count: number;
          first_seen: string;
          last_seen: string;
          created_at: string;
          primary_exception: string;
          root_exception: string;
          example_stack_trace: string;
          example_report_id: string;
        }
      | undefined;

    if (!row) return null;

    const releaseDetails = this.db
      .prepare(
        `SELECT release, first_seen, last_seen, report_count
         FROM issue_releases WHERE issue_id = ? ORDER BY release ASC`,
      )
      .all(issueId) as Array<{
      release: string;
      first_seen: string;
      last_seen: string;
      report_count: number;
    }>;

    const presenceRows = this.db
      .prepare(
        `SELECT p.file_id, f.filename, f.import_order, f.imported_at,
                p.report_count, p.unique_user_count, p.crash_count
         FROM issue_file_presence p
         JOIN imported_files f ON f.id = p.file_id
         WHERE p.issue_id = ?
         ORDER BY f.import_order ASC`,
      )
      .all(issueId) as Array<{
      file_id: string;
      filename: string;
      import_order: number;
      imported_at: string;
      report_count: number;
      unique_user_count: number;
      crash_count: number;
    }>;

    const fpRows = this.db
      .prepare(
        `SELECT fp_type, fingerprint, evidence
         FROM issue_fingerprints
         WHERE issue_id = ? AND fp_type IN ('exact', 'variant', 'tail', 'unwrapped')
         ORDER BY created_at ASC`,
      )
      .all(issueId) as Array<{
      fp_type: string;
      fingerprint: string;
      evidence: string;
    }>;

    return {
      id: row.id,
      title: row.title,
      status: row.status,
      priorityScore: row.priority_score,
      currentReports: row.current_reports,
      currentUniqueUsers: row.current_unique_users,
      currentCrashes: row.current_crashes,
      reportCount: row.report_count,
      crashCount: row.crash_count,
      uniqueUserCount: row.unique_user_count,
      firstSeen: row.first_seen,
      lastSeen: row.last_seen,
      createdAt: row.created_at,
      primaryException: row.primary_exception,
      rootException: row.root_exception,
      releases: releaseDetails.map((r) => r.release),
      exampleStackTrace: row.example_stack_trace,
      exampleReportId: row.example_report_id,
      releaseDetails: releaseDetails.map((r) => ({
        release: r.release,
        firstSeen: r.first_seen,
        lastSeen: r.last_seen,
        reportCount: r.report_count,
      })),
      filePresenceHistory: presenceRows.map((p) => ({
        fileId: p.file_id,
        filename: p.filename,
        importOrder: p.import_order,
        importedAt: p.imported_at,
        reportCount: p.report_count,
        uniqueUserCount: p.unique_user_count,
        crashCount: p.crash_count,
      })),
      fingerprints: fpRows.map((f) => ({
        fpType: f.fp_type,
        fingerprint: f.fingerprint,
        evidence: f.evidence,
      })),
    };
  }

  getIssueReports(
    issueId: string,
    params: {
      page?: number;
      pageSize?: number;
      release?: string;
      crashed?: 'all' | 'yes' | 'no';
      search?: string;
    } = {},
  ): {
    items: ReportListItem[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  } | null {
    const exists = this.db.prepare(`SELECT 1 FROM issues WHERE id = ?`).get(issueId);
    if (!exists) return null;

    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 20));
    const offset = (page - 1) * pageSize;

    const whereClauses: string[] = ['r.issue_id = ?'];
    const bindParams: Array<string | number> = [issueId];

    if (params.release && params.release !== 'all') {
      whereClauses.push('r.release = ?');
      bindParams.push(params.release);
    }

    if (params.crashed === 'yes') {
      whereClauses.push('r.crashed = 1');
    } else if (params.crashed === 'no') {
      whereClauses.push('r.crashed = 0');
    }

    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim()}%`;
      whereClauses.push('(r.report_id LIKE ? OR r.device LIKE ? OR r.user_id LIKE ? OR r.error_message LIKE ?)');
      bindParams.push(q, q, q, q);
    }

    const whereSql = `WHERE ${whereClauses.join(' AND ')}`;
    const countRow = this.db
      .prepare(`SELECT COUNT(*) AS total FROM reports r ${whereSql}`)
      .get(...bindParams) as { total: number };

    const rows = this.db
      .prepare(
        `SELECT r.report_id, r.issue_id, r.file_id, f.filename, r.reported_at, r.release,
                r.user_id, r.device, r.crashed, r.exception_type, r.root_exception_type,
                r.error_message, r.stack_trace, r.match_method, r.match_confidence
         FROM reports r
         JOIN imported_files f ON f.id = r.file_id
         ${whereSql}
         ORDER BY r.reported_at DESC, r.report_id ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...bindParams, pageSize, offset) as Array<{
      report_id: string;
      issue_id: string;
      file_id: string;
      filename: string;
      reported_at: string;
      release: string;
      user_id: string | null;
      device: string;
      crashed: number;
      exception_type: string;
      root_exception_type: string;
      error_message: string;
      stack_trace: string;
      match_method: string;
      match_confidence: number;
    }>;

    const total = countRow.total;
    return {
      items: rows.map((r) => ({
        reportId: r.report_id,
        issueId: r.issue_id,
        fileId: r.file_id,
        filename: r.filename,
        reportedAt: r.reported_at,
        release: r.release,
        userId: r.user_id,
        device: r.device,
        crashed: r.crashed === 1,
        exceptionType: r.exception_type,
        rootExceptionType: r.root_exception_type,
        errorMessage: r.error_message,
        stackTrace: r.stack_trace,
        matchMethod: r.match_method,
        matchConfidence: r.match_confidence,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    };
  }

  listImports(order: 'asc' | 'desc' = 'desc'): ImportSummary[] {
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    const rows = this.db
      .prepare(
        `SELECT id, filename, import_order, imported_at, added_count, duplicate_count,
                invalid_count, issues_created, duration_ms, min_report_time, max_report_time,
                new_issues_count, ongoing_issues_count, back_issues_count, quiet_issues_count
         FROM imported_files
         ORDER BY import_order ${dir}`,
      )
      .all() as Array<{
      id: string;
      filename: string;
      import_order: number;
      imported_at: string;
      added_count: number;
      duplicate_count: number;
      invalid_count: number;
      issues_created: number;
      duration_ms: number;
      min_report_time: string | null;
      max_report_time: string | null;
      new_issues_count: number;
      ongoing_issues_count: number;
      back_issues_count: number;
      quiet_issues_count: number;
    }>;

    return rows.map((r) => ({
      fileId: r.id,
      filename: r.filename,
      importOrder: r.import_order,
      importedAt: r.imported_at,
      addedCount: r.added_count,
      duplicateCount: r.duplicate_count,
      invalidCount: r.invalid_count,
      issuesCreated: r.issues_created,
      durationMs: r.duration_ms,
      minReportTime: r.min_report_time,
      maxReportTime: r.max_report_time,
      statusBreakdown: {
        new: r.new_issues_count,
        ongoing: r.ongoing_issues_count,
        back: r.back_issues_count,
        quiet: r.quiet_issues_count,
      },
    }));
  }
}
