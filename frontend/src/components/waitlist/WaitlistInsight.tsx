import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fetchWaitlistInsight, WaitlistInsightData } from '../../api/analytics';
import { toApiError } from '../../api/client';
import { listServices, Priority } from '../../api/waitlist';
import { useSession } from '../../auth/session';
import { PRIORITY_INFO } from '../../utils/waitlist';
import {
  AXIS_TEXT, BAR_THICKNESS, ChartCard, ChartTooltip, count, GRID, Legend, MARK, PAST_TARGET, percent, RankedBars, SECOND,
  SeriesTooltip, tableOf, Tile,
} from '../charts';
import { Alert, Button, SelectField } from '../ui';

// How the waiting list is doing against the provincial targets (Quebec CRDS: A 3 days to E 1 year): who is waiting
// past their target now, how many of those seen were seen in time, how many are seen each week, and whether the list
// grows. Counts and durations only; nothing about an individual patient.

const PERIODS = [12, 26, 52] as const;
const target = (p: Priority) => PRIORITY_INFO[p].target.replace('within ', ''); // "3 days"
const days = (n: number | null) => (n === null ? 'n/a' : `${n} d`);

const weekLabel = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(iso));

const PastTargetLabel = () => (
  <span className="flex items-center gap-1"><span aria-hidden className="font-bold text-red-700">!</span> Past target</span>
);

