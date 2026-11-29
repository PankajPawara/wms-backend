const fs = require('fs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const Inventory = require('../../models/Inventory.model');
const InventoryVersion = require('../../models/InventoryVersion.model');
const InventoryImport = require('../../models/InventoryImport.model');
const InventoryStaging = require('../../models/InventoryStaging.model');
const ActivityLog = require('../../models/ActivityLog.model');
const Notification = require('../../models/Notification.model');
const fcmService = require('../notifications/fcm.service');
const AppError = require('../../utils/error.util');
const { escapeRegex, buildSafeSort } = require('../../middleware/sanitize.middleware');
const {
  parseInventoryExcelWithReport,
  normalizeLocation,
  sanitizeDisplayFilename,
} = require('../../utils/excel.util');

const generateNextVersion = async () => {
  const versions = await InventoryVersion.find().select('version').lean();
  let maxNum = 0;
  for (const v of versions) {
    const parsed = parseInt(String(v.version || '').replace(/^v/i, ''), 10);
    if (!Number.isNaN(parsed) && parsed > maxNum) maxNum = parsed;
  }
  return `v${maxNum + 1}`;
};

const isReplicaSetTransactionSupported = (err) => {
  const msg = String(err?.message || '');
  return err?.code !== 20 && !msg.includes('Transaction numbers are only allowed');
};

/**
 * Step 1: Parse, validate, compute normalized diff against active inventory, and stage rows.
 */
const stageInventoryUpload = async (filePath, rawFileName, adminId) => {
  const originalFilename = sanitizeDisplayFilename(rawFileName);
  const importId = `imp_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const currentActive = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
  const sourceVersion = currentActive ? currentActive.version : 'v0';

  let report;
  try {
    report = parseInventoryExcelWithReport(filePath);
  } catch (err) {
    await InventoryImport.create({
      import_id: importId,
      original_filename: originalFilename,
      uploaded_by: adminId,
      source_version: sourceVersion,
      status: 'failed',
      error_message: err.message,
      validation_errors: err.validationErrors || [err.message],
    }).catch(() => {});
    throw err;
  } finally {
    try {
      if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) { /* cleanup best effort */ }
  }

  if (report.errors.length > 0) {
    await InventoryImport.create({
      import_id: importId,
      original_filename: originalFilename,
      uploaded_by: adminId,
      source_version: sourceVersion,
      status: 'failed',
      summary: {
        total_rows: report.total_rows,
        valid_rows: report.valid_rows,
        invalid_rows: report.invalid_rows,
        duplicate_rows: report.duplicate_rows,
      },
      error_message: 'Upload validation failed',
      validation_errors: report.errors.slice(0, 100),
    });

    const err = new AppError('File validation failed. Fix invalid rows before uploading.', 422, 'INVENTORY_IMPORT_FAILED');
    err.validationErrors = report.errors.slice(0, 50);
    throw err;
  }

  // Diff staged rows against live inventory by part_no
  const existingDocs = await Inventory.find({})
    .select('part_no barcode description location price stock')
    .lean();
  const existingMap = new Map();
  for (const doc of existingDocs) {
    existingMap.set(String(doc.part_no).toUpperCase(), doc);
  }

  let added = 0;
  let changed = 0;
  let unchanged = 0;
  const stagedDocs = [];

  for (const row of report.products) {
    const key = row.part_no.toUpperCase();
    const prev = existingMap.get(key);
    if (!prev) {
      added += 1;
      stagedDocs.push({ ...row, import_id: importId, diff_action: 'added' });
    } else {
      const same =
        String(prev.barcode || '') === String(row.barcode || '') &&
        normalizeLocation(prev.location) === normalizeLocation(row.location) &&
        String(prev.description || '') === String(row.description || '') &&
        Number(prev.price || 0) === Number(row.price || 0) &&
        Number(prev.stock || 0) === Number(row.stock || 0);

      if (same) {
        unchanged += 1;
        stagedDocs.push({ ...row, import_id: importId, diff_action: 'unchanged' });
      } else {
        changed += 1;
        stagedDocs.push({ ...row, import_id: importId, diff_action: 'changed' });
      }
      existingMap.delete(key);
    }
  }

  const removed = existingMap.size;

  if (stagedDocs.length > 0) {
    const CHUNK = 2000;
    for (let i = 0; i < stagedDocs.length; i += CHUNK) {
      await InventoryStaging.insertMany(stagedDocs.slice(i, i + CHUNK), { ordered: false });
    }
  }

  const summary = {
    total_rows: report.total_rows,
    valid_rows: report.valid_rows,
    invalid_rows: report.invalid_rows,
    duplicate_rows: report.duplicate_rows,
    added,
    changed,
    unchanged,
    removed,
  };

  await InventoryImport.create({
    import_id: importId,
    original_filename: originalFilename,
    uploaded_by: adminId,
    source_version: sourceVersion,
    status: 'staged',
    summary,
  });

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'INVENTORY_VALIDATED',
    description: `Validated Excel file ${originalFilename}: ${added} added, ${changed} changed, ${unchanged} unchanged, ${removed} not in file`,
    metadata: { import_id: importId, original_filename: originalFilename, summary },
  });

  return {
    import_id: importId,
    original_filename: originalFilename,
    source_version: sourceVersion,
    summary,
    errors: [],
  };
};

/**
 * Step 2: Atomically commit staged inventory diff & publish new version.
 * Leaves prior active version untouched and rolls back on any failure.
 */
const confirmInventoryUpload = async ({ importId, mode = 'smart', adminId }) => {
  const normalizedMode = mode === 'full_replace' ? 'full_replace' : 'smart';

  // Lock staged import to prevent duplicate submissions
  const importRecord = await InventoryImport.findOneAndUpdate(
    { import_id: importId, status: 'staged' },
    { $set: { mode: normalizedMode } },
    { new: true }
  );

  if (!importRecord) {
    throw new AppError('Staged upload not found or already processed.', 409, 'IMPORT_NOT_STAGED');
  }

  const stagedAll = await InventoryStaging.find({ import_id: importId }).lean();
  if (stagedAll.length === 0 && normalizedMode !== 'full_replace') {
    await InventoryImport.updateOne(
      { import_id: importId },
      { $set: { status: 'failed', error_message: 'No staged records found.' } }
    );
    throw new AppError('No staged inventory rows found to commit.', 422, 'INVENTORY_IMPORT_FAILED');
  }

  const rowsToWrite = stagedAll.filter((r) => r.diff_action === 'added' || r.diff_action === 'changed');
  const allStagedPartNos = stagedAll.map((r) => r.part_no);
  const newVersion = await generateNextVersion();

  const runChanges = async (session) => {
    const opts = session ? { session } : {};
    const bulkOps = rowsToWrite.map((product) => ({
      updateOne: {
        filter: { part_no: product.part_no },
        update: {
          $set: {
            part_no: product.part_no,
            barcode: product.barcode,
            location: normalizeLocation(product.location),
            description: product.description || '',
            price: Number(product.price || 0),
            stock: Number(product.stock || 0),
            version: newVersion,
          },
        },
        upsert: true,
      },
    }));

    if (bulkOps.length > 0) {
      await Inventory.bulkWrite(bulkOps, { ordered: true, ...opts });
    }

    let removedCount = 0;
    if (normalizedMode === 'full_replace') {
      const delRes = await Inventory.deleteMany({ part_no: { $nin: allStagedPartNos } }, opts);
      removedCount = delRes.deletedCount || 0;
    }

    const totalProducts = await Inventory.countDocuments({}, opts);
    await InventoryVersion.updateMany({ is_active: true }, { $set: { is_active: false } }, opts);
    const [createdVersion] = await InventoryVersion.create(
      [
        {
          version: newVersion,
          import_id: importId,
          total_products: totalProducts,
          imported_by: adminId,
          file_name: importRecord.original_filename,
          original_filename: importRecord.original_filename,
          source_label: 'Excel Upload',
          diff_summary: {
            added: importRecord.summary.added,
            changed: importRecord.summary.changed,
            unchanged: importRecord.summary.unchanged,
            removed: removedCount,
          },
          is_active: true,
        },
      ],
      opts
    );

    await InventoryImport.updateOne(
      { import_id: importId },
      {
        $set: {
          status: 'committed',
          target_version: newVersion,
          committed_at: new Date(),
          'summary.removed': removedCount,
        },
      },
      opts
    );

    return { createdVersion, totalProducts, removedCount };
  };

  let commitResult;
  const session = await mongoose.startSession();
  try {
    let usedFallback = false;
    try {
      await session.withTransaction(async () => {
        commitResult = await runChanges(session);
      });
    } catch (txErr) {
      if (isReplicaSetTransactionSupported(txErr)) {
        throw txErr;
      }
      // Fallback for standalone MongoDB without replica set: snapshot & compensation rollback
      usedFallback = true;
      const targetPartNos = rowsToWrite.map((r) => r.part_no);
      const prevSnapshots = await Inventory.find({
        $or: [
          { part_no: { $in: targetPartNos } },
          ...(normalizedMode === 'full_replace' ? [{ part_no: { $nin: allStagedPartNos } }] : []),
        ],
      }).lean();
      const prevVersions = await InventoryVersion.find({ is_active: true }).select('_id').lean();

      try {
        commitResult = await runChanges(null);
      } catch (innerErr) {
        // Restore snapshots & previous active version cleanly
        try {
          if (targetPartNos.length > 0) {
            await Inventory.deleteMany({ part_no: { $in: targetPartNos } });
          }
          if (prevSnapshots.length > 0) {
            await Inventory.insertMany(prevSnapshots, { ordered: false });
          }
          await InventoryVersion.deleteOne({ version: newVersion });
          if (prevVersions.length > 0) {
            await InventoryVersion.updateMany(
              { _id: { $in: prevVersions.map((v) => v._id) } },
              { $set: { is_active: true } }
            );
          }
        } catch (_) { /* best-effort rollback */ }
        throw innerErr;
      }
    }
    void usedFallback;
  } catch (err) {
    await InventoryImport.updateOne(
      { import_id: importId },
      { $set: { status: 'failed', error_message: err.message } }
    ).catch(() => {});
    await ActivityLog.create({
      user_id: adminId,
      event_type: 'INVENTORY_IMPORT_FAILED',
      description: `File upload failed for ${importRecord.original_filename}: ${err.message}`,
      metadata: { import_id: importId, original_filename: importRecord.original_filename },
    }).catch(() => {});
    throw err;
  } finally {
    await session.endSession();
  }

  // Cleanup staged rows only after commit
  await InventoryStaging.deleteMany({ import_id: importId }).catch(() => {});

  // Notify users ONLY after commit succeeded
  await ActivityLog.create({
    user_id: adminId,
    event_type: 'INVENTORY_IMPORTED',
    description: `Uploaded file ${importRecord.original_filename}: ${commitResult.totalProducts} total parts (${newVersion})`,
    metadata: {
      version: newVersion,
      import_id: importId,
      original_filename: importRecord.original_filename,
      diff: commitResult.createdVersion.diff_summary,
    },
  });

  await Notification.create({
    user_id: null,
    type: 'INVENTORY_UPDATE',
    title: 'New Inventory File Uploaded',
    message: `File "${importRecord.original_filename}" (${newVersion}) is ready. Tap to Download File for latest part locations.`,
    metadata: {
      version: newVersion,
      import_id: importId,
      original_filename: importRecord.original_filename,
    },
  });

  await fcmService.sendTopicNotification('inventory_updates', {
    notification: {
      title: 'New Inventory File Available',
      body: `${importRecord.original_filename} (${newVersion}) uploaded. Open app to Download File.`,
    },
    android: {
      priority: 'high',
      notification: {
        channelId: 'inventory_updates_channel_v2',
        sound: 'default',
        defaultVibrateTimings: true,
      },
    },
    data: {
      type: 'INVENTORY_UPDATE',
      version: newVersion,
      import_id: importId,
      original_filename: importRecord.original_filename,
      title: 'New Inventory File Available',
      body: `${importRecord.original_filename} (${newVersion}) uploaded. Open app to Download File.`,
    },
  });

  return {
    version: commitResult.createdVersion,
    import_id: importId,
    original_filename: importRecord.original_filename,
    summary: {
      ...importRecord.summary.toObject?.() || importRecord.summary,
      removed: commitResult.removedCount,
    },
  };
};

/** Single-step wrapper retaining full staging + diff + atomic commit safety */
const importInventory = async (filePath, fileName, adminId, mode = 'smart') => {
  const staged = await stageInventoryUpload(filePath, fileName, adminId);
  const committed = await confirmInventoryUpload({ importId: staged.import_id, mode, adminId });
  return committed.version;
};

const getCurrentVersion = async () => {
  return InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
};

const getImportHistory = async (limit = 20) => {
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  return InventoryImport.find()
    .populate('uploaded_by', 'name employee_id')
    .sort({ createdAt: -1 })
    .limit(safeLimit)
    .lean();
};

/** Download inventory for mobile catalog */
const downloadInventory = async (sinceDate) => {
  const version = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
  const query = {};
  if (sinceDate) {
    const date = new Date(sinceDate);
    if (!Number.isNaN(date.getTime())) {
      query.updatedAt = { $gt: date };
    }
  }
  const rawItems = await Inventory.find(query).lean();
  const items = rawItems.map((item) => ({
    ...item,
    location: normalizeLocation(item.location),
  }));
  return {
    version: version ? version.version : 'v0',
    import_id: version ? (version.import_id || '') : '',
    original_filename: version ? (version.original_filename || version.file_name || '') : '',
    source_label: version ? (version.source_label || 'Excel Upload') : '',
    items,
  };
};

const findByBarcode = async (barcode) => {
  const safeBarcode = String(barcode || '').trim();
  const product = await Inventory.findOne({ barcode: safeBarcode }).lean();
  if (!product) throw new AppError('Barcode not found in inventory', 404, 'BARCODE_NOT_FOUND');
  return { ...product, location: normalizeLocation(product.location) };
};

const findByPartNo = async (partNo) => {
  const safePartNo = String(partNo || '').trim().toUpperCase();
  const product = await Inventory.findOne({ part_no: safePartNo }).lean();
  if (!product) throw new AppError('Part number not found in inventory', 404, 'PART_NOT_FOUND');
  return { ...product, location: normalizeLocation(product.location) };
};

const searchInventory = async (query, limit = 20) => {
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 20));
  const safeRegex = escapeRegex(String(query || '').trim());
  const products = await Inventory.find({
    $or: [
      { part_no: { $regex: safeRegex, $options: 'i' } },
      { barcode: { $regex: safeRegex, $options: 'i' } },
      { description: { $regex: safeRegex, $options: 'i' } },
      { location: { $regex: safeRegex, $options: 'i' } },
    ],
  })
    .limit(safeLimit)
    .lean();
  return products.map((p) => ({ ...p, location: normalizeLocation(p.location) }));
};

const getAllInventory = async ({ page = 1, limit = 50, search = '', searchBy = 'all', sortBy = 'location', sortOrder = 'asc' }) => {
  const query = {};
  if (search) {
    const safeSearch = escapeRegex(String(search).trim());
    const regex = { $regex: safeSearch, $options: 'i' };
    if (['part_no', 'barcode', 'description', 'location'].includes(searchBy)) {
      query[searchBy] = regex;
    } else {
      query.$or = [
        { part_no: regex },
        { barcode: regex },
        { description: regex },
        { location: regex },
      ];
    }
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (safePage - 1) * safeLimit;
  const sort = buildSafeSort(sortBy, sortOrder, ['part_no', 'barcode', 'description', 'location', 'price', 'stock', 'updatedAt'], 'location');

  const [rawItems, total] = await Promise.all([
    Inventory.find(query).sort(sort).skip(skip).limit(safeLimit).lean(),
    Inventory.countDocuments(query),
  ]);
  const items = rawItems.map((i) => ({ ...i, location: normalizeLocation(i.location) }));
  return { items, total, page: safePage, limit: safeLimit };
};

const incrementInventoryVersion = async (adminId, description, notifyLocation = false) => {
  const prev = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
  const prevFilename = prev ? (prev.original_filename || prev.file_name || '') : '';
  const newVersion = await generateNextVersion();

  await InventoryVersion.updateMany({ is_active: true }, { $set: { is_active: false } });
  const totalCount = await Inventory.countDocuments({});
  await InventoryVersion.create({
    version: newVersion,
    import_id: prev ? prev.import_id : '',
    total_products: totalCount,
    imported_by: adminId,
    file_name: prevFilename || 'Manual Updates',
    original_filename: prevFilename,
    source_label: 'Manual Updates',
    is_active: true,
  });

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'PART_UPDATED',
    description: `Inventory version updated to ${newVersion}: ${description}`,
    metadata: { version: newVersion, total_products: totalCount, original_filename: prevFilename, source_label: 'Manual Updates' },
  });

  if (notifyLocation) {
    await Notification.create({
      user_id: null,
      type: 'LOCATION_UPDATE',
      title: 'Location Data Updated',
      message: `${description} (${newVersion}). Tap to Download File.`,
      metadata: { version: newVersion, original_filename: prevFilename },
    });
  }

  await fcmService.sendTopicNotification('inventory_updates', {
    notification: {
      title: 'Location Data Updated',
      body: `Inventory locations updated (${newVersion}). Download latest file.`,
    },
    data: {
      type: 'INVENTORY_UPDATE',
      version: newVersion,
      original_filename: prevFilename,
    },
  });
};

const updateInventoryItem = async (id, data, adminId) => {
  const allowed = {};
  if (data.part_no !== undefined) allowed.part_no = String(data.part_no).trim().toUpperCase();
  if (data.barcode !== undefined) allowed.barcode = String(data.barcode).trim();
  if (data.description !== undefined) allowed.description = String(data.description).trim();
  if (data.location !== undefined) allowed.location = normalizeLocation(data.location);
  if (data.price !== undefined) allowed.price = Number(data.price) || 0;
  if (data.stock !== undefined) allowed.stock = parseInt(data.stock, 10) || 0;

  if (Object.keys(allowed).length === 0) {
    throw new AppError('Provide at least one valid field to update', 400, 'VALIDATION_ERROR');
  }

  const item = await Inventory.findByIdAndUpdate(id, { $set: allowed }, { new: true, runValidators: true });
  if (!item) throw new AppError('Inventory item not found', 404, 'INVENTORY_NOT_FOUND');

  await incrementInventoryVersion(adminId, `Updated part ${item.part_no} (Location: ${item.location})`, allowed.location !== undefined);
  return item;
};

const deleteInventoryItem = async (id, adminId) => {
  const item = await Inventory.findByIdAndDelete(id);
  if (!item) throw new AppError('Inventory item not found', 404, 'INVENTORY_NOT_FOUND');
  await incrementInventoryVersion(adminId, `Deleted part ${item.part_no}`, false);
  return item;
};

module.exports = {
  stageInventoryUpload,
  confirmInventoryUpload,
  importInventory,
  getCurrentVersion,
  getImportHistory,
  downloadInventory,
  findByBarcode,
  findByPartNo,
  searchInventory,
  getAllInventory,
  updateInventoryItem,
  deleteInventoryItem,
};
