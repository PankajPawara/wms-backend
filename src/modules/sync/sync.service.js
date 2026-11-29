const InventoryVersion = require('../../models/InventoryVersion.model');
const ActivityLog = require('../../models/ActivityLog.model');
const PartsMaster = require('../../models/PartsMaster.model');
const AppError = require('../../utils/error.util');
const { escapeRegex, buildSafeSort } = require('../../middleware/sanitize.middleware');
const { normalizeLocation } = require('../../utils/excel.util');

const getSyncStatus = async () => {
  const version = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
  return {
    server_time: new Date().toISOString(),
    inventory_version: version ? version.version : 'v0',
    original_filename: version ? (version.original_filename || version.file_name || '') : '',
    import_id: version ? (version.import_id || '') : '',
    status: 'online',
  };
};

/** Paginated searchable Parts Master lookup for mobile */
const getPartsMaster = async ({
  page = 1,
  limit = 50,
  search = '',
  searchBy = 'all',
  sortBy = 'partNo',
  sortOrder = 'asc',
} = {}) => {
  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (safePage - 1) * safeLimit;

  const query = {};
  const trimmed = String(search || '').trim();
  if (trimmed) {
    const safeSearch = escapeRegex(trimmed);
    const rx = { $regex: safeSearch, $options: 'i' };
    if (searchBy === 'location') query.location = rx;
    else if (searchBy === 'description') query.description = rx;
    else if (searchBy === 'partNo' || searchBy === 'part_no') query.partNo = rx;
    else if (searchBy === 'barcode') query.barcode = rx;
    else {
      query.$or = [
        { partNo: rx },
        { barcode: rx },
        { description: rx },
        { location: rx },
      ];
    }
  }

  const sort = buildSafeSort(sortBy, sortOrder, ['partNo', 'location', 'lastSeenAt', 'mrp'], 'partNo');
  const [docs, total] = await Promise.all([
    PartsMaster.find(query).sort(sort).skip(skip).limit(safeLimit).lean(),
    PartsMaster.countDocuments(query),
  ]);

  const items = docs.map((d) => ({
    ...d,
    location: normalizeLocation(d.location),
  }));

  return { items, total, page: safePage, limit: safeLimit };
};

/** Update single Parts Master record (admin / stock_manager only) */
const updatePartMaster = async (rawPartNo, payload, userId) => {
  const partNo = String(rawPartNo || '').trim().toUpperCase();
  if (!partNo) throw new AppError('partNo is required', 400, 'VALIDATION_ERROR');

  const update = { source: 'manual', lastSeenAt: new Date() };
  if (payload.description !== undefined) update.description = String(payload.description).trim();
  if (payload.location !== undefined) update.location = normalizeLocation(payload.location);
  if (payload.mrp !== undefined) update.mrp = Math.max(0, Number(payload.mrp) || 0);
  if (payload.packQty !== undefined) update.packQty = Math.max(1, parseInt(payload.packQty, 10) || 1);
  if (payload.stockQty !== undefined) update.stockQty = Math.max(0, parseInt(payload.stockQty, 10) || 0);

  const doc = await PartsMaster.findOneAndUpdate(
    { partNo },
    { $set: update },
    { new: true, upsert: true }
  ).lean();

  await ActivityLog.create({
    user_id: userId,
    event_type: 'PARTS_MASTER_UPDATED',
    description: `Parts Master updated for ${partNo}`,
    metadata: { partNo },
  }).catch(() => {});

  return { ...doc, location: normalizeLocation(doc.location) };
};

/** Sync authoritative Parts Master records from mobile */
const syncPartsMaster = async (parts, userId) => {
  const results = [];
  for (const part of parts) {
    try {
      const { partNo, ...updateData } = part;
      const cleanUpdate = {};
      ['barcode', 'description', 'location', 'mrp', 'packQty', 'stockQty', 'mfgMonth', 'mfgYear', 'source', 'lastSeenAt'].forEach((k) => {
        if (updateData[k] !== undefined) cleanUpdate[k] = updateData[k];
      });
      if (cleanUpdate.location !== undefined) {
        cleanUpdate.location = normalizeLocation(cleanUpdate.location);
      }
      await PartsMaster.findOneAndUpdate(
        { partNo: String(partNo).trim().toUpperCase() },
        { $set: cleanUpdate },
        { new: true, upsert: true }
      );
      results.push({ partNo, success: true });
    } catch (err) {
      results.push({ partNo: part.partNo, success: false, error: err.message });
    }
  }

  const successCount = results.filter((r) => r.success).length;
  if (successCount > 0) {
    await ActivityLog.create({
      user_id: userId,
      event_type: 'SYNC_SUCCESS',
      description: `Mobile sync: ${successCount}/${parts.length} PartsMaster records synced`,
    });
  }
  return results;
};

module.exports = { getSyncStatus, getPartsMaster, updatePartMaster, syncPartsMaster };
