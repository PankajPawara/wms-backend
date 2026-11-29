const multer = require('multer');
const path = require('path');
const fs = require('fs');
const env = require('../../config/env');
const inventoryService = require('./inventory.service');
const { successResponse, paginatedResponse } = require('../../utils/response.util');
const AppError = require('../../utils/error.util');

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(env.UPLOAD_DIR, { recursive: true });
    cb(null, env.UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `inventory_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  const allowed = ['.xlsx', '.xls', '.csv'];
  const ext = path.extname(file.originalname).toLowerCase();
  if (allowed.includes(ext)) cb(null, true);
  else cb(new AppError('Only .xlsx, .xls, and .csv files are allowed', 422, 'INVENTORY_IMPORT_FAILED'));
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: env.MAX_UPLOAD_SIZE_MB * 1024 * 1024 },
}).single('file');

const validateUpload = async (req, res, next) => {
  upload(req, res, async (err) => {
    if (err) return next(err instanceof AppError ? err : new AppError(err.message, 422, 'INVENTORY_IMPORT_FAILED'));
    if (!req.file) return next(new AppError('No file uploaded', 400, 'VALIDATION_ERROR'));
    try {
      const validation = await inventoryService.stageInventoryUpload(
        req.file.path,
        req.file.originalname,
        req.user._id
      );
      return res.status(200).json(successResponse('File validated and staged', validation));
    } catch (e) {
      next(e);
    }
  });
};

const confirmUpload = async (req, res, next) => {
  try {
    const { import_id, mode = 'smart' } = req.body;
    if (!import_id) return next(new AppError('import_id is required', 400, 'VALIDATION_ERROR'));
    const result = await inventoryService.confirmInventoryUpload({
      importId: String(import_id),
      mode: String(mode),
      adminId: req.user._id,
    });
    return res.status(200).json(successResponse('File uploaded successfully', result));
  } catch (err) { next(err); }
};

const importInventory = async (req, res, next) => {
  upload(req, res, async (err) => {
    if (err) return next(err instanceof AppError ? err : new AppError(err.message, 422, 'INVENTORY_IMPORT_FAILED'));
    if (!req.file) return next(new AppError('No file uploaded', 400, 'VALIDATION_ERROR'));
    try {
      const mode = req.body?.mode || 'smart';
      const version = await inventoryService.importInventory(
        req.file.path,
        req.file.originalname,
        req.user._id,
        mode
      );
      return res.status(200).json(successResponse('File uploaded successfully', { version }));
    } catch (e) {
      next(e);
    }
  });
};

const getCurrentVersion = async (req, res, next) => {
  try {
    const version = await inventoryService.getCurrentVersion();
    return res.status(200).json(
      successResponse('Version fetched', {
        version: version ? version.version : 'v0',
        import_id: version ? (version.import_id || '') : '',
        original_filename: version ? (version.original_filename || version.file_name || '') : '',
        source_label: version ? (version.source_label || 'Excel Upload') : '',
        total_products: version ? version.total_products : 0,
        imported_at: version ? version.createdAt : null,
        diff_summary: version ? (version.diff_summary || null) : null,
      })
    );
  } catch (err) { next(err); }
};

const getImportHistory = async (req, res, next) => {
  try {
    const items = await inventoryService.getImportHistory(req.query.limit);
    return res.status(200).json(successResponse('Upload history fetched', { items }));
  } catch (err) { next(err); }
};

const downloadInventory = async (req, res, next) => {
  try {
    const { since_date } = req.query;
    const data = await inventoryService.downloadInventory(since_date);
    return res.status(200).json(successResponse('File downloaded', data));
  } catch (err) { next(err); }
};

const findByBarcode = async (req, res, next) => {
  try {
    const product = await inventoryService.findByBarcode(req.params.barcode);
    return res.status(200).json(successResponse('Product found', { product }));
  } catch (err) { next(err); }
};

const searchInventory = async (req, res, next) => {
  try {
    const { q, limit = 20 } = req.query;
    if (!q) return next(new AppError('Search query is required', 400, 'VALIDATION_ERROR'));
    const products = await inventoryService.searchInventory(q, limit);
    return res.status(200).json(successResponse('Search results', { products, total: products.length }));
  } catch (err) { next(err); }
};

const getAllInventory = async (req, res, next) => {
  try {
    const { page = 1, limit = 25, search = '', searchBy = 'all', sortBy = 'location', sortOrder = 'asc' } = req.query;
    const result = await inventoryService.getAllInventory({
      page,
      limit,
      search,
      searchBy,
      sortBy,
      sortOrder,
    });
    return res.status(200).json(paginatedResponse('Inventory fetched', result.items, result.total, result.page, result.limit));
  } catch (err) { next(err); }
};

const updateInventoryItem = async (req, res, next) => {
  try {
    const item = await inventoryService.updateInventoryItem(req.params.id, req.body, req.user._id);
    return res.status(200).json(successResponse('Inventory item updated successfully', { item }));
  } catch (err) { next(err); }
};

const deleteInventoryItem = async (req, res, next) => {
  try {
    const item = await inventoryService.deleteInventoryItem(req.params.id, req.user._id);
    return res.status(200).json(successResponse('Inventory item deleted successfully', { item }));
  } catch (err) { next(err); }
};

module.exports = {
  validateUpload,
  confirmUpload,
  importInventory,
  getCurrentVersion,
  getImportHistory,
  downloadInventory,
  findByBarcode,
  searchInventory,
  getAllInventory,
  updateInventoryItem,
  deleteInventoryItem,
};
