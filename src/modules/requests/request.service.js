const crypto = require('crypto');
const mongoose = require('mongoose');
const EmployeeRequest = require('../../models/EmployeeRequest.model');
const Notification = require('../../models/Notification.model');
const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const AppError = require('../../utils/error.util');
const notificationService = require('../notifications/notification.service');

const ADMIN_ROLES = ['developer', 'admin', 'acting_admin'];
const VALID_TYPES = ['password_reset', 'leave', 'half_day', 'attendance_query', 'payout_query', 'general'];
const VALID_STATUSES = ['new', 'in_review', 'responded', 'resolved', 'closed'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];

const generateRequestCode = (now = new Date()) => {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `REQ-${y}${m}${d}-${rand}`;
};

const createRequest = async (payload, senderUser) => {
  if (payload.recipient_id) {
    throw new AppError(
      'Employees can only send requests to administrators, not other employees.',
      403,
      'DIRECT_EMPLOYEE_MESSAGE_FORBIDDEN'
    );
  }

  const requestType = VALID_TYPES.includes(payload.request_type) ? payload.request_type : 'general';
  const priority = VALID_PRIORITIES.includes(payload.priority) ? payload.priority : 'normal';
  const subject = String(payload.subject || '').trim();
  const message = String(payload.message || '').trim();
  const attendanceDate = payload.attendance_date ? String(payload.attendance_date).trim() : null;

  // Guard against leaking credentials/tokens inside request messages
  if (/password\s*[:=]\s*\S+/i.test(message) || /pass@\d+/i.test(message)) {
    throw new AppError(
      'Do not include passwords or authentication secrets inside request messages.',
      400,
      'SECRET_IN_MESSAGE_FORBIDDEN'
    );
  }

  const reqDoc = await EmployeeRequest.create({
    request_code: generateRequestCode(),
    sender_id: senderUser._id,
    request_type: requestType,
    subject,
    message:
      requestType === 'password_reset'
        ? `${message} (Administrator approval triggers standard temporary-password reset on the user's account; never share passwords here.)`
        : message,
    priority,
    attendance_date: attendanceDate,
    status: 'new',
    read_by_sender: true,
    read_by_admins: [],
  });

  await ActivityLog.create({
    user_id: senderUser._id,
    event_type: 'REQUEST_SUBMITTED',
    description: `Submitted ${requestType} request (${reqDoc.request_code}): ${reqDoc.subject}`,
  }).catch(() => {});

  return EmployeeRequest.findById(reqDoc._id)
    .populate('sender_id', 'name employee_id role')
    .lean();
};

