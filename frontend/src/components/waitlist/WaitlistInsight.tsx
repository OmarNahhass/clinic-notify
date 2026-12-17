import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fetchWaitlistInsight, WaitlistInsightData } from '../../api/analytics';
import { toApiError } from '../../api/client';
import { listServices, Priority } from '../../api/waitlist';
import { useSession } from '../../auth/session';
import { locale, useText } from '../../i18n';
import { commonText } from '../../i18n/common';
import { waitlistText } from '../../i18n/waitlist';
import { priorityInfo } from '../../utils/waitlist';
import {
  AXIS_TEXT, BAR_THICKNESS, ChartCard, ChartTooltip, count, GRID, Legend, MARK, PAST_TARGET, percent, RankedBars, SECOND,
  SeriesTooltip, tableOf, Tile,
} from '../charts';
import { Alert, Button, SelectField } from '../ui';

// How the waiting list is doing against the provincial targets (Quebec CRDS: A 3 days to E 1 year): who is waiting
// past their target now, how many of those seen were seen in time, how many are seen each week, and whether the list
// grows. Counts and durations only; nothing about an individual patient.

const PERIODS = [12, 26, 52] as const;
const target = (p: Priority) => priorityInfo(p).targetShort; // "3 days"

const weekLabel = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat(locale(), { timeZone, month: 'short', day: 'numeric' }).format(new Date(iso));

const PastTargetLabel = ({ text }: { text: string }) => (
  <span className="flex items-center gap-1"><span aria-hidden className="font-bold text-red-700">!</span> {text}</span>
);

