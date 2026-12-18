import { describe, it, expect } from 'vitest';
import { computePriority } from '../src/domain/priority.js';

describe('priority scoring formula', () => {
  it('ranks broader user impact above high-volume reports from few users', () => {
    const broadImpact = computePriority({
      status: 'ongoing',
      currentUniqueUsers: 80,
      currentReports: 90,
      currentCrashes: 90,
      cumulativeUniqueUsers: 80,
      cumulativeReports: 90,
    });
    const noisyFewUsers = computePriority({
      status: 'ongoing',
      currentUniqueUsers: 3,
      currentReports: 300,
      currentCrashes: 0,
      cumulativeUniqueUsers: 3,
      cumulativeReports: 300,
    });
    expect(broadImpact.score).toBeGreaterThan(noisyFewUsers.score);
  });

  it('always ranks active current-week issues above quiet historical issues', () => {
    const smallActive = computePriority({
      status: 'new',
      currentUniqueUsers: 1,
      currentReports: 1,
      currentCrashes: 1,
      cumulativeUniqueUsers: 1,
      cumulativeReports: 1,
    });
    const hugeQuiet = computePriority({
      status: 'quiet',
      currentUniqueUsers: 0,
      currentReports: 0,
      currentCrashes: 0,
      cumulativeUniqueUsers: 5000,
      cumulativeReports: 20000,
    });
    expect(smallActive.score).toBeGreaterThan(hugeQuiet.score);
  });

  it('weighs fatal crashes above caught non-fatal errors for equal user counts', () => {
    const fatal = computePriority({
      status: 'ongoing',
      currentUniqueUsers: 20,
      currentReports: 25,
      currentCrashes: 25,
      cumulativeUniqueUsers: 20,
      cumulativeReports: 25,
    });
    const caught = computePriority({
      status: 'ongoing',
      currentUniqueUsers: 20,
      currentReports: 25,
      currentCrashes: 0,
      cumulativeUniqueUsers: 20,
      cumulativeReports: 25,
    });
    expect(fatal.score).toBeGreaterThan(caught.score);
  });
});
