import { Knex } from 'knex';
import { db } from './database';

// ============================================
// CLINIC CLOSURES
// ============================================
// A clinic's own closed days (vacation, renovation...), on top of statutory holidays. Dates are plain
// calendar days in the clinic's timezone, handled as 'YYYY-MM-DD' strings throughout: never as JS Dates,
// which would shift them by the server's UTC offset.

export interface Closure {
  id: string;
  startDate: string; // YYYY-MM-DD, inclusive
  endDate: string; // YYYY-MM-DD, inclusive
}

// Closures that haven't ended, oldest first. "Today" is a day early on purpose: a timezone a day behind
// the database's must still see yesterday's closure while it's yesterday there.
export const upcomingClosures = async (clinicId: string, trx?: Knex.Transaction): Promise<Closure[]> =>
  (trx ?? db)('clinic_closures')
    .where({ clinic_id: clinicId })
    .andWhere('end_date', '>=', db.raw("CURRENT_DATE - 1"))
    .orderBy('start_date')
    .select('id', db.raw("to_char(start_date, 'YYYY-MM-DD') AS \"startDate\""), db.raw("to_char(end_date, 'YYYY-MM-DD') AS \"endDate\""));

// A fast check for the callback window calculation
export const closedChecker = (closures: Closure[]) => (isoDate: string) =>
  closures.some((c) => c.startDate <= isoDate && isoDate <= c.endDate);
