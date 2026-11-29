const Announcement = require('../../models/Announcement.model');
const AnnouncementReadReceipt = require('../../models/AnnouncementReadReceipt.model');
const ActivityLog = require('../../models/ActivityLog.model');
const User = require('../../models/User.model');
const AppError = require('../../utils/error.util');
const { dispatchPushIdempotently, ensureDueScheduledProcessed } = require('./scheduler.service');

const ADMIN_ROLES = ['developer', 'admin', 'acting_admin'];
const VALID_CATEGORIES = ['announcement', 'notice', 'update', 'event', 'request', 'location'];
const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent', 'important'];

const normalizeCategory = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (val === 'location') return 'update';
  return VALID_CATEGORIES.includes(val) ? val : 'announcement';
};

const normalizePriority = (raw) => {
  const val = String(raw || '').toLowerCase().trim();
  if (val === 'important') return 'high';
  return ['low', 'normal', 'high', 'urgent'].includes(val) ? val : 'normal';
};

const validateDates = ({ scheduleForLater, publishAtRaw, expiresAtRaw, eventStartRaw, eventEndRaw, category }) => {
  const now = new Date();
  let publishAt = null;
  let expiresAt = null;
  let eventStartAt = null;
  let eventEndAt = null;

  if (publishAtRaw) {
    publishAt = new Date(publishAtRaw);
    if (Number.isNaN(publishAt.getTime())) {
      throw new AppError('Invalid publish_at date/time', 400, 'VALIDATION_ERROR');
    }
    if (scheduleForLater && publishAt.getTime() <= now.getTime()) {
      throw new AppError('Scheduled publish date and time must be in the future.', 400, 'PAST_SCHEDULE_NOT_ALLOWED');
    }
  } else if (scheduleForLater) {
    throw new AppError('publish_at date/time is required when scheduling for later.', 400, 'VALIDATION_ERROR');
  }

  if (expiresAtRaw) {
    expiresAt = new Date(expiresAtRaw);
    if (Number.isNaN(expiresAt.getTime())) {
      throw new AppError('Invalid expires_at date/time', 400, 'VALIDATION_ERROR');
    }
    const baseTime = publishAt || now;
    if (expiresAt.getTime() <= baseTime.getTime()) {
      throw new AppError('Expiry date/time must be after publish time.', 400, 'VALIDATION_ERROR');
    }
  }

  if (eventStartRaw) {
    eventStartAt = new Date(eventStartRaw);
    if (Number.isNaN(eventStartAt.getTime())) {
      throw new AppError('Invalid event_start_at date/time', 400, 'VALIDATION_ERROR');
    }
  }
  if (eventEndRaw) {
    eventEndAt = new Date(eventEndRaw);
    if (Number.isNaN(eventEndAt.getTime())) {
      throw new AppError('Invalid event_end_at date/time', 400, 'VALIDATION_ERROR');
    }
    if (eventStartAt && eventEndAt.getTime() < eventStartAt.getTime()) {
      throw new AppError('Event end date/time cannot be before start date/time.', 400, 'VALIDATION_ERROR');
    }
  }

  if (category === 'event' && eventStartRaw && !eventStartAt) {
    throw new AppError('Invalid event start date/time.', 400, 'VALIDATION_ERROR');
  }

  return { publishAt, expiresAt, eventStartAt, eventEndAt };
};

