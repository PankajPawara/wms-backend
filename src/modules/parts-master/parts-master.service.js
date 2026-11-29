const PartsMaster = require('../../models/PartsMaster.model');
const ActivityLog = require('../../models/ActivityLog.model');
const { escapeRegex } = require('../../middleware/sanitize.middleware');
const { normalizeLocation } = require('../../utils/excel.util');

const getParts = async (search) => {
  let query = {};
  if (search) {
    const safe = escapeRegex(String(search).trim());
    query = {
      $or: [
        { partNo: { $regex: safe, $options: 'i' } },
        { description: { $regex: safe, $options: 'i' } },
        { location: { $regex: safe, $options: 'i' } },
        { barcode: { $regex: safe, $options: 'i' } },
      ],
    };
  }
  const total = await PartsMaster.countDocuments(query);
  const parts = await PartsMaster.find(query).sort({ lastSeenAt: -1 }).limit(100).lean();
  return {
    parts: parts.map((p) => ({ ...p, location: normalizeLocation(p.location) })),
    total,
  };
};

const updatePart = async (partNo, updateData, userId) => {
  const allowed = {};
  ['barcode', 'description', 'mrp', 'packQty', 'stockQty', 'mfgMonth', 'mfgYear'].forEach((k) => {
    if (updateData[k] !== undefined) allowed[k] = updateData[k];
  });
  if (updateData.location !== undefined) {
    allowed.location = normalizeLocation(updateData.location);
  }

  const normalizedPartNo = String(partNo || '').trim().toUpperCase();
  const part = await PartsMaster.findOneAndUpdate(
    { partNo: normalizedPartNo },
    { $set: allowed },
    { new: true }
  );

  if (part) {
    await ActivityLog.create({
      user_id: userId,
      event_type: 'PART_UPDATED',
      description: `User manually updated part: ${normalizedPartNo}`,
    });
  }

  return part;
};

module.exports = { getParts, updatePart };
