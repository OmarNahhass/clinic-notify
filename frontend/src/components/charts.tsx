import { ReactNode, useState } from 'react';
import { Bar, BarChart, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { locale, pick, useText } from '../i18n';
import { commonText } from '../i18n/common';

// Shared pieces of the analytics charts. Colors pass the chart palette check against the white card
// (adjacent pairs separable with color blindness); the orange is light on white, so every chart that uses it
// also has a legend and a table view.

export const MARK = '#0d9488'; // the one-series color; the darker button teal reads as gray at chart scale
export const SECOND = '#f47230'; // second series, next to MARK
export const PAST_TARGET = '#dc3c3d'; // status color: always with a label, never alone
export const GRID = '#e2e8f0';
export const AXIS_TEXT = { fill: '#64748b', fontSize: 12 };
export const VALUE_TEXT = { fill: '#334155', fontSize: 12 };
export const BAR_THICKNESS = 20;

// French writes "12,5 %" (comma, then a space before the sign)
export const percent = (rate: number | null) => (rate === null ? pick(commonText).notAvailable
  : new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 }).format(rate));
export const count = (n: number) => n.toLocaleString(locale());

export const Tile = ({ label, value, note }: { label: string; value: string; note: string }) => (
  <div className="rounded-lg bg-white p-4 ring-1 ring-slate-200">
    <p className="text-sm text-slate-600">{label}</p>
    <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    <p className="mt-1 text-xs text-slate-500">{note}</p>
  </div>
);

export interface Row {
  label: string;
  value: number;
}

export interface TableData {
  head: string[];
  rows: string[][];
}

// Single-series rows as a two-column table
export const tableOf = (rows: Row[], unit: string): TableData => ({ head: ['', unit], rows: rows.map((r) => [r.label, count(r.value)]) });

export const ChartTooltip = ({ active, payload, unit, format = count }: { active?: boolean; payload?: { payload: Row }[]; unit: string; format?: (v: number) => string }) => {
  if (!active || !payload?.length) return null;
  const { label, value } = payload[0].payload;
  return (
    <div className="rounded-md bg-white px-3 py-2 text-xs shadow-md ring-1 ring-slate-200">
      <p className="font-medium text-slate-900">{label}</p>
      <p className="text-slate-600">{format(value)} {unit}</p>
    </div>
  );
};

// For charts with several series: a swatch beside each value, text in text colors
export const SeriesTooltip = ({ active, payload, label }: {
  active?: boolean; label?: string; payload?: { name: string; value: number; color: string }[];
}) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-md bg-white px-3 py-2 text-xs shadow-md ring-1 ring-slate-200">
      <p className="mb-1 font-medium text-slate-900">{label}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-slate-600">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} aria-hidden />
          {p.name}: <span className="tabular-nums text-slate-900">{count(p.value)}</span>
        </p>
      ))}
    </div>
  );
};

export const Legend = ({ items }: { items: { label: ReactNode; color: string }[] }) => (
  <ul className="mb-2 flex flex-wrap gap-4 text-xs text-slate-600">
    {items.map((item, i) => (
      <li key={i} className="flex items-center gap-1.5">
        <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} aria-hidden />
        {item.label}
      </li>
    ))}
  </ul>
);

// Every chart can switch to a table, so no number depends on seeing or hovering a mark
export const ChartCard = ({ title, subtitle, table, empty, emptyText, children }: {
  title: string; subtitle: string; table: TableData; empty: boolean; emptyText?: string; children: ReactNode;
}) => {
  const [asTable, setAsTable] = useState(false);
  const t = useText(commonText);
  return (
    <section className="rounded-lg bg-white p-4 ring-1 ring-slate-200">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
        {!empty && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="shrink-0 text-xs font-medium text-teal-800 hover:underline">
            {asTable ? t.showChart : t.showTable}
          </button>
        )}
      </div>
      {empty ? (
        <p className="py-10 text-center text-sm text-slate-500">{emptyText ?? t.noData}</p>
      ) : asTable ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">{title}</caption>
            {table.head.some(Boolean) && (
              <thead>
                <tr className="text-xs text-slate-500">
                  {table.head.map((h, i) => <th key={i} scope="col" className={`py-1.5 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>)}
                </tr>
              </thead>
            )}
            <tbody className="divide-y divide-slate-100">
              {table.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, i) => i === 0
                    ? <th key={i} scope="row" className="py-1.5 text-left font-normal text-slate-700">{cell}</th>
                    : <td key={i} className="py-1.5 text-right tabular-nums">{cell}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : children}
    </section>
  );
};

// Horizontal bars with the value at the tip, so no axis is needed
export const RankedBars = ({ rows, unit, labelWidth, format = count }: { rows: Row[]; unit: string; labelWidth: number; format?: (v: number) => string }) => (
  <ResponsiveContainer width="100%" height={rows.length * 36 + 8}>
    <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 48, bottom: 0, left: 0 }}>
      <XAxis type="number" hide domain={[0, 'dataMax']} />
      <YAxis type="category" dataKey="label" width={labelWidth} tick={AXIS_TEXT} axisLine={false} tickLine={false} interval={0} />
      <Tooltip content={<ChartTooltip unit={unit} format={format} />} cursor={{ fill: '#f1f5f9' }} />
      <Bar dataKey="value" fill={MARK} barSize={BAR_THICKNESS} radius={[0, 4, 4, 0]} isAnimationActive={false} minPointSize={2}>
        <LabelList dataKey="value" position="right" style={VALUE_TEXT} formatter={(v: number) => format(v)} />
      </Bar>
    </BarChart>
  </ResponsiveContainer>
);
