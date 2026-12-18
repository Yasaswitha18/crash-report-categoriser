import {
  BatchImportResult,
  DashboardData,
  HealthData,
  ImportSummary,
  IssueDetail,
  IssueListItem,
  IssueStatus,
  PaginatedResponse,
  ReportListItem,
} from '../types/api';

const BASE_URL = import.meta.env.VITE_API_BASE_URL || '/api';

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code = 'API_ERROR',
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${BASE_URL}${path}`, init);
  let body: { ok?: boolean; data?: T; error?: { code?: string; message?: string } } | null = null;
  try {
    body = (await response.json()) as {
      ok?: boolean;
      data?: T;
      error?: { code?: string; message?: string };
    };
  } catch {
    throw new ApiClientError(`Server returned invalid response (${response.status}).`, response.status);
  }

  if (!response.ok || !body?.ok) {
    throw new ApiClientError(
      body?.error?.message || `Request failed with status ${response.status}`,
      response.status,
      body?.error?.code || 'API_ERROR',
    );
  }

  return body.data as T;
}

export const api = {
  getHealth(): Promise<HealthData> {
    return requestJson<HealthData>('/health');
  },

  getDashboard(): Promise<DashboardData> {
    return requestJson<DashboardData>('/dashboard');
  },

  getIssues(params: {
    search?: string;
    status?: IssueStatus | 'all';
    sort?: 'priority' | 'last_seen' | 'first_seen' | 'reports' | 'users';
    order?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
  }): Promise<PaginatedResponse<IssueListItem>> {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.status && params.status !== 'all') qs.set('status', params.status);
    if (params.sort) qs.set('sort', params.sort);
    if (params.order) qs.set('order', params.order);
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    return requestJson<PaginatedResponse<IssueListItem>>(`/issues?${qs.toString()}`);
  },

  getIssue(id: string): Promise<IssueDetail> {
    return requestJson<IssueDetail>(`/issues/${encodeURIComponent(id)}`);
  },

  getIssueReports(
    id: string,
    params: {
      page?: number;
      pageSize?: number;
      release?: string;
      crashed?: 'all' | 'yes' | 'no';
      search?: string;
    },
  ): Promise<PaginatedResponse<ReportListItem>> {
    const qs = new URLSearchParams();
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params.release && params.release !== 'all') qs.set('release', params.release);
    if (params.crashed && params.crashed !== 'all') qs.set('crashed', params.crashed);
    if (params.search) qs.set('search', params.search);
    return requestJson<PaginatedResponse<ReportListItem>>(
      `/issues/${encodeURIComponent(id)}/reports?${qs.toString()}`,
    );
  },

  getImports(order: 'asc' | 'desc' = 'desc'): Promise<{ items: ImportSummary[]; total: number }> {
    return requestJson<{ items: ImportSummary[]; total: number }>(`/imports?order=${order}`);
  },

  importSingleFile(file: File): Promise<BatchImportResult> {
    const form = new FormData();
    form.append('file', file);
    return requestJson<BatchImportResult>('/import', {
      method: 'POST',
      body: form,
    });
  },

  importBatchFiles(
    files: File[],
    orderMode: 'preserve' | 'chronological' = 'preserve',
  ): Promise<BatchImportResult> {
    const form = new FormData();
    for (const f of files) {
      form.append('files', f);
    }
    form.append('orderMode', orderMode);
    return requestJson<BatchImportResult>('/import/batch', {
      method: 'POST',
      body: form,
    });
  },

  resetState(): Promise<{ message: string }> {
    return requestJson<{ message: string }>('/reset', {
      method: 'POST',
    });
  },
};
