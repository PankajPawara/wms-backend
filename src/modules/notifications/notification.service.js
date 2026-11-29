const crypto = require('crypto');
const Notification = require('../../models/Notification.model');
const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const AppError = require('../../utils/error.util');
const fcmService = require('./fcm.service');

const ADMIN_ROLES = ['developer', 'admin', 'acting_admin'];

const _sha256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

const _timingSafeHexEquals = (a, b) => {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
};

const _sanitizeNotification = (notif, userIdStr) => {
  const n = { ...notif };
  if (n.user_id === null) {
    n.is_read = Boolean(n.read_by && n.read_by.some((id) => id.toString() === userIdStr));
  }
  if (n.metadata && typeof n.metadata === 'object') {
    const cleanMeta = { ...n.metadata };
    delete cleanMeta.request_secret_hash;
    delete cleanMeta.fcm_token;
    n.metadata = cleanMeta;
  }
  return n;
};

const getNotificationsForUser = async (user) => {
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const userIdStr = user._id.toString();

  const filter = isAdmin
    ? {
        $or: [{ user_id: user._id }, { user_id: null }],
        deleted_by: { $ne: user._id },
      }
    : {
        $or: [{ user_id: user._id }, { user_id: null, type: { $ne: 'PASSWORD_RESET_REQUEST' } }],
        deleted_by: { $ne: user._id },
      };

  const notifications = await Notification.find(filter).sort({ createdAt: -1 }).lean();
  return notifications.map((n) => _sanitizeNotification(n, userIdStr));
};

const createResetRequest = async (employeeId, fcmToken = '') => {
  const raw = String(employeeId || '').trim();
  if (!raw) {
    throw new AppError('Employee ID is required', 400, 'VALIDATION_ERROR');
  }

  const empUpper = raw.toUpperCase();
  const user = await User.findOne({
    $or: [
      { employee_id: empUpper },
      { email: raw.toLowerCase() },
      { mobile: raw },
    ],
  });
  if (!user) {
    throw new AppError(`Employee ID ${empUpper} not found in system`, 404, 'NOT_FOUND');
  }
  if (user.status === 'inactive') {
    throw new AppError('This account is deactivated. Contact your administrator.', 403, 'FORBIDDEN');
  }

  // Check if a pending request already exists to avoid spamming admins
  const existing = await Notification.findOne({
    type: 'PASSWORD_RESET_REQUEST',
    'metadata.employee_id': user.employee_id,
    is_actioned: false,
  });
  if (existing) {
    throw new AppError('A password reset request is already pending for this Employee ID', 400, 'ALREADY_PENDING');
  }

  const requestSecret = crypto.randomBytes(24).toString('hex');
  const cleanFcmToken = fcmToken ? String(fcmToken).trim() : '';

  const notification = await Notification.create({
    title: 'Password Reset Request',
    message: `${user.name} (${user.employee_id}) requested a password reset.`,
    type: 'PASSWORD_RESET_REQUEST',
    metadata: {
      employee_id: user.employee_id,
      user_id: user._id.toString(),
      name: user.name,
      decision: 'pending',
      request_secret_hash: _sha256(requestSecret),
      ...(cleanFcmToken ? { fcm_token: cleanFcmToken } : {}),
    },
  });

  return {
    _id: notification._id,
    employee_id: user.employee_id,
    name: user.name,
    status: 'PENDING',
    request_secret: requestSecret,
    createdAt: notification.createdAt,
  };
};

const handleResetAction = async (notificationId, action, adminId) => {
  const notif = await Notification.findById(notificationId);
  if (!notif) {
    throw new AppError('Notification not found', 404, 'NOT_FOUND');
  }
  if (notif.type !== 'PASSWORD_RESET_REQUEST') {
    throw new AppError('Only password reset notifications can be actioned', 400, 'INVALID_TYPE');
  }
  if (notif.is_actioned) {
    throw new AppError('This request has already been processed', 400, 'ALREADY_PROCESSED');
  }

  const targetUserId = notif.metadata?.user_id;
  const employeeId = notif.metadata?.employee_id;
  const fcmToken = notif.metadata?.fcm_token;
  const user = await User.findById(targetUserId);

  if (!user) {
    throw new AppError('Target user not found', 404, 'NOT_FOUND');
  }

  const now = new Date();

  if (action === 'approve') {
    // Set password to default temporary password and force change on next login
    user.password_hash = 'Pass@1234';
    user.is_first_login = true;
    await user.save();

    const decisionNotif = await Notification.create({
      user_id: user._id,
      title: 'Password Reset Approved',
      message:
        'Your password reset request has been APPROVED. Please sign in with your temporary password and set a new password.',
      type: 'PASSWORD_RESET_APPROVED',
      metadata: {
        request_id: notif._id.toString(),
        employee_id: user.employee_id,
        decision: 'approved',
      },
    });

    notif.is_actioned = true;
    notif.is_read = true;
    notif.metadata = {
      ...(notif.metadata || {}),
      decision: 'approved',
      decision_notification_id: decisionNotif._id.toString(),
      decision_at: now.toISOString(),
    };
    notif.markModified('metadata');
    await notif.save();

    await ActivityLog.create({
      user_id: adminId,
      event_type: 'PASSWORD_CHANGED',
      description: `Admin approved password reset for ${user.name} (${employeeId})`,
    });

    if (fcmToken) {
      await fcmService.sendDeviceNotification(fcmToken, {
        notification: {
          title: decisionNotif.title,
          body: decisionNotif.message,
        },
        android: {
          priority: 'high',
          notification: { channelId: 'inventory_updates_channel_v2', sound: 'default' },
        },
        data: {
          type: 'PASSWORD_RESET_APPROVED',
          route: '/login',
          employee_id: user.employee_id,
          notification_id: decisionNotif._id.toString(),
        },
      }).catch(() => {});
    }
  } else if (action === 'reject') {
    const decisionNotif = await Notification.create({
      user_id: user._id,
      title: 'Password Reset Rejected',
      message: 'Your password reset request was REJECTED by the administrator.',
      type: 'PASSWORD_RESET_REJECTED',
      metadata: {
        request_id: notif._id.toString(),
        employee_id: user.employee_id,
        decision: 'rejected',
      },
    });

    notif.is_actioned = true;
    notif.is_read = true;
    notif.metadata = {
      ...(notif.metadata || {}),
      decision: 'rejected',
      decision_notification_id: decisionNotif._id.toString(),
      decision_at: now.toISOString(),
    };
    notif.markModified('metadata');
    await notif.save();

    await ActivityLog.create({
      user_id: adminId,
      event_type: 'EMPLOYEE_UPDATED',
      description: `Admin rejected password reset for ${user.name} (${employeeId})`,
    });

    if (fcmToken) {
      await fcmService.sendDeviceNotification(fcmToken, {
        notification: {
          title: decisionNotif.title,
          body: decisionNotif.message,
        },
        android: {
          priority: 'high',
          notification: { channelId: 'inventory_updates_channel_v2', sound: 'default' },
        },
        data: {
          type: 'PASSWORD_RESET_REJECTED',
          route: '/forgot-password',
          employee_id: user.employee_id,
          notification_id: decisionNotif._id.toString(),
        },
      }).catch(() => {});
    }
  } else {
    throw new AppError('Invalid action. Must be approve or reject', 400, 'INVALID_ACTION');
  }

  return _sanitizeNotification(notif.toObject(), adminId.toString());
};

