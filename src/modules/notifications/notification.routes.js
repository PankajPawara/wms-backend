const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const notificationController = require('./notification.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');

const resetRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many password reset requests. Please try again later.', error_code: 'RATE_LIMITED' },
});

const resetStatusLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 180,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many status checks. Please slow down.', error_code: 'RATE_LIMITED' },
});

// Public forgot-password request & device decision-status lookup
router.post('/reset-request', resetRequestLimiter, notificationController.requestReset);
router.get('/reset-request/:id/status', resetStatusLimiter, notificationController.getResetStatus);

// Protected routes (require login)
router.use(authMiddleware);

router.get('/', notificationController.getNotifications);
router.post('/read-all', notificationController.readAllNotifications);
router.patch('/:id/action', adminMiddleware, notificationController.actionReset);
router.patch('/:id/read', notificationController.markAsRead);
router.delete('/:id', notificationController.deleteNotification);
router.post('/test-push', adminMiddleware, notificationController.testPush);

module.exports = router;
