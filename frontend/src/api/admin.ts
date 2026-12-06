import { api } from './client';

// Shapes from docs/API.md#admin

export const AUDIT_ACTIONS = ['read', 'create', 'update', 'delete', 'login', 'export'] as const;
export const AUDIT_RESOURCES = ['clinic', 'user', 'patient', 'test_order', 'notification', 'call_log', 'audit_log', 'waitlist_service', 'waitlist_entry'] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditResource = (typeof AUDIT_RESOURCES)[number];

export interface AuditLog {
  id: string;
  occurredAt: string;
  actorType: 'user' | 'clinic' | 'api_key' | 'system';
  actorId: string | null;
  actorName: string | null; // for 'user': the staff member's name
  action: AuditAction;
  resource: AuditResource;
  resourceId: string | null;
  oldValue: Record<string, unknown> | null;
  newValue: Record<string, unknown> | null;
  ipAddress: string | null;
}

export interface AuditLogPage {
  items: AuditLog[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface AuditFilters {
  action?: AuditAction;
  resource?: AuditResource;
  userId?: string;
  from?: string;
  to?: string;
  page: number;
}

export const listAuditLogs = async (filters: AuditFilters) =>
  (await api.get<AuditLogPage>('/admin/audit-logs', { params: filters })).data;

export const deletePatient = async (patientId: string) => {
  await api.delete(`/admin/patients/${patientId}`);
};

// The whole clinic as a ZIP of CSV files; the browser saves it under the server's file name
export const downloadExport = async () => {
  const res = await api.get<Blob>('/admin/export', { responseType: 'blob', timeout: 120_000 });
  const name = /filename="([^"]+)"/.exec(res.headers['content-disposition'] ?? '')?.[1] ?? 'clinic-notify-export.zip';
  const url = URL.createObjectURL(res.data);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
  return name;
};

// Name, phone and reply-to email: what patients see in their messages
export const updateClinic = async (changes: { name?: string; phone?: string; replyToEmail?: string; language?: import('./auth').Language; province?: import('./auth').Province | ''; callbackHours?: import('./auth').CallbackHours }) =>
  (await api.patch<{ clinic: import('./auth').Clinic }>('/admin/clinic', changes)).data.clinic;
