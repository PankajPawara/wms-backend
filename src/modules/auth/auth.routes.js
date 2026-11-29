const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const authController = require('./auth.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const validate = require('../../middleware/validate.middleware');
const { loginSchema, changePasswordSchema, updateProfileSchema } = require('./auth.validation');

const authRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many authentication attempts. Please try again later.', error_code: 'RATE_LIMITED' },
});

router.post('/login', authRateLimiter, validate(loginSchema), authController.login);
router.post('/change-password', authMiddleware, authRateLimiter, validate(changePasswordSchema), authController.changePassword);
router.get('/me', authMiddleware, authController.getMe);
router.patch('/me', authMiddleware, validate(updateProfileSchema), authController.updateMe);
router.post('/heartbeat', authMiddleware, authController.heartbeat);
router.post('/logout', authMiddleware, authController.logout);

module.exports = router;
