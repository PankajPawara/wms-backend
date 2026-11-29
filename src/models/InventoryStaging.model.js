const mongoose = require('mongoose');

const inventoryStagingSchema = new mongoose.Schema(
  {
    import_id: { type: String, required: true, index: true },
    part_no: { type: String, required: true, trim: true, uppercase: true },
    barcode: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: '' },
    location: { type: String, required: true, trim: true, uppercase: true },
    price: { type: Number, default: 0.0 },
    stock: { type: Number, default: 0 },
    diff_action: { type: String, enum: ['added', 'changed', 'unchanged'], required: true },
  },
  { timestamps: false }
);

inventoryStagingSchema.index({ import_id: 1, diff_action: 1 });

module.exports = mongoose.model('InventoryStaging', inventoryStagingSchema);
