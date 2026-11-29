import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/tulsi_test';
process.env.JWT_SECRET = 'test_jwt_secret_tulsi_spare_v2';

const announcementService = require('../src/modules/announcements/announcement.service');
const schedulerService = require('../src/modules/announcements/scheduler.service');
const requestService = require('../src/modules/requests/request.service');
const communicationService = require('../src/modules/communications/communication.service');
const attendanceService = require('../src/modules/attendance/attendance.service');

const Announcement = require('../src/models/Announcement.model');
const AnnouncementReadReceipt = require('../src/models/AnnouncementReadReceipt.model');
const EmployeeRequest = require('../src/models/EmployeeRequest.model');
const Notification = require('../src/models/Notification.model');
const AttendanceSelfRecord = require('../src/models/AttendanceSelfRecord.model');
const ActivityLog = require('../src/models/ActivityLog.model');
const fcmService = require('../src/modules/notifications/fcm.service');

describe('Unified Communications, Durable Scheduling, Employee Requests & Weekly Off Attendance', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects past scheduled publish_at and atomically publishes due items at most once', async () => {
    const adminId = new mongoose.Types.ObjectId();

    await expect(
      announcementService.createAnnouncement(
        {
          title: 'Past Notice',
          body: 'Should fail validation',
          category: 'notice',
          priority: 'high',
          schedule_for_later: true,
          publish_at: new Date(Date.now() - 60000).toISOString(),
        },
        adminId
      )
    ).rejects.toThrow(/in the future/i);

    const dueDoc = {
      _id: new mongoose.Types.ObjectId(),
      title: 'Scheduled Holiday Notice',
      body: 'Warehouse off next Sunday',
      category: 'notice',
      priority: 'normal',
      visibility: 'public',
      status: 'published',
      created_by: adminId,
      send_push: true,
      push_dispatched: false,
    };

    vi.spyOn(Announcement, 'findOneAndUpdate')
      .mockResolvedValueOnce(dueDoc)
      .mockResolvedValueOnce({ ...dueDoc, push_dispatched: true })
      .mockResolvedValue(null); // stops loop & makes second dispatch idempotent no-op!

    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});
    const pushSpy = vi.spyOn(fcmService, 'sendTopicNotification').mockResolvedValue({ success: true });

    const published = await schedulerService.processDueScheduledCommunications(new Date());
    expect(published).toEqual([dueDoc._id.toString()]);
    expect(pushSpy).toHaveBeenCalledTimes(1);

    // Calling dispatch again must be a strict no-op
    const secondDispatch = await schedulerService.dispatchPushIdempotently(dueDoc._id);
    expect(secondDispatch).toBe(false);
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it('enforces employee-to-admin request privacy, blocks secret leakage, and marks admin response unread for sender', async () => {
    const empA = { _id: new mongoose.Types.ObjectId(), name: 'Asha', employee_id: 'TS1010', role: 'picker' };
    const empB = { _id: new mongoose.Types.ObjectId(), name: 'Vikram', employee_id: 'TS1011', role: 'checker' };
    const admin = { _id: new mongoose.Types.ObjectId(), name: 'Chief', employee_id: 'TS0001', role: 'admin' };

    await expect(
      requestService.createRequest(
        { subject: 'Hi', message: 'DM another picker', recipient_id: empB._id.toString() },
        empA
      )
    ).rejects.toThrow(/administrators/i);

    await expect(
      requestService.createRequest(
        { subject: 'Help', message: 'Please use pass@9999 for login', request_type: 'general' },
        empA
      )
    ).rejects.toThrow(/secrets/i);

    const reqId = new mongoose.Types.ObjectId();
    const storedReq = {
      _id: reqId,
      request_code: 'REQ-20261129-ABC123',
      sender_id: empA._id,
      request_type: 'attendance_query',
      subject: 'Sunday shift query',
      message: 'Worked on Nov 29 afternoon.',
      status: 'new',
      responses: [],
      read_by_sender: true,
      read_by_admins: [],
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(EmployeeRequest, 'findById').mockImplementation(() => ({
      populate: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          ...storedReq,
          sender_id: { _id: empA._id, name: empA.name, employee_id: empA.employee_id, role: empA.role },
        }),
      }),
    }));

    // Employee B cannot view Employee A's private request
    await expect(requestService.getRequestById(reqId.toString(), empB)).rejects.toThrow(/own requests/i);

    // Admin responds -> marks read_by_sender false & status responded
    vi.spyOn(EmployeeRequest, 'findById')
      .mockResolvedValueOnce(storedReq)
      .mockImplementationOnce(() => ({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(storedReq),
        }),
      }));
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    await requestService.respondToRequest(
      reqId.toString(),
      { message: 'Verified attendance log and updated payroll note.', status: 'responded' },
      admin
    );

    expect(storedReq.status).toBe('responded');
    expect(storedReq.read_by_sender).toBe(false);
    expect(storedReq.responses).toHaveLength(1);
  });

  it('tracks Sunday weekly_off defaults and manual weekly_off saves without exposing biometrics', async () => {
    const empId = new mongoose.Types.ObjectId();

    vi.spyOn(AttendanceSelfRecord, 'find').mockImplementation(() => ({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([
          { attendance_date: '2026-11-02', self_status: 'present', note: '' },
          // Employee worked on Sunday Nov 8 and manually logged present; remaining Sundays stay weekly_off
          { attendance_date: '2026-11-08', self_status: 'present', note: 'Extra shift' },
          // Employee took manual weekly_off on Wednesday Nov 11
          { attendance_date: '2026-11-11', self_status: 'weekly_off', note: 'Swap off' },
        ]),
      }),
    }));

    const res = await attendanceService.getMonthlyAttendance(empId, '2026-11');
    // Nov 2026 has 5 Sundays: 1, 8, 15, 22, 29. Nov 8 overridden -> 4 Sundays + Nov 11 explicit = 5
    expect(res.default_weekly_off_day).toBe(0);
    expect(res.summary.present).toBe(2);
    expect(res.summary.weekly_off).toBe(5);
    expect(res.weekly_off_dates).toContain('2026-11-01');
    expect(res.weekly_off_dates).toContain('2026-11-11');
    expect(res.weekly_off_dates).not.toContain('2026-11-08');
    expect(res.biometric).toBeUndefined();
  });

  it('marks communication read idempotently via upsert without duplicates', async () => {
    const commId = new mongoose.Types.ObjectId();
    const userId = new mongoose.Types.ObjectId();
    vi.spyOn(Announcement, 'findById').mockImplementation(() => ({
      lean: vi.fn().mockResolvedValue({ _id: commId, status: 'published', visibility: 'public' }),
    }));
    const upsertSpy = vi.spyOn(AnnouncementReadReceipt, 'findOneAndUpdate').mockResolvedValue({
      read_at: new Date('2026-11-29T12:00:00.000Z'),
    });

    const out = await communicationService.markRead('communication', commId.toString(), {
      _id: userId,
      role: 'picker',
    });
    expect(out.is_read).toBe(true);
    expect(upsertSpy).toHaveBeenCalledTimes(1);
    expect(upsertSpy.mock.calls[0][2]).toEqual({ upsert: true, new: true });
  });

  it('computes admin pending_requests_count and unread_count in unified feed and requests list', async () => {
    const adminId = new mongoose.Types.ObjectId();
    const senderId = new mongoose.Types.ObjectId();

    vi.spyOn(Announcement, 'find').mockImplementation(() => ({
      populate: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    }));
    vi.spyOn(AnnouncementReadReceipt, 'find').mockImplementation(() => ({
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
    }));
    vi.spyOn(EmployeeRequest, 'find').mockImplementation(() => ({
      populate: vi.fn().mockReturnThis(),
      sort: vi.fn().mockReturnThis(),
      skip: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([
        {
          _id: new mongoose.Types.ObjectId(),
          request_code: 'REQ-20261129-A1',
          sender_id: { _id: senderId, name: 'Raju', employee_id: 'EMP01', role: 'picker' },
          request_type: 'leave',
          subject: 'Need leave tomorrow',
          message: 'Family work',
          priority: 'high',
          status: 'new',
          read_by_sender: true,
          read_by_admins: [],
          responses: [],
          updatedAt: new Date(),
        },
        {
          _id: new mongoose.Types.ObjectId(),
          request_code: 'REQ-20261129-A2',
          sender_id: { _id: senderId, name: 'Raju', employee_id: 'EMP01', role: 'picker' },
          request_type: 'general',
          subject: 'Solved item',
          message: 'Done',
          priority: 'normal',
          status: 'resolved',
          read_by_sender: true,
          read_by_admins: [adminId],
          responses: [],
          updatedAt: new Date(),
        },
      ]),
    }));
    vi.spyOn(Notification, 'find').mockImplementation(() => ({
      sort: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([
        {
          _id: new mongoose.Types.ObjectId(),
          type: 'PASSWORD_RESET_REQUEST',
          title: 'Reset request',
          message: 'User forgot password',
          is_read: false,
          is_actioned: false,
          createdAt: new Date(),
        },
      ]),
    }));
    vi.spyOn(EmployeeRequest, 'countDocuments')
      .mockResolvedValueOnce(2) // total
      .mockResolvedValueOnce(1) // pending_count
      .mockResolvedValueOnce(1); // unread_count

    const feed = await communicationService.getUnifiedFeed({ _id: adminId, role: 'admin' }, { limit: 15 });
    expect(feed.unread_count).toBe(2); // 1 unread EmployeeRequest + 1 unread PASSWORD_RESET_REQUEST
    expect(feed.unread_by_category.request).toBe(2);
    expect(feed.pending_requests_count).toBe(2); // 1 new EmployeeRequest + 1 unactioned PASSWORD_RESET_REQUEST

    const reqList = await requestService.listAdminRequests({}, adminId);
    expect(reqList.pending_count).toBe(1);
    expect(reqList.unread_count).toBe(1);
  });

  it('dismisses/deletes unified items across communication, request, and notification sources cleanly', async () => {
    const commId = new mongoose.Types.ObjectId();
    const reqId = new mongoose.Types.ObjectId();
    const notifId = new mongoose.Types.ObjectId();
    const empId = new mongoose.Types.ObjectId();
    const user = { _id: empId, role: 'picker' };

    vi.spyOn(Announcement, 'findById').mockImplementation(() => ({
      lean: vi.fn().mockResolvedValue({ _id: commId, visibility: 'public' }),
    }));
    const commDismissSpy = vi.spyOn(AnnouncementReadReceipt, 'findOneAndUpdate').mockResolvedValue({});
    const commRes = await communicationService.dismissItem('communication', commId.toString(), user);
    expect(commRes.deleted).toBe(true);
    expect(commDismissSpy).toHaveBeenCalledTimes(1);

    vi.spyOn(EmployeeRequest, 'findById').mockImplementation(() => ({
      lean: vi.fn().mockResolvedValue({ _id: reqId, sender_id: empId }),
    }));
    const reqUpdateSpy = vi.spyOn(EmployeeRequest, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const reqRes = await communicationService.dismissItem('request', reqId.toString(), user);
    expect(reqRes.deleted).toBe(true);
    expect(reqUpdateSpy).toHaveBeenCalledWith(
      { _id: reqId.toString() },
      { $addToSet: { dismissed_by: empId }, $set: { read_by_sender: true } }
    );

    vi.spyOn(Notification, 'findById').mockResolvedValue({ _id: notifId, user_id: empId });
    const notifDelSpy = vi.spyOn(Notification, 'findByIdAndDelete').mockResolvedValue({});
    const notifRes = await communicationService.dismissItem('notification', notifId.toString(), user);
    expect(notifRes.deleted).toBe(true);
    expect(notifDelSpy).toHaveBeenCalledWith(notifId.toString());
  });

  it('rolls back push_dispatched flag when FCM send fails and transitions scheduled -> published when edited to publish now', async () => {
    const annId = new mongoose.Types.ObjectId();
    const adminId = new mongoose.Types.ObjectId();

    vi.spyOn(Announcement, 'findOneAndUpdate').mockResolvedValueOnce({
      _id: annId,
      title: 'Scheduled Alert',
      body: 'Body text',
      category: 'notice',
      priority: 'high',
      visibility: 'public',
      status: 'published',
      send_push: true,
      push_dispatched: true,
    });
    const rollbackSpy = vi.spyOn(Announcement, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    vi.spyOn(fcmService, 'sendTopicNotification').mockResolvedValueOnce({
      success: false,
      error: 'Firebase Admin SDK not ready',
    });

    const sent = await schedulerService.dispatchPushIdempotently(annId);
    expect(sent).toBe(false);
    expect(rollbackSpy).toHaveBeenCalledWith(
      { _id: annId },
      { $set: { push_dispatched: false, push_sent_at: null } }
    );

    vi.spyOn(Announcement, 'findById').mockResolvedValueOnce({
      _id: annId,
      status: 'scheduled',
      category: 'notice',
      send_push: true,
      title: 'Old Title',
    });
    const updateQuery = {
      populate: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue({
        _id: annId,
        status: 'published',
        title: 'Published Now',
        send_push: true,
      }),
    };
    const updateSpy = vi.spyOn(Announcement, 'findByIdAndUpdate').mockReturnValueOnce(updateQuery);
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});
    vi.spyOn(Announcement, 'findOneAndUpdate').mockResolvedValueOnce(null);

    const updated = await announcementService.updateAnnouncement(
      annId.toString(),
      { title: 'Published Now', publish_mode: 'now' },
      adminId
    );
    expect(updated.status).toBe('published');
    expect(updateSpy).toHaveBeenCalledTimes(1);
    const setArg = updateSpy.mock.calls[0][1].$set;
    expect(setArg.status).toBe('published');
    expect(setArg.published_at).toBeInstanceOf(Date);
  });
});
