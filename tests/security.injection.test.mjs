import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const request = require('supertest');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/tulsi_test';
process.env.JWT_SECRET = 'test_jwt_secret_tulsi_spare_v2';

const User = require('../src/models/User.model');
const { signToken } = require('../src/utils/jwt.util');
const { escapeRegex, buildSafeSort, containsUnsafeKey } = require('../src/middleware/sanitize.middleware');
const app = require('../src/app');

describe('Backend Security, NoSQL Injection Defense & RBAC', () => {
  const pickerId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();
  const pickerToken = signToken({ id: pickerId.toString(), role: 'picker', employee_id: 'TS1024' });
  const adminToken = signToken({ id: adminId.toString(), role: 'admin', employee_id: 'TS0001' });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects NoSQL $ operators in JSON body (login endpoint)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ employee_id: { $ne: '' }, password: { $gt: '' } });

    expect(res.status).toBe(400);
    expect(res.body.error_code).toBe('UNSAFE_INPUT');
  });

  it('rejects NoSQL $ operators in query parameters', async () => {
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue({
        _id: adminId,
        employee_id: 'TS0001',
        role: 'admin',
        status: 'active',
        is_first_login: false,
      }),
    });

    const res = await request(app)
      .get('/api/inventory?search[$regex]=.*&search[$ne]=x')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(400);
    expect(res.body.error_code).toBe('UNSAFE_INPUT');
  });

  it('detects nested prototype pollution & dot-notation keys', () => {
    expect(containsUnsafeKey({ filter: { 'a.b': 1 } })).toBe(true);
    expect(containsUnsafeKey([{ $where: 'sleep(100)' }])).toBe(true);
    expect(containsUnsafeKey({ search: '06439-MAK-003', page: 1 })).toBe(false);
  });

  it('escapes regex metacharacters and restricts sortBy to allowlisted fields', () => {
    expect(escapeRegex('part.*(1)+[a]')).toBe('part\\.\\*\\(1\\)\\+\\[a\\]');
    expect(buildSafeSort('$where', 'asc', ['part_no', 'location'], 'location')).toEqual({ location: 1 });
    expect(buildSafeSort('part_no', 'desc', ['part_no', 'location'], 'location')).toEqual({ part_no: -1 });
  });

  it('blocks deactivated users from accessing protected endpoints', async () => {
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue({
        _id: pickerId,
        employee_id: 'TS1024',
        role: 'picker',
        status: 'inactive',
        is_first_login: false,
      }),
    });

    const res = await request(app)
      .get('/api/scans/my-summary')
      .set('Authorization', `Bearer ${pickerToken}`);

    expect(res.status).toBe(403);
  });

  it('blocks picker from admin routes (users, scan reports, announcements admin, diagnostics, actionReset)', async () => {
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue({
        _id: pickerId,
        employee_id: 'TS1024',
        role: 'picker',
        status: 'active',
        is_first_login: false,
      }),
    });
    vi.spyOn(User, 'updateOne').mockResolvedValue({});

    const routes = [
      ['get', '/api/users'],
      ['get', '/api/scans/report'],
      ['get', '/api/announcements/admin/all'],
      ['get', '/api/system/diagnostics'],
      ['patch', `/api/notifications/${new mongoose.Types.ObjectId()}/action`],
    ];

    for (const [method, url] of routes) {
      const res = await request(app)[method](url).set('Authorization', `Bearer ${pickerToken}`);
      expect(res.status).toBe(403);
    }
  });

  it('returns 404 for retired legacy /api/orders routes', async () => {
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue({
        _id: adminId,
        employee_id: 'TS0001',
        role: 'admin',
        status: 'active',
        is_first_login: false,
      }),
    });
    vi.spyOn(User, 'updateOne').mockResolvedValue({});

    const res = await request(app)
      .get('/api/orders')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
  });
});
