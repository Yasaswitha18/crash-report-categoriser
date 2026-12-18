import { buildFingerprints } from './fingerprinter.js';
import {
  CandidateFingerprints,
  MatchResult,
  NormalizedReportSignature,
  StackFrame,
} from './types.js';

export interface StoredIssueCandidate {
  issueId: string;
  title: string;
  titleQuality: number;
  signature: NormalizedReportSignature;
}

export interface FingerprintLookup {
  findByFingerprint(fpType: string, fingerprint: string): string[];
  findCandidatesByKeys(
    keys: Array<{ fpType: string; value: string }>,
    priorityIssueIds?: string[],
    limit?: number,
  ): StoredIssueCandidate[];
}

function shortClassName(fqcn: string): string {
  const dot = fqcn.lastIndexOf('.');
  return dot >= 0 ? fqcn.slice(dot + 1) : fqcn;
}

const GENERIC_CLASS_TOKENS = new Set([
  'fragment',
  'activity',
  'view',
  'viewmodel',
  'model',
  'adapter',
  'worker',
  'service',
  'manager',
  'helper',
  'handler',
  'controller',
  'repository',
  'store',
  'provider',
  'util',
  'utils',
  'impl',
  'base',
  'companion',
]);

function splitCamelTokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function classDomainTokens(className: string): string[] {
  const outer = className.split('$')[0] ?? className;
  const tokens = splitCamelTokens(outer).filter((t) => !GENERIC_CLASS_TOKENS.has(t));
  return tokens.length > 0 ? tokens : splitCamelTokens(outer);
}

function hasClassDomainOverlap(a: StackFrame, b: StackFrame): boolean {
  const aOuter = a.className.split('$')[0] ?? a.className;
  const bOuter = b.className.split('$')[0] ?? b.className;
  if (aOuter === bOuter) return true;
  const tokA = classDomainTokens(a.className);
  const tokB = new Set(classDomainTokens(b.className));
  return tokA.some((t) => tokB.has(t));
}

function diceCoefficient(aTokens: string[], bTokens: string[]): number {
  if (aTokens.length === 0 && bTokens.length === 0) return 1;
  if (aTokens.length === 0 || bTokens.length === 0) return 0;
  const setA = new Set(aTokens);
  const setB = new Set(bTokens);
  let overlap = 0;
  for (const t of setA) {
    if (setB.has(t)) overlap++;
  }
  return (2 * overlap) / (setA.size + setB.size);
}

function sameAppRoot(pkgA: string, pkgB: string): boolean {
  if (!pkgA || !pkgB) return false;
  if (pkgA === pkgB) return true;
  const partsA = pkgA.split('.');
  const partsB = pkgB.split('.');
  return partsA.length >= 2 && partsB.length >= 2 && partsA[0] === partsB[0] && partsA[1] === partsB[1];
}

function frameSimilarity(a: StackFrame, b: StackFrame): number {
  if (a.stableSymbol === b.stableSymbol) return 1.0;

  const aOuter = a.className.split('$')[0] ?? a.className;
  const bOuter = b.className.split('$')[0] ?? b.className;

  if (a.packageName === b.packageName && aOuter === bOuter && a.methodName === b.methodName) {
    return 0.92;
  }

  // Code moved between packages within the same app namespace
  if (sameAppRoot(a.packageName, b.packageName) && aOuter === bOuter && a.methodName === b.methodName) {
    return 0.85;
  }

  const sameModule =
    a.packageName !== '' &&
    b.packageName !== '' &&
    (a.packageName === b.packageName ||
      a.packageName.split('.').slice(0, -1).join('.') ===
        b.packageName.split('.').slice(0, -1).join('.'));

  if (!sameModule) return 0;

  const symSim = diceCoefficient(
    [...classDomainTokens(a.className), ...splitCamelTokens(a.methodName)],
    [...classDomainTokens(b.className), ...splitCamelTokens(b.methodName)],
  );

  // Only credit soft symbol similarity within the same package/module when domain naming overlaps meaningfully
  return symSim >= 0.35 && hasClassDomainOverlap(a, b) ? 0.35 + symSim * 0.45 : 0;
}

