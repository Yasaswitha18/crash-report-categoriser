export type IssueStatus = 'new' | 'ongoing' | 'back' | 'quiet';

export type MatchMethod =
  | 'exact_fp'
  | 'variant_fp'
  | 'similarity'
  | 'new_issue';

export interface ExceptionHeader {
  exceptionType: string;
  message: string;
}

export interface StackFrame {
  raw: string;
  /** Full qualified symbol (e.g. com.foo.Bar.baz or Class.method) */
  qualifiedSymbol: string;
  packageName: string;
  className: string;
  methodName: string;
  /** Enclosing class/method with lambda index stripped (e.g. EditorViewModel$onTextChanged) */
  stableSymbol: string;
  fileName: string | null;
  lineNumber: number | null;
  isAppFrame: boolean;
  isBoilerplate: boolean;
  section: 'primary' | 'cause' | 'suppressed';
}

export interface ParsedReport {
  reportId: string;
  reportedAt: string; // Canonical ISO-8601 UTC string
  rawTime: string;
  release: string;
  userId: string | null;
  device: string;
  crashed: boolean;
  exceptionType: string;
  rootExceptionType: string;
  errorMessage: string;
  stackTrace: string;
  /** Only populated in explicit offline evaluation mode; ignored in production. */
  labelledIssueId?: string;
}

export type ParseRecord =
  | {
      valid: true;
      lineNumber: number;
      report: ParsedReport;
    }
  | {
      valid: false;
      lineNumber: number;
      reportId: string | null;
      reasons: string[];
    };

export interface NormalizedReportSignature {
  primaryException: string;
  rootException: string;
  exceptionChain: string[];
  exceptionFamily: string;
  normalizedPrimaryMessage: string;
  normalizedRootMessage: string;
  messageShape: string;
  /** Meaningful frames belonging to the app (or app hints extracted from msg if none) */
  appFrames: StackFrame[];
  /** Meaningful non-boilerplate framework/library frames */
  meaningfulFrames: StackFrame[];
  /** Inferred or extracted app symbol hints (e.g. from RecyclerView adapter message) */
  embeddedAppSymbols: string[];
  hasAppFrames: boolean;
  isSharedEntryHelper: boolean;
}

export interface CandidateFingerprints {
  /** Level 1: strict structural fingerprint */
  exactFp: string;
  /** Level 2: variant / tail / collapsed fingerprint(s) */
  variantFps: Array<{ fpType: 'variant' | 'tail' | 'lambda_norm' | 'unwrapped'; value: string }>;
  /** Indexed retrieval keys for Level 3 similarity search */
  indexKeys: Array<{ fpType: string; value: string }>;
}

export interface MatchResult {
  issueId: string | null;
  method: MatchMethod;
  confidence: number;
  evidence: string;
  shouldRegisterAlias: boolean;
}

export interface PriorityBreakdown {
  score: number;
  isActive: boolean;
  currentUniqueUsers: number;
  currentReports: number;
  currentCrashes: number;
  crashRatio: number;
  cumulativeUniqueUsers: number;
}
