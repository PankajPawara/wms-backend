const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const path = require('path');

const { noSqlSanitizeMiddleware } = require('./middleware/sanitize.middleware');
const authRoutes = require('./modules/auth/auth.routes');
const userRoutes = require('./modules/users/user.routes');
const inventoryRoutes = require('./modules/inventory/inventory.routes');
const scanRoutes = require('./modules/scans/scan.routes');
const announcementRoutes = require('./modules/announcements/announcement.routes');
const communicationRoutes = require('./modules/communications/communication.routes');
const requestRoutes = require('./modules/requests/request.routes');
const attendanceRoutes = require('./modules/attendance/attendance.routes');
const syncRoutes = require('./modules/sync/sync.routes');
const systemRoutes = require('./modules/system/system.routes');
const notificationRoutes = require('./modules/notifications/notification.routes');
const partsMasterRoutes = require('./modules/parts-master/parts-master.routes');
const errorMiddleware = require('./middleware/error.middleware');
const { initializeFirebase } = require('./config/firebase');

if (process.env.NODE_ENV !== 'test') {
  initializeFirebase();
}

const app = express();
app.set('trust proxy', 1);

// --- CORS ---
app.use(cors({ origin: '*' }));

// --- Body parsers ---
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// --- NoSQL operator & prototype pollution guard ---
app.use(noSqlSanitizeMiddleware);

// --- Static uploads ---
app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

// --- Rate limiting ---
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_IN_TEST !== 'true',
  message: { success: false, message: 'Too many requests, please try again later.', error_code: 'RATE_LIMITED' },
});
app.use('/api', limiter);

// --- Routes ---
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/scans', scanRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/communications', communicationRoutes);
app.use('/api/requests', requestRoutes);
app.use('/api/attendance', attendanceRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/system', systemRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/parts-master', partsMasterRoutes);

// --- 404 handler ---
app.use('*', (req, res) => {
  res.status(404).json({ success: false, message: 'Route not found', error_code: 'NOT_FOUND' });
});

// --- Global error handler (must be last) ---
app.use(errorMiddleware);

module.exports = app;
