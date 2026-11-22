import type { Knex } from 'knex';

// ============================================
// CLINIC CONTACT DETAILS
// ============================================
// Shown in patient messages, so a patient who can't make the callback window knows how to reach the clinic,
// and recognizes the number when the clinic calls:
// - phone: E.164, e.g. +14165550123
// - reply_to_email: where replies to the notification email go (otherwise they'd go to our sending address)

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.string('phone', 20);
    t.string('reply_to_email', 255);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.dropColumn('phone');
    t.dropColumn('reply_to_email');
  });
}
