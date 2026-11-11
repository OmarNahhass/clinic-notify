import type { Knex } from 'knex';

// ============================================
// SMS OPT-OUTS
// ============================================
// Phone numbers that replied STOP. Kept by number, not by patient or clinic: STOP to our Twilio number
// means "no more texts from this number", whichever clinic sent them.
// Only an HMAC of the number is stored (services/smsOptOut.ts). The row outlives patient deletion and the
// 90-day purge on purpose: forgetting an opt-out would mean texting someone who asked us to stop.

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('sms_opt_outs', (t) => {
    t.string('phone_hash', 64).primary();
    t.timestamp('opted_out_at').notNullable().defaultTo(knex.fn.now());
    t.string('source', 32).notNullable(); // 'reply' (texted STOP) or 'carrier' (Twilio reported the number unsubscribed)
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('sms_opt_outs');
}
