import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/tulsi_test';
process.env.JWT_SECRET = 'test_jwt_secret_tulsi_spare_v2';

const notificationService = require('../src/modules/notifications/notification.service');
const Notification = require('../src/models/Notification.model');
const EmployeeRequest = require('../src/models/EmployeeRequest.model');
const User = require('../src/models/User.model');
const ActivityLog = require('../src/models/ActivityLog.model');

describe('Forgot Password Approval (Default Pass@1234 + First Login Forced Change) Flow', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('creates reset request with request_secret and blocks duplicate pending requests', async () => {
    const userId = new mongoose.Types.ObjectId();
    const reqId = new mongoose.Types.ObjectId();
    vi.spyOn(User, 'findOne').mockResolvedValue({
      _id: userId,
      employee_id: 'TS1008',
      name: 'Ravi Patel',
      status: 'active',
    });
    vi.spyOn(Notification, 'findOne').mockResolvedValueOnce(null);
    const createSpy = vi.spyOn(Notification, 'create').mockResolvedValue({
      _id: reqId,
      createdAt: new Date('2026-11-29T10:00:00.000Z'),
    });

    const created = await notificationService.createResetRequest('ts1008');
    expect(created.employee_id).toBe('TS1008');
    expect(created.status).toBe('PENDING');
    expect(created.request_secret).toHaveLength(48);
    expect(createSpy.mock.calls[0][0].metadata.request_secret_hash).toBeTruthy();

    vi.spyOn(Notification, 'findOne').mockResolvedValueOnce({ _id: reqId, is_actioned: false });
    await expect(notificationService.createResetRequest('TS1008')).rejects.toThrow(/already pending/i);
  });

  it('approves request by resetting to default Pass@1234, setting is_first_login=true, and notifying user', async () => {
    const userId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();
    const reqNotifId = new mongoose.Types.ObjectId();
    const decisionNotifId = new mongoose.Types.ObjectId();

    const requestNotif = {
      _id: reqNotifId,
      type: 'PASSWORD_RESET_REQUEST',
      is_actioned: false,
      is_read: false,
      metadata: {
        user_id: userId.toString(),
        employee_id: 'TS1008',
      },
      markModified: vi.fn(),
      save: vi.fn().mockResolvedValue(true),
      toObject() {
        return { ...this };
      },
    };

    const userDoc = {
      _id: userId,
      employee_id: 'TS1008',
      name: 'Ravi Patel',
      password_hash: 'old_hash',
      is_first_login: false,
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(Notification, 'findById').mockResolvedValue(requestNotif);
    vi.spyOn(User, 'findById').mockResolvedValue(userDoc);
    vi.spyOn(Notification, 'create').mockImplementation(async (doc) => ({
      _id: decisionNotifId,
      ...doc,
    }));
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    await notificationService.handleResetAction(reqNotifId.toString(), 'approve', adminId);

    expect(userDoc.password_hash).toBe('Pass@1234');
    expect(userDoc.is_first_login).toBe(true);
    expect(userDoc.save).toHaveBeenCalledTimes(1);
    expect(requestNotif.is_actioned).toBe(true);
    expect(Notification.create.mock.calls[0][0].type).toBe('PASSWORD_RESET_APPROVED');
  });

  it('rejects status checks without valid request_secret and returns APPROVED / REJECTED status for valid secret', async () => {
    const reqId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const crypto = require('crypto');
    const secret = 'valid_device_secret';
    const secretHash = crypto.createHash('sha256').update(secret).digest('hex');

    const reqDoc = {
      _id: reqId,
      type: 'PASSWORD_RESET_REQUEST',
      is_actioned: true,
      metadata: {
        employee_id: 'TS1008',
        user_id: userId.toString(),
        decision: 'rejected',
        request_secret_hash: secretHash,
      },
      updatedAt: new Date('2026-11-29T10:05:00.000Z'),
    };

    vi.spyOn(Notification, 'findById').mockImplementation(() => ({
      lean: vi.fn().mockResolvedValue(reqDoc),
    }));

    await expect(
      notificationService.getResetRequestStatus(reqId.toString(), 'wrong_secret')
    ).rejects.toThrow(/Invalid reset request secret/i);

    vi.spyOn(Notification, 'findOne').mockImplementation(() => ({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: new mongoose.Types.ObjectId(),
          title: 'Password Reset Rejected',
          message: 'Your password reset request was REJECTED by the administrator.',
          createdAt: new Date('2026-11-29T10:05:00.000Z'),
        }),
      }),
    }));

    const rejectedStatus = await notificationService.getResetRequestStatus(reqId.toString(), secret);
    expect(rejectedStatus.status).toBe('REJECTED');
  });

  it('links login-screen password reset notification to EmployeeRequest and syncs approval from inbox', async () => {
    const notifId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    const linkedReqId = new mongoose.Types.ObjectId();
    const decisionNotifId = new mongoose.Types.ObjectId();

    vi.spyOn(EmployeeRequest, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });
    const reqCreateSpy = vi.spyOn(EmployeeRequest, 'create').mockResolvedValue({
      _id: linkedReqId,
      request_type: 'password_reset',
      status: 'new',
    });
    vi.spyOn(Notification, 'updateOne').mockResolvedValue({ modifiedCount: 1 });

    const createdReq = await notificationService.ensureLinkedResetRequest(
      {
        _id: notifId,
        type: 'PASSWORD_RESET_REQUEST',
        is_actioned: false,
        metadata: { user_id: userId, employee_id: 'TS1008', name: 'Ravi Patel', decision: 'pending' },
      },
      { _id: userId, employee_id: 'TS1008', name: 'Ravi Patel' }
    );
    expect(createdReq._id).toEqual(linkedReqId);
    expect(reqCreateSpy.mock.calls[0][0].request_type).toBe('password_reset');
    expect(reqCreateSpy.mock.calls[0][0].linked_notification_id).toEqual(notifId);

    const notifDoc = {
      _id: notifId,
      is_actioned: false,
      is_read: false,
      metadata: { decision: 'pending' },
      markModified: vi.fn(),
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(Notification, 'findById').mockResolvedValue(notifDoc);
    vi.spyOn(Notification, 'create').mockResolvedValue({
      _id: decisionNotifId,
      type: 'PASSWORD_RESET_APPROVED',
      title: 'Password Reset Approved',
      message: 'Approved',
    });

    await notificationService.syncNotificationDecisionFromRequest(notifId, 'approve', {
      _id: userId,
      employee_id: 'TS1008',
    });
    expect(notifDoc.is_actioned).toBe(true);
    expect(notifDoc.metadata.decision).toBe('approved');
    expect(notifDoc.save).toHaveBeenCalledTimes(1);
  });
});
