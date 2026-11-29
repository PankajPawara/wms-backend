const express = require('express');
const Joi = require('joi');
const router = express.Router();
const attendanceController = require('./attendance.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const validate = require('../../middleware/validate.middleware');

const selfRecordSchema = Joi.object({
  attendance_date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
  self_status: Joi.string().valid('present', 'absent', 'late', 'half_day', 'leave', 'weekly_off').required(),
  note: Joi.string().trim().max(300).allow('').optional(),
});

// Owner-only personal attendance endpoints (no other employee or biometric data exposed)
router.use(authMiddleware);

router.get('/my', attendanceController.getMonthly);
router.put('/my', validate(selfRecordSchema), attendanceController.upsertSelfRecord);

module.exports = router;