function weightedLcsFrames(framesA: StackFrame[], framesB: StackFrame[]): number {
  const n = Math.min(framesA.length, 10);
  const m = Math.min(framesB.length, 10);
  if (n === 0 || m === 0) return 0;

  const dp: number[][] = Array.from({ length: n + 1 }, () => Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const sim = frameSimilarity(framesA[i - 1]!, framesB[j - 1]!);
      const diag = (dp[i - 1]?.[j - 1] ?? 0) + (sim >= 0.45 ? sim : 0);
      const up = dp[i - 1]?.[j] ?? 0;
      const left = dp[i]?.[j - 1] ?? 0;
      dp[i]![j] = Math.max(diag, up, left);
    }
  }
  const best = dp[n]?.[m] ?? 0;
  return (2 * best) / (n + m);
}

/**
 * Checks if one frame sequence is simply the other with 1-2 newly extracted helper frames
 * inserted at the top (e.g., FeedAdapter.bindAuthor -> FeedAdapter.bindEntry -> onBindViewHolder
 * vs FeedAdapter.bindEntry -> onBindViewHolder).
 */
function contiguousSuffixMatch(framesA: StackFrame[], framesB: StackFrame[]): number {
  if (framesA.length === 0 || framesB.length === 0) return 0;
  const shorter = framesA.length <= framesB.length ? framesA : framesB;
  const longer = framesA.length <= framesB.length ? framesB : framesA;
  const diff = longer.length - shorter.length;
  if (diff <= 0 || diff > 2) return 0;

  let allMatch = true;
  for (let i = 0; i < shorter.length; i++) {
    if (shorter[i]!.stableSymbol !== longer[i + diff]!.stableSymbol) {
      allMatch = false;
      break;
    }
  }
  if (!allMatch) return 0;

  // Verify newly inserted top frame(s) are in the same package/app root as the matched entry frame
  const entryPkg = shorter[0]!.packageName;
  const insertedSamePkg = longer.slice(0, diff).every((f) => f.packageName === entryPkg || sameAppRoot(f.packageName, entryPkg));
  if (!insertedSamePkg) return 0;

  return shorter.length >= 2 ? 0.92 : 0.85;
}

/**
 * Detects conflicting structural discriminators in exception messages
 * (e.g., HTTP 401 vs HTTP 500, /v2/me vs /v2/entries, "at index 0" vs "at index 19").
 */
export function hasMessageDiscriminatorConflict(msgA: string, msgB: string): boolean {
  if (!msgA || !msgB) return false;
  if (msgA === msgB) return false;

  // Conflicting HTTP status codes
  const httpA = /\bHTTP\s+(\d{3})\b/i.exec(msgA)?.[1];
  const httpB = /\bHTTP\s+(\d{3})\b/i.exec(msgB)?.[1];
  if (httpA && httpB && httpA !== httpB) return true;

  // Conflicting URL paths (ignoring normalized query param values)
  const urlA = /https?:\/\/[^\s?]+/.exec(msgA)?.[0];
  const urlB = /https?:\/\/[^\s?]+/.exec(msgB)?.[0];
  if (urlA && urlB && urlA !== urlB) return true;

  // Conflicting JSON paths (e.g. $.entries[*].mood vs $.profile.name)
  const jsonA = /\$\.[a-zA-Z0-9_.*[\]]+/.exec(msgA)?.[0];
  const jsonB = /\$\.[a-zA-Z0-9_.*[\]]+/.exec(msgB)?.[0];
  if (jsonA && jsonB && jsonA !== jsonB) return true;

  // Conflicting parse index positions ("at index 0" vs "at index 19")
  const idxA = /\bat index\s+(\d+)\b/i.exec(msgA)?.[1];
  const idxB = /\bat index\s+(\d+)\b/i.exec(msgB)?.[1];
  if (idxA && idxB && idxA !== idxB) return true;

  // Conflicting ComponentInfo activity names
  const compA = /ComponentInfo\{([^}]+)\}/.exec(msgA)?.[1];
  const compB = /ComponentInfo\{([^}]+)\}/.exec(msgB)?.[1];
  if (compA && compB && compA !== compB) return true;

  return false;
}

