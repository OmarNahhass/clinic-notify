import type { Knex } from 'knex';

// ============================================
// MESSAGE LANGUAGE
// ============================================
// Patient messages go out in English or French (Quebec requires French; much of Canada expects the choice).
// - clinics.language:  the clinic's default
// - patients.language: a patient's own choice; empty means "use the clinic's"

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.enu('language', ['en', 'fr']).notNullable().defaultTo('en');
  });
  await knex.schema.alterTable('patients', (t) => {
    t.enu('language', ['en', 'fr']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('patients', (t) => t.dropColumn('language'));
  await knex.schema.alterTable('clinics', (t) => t.dropColumn('language'));
}
