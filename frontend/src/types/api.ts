export type IssueStatus = 'new' | 'ongoing' | 'back' | 'quiet';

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

export interface BatchImportResult {
  files: ImportSummary[];
  summary: {
    filesProcessed: number;
    totalAdded: number;
    totalDuplicates: number;
    totalInvalid: number;
    totalIssuesCreated: number;
    totalDurationMs: number;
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

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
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

export interface HealthData {
  status: string;
  database: string;
  uptimeSeconds: number;
  maxUploadMb: number;
}
