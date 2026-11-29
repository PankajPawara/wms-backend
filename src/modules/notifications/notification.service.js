const Notification = require('../../models/Notification.model');
const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const AppError = require('../../utils/error.util');

const ADMIN_ROLES = ['developer', 'admin', 'acting_admin'];

const getNotificationsForUser = async (user) => {
  const isAdmin = ADMIN_ROLES.includes(user.role);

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

  // Compute read status per user for global notifications
  return notifications.map((n) => {
    if (n.user_id === null) {
      n.is_read = Boolean(n.read_by && n.read_by.some((id) => id.toString() === user._id.toString()));
    }
    return n;
  });
};

const createResetRequest = async (employeeId) => {
  const empId = employeeId.trim().toUpperCase();
  const user = await User.findOne({ employee_id: empId });
  if (!user) {
    throw new AppError(`Employee ID ${empId} not found in system`, 404, 'NOT_FOUND');
  }

  // Check if a pending request already exists to avoid spamming
  const existing = await Notification.findOne({
    type: 'PASSWORD_RESET_REQUEST',
    'metadata.employee_id': empId,
    is_actioned: false,
  });
  if (existing) {
    throw new AppError('A password reset request is already pending for this Employee ID', 400, 'ALREADY_PENDING');
  }

  const notification = await Notification.create({
    title: 'Password Reset Request',
    message: `${user.name} (${empId}) requested a password reset.`,
    type: 'PASSWORD_RESET_REQUEST',
    metadata: {
      employee_id: empId,
      user_id: user._id.toString(),
      name: user.name,
    },
  });

  return notification;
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

  const targetUserId = notif.metadata.user_id;
  const employeeId = notif.metadata.employee_id;
  const user = await User.findById(targetUserId);

  if (!user) {
    throw new AppError('Target user not found', 404, 'NOT_FOUND');
  }

  if (action === 'approve') {
    // Set password to default Pass@1234 and force change on next login
    user.password_hash = 'Pass@1234';
    user.is_first_login = true;
    await user.save();

    notif.is_actioned = true;
    notif.is_read = true;
    await notif.save();

    // Notify user
    await Notification.create({
      user_id: user._id,
      title: 'Password Reset Approved',
      message: 'Your password reset request has been APPROVED. Please sign in with your temporary password and set a new password.',
      type: 'PASSWORD_RESET_APPROVED',
    });

    await ActivityLog.create({
      user_id: adminId,
      event_type: 'PASSWORD_CHANGED',
      description: `Admin approved password reset for ${user.name} (${employeeId})`,
    });
  } else if (action === 'reject') {
    notif.is_actioned = true;
    notif.is_read = true;
    await notif.save();

    // Notify user
    await Notification.create({
      user_id: user._id,
      title: 'Password Reset Rejected',
      message: 'Your password reset request was REJECTED by the administrator.',
      type: 'PASSWORD_RESET_REJECTED',
    });

    await ActivityLog.create({
      user_id: adminId,
      event_type: 'EMPLOYEE_UPDATED',
      description: `Admin rejected password reset for ${user.name} (${employeeId})`,
    });
  } else {
    throw new AppError('Invalid action. Must be approve or reject', 400, 'INVALID_ACTION');
  }

  return notif;
};

const markAllAsRead = async (userId) => {
  // Mark personal notifications
  await Notification.updateMany({ user_id: userId, is_read: false }, { is_read: true });
  // Mark global notifications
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

const deleteNotification = async (id, userId) => {
  const notif = await Notification.findById(id);
  if (!notif) throw new AppError('Notification not found', 404);
  if (notif.user_id === null) {
    await Notification.findByIdAndUpdate(id, { $push: { deleted_by: userId } });
  } else {
    await Notification.findByIdAndDelete(id);
  }
};

module.exports = {
  getNotificationsForUser,
  createResetRequest,
  handleResetAction,
  markAllAsRead,
  markAsRead,
  deleteNotification,
};

