const Announcement = require('../../models/Announcement.model');
const AnnouncementReadReceipt = require('../../models/AnnouncementReadReceipt.model');
const ActivityLog = require('../../models/ActivityLog.model');
const fcmService = require('../notifications/fcm.service');
const AppError = require('../../utils/error.util');

const dispatchAnnouncementPush = async (announcement) => {
  await fcmService.sendTopicNotification('inventory_updates', {
    notification: {
      title: announcement.title,
      body: announcement.body.slice(0, 180),
    },
    android: {
      priority: 'high',
      notification: {
        channelId: 'inventory_updates_channel_v2',
        sound: 'default',
      },
    },
    data: {
      type: 'ANNOUNCEMENT',
      announcement_id: announcement._id.toString(),
      category: announcement.category,
      priority: announcement.priority,
      title: announcement.title,
      body: announcement.body.slice(0, 180),
    },
  });
  announcement.push_sent_at = new Date();
  await announcement.save();
};

const getPublishedForEmployee = async (userId, { category = '' } = {}) => {
  const filter = { status: 'published' };
  if (category && ['announcement', 'event', 'update', 'location'].includes(category)) {
    filter.category = category;
  }

  const [items, receipts] = await Promise.all([
    Announcement.find(filter)
      .populate('created_by', 'name role')
      .sort({ is_pinned: -1, published_at: -1, createdAt: -1 })
      .lean(),
    AnnouncementReadReceipt.find({ employee_id: userId }).select('announcement_id read_at').lean(),
  ]);

  const receiptMap = new Map(receipts.map((r) => [r.announcement_id.toString(), r.read_at]));
  return items.map((item) => {
    const readAt = receiptMap.get(item._id.toString()) || null;
    return {
      ...item,
      is_read: Boolean(readAt),
      read_at: readAt,
    };
  });
};

const markReadForEmployee = async (announcementId, userId) => {
  const item = await Announcement.findOne({ _id: announcementId, status: 'published' }).lean();
  if (!item) throw new AppError('Announcement not found', 404, 'NOT_FOUND');

  const receipt = await AnnouncementReadReceipt.findOneAndUpdate(
    { announcement_id: announcementId, employee_id: userId },
    { $setOnInsert: { read_at: new Date() } },
    { upsert: true, new: true }
  );
  return { announcement_id: announcementId, is_read: true, read_at: receipt.read_at };
};

const getByIdForUser = async (announcementId, user) => {
  const isAdmin = ['developer', 'admin', 'acting_admin'].includes(user.role);
  const query = isAdmin ? { _id: announcementId } : { _id: announcementId, status: 'published' };
  const item = await Announcement.findOne(query).populate('created_by', 'name role').lean();
  if (!item) throw new AppError('Announcement not found', 404, 'NOT_FOUND');

  if (item.status === 'published') {
    const receipt = await markReadForEmployee(announcementId, user._id);
    return { ...item, is_read: true, read_at: receipt.read_at };
  }
  return item;
};

const getAllAdmin = async ({ status = '', category = '' } = {}) => {
  const filter = {};
  if (status && ['draft', 'published', 'archived'].includes(status)) filter.status = status;
  if (category && ['announcement', 'event', 'update', 'location'].includes(category)) filter.category = category;
  return Announcement.find(filter)
    .populate('created_by', 'name employee_id role')
    .sort({ is_pinned: -1, createdAt: -1 })
    .lean();
};

const createAnnouncement = async (payload, adminId) => {
  const publishNow = Boolean(payload.publish_now);
  const sendPush = Boolean(payload.send_push);

  const announcement = await Announcement.create({
    title: payload.title,
    body: payload.body,
    category: ['announcement', 'event', 'update', 'location'].includes(payload.category) ? payload.category : 'announcement',
    priority: ['normal', 'important', 'urgent'].includes(payload.priority) ? payload.priority : 'normal',
    status: publishNow ? 'published' : 'draft',
    is_pinned: Boolean(payload.is_pinned),
    created_by: adminId,
    published_at: publishNow ? new Date() : null,
    send_push: sendPush,
    attachment_url: String(payload.attachment_url || '').trim(),
  });

  await ActivityLog.create({
    user_id: adminId,
    event_type: publishNow ? 'ANNOUNCEMENT_PUBLISHED' : 'ANNOUNCEMENT_CREATED',
    description: `${publishNow ? 'Published' : 'Created draft'} announcement: ${announcement.title}`,
  });

  if (publishNow && sendPush) {
    await dispatchAnnouncementPush(announcement);
  }

  return announcement;
};

const updateAnnouncement = async (id, payload, adminId) => {
  // Never automatically resend push when editing a published notice
  const allowed = {};
  if (payload.title !== undefined) allowed.title = String(payload.title).trim();
  if (payload.body !== undefined) allowed.body = String(payload.body).trim();
  if (['announcement', 'event', 'update', 'location'].includes(payload.category)) allowed.category = payload.category;
  if (['normal', 'important', 'urgent'].includes(payload.priority)) allowed.priority = payload.priority;
  if (payload.is_pinned !== undefined) allowed.is_pinned = Boolean(payload.is_pinned);
  if (payload.attachment_url !== undefined) allowed.attachment_url = String(payload.attachment_url || '').trim();
  allowed.updated_by = adminId;

  const updated = await Announcement.findByIdAndUpdate(id, { $set: allowed }, { new: true, runValidators: true });
  if (!updated) throw new AppError('Announcement not found', 404, 'NOT_FOUND');

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'ANNOUNCEMENT_CREATED',
    description: `Updated announcement: ${updated.title}`,
  });

  return updated;
};

const publishAnnouncement = async (id, { send_push = false } = {}, adminId) => {
  const announcement = await Announcement.findById(id);
  if (!announcement) throw new AppError('Announcement not found', 404, 'NOT_FOUND');

  announcement.status = 'published';
  announcement.published_at = announcement.published_at || new Date();
  announcement.updated_by = adminId;
  if (send_push) announcement.send_push = true;
  await announcement.save();

  await ActivityLog.create({
    user_id: adminId,
    event_type: 'ANNOUNCEMENT_PUBLISHED',
    description: `Published announcement: ${announcement.title}`,
  });

  if (send_push) {
    await dispatchAnnouncementPush(announcement);
  }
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
  });
  return announcement;
};

const resendPush = async (id) => {
  const announcement = await Announcement.findOne({ _id: id, status: 'published' });
  if (!announcement) throw new AppError('Published announcement not found', 404, 'NOT_FOUND');
  announcement.send_push = true;
  await dispatchAnnouncementPush(announcement);
  return announcement;
};

module.exports = {
  getPublishedForEmployee,
  markReadForEmployee,
  getByIdForUser,
  getAllAdmin,
  createAnnouncement,
  updateAnnouncement,
  publishAnnouncement,
  archiveAnnouncement,
  resendPush,
};
