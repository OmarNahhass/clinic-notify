import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Dashboard, fetchDashboard } from '../api/analytics';
import { toApiError } from '../api/client';
import { CALL_OUTCOME_LABELS, CALL_OUTCOMES } from '../api/notifications';
import { useSession } from '../auth/session';
import { Alert, Button } from '../components/ui';
import {
  AXIS_TEXT, BAR_THICKNESS, ChartCard, ChartTooltip, count, GRID, MARK, percent, RankedBars, Row, tableOf, Tile,
} from '../components/charts';
import { WaitlistInsight } from '../components/waitlist/WaitlistInsight';
import { addDays, dayRange, todayIn } from '../utils/clinicTime';

// Counts and rates only: this page never receives anything about an individual patient.
// Two reports: lab callbacks (messages and calls) and the waiting list (waits against targets).

const RANGES = [7, 30, 90] as const;

// Every hour messages can go out (8 AM to 9 PM clinic time), with quiet hours zero-filled only if something was
// sent then, so an hour with no messages shows as a gap rather than disappearing
const hourRows = (byHour: Dashboard['notifications']['byHour']): Row[] => {
  const counts = new Map(byHour.map((h) => [Number(h.hour.slice(0, 2)), h.count]));
  const hours = [...counts.keys()];
  const first = Math.min(8, ...hours);
  const last = Math.max(20, ...hours);
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = first + i;
    const label = hour === 0 ? '12a' : hour < 12 ? `${hour}a` : hour === 12 ? '12p' : `${hour - 12}p`;
    return { label, value: counts.get(hour) ?? 0 };
  });
};

const Report = ({ data }: { data: Dashboard }) => {
  const { notifications: n, callbacks: c } = data;
  const hours = hourRows(n.byHour);
  const outcomes = CALL_OUTCOMES.map((o) => ({ label: CALL_OUTCOME_LABELS[o], value: c.byOutcome[o] }));
  const tests = data.topTestTypes.map((t) => ({ label: t.testType, value: t.count }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile label="Messages attempted" value={count(n.attempted)} note={`${count(n.byStatus.pending)} waiting, ${count(n.byStatus.cancelled)} cancelled`} />
        <Tile label="Failed" value={percent(n.failedRate)} note={`${count(n.byStatus.failed)} messages did not reach the patient`} />
        <Tile label="Confirmed delivered" value={percent(n.deliveredRate)} note="Texts only; email has no delivery receipts" />
        <Tile label="Patients called" value={percent(c.coverageRate)} note="Share of notified tests with a logged call" />
        <Tile label="Calls that reached the patient" value={percent(c.reachedRate)} note={`Of ${count(c.total)} logged calls`} />
        <Tile label="Average text delivery" value={n.avgSmsDeliveryMinutes === null ? 'n/a' : `${n.avgSmsDeliveryMinutes} min`} note="From sent to carrier-confirmed" />
      </div>

      <ChartCard title="Messages by hour" subtitle={`Hour sent, ${data.range.timezone.replace(/_/g, ' ')} time`} table={tableOf(hours, 'Messages')} empty={hours.every((r) => r.value === 0)}>
        <ResponsiveContainer width="100%" height={220}>
          <BarChart data={hours} margin={{ top: 8, right: 0, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={0} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<ChartTooltip unit="messages" />} cursor={{ fill: '#f1f5f9' }} />
            <Bar dataKey="value" fill={MARK} maxBarSize={BAR_THICKNESS} radius={[4, 4, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </ChartCard>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Call outcomes" subtitle="Logged callbacks in this period" table={tableOf(outcomes, 'Calls')} empty={outcomes.every((r) => r.value === 0)}>
          <RankedBars rows={outcomes} unit="calls" labelWidth={100} />
        </ChartCard>
        <ChartCard title="Most common tests" subtitle="Top 10 by number of notifications" table={tableOf(tests, 'Notifications')} empty={tests.length === 0}>
          <RankedBars rows={tests} unit="notifications" labelWidth={130} />
        </ChartCard>
      </div>
    </div>
  );
};

const CallbacksReport = () => {
  const { clinic } = useSession();
  const timeZone = clinic!.timezone;
  const [days, setDays] = useState<(typeof RANGES)[number]>(30);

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
      <div className="flex gap-2" role="group" aria-label="Time period">
        {RANGES.map((r) => (
          <Button key={r} variant={r === days ? 'primary' : 'secondary'} aria-pressed={r === days} onClick={() => setDays(r)}>
            {r} days
          </Button>
        ))}
      </div>
      {report.isError && <Alert>Couldn't load analytics. {toApiError(report.error).message}</Alert>}
      {report.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {report.data && <Report data={report.data} />}
    </div>
  );
};

const VIEWS = [
  { id: 'callbacks', label: 'Lab callbacks' },
  { id: 'waitlist', label: 'Waiting list' },
] as const;

export const AnalyticsPage = () => {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'waitlist' ? 'waitlist' : 'callbacks';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <div role="tablist" aria-label="Report" className="flex gap-1 rounded-md bg-slate-100 p-1">
          {VIEWS.map((v) => (
            <button key={v.id} role="tab" type="button" aria-selected={view === v.id} onClick={() => setParams(v.id === 'callbacks' ? {} : { view: v.id })}
              className={`rounded px-3 py-1.5 text-sm font-medium ${view === v.id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}>
              {v.label}
            </button>
          ))}
        </div>
      </div>
      {view === 'callbacks' ? <CallbacksReport /> : <WaitlistInsight />}
    </div>
  );
};
