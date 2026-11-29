const Announcement = require('../../models/Announcement.model');
const AnnouncementReadReceipt = require('../../models/AnnouncementReadReceipt.model');
const EmployeeRequest = require('../../models/EmployeeRequest.model');
const AppError = require('../../utils/error.util');
const announcementService = require('../announcements/announcement.service');
const { ensureDueScheduledProcessed } = require('../announcements/scheduler.service');
const requestService = require('../requests/request.service');
const notificationService = require('../notifications/notification.service');

const ADMIN_ROLES = ['developer', 'admin', 'acting_admin'];
const PRIORITY_RANK = { urgent: 4, high: 3, normal: 2, low: 1 };

const _mapCommunicationItem = (item, receiptMap) => {
  const id = item._id.toString();
  const readAt = receiptMap.get(id) || null;
  return {
    id,
    source: 'communication',
    category: announcementService.normalizeCategory(item.category),
    raw_category: item.category,
    title: item.title,
    body: item.body,
    priority: announcementService.normalizePriority(item.priority),
    visibility: item.visibility || 'public',
    sender_name: item.created_by?.name || 'Administrator',
    sender_role: item.created_by?.role || 'admin',
    recipient_id: item.recipient_id?._id?.toString() || item.recipient_id?.toString() || null,
    recipient_name: item.recipient_id?.name || null,
    is_pinned: Boolean(item.is_pinned),
    is_read: Boolean(readAt),
    read_at: readAt,
    published_at: item.published_at || item.createdAt,
    expires_at: item.expires_at || null,
    event_start_at: item.event_start_at || null,
    event_end_at: item.event_end_at || null,
    attachment_url: item.attachment_url || '',
    status: item.status,
  };
};

const _mapRequestItem = (reqDoc, user, isAdmin) => {
  const id = reqDoc._id.toString();
  const userIdStr = String(user._id);
  const isOwner = String(reqDoc.sender_id?._id || reqDoc.sender_id) === userIdStr;
  const isRead = isOwner
    ? Boolean(reqDoc.read_by_sender)
    : isAdmin
      ? Boolean(reqDoc.read_by_admins && reqDoc.read_by_admins.some((x) => x.toString() === userIdStr))
      : false;
  const latestResp =
    Array.isArray(reqDoc.responses) && reqDoc.responses.length > 0
      ? reqDoc.responses[reqDoc.responses.length - 1]
      : null;

  return {
    id,
    source: 'request',
    category: 'request',
    raw_category: reqDoc.request_type,
    request_code: reqDoc.request_code,
    request_type: reqDoc.request_type,
    request_status: reqDoc.status,
    title: reqDoc.subject,
    body: latestResp ? `${reqDoc.message}\n\nLatest response: ${latestResp.message}` : reqDoc.message,
    priority: reqDoc.priority || 'normal',
    visibility: 'personal',
    sender_id: reqDoc.sender_id?._id?.toString() || reqDoc.sender_id?.toString(),
    sender_name: reqDoc.sender_id?.name || 'Employee',
    sender_employee_id: reqDoc.sender_id?.employee_id || '',
    attendance_date: reqDoc.attendance_date || null,
    responses_count: Array.isArray(reqDoc.responses) ? reqDoc.responses.length : 0,
    responses: reqDoc.responses || [],
    is_pinned: false,
    is_read: isRead,
    read_at: isRead ? reqDoc.updatedAt : null,
    published_at: reqDoc.updatedAt || reqDoc.createdAt,
  };
};

const _mapLegacyNotification = (notif) => {
  const rawType = notif.type || 'GENERAL';
  let category = 'update';
  if (rawType.startsWith('PASSWORD_RESET')) category = 'request';
  else if (rawType === 'ANNOUNCEMENT') category = 'announcement';
  else if (rawType === 'GENERAL') category = 'notice';

  return {
    id: notif._id.toString(),
    source: 'notification',
    category,
    raw_category: rawType,
    title: notif.title,
    body: notif.message,
    priority: rawType === 'PASSWORD_RESET_REQUEST' ? 'high' : 'normal',
    visibility: notif.user_id ? 'personal' : 'public',
    sender_name: notif.metadata?.name || 'System',
    is_pinned: false,
    is_read: Boolean(notif.is_read),
    is_actioned: Boolean(notif.is_actioned),
    metadata: notif.metadata || {},
    published_at: notif.createdAt,
  };
};

