const mongoose = require('mongoose');

const scanEventSchema = new mongoose.Schema(
  {
    idempotency_key: { type: String, required: true, unique: true, trim: true },
    employee_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    employee_code: { type: String, required: true, trim: true, uppercase: true },
    part_no: { type: String, trim: true, uppercase: true, default: null },
    barcode_value: { type: String, required: true, trim: true },
    scanned_at: { type: Date, required: true, default: Date.now },
    lookup_source: { type: String, enum: ['local', 'server', 'manual'], default: 'local' },
    result_status: { type: String, enum: ['found', 'not_found', 'offline_match', 'error'], default: 'found' },
    device_id: { type: String, trim: true, default: '' },
    inventory_version: { type: String, trim: true, default: 'v0' },
  },
  { timestamps: true }
);

scanEventSchema.index({ employee_id: 1, scanned_at: -1 });
scanEventSchema.index({ scanned_at: -1 });
scanEventSchema.index({ part_no: 1, scanned_at: -1 });
scanEventSchema.index({ result_status: 1, scanned_at: -1 });

module.exports = mongoose.model('ScanEvent', scanEventSchema);
