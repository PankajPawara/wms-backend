const Joi = require('joi');

const VALID_ROLES = ['developer', 'admin', 'acting_admin', 'picker', 'checker', 'stock_manager'];

const createUserSchema = Joi.object({
  employee_id: Joi.string().trim().uppercase().max(40).required(),
  name: Joi.string().trim().min(2).max(100).required(),
  mobile: Joi.string().trim().pattern(/^[0-9]{10}$/).required().messages({
    'string.pattern.base': 'Mobile must be a 10-digit number',
  }),
  email: Joi.string().email().lowercase().required(),
  address: Joi.string().trim().max(250).allow('').optional(),
  role: Joi.string().valid(...VALID_ROLES).default('picker'),
  temporary_password: Joi.string().min(8).max(128).default('Pass@1234').messages({
    'string.min': 'Temporary password must be at least 8 characters',
  }),
});

const updateUserSchema = Joi.object({
  employee_id: Joi.string().trim().uppercase().max(40),
  name: Joi.string().trim().min(2).max(100),
  mobile: Joi.string().trim().pattern(/^[0-9]{10}$/).messages({
    'string.pattern.base': 'Mobile must be a 10-digit number',
  }),
  email: Joi.string().email().lowercase(),
  address: Joi.string().trim().max(250).allow(''),
  role: Joi.string().valid(...VALID_ROLES),
  status: Joi.string().valid('active', 'inactive'),
}).min(1).messages({
  'object.min': 'Provide at least one field to update',
});

const updateStatusSchema = Joi.object({
  status: Joi.string().valid('active', 'inactive').required(),
});

module.exports = { createUserSchema, updateUserSchema, updateStatusSchema, VALID_ROLES };