const getUnifiedFeed = async (
  user,
  { category = 'all', priority = '', unreadOnly = false, q = '', sort = 'newest', page = 1, limit = 40 } = {}
) => {
  await ensureDueScheduledProcessed();
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const now = new Date();
  const userId = user._id;

  const commFilter = {
    status: 'published',
    $and: [
      { $or: [{ expires_at: null }, { expires_at: { $gt: now } }] },
      { $or: [{ visibility: 'public' }, { visibility: { $exists: false } }, { visibility: 'personal', recipient_id: userId }] },
    ],
  };
  const reqFilter = isAdmin
    ? { dismissed_by: { $ne: userId } }
    : { sender_id: userId, dismissed_by: { $ne: userId } };

  const [comms, receipts, requests, legacyNotifications] = await Promise.all([
    Announcement.find(commFilter)
      .populate('created_by', 'name role')
      .populate('recipient_id', 'name employee_id')
      .sort({ is_pinned: -1, published_at: -1 })
      .limit(200)
      .lean(),
    AnnouncementReadReceipt.find({ employee_id: userId })
      .select('announcement_id read_at dismissed_at')
      .lean(),
    EmployeeRequest.find(reqFilter)
      .populate('sender_id', 'name employee_id role')
      .sort({ updatedAt: -1 })
      .limit(150)
      .lean(),
    notificationService.getNotificationsForUser(user),
  ]);

  const dismissedCommSet = new Set(
    receipts.filter((r) => Boolean(r.dismissed_at)).map((r) => r.announcement_id.toString())
  );
  const receiptMap = new Map(receipts.map((r) => [r.announcement_id.toString(), r.read_at]));
  const commItems = comms
    .filter((c) => !dismissedCommSet.has(c._id.toString()))
    .map((c) => _mapCommunicationItem(c, receiptMap));

  // Avoid duplicate items if legacy ANNOUNCEMENT matches an Announcement title already in commItems
  const commTitleSet = new Set(commItems.map((c) => `${c.title}::${c.body.slice(0, 60)}`));
  const legacyItems = legacyNotifications
    .filter((n) => !(n.type === 'ANNOUNCEMENT' && commTitleSet.has(`${n.title}::${String(n.message || '').slice(0, 60)}`)))
    .map(_mapLegacyNotification);

  // Deduplicate login-screen password reset EmployeeRequests that are already shown via PASSWORD_RESET_REQUEST
  const legacyNotifIdSet = new Set(legacyItems.map((n) => n.id));
  const reqItems = requests
    .filter((r) => !(r.linked_notification_id && legacyNotifIdSet.has(r.linked_notification_id.toString())))
    .map((r) => _mapRequestItem(r, user, isAdmin));

  const allItems = [...commItems, ...reqItems, ...legacyItems];

  const unreadByCategory = {
    announcement: 0,
    notice: 0,
    update: 0,
    event: 0,
    request: 0,
  };
  for (const item of allItems) {
    if (!item.is_read && unreadByCategory[item.category] !== undefined) {
      unreadByCategory[item.category] += 1;
    }
  }
  const totalUnread = Object.values(unreadByCategory).reduce((a, b) => a + b, 0);
  const pendingRequestsCount =
    reqItems.filter((r) => ['new', 'in_review'].includes(r.request_status)).length +
    legacyItems.filter((n) => n.raw_category === 'PASSWORD_RESET_REQUEST' && !n.is_actioned).length;

  let filtered = allItems;
  if (category && category !== 'all') {
    filtered = filtered.filter((item) => item.category === category);
  }
  if (priority && ['low', 'normal', 'high', 'urgent'].includes(priority)) {
    filtered = filtered.filter((item) => item.priority === priority);
  }
  if (unreadOnly === true || unreadOnly === 'true') {
    filtered = filtered.filter((item) => !item.is_read);
  }
  if (q && String(q).trim()) {
    const queryLower = String(q).trim().toLowerCase();
    filtered = filtered.filter(
      (item) =>
        String(item.title || '').toLowerCase().includes(queryLower) ||
        String(item.body || '').toLowerCase().includes(queryLower) ||
        String(item.sender_name || '').toLowerCase().includes(queryLower) ||
        String(item.request_code || '').toLowerCase().includes(queryLower)
    );
  }

  filtered.sort((a, b) => {
    if (a.is_pinned !== b.is_pinned) return a.is_pinned ? -1 : 1;
    if (sort === 'priority') {
      const diff = (PRIORITY_RANK[b.priority] || 2) - (PRIORITY_RANK[a.priority] || 2);
      if (diff !== 0) return diff;
    }
    return new Date(b.published_at || 0).getTime() - new Date(a.published_at || 0).getTime();
  });

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 40));
  const paged = filtered.slice((pageNum - 1) * limitNum, pageNum * limitNum);

  return {
    items: paged,
    total: filtered.length,
    page: pageNum,
    limit: limitNum,
    unread_count: totalUnread,
    unread_by_category: unreadByCategory,
    pending_requests_count: pendingRequestsCount,
  };
};

