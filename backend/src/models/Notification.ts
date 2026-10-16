// ============================================
// NOTIFICATION MODEL
// ============================================
// A scheduled message to a patient: "Your results will be ready Oct 7. We'll call you 10 AM - 12 PM."
// Message content is built at send time from the test + window; it is never stored here.

export type NotificationStatus = 'pending' | 'sent' | 'delivered' | 'failed' | 'cancelled';
export type DeliveryChannel = 'sms' | 'email';

// Exactly what is stored in the `notifications` table
export interface NotificationRow {
  id: string;
  clinic_id: string;
  test_id: string;
  scheduled_for: Date;
  callback_window_start: Date;
  callback_window_end: Date;
  channels: DeliveryChannel[];
  status: NotificationStatus;
  attempts: number;
  last_error: string | null;
  provider_message_id: string | null;
  sent_at: Date | null;
  delivered_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface Notification {
  id: string;
  clinicId: string;
  testId: string;
  scheduledFor: Date;
  callbackWindowStart: Date;
  callbackWindowEnd: Date;
  channels: DeliveryChannel[];
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  providerMessageId: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// Input for scheduling a notification
export interface NewNotification {
  clinicId: string;
  testId: string;
  scheduledFor: Date;
  callbackWindowStart: Date;
  callbackWindowEnd: Date;
  channels?: DeliveryChannel[]; // defaults to ['sms']
}

// ============================================
// CONVERSIONS
// ============================================

export const toNotificationInsert = (input: NewNotification) => {
  if (input.callbackWindowEnd <= input.callbackWindowStart) {
    throw new Error('callbackWindowEnd must be after callbackWindowStart');
  }

  const channels = Array.from(new Set(input.channels ?? ['sms']));
  if (channels.length === 0) {
    throw new Error('At least one delivery channel is required');
  }

  return {
    clinic_id: input.clinicId,
    test_id: input.testId,
    scheduled_for: input.scheduledFor,
    callback_window_start: input.callbackWindowStart,
    callback_window_end: input.callbackWindowEnd,
    channels,
  };
};

export const toNotification = (row: NotificationRow): Notification => ({
  id: row.id,
  clinicId: row.clinic_id,
  testId: row.test_id,
  scheduledFor: row.scheduled_for,
  callbackWindowStart: row.callback_window_start,
  callbackWindowEnd: row.callback_window_end,
  channels: row.channels,
  status: row.status,
  attempts: row.attempts,
  lastError: row.last_error,
  providerMessageId: row.provider_message_id,
  sentAt: row.sent_at,
  deliveredAt: row.delivered_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});
