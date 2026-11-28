const fs = require('node:fs');
const path = require('node:path');
const { exportAllData, getSettings, updateSettings } = require('./db');

function timestampSlug(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d}_${hh}-${mm}-${ss}`;
}

function localDateOnly(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function performBackup(db, targetDir, reason = 'manual') {
  const cleanDir = String(targetDir || '').trim();
  if (!cleanDir) {
    throw new Error('No backup folder or flash drive selected.');
  }

  const resolvedDir = path.resolve(cleanDir);
  try {
    if (!fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }
    const stat = fs.statSync(resolvedDir);
    if (!stat.isDirectory()) {
      throw new Error('Selected backup path is not a folder.');
    }
    // Check write permission
    fs.accessSync(resolvedDir, fs.constants.W_OK);
  } catch (err) {
    const msg = `Backup failed (${reason}): cannot write to "${resolvedDir}" — make sure the folder or flash drive is plugged in.`;
    updateSettings(db, { last_backup_status: msg });
    throw new Error(msg);
  }

  const slug = timestampSlug();
  const jsonFile = path.join(resolvedDir, `cookies-backup-${slug}.json`);
  const sqliteFile = path.join(resolvedDir, `cookies-backup-${slug}.sqlite`);

  // Flush WAL so the copied .sqlite file contains 100% of committed data
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');

  const payload = exportAllData(db);
  const jsonStr = payload.customers.length > 500
    ? JSON.stringify(payload)
    : JSON.stringify(payload, null, 2);
  fs.writeFileSync(jsonFile, jsonStr, 'utf8');
  if (db._dbPath && fs.existsSync(db._dbPath)) {
    fs.copyFileSync(db._dbPath, sqliteFile);
  }

  const nowIso = new Date().toISOString();
  const statusMsg = `OK (${reason}): saved ${path.basename(jsonFile)} & ${path.basename(sqliteFile)} to ${resolvedDir}`;
  updateSettings(db, {
    last_backup_at: nowIso,
    last_backup_status: statusMsg,
  });

  return {
    ok: true,
    backup_at: nowIso,
    folder: resolvedDir,
    json_file: jsonFile,
    sqlite_file: sqliteFile,
    customer_count: payload.customers.length,
    transaction_count: payload.transactions.length,
    status: statusMsg,
  };
}

function maybeRunScheduledDailyBackup(db) {
  try {
    const settings = getSettings(db);
    if (settings.auto_backup_enabled !== '1' || !settings.backup_path) return;

    const now = new Date();
    const todayStr = localDateOnly(now);

    if (settings.last_backup_at && settings.last_backup_status.startsWith('OK')) {
      const lastDate = localDateOnly(new Date(settings.last_backup_at));
      if (lastDate === todayStr) return; // Already backed up today
    }

    const [targetHourStr, targetMinStr] = String(settings.auto_backup_time || '17:00').split(':');
    const targetMinutes = Number(targetHourStr) * 60 + Number(targetMinStr);
    const currentMinutes = now.getHours() * 60 + now.getMinutes();

    if (currentMinutes >= targetMinutes) {
      performBackup(db, settings.backup_path, 'daily-auto');
    }
  } catch {
    // Status already recorded in settings.last_backup_status
  }
}

function startDailyBackupScheduler(db) {
  const bootTimer = setTimeout(() => maybeRunScheduledDailyBackup(db), 5000);
  bootTimer.unref();
  const interval = setInterval(() => maybeRunScheduledDailyBackup(db), 5 * 60 * 1000);
  interval.unref();
  return () => {
    clearTimeout(bootTimer);
    clearInterval(interval);
  };
}

module.exports = {
  performBackup,
  maybeRunScheduledDailyBackup,
  startDailyBackupScheduler,
};
