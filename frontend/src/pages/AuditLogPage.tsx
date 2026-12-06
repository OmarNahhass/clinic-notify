import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, AuditAction, AuditLog, AuditResource, listAuditLogs } from '../api/admin';
import { toApiError } from '../api/client';
import { listUsers } from '../api/users';
import { useSession } from '../auth/session';
import { Alert, Button, SelectField } from '../components/ui';
import { dayRange, formatDateTime } from '../utils/clinicTime';

// The clinic's HIPAA audit trail. Values were redacted when written, so nothing here is PHI.

const RESOURCE_LABELS: Record<AuditResource, string> = {
  clinic: 'Clinic account',
  patient: 'Patient',
  test_order: 'Test order',
  notification: 'Notification',
  call_log: 'Call log',
  audit_log: 'Audit log',
  user: 'Staff account',
  waitlist_service: 'Waiting list service',
  waitlist_entry: 'Waiting list entry',
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const JOB_LABELS: Record<string, string> = {
  'notification-scheduler': 'Message scheduler',
  'retention-purge': '90-day purge',
  'twilio-status-callback': 'Twilio delivery receipt',
  'password-reset': 'Password reset email',
  'patient-status-link': "Patient's status link",
};

const actorLabel = (log: AuditLog) => {
  if (log.actorType === 'user') return log.actorName ?? 'Staff member';
  if (log.actorType === 'clinic') return 'Clinic login (before staff accounts)';
  if (log.actorType === 'api_key') return 'EHR integration';
  return JOB_LABELS[log.actorId ?? ''] ?? log.actorId ?? 'System';
};

const hasChanges = (log: AuditLog) => !!log.oldValue || !!log.newValue;

const Row = ({ log, timeZone }: { log: AuditLog; timeZone: string }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr className="align-top">
        <td className="whitespace-nowrap py-2 pr-4 text-slate-700">{formatDateTime(log.occurredAt, timeZone)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{actorLabel(log)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{capitalize(log.action)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{RESOURCE_LABELS[log.resource] ?? log.resource}</td>
        <td className="py-2 pr-4 font-mono text-xs text-slate-500">{log.resourceId ? `${log.resourceId.slice(0, 8)}…` : ''}</td>
        <td className="whitespace-nowrap py-2 pr-4 text-slate-500">{log.ipAddress ?? ''}</td>
        <td className="py-2 text-right">
          {hasChanges(log) && (
            <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="text-xs font-medium text-teal-800 hover:underline">
              {open ? 'Hide' : 'Details'}
            </button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={7} className="pb-3">
            <pre className="overflow-x-auto rounded-md bg-slate-50 p-3 text-xs text-slate-700">
              {JSON.stringify({ before: log.oldValue, after: log.newValue }, null, 2)}
            </pre>
          </td>
        </tr>
      )}
    </>
  );
};

export const AuditLogPage = () => {
  const { clinic } = useSession();
  const timeZone = clinic!.timezone;
  const [action, setAction] = useState<AuditAction | ''>('');
  const [resource, setResource] = useState<AuditResource | ''>('');
  const [day, setDay] = useState('');
  const [person, setPerson] = useState('');
  const staff = useQuery({ queryKey: ['users'], queryFn: listUsers });
  const [page, setPage] = useState(1);

  const filters = {
    action: action || undefined,
    userId: person || undefined,
    resource: resource || undefined,
    ...(day ? dayRange(day, timeZone) : {}),
    page,
  };
  const logs = useQuery({
    queryKey: ['audit-logs', filters],
    queryFn: () => listAuditLogs(filters),
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false, // every read of this page is itself recorded in the log
  });

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">Audit log</h1>
        <p className="text-sm text-slate-600">
          Every read and change of patient data, newest first. Times in {timeZone.replace(/_/g, ' ')}. Viewing this page is also recorded.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField label="Person" value={person} onChange={(e) => {
          setPerson(e.target.value);
          setPage(1);
        }}>
          <option value="">Everyone</option>
          {(staff.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </SelectField>
        <SelectField label="Action" value={action} onChange={(e) => {
          setAction(e.target.value as AuditAction | '');
          setPage(1);
        }}>
          <option value="">All</option>
          {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{capitalize(a)}</option>)}
        </SelectField>
        <SelectField label="Record type" value={resource} onChange={(e) => {
          setResource(e.target.value as AuditResource | '');
          setPage(1);
        }}>
          <option value="">All</option>
          {AUDIT_RESOURCES.map((r) => <option key={r} value={r}>{RESOURCE_LABELS[r]}</option>)}
        </SelectField>
        <div>
          <label htmlFor="audit-day" className="block text-sm font-medium text-slate-700">Day</label>
          <input id="audit-day" type="date" value={day} onChange={(e) => {
            setDay(e.target.value);
            setPage(1);
          }} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-700" />
        </div>
      </div>

      {logs.isError && <Alert>Couldn't load the audit log. {toApiError(logs.error).message}</Alert>}
      {logs.isPending && <p className="text-sm text-slate-500">Loading…</p>}

      {logs.data && (logs.data.items.length === 0 ? (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">No matching records.</div>
      ) : (
        <>
          {/* relative: otherwise the sr-only header escapes this scroll area and widens the whole page on phones */}
          <div className="relative overflow-x-auto rounded-lg bg-white px-4 py-2 ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                  <th scope="col" className="py-2 pr-4 font-medium">Time</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Who</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Action</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Record</th>
                  <th scope="col" className="py-2 pr-4 font-medium">Id</th>
                  <th scope="col" className="py-2 pr-4 font-medium">IP address</th>
                  <th scope="col"><span className="sr-only">Details</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.data.items.map((log) => <Row key={log.id} log={log} timeZone={timeZone} />)}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <span className="text-sm text-slate-600">Page {logs.data.page} of {logs.data.totalPages} · {logs.data.total.toLocaleString('en-US')} {logs.data.total === 1 ? 'record' : 'records'}</span>
            <Button variant="secondary" disabled={page >= logs.data.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </>
      ))}
    </div>
  );
};