function sigMessageSpecific(messageShape: string): boolean {
  return messageShape.length >= 25 && !isNullSentinelMessage(messageShape);
}

function isNullSentinelMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower === '' ||
    lower.includes('required value was null') ||
    lower.includes('null object reference') ||
    lower.includes('parameter specified as non-null is null')
  );
}

function messageSimilarity(sigA: NormalizedReportSignature, sigB: NormalizedReportSignature): number {
  const a = sigA.messageShape;
  const b = sigB.messageShape;
  if (a === b) {
    return a.length > 0 ? 1.0 : 0.7;
  }
  if (
    sigA.exceptionFamily === 'NULL_DEREF' &&
    sigB.exceptionFamily === 'NULL_DEREF' &&
    isNullSentinelMessage(a) &&
    isNullSentinelMessage(b)
  ) {
    return 0.7;
  }
  if (!a || !b) return 0.2;
  return diceCoefficient(splitCamelTokens(a), splitCamelTokens(b));
}

/**
 * Computes conservative similarity between an incoming normalized signature and a candidate issue.
 */
export function scoreCandidateMatch(
  incoming: NormalizedReportSignature,
  candidate: NormalizedReportSignature,
): { score: number; reason: string } {
  const sameRootExc = incoming.rootException === candidate.rootException;
  const sameFamily = incoming.exceptionFamily === candidate.exceptionFamily;
  const sharedChain = incoming.exceptionChain.some((e) => candidate.exceptionChain.includes(e));

  if (!sameRootExc && !sameFamily && !sharedChain) {
    return { score: 0, reason: 'incompatible_exception' };
  }

  if (hasMessageDiscriminatorConflict(incoming.messageShape, candidate.messageShape)) {
    return { score: 0, reason: 'conflicting_message_discriminator' };
  }

  // Guard against merging distinct callers of shared helper/base-class methods
  if (
    (incoming.isSharedEntryHelper || candidate.isSharedEntryHelper) &&
    incoming.appFrames[0]?.stableSymbol === candidate.appFrames[0]?.stableSymbol
  ) {
    const callerA = incoming.appFrames[1]?.stableSymbol;
    const callerB = candidate.appFrames[1]?.stableSymbol;
    if (callerA && callerB && callerA !== callerB) {
      return { score: 0, reason: 'shared_helper_divergent_caller' };
    }
  }

  // Exception score (0.20)
  let excScore = 0;
  if (sameRootExc) excScore = 1.0;
  else if (sameFamily) excScore = 0.85;
  else if (sharedChain) excScore = 0.55;

  // Message score (0.25)
  const msgSim = messageSimilarity(incoming, candidate);

  // Stack similarity (0.40) + Context alignment (0.15)
  let stackSim = 0;
  let contextSim = 0;

  if (incoming.hasAppFrames && candidate.hasAppFrames) {
    const lcs = weightedLcsFrames(incoming.appFrames, candidate.appFrames);
    const suffix = contiguousSuffixMatch(incoming.appFrames, candidate.appFrames);
    stackSim = Math.max(lcs, suffix);

    // Caller alignment: compare bottom/caller frames and package
    const callerA = incoming.appFrames[incoming.appFrames.length - 1]!;
    const callerB = candidate.appFrames[candidate.appFrames.length - 1]!;
    const topPkgA = incoming.appFrames[0]!.packageName;
    const topPkgB = candidate.appFrames[0]!.packageName;

    if (callerA.stableSymbol === callerB.stableSymbol) {
      contextSim += 0.7;
    } else if (callerA.packageName === callerB.packageName) {
      contextSim += 0.35;
    }
    if (topPkgA && topPkgA === topPkgB) {
      contextSim += 0.3;
    }
    contextSim = Math.min(1, contextSim);
  } else if (!incoming.hasAppFrames && !candidate.hasAppFrames) {
    // Framework-only traces must have strong frame + message agreement
    const fwLcs = weightedLcsFrames(incoming.meaningfulFrames, candidate.meaningfulFrames);
    const embMatch =
      incoming.embeddedAppSymbols.length > 0 && candidate.embeddedAppSymbols.length > 0
        ? diceCoefficient(incoming.embeddedAppSymbols, candidate.embeddedAppSymbols)
        : msgSim;
    stackSim = fwLcs;
    contextSim = embMatch;
  } else {
    // One has app frames and the other does not: conservative penalty
    return { score: 0, reason: 'app_vs_framework_mismatch' };
  }

  // Extra safety: prevent merging unrelated top classes sharing only a generic caller/message
  if (incoming.hasAppFrames && candidate.hasAppFrames) {
    const topA = incoming.appFrames[0]!;
    const topB = candidate.appFrames[0]!;
    const suffix = contiguousSuffixMatch(incoming.appFrames, candidate.appFrames);
    if (topA.stableSymbol !== topB.stableSymbol && suffix === 0) {
      if (msgSim < 0.75 && stackSim < 0.65) {
        return { score: 0, reason: 'divergent_top_frame_and_message' };
      }
      if (!hasClassDomainOverlap(topA, topB)) {
        const sharedDeepCallers = incoming.appFrames
          .slice(1)
          .filter((f) => candidate.appFrames.slice(1).some((c) => c.stableSymbol === f.stableSymbol))
          .length;
        const specificExactMsg = sigMessageSpecific(incoming.messageShape) && msgSim === 1.0;
        if (sharedDeepCallers < 2 || !specificExactMsg) {
          return { score: 0, reason: 'divergent_top_app_class' };
        }
      }
    }
  }

  const totalScore = excScore * 0.2 + msgSim * 0.25 + stackSim * 0.4 + contextSim * 0.15;
  return {
    score: Math.round(totalScore * 1000) / 1000,
    reason: `exc=${excScore.toFixed(2)},msg=${msgSim.toFixed(2)},stk=${stackSim.toFixed(2)},ctx=${contextSim.toFixed(2)}`,
  };
}

