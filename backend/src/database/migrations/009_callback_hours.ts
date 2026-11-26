import type { Knex } from 'knex';

// ============================================
// CALLBACK HOURS
// ============================================
// When the clinic's team makes callbacks: patients are only promised a call inside these hours, on these days.
// Defaults are the old fixed values (Monday to Friday, 9 AM to 5 PM), so existing clinics see no change.
// - callback_open_hour / callback_close_hour: whole hours, clinic time (a window of 9 to 17 allows calls 9:00-17:00)
// - callback_days: 0 = Sunday ... 6 = Saturday

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.smallint('callback_open_hour').notNullable().defaultTo(9);
    t.smallint('callback_close_hour').notNullable().defaultTo(17);
    t.specificType('callback_days', 'smallint[]').notNullable().defaultTo(knex.raw(`'{1,2,3,4,5}'`));
  });
  await knex.raw(`ALTER TABLE clinics ADD CONSTRAINT clinics_callback_hours_check
    CHECK (callback_open_hour >= 0 AND callback_close_hour <= 24 AND callback_close_hour - callback_open_hour >= 2
      AND cardinality(callback_days) > 0 AND callback_days <@ '{0,1,2,3,4,5,6}'::smallint[])`);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE clinics DROP CONSTRAINT IF EXISTS clinics_callback_hours_check');
  await knex.schema.alterTable('clinics', (t) => {
    t.dropColumn('callback_open_hour');
    t.dropColumn('callback_close_hour');
    t.dropColumn('callback_days');
  });
}
