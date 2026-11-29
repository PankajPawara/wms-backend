const ScanEvent = require('../../models/ScanEvent.model');
const ActivityLog = require('../../models/ActivityLog.model');
const User = require('../../models/User.model');
const AppError = require('../../utils/error.util');
const { escapeRegex } = require('../../middleware/sanitize.middleware');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const ACCEPTED_STATUSES = ['found', 'offline_match'];

/** Returns UTC Date boundaries corresponding to current warehouse day & month in IST (+05:30). */
const getWarehouseBoundaries = (now = new Date()) => {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const year = istNow.getUTCFullYear();
  const month = istNow.getUTCMonth();
  const day = istNow.getUTCDate();

  const startOfDayUtc = new Date(Date.UTC(year, month, day, 0, 0, 0, 0) - IST_OFFSET_MS);
  const startOfMonthUtc = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0) - IST_OFFSET_MS);
  const sevenDaysAgoUtc = new Date(startOfDayUtc.getTime() - 6 * 24 * 60 * 60 * 1000);
  return { startOfDayUtc, startOfMonthUtc, sevenDaysAgoUtc };
};

const syncScanEvents = async (events, user) => {
  if (!Array.isArray(events) || events.length === 0) {
    return { inserted: 0, duplicates: 0, total: 0 };
  }
  if (events.length > 500) {
    throw new AppError('Batch size cannot exceed 500 scan events', 400, 'VALIDATION_ERROR');
  }

  const bulkOps = [];
  for (const ev of events) {
    const idempKey = String(ev.idempotency_key || '').trim();
    const barcodeValue = String(ev.barcode_value || '').trim();
    if (!idempKey || !barcodeValue) continue;

    const lookupSource = ['local', 'server', 'manual'].includes(ev.lookup_source) ? ev.lookup_source : 'local';
    const resultStatus = ['found', 'not_found', 'offline_match', 'error'].includes(ev.result_status)
      ? ev.result_status
      : 'found';

    bulkOps.push({
      updateOne: {
        filter: { idempotency_key: idempKey },
        update: {
          $setOnInsert: {
            idempotency_key: idempKey,
            employee_id: user._id,
            employee_code: user.employee_id,
            part_no: ev.part_no ? String(ev.part_no).trim().toUpperCase() : null,
            barcode_value: barcodeValue,
            scanned_at: ev.scanned_at ? new Date(ev.scanned_at) : new Date(),
            lookup_source: lookupSource,
            result_status: resultStatus,
            device_id: String(ev.device_id || '').trim().slice(0, 80),
            inventory_version: String(ev.inventory_version || 'v0').trim().slice(0, 32),
          },
        },
        upsert: true,
      },
    });
  }

  if (bulkOps.length === 0) {
    return { inserted: 0, duplicates: 0, total: 0 };
  }

  const result = await ScanEvent.bulkWrite(bulkOps, { ordered: false });
  const inserted = result.upsertedCount || 0;
  const duplicates = bulkOps.length - inserted;

  if (inserted > 0) {
    await ActivityLog.create({
      user_id: user._id,
      event_type: 'SCAN_SYNCED',
      description: `Synced ${inserted} scan events (${user.employee_id})`,
      metadata: { inserted, duplicates },
    }).catch(() => {});
  }

  return { inserted, duplicates, total: bulkOps.length };
};

const getEmployeeSummary = async (userId) => {
  const { startOfDayUtc, startOfMonthUtc } = getWarehouseBoundaries();
  const baseAccepted = { employee_id: userId, result_status: { $in: ACCEPTED_STATUSES } };

  const [totalScans, todayScans, monthlyScans, uniquePartsMonthly, recentScans] = await Promise.all([
    ScanEvent.countDocuments(baseAccepted),
    ScanEvent.countDocuments({ ...baseAccepted, scanned_at: { $gte: startOfDayUtc } }),
    ScanEvent.countDocuments({ ...baseAccepted, scanned_at: { $gte: startOfMonthUtc } }),
    ScanEvent.distinct('part_no', {
      ...baseAccepted,
      scanned_at: { $gte: startOfMonthUtc },
      part_no: { $nin: [null, ''] },
    }),
    ScanEvent.find({ employee_id: userId }).sort({ scanned_at: -1 }).limit(15).lean(),
  ]);

  return {
    total_scans: totalScans,
    today_scans: todayScans,
    monthly_scans: monthlyScans,
    unique_parts: uniquePartsMonthly.length,
    unique_parts_period: 'current_month',
    recent_scans: recentScans,
  };
};

