import { locale } from '../i18n';
import { api } from './client';

// The clinic's own closed days (docs/API.md#clinic-closures). Dates are 'YYYY-MM-DD' in clinic time, inclusive.

export interface Closure {
  id: string;
  startDate: string;
  endDate: string;
  promisedCallbacks: number; // patients whose message already promised a call on one of these days
}

export interface CreatedClosure {
  closure: Omit<Closure, 'promisedCallbacks'>;
  rescheduled: number; // messages not sent yet, moved to after the closure
  alreadyPromised: number; // patients already told to expect a call during it
}

export const listClosures = async () => (await api.get<{ closures: Closure[] }>('/closures')).data.closures;

export const addClosure = async (startDate: string, endDate: string) =>
  (await api.post<CreatedClosure>('/closures', { startDate, endDate })).data;

export const removeClosure = async (id: string) => {
  await api.delete(`/closures/${id}`);
};

// "Mon, Dec 21 – Mon, Jan 4" (or one day: "Fri, Apr 5"); the year is added when it isn't this year
export const describeClosure = (c: { startDate: string; endDate: string }) => {
  const thisYear = new Date().getFullYear();
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    return new Intl.DateTimeFormat(locale(), {
      timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', ...(d.getUTCFullYear() !== thisYear && { year: 'numeric' }),
    }).format(d);
  };
  return c.startDate === c.endDate ? fmt(c.startDate) : `${fmt(c.startDate)} – ${fmt(c.endDate)}`;
};
