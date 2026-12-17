import Joi from 'joi';

export const updateImpactVisibilitySchema = Joi.object({
  visibleOnProfile: Joi.boolean().strict().required().messages({
    'boolean.base': '"visibleOnProfile" must be a boolean',
    'any.required': '"visibleOnProfile" is required',
  }),
});
