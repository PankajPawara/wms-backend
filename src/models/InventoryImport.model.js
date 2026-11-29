const mongoose = require('mongoose');

const inventoryImportSchema = new mongoose.Schema(
  {
    import_id: { type: String, required: true, unique: true, index: true },
    original_filename: { type: String, required: true },
    uploaded_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    source_version: { type: String, default: 'v0' },
    target_version: { type: String, default: '' },
    mode: { type: String, enum: ['smart', 'full_replace'], default: 'smart' },
    status: { type: String, enum: ['staged', 'committed', 'failed', 'cancelled'], default: 'staged', index: true },
    summary: {
      total_rows: { type: Number, default: 0 },
      valid_rows: { type: Number, default: 0 },
      invalid_rows: { type: Number, default: 0 },
      duplicate_rows: { type: Number, default: 0 },
      added: { type: Number, default: 0 },
      changed: { type: Number, default: 0 },
      unchanged: { type: Number, default: 0 },
      removed: { type: Number, default: 0 },
    },
    validation_errors: [{ type: String }],
    error_message: { type: String, default: '' },
    committed_at: { type: Date, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('InventoryImport', inventoryImportSchema);
