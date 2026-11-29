const AttendanceSelfRecord = require('../../models/AttendanceSelfRecord.model');
const ActivityLog = require('../../models/ActivityLog.model');
const AppError = require('../../utils/error.util');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const EDIT_WINDOW_DAYS = 7;

/** Returns YYYY-MM-DD in Asia/Kolkata warehouse timezone. */
const getWarehouseDateString = (date = new Date()) => {
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const parseUtcDayMs = (yyyyMmDd) => {
  const [y, m, d] = yyyyMmDd.split('-').map((n) => parseInt(n, 10));
  return Date.UTC(y, m - 1, d);
};

const validateEditWindow = (attendanceDate, now = new Date()) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) {
    throw new AppError('attendance_date must be YYYY-MM-DD', 400, 'VALIDATION_ERROR');
  }
  const todayStr = getWarehouseDateString(now);
  const diffDays = Math.round((parseUtcDayMs(todayStr) - parseUtcDayMs(attendanceDate)) / (24 * 60 * 60 * 1000));

  if (diffDays < 0) {
    throw new AppError('Cannot record personal attendance for future dates.', 400, 'FUTURE_DATE_NOT_ALLOWED');
  }
  if (diffDays > EDIT_WINDOW_DAYS) {
    throw new AppError(
      `Personal attendance entries can only be edited on the same day or up to ${EDIT_WINDOW_DAYS} days after.`,
      400,
      'ATTENDANCE_WINDOW_EXPIRED'
    );
  }
};

const getSundaysInMonth = (yyyyMm) => {
  const [yStr, mStr] = yyyyMm.split('-');
  const y = parseInt(yStr, 10);
  const m = parseInt(mStr, 10);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const sundays = [];
  for (let d = 1; d <= days; d++) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCDay() === 0) {
      sundays.push(`${yStr}-${mStr}-${String(d).padStart(2, '0')}`);
    }
  }
  return sundays;
};

const getMonthlyAttendance = async (userId, monthStr) => {
  const targetMonth = /^\d{4}-\d{2}$/.test(String(monthStr || ''))
    ? String(monthStr)
    : getWarehouseDateString().slice(0, 7);

  const records = await AttendanceSelfRecord.find({
    employee_id: userId,
    attendance_date: { $regex: `^${targetMonth}-` },
  })
    .sort({ attendance_date: 1 })
    .lean();

  const recordedByDate = new Map(records.map((r) => [r.attendance_date, r]));
  const summary = {
    present: 0,
    half_day: 0,
    absent: 0,
    leave: 0,
    late: 0,
    weekly_off: 0,
  };
  for (const r of records) {
    if (summary[r.self_status] !== undefined) {
      summary[r.self_status] += 1;
    }
  }

  // Sunday defaults to Weekly Off unless employee explicitly recorded another status
  const defaultSundays = getSundaysInMonth(targetMonth);
  const effectiveWeeklyOffDates = new Set(
    records.filter((r) => r.self_status === 'weekly_off').map((r) => r.attendance_date)
  );
  for (const sun of defaultSundays) {
    if (!recordedByDate.has(sun)) {
      effectiveWeeklyOffDates.add(sun);
      summary.weekly_off += 1;
    }
  }

  return {
    month: targetMonth,
    edit_window_days: EDIT_WINDOW_DAYS,
    default_weekly_off_day: 0, // Sunday
    weekly_off_dates: Array.from(effectiveWeeklyOffDates).sort(),
    summary,
    records,
    disclaimer:
      'This is your personal attendance record for tracking only. It is not linked to the official biometric system. Contact an administrator if counts differ from official payroll.',
  };
};

const upsertSelfRecord = async (userId, { attendance_date, self_status, note = '' }, now = new Date()) => {
  validateEditWindow(attendance_date, now);

  const allowedStatuses = ['present', 'absent', 'late', 'half_day', 'leave', 'weekly_off'];
  if (!allowedStatuses.includes(self_status)) {
    throw new AppError('Invalid attendance status', 400, 'VALIDATION_ERROR');
  }

  const cleanNote = String(note || '').trim().slice(0, 300);
  const existing = await AttendanceSelfRecord.findOne({ employee_id: userId, attendance_date });

  let record;
  if (existing) {
    existing.revisions.push({
      self_status: existing.self_status,
      note: existing.note,
      edited_at: now,
    });
    existing.self_status = self_status;
    existing.note = cleanNote;
    existing.recorded_at = now;
    record = await existing.save();
  } else {
    record = await AttendanceSelfRecord.create({
      employee_id: userId,
      attendance_date,
      self_status,
      note: cleanNote,
      source: 'employee_self',
      recorded_at: now,
    });
  }

  await ActivityLog.create({
    user_id: userId,
    event_type: 'ATTENDANCE_RECORDED',
    description: `Employee updated personal attendance log for ${attendance_date}`,
  }).catch(() => {});

  return record;
};

module.exports = {
  getMonthlyAttendance,
  upsertSelfRecord,
  validateEditWindow,
  getWarehouseDateString,
  EDIT_WINDOW_DAYS,
};
