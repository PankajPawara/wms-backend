const Joi = require('joi');

const PASSWORD_COMPLEXITY_REGEX = /^(?=.*[A-Z])(?=.*[0-9])(?=.*[^A-Za-z0-9]).{8,}$/;

const loginSchema = Joi.object({
  employee_id: Joi.string().trim().max(100).required().messages({
    'string.empty': 'Employee ID is required',
    'any.required': 'Employee ID is required',
  }),
  password: Joi.string().max(128).required().messages({
    'string.empty': 'Password is required',
    'any.required': 'Password is required',
  }),
  platform: Joi.string().trim().max(32).optional(),
});

const changePasswordSchema = Joi.object({
  current_password: Joi.string().required().messages({
    'any.required': 'Current password is required',
  }),
  new_password: Joi.string().pattern(PASSWORD_COMPLEXITY_REGEX).max(128).required().messages({
    'string.pattern.base': 'Password must be at least 8 characters and include 1 uppercase letter, 1 number, and 1 special character',
    'any.required': 'New password is required',
  }),
  confirm_password: Joi.string().valid(Joi.ref('new_password')).required().messages({
    'any.only': 'Passwords do not match',
    'any.required': 'Confirm password is required',
  }),
});

const updateProfileSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  mobile: Joi.string().trim().pattern(/^[0-9]{10}$/).messages({
    'string.pattern.base': 'Mobile must be a 10-digit number',
  }),
  email: Joi.string().email().lowercase(),
  address: Joi.string().trim().max(250).allow(''),
}).min(1);

module.exports = { loginSchema, changePasswordSchema, updateProfileSchema };