const Report = ({ data, timeZone }: { data: WaitlistInsightData; timeZone: string }) => {
  const r = useText(waitlistText).report;
  const c = useText(commonText);
  const days = (n: number | null) => (n === null ? c.notAvailable : r.days(n));
  const weeks = data.weeks.map((w) => ({ ...w, label: weekLabel(w.weekStart, timeZone) }));
  const priorities = data.byPriority.map((p) => ({
    ...p,
    label: `${p.priority} · ${target(p.priority)}`,
    withinTarget: p.onList - p.overTarget,
  }));
  const seenInTime = data.byPriority.filter((p) => p.seen > 0)
    .map((p) => ({ label: `${p.priority} · ${target(p.priority)}`, value: Math.round((p.seenWithinTargetRate ?? 0) * 100) }));
  const change = data.listChange === 0 ? r.noChange : data.listChange > 0 ? r.up(count(data.listChange)) : r.down(count(-data.listChange));
  const xInterval = weeks.length > 26 ? 7 : weeks.length > 12 ? 3 : 1;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label={r.onList} value={count(data.onList)} note={r.onListNote(change, data.range.weeks)} />
        <Tile label={r.pastTarget} value={percent(data.overTargetRate)} note={r.pastTargetNote(count(data.overTarget))} />
        <Tile label={r.seenWithinTarget} value={percent(data.seenWithinTargetRate)} note={r.seenWithinNote(count(data.seen))} />
        <Tile label={r.seenPerWeek} value={data.seenPerWeek.toLocaleString(locale())} note={r.averageOverPeriod} />
        <Tile label={r.medianWait} value={data.medianWaitDays === null ? c.notAvailable : r.medianWaitValue(data.medianWaitDays)} note={r.medianWaitNote} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title={r.waitingNow} subtitle={r.waitingNowSub}
          empty={data.onList === 0} emptyText={r.nobodyOnList}
          table={{
            head: r.headPriority,
            rows: priorities.map((p) => [p.priority, target(p.priority), count(p.onList), count(p.overTarget), days(p.medianDaysWaiting), days(p.longestDaysWaiting)]),
          }}>
          <Legend items={[{ label: r.withinTarget, color: MARK }, { label: <PastTargetLabel text={r.pastTarget} />, color: PAST_TARGET }]} />
          <ResponsiveContainer width="100%" height={priorities.length * 36 + 8}>
            <BarChart data={priorities} layout="vertical" margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
              <XAxis type="number" hide allowDecimals={false} />
              <YAxis type="category" dataKey="label" width={96} tick={AXIS_TEXT} axisLine={false} tickLine={false} interval={0} />
              <Tooltip content={<SeriesTooltip />} cursor={{ fill: '#f1f5f9' }} />
              {/* A 2px white edge keeps the two segments apart */}
              <Bar dataKey="withinTarget" name={r.withinTarget} stackId="list" fill={MARK} stroke="#fff" strokeWidth={2} barSize={BAR_THICKNESS} isAnimationActive={false} />
              <Bar dataKey="overTarget" name={r.pastTarget} stackId="list" fill={PAST_TARGET} stroke="#fff" strokeWidth={2} barSize={BAR_THICKNESS} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title={r.seenInTime} subtitle={r.seenInTimeSub(data.range.weeks)}
          empty={seenInTime.length === 0} emptyText={r.nobodySeen}
          table={{
            head: r.headSeen,
            rows: data.byPriority.filter((p) => p.seen > 0).map((p) => [p.priority, count(p.seen), percent(p.seenWithinTargetRate), days(p.medianWaitDays), days(p.p90WaitDays)]),
          }}>
          <RankedBars rows={seenInTime} unit={r.withinTargetUnit} labelWidth={96} format={(v) => percent(v / 100)} />
        </ChartCard>
      </div>

      <ChartCard title={r.addedAndSeen} subtitle={r.addedAndSeenSub}
        empty={weeks.every((w) => w.added === 0 && w.seen === 0)}
        table={{ head: r.headWeeks, rows: weeks.map((w) => [w.label, count(w.added), count(w.seen), count(w.removed)]) }}>
        <Legend items={[{ label: r.added, color: SECOND }, { label: r.seen, color: MARK }]} />
        <ResponsiveContainer width="100%" height={220}>
          <LineChart data={weeks} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={xInterval - 1} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<SeriesTooltip />} cursor={{ stroke: '#94a3b8', strokeWidth: 1 }} />
            <Line dataKey="added" name={r.added} stroke={SECOND} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
            <Line dataKey="seen" name={r.seen} stroke={MARK} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>

      <ChartCard title={r.onListWeekly} subtitle={r.onListWeeklySub}
        empty={weeks.every((w) => w.onList === 0)}
        table={tableOf(weeks.map((w) => ({ label: w.label, value: w.onList })), r.onList)}>
        <ResponsiveContainer width="100%" height={200}>
          <LineChart data={weeks.map((w) => ({ label: w.label, value: w.onList }))} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={GRID} />
            <XAxis dataKey="label" tick={AXIS_TEXT} axisLine={{ stroke: GRID }} tickLine={false} interval={xInterval - 1} />
            <YAxis allowDecimals={false} width={36} tick={AXIS_TEXT} axisLine={false} tickLine={false} />
            <Tooltip content={<ChartTooltip unit={r.onListUnit} />} cursor={{ stroke: '#94a3b8', strokeWidth: 1 }} />
            <Line dataKey="value" stroke={MARK} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#fff', strokeWidth: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </ChartCard>
    </div>
  );
};

export const WaitlistInsight = () => {
  const { clinic } = useSession();
  const t = useText(waitlistText);
  const r = t.report;
  const c = useText(commonText);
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
        <div className="flex gap-2" role="group" aria-label={r.period}>
          {PERIODS.map((w) => (
            <Button key={w} variant={w === weeks ? 'primary' : 'secondary'} aria-pressed={w === weeks} onClick={() => setWeeks(w)}>
              {r.weeks(w)}
            </Button>
          ))}
        </div>
        {services.data && services.data.length > 1 && (
          <div className="w-64">
            <SelectField label={t.service} value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">{r.allServices}</option>
              {services.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
      </div>
      {services.data?.length === 0 && <p className="text-sm text-slate-600">{r.noList}</p>}
      {report.isError && <Alert>{r.couldNotLoad} {toApiError(report.error).message}</Alert>}
      {report.isPending && <p className="text-sm text-slate-500">{c.loading}</p>}
      {report.data && services.data?.length !== 0 && <Report data={report.data} timeZone={clinic!.timezone} />}
    </div>
  );
};
