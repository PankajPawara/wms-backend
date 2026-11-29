const mongoose = require('mongoose');

const announcementReadReceiptSchema = new mongoose.Schema(
  {
    announcement_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Announcement', required: true },
    employee_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    read_at: { type: Date, required: true, default: Date.now },
    dismissed_at: { type: Date, default: null },
  },
  { timestamps: false }
);

announcementReadReceiptSchema.index({ announcement_id: 1, employee_id: 1 }, { unique: true });
announcementReadReceiptSchema.index({ employee_id: 1, read_at: -1 });

module.exports = mongoose.model('AnnouncementReadReceipt', announcementReadReceiptSchema);
