const announcementService = require('./announcement.service');
const { successResponse } = require('../../utils/response.util');

const listEmployeeAnnouncements = async (req, res, next) => {
  try {
    const items = await announcementService.getPublishedForEmployee(req.user._id, { category: req.query.category });
    return res.status(200).json(successResponse('Announcements fetched', { items }));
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
    const receipt = await announcementService.markReadForEmployee(req.params.id, req.user._id);
    return res.status(200).json(successResponse('Announcement marked as read', receipt));
  } catch (err) { next(err); }
};

const listAdminAnnouncements = async (req, res, next) => {
  try {
    const items = await announcementService.getAllAdmin({ status: req.query.status, category: req.query.category });
    return res.status(200).json(successResponse('Admin announcements fetched', { items }));
  } catch (err) { next(err); }
};

const createAnnouncement = async (req, res, next) => {
  try {
    const item = await announcementService.createAnnouncement(req.body, req.user._id);
    return res.status(201).json(successResponse('Announcement created', { item }));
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
  archiveAnnouncement,
  resendPush,
};
