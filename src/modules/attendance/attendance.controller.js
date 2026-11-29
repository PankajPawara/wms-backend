const attendanceService = require('./attendance.service');
const { successResponse } = require('../../utils/response.util');

const getMonthly = async (req, res, next) => {
  try {
    const data = await attendanceService.getMonthlyAttendance(req.user._id, req.query.month);
    return res.status(200).json(successResponse('Personal attendance fetched', data));
  } catch (err) { next(err); }
};

const upsertSelfRecord = async (req, res, next) => {
  try {
    const record = await attendanceService.upsertSelfRecord(req.user._id, req.body);
    return res.status(200).json(successResponse('Personal attendance saved', { record }));
  } catch (err) { next(err); }
};

module.exports = { getMonthly, upsertSelfRecord };
