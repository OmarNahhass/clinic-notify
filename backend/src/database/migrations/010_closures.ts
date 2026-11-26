import type { Knex } from 'knex';

// ============================================
// CLINIC CLOSURES
// ============================================
// Days a clinic is closed beyond the statutory holidays (a vacation week, a renovation, Ontario's Civic Holiday):
// no callback windows fall on them. Dates only, inclusive, in the clinic's own calendar. No free-text label,
// so nothing that could identify a patient ends up here.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('clinic_closures', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.date('start_date').notNullable();
    t.date('end_date').notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    t.index(['clinic_id', 'end_date']);
  });
  await knex.raw('ALTER TABLE clinic_closures ADD CONSTRAINT clinic_closures_dates_check CHECK (end_date >= start_date)');
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('clinic_closures');
}