const getPublishedForEmployee = async (userId, { category = '', priority = '', page = 1, limit = 50 } = {}) => {
  await ensureDueScheduledProcessed();
  const now = new Date();
  const filter = {
    status: 'published',
    $and: [
      { $or: [{ expires_at: null }, { expires_at: { $gt: now } }] },
      { $or: [{ visibility: 'public' }, { visibility: { $exists: false } }, { visibility: 'personal', recipient_id: userId }] },
    ],
  };

  if (category && VALID_CATEGORIES.includes(category)) {
    filter.category = category === 'update' ? { $in: ['update', 'location'] } : category;
  }
  if (priority && VALID_PRIORITIES.includes(priority)) {
    filter.priority = priority === 'high' ? { $in: ['high', 'important'] } : priority;
  }

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

  const [items, total, receipts] = await Promise.all([
    Announcement.find(filter)
      .populate('created_by', 'name role')
      .populate('recipient_id', 'name employee_id')
      .sort({ is_pinned: -1, published_at: -1, createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    Announcement.countDocuments(filter),
    AnnouncementReadReceipt.find({ employee_id: userId }).select('announcement_id read_at').lean(),
  ]);

  const receiptMap = new Map(receipts.map((r) => [r.announcement_id.toString(), r.read_at]));
  const mapped = items.map((item) => {
    const readAt = receiptMap.get(item._id.toString()) || null;
    return {
      ...item,
      normalized_category: normalizeCategory(item.category),
      normalized_priority: normalizePriority(item.priority),
      is_read: Boolean(readAt),
      read_at: readAt,
    };
  });

  return { items: mapped, total, page: pageNum, limit: limitNum };
};

const markReadForEmployee = async (announcementId, userId, isAdmin = false) => {
  const item = await Announcement.findById(announcementId).lean();
  if (!item || (!isAdmin && item.status !== 'published')) {
    throw new AppError('Announcement not found', 404, 'NOT_FOUND');
  }
  if (!isAdmin && item.visibility === 'personal' && String(item.recipient_id) !== String(userId)) {
    throw new AppError('Access denied', 403, 'FORBIDDEN');
  }

  const receipt = await AnnouncementReadReceipt.findOneAndUpdate(
    { announcement_id: announcementId, employee_id: userId },
    { $setOnInsert: { read_at: new Date() } },
    { upsert: true, new: true }
  );
  return { announcement_id: announcementId, is_read: true, read_at: receipt.read_at };
};

const getByIdForUser = async (announcementId, user) => {
  const isAdmin = ADMIN_ROLES.includes(user.role);
  const item = await Announcement.findById(announcementId)
    .populate('created_by', 'name role')
    .populate('recipient_id', 'name employee_id')
    .lean();

  if (!item) throw new AppError('Communication not found', 404, 'NOT_FOUND');
  if (!isAdmin) {
    if (item.status !== 'published') throw new AppError('Communication not found', 404, 'NOT_FOUND');
    if (item.visibility === 'personal' && String(item.recipient_id?._id || item.recipient_id) !== String(user._id)) {
      throw new AppError('Access denied', 403, 'FORBIDDEN');
    }
  }

  if (item.status === 'published') {
    const receipt = await markReadForEmployee(announcementId, user._id, isAdmin);
    return {
      ...item,
      normalized_category: normalizeCategory(item.category),
      normalized_priority: normalizePriority(item.priority),
      is_read: true,
      read_at: receipt.read_at,
    };
  }
  return item;
};

const getAllAdmin = async ({ status = '', category = '', priority = '', visibility = '', page = 1, limit = 50 } = {}) => {
  await ensureDueScheduledProcessed();
  const filter = {};
  if (status && ['draft', 'scheduled', 'published', 'cancelled', 'archived'].includes(status)) filter.status = status;
  if (category && VALID_CATEGORIES.includes(category)) {
    filter.category = category === 'update' ? { $in: ['update', 'location'] } : category;
  }
  if (priority && VALID_PRIORITIES.includes(priority)) {
    filter.priority = priority === 'high' ? { $in: ['high', 'important'] } : priority;
  }
  if (visibility && ['public', 'personal'].includes(visibility)) filter.visibility = visibility;

  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));

  const [items, total] = await Promise.all([
    Announcement.find(filter)
      .populate('created_by', 'name employee_id role')
      .populate('recipient_id', 'name employee_id role')
      .sort({ is_pinned: -1, publish_at: -1, createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    Announcement.countDocuments(filter),
  ]);

  return { items, total, page: pageNum, limit: limitNum };
};

const createAnnouncement = async (payload, adminId) => {
  const category = VALID_CATEGORIES.includes(payload.category) ? payload.category : 'announcement';
  const priority = normalizePriority(payload.priority);
  const visibility = payload.visibility === 'personal' ? 'personal' : 'public';
  let recipientId = null;

  if (visibility === 'personal') {
    if (!payload.recipient_id) {
      throw new AppError('Recipient employee is required for personal communication.', 400, 'VALIDATION_ERROR');
    }
    const recipient = await User.findById(payload.recipient_id).select('_id status').lean();
    if (!recipient) {
      throw new AppError('Selected recipient user not found.', 404, 'NOT_FOUND');
    }
    recipientId = recipient._id;
  }

  const scheduleForLater = Boolean(payload.schedule_for_later || (payload.publish_mode === 'schedule'));
  const publishNow = !scheduleForLater && payload.publish_now !== false && payload.publish_mode !== 'draft';
  const sendPush = Boolean(payload.send_push);

  const { publishAt, expiresAt, eventStartAt, eventEndAt } = validateDates({
    scheduleForLater,
    publishAtRaw: payload.publish_at,
    expiresAtRaw: payload.expires_at,
    eventStartRaw: payload.event_start_at,
    eventEndRaw: payload.event_end_at,
    category,
  });

  const status = scheduleForLater ? 'scheduled' : (publishNow ? 'published' : 'draft');

  const announcement = await Announcement.create({
    title: String(payload.title || '').trim(),
    body: String(payload.body || '').trim(),
    category,
    priority,
    visibility,
    recipient_id: recipientId,
    status,
    is_pinned: Boolean(payload.is_pinned),
    created_by: adminId,
    publish_at: scheduleForLater ? publishAt : (publishNow ? new Date() : null),
    published_at: publishNow ? new Date() : null,
    expires_at: expiresAt,
    event_start_at: eventStartAt,
    event_end_at: eventEndAt,
    send_push: sendPush,
    attachment_url: String(payload.attachment_url || '').trim(),
  });

  await ActivityLog.create({
    user_id: adminId,
    event_type: scheduleForLater
      ? 'ANNOUNCEMENT_SCHEDULED'
      : (publishNow ? 'ANNOUNCEMENT_PUBLISHED' : 'ANNOUNCEMENT_CREATED'),
    description: `${scheduleForLater ? 'Scheduled' : (publishNow ? 'Published' : 'Created draft')} ${visibility} ${category}: ${announcement.title}`,
  }).catch(() => {});

  if (publishNow && sendPush) {
    await dispatchPushIdempotently(announcement._id);
  }

  return Announcement.findById(announcement._id)
    .populate('created_by', 'name employee_id role')
    .populate('recipient_id', 'name employee_id role')
    .lean();
};

const updateAnnouncement = async (id, payload, adminId) => {
  const existing = await Announcement.findById(id);
  if (!existing) throw new AppError('Communication not found', 404, 'NOT_FOUND');

  const allowed = {};
  if (payload.title !== undefined) allowed.title = String(payload.title).trim();
  if (payload.body !== undefined) allowed.body = String(payload.body).trim();
  if (payload.category && VALID_CATEGORIES.includes(payload.category)) allowed.category = payload.category;
  if (payload.priority !== undefined) allowed.priority = normalizePriority(payload.priority);
  if (payload.is_pinned !== undefined) allowed.is_pinned = Boolean(payload.is_pinned);
  if (payload.attachment_url !== undefined) allowed.attachment_url = String(payload.attachment_url || '').trim();
  if (payload.send_push !== undefined) allowed.send_push = Boolean(payload.send_push);

  if (payload.visibility !== undefined) {
    allowed.visibility = payload.visibility === 'personal' ? 'personal' : 'public';
    if (allowed.visibility === 'public') {
      allowed.recipient_id = null;
    } else if (payload.recipient_id) {
      const recipient = await User.findById(payload.recipient_id).select('_id').lean();
      if (!recipient) throw new AppError('Selected recipient not found.', 404, 'NOT_FOUND');
      allowed.recipient_id = recipient._id;
    } else if (!existing.recipient_id) {
      throw new AppError('Recipient is required for personal communication.', 400, 'VALIDATION_ERROR');
    }
  } else if (payload.recipient_id && existing.visibility === 'personal') {
    const recipient = await User.findById(payload.recipient_id).select('_id').lean();
    if (!recipient) throw new AppError('Selected recipient not found.', 404, 'NOT_FOUND');
    allowed.recipient_id = recipient._id;
  }

  const requestedMode = payload.publish_mode;
  const nextScheduleFlag = payload.schedule_for_later === true || requestedMode === 'schedule';
  const switchToPublishNow = requestedMode === 'now' && existing.status !== 'published';
  const switchToDraft = requestedMode === 'draft' && existing.status === 'scheduled';
  const nextCategory = allowed.category || existing.category;

  if (switchToPublishNow) {
    const now = new Date();
    allowed.status = 'published';
    allowed.published_at = now;
    allowed.publish_at = now;
  } else if (switchToDraft) {
    allowed.status = 'draft';
    allowed.publish_at = null;
  } else if (payload.publish_at !== undefined || payload.expires_at !== undefined || payload.event_start_at !== undefined || payload.event_end_at !== undefined || nextScheduleFlag) {
    const treatAsScheduled = nextScheduleFlag || (existing.status === 'scheduled' && requestedMode !== 'now' && requestedMode !== 'draft');
    const { publishAt, expiresAt, eventStartAt, eventEndAt } = validateDates({
      scheduleForLater: treatAsScheduled,
      publishAtRaw: payload.publish_at ?? (treatAsScheduled ? existing.publish_at : null),
      expiresAtRaw: payload.expires_at !== undefined ? payload.expires_at : existing.expires_at,
      eventStartRaw: payload.event_start_at !== undefined ? payload.event_start_at : existing.event_start_at,
      eventEndRaw: payload.event_end_at !== undefined ? payload.event_end_at : existing.event_end_at,
      category: nextCategory,
    });
    if (payload.publish_at !== undefined || nextScheduleFlag) {
      allowed.publish_at = publishAt;
      if (existing.status !== 'published') allowed.status = 'scheduled';
    }
    if (payload.expires_at !== undefined) allowed.expires_at = expiresAt;
    if (payload.event_start_at !== undefined) allowed.event_start_at = eventStartAt;
    if (payload.event_end_at !== undefined) allowed.event_end_at = eventEndAt;
  }

  allowed.updated_by = adminId;
  const updated = await Announcement.findByIdAndUpdate(id, { $set: allowed }, { new: true, runValidators: true })
    .populate('created_by', 'name employee_id role')
    .populate('recipient_id', 'name employee_id role')
    .lean();

  await ActivityLog.create({
    user_id: adminId,
    event_type: switchToPublishNow ? 'ANNOUNCEMENT_PUBLISHED' : 'ANNOUNCEMENT_CREATED',
    description: `${switchToPublishNow ? 'Published' : 'Updated'} communication: ${updated.title}`,
  }).catch(() => {});

  if (switchToPublishNow && (allowed.send_push ?? existing.send_push)) {
    await dispatchPushIdempotently(updated._id);
  }

  return updated;
};

const publishAnnouncement = async (id, { send_push = false } = {}, adminId) => {
  const now = new Date();
  const announcement = await Announcement.findOneAndUpdate(
    { _id: id, status: { $in: ['draft', 'scheduled'] } },
    {
      $set: {
        status: 'published',
        published_at: now,
        publish_at: now,
        updated_by: adminId,
        ...(send_push ? { send_push: true } : {}),
      },
    },
    { new: true }
  );

  if (!announcement) {
    const exists = await Announcement.findById(id).lean();
    if (!exists) throw new AppError('Announcement not found', 404, 'NOT_FOUND');
    if (exists.status === 'published') return exists; // idempotent return
    throw new AppError(`Cannot publish item in status ${exists.status}`, 400, 'INVALID_STATUS');
  }

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'ANNOUNCEMENT_PUBLISHED',
    description: `Published announcement: ${announcement.title}`,
  }).catch(() => {});

  if (send_push || announcement.send_push) {
    await dispatchPushIdempotently(announcement._id);
  }
  return announcement;
};