const Report = ({ data, timeZone }: { data: WaitlistInsightData; timeZone: string }) => {
  const weeks = data.weeks.map((w) => ({ ...w, label: weekLabel(w.weekStart, timeZone) }));
  const priorities = data.byPriority.map((p) => ({
    ...p,
    label: `${p.priority} · ${target(p.priority)}`,
    withinTarget: p.onList - p.overTarget,
  }));
  const seenInTime = data.byPriority.filter((p) => p.seen > 0)
    .map((p) => ({ label: `${p.priority} · ${target(p.priority)}`, value: Math.round((p.seenWithinTargetRate ?? 0) * 100) }));
  const change = data.listChange === 0 ? 'No change' : `${data.listChange > 0 ? 'Up' : 'Down'} ${count(Math.abs(data.listChange))}`;
  const xInterval = weeks.length > 26 ? 7 : weeks.length > 12 ? 3 : 1;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label="On the list" value={count(data.onList)} note={`${change} in ${data.range.weeks} weeks (waiting or booked)`} />
        <Tile label="Past target" value={percent(data.overTargetRate)} note={`${count(data.overTarget)} waiting longer than their priority's target`} />
        <Tile label="Seen within target" value={percent(data.seenWithinTargetRate)} note={`Of ${count(data.seen)} seen in this period`} />
        <Tile label="Seen per week" value={data.seenPerWeek.toLocaleString('en-US')} note="Average over the period" />
        <Tile label="Median wait" value={data.medianWaitDays === null ? 'n/a' : `${data.medianWaitDays} days`} note="Referral to seen, for those seen" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Waiting now, by priority" subtitle="Within or past the target for their priority (waiting or booked)"
          empty={data.onList === 0} emptyText="Nobody is on the list."
          table={{
            head: ['Priority', 'Target', 'On the list', 'Past target', 'Median waiting', 'Longest'],
            rows: priorities.map((p) => [p.priority, target(p.priority), count(p.onList), count(p.overTarget), days(p.medianDaysWaiting), days(p.longestDaysWaiting)]),
          }}>
          <Legend items={[{ label: 'Within target', color: MARK }, { label: <PastTargetLabel />, color: PAST_TARGET }]} />
          <ResponsiveContainer width="100%" height={priorities.length * 36 + 8}>
            <BarChart data={priorities} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
              <XAxis type="number" hide allowDecimals={false} />
              <YAxis type="category" dataKey="label" width={96} tick={AXIS_TEXT} axisLine={false} tickLine={false} interval={0} />
              <Tooltip content={<SeriesTooltip />} cursor={{ fill: '#f1f5f9' }} />
              {/* A 2px white edge keeps the two segments apart */}
              <Bar dataKey="withinTarget" name="Within target" stackId="list" fill={MARK} stroke="#fff" strokeWidth={2} barSize={BAR_THICKNESS} isAnimationActive={false} />
              <Bar dataKey="overTarget" name="Past target" stackId="list" fill={PAST_TARGET} stroke="#fff" strokeWidth={2} barSize={BAR_THICKNESS} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Seen within target, by priority" subtitle={`Share of patients seen in the last ${data.range.weeks} weeks who waited no longer than their target`}
          empty={seenInTime.length === 0} emptyText="Nobody was seen in this period."
          table={{
            head: ['Priority', 'Seen', 'Within target', 'Median wait', '90% seen within'],
            rows: data.byPriority.filter((p) => p.seen > 0).map((p) => [p.priority, count(p.seen), percent(p.seenWithinTargetRate), days(p.medianWaitDays), days(p.p90WaitDays)]),
          }}>
          <RankedBars rows={seenInTime} unit="within target" labelWidth={96} format={(v) => `${v}%`} />
        </ChartCard>
      </div>

      <ChartCard title="Referrals added and patients seen, each week" subtitle="When more are added than seen, the list grows"
        empty={weeks.every((w) => w.added === 0 && w.seen === 0)}
        table={{ head: ['Week of', 'Added', 'Seen', 'Removed'], rows: weeks.map((w) => [w.label, count(w.added), count(w.seen), count(w.removed)]) }}>
        <Legend items={[{ label: 'Added', color: SECOND }, { label: 'Seen', color: MARK }]} />
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={weeks} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={xInterval - 1} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<SeriesTooltip />} cursor={{ stroke: '#94a3b8', strokeWidth: 1 }} />
            <Line dataKey="added" name="Added" stroke={SECOND} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
            <Line dataKey="seen" name="Seen" stroke={MARK} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title="Patients on the list" subtitle="At the end of each week (waiting or booked)"
        empty={weeks.every((w) => w.onList === 0)}
        table={tableOf(weeks.map((w) => ({ label: w.label, value: w.onList })), 'On the list')}>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={weeks.map((w) => ({ label: w.label, value: w.onList }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={xInterval - 1} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<ChartTooltip unit="on the list" />} cursor={{ stroke: '#94a3b8', strokeWidth: 1 }} />
            <Line dataKey="value" stroke={MARK} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
};

export const WaitlistInsight = () => {
  const { clinic } = useSession();
  const [weeks, setWeeks] = useState<(typeof PERIODS)[number]>(26);
  const [serviceId, setServiceId] = useState('');
  const services = useQuery({ queryKey: ['waitlist', 'services'], queryFn: listServices });
  const report = useQuery({
    queryKey: ['analytics', 'waitlist', weeks, serviceId],
    queryFn: () => fetchWaitlistInsight(weeks, serviceId),
    placeholderData: keepPreviousData,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-2" role="group" aria-label="Time period">
          {PERIODS.map((w) => (
            <Button key={w} variant={w === weeks ? 'primary' : 'secondary'} aria-pressed={w === weeks} onClick={() => setWeeks(w)}>
              {w === 52 ? '1 year' : `${w} weeks`}
            </Button>
          ))}
        </div>
        {services.data && services.data.length > 1 && (
          <div className="w-64">
            <SelectField label="Service" value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">All services</option>
              {services.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
      </div>
      {services.data?.length === 0 && <p className="text-sm text-slate-600">No waiting list yet. Add a service on the Waiting list screen.</p>}
      {report.isError && <Alert>Couldn't load the waiting list report. {toApiError(report.error).message}</Alert>}
      {report.isPending && <p className="text-sm text-slate-500">Loading…</p>}
      {report.data && services.data?.length !== 0 && <Report data={report.data} timeZone={clinic!.timezone} />}
    </div>
  );
};
