const express = require('express');
const Joi = require('joi');
const router = express.Router();
const announcementController = require('./announcement.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');
const validate = require('../../middleware/validate.middleware');

const createAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(2).max(160).required(),
  body: Joi.string().trim().min(2).max(2000).required(),
  category: Joi.string().valid('announcement', 'event', 'update', 'location').default('announcement'),
  priority: Joi.string().valid('normal', 'important', 'urgent').default('normal'),
  is_pinned: Joi.boolean().default(false),
  publish_now: Joi.boolean().default(true),
  send_push: Joi.boolean().default(false),
  attachment_url: Joi.string().trim().max(500).allow('').optional(),
});

const updateAnnouncementSchema = Joi.object({
  title: Joi.string().trim().min(2).max(160),
  body: Joi.string().trim().min(2).max(2000),
  category: Joi.string().valid('announcement', 'event', 'update', 'location'),
  priority: Joi.string().valid('normal', 'important', 'urgent'),
  is_pinned: Joi.boolean(),
  attachment_url: Joi.string().trim().max(500).allow(''),
}).min(1);

router.use(authMiddleware);

// Admin management routes (declare /admin/* before /:id)
router.get('/admin/all', adminMiddleware, announcementController.listAdminAnnouncements);
router.post('/', adminMiddleware, validate(createAnnouncementSchema), announcementController.createAnnouncement);
router.patch('/:id', adminMiddleware, validate(updateAnnouncementSchema), announcementController.updateAnnouncement);
router.post('/:id/publish', adminMiddleware, announcementController.publishAnnouncement);
router.post('/:id/archive', adminMiddleware, announcementController.archiveAnnouncement);
router.post('/:id/resend-push', adminMiddleware, announcementController.resendPush);

// Employee routes
router.get('/', announcementController.listEmployeeAnnouncements);
router.get('/:id', announcementController.getAnnouncement);
router.post('/:id/read', announcementController.markRead);

module.exports = router;
