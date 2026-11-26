import type { Knex } from 'knex';

// ============================================
// CLINIC PROVINCE
// ============================================
// Decides which statutory holidays get no callback windows (services/notification/holidays.ts).
// Two-letter code (ON, QC, ...); empty means only the holidays every province observes.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.string('province', 2);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => t.dropColumn('province'));
}
