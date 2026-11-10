import { api } from './client';

// Shapes from docs/API.md#admin

export const AUDIT_ACTIONS = ['read', 'create', 'update', 'delete', 'login', 'export'] as const;
export const AUDIT_RESOURCES = ['clinic', 'patient', 'test_order', 'notification', 'call_log', 'audit_log'] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type AuditResource = (typeof AUDIT_RESOURCES)[number];

export interface AuditLog {
  id: string;
  occurredAt: string;
  actorType: 'clinic' | 'api_key' | 'system';
  actorId: string | null;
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
  from?: string;
  to?: string;
  page: number;
}

export const listAuditLogs = async (filters: AuditFilters) =>
  (await api.get<AuditLogPage>('/admin/audit-logs', { params: filters })).data;

export const deletePatient = async (patientId: string) => {
  await api.delete(`/admin/patients/${patientId}`);
};
