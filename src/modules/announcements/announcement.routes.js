const express = require('express');
const Joi = require('joi');
const router = express.Router();
const announcementController = require('./announcement.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');
const validate = require('../../middleware/validate.middleware');

const categorySchema = Joi.string().valid('announcement', 'notice', 'update', 'event', 'request', 'location');
const prioritySchema = Joi.string().valid('low', 'normal', 'high', 'urgent', 'important');

const createAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(2).max(160).required(),
  body: Joi.string().trim().min(2).max(2000).required(),
  category: categorySchema.default('announcement'),
  priority: prioritySchema.default('normal'),
  visibility: Joi.string().valid('public', 'personal').default('public'),
  recipient_id: Joi.string().trim().allow(null, '').optional(),
  is_pinned: Joi.boolean().default(false),
  publish_now: Joi.boolean().default(true),
  schedule_for_later: Joi.boolean().default(false),
  publish_mode: Joi.string().valid('now', 'schedule', 'draft').optional(),
  publish_at: Joi.date().iso().allow(null).optional(),
  expires_at: Joi.date().iso().allow(null).optional(),
  event_start_at: Joi.date().iso().allow(null).optional(),
  event_end_at: Joi.date().iso().allow(null).optional(),
  send_push: Joi.boolean().default(false),
  attachment_url: Joi.string().trim().max(500).allow('').optional(),
});

const updateAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(2).max(160),
  body: Joi.string().trim().min(2).max(2000),
  category: categorySchema,
  priority: prioritySchema,
  visibility: Joi.string().valid('public', 'personal'),
  recipient_id: Joi.string().trim().allow(null, ''),
  is_pinned: Joi.boolean(),
  schedule_for_later: Joi.boolean(),
  publish_mode: Joi.string().valid('now', 'schedule', 'draft'),
  publish_at: Joi.date().iso().allow(null),
  expires_at: Joi.date().iso().allow(null),
  event_start_at: Joi.date().iso().allow(null),
  event_end_at: Joi.date().iso().allow(null),
  send_push: Joi.boolean(),
  attachment_url: Joi.string().trim().max(500).allow(''),
}).min(1);

router.use(authMiddleware);

// Admin management routes (declare /admin/* before /:id)
router.get('/admin/all', adminMiddleware, announcementController.listAdminAnnouncements);
router.post('/', adminMiddleware, validate(createAnnouncementSchema), announcementController.createAnnouncement);
router.patch('/:id', adminMiddleware, validate(updateAnnouncementSchema), announcementController.updateAnnouncement);
router.post('/:id/publish', adminMiddleware, announcementController.publishAnnouncement);
router.post('/:id/cancel', adminMiddleware, announcementController.cancelAnnouncement);
router.post('/:id/archive', adminMiddleware, announcementController.archiveAnnouncement);
router.post('/:id/resend-push', adminMiddleware, announcementController.resendPush);

// Employee routes
router.get('/', announcementController.listEmployeeAnnouncements);
router.get('/:id', announcementController.getAnnouncement);
router.post('/:id/read', announcementController.markRead);

module.exports = router;
