import type { Knex } from 'knex';

// ============================================
// INITIAL SCHEMA
// ============================================
// PHI rules (see docs/PRIVACY.md):
// - Patient name / phone / email are stored ONLY as ciphertext (*_encrypted columns, AES-256 via services/crypto)
// - EHR patient IDs are stored as an HMAC (*_hash) so we can look patients up without storing the raw ID
// - No test results, diagnoses, or free-text notes are stored anywhere

export async function up(knex: Knex): Promise<void> {
  // Keeps updated_at current on every UPDATE
  await knex.raw(`
    CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  // ------------------------------------------
  // clinics (our customers)
  // ------------------------------------------
  await knex.schema.createTable('clinics', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.string('name', 255).notNullable();
    t.string('email', 255).notNullable().unique(); // login email, stored lowercase
    t.string('password_hash', 255).notNullable(); // bcrypt
    t.string('api_key_hash', 64).unique(); // SHA-256 of the API key; raw key is shown once and never stored
    t.string('api_key_prefix', 16); // first characters of the key, so clinics can tell keys apart
    t.enu('ehr_system', ['epic', 'cerner', 'none']).notNullable().defaultTo('none');
    t.string('timezone', 64).notNullable().defaultTo('America/New_York'); // IANA name, used for callback windows
    t.timestamps(true, true);
  });

  // ------------------------------------------
  // patients (contact info only, encrypted)
  // ------------------------------------------
  await knex.schema.createTable('patients', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.string('ehr_patient_id_hash', 64).notNullable();
    t.text('name_encrypted');
    t.text('phone_encrypted');
    t.text('email_encrypted');
    t.enu('preferred_channel', ['sms', 'email', 'both']).notNullable().defaultTo('sms');
    t.timestamps(true, true);
    t.timestamp('deleted_at'); // soft delete; PHI columns are nulled when set

    t.unique(['clinic_id', 'ehr_patient_id_hash']);
  });

  // ------------------------------------------
  // tests_ordered
  // ------------------------------------------
  await knex.schema.createTable('tests_ordered', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.uuid('patient_id').notNullable().references('id').inTable('patients').onDelete('CASCADE');
    t.string('ehr_order_id', 255).notNullable(); // order ID from Epic/Cerner
    t.string('test_type', 255).notNullable(); // e.g. "CBC", "Lipid Panel" (the test, never its result)
    t.timestamp('ordered_at').notNullable();
    t.integer('turnaround_hours').notNullable();
    t.timestamp('expected_ready_at').notNullable();
    t.enu('status', ['ordered', 'resulted', 'cancelled']).notNullable().defaultTo('ordered');
    t.timestamp('resulted_at'); // when the result became available (not the result itself)
    t.timestamps(true, true);

    t.unique(['clinic_id', 'ehr_order_id']);
    t.index(['patient_id']);
  });

  // ------------------------------------------
  // notifications
  // ------------------------------------------
  await knex.schema.createTable('notifications', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.uuid('test_id').notNullable().references('id').inTable('tests_ordered').onDelete('CASCADE');
    t.timestamp('scheduled_for').notNullable(); // when to send the SMS/email
    t.timestamp('callback_window_start').notNullable(); // "we'll call you between..."
    t.timestamp('callback_window_end').notNullable();
    t.specificType('channels', 'text[]').notNullable().defaultTo(knex.raw(`'{sms}'`));
    t.enu('status', ['pending', 'sent', 'delivered', 'failed', 'cancelled']).notNullable().defaultTo('pending');
    t.integer('attempts').notNullable().defaultTo(0);
    t.text('last_error'); // provider error code/message; must not include phone/email
    t.string('provider_message_id', 255); // Twilio SID / SendGrid ID, for delivery status callbacks
    t.timestamp('sent_at');
    t.timestamp('delivered_at');
    t.timestamps(true, true);

    t.index(['status', 'scheduled_for']); // scheduler picks up due notifications with this
    t.index(['test_id']);
  });

  // ------------------------------------------
  // call_logs (staff callbacks; outcome only, no notes)
  // ------------------------------------------
  await knex.schema.createTable('call_logs', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.uuid('test_id').notNullable().references('id').inTable('tests_ordered').onDelete('CASCADE');
    t.timestamp('call_time').notNullable();
    t.enu('outcome', ['reached', 'voicemail', 'no_answer', 'wrong_number', 'other']).notNullable();
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now());

    t.index(['test_id']);
  });

  // ------------------------------------------
  // audit_trail (HIPAA: append-only, 6-year retention)
  // ------------------------------------------
  await knex.schema.createTable('audit_trail', (t) => {
    t.bigIncrements('id').primary();
    t.timestamp('occurred_at').notNullable().defaultTo(knex.fn.now());
    t.enu('actor_type', ['clinic', 'api_key', 'system']).notNullable();
    t.string('actor_id', 255); // clinic id, or job name for system actions
    t.uuid('clinic_id'); // deliberately no FK: audit rows must outlive a deleted clinic
    t.string('action', 64).notNullable(); // read, create, update, delete, login, ...
    t.string('resource', 64).notNullable(); // patient, notification, clinic, ...
    t.string('resource_id', 255);
    t.jsonb('old_value'); // changed fields only; PHI fields recorded as "[encrypted]", never plaintext
    t.jsonb('new_value');
    t.string('ip_address', 45);

    t.index(['clinic_id', 'occurred_at']);
    t.index(['resource', 'resource_id']);
  });

  // Audit rows can be inserted but never changed or deleted by the app
  await knex.raw(`
    CREATE OR REPLACE FUNCTION prevent_audit_modification() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'audit_trail is append-only';
    END;
    $$ LANGUAGE plpgsql;

    CREATE TRIGGER audit_trail_append_only
      BEFORE UPDATE OR DELETE ON audit_trail
      FOR EACH ROW EXECUTE FUNCTION prevent_audit_modification();
  `);

  for (const table of ['clinics', 'patients', 'tests_ordered', 'notifications']) {
    await knex.raw(`
      CREATE TRIGGER ${table}_set_updated_at
        BEFORE UPDATE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION set_updated_at();
    `);
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('audit_trail');
  await knex.schema.dropTableIfExists('call_logs');
  await knex.schema.dropTableIfExists('notifications');
  await knex.schema.dropTableIfExists('tests_ordered');
  await knex.schema.dropTableIfExists('patients');
  await knex.schema.dropTableIfExists('clinics');
  await knex.raw('DROP FUNCTION IF EXISTS prevent_audit_modification()');
  await knex.raw('DROP FUNCTION IF EXISTS set_updated_at()');
}
