import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { User } from '../api/auth';
import { toApiError } from '../api/client';
import { inviteUser, listUsers, resendInvite, updateUser } from '../api/users';
import { useSession } from '../auth/session';
import { Alert, Button, SelectField, TextField } from '../components/ui';
import { formatDateTime } from '../utils/clinicTime';

// Admins only: who can use the dashboard, and with which role

const STATUS_STYLES: Record<User['status'], string> = {
  active: 'bg-teal-100 text-teal-800',
  invited: 'bg-amber-100 text-amber-900',
  deactivated: 'bg-slate-200 text-slate-600',
};
const STATUS_LABELS: Record<User['status'], string> = { active: 'Active', invited: 'Invited', deactivated: 'Deactivated' };

const InviteForm = ({ onDone }: { onDone: () => void }) => {
  const queryClient = useQueryClient();
  const { register, handleSubmit, formState, setError, reset } = useForm<{ email: string; name: string; role: User['role'] }>({
    defaultValues: { role: 'staff' },
  });
  const [formError, setFormError] = useState<string | null>(null);

  const onSubmit = handleSubmit(async (input) => {
    setFormError(null);
    try {
      await inviteUser(input);
      await queryClient.invalidateQueries({ queryKey: ['users'] });
      reset();
      onDone();
    } catch (err) {
      const apiError = toApiError(err);
      if (apiError.status === 409) return setError('email', { message: 'This email already has a Clinic Notify account' });
      apiError.fields.forEach((f) => setError(f.field as 'email' | 'name' | 'role', { message: f.message }));
      if (apiError.fields.length === 0) setFormError(apiError.message);
    }
  });

  return (
    <form onSubmit={onSubmit} className="space-y-4 rounded-lg bg-white p-6 ring-1 ring-slate-200" noValidate>
      <h2 className="text-base font-semibold">Invite someone</h2>
      <p className="text-sm text-slate-600">They'll get an email with a link to set their own password. The link works for 72 hours.</p>
      {formError && <Alert>{formError}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <TextField label="Name" autoFocus {...register('name', { required: 'Enter their name' })} error={formState.errors.name?.message} />
        <TextField label="Email" type="email" {...register('email', { required: 'Enter their email' })} error={formState.errors.email?.message} />
        <SelectField label="Role" {...register('role')} hint="Admins also manage staff, the API key, the audit log and patient deletion">
          <option value="staff">Staff</option>
          <option value="admin">Admin</option>
        </SelectField>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={formState.isSubmitting}>{formState.isSubmitting ? 'Sending…' : 'Send invitation'}</Button>
        <Button type="button" variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
};

const Row = ({ person, isMe, timeZone }: { person: User; isMe: boolean; timeZone: string }) => {
  const queryClient = useQueryClient();
  const { updateUser: updateSessionUser } = useSession();
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);

  const change = useMutation({
    mutationFn: (changes: { role?: User['role']; active?: boolean }) => updateUser(person.id, changes),
    onSuccess: (updated) => {
      setNotice(null);
      // Stepping down from admin: the menu and admin pages must go away at once
      if (isMe) updateSessionUser(updated);
      queryClient.invalidateQueries({ queryKey: ['users'] });
    },
    onError: (err) => {
      const apiError = toApiError(err);
      // "Make someone else an admin first" is the one a person will actually hit
      setNotice({ tone: 'error', text: apiError.fields[0] ? `${apiError.message}. ${apiError.fields[0].message}.` : apiError.message });
    },
  });
  const resend = useMutation({
    mutationFn: () => resendInvite(person.id),
    onSuccess: () => setNotice({ tone: 'info', text: `Invitation sent again to ${person.email}.` }),
    onError: (err) => setNotice({ tone: 'error', text: toApiError(err).message }),
  });

  return (
    <li className="p-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold">
            {person.name}{isMe && <span className="font-normal text-slate-500"> (you)</span>}
            <span className={`ml-2 rounded-full px-2 py-0.5 align-middle text-xs font-medium ${STATUS_STYLES[person.status]}`}>{STATUS_LABELS[person.status]}</span>
          </p>
          <p className="truncate text-sm text-slate-600">{person.email}</p>
          <p className="text-xs text-slate-500">
            {person.lastLoginAt ? `Last login ${formatDateTime(person.lastLoginAt, timeZone)}` : 'Never logged in'}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`role-${person.id}`}>Role for {person.name}</label>
          <select
            id={`role-${person.id}`}
            value={person.role}
            disabled={change.isPending || person.status === 'deactivated'}
            onChange={(e) => change.mutate({ role: e.target.value as User['role'] })}
            className="rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-700 disabled:bg-slate-50"
          >
            <option value="staff">Staff</option>
            <option value="admin">Admin</option>
          </select>
          {person.status === 'invited' && (
            <Button variant="secondary" disabled={resend.isPending} onClick={() => resend.mutate()}>Resend invite</Button>
          )}
          {person.status === 'deactivated' ? (
            <Button variant="secondary" disabled={change.isPending} onClick={() => change.mutate({ active: true })}>Reactivate</Button>
          ) : (
            <Button variant="secondary" disabled={change.isPending} onClick={() => {
              const who = isMe ? 'yourself? You will be logged out' : `${person.name}? They will be logged out everywhere at once`;
              if (window.confirm(`Deactivate ${who}.`)) change.mutate({ active: false });
            }}>
              Deactivate
            </Button>
          )}
        </div>
      </div>
      {notice && <div className="mt-3"><Alert tone={notice.tone}>{notice.text}</Alert></div>}
    </li>
  );
};

export const StaffPage = () => {
  const { clinic, user } = useSession();
  const [inviting, setInviting] = useState(false);
  const users = useQuery({ queryKey: ['users'], queryFn: listUsers });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Staff</h1>
          <p className="text-sm text-slate-600">Everyone has their own login, so the audit log shows who did what.</p>
        </div>
        {!inviting && <Button onClick={() => setInviting(true)}>Invite someone</Button>}
      </div>
      {inviting && <InviteForm onDone={() => setInviting(false)} />}
      {users.isError && <Alert>Couldn't load staff. {toApiError(users.error).message}</Alert>}
      {users.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {users.data && (
        <ul className="divide-y divide-slate-200 rounded-lg bg-white ring-1 ring-slate-200">
          {users.data.map((person) => <Row key={person.id} person={person} isMe={person.id === user?.id} timeZone={clinic!.timezone} />)}
        </ul>
      )}
    </div>
  );
};
