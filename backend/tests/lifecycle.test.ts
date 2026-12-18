import { describe, it, expect } from 'vitest';
import { computeIssueStatus } from '../src/domain/lifecycle.js';

describe('issue lifecycle status transitions', () => {
  it('computes new, ongoing, quiet, and back across consecutive weeks', () => {
    // Week 1: appears -> new
    expect(
      computeIssueStatus({
        presentInCurrentFile: true,
        presentInPreviousFile: false,
        presentInAnyEarlierFile: false,
      }),
    ).toBe('new');

    // Week 2: appears again -> ongoing
    expect(
      computeIssueStatus({
        presentInCurrentFile: true,
        presentInPreviousFile: true,
        presentInAnyEarlierFile: true,
      }),
    ).toBe('ongoing');

    // Week 3: absent -> quiet
    expect(
      computeIssueStatus({
        presentInCurrentFile: false,
        presentInPreviousFile: true,
        presentInAnyEarlierFile: true,
      }),
    ).toBe('quiet');

    // Week 4: absent again -> remains quiet
    expect(
      computeIssueStatus({
        presentInCurrentFile: false,
        presentInPreviousFile: false,
        presentInAnyEarlierFile: true,
      }),
    ).toBe('quiet');

    // Week 5: reappears after multiple quiet weeks -> back
    expect(
      computeIssueStatus({
        presentInCurrentFile: true,
        presentInPreviousFile: false,
        presentInAnyEarlierFile: true,
      }),
    ).toBe('back');

    // Week 6: continues after returning -> ongoing
    expect(
      computeIssueStatus({
        presentInCurrentFile: true,
        presentInPreviousFile: true,
        presentInAnyEarlierFile: true,
      }),
    ).toBe('ongoing');
  });
});
