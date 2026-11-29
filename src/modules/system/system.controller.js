const mongoose = require('mongoose');
const { version } = require('../../../package.json');
const Inventory = require('../../models/Inventory.model');
const InventoryVersion = require('../../models/InventoryVersion.model');
const InventoryImport = require('../../models/InventoryImport.model');
const ScanEvent = require('../../models/ScanEvent.model');
const Announcement = require('../../models/Announcement.model');
const User = require('../../models/User.model');
const ActivityLog = require('../../models/ActivityLog.model');
const SystemConfig = require('../../models/SystemConfig.model');
const { successResponse } = require('../../utils/response.util');
const { ensureDueScheduledProcessed } = require('../announcements/scheduler.service');

const WORK_HOURS = {
  timezone: 'Asia/Kolkata',
  start: '08:30',
  end: '21:30',
  working_days: [1, 2, 3, 4, 5, 6],
};

const healthCheck = async (req, res) => {
  const dbState = mongoose.connection.readyState;
  const dbStatus = dbState === 1 ? 'connected' : 'disconnected';
  if (dbState === 1) {
    ensureDueScheduledProcessed().catch(() => {});
  }
  res.status(dbState === 1 ? 200 : 503).json({
    success: dbState === 1,
    message: 'TULSI SPARE Backend',
    data: {
      status: dbState === 1 ? 'healthy' : 'unhealthy',
      db: dbStatus,
      version,
      timestamp: new Date().toISOString(),
    },
  });
};

const getAppConfig = async (req, res, next) => {
  try {
    let config = await SystemConfig.findOne();
    if (!config) {
      config = await SystemConfig.create({
        latest_apk_version: '2.0.0',
        apk_download_url: 'https://github.com/PankajPawara/wms-mobile/releases/latest',
        force_apk_update: false,
      });
    }

    const inventoryVersion = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();

    return res.status(200).json(
      successResponse('App Config', {
        app_brand: 'TULSI SPARE',
        latest_apk_version: config.latest_apk_version,
        apk_download_url: config.apk_download_url,
        force_apk_update: config.force_apk_update,
        latest_inventory_version: inventoryVersion ? inventoryVersion.version : 'v0',
        original_filename: inventoryVersion ? (inventoryVersion.original_filename || inventoryVersion.file_name || '') : '',
        import_id: inventoryVersion ? (inventoryVersion.import_id || '') : '',
        source_label: inventoryVersion ? (inventoryVersion.source_label || 'Excel Upload') : '',
        work_hours: WORK_HOURS,
      })
    );
  } catch (err) { next(err); }
};

const getSystemInfo = async (req, res, next) => {
  try {
    const inventoryVersion = await InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean();
    const recentActivityRaw = await ActivityLog.find()
      .populate('user_id', 'name employee_id role')
      .sort({ createdAt: -1 })
      .limit(30)
      .lean();
    const recentActivity = recentActivityRaw
      .filter((act) => !act.user_id || act.user_id.role !== 'developer')
      .slice(0, 12);

    return res.status(200).json(
      successResponse('System info', {
        app_brand: 'TULSI SPARE',
        app_version: version,
        db_status: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        inventory_version: inventoryVersion ? inventoryVersion.version : 'v0',
        original_filename: inventoryVersion ? (inventoryVersion.original_filename || inventoryVersion.file_name || '') : '',
        recent_activity: recentActivity,
      })
    );
  } catch (err) { next(err); }
};

const getDiagnostics = async (req, res, next) => {
  try {
    const [invCount, userCount, scanCount, announcementCount, importCount, activeVersion, recentImports] = await Promise.all([
      Inventory.countDocuments(),
      User.countDocuments({ role: { $ne: 'developer' } }),
      ScanEvent.countDocuments(),
      Announcement.countDocuments(),
      InventoryImport.countDocuments(),
      InventoryVersion.findOne({ is_active: true }).sort({ createdAt: -1 }).lean(),
      InventoryImport.find().sort({ createdAt: -1 }).limit(5).lean(),
    ]);

    return res.status(200).json(
      successResponse('Diagnostics fetched', {
        db_status: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        uptime_seconds: Math.round(process.uptime()),
        work_hours: WORK_HOURS,
        collections: {
          inventory: invCount,
          users: userCount,
          scan_events: scanCount,
          announcements: announcementCount,
          inventory_imports: importCount,
        },
        active_version: activeVersion,
        recent_imports: recentImports,
      })
    );
  } catch (err) { next(err); }
};

module.exports = { healthCheck, getAppConfig, getSystemInfo, getDiagnostics };
