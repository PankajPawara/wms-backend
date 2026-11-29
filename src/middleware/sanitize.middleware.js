const AppError = require('../utils/error.util');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Recursively detects NoSQL operator keys (e.g. $gt, $where, $ne) or dot-notation
 * injection attempts inside user-supplied objects/arrays.
 */
const containsUnsafeKey = (value) => {
  if (value === null || value === undefined || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some(containsUnsafeKey);
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) {
      return true;
    }
    if (containsUnsafeKey(value[key])) {
      return true;
    }
  }
  return false;
};

/**
 * Express middleware that rejects payloads or query strings containing MongoDB operator injection keys.
 */
const noSqlSanitizeMiddleware = (req, res, next) => {
  if (
    containsUnsafeKey(req.body) ||
    containsUnsafeKey(req.query) ||
    containsUnsafeKey(req.params)
  ) {
    return next(new AppError('Invalid query or payload operators detected.', 400, 'UNSAFE_INPUT'));
  }
  next();
};

/**
 * Escapes special RegExp metacharacters in user search terms before building $regex queries.
 */
const escapeRegex = (str) => String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Builds an allowlisted Mongoose sort object.
 */
const buildSafeSort = (sortBy, sortOrder, allowedFields, defaultField = 'createdAt') => {
  const safeField = allowedFields.includes(sortBy) ? sortBy : defaultField;
  const safeDirection = String(sortOrder).toLowerCase() === 'desc' ? -1 : 1;
  return { [safeField]: safeDirection };
};

module.exports = {
  noSqlSanitizeMiddleware,
  containsUnsafeKey,
  escapeRegex,
  buildSafeSort,
};
