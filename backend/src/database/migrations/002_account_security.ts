import type { Knex } from 'knex';

// ============================================
// ACCOUNT SECURITY
// ============================================
// - clinics.password_changed_at: login tokens issued before this are rejected, so changing or resetting
//   the password logs out every existing session
// - password_reset_tokens: one-time reset links. Only a SHA-256 of the token is stored, like API keys,
//   so a database leak can't be used to reset anyone's password

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('clinics', (t) => {
    t.timestamp('password_changed_at');
  });

  await knex.schema.createTable('password_reset_tokens', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.string('token_hash', 64).notNullable().unique();
    t.timestamp('expires_at').notNullable();
    t.timestamp('used_at'); // set when used, or when a newer link or a password change makes it obsolete
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());

    t.index(['clinic_id', 'created_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('password_reset_tokens');
  await knex.schema.alterTable('clinics', (t) => {
    t.dropColumn('password_changed_at');
  });
}
