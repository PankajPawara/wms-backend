const mongoose = require('mongoose');

const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, required: true, trim: true, maxlength: 2000 },
    category: {
      type: String,
      enum: ['announcement', 'event', 'update', 'location'],
      default: 'announcement',
    },
    priority: {
      type: String,
      enum: ['normal', 'important', 'urgent'],
      default: 'normal',
    },
    status: {
      type: String,
      enum: ['draft', 'published', 'archived'],
      default: 'draft',
      index: true,
    },
    is_pinned: { type: Boolean, default: false },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    published_at: { type: Date, default: null },
    send_push: { type: Boolean, default: false },
    push_sent_at: { type: Date, default: null },
    attachment_url: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

announcementSchema.index({ status: 1, is_pinned: -1, published_at: -1 });

module.exports = mongoose.model('Announcement', announcementSchema);
