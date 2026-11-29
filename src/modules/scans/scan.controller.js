const scanService = require('./scan.service');
const { successResponse } = require('../../utils/response.util');
const AppError = require('../../utils/error.util');

const submitSingleEvent = async (req, res, next) => {
  try {
    const result = await scanService.syncScanEvents([req.body], req.user);
    return res.status(200).json(successResponse('Scan recorded', result));
  } catch (err) { next(err); }
};

const syncBatchEvents = async (req, res, next) => {
  try {
    const { events } = req.body;
    if (!Array.isArray(events)) {
      return next(new AppError('events array is required', 400, 'VALIDATION_ERROR'));
    }
    const result = await scanService.syncScanEvents(events, req.user);
    return res.status(200).json(successResponse('Scan events synced', result));
  } catch (err) { next(err); }
};

const getMySummary = async (req, res, next) => {
  try {
    const summary = await scanService.getEmployeeSummary(req.user._id);
    return res.status(200).json(successResponse('Personal scan summary fetched', summary));
  } catch (err) { next(err); }
};

const getAdminReport = async (req, res, next) => {
  try {
    const { start_date, end_date, employee_id, part_no, page = 1, limit = 50 } = req.query;
    const report = await scanService.getAdminReport({
      startDate: start_date,
      endDate: end_date,
      employeeCode: employee_id,
      partNo: part_no,
      page,
      limit,
    });
    return res.status(200).json(successResponse('Scan activity report fetched', report));
  } catch (err) { next(err); }
};

const exportCsv = async (req, res, next) => {
  try {
    const { start_date, end_date, employee_id, part_no } = req.query;
    const report = await scanService.getAdminReport({
      startDate: start_date,
      endDate: end_date,
      employeeCode: employee_id,
      partNo: part_no,
      page: 1,
      limit: 5000,
    });
    const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = 'Employee ID,Part No,Barcode,Status,Source,Inventory Version,Scanned At\n';
    const rows = report.events
      .map((e) =>
        [
          escapeCsv(e.employee_code),
          escapeCsv(e.part_no || ''),
          escapeCsv(e.barcode_value),
          escapeCsv(e.result_status),
          escapeCsv(e.lookup_source),
          escapeCsv(e.inventory_version),
          escapeCsv(new Date(e.scanned_at).toISOString()),
        ].join(',')
      )
      .join('\n');

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tulsi-spare-scan-activity.csv"');
    return res.status(200).send(header + rows);
  } catch (err) { next(err); }
};

module.exports = {
  submitSingleEvent,
  syncBatchEvents,
  getMySummary,
  getAdminReport,
  exportCsv,
};
