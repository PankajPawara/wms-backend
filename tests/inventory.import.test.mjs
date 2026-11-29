import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const fs = require('fs');
const os = require('os');
const path = require('path');
const XLSX = require('xlsx');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/tulsi_test';
process.env.JWT_SECRET = 'test_jwt_secret_tulsi_spare_v2';

const Inventory = require('../src/models/Inventory.model');
const InventoryVersion = require('../src/models/InventoryVersion.model');
const InventoryImport = require('../src/models/InventoryImport.model');
const InventoryStaging = require('../src/models/InventoryStaging.model');
const ActivityLog = require('../src/models/ActivityLog.model');
const Notification = require('../src/models/Notification.model');
const fcmService = require('../src/modules/notifications/fcm.service');
const inventoryService = require('../src/modules/inventory/inventory.service');

const {
  parseInventoryExcelWithReport,
  normalizeLocation,
  sanitizeDisplayFilename,
} = require('../src/utils/excel.util');

const tempFiles = [];

const writeTempWorkbook = (rows, ext = '.xlsx') => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(rows);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const filePath = path.join(os.tmpdir(), `tulsi_test_${Date.now()}_${Math.random().toString(36).slice(2)}${ext}`);
  XLSX.writeFile(wb, filePath);
  tempFiles.push(filePath);
  return filePath;
};

afterEach(() => {
  while (tempFiles.length > 0) {
    const f = tempFiles.pop();
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch (_) {
      // ignore temp cleanup errors
    }
  }
});

describe('Excel Parsing, Location Normalization (NN) & Filename Sanitization', () => {
  it('normalizes LOCATION NOT DEFINED, empty string, and whitespace to NN', () => {
    expect(normalizeLocation('LOCATION NOT DEFINED')).toBe('NN');
    expect(normalizeLocation('  location not defined ')).toBe('NN');
    expect(normalizeLocation('')).toBe('NN');
    expect(normalizeLocation(null)).toBe('NN');
    expect(normalizeLocation('a-12-03')).toBe('A-12-03');
  });

  it('sanitizes filenames for safe display metadata without exposing paths', () => {
    expect(sanitizeDisplayFilename('C:\\fakepath\\TulsiSpare_v45.xlsx')).toBe('TulsiSpare_v45.xlsx');
    expect(sanitizeDisplayFilename('../../etc/passwd<script>.xlsx')).toBe('passwd_script_.xlsx');
  });

  it('parses valid Excel, normalizes missing/undefined locations to NN, and prefers defined location on duplicates', () => {
    const file = writeTempWorkbook([
      ['Part No', 'Barcode', 'Location', 'Description', 'MRP', 'Stock'],
      ['06439-MAK-003', '890123456001', 'LOCATION NOT DEFINED', 'PAD SET, FR BRAKE', '1245', '12'],
      ['06439-MAK-003', '890123456001', 'A-12-03', 'PAD SET, FR BRAKE', '1245', '12'],
      ['53205-KVE-F00ZD', '890123456002', '', 'COVER, HANDLE', '450', '5'],
    ]);

    const report = parseInventoryExcelWithReport(file);
    expect(report.errors).toHaveLength(0);
    expect(report.valid_rows).toBe(2);
    expect(report.duplicate_rows).toBe(1);

    const pad = report.products.find((p) => p.part_no === '06439-MAK-003');
    expect(pad.location).toBe('A-12-03');

    const cover = report.products.find((p) => p.part_no === '53205-KVE-F00ZD');
    expect(cover.location).toBe('NN');
  });

  it('reports validation errors without throwing partial corruption when required values are missing', () => {
    const file = writeTempWorkbook([
      ['part_no', 'barcode', 'location'],
      ['06439-MAK-003', '', 'A-12-03'],
      ['', '890123456009', 'B-01-01'],
    ]);

    const report = parseInventoryExcelWithReport(file);
    expect(report.invalid_rows).toBe(2);
    expect(report.errors).toEqual([
      'Row 2: barcode is empty',
      'Row 3: part_no is empty',
    ]);
  });

  it('rejects files missing required columns with 422', () => {
    const file = writeTempWorkbook([
      ['description', 'mrp'],
      ['PAD SET', '100'],
    ]);

    expect(() => parseInventoryExcelWithReport(file)).toThrowError(/Missing required column/);
  });
});

