import type { Knex } from 'knex';

// ============================================
// WAITING LIST MESSAGES (docs/WAITLIST.md, phase 4)
// ============================================
// Texts and emails to patients on a waiting list: their private link when they join (or when it's replaced),
// a real change in their estimate, "you're nearly next", their appointment, and a periodic "do you still need
// this?". Sent by the same scheduler as callback messages: quiet hours, retries, STOP opt-outs.
//
// status_token_encrypted: the private link's token, encrypted like contact details, so messages can include it.
// status_token_hash stays the only thing the link is looked up by.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('waitlist_entries', (t) => {
    t.text('status_token_encrypted');
  });
  await knex.schema.createTable('waitlist_messages', (t) => {
    t.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    t.uuid('clinic_id').notNullable().references('id').inTable('clinics').onDelete('CASCADE');
    t.uuid('entry_id').notNullable().references('id').inTable('waitlist_entries').onDelete('CASCADE');
    t.enu('kind', ['joined', 'new_link', 'estimate_changed', 'nearly_next', 'booked', 'rebooked', 'still_needed']).notNullable();
    t.jsonb('data'); // what the message says: {low, high, reason} or {bookedFor}
    t.enu('status', ['pending', 'sent', 'failed', 'cancelled']).notNullable().defaultTo('pending');
    t.specificType('channels', 'text[]').notNullable();
    t.integer('attempts').notNullable().defaultTo(0);
    t.text('last_error');
    t.timestamp('scheduled_for').notNullable().defaultTo(knex.fn.now());
    t.timestamp('sent_at');
    t.string('provider_message_id', 255);
    t.timestamps(true, true);
    t.index(['status', 'scheduled_for']);
    t.index(['entry_id', 'kind']);
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('waitlist_messages');
  await knex.schema.alterTable('waitlist_entries', (t) => t.dropColumn('status_token_encrypted'));
}
