const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const { signToken } = require('../../utils/jwt.util');
const AppError = require('../../utils/error.util');

const login = async ({ employee_id, password, platform = '' }) => {
  const normalized = String(employee_id).trim();
  const user = await User.findOne({
    $or: [
      { employee_id: normalized.toUpperCase() },
      { email: normalized.toLowerCase() },
      { mobile: normalized },
    ],
  }).select('+password_hash');

  if (!user) {
    throw new AppError('Invalid Employee ID or password', 401, 'UNAUTHORIZED');
  }

  if (user.status === 'inactive') {
    throw new AppError('Your account is deactivated. Contact admin.', 403, 'FORBIDDEN');
  }

  const isPasswordCorrect = await user.comparePassword(password);
  if (!isPasswordCorrect) {
    throw new AppError('Invalid Employee ID or password', 401, 'UNAUTHORIZED');
  }

  const now = new Date();
  user.last_login_at = now;
  user.last_seen_at = now;
  if (platform) {
    user.last_device_platform = String(platform).trim().slice(0, 32);
  }
  await user.save();

  const token = signToken({ id: user._id, role: user.role, employee_id: user.employee_id });

  await ActivityLog.create({
    user_id: user._id,
    event_type: 'LOGIN',
    description: `${user.name} logged in`,
    metadata: platform ? { platform } : {},
  });

  return { token, user, is_first_login: user.is_first_login };
};

const changePassword = async (userId, { current_password, new_password }) => {
  const user = await User.findById(userId).select('+password_hash');
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');

  const isCorrect = await user.comparePassword(current_password);
  if (!isCorrect) {
    throw new AppError('Current password is incorrect', 400, 'VALIDATION_ERROR');
  }

  if (current_password === new_password) {
    throw new AppError('New password must be different from current password', 400, 'VALIDATION_ERROR');
  }

  user.password_hash = new_password; // pre-save hook will hash it
  user.is_first_login = false;
  await user.save();

  await ActivityLog.create({
    user_id: user._id,
    event_type: 'PASSWORD_CHANGED',
    description: `${user.name} changed their password`,
  });

  return user;
};

const getMe = async (userId) => {
  const user = await User.findById(userId);
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
  return user;
};

const updateMe = async (userId, payload) => {
  // Explicitly allowlist editable self-service profile fields (never role, status, employee_id)
  const allowed = {};
  if (payload.name !== undefined) allowed.name = payload.name;
  if (payload.mobile !== undefined) allowed.mobile = payload.mobile;
  if (payload.email !== undefined) allowed.email = payload.email;
  if (payload.address !== undefined) allowed.address = payload.address;

  const user = await User.findByIdAndUpdate(userId, { $set: allowed }, { new: true, runValidators: true });
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');

  await ActivityLog.create({
    user_id: user._id,
    event_type: 'EMPLOYEE_UPDATED',
    description: `${user.name} updated their personal profile`,
  });
  return user;
};

const heartbeat = async (userId, platform = '') => {
  const update = { last_seen_at: new Date() };
  if (platform) update.last_device_platform = String(platform).trim().slice(0, 32);
  await User.updateOne({ _id: userId }, { $set: update });
  return { server_time: new Date().toISOString() };
};

const logout = async (userId) => {
  await User.updateOne({ _id: userId }, { $set: { last_seen_at: new Date(Date.now() - 10 * 60 * 1000) } });
  await ActivityLog.create({
    user_id: userId,
    event_type: 'LOGOUT',
    description: 'User logged out',
  });
};

module.exports = { login, changePassword, getMe, updateMe, heartbeat, logout };
