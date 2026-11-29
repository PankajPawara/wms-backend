const mongoose = require('mongoose');

const announcementSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, required: true, trim: true, maxlength: 2000 },
    category: {
      type: String,
      enum: ['announcement', 'notice', 'update', 'event', 'request', 'location'],
      default: 'announcement',
      index: true,
    },
    priority: {
      type: String,
      enum: ['low', 'normal', 'high', 'urgent', 'important'],
      default: 'normal',
      index: true,
    },
    visibility: {
      type: String,
      enum: ['public', 'personal'],
      default: 'public',
      index: true,
    },
    recipient_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ['draft', 'scheduled', 'published', 'cancelled', 'archived'],
      default: 'draft',
      index: true,
    },
    is_pinned: { type: Boolean, default: false },
    created_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    updated_by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    publish_at: { type: Date, default: null },
    published_at: { type: Date, default: null },
    expires_at: { type: Date, default: null },
    event_start_at: { type: Date, default: null },
    event_end_at: { type: Date, default: null },
    related_request_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'EmployeeRequest',
      default: null,
    },
    send_push: { type: Boolean, default: false },
    push_dispatched: { type: Boolean, default: false },
    push_sent_at: { type: Date, default: null },
    attachment_url: { type: String, trim: true, default: '' },
  },
  { timestamps: true }
);

announcementSchema.index({ status: 1, publish_at: 1 });
announcementSchema.index({ status: 1, visibility: 1, recipient_id: 1, published_at: -1 });
announcementSchema.index({ status: 1, is_pinned: -1, published_at: -1 });

module.exports = mongoose.model('Announcement', announcementSchema);