const getAdminReport = async ({ startDate, endDate, employeeCode, partNo, page = 1, limit = 50 }) => {
  const { startOfDayUtc, startOfMonthUtc, sevenDaysAgoUtc } = getWarehouseBoundaries();
  const acceptedMatch = { result_status: { $in: ACCEPTED_STATUSES } };

  const filterMatch = { ...acceptedMatch };
  if (startDate || endDate) {
    filterMatch.scanned_at = {};
    if (startDate) {
      const sd = new Date(startDate);
      if (!Number.isNaN(sd.getTime())) filterMatch.scanned_at.$gte = sd;
    }
    if (endDate) {
      const ed = new Date(endDate);
      if (!Number.isNaN(ed.getTime())) filterMatch.scanned_at.$lte = ed;
    }
    if (Object.keys(filterMatch.scanned_at).length === 0) delete filterMatch.scanned_at;
  }
  if (employeeCode) {
    filterMatch.employee_code = { $regex: escapeRegex(String(employeeCode).trim()), $options: 'i' };
  }
  if (partNo) {
    filterMatch.part_no = { $regex: escapeRegex(String(partNo).trim()), $options: 'i' };
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (safePage - 1) * safeLimit;

  const [
    totalScans,
    todayScans,
    monthlyScans,
    uniquePartsMonthly,
    notFoundCount,
    dailyTrendRaw,
    byEmployee,
    byPart,
    events,
    filteredTotal,
  ] = await Promise.all([
    ScanEvent.countDocuments(acceptedMatch),
    ScanEvent.countDocuments({ ...acceptedMatch, scanned_at: { $gte: startOfDayUtc } }),
    ScanEvent.countDocuments({ ...acceptedMatch, scanned_at: { $gte: startOfMonthUtc } }),
    ScanEvent.distinct('part_no', { ...acceptedMatch, scanned_at: { $gte: startOfMonthUtc }, part_no: { $nin: [null, ''] } }),
    ScanEvent.countDocuments({ result_status: 'not_found', scanned_at: { $gte: startOfMonthUtc } }),
    ScanEvent.aggregate([
      { $match: { ...acceptedMatch, scanned_at: { $gte: sevenDaysAgoUtc } } },
      {
        $group: {
          _id: {
            $dateToString: { format: '%Y-%m-%d', date: '$scanned_at', timezone: '+05:30' },
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    ScanEvent.aggregate([
      { $match: filterMatch },
      {
        $group: {
          _id: '$employee_code',
          scans: { $sum: 1 },
          last_scanned_at: { $max: '$scanned_at' },
        },
      },
      { $sort: { scans: -1 } },
      { $limit: 20 },
    ]),
    ScanEvent.aggregate([
      { $match: { ...filterMatch, part_no: { $nin: [null, ''] } } },
      {
        $group: {
          _id: '$part_no',
          scans: { $sum: 1 },
          last_scanned_at: { $max: '$scanned_at' },
        },
      },
      { $sort: { scans: -1 } },
      { $limit: 20 },
    ]),
    ScanEvent.find(filterMatch).sort({ scanned_at: -1 }).skip(skip).limit(safeLimit).lean(),
    ScanEvent.countDocuments(filterMatch),
  ]);

  const employeeCodes = byEmployee.map((e) => e._id).filter(Boolean);
  const users = employeeCodes.length
    ? await User.find({ employee_id: { $in: employeeCodes } }).select('employee_id name').lean()
    : [];
  const nameByCode = new Map(users.map((u) => [u.employee_id, u.name]));

  return {
    kpis: {
      total_scans: totalScans,
      today_scans: todayScans,
      monthly_scans: monthlyScans,
      unique_parts_month: uniquePartsMonthly.length,
      not_found_month: notFoundCount,
    },
    daily_trend: dailyTrendRaw.map((d) => ({ date: d._id, scans: d.count })),
    scans_by_employee: byEmployee.map((e) => ({
      employee_id: e._id,
      employee_name: nameByCode.get(e._id) || e._id,
      scans: e.scans,
      last_scanned_at: e.last_scanned_at,
    })),
    scans_by_part: byPart.map((p) => ({ part_no: p._id, scans: p.scans, last_scanned_at: p.last_scanned_at })),
    events,
    pagination: { total: filteredTotal, page: safePage, limit: safeLimit },
  };
};

module.exports = {
  syncScanEvents,
  getEmployeeSummary,
  getAdminReport,
  getWarehouseBoundaries,
};
