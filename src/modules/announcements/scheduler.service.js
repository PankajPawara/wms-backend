const Announcement = require('../../models/Announcement.model');
const ActivityLog = require('../../models/ActivityLog.model');
const fcmService = require('../notifications/fcm.service');
const logger = require('../../utils/logger.util');

let _timer = null;
let _running = false;

/**
 * Idempotently dispatches push notification at most once per published item.
 */
const dispatchPushIdempotently = async (announcementId) => {
  const now = new Date();
  const claimed = await Announcement.findOneAndUpdate(
    {
      _id: announcementId,
      status: 'published',
      send_push: true,
      push_dispatched: { $ne: true },
    },
    { $set: { push_dispatched: true, push_sent_at: now } },
    { new: true }
  );

  if (!claimed) return false;

  // Only public items broadcast to the global topic; personal items remain recipient-scoped in inbox
  if (claimed.visibility === 'public') {
    await fcmService
      .sendTopicNotification('inventory_updates', {
        notification: {
          title: claimed.title,
          body: claimed.body.slice(0, 180),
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
          announcement_id: claimed._id.toString(),
          category: claimed.category,
          priority: claimed.priority,
          title: claimed.title,
          body: claimed.body.slice(0, 180),
        },
      })
      .catch((err) => {
        logger.warn(`[Scheduler] Push dispatch warning for ${claimed._id}: ${err.message}`);
      });
  }

  return true;
};

/**
 * Durable DB-backed due-job processor:
 * Atomically transitions scheduled -> published when publish_at <= now,
 * so restarts, horizontal instances, or retries never double-publish.
 */
const processDueScheduledCommunications = async (now = new Date()) => {
  const publishedIds = [];

  // Process bounded batch per tick so a backlog never starves the event loop
  for (let i = 0; i < 25; i++) {
    const due = await Announcement.findOneAndUpdate(
      {
        status: 'scheduled',
        publish_at: { $lte: now },
        $or: [{ expires_at: null }, { expires_at: { $gt: now } }],
      },
      { $set: { status: 'published', published_at: now } },
      { sort: { publish_at: 1 }, new: true }
    );

    if (!due) break;

    publishedIds.push(due._id.toString());

    await ActivityLog.create({
      user_id: due.created_by,
      event_type: 'ANNOUNCEMENT_PUBLISHED',
      description: `Scheduled communication auto-published: ${due.title}`,
      metadata: {
        announcement_id: due._id.toString(),
        visibility: due.visibility,
        category: due.category,
      },
    }).catch(() => {});

    if (due.send_push) {
      await dispatchPushIdempotently(due._id);
    }
  }

  return publishedIds;
};

const startScheduler = (intervalMs = 15000) => {
  if (_timer) return;
  const runTick = async () => {
    if (_running) return;
    _running = true;
    try {
      await processDueScheduledCommunications(new Date());
    } catch (err) {
      logger.warn(`[Scheduler] Tick error: ${err.message}`);
    } finally {
      _running = false;
    }
  };

  runTick();
  _timer = setInterval(runTick, intervalMs);
  if (typeof _timer.unref === 'function') {
    _timer.unref();
  }
};

const stopScheduler = () => {
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
  }
};

module.exports = {
  dispatchPushIdempotently,
  processDueScheduledCommunications,
  startScheduler,
  stopScheduler,
};