const listMyRequests = async (userId, { status = '', request_type = '', page = 1, limit = 30 } = {}) => {
  const filter = { sender_id: userId };
  if (status && VALID_STATUSES.includes(status)) filter.status = status;
  if (request_type && VALID_TYPES.includes(request_type)) filter.request_type = request_type;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));

  const [items, total, unreadCount] = await Promise.all([
    EmployeeRequest.find(filter)
      .sort({ updatedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    EmployeeRequest.countDocuments(filter),
    EmployeeRequest.countDocuments({ sender_id: userId, read_by_sender: false }),
  ]);

  return {
    items: items.map((r) => ({ ...r, is_read: Boolean(r.read_by_sender) })),
    total,
    unread_count: unreadCount,
    page: pageNum,
    limit: limitNum,
  };
};

const listAdminRequests = async (
  { status = '', request_type = '', priority = '', q = '', page = 1, limit = 30 } = {},
  adminId
) => {
  if (mongoose.connection.readyState === 1) {
    const pendingResetNotifs = await Notification.find({
      type: 'PASSWORD_RESET_REQUEST',
      is_actioned: false,
    })
      .sort({ createdAt: -1 })
      .limit(25)
      .lean();
    for (const notif of pendingResetNotifs) {
      await notificationService.ensureLinkedResetRequest(notif).catch(() => {});
    }
  }

  const filter = {};
  if (status && VALID_STATUSES.includes(status)) filter.status = status;
  if (request_type && VALID_TYPES.includes(request_type)) filter.request_type = request_type;
  if (priority && VALID_PRIORITIES.includes(priority)) filter.priority = priority;
  if (q && String(q).trim()) {
    const escaped = String(q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { request_code: { $regex: escaped, $options: 'i' } },
      { subject: { $regex: escaped, $options: 'i' } },
      { message: { $regex: escaped, $options: 'i' } },
    ];
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 30));
  const adminIdStr = String(adminId);

  const [items, total, pendingCount, unreadCount] = await Promise.all([
    EmployeeRequest.find(filter)
      .populate('sender_id', 'name employee_id role')
      .sort({ updatedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    EmployeeRequest.countDocuments(filter),
    EmployeeRequest.countDocuments({ status: { $in: ['new', 'in_review'] } }),
    EmployeeRequest.countDocuments({ read_by_admins: { $ne: adminId } }),
  ]);

  return {
    items: items.map((r) => ({
      ...r,
      is_read: Boolean(r.read_by_admins && r.read_by_admins.some((id) => id.toString() === adminIdStr)),
    })),
    total,
    pending_count: pendingCount,
    unread_count: unreadCount,
    page: pageNum,
    limit: limitNum,
  };
};

const getRequestById = async (requestId, user) => {
  const reqDoc = await EmployeeRequest.findById(requestId)
    .populate('sender_id', 'name employee_id role')
    .lean();

  if (!reqDoc) throw new AppError('Request not found', 404, 'NOT_FOUND');

  const isAdmin = ADMIN_ROLES.includes(user.role);
  const senderId = String(reqDoc.sender_id?._id || reqDoc.sender_id);
  const isOwner = senderId === String(user._id);

  if (!isAdmin && !isOwner) {
    throw new AppError('Access denied: you can only view your own requests.', 403, 'FORBIDDEN');
  }

  // Mark read idempotently on open
  if (isOwner && !reqDoc.read_by_sender) {
    await EmployeeRequest.updateOne({ _id: requestId }, { $set: { read_by_sender: true } });
  }
  if (isAdmin) {
    await EmployeeRequest.updateOne({ _id: requestId }, { $addToSet: { read_by_admins: user._id } });
  }

  return { ...reqDoc, is_read: true };
};

const respondToRequest = async (requestId, { message = '', status = '', approve_password_reset = false }, adminUser) => {
  const reqDoc = await EmployeeRequest.findById(requestId);
  if (!reqDoc) throw new AppError('Request not found', 404, 'NOT_FOUND');

  let nextStatus = status && VALID_STATUSES.includes(status)
    ? status
    : (message && String(message).trim() ? 'responded' : reqDoc.status);

  const cleanMsg = String(message || '').trim();
  if (!cleanMsg && !status && !approve_password_reset) {
    throw new AppError('Provide a response message or status update.', 400, 'VALIDATION_ERROR');
  }

  if (/password\s*[:=]\s*\S+/i.test(cleanMsg) || /pass@\d+/i.test(cleanMsg)) {
    throw new AppError(
      'Never include passwords or secrets inside response messages.',
      400,
      'SECRET_IN_MESSAGE_FORBIDDEN'
    );
  }

  // Optional secure password reset integration without putting secrets in response text
  if (reqDoc.request_type === 'password_reset' && approve_password_reset) {
    const targetUser = await User.findById(reqDoc.sender_id);
    if (!targetUser) throw new AppError('Target employee not found', 404, 'NOT_FOUND');
    targetUser.password_hash = 'Pass@1234';
    targetUser.is_first_login = true;
    await targetUser.save();
    if (['new', 'in_review'].includes(nextStatus)) {
      nextStatus = 'resolved';
    }
    if (reqDoc.linked_notification_id) {
      await notificationService
        .syncNotificationDecisionFromRequest(reqDoc.linked_notification_id, 'approve', targetUser)
        .catch(() => {});
    }
  } else if (reqDoc.request_type === 'password_reset' && nextStatus === 'closed' && reqDoc.linked_notification_id) {
    const targetUser = await User.findById(reqDoc.sender_id).lean();
    if (targetUser) {
      await notificationService
        .syncNotificationDecisionFromRequest(reqDoc.linked_notification_id, 'reject', targetUser)
        .catch(() => {});
    }
  }

  if (cleanMsg || nextStatus !== reqDoc.status) {
    reqDoc.responses.push({
      responder_id: adminUser._id,
      responder_name: adminUser.name,
      responder_role: adminUser.role,
      message: cleanMsg || `Status updated to ${nextStatus.replace('_', ' ')}`,
      status_after: nextStatus,
      created_at: new Date(),
    });
  }

  reqDoc.status = nextStatus;
  reqDoc.read_by_sender = false;
  reqDoc.dismissed_by = [];
  if (!reqDoc.read_by_admins.some((id) => id.toString() === adminUser._id.toString())) {
    reqDoc.read_by_admins.push(adminUser._id);
  }
  await reqDoc.save();

  await ActivityLog.create({
    user_id: adminUser._id,
    event_type: 'REQUEST_UPDATED',
    description: `Admin updated request ${reqDoc.request_code} to ${nextStatus}`,
  }).catch(() => {});

  return EmployeeRequest.findById(reqDoc._id)
    .populate('sender_id', 'name employee_id role')
    .lean();
};

const markRequestRead = async (requestId, user) => {
  const reqDoc = await EmployeeRequest.findById(requestId).lean();
  if (!reqDoc) throw new AppError('Request not found', 404, 'NOT_FOUND');

  const isAdmin = ADMIN_ROLES.includes(user.role);
  const isOwner = String(reqDoc.sender_id) === String(user._id);
  if (!isAdmin && !isOwner) throw new AppError('Access denied', 403, 'FORBIDDEN');

  if (isOwner) {
    await EmployeeRequest.updateOne({ _id: requestId }, { $set: { read_by_sender: true } });
  }
  if (isAdmin) {
    await EmployeeRequest.updateOne({ _id: requestId }, { $addToSet: { read_by_admins: user._id } });
  }
  return { request_id: requestId, is_read: true };
};

module.exports = {
  createRequest,
  listMyRequests,
  listAdminRequests,
  getRequestById,
  respondToRequest,
  markRequestRead,
  VALID_TYPES,
  VALID_STATUSES,
};
