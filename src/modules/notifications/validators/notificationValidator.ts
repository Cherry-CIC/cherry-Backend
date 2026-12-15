import Joi from 'joi';

export const testResendEmailSchema = Joi.object({
  to: Joi.string().email().required().messages({
    'string.base': '"to" should be a type of text',
    'string.empty': '"to" cannot be empty',
    'string.email': '"to" must be a valid email',
    'any.required': '"to" is required',
  }),
});

export const registerDeviceTokenSchema = Joi.object({
  token: Joi.string().trim().min(1).max(4096).required(),
  platform: Joi.string().valid('android', 'ios', 'web').required(),
});

export const removeDeviceTokenSchema = Joi.object({
  token: Joi.string().trim().min(1).max(4096).required(),
});

export const notificationListQuerySchema = Joi.object({
  limit: Joi.number().integer().min(1).max(50).default(20),
  cursor: Joi.string().trim().max(256).pattern(/^[^/]+$/).optional(),
});
