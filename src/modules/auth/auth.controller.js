const authService = require('./auth.service');
const { successResponse } = require('../../utils/response.util');

const login = async (req, res, next) => {
  try {
    const platform = req.body.platform || req.headers['x-client-platform'] || '';
    const { token, user, is_first_login } = await authService.login({ ...req.body, platform });
    return res.status(200).json(
      successResponse('Login successful', { token, user, is_first_login })
    );
  } catch (err) {
    next(err);
  }
};

const changePassword = async (req, res, next) => {
  try {
    const user = await authService.changePassword(req.user._id, req.body);
    return res.status(200).json(successResponse('Password changed successfully', { user }));
  } catch (err) {
    next(err);
  }
};

const getMe = async (req, res, next) => {
  try {
    const user = await authService.getMe(req.user._id);
    return res.status(200).json(successResponse('Profile fetched', { user }));
  } catch (err) {
    next(err);
  }
};

const updateMe = async (req, res, next) => {
  try {
    const user = await authService.updateMe(req.user._id, req.body);
    return res.status(200).json(successResponse('Profile updated successfully', { user }));
  } catch (err) {
    next(err);
  }
};

const heartbeat = async (req, res, next) => {
  try {
    const platform = req.body?.platform || req.headers['x-client-platform'] || '';
    const data = await authService.heartbeat(req.user._id, platform);
    return res.status(200).json(successResponse('Presence updated', data));
  } catch (err) {
    next(err);
  }
};

const logout = async (req, res, next) => {
  try {
    await authService.logout(req.user._id);
    return res.status(200).json(successResponse('Logged out successfully'));
  } catch (err) {
    next(err);
  }
};

module.exports = { login, changePassword, getMe, updateMe, heartbeat, logout };
