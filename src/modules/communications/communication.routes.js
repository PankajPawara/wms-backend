const express = require('express');
const Joi = require('joi');
const router = express.Router();
const communicationController = require('./communication.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const validate = require('../../middleware/validate.middleware');

const batchReadSchema = Joi.object({
  items: Joi.array()
    .items(
      Joi.object({
        source: Joi.string().valid('communication', 'request', 'notification').required(),
        id: Joi.string().trim().required(),
      })
    )
    .max(100)
    .required(),
});

router.use(authMiddleware);

router.get('/', communicationController.getUnifiedFeed);
router.post('/read-all', communicationController.markAllRead);
router.post('/read-batch', validate(batchReadSchema), communicationController.markBatchRead);
router.post('/:source/:id/read', communicationController.markRead);
router.delete('/:source/:id', communicationController.dismissItem);

module.exports = router;
