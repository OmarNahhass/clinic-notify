import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Dashboard, fetchDashboard } from '../api/analytics';
import { toApiError } from '../api/client';
import { CALL_OUTCOMES } from '../api/notifications';
import { useSession } from '../auth/session';
import { Alert, Button } from '../components/ui';
import {
  AXIS_TEXT, BAR_THICKNESS, ChartCard, ChartTooltip, count, GRID, MARK, percent, RankedBars, Row, tableOf, Tile,
} from '../components/charts';
import { WaitlistInsight } from '../components/waitlist/WaitlistInsight';
import { addDays, dayRange, todayIn } from '../utils/clinicTime';
import { labels } from '../i18n/labels';
import { pick, useText } from '../i18n';
import { adminText } from '../i18n/admin';
import { commonText } from '../i18n/common';

// Counts and rates only: this page never receives anything about an individual patient.
// Two reports: lab callbacks (messages and calls) and the waiting list (waits against targets).

const RANGES = [7, 30, 90] as const;

// Every hour messages can go out (8 AM to 9 PM clinic time), with quiet hours zero-filled only if something was
// sent then, so an hour with no messages shows as a gap rather than disappearing
const hourRows = (byHour: Dashboard['notifications']['byHour'], hourLabel: (h: number) => string): Row[] => {
  const counts = new Map(byHour.map((h) => [Number(h.hour.slice(0, 2)), h.count]));
  const hours = [...counts.keys()];
  const first = Math.min(8, ...hours);
  const last = Math.max(20, ...hours);
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = first + i;
    return { label: hourLabel(hour), value: counts.get(hour) ?? 0 };
  });
};

const Report = ({ data }: { data: Dashboard }) => {
  const { notifications: n, callbacks: c } = data;
  const t = useText(adminText).analytics;
  const hours = hourRows(n.byHour, t.hourLabel);
  const outcomes = CALL_OUTCOMES.map((o) => ({ label: labels().callOutcome[o], value: c.byOutcome[o] }));
  const tests = data.topTestTypes.map((t) => ({ label: t.testType, value: t.count }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile label={t.attempted} value={count(n.attempted)} note={t.attemptedNote(count(n.byStatus.pending), count(n.byStatus.cancelled))} />
        <Tile label={t.failed} value={percent(n.failedRate)} note={t.failedNote(count(n.byStatus.failed))} />
        <Tile label={t.delivered} value={percent(n.deliveredRate)} note={t.deliveredNote} />
        <Tile label={t.called} value={percent(c.coverageRate)} note={t.calledNote} />
        <Tile label={t.reached} value={percent(c.reachedRate)} note={t.reachedNote(count(c.total))} />
        <Tile label={t.avgDelivery} value={n.avgSmsDeliveryMinutes === null ? pick(commonText).notAvailable : t.minutes(n.avgSmsDeliveryMinutes)} note={t.avgDeliveryNote} />
      </div>

      <ChartCard title={t.byHour} subtitle={t.byHourSub(data.range.timezone.replace(/_/g, ' '))} table={tableOf(hours, t.messages)} empty={hours.every((r) => r.value === 0)}>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={hours} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={0} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<ChartTooltip unit={t.messagesUnit} />} cursor={{ fill: '#f1f5f9' }} />
            <Bar dataKey="value" fill={MARK} maxBarSize={BAR_THICKNESS} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title={t.outcomes} subtitle={t.outcomesSub} table={tableOf(outcomes, t.calls)} empty={outcomes.every((r) => r.value === 0)}>
          <RankedBars rows={outcomes} unit={t.callsUnit} labelWidth={100} />
        </ChartCard>
        <ChartCard title={t.topTests} subtitle={t.topTestsSub} table={tableOf(tests, t.notifications)} empty={tests.length === 0}>
          <RankedBars rows={tests} unit={t.notificationsUnit} labelWidth={130} />
        </ChartCard>
      </div>
    </div>
  );
};

const CallbacksReport = () => {
  const { clinic } = useSession();
  const timeZone = clinic!.timezone;
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);
  const t = useText(adminText).analytics;

  // Whole clinic days, so the same selection gives the same numbers all day
  const today = todayIn(timeZone);
  const from = dayRange(addDays(today, -(days - 1)), timeZone).from;
  const to = dayRange(today, timeZone).to;

  const report = useQuery({
    queryKey: ['analytics', from, to],
    queryFn: () => fetchDashboard(from, to),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <div className="flex gap-2" role="group" aria-label={t.period}>
        {RANGES.map((r) => (
          <Button key={r} variant={r === days ? 'primary' : 'secondary'} aria-pressed={r === days} onClick={() => setDays(r)}>
            {t.days(r)}
          </Button>
        ))}
      </div>
      {report.isError && <Alert>{t.couldNotLoad} {toApiError(report.error).message}</Alert>}
      {report.isPending && <p className="text-sm text-slate-500">{pick(commonText).loading}</p>}
      {report.data && <Report data={report.data} />}
    </div>
  );
};

const VIEWS = ['callbacks', 'waitlist'] as const;

export const AnalyticsPage = () => {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'waitlist' ? 'waitlist' : 'callbacks';
  const t = useText(adminText).analytics;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">{t.title}</h1>
        <div role="tablist" aria-label={t.report} className="flex flex-wrap gap-1 rounded-md bg-slate-100 p-1">
          {VIEWS.map((v) => (
            <button key={v} role="tab" type="button" aria-selected={view === v} onClick={() => setParams(v === 'callbacks' ? {} : { view: v })}
              className={`rounded px-3 py-1.5 text-sm font-medium ${view === v ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
              {t.views[v]}
            </button>
          ))}
        </div>
      </div>
      {view === 'callbacks' ? <CallbacksReport /> : <WaitlistInsight />}
    </div>
  );
};
