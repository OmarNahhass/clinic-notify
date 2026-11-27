import zlib from 'zlib';
import { db } from '../src/services/database';
import adminRoutes from '../src/routes/admin';
import { encryptOptional } from '../src/services/crypto';
import { toCsv } from '../src/services/csv';
import { createZip, crc32 } from '../src/services/zip';
import { authHeader, createClinic, createPatientWithNotification, createUser, resetDb, serve } from './helpers';

// Reads a ZIP the way any unzip tool does: from the central directory, verifying each file's CRC
const readZip = (zip: Buffer): Record<string, string> => {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(end).toBeGreaterThan(-1);
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    expect(zip.readUInt32LE(p)).toBe(0x02014b50);
    const method = zip.readUInt16LE(p + 10);
    const crc = zip.readUInt32LE(p + 16);
    const compressedSize = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLength = zip.readUInt16LE(p + 28);
    const extraLength = zip.readUInt16LE(p + 30);
    const commentLength = zip.readUInt16LE(p + 32);
    const localOffset = zip.readUInt32LE(p + 42);
    const name = zip.subarray(p + 46, p + 46 + nameLength).toString('utf8');

    expect(zip.readUInt32LE(localOffset)).toBe(0x04034b50);
    const dataStart = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const raw = zlib.inflateRawSync(zip.subarray(dataStart, dataStart + compressedSize));
    expect(method).toBe(8);
    expect(raw.length).toBe(size);
    expect(crc32(raw)).toBe(crc);
    files[name] = raw.toString('utf8');
    p += 46 + nameLength + extraLength + commentLength;
  }
  return files;
};

// CSV text -> rows of cells (enough for these tests: handles quotes, commas and newlines in cells)
const parseCsv = (text: string): string[][] => {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^﻿/, '');
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { rows[rows.length - 1].push(cell); cell = ''; } else if (ch === '\r' && body[i + 1] === '\n') {
      rows[rows.length - 1].push(cell); cell = ''; rows.push([]); i++;
    } else cell += ch;
  }
  rows.pop(); // after the final CRLF
  return rows;
};
const records = (csv: string) => {
  const [header, ...rows] = parseCsv(csv);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i]])));
};

describe('helpers', () => {
  it('writes CSV that survives commas, quotes, newlines and accents, and defuses spreadsheet formulas', () => {
    const csv = toCsv(['a', 'b'], [['Smith, "Jo"\nline 2', 'Zoë'], ['=HYPERLINK("http://evil")', '-2+3'], [null, new Date('2026-01-02T03:04:05Z')]]);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(parseCsv(csv)).toEqual([
      ['a', 'b'], ['Smith, "Jo"\nline 2', 'Zoë'], ["'=HYPERLINK(\"http://evil\")", "'-2+3"], ['', '2026-01-02T03:04:05.000Z'],
    ]);
  });

  it('writes a valid ZIP with UTF-8 names', () => {
    const zip = createZip([{ name: 'a.txt', data: 'hello' }, { name: 'ü/b.csv', data: Buffer.from('x'.repeat(10_000)) }]);
    expect(readZip(zip)).toEqual({ 'a.txt': 'hello', 'ü/b.csv': 'x'.repeat(10_000) });
    expect(zip.length).toBeLessThan(500); // actually compressed
  });
});

