import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/tulsi_test';
process.env.JWT_SECRET = 'test_jwt_secret_tulsi_spare_v2';

const { validateEditWindow, getWarehouseDateString } = require('../src/modules/attendance/attendance.service');
const { getWarehouseBoundaries, syncScanEvents, getEmployeeSummary } = require('../src/modules/scans/scan.service');
const ScanEvent = require('../src/models/ScanEvent.model');
const ActivityLog = require('../src/models/ActivityLog.model');

describe('Attendance 7-Day Edit Window & Scan Analytics Rules', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('allows recording personal attendance on same day and up to 7 days after, rejecting 8+ days or future dates', () => {
    const fakeNow = new Date('2026-11-28T06:00:00.000Z'); // 2026-11-28 11:30 IST
    expect(getWarehouseDateString(fakeNow)).toBe('2026-11-28');

    expect(() => validateEditWindow('2026-11-28', fakeNow)).not.toThrow();
    expect(() => validateEditWindow('2026-11-21', fakeNow)).not.toThrow();
    expect(() => validateEditWindow('2026-11-20', fakeNow)).toThrowError(/7 days after/);
    expect(() => validateEditWindow('2026-11-29', fakeNow)).toThrowError(/future dates/i);
  });

  it('computes warehouse IST day & month start boundaries accurately', () => {
    const lateUtc = new Date('2026-11-28T20:00:00.000Z'); // Nov 29 01:30 IST
    const { startOfDayUtc, startOfMonthUtc } = getWarehouseBoundaries(lateUtc);

    expect(startOfDayUtc.toISOString()).toBe('2026-11-28T18:30:00.000Z');
    expect(startOfMonthUtc.toISOString()).toBe('2026-10-31T18:30:00.000Z');

    // Roll over to Dec 1 00:05 IST == Nov 30 18:35 UTC
    const dec1IstUtc = new Date('2026-11-30T18:35:00.000Z');
    const decBounds = getWarehouseBoundaries(dec1IstUtc);
    expect(decBounds.startOfDayUtc.toISOString()).toBe('2026-11-30T18:30:00.000Z');
    expect(decBounds.startOfMonthUtc.toISOString()).toBe('2026-11-30T18:30:00.000Z');
  });

  it('syncs scan events idempotently using bulkWrite $setOnInsert without double counting', async () => {
    const bulkSpy = vi.spyOn(ScanEvent, 'bulkWrite').mockResolvedValue({ upsertedCount: 1 });
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    const user = { _id: new mongoose.Types.ObjectId(), employee_id: 'TS1024' };
    const result = await syncScanEvents(
      [
        {
          idempotency_key: 'evt_1',
          barcode_value: '890123456001',
          part_no: '06439-mak-003',
          lookup_source: 'local',
          result_status: 'found',
        },
        {
          idempotency_key: 'evt_duplicate',
          barcode_value: '890123456001',
          part_no: '06439-mak-003',
          lookup_source: 'local',
          result_status: 'found',
        },
      ],
      user
    );

    expect(bulkSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ inserted: 1, duplicates: 1, total: 2 });
  });

  it('filters today_scans strictly by IST startOfDayUtc while keeping total_scans unfiltered', async () => {
    const userId = new mongoose.Types.ObjectId();
    const queries = [];
    vi.spyOn(ScanEvent, 'countDocuments').mockImplementation((filter) => {
      queries.push(filter);
      if (!filter.scanned_at) return Promise.resolve(15); // total_scans
      return Promise.resolve(3); // today_scans / monthly_scans
    });
    vi.spyOn(ScanEvent, 'distinct').mockResolvedValue(['P1', 'P2']);
    vi.spyOn(ScanEvent, 'find').mockReturnValue({
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    });

    const summary = await getEmployeeSummary(userId);
    expect(summary.total_scans).toBe(15);
    expect(summary.today_scans).toBe(3);

    const { startOfDayUtc, startOfMonthUtc } = getWarehouseBoundaries();
    expect(queries[0]).toEqual({ employee_id: userId, result_status: { $in: ['found', 'offline_match'] } });
    expect(queries[1].scanned_at.$gte.getTime()).toBe(startOfDayUtc.getTime());
    expect(queries[2].scanned_at.$gte.getTime()).toBe(startOfMonthUtc.getTime());
  });
});
