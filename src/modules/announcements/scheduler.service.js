const mongoose = require('mongoose');
const Announcement = require('../../models/Announcement.model');
const ActivityLog = require('../../models/ActivityLog.model');
const fcmService = require('../notifications/fcm.service');
const logger = require('../../utils/logger.util');

let _timer = null;
let _running = false;
let _lastCheckAt = 0;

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
    let fcmResult;
    try {
      fcmResult = await fcmService.sendTopicNotification('inventory_updates', {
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
          route: '/notices',
          announcement_id: claimed._id.toString(),
          category: claimed.category,
          priority: claimed.priority,
          title: claimed.title,
          body: claimed.body.slice(0, 180),
        },
      });
    } catch (err) {
      fcmResult = { success: false, error: err.message };
    }

    if (fcmResult && fcmResult.success === false) {
      logger.warn(`[Scheduler] Push dispatch failed for ${claimed._id}: ${fcmResult.error || 'unknown error'}`);
      await Announcement.updateOne(
        { _id: claimed._id },
        { $set: { push_dispatched: false, push_sent_at: null } }
      ).catch(() => {});
      return false;
    }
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

/**
 * Lightweight throttled catch-up sweep invoked on health/feed reads so
 * scheduled items missed while a free-tier instance slept publish immediately
 * on the first incoming request.
 */
const ensureDueScheduledProcessed = async (minIntervalMs = 5000) => {
  if (mongoose.connection.readyState !== 1) return [];
  const nowMs = Date.now();
  if (_running || nowMs - _lastCheckAt < minIntervalMs) return [];

  _running = true;
  _lastCheckAt = nowMs;
  try {
    const published = await processDueScheduledCommunications(new Date());
    if (published.length > 0) {
      logger.info(`[Scheduler] Catch-up published ${published.length} scheduled announcement(s): ${published.join(', ')}`);
    }
    return published;
  } catch (err) {
    logger.warn(`[Scheduler] Catch-up error: ${err.message}`);
    return [];
  } finally {
    _running = false;
  }
};

const startScheduler = (intervalMs = 15000) => {
  if (_timer) return;
  const runTick = async () => {
    if (_running || mongoose.connection.readyState !== 1) return;
    _running = true;
    _lastCheckAt = Date.now();
    try {
      const published = await processDueScheduledCommunications(new Date());
      if (published.length > 0) {
        logger.info(`[Scheduler] Published ${published.length} scheduled announcement(s): ${published.join(', ')}`);
      }
    } catch (err) {
      logger.warn(`[Scheduler] Tick error: ${err.message}`);
    } finally {
      _running = false;
    }
  };

  runTick();
  _timer = setInterval(runTick, intervalMs);
  // Keep interval referenced so scheduled jobs fire reliably while awake.
  logger.info(`[Scheduler] Started — polling every ${intervalMs / 1000}s`);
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
  ensureDueScheduledProcessed,
  startScheduler,
  stopScheduler,
};
