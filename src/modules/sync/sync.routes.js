const express = require('express');
const router = express.Router();
const syncController = require('./sync.controller');
const authMiddleware = require('../../middleware/auth.middleware');

router.use(authMiddleware);

router.get('/status', syncController.getSyncStatus);
router.get('/parts-master', syncController.getPartsMaster);
router.post('/parts-master', syncController.syncPartsMaster);
router.patch('/parts-master/:partNo', syncController.updatePartMaster);

module.exports = router;
