const express = require('express');
const router = express.Router();
const inventoryController = require('./inventory.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');

router.use(authMiddleware);

router.get('/version', inventoryController.getCurrentVersion);
router.get('/download', inventoryController.downloadInventory);
router.get('/barcode/:barcode', inventoryController.findByBarcode);
router.get('/search', inventoryController.searchInventory);

// Admin inventory & file upload routes
router.get('/imports', adminMiddleware, inventoryController.getImportHistory);
router.post('/import/validate', adminMiddleware, inventoryController.validateUpload);
router.post('/import/confirm', adminMiddleware, inventoryController.confirmUpload);
router.post('/import', adminMiddleware, inventoryController.importInventory);
router.get('/', adminMiddleware, inventoryController.getAllInventory);
router.patch('/:id', adminMiddleware, inventoryController.updateInventoryItem);
router.delete('/:id', adminMiddleware, inventoryController.deleteInventoryItem);

module.exports = router;
