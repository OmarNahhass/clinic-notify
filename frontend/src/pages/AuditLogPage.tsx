import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AUDIT_ACTIONS, AUDIT_RESOURCES, AuditAction, AuditLog, AuditResource, listAuditLogs } from '../api/admin';
import { toApiError } from '../api/client';
import { listUsers } from '../api/users';
import { useSession } from '../auth/session';
import { Alert, Button, SelectField } from '../components/ui';
import { dayRange, formatDateTime } from '../utils/clinicTime';
import { pick, useText } from '../i18n';
import { adminText } from '../i18n/admin';
import { commonText } from '../i18n/common';

// The clinic's HIPAA audit trail. Values were redacted when written, so nothing here is PHI.

const words = () => pick(adminText).audit;
const actionLabel = (action: string) => words().action[action] ?? action;

const actorLabel = (log: AuditLog) => {
  const t = words();
  if (log.actorType === 'user') return log.actorName ?? t.staffMember;
  if (log.actorType === 'clinic') return t.clinicLogin;
  if (log.actorType === 'api_key') return t.ehr;
  return t.job[log.actorId ?? ''] ?? log.actorId ?? t.system;
};

const hasChanges = (log: AuditLog) => !!log.oldValue || !!log.newValue;

const Row = ({ log, timeZone }: { log: AuditLog; timeZone: string }) => {
  const [open, setOpen] = useState(false);
  const t = useText(adminText).audit;
  return (
    <>
      <tr className="align-top">
        <td className="whitespace-nowrap py-2 pr-4 text-slate-700">{formatDateTime(log.occurredAt, timeZone)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{actorLabel(log)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{actionLabel(log.action)}</td>
        <td className="whitespace-nowrap py-2 pr-4">{t.resource[log.resource] ?? log.resource}</td>
        <td className="py-2 pr-4 font-mono text-xs text-slate-500">{log.resourceId ? `${log.resourceId.slice(0, 8)}…` : ''}</td>
        <td className="whitespace-nowrap py-2 pr-4 text-slate-500">{log.ipAddress ?? ''}</td>
        <td className="py-2 text-right">
          {hasChanges(log) && (
            <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="text-xs font-medium text-teal-800 hover:underline">
              {open ? t.hide : t.details}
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
  const t = useText(adminText).audit;
  const c = useText(commonText);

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
        <h1 className="text-xl font-semibold">{t.title}</h1>
        <p className="text-sm text-slate-600">{t.intro(timeZone.replace(/_/g, ' '))}</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SelectField label={t.person} value={person} onChange={(e) => {
          setPerson(e.target.value);
          setPage(1);
        }}>
          <option value="">{t.everyone}</option>
          {(staff.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </SelectField>
        <SelectField label={t.actionLabel} value={action} onChange={(e) => {
          setAction(e.target.value as AuditAction | '');
          setPage(1);
        }}>
          <option value="">{c.all}</option>
          {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{actionLabel(a)}</option>)}
        </SelectField>
        <SelectField label={t.recordType} value={resource} onChange={(e) => {
          setResource(e.target.value as AuditResource | '');
          setPage(1);
        }}>
          <option value="">{c.all}</option>
          {AUDIT_RESOURCES.map((r) => <option key={r} value={r}>{t.resource[r]}</option>)}
        </SelectField>
        <div>
          <label htmlFor="audit-day" className="block text-sm font-medium text-slate-700">{t.day}</label>
          <input id="audit-day" type="date" value={day} onChange={(e) => {
            setDay(e.target.value);
            setPage(1);
          }} className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm shadow-sm focus:outline-none focus:ring-2 focus:ring-teal-700" />
        </div>
      </div>

      {logs.isError && <Alert>{t.couldNotLoad} {toApiError(logs.error).message}</Alert>}
      {logs.isPending && <p className="text-sm text-slate-500">{c.loading}</p>}

      {logs.data && (logs.data.items.length === 0 ? (
        <div className="rounded-lg bg-white p-8 text-center text-sm text-slate-600 ring-1 ring-slate-200">{t.noRecords}</div>
      ) : (
        <>
          {/* relative: otherwise the sr-only header escapes this scroll area and widens the whole page on phones */}
          <div className="relative overflow-x-auto rounded-lg bg-white px-4 py-2 ring-1 ring-slate-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-medium text-slate-500">
                  {t.head.map((h) => <th key={h} scope="col" className="py-2 pr-4 font-medium">{h}</th>)}
                  <th scope="col"><span className="sr-only">{t.details}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {logs.data.items.map((log) => <Row key={log.id} log={log} timeZone={timeZone} />)}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{c.previous}</Button>
            <span className="text-sm text-slate-600">{t.pageInfo(logs.data.page, logs.data.totalPages, logs.data.total)}</span>
            <Button variant="secondary" disabled={page >= logs.data.totalPages} onClick={() => setPage(page + 1)}>{c.next}</Button>
          </div>
        </>
      ))}
    </div>
  );
};