const cancelScheduledAnnouncement = async (id, adminId) => {
  const announcement = await Announcement.findOneAndUpdate(
    { _id: id, status: { $in: ['scheduled', 'draft'] } },
    { $set: { status: 'cancelled', updated_by: adminId } },
    { new: true }
  );
  if (!announcement) {
    const exists = await Announcement.findById(id).lean();
    if (!exists) throw new AppError('Communication not found', 404, 'NOT_FOUND');
    throw new AppError('Only scheduled or draft items can be cancelled.', 400, 'INVALID_STATUS');
  }

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'ANNOUNCEMENT_CANCELLED',
    description: `Cancelled scheduled communication: ${announcement.title}`,
  }).catch(() => {});

  return announcement;
};

const archiveAnnouncement = async (id, adminId) => {
  const announcement = await Announcement.findByIdAndUpdate(
    id,
    { $set: { status: 'archived', is_pinned: false, updated_by: adminId } },
    { new: true }
  );
  if (!announcement) throw new AppError('Announcement not found', 404, 'NOT_FOUND');

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'ANNOUNCEMENT_ARCHIVED',
    description: `Archived announcement: ${announcement.title}`,
  }).catch(() => {});
  return announcement;
};

const resendPush = async (id) => {
  const announcement = await Announcement.findOne({ _id: id, status: 'published' });
  if (!announcement) throw new AppError('Published announcement not found', 404, 'NOT_FOUND');
  await Announcement.updateOne({ _id: id }, { $set: { send_push: true, push_dispatched: false } });
  await dispatchPushIdempotently(announcement._id);
  return Announcement.findById(id).lean();
};

module.exports = {
  normalizeCategory,
  normalizePriority,
  getPublishedForEmployee,
  markReadForEmployee,
  getByIdForUser,
  getAllAdmin,
  createAnnouncement,
  updateAnnouncement,
  publishAnnouncement,
  cancelScheduledAnnouncement,
  archiveAnnouncement,
  resendPush,
};