export const MATCH_THRESHOLD = 0.78;

/**
 * Resolves an incoming report to an existing issue (via Level 1 exact fingerprint,
 * Level 2 structural variant fingerprints, or Level 3 indexed similarity matching),
 * or returns null to indicate a new issue should be created.
 */
export function matchReportToIssue(
  sig: NormalizedReportSignature,
  fps: CandidateFingerprints,
  lookup: FingerprintLookup,
): MatchResult {
  // Level 1: Exact structural fingerprint
  const exactHits = lookup.findByFingerprint('exact', fps.exactFp);
  if (exactHits.length === 1 && exactHits[0]) {
    return {
      issueId: exactHits[0],
      method: 'exact_fp',
      confidence: 1.0,
      evidence: `exact_fp:${fps.exactFp}`,
      shouldRegisterAlias: false,
    };
  }

  // Level 2: Structural variant fingerprints (verify compatibility to prevent hash collisions)
  const variantCandidateIds = new Set<string>();
  for (const v of fps.variantFps) {
    for (const id of lookup.findByFingerprint(v.fpType, v.value)) {
      variantCandidateIds.add(id);
    }
  }

  // Level 3: Indexed candidate retrieval via blocking keys (always including any Level 2 hits)
  const candidates = lookup.findCandidatesByKeys(
    fps.indexKeys,
    Array.from(variantCandidateIds),
    25,
  );

  if (variantCandidateIds.size > 0) {
    const variantMatches = candidates.filter((c) => variantCandidateIds.has(c.issueId));
    for (const cand of variantMatches) {
      const check = scoreCandidateMatch(sig, cand.signature);
      if (check.score >= 0.5) {
        return {
          issueId: cand.issueId,
          method: 'variant_fp',
          confidence: Math.max(0.9, check.score),
          evidence: `variant_fp(${check.reason})`,
          shouldRegisterAlias: true,
        };
      }
    }
  }

  let bestCandidate: StoredIssueCandidate | null = null;
  let bestScore = 0;
  let bestReason = '';

  for (const cand of candidates) {
    const { score, reason } = scoreCandidateMatch(sig, cand.signature);
    if (score > bestScore) {
      bestScore = score;
      bestCandidate = cand;
      bestReason = reason;
    }
  }

  if (bestCandidate && bestScore >= MATCH_THRESHOLD) {
    return {
      issueId: bestCandidate.issueId,
      method: 'similarity',
      confidence: bestScore,
      evidence: `similarity(${bestReason})`,
      shouldRegisterAlias: true,
    };
  }

  return {
    issueId: null,
    method: 'new_issue',
    confidence: 1.0,
    evidence: bestCandidate
      ? `below_threshold(${bestScore.toFixed(3)}<${MATCH_THRESHOLD},${bestReason})`
      : 'no_candidates',
    shouldRegisterAlias: true,
  };
}

