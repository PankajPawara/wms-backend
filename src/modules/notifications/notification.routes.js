const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const notificationController = require('./notification.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');

const resetRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many password reset requests. Please try again later.', error_code: 'RATE_LIMITED' },
});

// Public route to submit password reset request
router.post('/reset-request', resetRequestLimiter, notificationController.requestReset);

// Protected routes (require login)
router.use(authMiddleware);

router.get('/', notificationController.getNotifications);
router.post('/read-all', notificationController.readAllNotifications);
router.patch('/:id/action', adminMiddleware, notificationController.actionReset);
router.patch('/:id/read', notificationController.markAsRead);
router.delete('/:id', notificationController.deleteNotification);
router.post('/test-push', adminMiddleware, notificationController.testPush);

module.exports = router;
