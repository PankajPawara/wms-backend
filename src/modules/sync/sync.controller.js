const syncService = require('./sync.service');
const { successResponse, paginatedResponse } = require('../../utils/response.util');
const AppError = require('../../utils/error.util');

const getSyncStatus = async (req, res, next) => {
  try {
    const status = await syncService.getSyncStatus();
    return res.status(200).json(successResponse('Sync status', { status }));
  } catch (err) { next(err); }
};

const getPartsMaster = async (req, res, next) => {
  try {
    const { page = 1, limit = 50, search = '', searchBy = 'all', sortBy = 'partNo', sortOrder = 'asc' } = req.query;
    const result = await syncService.getPartsMaster({
      page,
      limit,
      search,
      searchBy,
      sortBy,
      sortOrder,
    });
    return res.status(200).json(
      paginatedResponse('Parts Master fetched', result.items, result.total, result.page, result.limit)
    );
  } catch (err) { next(err); }
};

const updatePartMaster = async (req, res, next) => {
  try {
    const allowedRoles = ['developer', 'admin', 'acting_admin', 'stock_manager'];
    if (!allowedRoles.includes(req.user?.role)) {
      return next(new AppError('Access denied: Parts Master editing restricted', 403, 'FORBIDDEN'));
    }
    const item = await syncService.updatePartMaster(req.params.partNo, req.body, req.user._id);
    return res.status(200).json(successResponse('Part Master updated', { item }));
  } catch (err) { next(err); }
};

const syncPartsMaster = async (req, res, next) => {
  try {
    const { parts = [] } = req.body;
    const results = await syncService.syncPartsMaster(parts, req.user._id);
    return res.status(200).json(successResponse('Parts Master synced', { results }));
  } catch (err) { next(err); }
};

module.exports = { getSyncStatus, getPartsMaster, updatePartMaster, syncPartsMaster };
