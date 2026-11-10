import { ReactNode, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Dashboard, fetchDashboard } from '../api/analytics';
import { toApiError } from '../api/client';
import { CALL_OUTCOME_LABELS, CALL_OUTCOMES } from '../api/notifications';
import { useSession } from '../auth/session';
import { Alert, Button } from '../components/ui';
import { addDays, dayRange, todayIn } from '../utils/clinicTime';

// Counts and rates only: this page never receives anything about an individual patient.

const RANGES = [7, 30, 90] as const;

// Passes the chart palette check against the white card; the darker button teal reads as gray at chart scale
const MARK = '#0d9488';
const GRID = '#e2e8f0';
const AXIS_TEXT = { fill: '#64748b', fontSize: 12 };
const VALUE_TEXT = { fill: '#334155', fontSize: 12 };
const BAR_THICKNESS = 20;

const percent = (rate: number | null) => (rate === null ? 'n/a' : `${Math.round(rate * 1000) / 10}%`);
const count = (n: number) => n.toLocaleString('en-US');

const Tile = ({ label, value, note }: { label: string; value: string; note: string }) => (
  <div className="rounded-lg bg-white p-4 ring-1 ring-slate-200">
    <p className="text-sm text-slate-600">{label}</p>
    <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    <p className="mt-1 text-xs text-slate-500">{note}</p>
  </div>
);

interface Row {
  label: string;
  value: number;
}

const ChartTooltip = ({ active, payload, unit }: { active?: boolean; payload?: { payload: Row }[]; unit: string }) => {
  if (!active || !payload?.length) return null;
  const { label, value } = payload[0].payload;
  return (
    <div className="rounded-md bg-white px-3 py-2 text-xs shadow-md ring-1 ring-slate-200">
      <p className="font-medium text-slate-900">{label}</p>
      <p className="text-slate-600">{count(value)} {unit}</p>
    </div>
  );
};

// Every chart can switch to a table, so no number depends on seeing or hovering a bar
const ChartCard = ({ title, subtitle, rows, unit, children }: { title: string; subtitle: string; rows: Row[]; unit: string; children: ReactNode }) => {
  const [asTable, setAsTable] = useState(false);
  const empty = rows.every((r) => r.value === 0);
  return (
    <section className="rounded-lg bg-white p-4 ring-1 ring-slate-200">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
        {!empty && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="shrink-0 text-xs font-medium text-teal-800 hover:underline">
            {asTable ? 'Show chart' : 'Show table'}
          </button>
        )}
      </div>
      {empty ? (
        <p className="py-10 text-center text-sm text-slate-500">No data in this period.</p>
      ) : asTable ? (
        <table className="w-full text-sm">
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => (
              <tr key={r.label}><td className="py-1.5 text-slate-700">{r.label}</td><td className="py-1.5 text-right tabular-nums">{count(r.value)}</td></tr>
            ))}
          </tbody>
          <caption className="sr-only">{title}, {unit}</caption>
        </table>
      ) : children}
    </section>
  );
};

// Horizontal bars with the value at the tip, so no axis is needed
const RankedBars = ({ rows, unit, labelWidth }: { rows: Row[]; unit: string; labelWidth: number }) => (
  <ResponsiveContainer width="100%" height={rows.length * 36 + 8}>
    <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 40, bottom: 0, left: 0 }}>
      <XAxis type="number" hide domain={[0, 'dataMax']} />
      <YAxis type="category" dataKey="label" width={labelWidth} tick={AXIS_TEXT} axisLine={false} tickLine={false} interval={0} />
      <Tooltip content={<ChartTooltip unit={unit} />} cursor={{ fill: '#f1f5f9' }} />
      <Bar dataKey="value" fill={MARK} barSize={BAR_THICKNESS} radius={[0, 4, 4, 0]} isAnimationActive={false} minPointSize={2}>
        <LabelList dataKey="value" position="right" style={VALUE_TEXT} formatter={(v: number) => count(v)} />
      </Bar>
    </BarChart>
  </ResponsiveContainer>
);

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

      <ChartCard title="Messages by hour" subtitle={`Hour sent, ${data.range.timezone.replace(/_/g, ' ')} time`} rows={hours} unit="messages">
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
        <ChartCard title="Call outcomes" subtitle="Logged callbacks in this period" rows={outcomes} unit="calls">
          <RankedBars rows={outcomes} unit="calls" labelWidth={100} />
        </ChartCard>
        <ChartCard title="Most common tests" subtitle="Top 10 by number of notifications" rows={tests} unit="notifications">
          <RankedBars rows={tests} unit="notifications" labelWidth={130} />
        </ChartCard>
      </div>
    </div>
  );
};

export const AnalyticsPage = () => {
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Analytics</h1>
        <div className="flex gap-2" role="group" aria-label="Time period">
          {RANGES.map((r) => (
            <Button key={r} variant={r === days ? 'primary' : 'secondary'} aria-pressed={r === days} onClick={() => setDays(r)}>
              {r} days
            </Button>
          ))}
        </div>
      </div>
      {report.isError && <Alert>Couldn't load analytics. {toApiError(report.error).message}</Alert>}
      {report.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {report.data && <Report data={report.data} />}
    </div>
  );
};
