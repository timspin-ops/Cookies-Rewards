const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const {
  OVERRIDE_CODE,
  AppError,
  initDatabase,
  getSettings,
  updateSettings,
  findCustomers,
  getCustomerWithHistory,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  addPurchase,
  redeemRewards,
  getTransactionReceipt,
  deleteTestCustomers,
  getCounts,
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
          const recentCustomers = findCustomers(db, '', 200);
          return sendJson(res, 200, {
            settings,
            counts,
            today: {
              purchase_pence: todayStats.today_purchase_pence,
              earned_pence: todayStats.today_earned_pence,
              redeemed_pence: todayStats.today_redeemed_pence,
            },
            customers: recentCustomers,
          });
        }

        if (method === 'GET' && pathname === '/api/customers') {
          const q = urlObj.searchParams.get('q') || '';
          const limit = Number(urlObj.searchParams.get('limit') || 100);
          const customers = findCustomers(db, q, limit);
          return sendJson(res, 200, { customers, query: q, cleaned_card: sanitizeCardNumber(q) });
        }

        if (method === 'POST' && pathname === '/api/customers') {
          const body = await readJsonBody(req);
          const result = createCustomer(db, body);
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
            return sendJson(res, 200, updateCustomer(db, id, body));
          }
          if (method === 'DELETE') {
            return sendJson(res, 200, deleteCustomer(db, id));
          }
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

        const txMatch = pathname.match(/^\/api\/transactions\/(\d+)$/);
        if (txMatch && method === 'GET') {
          const txId = Number(txMatch[1]);
          return sendJson(res, 200, getTransactionReceipt(db, txId));
        }

        if (method === 'POST' && pathname === '/api/verify-override-code') {
          const body = await readJsonBody(req);
          const valid = String(body.code || '').trim() === OVERRIDE_CODE;
          if (!valid) {
            return sendJson(res, 403, { valid: false, error: 'Incorrect override code.' });
          }
          return sendJson(res, 200, { valid: true });
        }

        if (method === 'GET' && pathname === '/api/analysis') {
          const period = urlObj.searchParams.get('period') || 'month';
          const from = urlObj.searchParams.get('from') || '';
          const to = urlObj.searchParams.get('to') || '';
          return sendJson(res, 200, getAnalysis(db, { period, from, to }));
        }

        if (method === 'GET' && pathname === '/api/settings') {
          return sendJson(res, 200, { settings: getSettings(db), counts: getCounts(db) });
        }

        if (method === 'PUT' && pathname === '/api/settings') {
          const body = await readJsonBody(req);
          const settings = updateSettings(db, body);
          return sendJson(res, 200, { settings, counts: getCounts(db) });
        }

        if (method === 'GET' && pathname === '/api/drives') {
          const drives = await listDrives();
          return sendJson(res, 200, { drives });
        }

        if (method === 'POST' && pathname === '/api/browse-folder') {
          const body = await readJsonBody(req);
          const selected = await browseForFolder(body.initialPath || '');
          return sendJson(res, 200, { path: selected, cancelled: !selected });
        }

        if (method === 'POST' && pathname === '/api/backup/now') {
          const body = await readJsonBody(req);
          const settings = getSettings(db);
          const targetDir = body.path || settings.backup_path || path.join(__dirname, 'backups');
          const result = performBackup(db, targetDir, 'manual');
          return sendJson(res, 200, { ...result, settings: getSettings(db) });
        }

        if (method === 'GET' && pathname === '/api/backup/download') {
          const payload = exportAllData(db);
          const dateSlug = new Date().toISOString().slice(0, 10);
          const buf = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
          return sendBinary(
            res,
            200,
            buf,
            'application/json; charset=utf-8',
            `cookies-rewards-backup-${dateSlug}.json`
          );
        }

        if (method === 'POST' && pathname === '/api/backup/restore') {
          const body = await readJsonBody(req, 50 * 1024 * 1024);
          const result = restoreAllData(db, body);
          return sendJson(res, 200, { ...result, counts: getCounts(db), settings: getSettings(db) });
        }

        if (method === 'GET' && pathname === '/api/export/xlsx') {
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db);
          const transactions = getAllTransactionsForExport(db);
          const buf = generateCustomersWorkbook({ customers, transactions, settings });
          const dateSlug = new Date().toISOString().slice(0, 10);
          return sendBinary(
            res,
            200,
            buf,
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            `cookies-rewards-balances-${dateSlug}.xlsx`
          );
        }

        if (method === 'GET' && pathname === '/api/export/pdf') {
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db);
          const buf = generateCustomersPdf({ customers, settings });
          const dateSlug = new Date().toISOString().slice(0, 10);
          return sendBinary(
            res,
            200,
            buf,
            'application/pdf',
            `cookies-rewards-balances-${dateSlug}.pdf`
          );
        }

        if (method === 'POST' && pathname === '/api/export/email-draft') {
          const body = await readJsonBody(req);
          const settings = getSettings(db);
          const customers = getAllCustomersForExport(db);
          const transactions = getAllTransactionsForExport(db);
          const currency = settings.currency_symbol || '£';
          const totalBal = customers.reduce((s, c) => s + Number(c.rewards_balance_pence || 0), 0);
          const dateSlug = new Date().toISOString().slice(0, 10);

          const xlsxBuf = generateCustomersWorkbook({ customers, transactions, settings });
          const pdfBuf = generateCustomersPdf({ customers, settings });

          const to = String(body.to || settings.default_email_to || '').trim();
          const includeXlsx = body.includeXlsx !== false;
          const includePdf = body.includePdf !== false;
          const attachments = [];
          if (includeXlsx) {
            attachments.push({
              filename: `cookies-rewards-balances-${dateSlug}.xlsx`,
              contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              buffer: xlsxBuf,
            });
          }
          if (includePdf) {
            attachments.push({
              filename: `cookies-rewards-balances-${dateSlug}.pdf`,
              contentType: 'application/pdf',
              buffer: pdfBuf,
            });
          }

          const bodyText = [
            `Hello,`,
            ``,
            `Please find attached the latest ${settings.shop_name || 'Cookies Pet Shop'} customer rewards report.`,
            ``,
            `Summary (${new Date().toLocaleString('en-GB', { hour12: false })}):`,
            `- Total Customers: ${customers.length}`,
            `- Total Outstanding Rewards Balance: ${formatMoney(totalBal, currency)}`,
            `- Total Transactions Recorded: ${transactions.length}`,
            ``,
            `Sent from Cookies Reward Center.`,
          ].join('\n');

          const emlBuf = generateEmailDraftEml({
            to,
            subject: `${settings.shop_name || 'Cookies Pet Shop'} - Customer Rewards Balances (${dateSlug})`,
            bodyText,
            attachments,
          });

          if (body.mode === 'save_and_open') {
            fs.mkdirSync(EXPORTS_DIR, { recursive: true });
            const emlPath = path.join(EXPORTS_DIR, `cookies-rewards-email-${dateSlug}.eml`);
            fs.writeFileSync(emlPath, emlBuf);
            if (!body.skipLaunch) {
              openInExplorer(emlPath, true);
            }
            return sendJson(res, 200, {
              ok: true,
              file_path: emlPath,
              summary_text: bodyText,
              mailto_url: `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(
                `${settings.shop_name || 'Cookies Pet Shop'} - Customer Rewards Balances (${dateSlug})`
              )}&body=${encodeURIComponent(bodyText)}`,
            });
          }

          return sendBinary(
            res,
            200,
            emlBuf,
            'message/rfc822',
            `cookies-rewards-email-${dateSlug}.eml`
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
