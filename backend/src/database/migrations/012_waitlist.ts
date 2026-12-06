import type { Knex } from 'knex';

// ============================================
// WAITING LIST (docs/WAITLIST.md)
// ============================================
// A specialist clinic's own waiting list, transparent to the patients on it.
//
// waitlist_services: what patients wait for ("Rheumatology: new consultation"), with an optional weekly capacity
//   the clinic expects to see, used for estimates until there is enough real history.
// waitlist_entries: one patient waiting for one service. Ordered by priority (A most urgent ... E least), then by
//   referral date. The patient follows it through a private link: only a SHA-256 hash of the link's token is
//   stored, so a database leak can't be turned into working links.
// waitlist_events: the entry's timeline, shown to the patient. Reasons are codes, never free text, so nothing
//   clinical can end up on a patient-facing page.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('waitlist_services', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.string('name', 120).notNullable();
    t.smallint('weekly_capacity'); // patients the clinic expects to see per week; null = learn from history only
    t.boolean('active').notNullable().defaultTo(true);
    t.timestamps(true, true);
    t.unique(['clinic_id', 'name']);
  });
  await knex.raw('ALTER TABLE waitlist_services ADD CONSTRAINT waitlist_services_capacity_check CHECK (weekly_capacity IS NULL OR weekly_capacity BETWEEN 1 AND 1000)');

  await knex.schema.createTable('waitlist_entries', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.uuid('service_id').notNullable().references('id').inTable('waitlist_services').onDelete('CASCADE');
    t.uuid('patient_id').notNullable().references('id').inTable('patients').onDelete('CASCADE');
    t.enu('priority', ['A', 'B', 'C', 'D', 'E']).notNullable();
    t.timestamp('referred_at').notNullable(); // when the referral was made: the wait counts from here
    t.string('referring_provider', 200); // e.g. "Dr. Martin, GMF du Plateau"; shown to staff only
    t.enu('status', ['waiting', 'booked', 'seen', 'removed']).notNullable().defaultTo('waiting');
    t.timestamp('booked_for'); // the appointment, once booked
    t.timestamp('seen_at');
    t.timestamp('removed_at');
    t.enu('removed_reason', ['no_longer_needed', 'patient_left', 'unreachable', 'duplicate', 'seen_elsewhere', 'other']);
    t.string('status_token_hash', 64).notNullable().unique(); // sha256 of the patient's private link token
    t.timestamp('last_confirmed_at'); // the patient last said they still need the visit
    // The estimate last shown to the patient, to tell when it changed enough to explain and notify
    t.smallint('estimate_low_weeks');
    t.smallint('estimate_high_weeks');
    t.integer('estimate_more_urgent_ahead'); // more urgent patients ahead at that time, to explain a longer wait
    t.timestamp('estimated_at');
    t.timestamps(true, true);
    t.index(['clinic_id', 'service_id', 'status', 'priority', 'referred_at']);
    t.index(['patient_id']);
  });

  await knex.schema.createTable('waitlist_events', (t) => {
    t.bigIncrements('id');
    t.uuid('entry_id').notNullable().references('id').inTable('waitlist_entries').onDelete('CASCADE');
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.enu('type', ['joined', 'priority_changed', 'estimate_changed', 'booked', 'rebooked', 'seen', 'removed', 'confirmed', 'link_sent']).notNullable();
    t.jsonb('data'); // codes and numbers only: {from, to}, {low, high, reason}, {reason}
    t.timestamp('occurred_at').notNullable().defaultTo(knex.fn.now());
    t.index(['entry_id', 'occurred_at']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('waitlist_events');
  await knex.schema.dropTable('waitlist_entries');
  await knex.schema.dropTable('waitlist_services');
}
