const express = require('express');
const router = express.Router();
const userController = require('./user.controller');
const authMiddleware = require('../../middleware/auth.middleware');
const adminMiddleware = require('../../middleware/admin.middleware');
const validate = require('../../middleware/validate.middleware');
const { createUserSchema, updateUserSchema, updateStatusSchema } = require('./user.validation');

// All user management routes require auth + admin
router.use(authMiddleware, adminMiddleware);

router.get('/stats', userController.getStats);
router.get('/presence', userController.getPresence);
router.get('/', userController.getAllUsers);
router.post('/', validate(createUserSchema), userController.createUser);
router.get('/:id', userController.getUserById);
router.put('/:id', validate(updateUserSchema), userController.updateUser);
router.patch('/:id/status', validate(updateStatusSchema), userController.updateUserStatus);
router.post('/:id/reset-password', userController.resetUserPassword);
router.delete('/:id', userController.deleteUser);

module.exports = router;
