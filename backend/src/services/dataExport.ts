import { db } from './database';
import { toCsv } from './csv';
import { createZip } from './zip';
import { userStatus } from '../models/User';
import { callbackHoursOf, ClinicRow } from '../models/Clinic';

// ============================================
// CLINIC DATA EXPORT
// ============================================
// Everything a clinic has in Clinic Notify, as CSV files in one ZIP: for their records, an audit, or
// moving to another service.
//
// Minimum necessary: no patient names, phone numbers, emails or EHR patient ids. Rows link to patients by
// the EHR order number, which the clinic can look up in its own EHR (where the contact details live anyway).
// Audit records were redacted when written, so they are exported as stored.

const README = (clinicName: string, exportedAt: Date, timezone: string) => `Clinic Notify data export
=========================

Clinic:    ${clinicName}
Exported:  ${exportedAt.toISOString()} (UTC)

Every time is in UTC (ISO 8601). Your clinic's timezone is ${timezone}.
Each file opens in Excel, Google Sheets or Numbers.

orders.csv         Lab orders: order number, test, dates and status. "source" says whether it came from
                   your EHR or was added by hand; "patient_ref" groups orders of the same patient.
notifications.csv  The text/email sent for each order: status, channels, when it was sent and delivered,
                   the callback window it promised, and why it failed if it did.
calls.csv          Callback outcomes your staff logged, by order number.
staff.csv          Everyone with a login, their role and status.
audit_log.csv      Your audit trail: who read or changed what, and when.
clinic_settings.csv  Your clinic's settings: name, phone, province, message language, callback hours...
closed_days.csv    Days you closed the clinic (first and last day, inclusive, in your timezone).

Not included, by design (only the minimum needed):
- Patient names, phone numbers and emails, and raw EHR patient ids. Look patients up in your EHR by order number.
- Test results: Clinic Notify never receives them.

If a patient's data was deleted (by your staff, or automatically after 90 days without activity),
their orders remain with patient_deleted = true.
`;

export const buildClinicExport = async (clinicId: string, exportedAt = new Date()) => {
  const clinic = await db<ClinicRow>('clinics').where({ id: clinicId }).first() as ClinicRow;

  const [orders, notifications, calls, staff, audit, closures] = await Promise.all([
    db('tests_ordered as t').join('patients as p', 'p.id', 't.patient_id').where('t.clinic_id', clinicId)
      .orderBy('t.ordered_at').orderBy('t.id')
      .select('t.ehr_order_id', 't.source', 't.test_type', 't.ordered_at', 't.turnaround_hours', 't.expected_ready_at', 't.status',
        't.resulted_at', 't.patient_id', 'p.deleted_at as patient_deleted_at'),
    db('notifications as n').join('tests_ordered as t', 't.id', 'n.test_id').where('n.clinic_id', clinicId)
      .orderBy('n.created_at').orderBy('n.id')
      .select('t.ehr_order_id', 'n.status', 'n.channels', 'n.attempts', 'n.scheduled_for', 'n.sent_at', 'n.delivered_at',
        'n.callback_window_start', 'n.callback_window_end', 'n.last_error', 'n.created_at'),
    db('call_logs as c').join('tests_ordered as t', 't.id', 'c.test_id').where('c.clinic_id', clinicId)
      .orderBy('c.call_time').orderBy('c.id')
      .select('t.ehr_order_id', 'c.call_time', 'c.outcome', 'c.created_at'),
    db('users').where({ clinic_id: clinicId }).orderBy('name').orderBy('email')
      .select('name', 'email', 'role', 'password_hash', 'deactivated_at', 'last_login_at', 'created_at'),
    db('audit_trail as a').where('a.clinic_id', clinicId)
      .joinRaw("LEFT JOIN users u ON a.actor_type = 'user' AND u.id::text = a.actor_id")
      .orderBy('a.occurred_at').orderBy('a.id')
      .select('a.occurred_at', 'a.actor_type', 'a.actor_id', 'u.name as actor_name', 'a.action', 'a.resource', 'a.resource_id',
        'a.ip_address', 'a.old_value', 'a.new_value'),
    // Dates as text: a date column read as a JS Date would shift by the server's UTC offset
    db('clinic_closures').where({ clinic_id: clinicId }).orderBy('start_date')
      .select(db.raw("to_char(start_date, 'YYYY-MM-DD') AS first_day"), db.raw("to_char(end_date, 'YYYY-MM-DD') AS last_day"), 'created_at'),
  ]);
  const hours = callbackHoursOf(clinic);
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const files = [
    { name: 'README.txt', data: README(clinic.name, exportedAt, clinic.timezone) },
    {
      name: 'orders.csv',
      data: toCsv(
        ['order_number', 'source', 'test_type', 'ordered_at', 'turnaround_hours', 'expected_ready_at', 'status', 'resulted_at', 'patient_ref', 'patient_deleted'],
        orders.map((o) => [o.ehr_order_id, o.source, o.test_type, o.ordered_at, o.turnaround_hours, o.expected_ready_at, o.status, o.resulted_at,
          o.patient_id, !!o.patient_deleted_at]),
      ),
    },
    {
      name: 'notifications.csv',
      data: toCsv(
        ['order_number', 'status', 'channels', 'attempts', 'scheduled_for', 'sent_at', 'delivered_at', 'callback_window_start',
          'callback_window_end', 'last_error', 'created_at'],
        notifications.map((n) => [n.ehr_order_id, n.status, n.channels.join(' '), n.attempts, n.scheduled_for, n.sent_at, n.delivered_at,
          n.callback_window_start, n.callback_window_end, n.last_error, n.created_at]),
      ),
    },
    {
      name: 'calls.csv',
      data: toCsv(['order_number', 'call_time', 'outcome', 'logged_at'], calls.map((c) => [c.ehr_order_id, c.call_time, c.outcome, c.created_at])),
    },
    {
      name: 'staff.csv',
      data: toCsv(['name', 'email', 'role', 'status', 'last_login_at', 'created_at'],
        staff.map((u) => [u.name, u.email, u.role, userStatus(u), u.last_login_at, u.created_at])),
    },
    {
      name: 'audit_log.csv',
      data: toCsv(['occurred_at', 'actor_type', 'actor', 'action', 'record_type', 'record_id', 'ip_address', 'before', 'after'],
        audit.map((a) => [a.occurred_at, a.actor_type, a.actor_name ?? a.actor_id, a.action, a.resource, a.resource_id, a.ip_address,
          a.old_value, a.new_value])),
    },
    {
      name: 'clinic_settings.csv',
      data: toCsv(['setting', 'value'], [
        ['name', clinic.name],
        ['contact_email', clinic.email],
        ['phone', clinic.phone],
        ['reply_to_email', clinic.reply_to_email],
        ['timezone', clinic.timezone],
        ['province', clinic.province],
        ['message_language', clinic.language],
        ['callback_days', hours.workDays.map((d) => DAYS[d]).join(' ')],
        ['callback_from', `${String(hours.openHour).padStart(2, '0')}:00`],
        ['callback_until', `${String(hours.closeHour).padStart(2, '0')}:00`],
        ['ehr_system', clinic.ehr_system],
        ['created_at', clinic.created_at],
      ]),
    },
    {
      name: 'closed_days.csv',
      data: toCsv(['first_day', 'last_day', 'added_at'], closures.map((c) => [c.first_day, c.last_day, c.created_at])),
    },
  ];

  return {
    zip: createZip(files, exportedAt),
    counts: { orders: orders.length, notifications: notifications.length, calls: calls.length, staff: staff.length, audit: audit.length, closures: closures.length },
  };
};