describe('GET /api/v1/admin/export', () => {
  let api: ReturnType<typeof serve>;
  let clinicId: string;

  beforeAll(() => {
    api = serve('/api/v1/admin', adminRoutes);
  });
  beforeEach(async () => {
    await resetDb();
    clinicId = (await createClinic({ name: 'Maple Clinic' }, { name: 'Dana Admin' })).id;
  });
  afterAll(async () => {
    await api.close();
    await db.destroy();
  });

  const download = async (headers: Record<string, string> = authHeader(clinicId)) => {
    const res = await fetch(`${api.base}/export`, { headers });
    return { res, body: Buffer.from(await res.arrayBuffer()) };
  };

  it('downloads every file, with this clinic\'s data and nothing that identifies a patient', async () => {
    const { testId } = await createPatientWithNotification(clinicId, {
      patient: { name_encrypted: encryptOptional('Jane Doe'), email_encrypted: encryptOptional('jane@example.com') },
      test: { ehr_order_id: 'ORD-77', test_type: 'Lipid Panel' },
      notification: { status: 'delivered', channels: '{sms,email}' },
    });
    await db('call_logs').insert({ clinic_id: clinicId, test_id: testId, call_time: new Date('2026-10-20T15:00:00Z'), outcome: 'reached' });
    await createUser(clinicId, { name: 'Sam Nurse', email: 'sam@example.com' });
    const other = await createClinic();
    await createPatientWithNotification(other.id, { test: { ehr_order_id: 'OTHER-1' } });

    const { res, body } = await download();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="clinic-notify-export-\d{4}-\d{2}-\d{2}\.zip"$/);
    expect(res.headers.get('cache-control')).toBe('no-store');

    const files = readZip(body);
    expect(Object.keys(files).sort()).toEqual(['README.txt', 'audit_log.csv', 'calls.csv', 'clinic_settings.csv', 'closed_days.csv', 'notifications.csv', 'orders.csv', 'staff.csv']);
    expect(files['README.txt']).toContain('Maple Clinic');

    expect(records(files['orders.csv'])).toEqual([expect.objectContaining({ order_number: 'ORD-77', source: 'ehr', test_type: 'Lipid Panel', status: 'ordered', patient_deleted: 'false' })]);
    expect(records(files['notifications.csv'])).toEqual([expect.objectContaining({ order_number: 'ORD-77', status: 'delivered', channels: 'sms email' })]);
    expect(records(files['calls.csv'])).toEqual([{ order_number: 'ORD-77', call_time: '2026-10-20T15:00:00.000Z', outcome: 'reached', logged_at: expect.any(String) }]);
    expect(records(files['staff.csv']).map((u) => [u.name, u.role, u.status])).toEqual([['Dana Admin', 'admin', 'active'], ['Sam Nurse', 'staff', 'active']]);

    const everything = Object.values(files).join('\n');
    expect(everything).not.toMatch(/Jane|Doe|jane@|0142|test-hash/); // no contact info, no EHR patient id hash
    expect(everything).not.toContain('OTHER-1'); // nothing from another clinic
  });

  it('includes the clinic\'s settings and every closure, past ones too, with dates exactly as entered', async () => {
    await db('clinics').where({ id: clinicId }).update({
      phone: '+14165550100', province: 'QC', language: 'fr', callback_open_hour: 8, callback_close_hour: 12, callback_days: [1, 3, 6],
    });
    await db('clinic_closures').insert([
      { clinic_id: clinicId, start_date: '2030-04-01', end_date: '2030-04-05' },
      { clinic_id: clinicId, start_date: '2020-12-24', end_date: '2020-12-24' }, // long over: still part of the record
    ]);
    const other = await createClinic();
    await db('clinic_closures').insert({ clinic_id: other.id, start_date: '2030-07-01', end_date: '2030-07-02' });

    const files = readZip((await download()).body);
    const settings = Object.fromEntries(records(files['clinic_settings.csv']).map((r) => [r.setting, r.value]));
    expect(settings).toMatchObject({
      // The leading ' keeps spreadsheets from reading "+1416..." as a formula; Excel and Sheets don't show it
      name: 'Maple Clinic', phone: "'+14165550100", province: 'QC', message_language: 'fr',
      callback_days: 'Mon Wed Sat', callback_from: '08:00', callback_until: '12:00',
    });
    expect(records(files['closed_days.csv']).map((c) => [c.first_day, c.last_day])).toEqual([
      ['2020-12-24', '2020-12-24'], ['2030-04-01', '2030-04-05'], // and not the other clinic's
    ]);
  });

  it('exports the audit trail with people named, and records the export itself', async () => {
    const staff = await createUser(clinicId, { name: 'Sam Nurse' });
    await db('audit_trail').insert({ actor_type: 'user', actor_id: staff.id, clinic_id: clinicId, action: 'read', resource: 'notification', ip_address: '10.0.0.5' });

    const files = readZip((await download()).body);
    expect(records(files['audit_log.csv'])).toContainEqual(expect.objectContaining({ actor_type: 'user', actor: 'Sam Nurse', action: 'read', ip_address: '10.0.0.5' }));

    const audit = await db('audit_trail').where({ clinic_id: clinicId, action: 'export' }).first();
    expect(audit).toMatchObject({ actor_type: 'user', resource: 'clinic', new_value: { files: { orders: 0, staff: 2 } } });
  });

  it('marks orders of deleted patients', async () => {
    const { patientId } = await createPatientWithNotification(clinicId);
    await db('patients').where({ id: patientId }).update({ deleted_at: new Date(), phone_encrypted: null });
    const files = readZip((await download()).body);
    expect(records(files['orders.csv'])[0].patient_deleted).toBe('true');
  });

  it('is for admins only', async () => {
    const staff = await createUser(clinicId);
    expect((await download(authHeader(staff.id))).res.status).toBe(403);
    expect((await download({ 'x-api-key': 'cn_live_whatever' })).res.status).toBe(401);
    expect((await download({})).res.status).toBe(401);
  });
});
