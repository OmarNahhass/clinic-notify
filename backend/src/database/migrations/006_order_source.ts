import type { Knex } from 'knex';

// ============================================
// ORDER SOURCE
// ============================================
// Where a test order came from:
// - ehr:    sent by the clinic's EHR (the EHR is the source of truth; cancel it there)
// - manual: typed into the dashboard by staff (so the dashboard is where it gets cancelled)

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('tests_ordered', (t) => {
    t.enu('source', ['ehr', 'manual']).notNullable().defaultTo('ehr');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('tests_ordered', (t) => {
    t.dropColumn('source');
  });
}
