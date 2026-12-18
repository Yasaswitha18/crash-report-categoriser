import { IssueStatus } from './types.js';

/**
 * Computes an issue's lifecycle status after a file import:
 * - new: appeared in current file, never in earlier files
 * - ongoing: appeared in current file and immediately previous file
 * - back: appeared in current file and an earlier file, but NOT immediately previous file
 * - quiet: appeared in an earlier file, NOT in current file
 */
export function computeIssueStatus(params: {
  presentInCurrentFile: boolean;
  presentInPreviousFile: boolean;
  presentInAnyEarlierFile: boolean;
}): IssueStatus {
  const { presentInCurrentFile, presentInPreviousFile, presentInAnyEarlierFile } = params;

  if (presentInCurrentFile) {
    if (!presentInAnyEarlierFile) {
      return 'new';
    }
    if (presentInPreviousFile) {
      return 'ongoing';
    }
    return 'back';
  }

  return 'quiet';
}
