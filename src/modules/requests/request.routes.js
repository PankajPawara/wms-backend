const express = require('express');
const Joi = require('joi');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const requestController = require('./request.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');
const validate = require('../../middleware/validate.middleware');

const requestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many requests submitted. Please try again later.', error_code: 'RATE_LIMITED' },
});

const createRequestSchema = Joi.object({
  request_type: Joi.string()
    .valid('password_reset', 'leave', 'half_day', 'attendance_query', 'payout_query', 'general')
    .default('general'),
  subject: Joi.string().trim().min(3).max(160).required(),
  message: Joi.string().trim().min(3).max(2000).required(),
  priority: Joi.string().valid('low', 'normal', 'high', 'urgent').default('normal'),
  attendance_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).allow(null, '').optional(),
  recipient_id: Joi.any().forbidden().messages({
    'any.unknown': 'Employees can only send requests to administrators.',
  }),
});

const respondRequestSchema = Joi.object({
  message: Joi.string().trim().max(1500).allow('').optional(),
  status: Joi.string().valid('new', 'in_review', 'responded', 'resolved', 'closed').optional(),
  approve_password_reset: Joi.boolean().optional(),
}).min(1);

router.use(authMiddleware);

router.post('/', requestLimiter, validate(createRequestSchema), requestController.createRequest);
router.get('/my', requestController.listMyRequests);
router.get('/', adminMiddleware, requestController.listAdminRequests);
router.get('/:id', requestController.getRequestById);
router.post('/:id/respond', adminMiddleware, validate(respondRequestSchema), requestController.respondToRequest);
router.post('/:id/read', requestController.markRead);

module.exports = router;
