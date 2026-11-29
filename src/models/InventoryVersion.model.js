const mongoose = require('mongoose');

const inventoryVersionSchema = new mongoose.Schema(
  {
    version: { type: String, required: true, unique: true },
    import_id: { type: String, index: true, default: '' },
    total_products: { type: Number, required: true },
    imported_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    file_name: { type: String, default: '' },
    original_filename: { type: String, default: '' },
    source_label: { type: String, default: 'Excel Upload' }, // e.g. 'Excel Upload' or 'Manual Updates'
    diff_summary: {
      added: { type: Number, default: 0 },
      changed: { type: Number, default: 0 },
      unchanged: { type: Number, default: 0 },
      removed: { type: Number, default: 0 },
    },
    is_active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('InventoryVersion', inventoryVersionSchema);