describe('Staging Diff, Skipped Unchanged Rows & Atomic Rollback', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('computes added/changed/unchanged/removed counts without overwriting live catalog during staging', async () => {
    const file = writeTempWorkbook([
      ['part_no', 'barcode', 'location', 'description', 'price', 'stock'],
      ['PART-SAME', '111', 'A-01-01', 'SAME ITEM', '100', '5'],
      ['PART-CHANGED', '222', 'B-02-02', 'UPDATED ITEM', '200', '9'],
      ['PART-NEW', '333', 'LOCATION NOT DEFINED', 'NEW ITEM', '50', '2'],
    ]);

    vi.spyOn(InventoryVersion, 'findOne').mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ version: 'v10' }) }),
    });
    vi.spyOn(Inventory, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { part_no: 'PART-SAME', barcode: '111', location: 'A-01-01', description: 'SAME ITEM', price: 100, stock: 5 },
          { part_no: 'PART-CHANGED', barcode: '222', location: 'B-01-01', description: 'OLD DESC', price: 150, stock: 3 },
          { part_no: 'PART-REMOVED', barcode: '444', location: 'C-01-01', description: 'OLD', price: 10, stock: 1 },
        ]),
      }),
    });
    const insertStagingSpy = vi.spyOn(InventoryStaging, 'insertMany').mockResolvedValue([]);
    const createImportSpy = vi.spyOn(InventoryImport, 'create').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});
    const bulkSpy = vi.spyOn(Inventory, 'bulkWrite').mockResolvedValue({});

    const res = await inventoryService.stageInventoryUpload(file, 'TulsiSpare_v11.xlsx', new mongoose.Types.ObjectId());

    expect(res.original_filename).toBe('TulsiSpare_v11.xlsx');
    expect(res.summary).toEqual({
      total_rows: 3,
      valid_rows: 3,
      invalid_rows: 0,
      duplicate_rows: 0,
      added: 1,
      changed: 1,
      unchanged: 1,
      removed: 1,
    });
    expect(insertStagingSpy).toHaveBeenCalledTimes(1);
    expect(createImportSpy).toHaveBeenCalledTimes(1);
    // Live inventory must NEVER be mutated during staging
    expect(bulkSpy).not.toHaveBeenCalled();
  });

  it('skips unchanged rows on confirm and suppresses notifications if commit fails mid-flight', async () => {
    const adminId = new mongoose.Types.ObjectId();
    vi.spyOn(InventoryImport, 'findOneAndUpdate').mockResolvedValue({
      import_id: 'imp_tx_fail',
      original_filename: 'BrokenUpload.xlsx',
      summary: { added: 1, changed: 0, unchanged: 1, removed: 0 },
    });
    vi.spyOn(InventoryStaging, 'find').mockReturnValue({
      lean: vi.fn().mockResolvedValue([
        { part_no: 'PART-SAME', barcode: '111', location: 'A-01-01', diff_action: 'unchanged' },
        { part_no: 'PART-NEW', barcode: '333', location: 'NN', diff_action: 'added', price: 10, stock: 1 },
      ]),
    });
    vi.spyOn(InventoryVersion, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([{ version: 'v10', _id: new mongoose.Types.ObjectId() }]) }),
    });
    vi.spyOn(Inventory, 'find').mockReturnValue({
      lean: vi.fn().mockResolvedValue([]),
    });
    vi.spyOn(InventoryVersion, 'findOne').mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue({ version: 'v10' }) }),
    });

    const fakeSession = {
      withTransaction: vi.fn(async (fn) => fn()),
      endSession: vi.fn(async () => {}),
    };
    vi.spyOn(mongoose, 'startSession').mockResolvedValue(fakeSession);

    const bulkSpy = vi.spyOn(Inventory, 'bulkWrite').mockRejectedValue(new Error('Simulated DB write failure'));
    const updateImportSpy = vi.spyOn(InventoryImport, 'updateOne').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});
    const notifSpy = vi.spyOn(Notification, 'create').mockResolvedValue({});
    const fcmSpy = vi.spyOn(fcmService, 'sendTopicNotification').mockResolvedValue({});

    await expect(
      inventoryService.confirmInventoryUpload({ importId: 'imp_tx_fail', mode: 'smart', adminId })
    ).rejects.toThrow(/Simulated DB write failure/);

    // Only the 'added' row should have been passed to bulkWrite (unchanged skipped)
    expect(bulkSpy).toHaveBeenCalledTimes(1);
    expect(bulkSpy.mock.calls[0][0]).toHaveLength(1);
    expect(bulkSpy.mock.calls[0][0][0].updateOne.filter.part_no).toBe('PART-NEW');

    // Marked failed, and zero notifications or FCM pushes dispatched on failure
    expect(updateImportSpy).toHaveBeenCalledWith(
      { import_id: 'imp_tx_fail' },
      expect.objectContaining({ $set: expect.objectContaining({ status: 'failed' }) })
    );
    expect(notifSpy).not.toHaveBeenCalled();
    expect(fcmSpy).not.toHaveBeenCalled();
  });
});
