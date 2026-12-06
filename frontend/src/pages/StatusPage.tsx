import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toApiError } from '../api/client';
import { confirmStillNeeded, getStatus, leaveList, PatientStatus } from '../api/status';
import { Alert, Button } from '../components/ui';
import { Lang, TEXT } from '../utils/statusText';

// What a patient sees through their private link: where they stand, about how long, and what changed and why.
// No login: the link is the credential, so the page shows nothing that identifies them, and keeps the link
// out of the Referer header of anything it loads.

const useNoReferrer = () => {
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'referrer';
    meta.content = 'no-referrer';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
};

const formatPhone = (e164: string) => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : e164;
};

const Card = ({ children, tone = 'plain' }: { children: React.ReactNode; tone?: 'plain' | 'warn' }) => (
  <section className={`rounded-xl p-5 ring-1 ${tone === 'warn' ? 'bg-amber-50 ring-amber-200' : 'bg-white ring-slate-200'}`}>{children}</section>
);

const Status = ({ token, data, lang }: { token: string; data: PatientStatus; lang: Lang }) => {
  const t = TEXT[lang];
  const queryClient = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const locale = lang === 'fr' ? 'fr-CA' : 'en-CA';
  const when = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: data.clinic.timezone, weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const day = (iso: string) => new Intl.DateTimeFormat(locale, { timeZone: data.clinic.timezone, month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(iso));

  const confirm = useMutation({ mutationFn: () => confirmStillNeeded(token), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['status', token] }) });
  const leave = useMutation({ mutationFn: () => leaveList(token), onSuccess: () => queryClient.invalidateQueries({ queryKey: ['status', token] }) });
  // The patient's own confirmations (adding the referral also counts as confirmed, but that wasn't them)
  const lastOwnConfirmation = [...data.timeline].reverse().find((e) => e.type === 'confirmed')?.at;

  return (
    <div className="space-y-4">
      {data.status === 'waiting' && data.position && (
        <Card>
          <p className="text-sm text-slate-600">{data.service}</p>
          <p className="mt-1 text-3xl font-semibold text-slate-900">{t.place(data.position.inPriority, data.position.priorityGroupSize)}</p>
          <p className="text-slate-700">{t.inGroup(data.priority, t.priorityName[data.priority])}</p>
          {data.position.moreUrgentAhead > 0 && <p className="mt-2 text-sm text-slate-600">{t.moreUrgent(data.position.moreUrgentAhead)}</p>}

          <div className="mt-5 rounded-lg bg-teal-50 p-4">
            <p className="text-sm font-medium text-teal-900">{t.estimateLabel}</p>
            <p className="text-2xl font-semibold text-teal-950">{t.estimate(data.estimate)}</p>
            <p className="mt-1 text-sm text-teal-900">{t.estimateBasis(data.estimate)}</p>
          </div>

          <p className="mt-4 text-sm text-slate-700">{t.waited(data.daysWaiting)} {t.targetLine(data.priority, t.target[data.priority])}</p>
          {data.overTarget && <div className="mt-3"><Alert tone="warning">{t.pastTarget}</Alert></div>}
        </Card>
      )}

      {data.status === 'booked' && data.bookedFor && (
        <Card>
          <p className="text-sm text-slate-600">{data.service}</p>
          <p className="mt-1 text-sm font-medium text-slate-700">{t.bookedTitle}</p>
          <p className="text-2xl font-semibold text-slate-900">{when(data.bookedFor)}</p>
          <p className="mt-2 text-sm text-slate-600">{t.bookedNote}</p>
        </Card>
      )}
      {data.status === 'seen' && <Card><p className="text-xl font-semibold">{t.seenTitle}</p><p className="mt-1 text-slate-700">{t.seenBody}</p></Card>}
      {data.status === 'removed' && <Card tone="warn"><p className="text-xl font-semibold">{t.removedTitle}</p><p className="mt-1 text-slate-700">{t.removedBody}</p></Card>}

      {data.status === 'waiting' && (
        <Card>
          <p className="font-semibold text-slate-900">{t.stillNeedTitle}</p>
          <p className="mt-1 text-sm text-slate-600">{t.stillNeedBody}</p>
          {(confirm.isError || leave.isError) && <div className="mt-3"><Alert>{toApiError(confirm.error ?? leave.error).message}</Alert></div>}
          {confirm.isSuccess
            ? <div className="mt-3"><Alert tone="info">{t.confirmed}</Alert></div>
            : lastOwnConfirmation && <p className="mt-2 text-xs text-slate-500">{t.lastConfirmed(day(lastOwnConfirmation))}</p>}
          {!leaving ? (
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              <Button disabled={confirm.isPending || confirm.isSuccess} onClick={() => confirm.mutate()}>{t.stillNeed}</Button>
              <Button variant="secondary" onClick={() => setLeaving(true)}>{t.leave}</Button>
            </div>
          ) : (
            <div className="mt-4 space-y-3 rounded-lg bg-slate-50 p-3">
              <p className="text-sm text-slate-800">{t.leaveConfirm}</p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="danger" disabled={leave.isPending} onClick={() => leave.mutate()}>{t.leaveYes}</Button>
                <Button variant="secondary" onClick={() => setLeaving(false)}>{t.keep}</Button>
              </div>
            </div>
          )}
        </Card>
      )}

      <Card>
        <h2 className="font-semibold text-slate-900">{t.howTitle}</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">{t.how.map((line) => <li key={line}>{line}</li>)}</ul>
      </Card>

      <Card>
        <h2 className="font-semibold text-slate-900">{t.timelineTitle}</h2>
        <ol className="mt-3 space-y-3 border-l-2 border-slate-200 pl-4">
          {[...data.timeline].reverse().map((event, i) => (
            <li key={i}>
              <p className="text-sm text-slate-800">{t.events[event.type](event.data ?? {}, when)}</p>
              <p className="text-xs text-slate-500">{day(event.at)}</p>
            </li>
          ))}
        </ol>
      </Card>

      {data.clinic.phone && (
        <p className="text-center text-sm text-slate-700">
          {t.call} <a className="font-semibold text-teal-800 underline" href={`tel:${data.clinic.phone}`}>{formatPhone(data.clinic.phone)}</a>
        </p>
      )}
      <p className="text-center text-xs text-slate-500">{t.privacy}</p>
    </div>
  );
};

