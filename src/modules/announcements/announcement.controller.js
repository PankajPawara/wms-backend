const announcementService = require('./announcement.service');
const { successResponse } = require('../../utils/response.util');

const listEmployeeAnnouncements = async (req, res, next) => {
  try {
    const result = await announcementService.getPublishedForEmployee(req.user._id, {
      category: req.query.category,
      priority: req.query.priority,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(successResponse('Announcements fetched', result));
  } catch (err) { next(err); }
};

const getAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.getByIdForUser(req.params.id, req.user);
    return res.status(200).json(successResponse('Announcement fetched', { item }));
  } catch (err) { next(err); }
};

const markRead = async (req, res, next) => {
  try {
    const isAdmin = ['developer', 'admin', 'acting_admin'].includes(req.user.role);
    const receipt = await announcementService.markReadForEmployee(req.params.id, req.user._id, isAdmin);
    return res.status(200).json(successResponse('Announcement marked as read', receipt));
  } catch (err) { next(err); }
};

const listAdminAnnouncements = async (req, res, next) => {
  try {
    const result = await announcementService.getAllAdmin({
      status: req.query.status,
      category: req.query.category,
      priority: req.query.priority,
      visibility: req.query.visibility,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(successResponse('Admin announcements fetched', result));
  } catch (err) { next(err); }
};

const createAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.createAnnouncement(req.body, req.user._id);
    return res.status(201).json(successResponse('Announcement saved', { item }));
  } catch (err) { next(err); }
};

const updateAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.updateAnnouncement(req.params.id, req.body, req.user._id);
    return res.status(200).json(successResponse('Announcement updated', { item }));
  } catch (err) { next(err); }
};

const publishAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.publishAnnouncement(req.params.id, req.body, req.user._id);
    return res.status(200).json(successResponse('Announcement published', { item }));
  } catch (err) { next(err); }
};

const cancelAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.cancelScheduledAnnouncement(req.params.id, req.user._id);
    return res.status(200).json(successResponse('Scheduled announcement cancelled', { item }));
  } catch (err) { next(err); }
};

const archiveAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.archiveAnnouncement(req.params.id, req.user._id);
    return res.status(200).json(successResponse('Announcement archived', { item }));
  } catch (err) { next(err); }
};

const resendPush = async (req, res, next) => {
  try {
    const item = await announcementService.resendPush(req.params.id);
    return res.status(200).json(successResponse('Push notification sent', { item }));
  } catch (err) { next(err); }
};

module.exports = {
  listEmployeeAnnouncements,
  getAnnouncement,
  markRead,
  listAdminAnnouncements,
  createAnnouncement,
  updateAnnouncement,
  publishAnnouncement,
  cancelAnnouncement,
  archiveAnnouncement,
  resendPush,
};
