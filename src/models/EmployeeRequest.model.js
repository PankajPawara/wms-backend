const mongoose = require('mongoose');

const requestResponseSchema = new mongoose.Schema(
  {
    responder_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    responder_name: { type: String, required: true, trim: true },
    responder_role: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true, maxlength: 1500 },
    status_after: {
      type: String,
      enum: ['new', 'in_review', 'responded', 'resolved', 'closed'],
      required: true,
    },
    created_at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const employeeRequestSchema = new mongoose.Schema(
  {
    request_code: { type: String, required: true, unique: true, trim: true, index: true },
    sender_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    request_type: {
      type: String,
      enum: ['password_reset', 'leave', 'half_day', 'attendance_query', 'payout_query', 'general'],
      default: 'general',
      index: true,
    },
    subject: { type: String, required: true, trim: true, maxlength: 160 },
    message: { type: String, required: true, trim: true, maxlength: 2000 },
    priority: {
      type: String,
      enum: ['low', 'normal', 'high', 'urgent'],
      default: 'normal',
      index: true,
    },
    attendance_date: {
      type: String,
      trim: true,
      default: null,
      match: [/^\d{4}-\d{2}-\d{2}$/, 'attendance_date must be YYYY-MM-DD'],
    },
    status: {
      type: String,
      enum: ['new', 'in_review', 'responded', 'resolved', 'closed'],
      default: 'new',
      index: true,
    },
    responses: [requestResponseSchema],
    read_by_sender: { type: Boolean, default: true },
    read_by_admins: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    dismissed_by: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
    linked_notification_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Notification',
      default: null,
    },
  },
  { timestamps: true }
);

employeeRequestSchema.index({ sender_id: 1, updatedAt: -1 });
employeeRequestSchema.index({ status: 1, updatedAt: -1 });

module.exports = mongoose.model('EmployeeRequest', employeeRequestSchema);