const markRead = async (source, id, user) => {
  const isAdmin = ADMIN_ROLES.includes(user.role);
  if (source === 'communication') {
    return announcementService.markReadForEmployee(id, user._id, isAdmin);
  }
  if (source === 'request') {
    return requestService.markRequestRead(id, user);
  }
  if (source === 'notification') {
    await notificationService.markAsRead(id, user._id);
    return { id, is_read: true };
  }
  throw new AppError('Invalid communication source', 400, 'VALIDATION_ERROR');
};

const markBatchRead = async (items, user) => {
  let processed = 0;
  for (const entry of items || []) {
    if (!entry || !entry.source || !entry.id) continue;
    try {
      await markRead(entry.source, entry.id, user);
      processed += 1;
    } catch (_) {
      // Ignore deleted/invalid items during offline replay
    }
  }
  return { processed };
};

const markAllRead = async (user) => {
  const now = new Date();
  const commFilter = {
    status: 'published',
    $and: [
      { $or: [{ expires_at: null }, { expires_at: { $gt: now } }] },
      { $or: [{ visibility: 'public' }, { visibility: { $exists: false } }, { visibility: 'personal', recipient_id: user._id }] },
    ],
  };

  const comms = await Announcement.find(commFilter).select('_id').lean();
  if (comms.length > 0) {
    const ops = comms.map((c) => ({
      updateOne: {
        filter: { announcement_id: c._id, employee_id: user._id },
        update: { $setOnInsert: { read_at: now } },
        upsert: true,
      },
    }));
    await AnnouncementReadReceipt.bulkWrite(ops, { ordered: false }).catch(() => {});
  }

  const isAdmin = ADMIN_ROLES.includes(user.role);
  await EmployeeRequest.updateMany({ sender_id: user._id, read_by_sender: false }, { $set: { read_by_sender: true } });
  if (isAdmin) {
    await EmployeeRequest.updateMany({ read_by_admins: { $ne: user._id } }, { $addToSet: { read_by_admins: user._id } });
  }
  await notificationService.markAllAsRead(user._id);

  return { success: true };
};

const dismissItem = async (source, id, user) => {
  const isAdmin = ADMIN_ROLES.includes(user.role);
  if (source === 'notification') {
    await notificationService.deleteNotification(id, user._id, user.role);
    return { deleted: true, source, id };
  }
  if (source === 'communication') {
    const comm = await Announcement.findById(id).lean();
    if (!comm) throw new AppError('Communication not found', 404, 'NOT_FOUND');
    const isRecipient = comm.recipient_id && String(comm.recipient_id) === String(user._id);
    if (comm.visibility === 'personal' && !isRecipient && !isAdmin) {
      throw new AppError('Access denied', 403, 'FORBIDDEN');
    }
    const now = new Date();
    await AnnouncementReadReceipt.findOneAndUpdate(
      { announcement_id: id, employee_id: user._id },
      { $set: { dismissed_at: now }, $setOnInsert: { read_at: now } },
      { upsert: true, new: true }
    );
    return { deleted: true, source, id };
  }
  if (source === 'request') {
    const reqDoc = await EmployeeRequest.findById(id).lean();
    if (!reqDoc) throw new AppError('Request not found', 404, 'NOT_FOUND');
    const isOwner = String(reqDoc.sender_id) === String(user._id);
    if (!isOwner && !isAdmin) {
      throw new AppError('Access denied', 403, 'FORBIDDEN');
    }
    const update = { $addToSet: { dismissed_by: user._id } };
    if (isOwner) update.$set = { read_by_sender: true };
    if (isAdmin) update.$addToSet.read_by_admins = user._id;
    await EmployeeRequest.updateOne({ _id: id }, update);
    return { deleted: true, source, id };
  }
  throw new AppError('Invalid communication source', 400, 'VALIDATION_ERROR');
};

module.exports = {
  getUnifiedFeed,
  markRead,
  markBatchRead,
  markAllRead,
  dismissItem,
};
