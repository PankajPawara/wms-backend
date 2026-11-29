const express = require('express');
const router = express.Router();
const scanController = require('./scan.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');

router.use(authMiddleware);

router.post('/events', scanController.submitSingleEvent);
router.post('/sync', scanController.syncBatchEvents);
router.get('/my-summary', scanController.getMySummary);

// Admin reporting
router.get('/report', adminMiddleware, scanController.getAdminReport);
router.get('/export', adminMiddleware, scanController.exportCsv);

module.exports = router;
