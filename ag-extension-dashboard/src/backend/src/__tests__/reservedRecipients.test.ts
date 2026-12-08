/**
 * Test and demo people carry well-formed numbers a stranger may own: no SMS, WhatsApp
 * message or call may reach them, whichever feature sends it.
 */
const mockQuery = jest.fn();
jest.mock('@/services/databaseService', () => ({ query: (...args: unknown[]) => mockQuery(...args) }));
jest.mock('@/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const mockPost = jest.fn();
jest.mock('axios', () => ({ __esModule: true, default: { post: (...args: unknown[]) => mockPost(...args), get: jest.fn() } }));

import { isReservedRecipient, resetReservedRecipients } from '@/services/notify/reservedRecipients';
import { REAL_WORLD_REGIONS, REAL_WORLD_TENANT_ID } from '@/seed/realWorldSeed';

const FIXTURE_FARMER_PHONE = REAL_WORLD_REGIONS[0].farmers[0].phone;
const FIXTURE_OFFICER_PHONE = REAL_WORLD_REGIONS[1].officer.phone;
const REAL_FARMER = '+254722555111';
const DEMO_FARMER = '+254712345601';
const FARMER_ID = '11111111-1111-4111-8111-111111111111';

const reservedListQuery = (sql: string) => /WITH reserved_accounts/.test(sql);
const farmerQuery = (sql: string) => /FROM farmers f WHERE f.id = \$1/.test(sql);

function database({ reserved = [] as string[], farmerReserved = false, fail = false } = {}) {
  mockQuery.mockImplementation(async (sql: string) => {
    if (fail) throw new Error('database unavailable');
    if (reservedListQuery(sql)) return { rows: reserved.map(phone => ({ phone })) };
    if (farmerQuery(sql)) return { rows: [{ reserved: farmerReserved }] };
    return { rows: [], rowCount: 1 };
  });
}

beforeEach(() => {
  mockQuery.mockReset();
  mockPost.mockReset();
  resetReservedRecipients();
});

describe('isReservedRecipient', () => {
  it('refuses every seeded fixture number, in any format, without asking the database', async () => {
    database();
    expect(await isReservedRecipient(FIXTURE_FARMER_PHONE)).toBe(true);
    expect(await isReservedRecipient(FIXTURE_OFFICER_PHONE.replace('+', '00'))).toBe(true);
    expect(mockQuery).not.toHaveBeenCalled();
  });

  it('refuses any number in the test and demo blocks, such as one a user story just created', async () => {
    database();
    expect(await isReservedRecipient('+254711000555')).toBe(true);
    expect(await isReservedRecipient('+265991000987')).toBe(true);
    expect(await isReservedRecipient('+254712345699')).toBe(true);
    expect(mockQuery).not.toHaveBeenCalled();
    // As dialled locally, too (a call or notification may be given a local number).
    expect(await isReservedRecipient('0711000555')).toBe(true);
    expect(await isReservedRecipient('0991000400')).toBe(true);
    expect(mockQuery).not.toHaveBeenCalled();
    expect(await isReservedRecipient('+254711001555')).toBe(false);
    // Only a whole number in a block: a longer string that merely starts like one is not.
    expect(await isReservedRecipient('+2547110005551')).toBe(false);
    expect(await isReservedRecipient('+254712345700')).toBe(false);
  });

  it('refuses a number held by a test or demo person in the database, and lets a real farmer through', async () => {
    database({ reserved: [DEMO_FARMER] });
    expect(await isReservedRecipient('254 712 345 601')).toBe(true);
    expect(await isReservedRecipient(REAL_FARMER)).toBe(false);
    const listCall = mockQuery.mock.calls.find(([sql]) => reservedListQuery(sql));
    expect(listCall?.[1]).toEqual([REAL_WORLD_TENANT_ID, '%@real.agriext.test']);
  });

  it('loads the list once a minute, not once a message', async () => {
    database();
    await isReservedRecipient(REAL_FARMER);
    await isReservedRecipient('+254722555112');
    await isReservedRecipient('+254722555113');
    expect(mockQuery.mock.calls.filter(([sql]) => reservedListQuery(sql))).toHaveLength(1);
  });

  it('refuses a farmer registered after the list was loaded, by the farmer id', async () => {
    database({ farmerReserved: true });
    expect(await isReservedRecipient(REAL_FARMER, FARMER_ID)).toBe(true);
    database({ farmerReserved: false });
    expect(await isReservedRecipient(REAL_FARMER, FARMER_ID)).toBe(false);
  });

  it('refuses to send when the check cannot run', async () => {
    database({ fail: true });
    expect(await isReservedRecipient(REAL_FARMER)).toBe(true);
  });

  it('keeps using the last list when a refresh fails', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      database({ reserved: [DEMO_FARMER] });
      expect(await isReservedRecipient(REAL_FARMER)).toBe(false);
      now.mockReturnValue(1_000_000 + 61_000);
      database({ fail: true });
      expect(await isReservedRecipient(REAL_FARMER)).toBe(false);
      expect(await isReservedRecipient(DEMO_FARMER)).toBe(true);
    } finally {
      now.mockRestore();
    }
  });
});

