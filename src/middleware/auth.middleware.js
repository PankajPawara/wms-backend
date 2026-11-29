const { verifyToken } = require('../utils/jwt.util');
const AppError = require('../utils/error.util');
const User = require('../models/User.model');

const lastSeenCache = new Map();

const authMiddleware = async (req, res, next) => {
  try {
    // Extract token from Authorization header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return next(new AppError('Authentication required. Please log in.', 401, 'UNAUTHORIZED'));
    }

    const token = authHeader.split(' ')[1];
    const decoded = verifyToken(token);

    // Attach user to request
    const user = await User.findById(decoded.id).select('-password_hash');
    if (!user) {
      return next(new AppError('User no longer exists.', 401, 'UNAUTHORIZED'));
    }

    if (user.status === 'inactive') {
      return next(new AppError('Your account has been deactivated. Contact admin.', 403, 'FORBIDDEN'));
    }

    // Block non-change-password routes for first-login users
    const isAllowedRoute =
      (req.path === '/change-password' && req.method === 'POST') ||
      (req.path === '/me' && req.method === 'GET') ||
      (req.path === '/logout' && req.method === 'POST');
    if (user.is_first_login && !isAllowedRoute) {
      return next(
        new AppError('You must change your password before continuing.', 403, 'FIRST_LOGIN_REQUIRED')
      );
    }

    // Update last_seen_at at most once per 60s per user (non-blocking)
    const now = Date.now();
    const uid = user._id.toString();
    const prev = lastSeenCache.get(uid) || 0;
    if (now - prev > 60000) {
      lastSeenCache.set(uid, now);
      const platform = String(req.headers['x-client-platform'] || '').trim().slice(0, 32);
      const update = { last_seen_at: new Date(now) };
      if (platform) update.last_device_platform = platform;
      User.updateOne({ _id: user._id }, { $set: update }).catch(() => {});
    }

    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
};

module.exports = authMiddleware;


