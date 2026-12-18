import { IssueStatus, PriorityBreakdown } from './types.js';

export interface PriorityInput {
  status: IssueStatus;
  currentUniqueUsers: number;
  currentReports: number;
  currentCrashes: number;
  cumulativeUniqueUsers: number;
  cumulativeReports: number;
}

/**
 * Computes an explainable, current-impact priority score.
 *
 * Design principles:
 * 1. Active issues (new/ongoing/back) always rank above quiet issues (+1000 baseline).
 * 2. Distinct affected users in the current file carry the primary weight (12x) so an issue
 *    affecting 50 users outranks one spamming 200 reports from 2 users.
 * 3. Actual crashes (crashed=yes) receive explicit additional weight over caught non-fatal errors.
 * 4. Sub-linear report volume term (sqrt) prevents noisy retries from dominating user breadth.
 * 5. Small cumulative tie-breaker distinguishes active issues with identical current-week metrics.
 */
export function computePriority(input: PriorityInput): PriorityBreakdown {
  const isActive = input.status !== 'quiet' && input.currentReports > 0;
  const crashRatio =
    input.currentReports > 0 ? input.currentCrashes / input.currentReports : 0;

  let score: number;
  if (isActive) {
    score =
      1000 +
      input.currentUniqueUsers * 12 +
      input.currentCrashes * 3 +
      Math.sqrt(input.currentReports) * 15 +
      crashRatio * 80 +
      Math.log1p(input.cumulativeUniqueUsers) * 0.05;
  } else {
    score =
      50 +
      Math.log1p(input.cumulativeUniqueUsers) * 10 +
      Math.log1p(input.cumulativeReports) * 2;
  }

  return {
    score: Math.round(score * 1000) / 1000,
    isActive,
    currentUniqueUsers: input.currentUniqueUsers,
    currentReports: input.currentReports,
    currentCrashes: input.currentCrashes,
    crashRatio: Math.round(crashRatio * 1000) / 1000,
    cumulativeUniqueUsers: input.cumulativeUniqueUsers,
  };
}