export const StatusPage = () => {
  useNoReferrer();
  const { token = '' } = useParams();
  const status = useQuery({ queryKey: ['status', token], queryFn: () => getStatus(token), retry: false });
  const [chosen, setChosen] = useState<Lang | null>(null);
  const lang: Lang = chosen ?? status.data?.language ?? (navigator.language.startsWith('fr') ? 'fr' : 'en');
  const t = TEXT[lang];

  useEffect(() => {
    document.documentElement.lang = lang;
    document.title = status.data ? `${t.title} · ${status.data.clinic.name}` : t.title;
  }, [lang, status.data, t.title]);

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-8">
      <main className="mx-auto max-w-xl space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-sm font-medium text-teal-800">{status.data?.clinic.name ?? 'Clinic Notify'}</p>
            <h1 className="text-2xl font-semibold text-slate-900">{t.title}</h1>
          </div>
          <button type="button" lang={lang === 'fr' ? 'en' : 'fr'} onClick={() => setChosen(lang === 'fr' ? 'en' : 'fr')}
            className="shrink-0 rounded-md px-3 py-1.5 text-sm font-medium text-teal-800 ring-1 ring-inset ring-slate-300 hover:bg-white">
            {t.switchLanguage}
          </button>
        </div>
        {status.isPending && <p className="text-sm text-slate-500">{t.loading}</p>}
        {status.isError && (toApiError(status.error).status === 404
          ? <Card tone="warn"><p className="text-lg font-semibold">{t.invalidTitle}</p><p className="mt-1 text-slate-700">{t.invalidBody}</p></Card>
          : <Alert>{toApiError(status.error).message}</Alert>)}
        {status.data && <Status token={token} data={status.data} lang={lang} />}
      </main>
    </div>
  );
};
