const mongoose = require('mongoose');

const attendanceRevisionSchema = new mongoose.Schema(
  {
    self_status: {
      type: String,
      enum: ['present', 'absent', 'late', 'half_day', 'leave', 'weekly_off'],
      required: true,
    },
    note: { type: String, trim: true, default: '' },
    edited_at: { type: Date, required: true, default: Date.now },
  },
  { _id: false }
);

const attendanceSelfRecordSchema = new mongoose.Schema(
  {
    employee_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    attendance_date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // Warehouse local YYYY-MM-DD
    self_status: {
      type: String,
      enum: ['present', 'absent', 'late', 'half_day', 'leave', 'weekly_off'],
      required: true,
    },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    source: { type: String, enum: ['employee_self'], default: 'employee_self' },
    recorded_at: { type: Date, required: true, default: Date.now },
    revisions: [attendanceRevisionSchema],
  },
  { timestamps: true }
);

attendanceSelfRecordSchema.index({ employee_id: 1, attendance_date: 1 }, { unique: true });
attendanceSelfRecordSchema.index({ employee_id: 1, attendance_date: -1 });

module.exports = mongoose.model('AttendanceSelfRecord', attendanceSelfRecordSchema);
