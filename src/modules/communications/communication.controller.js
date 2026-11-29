const communicationService = require('./communication.service');
const { successResponse } = require('../../utils/response.util');

const getUnifiedFeed = async (req, res, next) => {
  try {
    const result = await communicationService.getUnifiedFeed(req.user, {
      category: req.query.category,
      priority: req.query.priority,
      unreadOnly: req.query.unread,
      q: req.query.q,
      sort: req.query.sort,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(successResponse('Communications fetched', result));
  } catch (err) {
    next(err);
  }
};

const markRead = async (req, res, next) => {
  try {
    const result = await communicationService.markRead(req.params.source, req.params.id, req.user);
    return res.status(200).json(successResponse('Communication marked as read', result));
  } catch (err) {
    next(err);
  }
};

const markBatchRead = async (req, res, next) => {
  try {
    const result = await communicationService.markBatchRead(req.body.items, req.user);
    return res.status(200).json(successResponse('Offline read receipts synced', result));
  } catch (err) {
    next(err);
  }
};

const markAllRead = async (req, res, next) => {
  try {
    await communicationService.markAllRead(req.user);
    return res.status(200).json(successResponse('All communications marked as read'));
  } catch (err) {
    next(err);
  }
};

const dismissItem = async (req, res, next) => {
  try {
    const result = await communicationService.dismissItem(req.params.source, req.params.id, req.user);
    return res.status(200).json(successResponse('Notification removed', result));
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getUnifiedFeed,
  markRead,
  markBatchRead,
  markAllRead,
  dismissItem,
};