describe('every send point checks it', () => {
  const env = { ...process.env };
  beforeEach(() => {
    process.env.AFRICASTALKING_API_KEY = 'test-key';
    process.env.AFRICASTALKING_USERNAME = 'sandbox';
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'token';
    process.env.TWILIO_PHONE_NUMBER = '+15005550006';
    process.env.TWILIO_WHATSAPP_NUMBER = '+15005550006';
  });
  afterEach(() => {
    process.env = { ...env };
    jest.resetModules();
  });

  it('SMS: a demo number is recorded as not sent and never reaches the provider; a real farmer is texted', async () => {
    database({ reserved: [DEMO_FARMER] });
    mockPost.mockResolvedValue({ data: { SMSMessageData: { Recipients: [{ status: 'Success', statusCode: 101 }] } }, status: 201 });
    const { smsService } = await import('@/services/smsService');

    expect(await smsService.deliver({ to: DEMO_FARMER, message: 'Rain expected' })).toBe('suppressed');
    expect(await smsService.sendSMS({ to: FIXTURE_FARMER_PHONE, message: 'Rain expected' })).toBe(false);
    expect(mockPost).not.toHaveBeenCalled();
    const history = mockQuery.mock.calls.filter(([sql]) => /INSERT INTO sms_history/.test(sql));
    expect(history.map(([, params]) => params[4])).toEqual(['suppressed', 'suppressed']);

    await smsService.deliver({ to: REAL_FARMER, message: 'Rain expected' });
    expect(mockPost).toHaveBeenCalledTimes(1);
  });

  it('a bulk send counts test and demo numbers as not sent, not as failures', async () => {
    database();
    mockPost.mockResolvedValue({ data: { SMSMessageData: { Recipients: [{ status: 'Success', statusCode: 101 }] } }, status: 201 });
    const { smsService } = await import('@/services/smsService');
    const result = await smsService.sendBulkSMS({ recipients: [FIXTURE_FARMER_PHONE, REAL_FARMER], message: 'Rain expected' });
    expect(result).toMatchObject({ sent: 1, failed: 0, suppressed: 1 });
  });

  it('WhatsApp: a fixture farmer is not messaged; a real farmer is', async () => {
    database();
    mockPost.mockResolvedValue({ data: { status: 'queued', sid: 'SM1' } });
    const { whatsappService } = await import('@/services/whatsappService');

    // A local number is checked as it is dialled.
    const result = await whatsappService.sendMessage({ to: FIXTURE_FARMER_PHONE, message: 'Your officer replied' });
    expect(await whatsappService.sendMessage({ to: 'whatsapp:' + FIXTURE_FARMER_PHONE, message: 'x' })).toMatchObject({ status: 'suppressed' });
    expect(result).toMatchObject({ success: false, status: 'suppressed' });
    expect(mockPost).not.toHaveBeenCalled();

    await whatsappService.sendMessage({ to: REAL_FARMER, message: 'Your officer replied' });
    expect(mockPost).toHaveBeenCalledTimes(1);
  });
});

describe('the other two ways out: officer notifications and phone calls', () => {
  const env = { ...process.env };
  const mockFetch = jest.fn();
  beforeEach(() => {
    process.env.TWILIO_ACCOUNT_SID = 'ACtest';
    process.env.TWILIO_AUTH_TOKEN = 'token';
    process.env.TWILIO_PHONE_NUMBER = '+15005550006';
    mockFetch.mockReset().mockResolvedValue({ ok: true, json: async () => ({ sid: 'CA1', status: 'queued' }) });
    global.fetch = mockFetch as unknown as typeof fetch;
  });
  afterEach(() => {
    process.env = { ...env };
    jest.resetModules();
  });

  it('an SMS notification to a fixture officer never reaches the provider; one to a real person does', async () => {
    database();
    jest.doMock('@/services/notificationPreferences', () => ({ loadNotificationPreferences: async () => ({}), channelAllowed: () => true }));
    const { notificationService } = await import('@/services/notificationService');
    const payload = { userId: 'u1', type: 'alert', title: 'Visit due', message: 'Mary Njeri', channel: 'sms' } as const;

    expect(await notificationService.send({ ...payload, metadata: { phone: FIXTURE_OFFICER_PHONE } } as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(await notificationService.send({ ...payload, metadata: { phone: REAL_FARMER } } as never)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('a call to a fixture farmer is refused before the provider is reached', async () => {
    database();
    jest.doMock('@/middleware/authorize', () => ({
      authorize: () => (req: { user?: unknown }, _res: unknown, next: () => void) => { req.user = { userId: 'o1', role: 'extension_officer' }; next(); },
    }));
    jest.doMock('@/services/messageAccessService', () => ({ checkMessageAccess: async () => undefined }));
    const express = (await import('express')).default;
    const request = (await import('supertest')).default;
    const { default: callRouter } = await import('@/routes/call');
    const app = express().use(express.json()).use('/call', callRouter);

    const refused = await request(app).post('/call/pstn').send({ to: FIXTURE_FARMER_PHONE, message: 'Rain tomorrow' });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('RESERVED_RECIPIENT');
    expect(mockFetch).not.toHaveBeenCalled();

    const placed = await request(app).post('/call/pstn').send({ to: REAL_FARMER, message: 'Rain tomorrow' });
    expect(placed.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
