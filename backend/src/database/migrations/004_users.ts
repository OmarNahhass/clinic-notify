import type { Knex } from 'knex';

// ============================================
// STAFF ACCOUNTS
// ============================================
// Until now each clinic had one shared login. Now every staff member has their own, so the audit trail
// can name who viewed or changed patient data.
// - users: one row per person, belonging to one clinic, role admin or staff.
//   password_hash is null until an invited person sets their password.
// - Each clinic's existing login becomes its first admin user (same email, same password): nobody is locked out.
// - The password columns move off clinics; clinics.email stays as the clinic's contact address.
// - Reset links now belong to a user, and also serve as invitations (purpose 'invite').
// - audit_trail.actor_type gains 'user'. Older rows keep 'clinic' (the shared login).

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('users', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.string('email', 255).notNullable().unique(); // login email, stored lowercase
    t.string('name', 255).notNullable();
    t.enu('role', ['admin', 'staff']).notNullable().defaultTo('staff');
    t.string('password_hash', 255); // null until an invited user sets a password
    t.timestamp('password_changed_at'); // login tokens issued before this are rejected
    t.timestamp('deactivated_at'); // can't log in; kept so the audit trail can still name them
    t.timestamp('last_login_at');
    t.timestamps(true, true);

    t.index(['clinic_id']);
  });
  await knex.raw(`
    CREATE TRIGGER users_set_updated_at
      BEFORE UPDATE ON users
      FOR EACH ROW EXECUTE FUNCTION set_updated_at();
  `);

  // Every existing clinic login becomes that clinic's first admin
  await knex.raw(`
    INSERT INTO users (clinic_id, email, name, role, password_hash, password_changed_at, created_at)
    SELECT id, email, 'Administrator', 'admin', password_hash, password_changed_at, created_at FROM clinics
  `);

  await knex.schema.alterTable('clinics', (t) => {
    t.dropColumn('password_hash');
    t.dropColumn('password_changed_at');
  });

  // Reset links are short-lived: dropping any that are outstanding just means asking for a new one
  await knex('password_reset_tokens').delete();
  await knex.schema.alterTable('password_reset_tokens', (t) => {
    t.dropColumn('clinic_id');
    t.uuid('user_id').notNullable().references('id').inTable('users').onDelete('CASCADE');
    t.enu('purpose', ['reset', 'invite']).notNullable().defaultTo('reset');
    t.index(['user_id', 'created_at']);
  });

  // knex's enu() is a CHECK constraint; widen it. The append-only trigger only blocks row changes, not this.
  await knex.raw('ALTER TABLE audit_trail DROP CONSTRAINT audit_trail_actor_type_check');
  await knex.raw(`ALTER TABLE audit_trail ADD CONSTRAINT audit_trail_actor_type_check
    CHECK (actor_type IN ('clinic', 'user', 'api_key', 'system'))`);
}

export async function down(knex: Knex): Promise<void> {
  // Only possible while no audit row names a user; otherwise the old constraint can't be restored
  await knex.raw('ALTER TABLE audit_trail DROP CONSTRAINT audit_trail_actor_type_check');
  await knex.raw(`ALTER TABLE audit_trail ADD CONSTRAINT audit_trail_actor_type_check
    CHECK (actor_type IN ('clinic', 'api_key', 'system'))`);

  await knex('password_reset_tokens').delete();
  await knex.schema.alterTable('password_reset_tokens', (t) => {
    t.dropColumn('purpose');
    t.dropColumn('user_id');
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.index(['clinic_id', 'created_at']);
  });

  await knex.schema.alterTable('clinics', (t) => {
    t.string('password_hash', 255);
    t.timestamp('password_changed_at');
  });
  // Back to one login per clinic: the earliest admin's password
  await knex.raw(`
    UPDATE clinics c SET password_hash = u.password_hash, password_changed_at = u.password_changed_at
    FROM (SELECT DISTINCT ON (clinic_id) clinic_id, password_hash, password_changed_at FROM users
          WHERE role = 'admin' ORDER BY clinic_id, created_at) u
    WHERE u.clinic_id = c.id
  `);
  await knex.raw(`UPDATE clinics SET password_hash = '!' WHERE password_hash IS NULL`);
  await knex.raw('ALTER TABLE clinics ALTER COLUMN password_hash SET NOT NULL');

  await knex.schema.dropTableIfExists('users');
}