/**
 * Generates a concise developer-friendly issue title and a quality score
 * so titles can be upgraded if a later report provides clearer context.
 */
export function generateIssueTitle(
  sig: NormalizedReportSignature,
): { title: string; titleQuality: number } {
  const shortExc = shortClassName(sig.rootException);
  let location = '';
  let quality = 1;

  if (sig.appFrames[0]) {
    const f = sig.appFrames[0];
    const outerClass = shortClassName(f.className.split('$')[0] ?? f.className);
    location = `${outerClass}.${f.methodName}`;
    quality = 3;
    // Include caller context when leaf is a shared utility
    if (sig.isSharedEntryHelper && sig.appFrames[1]) {
      const caller = sig.appFrames[1];
      const callerCls = shortClassName(caller.className.split('$')[0] ?? caller.className);
      location = `${outerClass}.${f.methodName} ← ${callerCls}.${caller.methodName}`;
      quality = 4;
    }
  } else if (sig.embeddedAppSymbols[0]) {
    location = shortClassName(sig.embeddedAppSymbols[0]);
    quality = 2;
  } else if (sig.meaningfulFrames[0]) {
    const f = sig.meaningfulFrames[0];
    location = `${shortClassName(f.className)}.${f.methodName}`;
    quality = 2;
  }

  const rawSummary = (sig.normalizedRootMessage || sig.normalizedPrimaryMessage || '')
    .replace(/\?[a-zA-Z0-9_=&<>]+/g, '')
    .replace(/<UUID>/g, '[id]')
    .replace(/<HEX>/g, '[hex]')
    .replace(/<TS>/g, '[timestamp]')
    .replace(/<DATE>/g, '[date]')
    .replace(/<LOCALE>/g, '[locale]')
    .replace(/<PACK>/g, '[pack]')
    .replace(/<KEY>/g, '[key]')
    .replace(/<FILE>/g, '[file]')
    .replace(/<N>/g, '*')
    .replace(/\s+/g, ' ')
    .trim();
  const conciseSummary =
    rawSummary.length > 56 ? `${rawSummary.slice(0, 53).trimEnd()}...` : rawSummary;

  let title = location ? `${shortExc} in ${location}` : shortExc;
  if (conciseSummary && !conciseSummary.toLowerCase().includes(shortExc.toLowerCase())) {
    title = `${title}: ${conciseSummary}`;
    quality += 1;
  }

  if (title.length > 115) {
    title = `${title.slice(0, 112).trimEnd()}...`;
  }

  return { title, titleQuality: quality };
}

export { buildFingerprints };
