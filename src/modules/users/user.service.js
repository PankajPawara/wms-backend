const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const AppError = require('../../utils/error.util');
const { escapeRegex, buildSafeSort } = require('../../middleware/sanitize.middleware');

const ONLINE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes heartbeat window
const RECENTLY_ACTIVE_WINDOW_MS = 60 * 60 * 1000; // 1 hour window

const getAllUsers = async ({ page = 1, limit = 50, search = '', status = '', role = '', sortBy = 'createdAt', sortOrder = 'desc' }) => {
  const query = { role: { $ne: 'developer' } };
  if (search) {
    const safeSearch = escapeRegex(search);
    query.$or = [
      { name: { $regex: safeSearch, $options: 'i' } },
      { employee_id: { $regex: safeSearch, $options: 'i' } },
      { mobile: { $regex: safeSearch, $options: 'i' } },
    ];
  }
  if (status && ['active', 'inactive'].includes(status)) query.status = status;
  if (role && ['admin', 'acting_admin', 'picker', 'checker', 'stock_manager'].includes(role)) {
    query.role = role;
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (safePage - 1) * safeLimit;
  const sort = buildSafeSort(sortBy, sortOrder, ['name', 'employee_id', 'role', 'status', 'createdAt', 'last_seen_at'], 'createdAt');

  const [users, total] = await Promise.all([
    User.find(query).sort(sort).skip(skip).limit(safeLimit).lean(),
    User.countDocuments(query),
  ]);

  const now = Date.now();
  const enriched = users.map((u) => {
    const seenAt = u.last_seen_at ? new Date(u.last_seen_at).getTime() : 0;
    return {
      ...u,
      is_online: u.status === 'active' && seenAt > 0 && now - seenAt <= ONLINE_WINDOW_MS,
    };
  });

  return { users: enriched, total, page: safePage, limit: safeLimit };
};

const getUserById = async (id) => {
  const user = await User.findById(id).lean();
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
  const seenAt = user.last_seen_at ? new Date(user.last_seen_at).getTime() : 0;
  return {
    ...user,
    is_online: user.status === 'active' && seenAt > 0 && Date.now() - seenAt <= ONLINE_WINDOW_MS,
  };
};

const createUser = async (data, actor) => {
  if (data.role === 'developer' && actor.role !== 'developer') {
    throw new AppError('Only developer can assign developer role', 403, 'FORBIDDEN');
  }
  const temporaryPassword = data.temporary_password || 'Pass@1234';
  const user = await User.create({
    employee_id: data.employee_id,
    name: data.name,
    mobile: data.mobile,
    email: data.email,
    address: data.address || '',
    role: data.role || 'picker',
    password_hash: temporaryPassword,
    is_first_login: true,
  });

  await ActivityLog.create({
    user_id: actor._id,
    event_type: 'EMPLOYEE_CREATED',
    description: `Employee ${user.employee_id} created (${user.role})`,
    metadata: { employee_id: user.employee_id, role: user.role },
  });
  return user;
};

const updateUser = async (id, data, actor) => {
  const target = await User.findById(id);
  if (!target) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (data.role === 'developer' && actor.role !== 'developer') {
    throw new AppError('Only developer can assign developer role', 403, 'FORBIDDEN');
  }
  if (target.role === 'developer' && actor.role !== 'developer') {
    throw new AppError('Cannot modify developer account', 403, 'FORBIDDEN');
  }

  const allowed = {};
  ['employee_id', 'name', 'mobile', 'email', 'address', 'role', 'status'].forEach((k) => {
    if (data[k] !== undefined) allowed[k] = data[k];
  });

  const user = await User.findByIdAndUpdate(id, { $set: allowed }, { new: true, runValidators: true });
  await ActivityLog.create({
    user_id: actor._id,
    event_type: 'EMPLOYEE_UPDATED',
    description: `Employee ${user.employee_id} updated`,
    metadata: { employee_id: user.employee_id, updated_fields: Object.keys(allowed) },
  });
  return user;
};

const updateUserStatus = async (id, status, adminId) => {
  const target = await User.findById(id);
  if (!target) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (target.role === 'developer') {
    throw new AppError('Cannot change developer account status', 403, 'FORBIDDEN');
  }

  const update = { status };
  if (status === 'inactive') {
    update.last_seen_at = null;
  }
  const user = await User.findByIdAndUpdate(id, { $set: update }, { new: true });
  const eventType = status === 'inactive' ? 'EMPLOYEE_DEACTIVATED' : 'EMPLOYEE_UPDATED';
  await ActivityLog.create({
    user_id: adminId,
    event_type: eventType,
    description: `Employee ${user.employee_id} status set to ${status}`,
    metadata: { employee_id: user.employee_id, status },
  });
  return user;
};

const resetUserPassword = async (id, adminId) => {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (user.role === 'developer') {
    throw new AppError('Cannot reset developer password here', 403, 'FORBIDDEN');
  }

  user.password_hash = 'Pass@1234';
  user.is_first_login = true;
  await user.save();

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'PASSWORD_CHANGED',
    description: `Admin reset password for ${user.employee_id}`,
    metadata: { employee_id: user.employee_id },
  });
  return user;
};

