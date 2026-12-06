const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const os = require('node:os');
const { execFile } = require('node:child_process');
function runPs(cmd) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }, (err, out) => (err ? reject(err) : resolve(out)));
  });
}
function runPrintSlip(payload) {
  return new Promise((resolve, reject) => {
    const tmpPath = path.join(os.tmpdir(), `cookies-slip-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
    const scriptPath = path.join(__dirname, 'lib', 'print-slip.ps1');
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, tmpPath],
      { windowsHide: true, timeout: 15000 },
      (err, _stdout, stderr) => {
        try { fs.unlinkSync(tmpPath); } catch (_) { /* ignore */ }
        if (err) {
          const msg = String(stderr || err.message || 'Printer error').trim();
          return reject(new AppError(`Could not print: ${msg}`, 500));
        }
        resolve();
      }
    );
  });
}
const {
  AppError,
  initDatabase,
  getSettings,
  updateSettings,
  verifyAdminPassword,
  changeAdminPassword,
  updateDefaultRewardPercent,
  findCustomers,
  findCustomersPage,
  getCustomerWithHistory,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  addPurchase,
  redeemRewards,
  adjustBalance,
  transferCustomerCard,
  getTransactionReceipt,
  deleteTransaction,
  deleteTestCustomers,
  getCounts,
  getEndOfDaySummary,
  getAnalysis,
  getAllCustomersForExport,
  getAllTransactionsForExport,
  exportAllData,
  restoreAllData,
  sanitizeCardNumber,
} = require('./lib/db');
const { ensureInitialSeed, seedTestCustomers } = require('./lib/seed');
const { generateCustomersWorkbook } = require('./lib/xlsx');
const { generateCustomersPdf } = require('./lib/pdf');
const { generateEmailDraftEml } = require('./lib/eml');
const { listDrives, browseForFolder, openInExplorer } = require('./lib/windows');
const { performBackup, startDailyBackupScheduler } = require('./lib/backup');

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'cookies_rewards.sqlite');
const EXPORTS_DIR = path.join(__dirname, 'exports');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendBinary(res, statusCode, buffer, contentType, filename) {
  const headers = {
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    'Cache-Control': 'no-store',
  };
  if (filename) {
    headers['Content-Disposition'] = `attachment; filename="${filename}"`;
  }
  res.writeHead(statusCode, headers);
  res.end(buffer);
}

function readJsonBody(req, maxBytes = 10 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new AppError('Request body too large.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new AppError('Invalid JSON payload.', 400));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function formatMoney(pence, currency = '£') {
  return `${currency}${(Number(pence || 0) / 100).toFixed(2)}`;
}

function createAppServer({ dbPath = process.env.COOKIES_DB_PATH || DEFAULT_DB_PATH, enableScheduler = true } = {}) {
  const db = initDatabase(dbPath);
  ensureInitialSeed(db);
  const stopScheduler = enableScheduler ? startDailyBackupScheduler(db) : () => {};
  const adminTokens = new Set();

  function getAdminToken(req, urlObj) {
    const headerToken = req.headers['x-admin-token'];
    if (headerToken && typeof headerToken === 'string') return headerToken.trim();
    const queryToken = urlObj.searchParams.get('admin_token');
    return queryToken ? queryToken.trim() : '';
  }

  function isAdminAuthorized(req, urlObj) {
    const token = getAdminToken(req, urlObj);
    return Boolean(token && adminTokens.has(token));
  }

  function requireAdmin(req, urlObj, res) {
    if (!isAdminAuthorized(req, urlObj)) {
      sendJson(res, 401, { error: 'Admin password required. Please unlock Admin Access in Setup.' });
      return false;
    }
    return true;
  }

  function getParsedPermissions(settings) {
    const def = {
      edit_percent: { a: 0, p: 1 },
      delete_tx: { a: 1, p: settings.delete_tx_requires_admin === '0' ? 0 : 1 },
      update_balance: { a: 1, p: 0 },
      opening_balance: { a: 1, p: 0 },
    };
    try {
      const saved = JSON.parse(settings.permissions || '{}') || {};
      for (const k of Object.keys(def)) {
        if (saved[k]) def[k] = { ...def[k], ...saved[k] };
      }
    } catch (_) { /* ignore */ }
    return def;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = urlObj.pathname;
      const method = req.method || 'GET';

      // API Routes
      if (pathname.startsWith('/api/')) {
        if (method === 'GET' && pathname === '/api/bootstrap') {
          const settings = getSettings(db);
          const counts = getCounts(db);
          const todayStats = getAnalysis(db, 'day').summary;
          const page = findCustomersPage(db, { query: '', limit: 120, offset: 0 });
          return sendJson(res, 200, {
            api_version: 10,
            settings,
            counts,
            today: {
              purchase_pence: todayStats.today_purchase_pence,
              earned_pence: todayStats.today_earned_pence,
              redeemed_pence: todayStats.today_redeemed_pence,
            },
            customers: page.customers,
            total: page.total,
            has_more: page.has_more,
          });
        }

        if (method === 'GET' && pathname === '/api/customers') {
          const q = urlObj.searchParams.get('q') || '';
          const limit = Number(urlObj.searchParams.get('limit') || 120);
          const offset = Number(urlObj.searchParams.get('offset') || 0);
          const page = findCustomersPage(db, { query: q, limit, offset });
          return sendJson(res, 200, {
            ...page,
            query: q,
            cleaned_card: sanitizeCardNumber(q),
          });
        }

        if (method === 'POST' && pathname === '/api/customers') {
          const body = await readJsonBody(req);
          const result = createCustomer(db, {
            ...body,
            _adminAuthorized: isAdminAuthorized(req, urlObj),
          });
          return sendJson(res, 201, result);
        }

        const custMatch = pathname.match(/^\/api\/customers\/(\d+)$/);
        if (custMatch) {
          const id = Number(custMatch[1]);
          if (method === 'GET') {
            return sendJson(res, 200, getCustomerWithHistory(db, id));
          }
          if (method === 'PUT') {
            const body = await readJsonBody(req);
            return sendJson(
              res,
              200,
              updateCustomer(db, id, {
                ...body,
                _adminAuthorized: isAdminAuthorized(req, urlObj),
              })
            );
          }
          if (method === 'DELETE') {
            if (!requireAdmin(req, urlObj, res)) return;
            return sendJson(res, 200, deleteCustomer(db, id));
          }
        }

        const removeCardMatch = pathname.match(/^\/api\/customers\/(\d+)\/card$/);
        if (removeCardMatch && method === 'DELETE') {
          if (!requireAdmin(req, urlObj, res)) return;
          const result = updateCustomer(db, Number(removeCardMatch[1]), { card_number: '' });
          return sendJson(res, 200, result);
        }

        const purchaseMatch = pathname.match(/^\/api\/customers\/(\d+)\/purchase$/);
        if (purchaseMatch && method === 'POST') {
          const id = Number(purchaseMatch[1]);
          const body = await readJsonBody(req);
          return sendJson(res, 201, addPurchase(db, id, body));
        }

        const redeemMatch = pathname.match(/^\/api\/customers\/(\d+)\/redeem$/);
        if (redeemMatch && method === 'POST') {
          const id = Number(redeemMatch[1]);
          const body = await readJsonBody(req);
          return sendJson(res, 201, redeemRewards(db, id, body));
        }

        const adjustMatch = pathname.match(/^\/api\/customers\/(\d+)\/adjust-balance$/);
        if (adjustMatch && method === 'POST') {
          const id = Number(adjustMatch[1]);
          const body = await readJsonBody(req);
          const currentSettings = getSettings(db);
          const pm = getParsedPermissions(currentSettings).update_balance;
          if (!pm.a) {
            return sendJson(res, 403, { error: 'Updating balances is turned off in Setup.' });
          }
          if (pm.p) {
            const tokenOk = isAdminAuthorized(req, urlObj);
            const pwOk = body.admin_password && verifyAdminPassword(db, String(body.admin_password));
            if (!tokenOk && !pwOk) {
              return sendJson(res, 401, {
                error: 'Admin password required to update a customer balance.',
                requires_admin: true,
              });
            }
          }
          return sendJson(res, 201, adjustBalance(db, id, body));
        }

        const transferMatch = pathname.match(/^\/api\/customers\/(\d+)\/transfer-card$/);
        if (transferMatch && method === 'POST') {
          const id = Number(transferMatch[1]);
          const body = await readJsonBody(req);
          return sendJson(res, 200, transferCustomerCard(db, id, body));
        }

        const txDeleteMatch = pathname.match(/^\/api\/transactions\/(\d+)\/delete$/);
        const txMatch = pathname.match(/^\/api\/transactions\/(\d+)$/);
        if (txMatch && method === 'GET') {
          return sendJson(res, 200, getTransactionReceipt(db, Number(txMatch[1])));
        }
        if ((txDeleteMatch && method === 'POST') || (txMatch && method === 'DELETE')) {
          const txId = Number((txDeleteMatch || txMatch)[1]);
          const body = await readJsonBody(req);
          const currentSettings = getSettings(db);
          const pm = getParsedPermissions(currentSettings).delete_tx;
          if (!pm.a) {
            return sendJson(res, 403, { error: 'Deleting transactions is turned off in Setup.' });
          }
          if (currentSettings.delete_tx_requires_admin === '1' || pm.p) {
            const tokenOk = isAdminAuthorized(req, urlObj);
            const pwOk = body.admin_password && verifyAdminPassword(db, String(body.admin_password));
            if (!tokenOk && !pwOk) {
              return sendJson(res, 401, {
                error: 'Admin password required to delete transactions.',
                requires_admin: true,
              });
            }
          }
          return sendJson(res, 200, deleteTransaction(db, txId));
        }

        if (method === 'GET' && pathname === '/api/swiper-status') {
          let devices = [];
          try {
            const out = await runPs(
              "ConvertTo-Json -InputObject @(Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue | Where-Object { $_.Status -eq 'OK' -and $_.Name -match 'magtek|idtech|\\bmsr\\b|magnetic|card reader|card swipe|barcode|scanner|rfid|nfc' -and $_.Name -notmatch 'camera|webcam|printer|scanner and camera|wia|twain' } | Select-Object -ExpandProperty Name)"
            );
            const parsed = JSON.parse(out || '[]');
            devices = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
          } catch (_) {
            devices = [];
          }
          return sendJson(res, 200, { detected: devices.length > 0, devices });
        }

        if (method === 'GET' && pathname === '/api/printers') {
          let printers = [];
          try {
            const out = await runPs('ConvertTo-Json -InputObject @(Get-CimInstance Win32_Printer | Select-Object Name,Default)');
            const parsed = JSON.parse(out || '[]');
            printers = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
          } catch (_) { printers = []; }
          return sendJson(res, 200, { printers, selected: getSettings(db).receipt_printer || '' });
        }
        if (method === 'POST' && pathname === '/api/printers/default') {
          const body = await readJsonBody(req);
          const name = String(body.name || '').trim();
          const settings = updateSettings(db, { receipt_printer: name });
          return sendJson(res, 200, { ok: true, receipt_printer: name, settings });
        }
        if (method === 'POST' && pathname === '/api/print-slip') {
          const body = await readJsonBody(req);
          const currentSettings = getSettings(db);
          const requestedPrinter = body.printer !== undefined ? String(body.printer || '').trim() : '';
          const printer = requestedPrinter || String(currentSettings.receipt_printer || '').trim();
          if (!printer) {
            return sendJson(res, 400, {
              error: 'No POS printer selected in Setup.',
              fallback_browser: true,
            });
          }
          const rawLines = Array.isArray(body.lines) ? body.lines : [];
          const safeLines = rawLines
            .map((line) => {
              if (!line || typeof line !== 'object') return null;
              if (line.type === 'image') {
                if (line.asset === 'pug-logo') {
                  return {
                    type: 'image',
                    path: path.join(PUBLIC_DIR, 'assets', 'cookies-logo-dog.png'),
                  };
                }
                return null;
              }
              return line;
            })
            .filter(Boolean);
          await runPrintSlip({
            printer,
            title: body.title !== undefined
              ? String(body.title)
              : String(currentSettings.shop_name || 'Cookies Pet Shop'),
            subtitle: String(body.subtitle || ''),
            heading: String(body.heading || ''),
            lines: safeLines,
          });
          return sendJson(res, 200, { ok: true, printer });
        }

        if (method === 'POST' && pathname === '/api/verify-override-code') {
          const body = await readJsonBody(req);
          const pw = String(body.password ?? body.code ?? '');
          const valid = verifyAdminPassword(db, pw);
          if (!valid) {
            return sendJson(res, 403, { valid: false, error: 'Incorrect Admin password.' });
          }
          return sendJson(res, 200, { valid: true });
        }

        if (method === 'GET' && pathname === '/api/end-of-day') {
          const date = urlObj.searchParams.get('date') || '';
          return sendJson(res, 200, { ...getEndOfDaySummary(db, date), settings: getSettings(db) });
        }

        if (method === 'GET' && pathname === '/api/analysis') {
          const period = urlObj.searchParams.get('period') || 'month';
          const from = urlObj.searchParams.get('from') || '';
          const to = urlObj.searchParams.get('to') || '';
          return sendJson(res, 200, getAnalysis(db, { period, from, to }));
        }

        if (method === 'GET' && pathname === '/api/admin/status') {
          return sendJson(res, 200, { authenticated: isAdminAuthorized(req, urlObj) });
        }

        if (method === 'POST' && pathname === '/api/admin/login') {
          const body = await readJsonBody(req);
          if (!verifyAdminPassword(db, body.password || '')) {
            return sendJson(res, 401, { error: 'Incorrect admin password.' });
          }
          const token = crypto.randomBytes(24).toString('hex');
          adminTokens.add(token);
          return sendJson(res, 200, { ok: true, token });
        }

        if (method === 'POST' && pathname === '/api/admin/logout') {
          const token = getAdminToken(req, urlObj);
          if (token) adminTokens.delete(token);
          return sendJson(res, 200, { ok: true });
        }

        if (method === 'POST' && pathname === '/api/admin/change-password') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req);
          const result = changeAdminPassword(db, body);
          return sendJson(res, 200, result);
        }

        if (method === 'POST' && pathname === '/api/admin/default-percent') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req);
          const result = updateDefaultRewardPercent(db, body);
          return sendJson(res, 200, result);
        }

        if (method === 'GET' && pathname === '/api/settings') {
          return sendJson(res, 200, { settings: getSettings(db), counts: getCounts(db) });
        }

        if (method === 'PUT' && pathname === '/api/settings') {
          const body = await readJsonBody(req);
          const keys = Object.keys(body || {});
          const nonAdminOnly = keys.every((k) => k === 'card_swiper_enabled');
          if (!nonAdminOnly && !requireAdmin(req, urlObj, res)) return;
          const settings = updateSettings(db, body);
          return sendJson(res, 200, { settings, counts: getCounts(db) });
        }

        if (method === 'GET' && pathname === '/api/drives') {
          if (!requireAdmin(req, urlObj, res)) return;
          const drives = await listDrives();
          return sendJson(res, 200, { drives });
        }

        if (method === 'POST' && pathname === '/api/browse-folder') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req);
          const selected = await browseForFolder(body.initialPath || '');
          return sendJson(res, 200, { path: selected, cancelled: !selected });
        }

        if (method === 'POST' && pathname === '/api/backup/now') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req);
          const settings = getSettings(db);
          const targetDir = body.path || settings.backup_path || path.join(__dirname, 'backups');
          const result = performBackup(db, targetDir, 'manual');
          return sendJson(res, 200, { ...result, settings: getSettings(db) });
        }

        if (method === 'GET' && pathname === '/api/backup/download') {
          if (!requireAdmin(req, urlObj, res)) return;
          const payload = exportAllData(db);
          const dateSlug = new Date().toISOString().slice(0, 10);
          const jsonStr = payload.customers.length > 500
            ? JSON.stringify(payload)
            : JSON.stringify(payload, null, 2);
          const buf = Buffer.from(jsonStr, 'utf8');
          return sendBinary(
            res,
            200,
            buf,
            'application/json; charset=utf-8',
            `cookies-rewards-backup-${dateSlug}.json`
          );
        }

        if (method === 'POST' && pathname === '/api/backup/restore') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req, 100 * 1024 * 1024);
          const result = restoreAllData(db, body);
          return sendJson(res, 200, { ...result, counts: getCounts(db), settings: getSettings(db) });
        }

        if ((method === 'POST' || method === 'GET') && pathname === '/api/backup/email-draft') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = method === 'POST' ? await readJsonBody(req) : {};
          const settings = getSettings(db);
          const payload = exportAllData(db);
          const currency = settings.currency_symbol || '£';
          const totalBal = payload.customers.reduce(
            (s, c) => s + Number(c.rewards_balance_pence || 0),
            0
          );
          const dateSlug = new Date().toISOString().slice(0, 10);
          const backupFilename = `cookies-rewards-backup-${dateSlug}.json`;
          const jsonStr = payload.customers.length > 500
            ? JSON.stringify(payload)
            : JSON.stringify(payload, null, 2);
          const backupBuf = Buffer.from(jsonStr, 'utf8');
          const to = String(
            body.to || urlObj.searchParams.get('to') || settings.default_email_to || ''
          ).trim();
          const subject = `${settings.shop_name || 'Cookies Pet Shop'} - Full Rewards Backup (${dateSlug})`;
          const bodyText = [
            `Hello,`,
            ``,
            `Attached is a full backup of ${settings.shop_name || 'Cookies Pet Shop'} (all customers, balances, settings, and transaction history).`,
            ``,
            `Backup Summary (${new Date().toLocaleString('en-GB', { hour12: false })}):`,
            `- Total Customers: ${payload.customers.length}`,
            `- Total Outstanding Rewards Balance: ${formatMoney(totalBal, currency)}`,
            `- Total Transactions Recorded: ${payload.transactions.length}`,
            ``,
            `To restore this backup later: open Setup -> Backup & Flash Drive -> Restore Backup and select ${backupFilename}.`,
            ``,
            `Sent from Cookies Reward Center.`,
          ].join('\n');

          const emlBuf = generateEmailDraftEml({
            to,
            subject,
            bodyText,
            attachments: [
              {
                filename: backupFilename,
                contentType: 'application/json; charset=utf-8',
                buffer: backupBuf,
              },
            ],
          });

          if (method === 'POST' && body.mode === 'save_and_open') {
            fs.mkdirSync(EXPORTS_DIR, { recursive: true });
            const emlPath = path.join(EXPORTS_DIR, `cookies-backup-email-${dateSlug}.eml`);
            fs.writeFileSync(emlPath, emlBuf);
            if (!body.skipLaunch) {
              openInExplorer(emlPath, true);
            }
            return sendJson(res, 200, {
              ok: true,
              file_path: emlPath,
              backup_filename: backupFilename,
              customer_count: payload.customers.length,
              download_url: `/api/backup/email-draft?to=${encodeURIComponent(to)}&admin_token=${encodeURIComponent(getAdminToken(req, urlObj))}`,
              mailto_url: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`,
            });
          }

          return sendBinary(
            res,
            200,
            emlBuf,
            'message/rfc822',
            `cookies-backup-email-${dateSlug}.eml`
          );
        }

        if (method === 'GET' && pathname === '/api/export/xlsx') {
          if (!requireAdmin(req, urlObj, res)) return;
          const from = urlObj.searchParams.get('from') || '';
          const to = urlObj.searchParams.get('to') || '';
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db, { from, to });
          const transactions = getAllTransactionsForExport(db, { from, to });
          const buf = generateCustomersWorkbook({ customers, transactions, settings });
          const dateSlug = new Date().toISOString().slice(0, 10);
          const rangeSlug = from || to ? `${from || 'start'}_to_${to || dateSlug}` : dateSlug;
          return sendBinary(
            res,
            200,
            buf,
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            `cookies-rewards-balances-${rangeSlug}.xlsx`
          );
        }

        if (method === 'GET' && pathname === '/api/export/pdf') {
          if (!requireAdmin(req, urlObj, res)) return;
          const from = urlObj.searchParams.get('from') || '';
          const to = urlObj.searchParams.get('to') || '';
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db, { from, to });
          const periodLabel =
            from && to ? `${from} to ${to}` : from ? `From ${from}` : to ? `Up to ${to}` : 'All Time';
          const buf = generateCustomersPdf({ customers, settings, periodLabel });
          const dateSlug = new Date().toISOString().slice(0, 10);
          const rangeSlug = from || to ? `${from || 'start'}_to_${to || dateSlug}` : dateSlug;
          return sendBinary(
            res,
            200,
            buf,
            'application/pdf',
            `cookies-rewards-balances-${rangeSlug}.pdf`
          );
        }

        if (method === 'POST' && pathname === '/api/export/email-draft') {
          if (!requireAdmin(req, urlObj, res)) return;
          const body = await readJsonBody(req);
          const from = String(body.from || '').trim();
          const toDate = String(body.toDate || '').trim();
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db, { from, to: toDate });
          const transactions = getAllTransactionsForExport(db, { from, to: toDate });
          const currency = settings.currency_symbol || '£';
          const totalBal = customers.reduce((s, c) => s + Number(c.rewards_balance_pence || 0), 0);
          const dateSlug = new Date().toISOString().slice(0, 10);
          const periodLabel =
            from && toDate ? `${from} to ${toDate}` : from ? `From ${from}` : toDate ? `Up to ${toDate}` : 'All Time';
          const rangeSlug = from || toDate ? `${from || 'start'}_to_${toDate || dateSlug}` : dateSlug;

          const xlsxBuf = generateCustomersWorkbook({ customers, transactions, settings });
          const pdfBuf = generateCustomersPdf({ customers, settings, periodLabel });

          const to = String(body.to || settings.default_email_to || '').trim();
          const includeXlsx = body.includeXlsx !== false;
          const includePdf = body.includePdf !== false;
          const attachments = [];
          if (includeXlsx) {
            attachments.push({
              filename: `cookies-rewards-balances-${rangeSlug}.xlsx`,
              contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              buffer: xlsxBuf,
            });
          }
          if (includePdf) {
            attachments.push({
              filename: `cookies-rewards-balances-${rangeSlug}.pdf`,
              contentType: 'application/pdf',
              buffer: pdfBuf,
            });
          }

          const bodyText = [
            `Hello,`,
            ``,
            `Please find attached the ${settings.shop_name || 'Cookies Pet Shop'} customer rewards report (${periodLabel}).`,
            ``,
            `Summary (${new Date().toLocaleString('en-GB', { hour12: false })}):`,
            `- Period: ${periodLabel}`,
            `- Customers Included: ${customers.length}`,
            `- Total Outstanding Rewards Balance: ${formatMoney(totalBal, currency)}`,
            `- Transactions in Period: ${transactions.length}`,
            ``,
            `Sent from Cookies Reward Center.`,
          ].join('\n');

          const emlBuf = generateEmailDraftEml({
            to,
            subject: `${settings.shop_name || 'Cookies Pet Shop'} - Rewards Report (${periodLabel})`,
            bodyText,
            attachments,
          });

          if (body.mode === 'save_and_open') {
            fs.mkdirSync(EXPORTS_DIR, { recursive: true });
            const emlPath = path.join(EXPORTS_DIR, `cookies-rewards-email-${rangeSlug}.eml`);
            fs.writeFileSync(emlPath, emlBuf);
            if (!body.skipLaunch) {
              openInExplorer(emlPath, true);
            }
            return sendJson(res, 200, {
              ok: true,
              file_path: emlPath,
              summary_text: bodyText,
              mailto_url: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(
                `${settings.shop_name || 'Cookies Pet Shop'} - Rewards Report (${periodLabel})`
              )}&body=${encodeURIComponent(bodyText)}`,
            });
          }

          return sendBinary(
            res,
            200,
            emlBuf,
            'message/rfc822',
            `cookies-rewards-email-${rangeSlug}.eml`
          );
        }

        if (method === 'POST' && pathname === '/api/test-data/delete') {
          const resDelete = deleteTestCustomers(db);
          return sendJson(res, 200, { ...resDelete, counts: getCounts(db) });
        }

        if (method === 'POST' && pathname === '/api/test-data/reseed') {
          const resSeed = seedTestCustomers(db, { force: true });
          return sendJson(res, 200, { ...resSeed, counts: getCounts(db) });
        }

        return sendJson(res, 404, { error: 'API endpoint not found.' });
      }

      // Static files
      let relPath = pathname === '/' ? '/index.html' : pathname;
      relPath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(PUBLIC_DIR, relPath);
      if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // Fallback to index.html for SPA
        const indexPath = path.join(PUBLIC_DIR, 'index.html');
        if (fs.existsSync(indexPath)) {
          const html = fs.readFileSync(indexPath);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(html);
        }
        res.writeHead(404);
        return res.end('Not Found');
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const content = fs.readFileSync(filePath);
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
      });
      return res.end(content);
    } catch (err) {
      const status = err instanceof AppError ? err.statusCode : 500;
      return sendJson(res, status, { error: err.message || 'Internal server error.' });
    }
  });

  server.on('close', () => {
    stopScheduler();
    try {
      db.close();
    } catch {
      // ignore
    }
  });

  return { server, db };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = '127.0.0.1';
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`Cookies Reward Center running locally at http://${HOST}:${PORT}`);
  });
}

module.exports = {
  createAppServer,
};
