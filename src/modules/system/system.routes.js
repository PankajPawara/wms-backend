const express = require('express');
const router = express.Router();
const systemController = require('./system.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');

router.get('/health', systemController.healthCheck);
router.get('/app-config', systemController.getAppConfig);
router.get('/info', authMiddleware, systemController.getSystemInfo);
router.get('/diagnostics', authMiddleware, adminMiddleware, systemController.getDiagnostics);

module.exports = router;