const deleteUser = async (id) => {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found', 404, 'NOT_FOUND');
  if (['admin', 'developer'].includes(user.role)) {
    throw new AppError('Cannot delete admin/developer account', 403, 'FORBIDDEN');
  }
  await User.findByIdAndDelete(id);
};

const getStats = async () => {
  const baseQuery = { role: { $ne: 'developer' } };
  const now = Date.now();
  const onlineSince = new Date(now - ONLINE_WINDOW_MS);
  const recentSince = new Date(now - RECENTLY_ACTIVE_WINDOW_MS);

  const [total, active, inactive, adminCount, actingAdminCount, pickerCount, checkerCount, stockManagerCount, onlineNow, recentlyActive] = await Promise.all([
    User.countDocuments(baseQuery),
    User.countDocuments({ ...baseQuery, status: 'active' }),
    User.countDocuments({ ...baseQuery, status: 'inactive' }),
    User.countDocuments({ ...baseQuery, role: 'admin' }),
    User.countDocuments({ ...baseQuery, role: 'acting_admin' }),
    User.countDocuments({ ...baseQuery, role: 'picker' }),
    User.countDocuments({ ...baseQuery, role: 'checker' }),
    User.countDocuments({ ...baseQuery, role: 'stock_manager' }),
    User.countDocuments({ ...baseQuery, status: 'active', last_seen_at: { $gte: onlineSince } }),
    User.countDocuments({ ...baseQuery, status: 'active', last_seen_at: { $gte: recentSince } }),
  ]);

  return {
    total,
    active,
    inactive,
    adminCount: adminCount + actingAdminCount,
    pickerCount,
    checkerCount,
    stockManagerCount,
    onlineNow,
    recentlyActive,
    presenceWindowSeconds: ONLINE_WINDOW_MS / 1000,
  };
};

const getPresence = async () => {
  const now = Date.now();
  const onlineSince = new Date(now - ONLINE_WINDOW_MS);
  const recentSince = new Date(now - RECENTLY_ACTIVE_WINDOW_MS);

  const [stats, onlineUsers, recentUsers] = await Promise.all([
    getStats(),
    User.find({ role: { $ne: 'developer' }, status: 'active', last_seen_at: { $gte: onlineSince } })
      .select('employee_id name role last_seen_at last_login_at last_device_platform')
      .sort({ last_seen_at: -1 })
      .lean(),
    User.find({ role: { $ne: 'developer' }, last_seen_at: { $ne: null } })
      .select('employee_id name role status last_seen_at last_login_at last_device_platform')
      .sort({ last_seen_at: -1 })
      .limit(20)
      .lean(),
  ]);

  return {
    ...stats,
    online_users: onlineUsers,
    recent_users: recentUsers.filter((u) => !u.last_seen_at || new Date(u.last_seen_at) <= recentSince || onlineUsers.every((o) => o._id.toString() !== u._id.toString())).slice(0, 15),
  };
};

module.exports = {
  getAllUsers,
  getUserById,
  createUser,
  updateUser,
  updateUserStatus,
  resetUserPassword,
  deleteUser,
  getStats,
  getPresence,
};