const getResetRequestStatus = async (requestId, secret) => {
  if (!secret || typeof secret !== 'string') {
    throw new AppError('Missing reset request verification secret', 403, 'FORBIDDEN');
  }

  const notif = await Notification.findById(requestId).lean();
  if (!notif || notif.type !== 'PASSWORD_RESET_REQUEST') {
    throw new AppError('Password reset request not found', 404, 'NOT_FOUND');
  }

  const storedHash = notif.metadata?.request_secret_hash;
  if (!_timingSafeHexEquals(_sha256(secret.trim()), storedHash)) {
    throw new AppError('Invalid reset request secret', 403, 'FORBIDDEN');
  }

  const employeeId = notif.metadata?.employee_id || '';
  if (!notif.is_actioned) {
    return {
      request_id: notif._id.toString(),
      employee_id: employeeId,
      status: 'PENDING',
      title: 'Reset Request Pending',
      message: 'Your request has been sent to the administrator for approval.',
      created_at: notif.createdAt,
    };
  }

  const decision = notif.metadata?.decision;
  const decisionNotif = notif.metadata?.decision_notification_id
    ? await Notification.findById(notif.metadata.decision_notification_id).lean()
    : await Notification.findOne({ 'metadata.request_id': notif._id.toString() }).sort({ createdAt: -1 }).lean();

  if (decision === 'rejected') {
    return {
      request_id: notif._id.toString(),
      employee_id: employeeId,
      status: 'REJECTED',
      notification_id: decisionNotif?._id?.toString(),
      title: decisionNotif?.title || 'Password Reset Rejected',
      message: decisionNotif?.message || 'Your password reset request was REJECTED by the administrator.',
      created_at: decisionNotif?.createdAt || notif.updatedAt,
    };
  }

  return {
    request_id: notif._id.toString(),
    employee_id: employeeId,
    status: 'APPROVED',
    notification_id: decisionNotif?._id?.toString(),
    title: decisionNotif?.title || 'Password Reset Approved',
    message:
      decisionNotif?.message ||
      'Your password reset request has been APPROVED. Please sign in with your temporary password and set a new password.',
    created_at: decisionNotif?.createdAt || notif.updatedAt,
  };
};

const markAllAsRead = async (userId) => {
  await Notification.updateMany({ user_id: userId, is_read: false }, { is_read: true });
  await Notification.updateMany(
    { user_id: null, read_by: { $ne: userId } },
    { $push: { read_by: userId } }
  );
};

const markAsRead = async (id, userId) => {
  const notif = await Notification.findById(id);
  if (!notif) return;
  if (notif.user_id === null) {
    await Notification.findByIdAndUpdate(id, { $addToSet: { read_by: userId } });
  } else {
    notif.is_read = true;
    await notif.save();
  }
};

const deleteNotification = async (id, userId, role = '') => {
  const notif = await Notification.findById(id);
  if (!notif) throw new AppError('Notification not found', 404, 'NOT_FOUND');
  if (notif.user_id === null) {
    await Notification.findByIdAndUpdate(id, { $addToSet: { deleted_by: userId } });
  } else {
    const isOwner = notif.user_id.toString() === userId.toString();
    const isAdmin = ADMIN_ROLES.includes(role);
    if (!isOwner && !isAdmin) {
      throw new AppError('Not allowed to delete this notification', 403, 'FORBIDDEN');
    }
    await Notification.findByIdAndDelete(id);
  }
};

module.exports = {
  getNotificationsForUser,
  createResetRequest,
  handleResetAction,
  getResetRequestStatus,
  markAllAsRead,
  markAsRead,
  deleteNotification,
};
