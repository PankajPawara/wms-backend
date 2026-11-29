const requestService = require('./request.service');
const { successResponse } = require('../../utils/response.util');

const createRequest = async (req, res, next) => {
  try {
    const item = await requestService.createRequest(req.body, req.user);
    return res.status(201).json(successResponse('Request submitted to administrators', { item }));
  } catch (err) {
    next(err);
  }
};

const listMyRequests = async (req, res, next) => {
  try {
    const result = await requestService.listMyRequests(req.user._id, {
      status: req.query.status,
      request_type: req.query.request_type,
      page: req.query.page,
      limit: req.query.limit,
    });
    return res.status(200).json(successResponse('Requests fetched', result));
  } catch (err) {
    next(err);
  }
};

const listAdminRequests = async (req, res, next) => {
  try {
    const result = await requestService.listAdminRequests(
      {
        status: req.query.status,
        request_type: req.query.request_type,
        priority: req.query.priority,
        q: req.query.q,
        page: req.query.page,
        limit: req.query.limit,
      },
      req.user._id
    );
    return res.status(200).json(successResponse('Admin requests fetched', result));
  } catch (err) {
    next(err);
  }
};

const getRequestById = async (req, res, next) => {
  try {
    const item = await requestService.getRequestById(req.params.id, req.user);
    return res.status(200).json(successResponse('Request details fetched', { item }));
  } catch (err) {
    next(err);
  }
};

const respondToRequest = async (req, res, next) => {
  try {
    const item = await requestService.respondToRequest(req.params.id, req.body, req.user);
    return res.status(200).json(successResponse('Request updated', { item }));
  } catch (err) {
    next(err);
  }
};

const markRead = async (req, res, next) => {
  try {
    const result = await requestService.markRequestRead(req.params.id, req.user);
    return res.status(200).json(successResponse('Request marked as read', result));
  } catch (err) {
    next(err);
  }
};

module.exports = {
  createRequest,
  listMyRequests,
  listAdminRequests,
  getRequestById,
  respondToRequest,
  markRead,
};
