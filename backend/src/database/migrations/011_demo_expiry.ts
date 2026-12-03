import type { Knex } from 'knex';

// ============================================
// DEMO COPIES
// ============================================
// The public demo (DEMO_MODE) gives each visitor their own fake clinic. demo_expires_at marks those copies;
// a job deletes them once it has passed. Real clinics leave it empty and are never touched by that job.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.timestamp('demo_expires_at');
    t.index(['demo_expires_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.dropIndex(['demo_expires_at']);
    t.dropColumn('demo_expires_at');
  });
}
