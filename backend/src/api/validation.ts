import { IssueStatus } from '../domain/types.js';

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code = 'BAD_REQUEST',
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export function parsePositiveInt(
  raw: unknown,
  fallback: number,
  max: number,
  fieldName: string,
): number {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new HttpError(400, `Query parameter "${fieldName}" must be a positive integer.`, 'VALIDATION_ERROR');
  }
  return Math.min(max, parsed);
}

const VALID_STATUSES = new Set<string>(['all', 'new', 'ongoing', 'back', 'quiet']);
export function parseIssueStatusFilter(raw: unknown): IssueStatus | 'all' {
  if (raw === undefined || raw === '') return 'all';
  const str = String(raw).toLowerCase();
  if (!VALID_STATUSES.has(str)) {
    throw new HttpError(
      400,
      `Invalid status filter "${str}". Allowed: all, new, ongoing, back, quiet.`,
      'VALIDATION_ERROR',
    );
  }
  return str as IssueStatus | 'all';
}

const VALID_SORTS = new Set<string>(['priority', 'last_seen', 'first_seen', 'reports', 'users']);
export function parseIssueSort(
  raw: unknown,
): 'priority' | 'last_seen' | 'first_seen' | 'reports' | 'users' {
  if (raw === undefined || raw === '') return 'priority';
  const str = String(raw).toLowerCase();
  if (!VALID_SORTS.has(str)) {
    throw new HttpError(
      400,
      `Invalid sort "${str}". Allowed: priority, last_seen, first_seen, reports, users.`,
      'VALIDATION_ERROR',
    );
  }
  return str as 'priority' | 'last_seen' | 'first_seen' | 'reports' | 'users';
}

export function parseSortOrder(raw: unknown, defaultOrder: 'asc' | 'desc' = 'desc'): 'asc' | 'desc' {
  if (raw === undefined || raw === '') return defaultOrder;
  const str = String(raw).toLowerCase();
  if (str !== 'asc' && str !== 'desc') {
    throw new HttpError(400, `Invalid order "${str}". Allowed: asc, desc.`, 'VALIDATION_ERROR');
  }
  return str;
}

export function parseCrashedFilter(raw: unknown): 'all' | 'yes' | 'no' {
  if (raw === undefined || raw === '') return 'all';
  const str = String(raw).toLowerCase();
  if (str !== 'all' && str !== 'yes' && str !== 'no') {
    throw new HttpError(400, `Invalid crashed filter "${str}". Allowed: all, yes, no.`, 'VALIDATION_ERROR');
  }
  return str;
}
