const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_ADMIN_PASSWORD = 'Admin123';

const DEFAULT_SETTINGS = {
  default_reward_percent: '5',
  currency_symbol: '£',
  shop_name: 'Cookies Pet Shop',
  backup_path: '',
  auto_backup_enabled: '0',
  auto_backup_time: '17:00',
  last_backup_at: '',
  last_backup_status: '',
  default_email_to: '',
  card_swiper_enabled: '0',
  seeded_once: '0',
  delete_tx_requires_admin: '1',
  show_extra_fields: '0',
  field_config: '',
  permissions: '',
  receipt_printer: '',
  sales_tax_percent: '9.3',
  tax_calc_mode: 'inclusive',
  receipt_for_purchase: '0',
  include_legacy_purse2: '0',
};

function calculatePurchaseSubtotal(purchasePence, taxPercent, taxCalcMode = 'inclusive') {
  const total = Math.max(0, Math.round(Number(purchasePence || 0)));
  const taxPct = Number(taxPercent || 0);
  const mode = taxCalcMode === 'flat' ? 'flat' : 'inclusive';
  if (!Number.isFinite(taxPct) || taxPct <= 0) {
    return { subtotalPence: total, taxPence: 0, taxPercent: 0, taxCalcMode: mode };
  }
  const cleanTaxPct = Math.max(0, Math.min(100, Math.round(taxPct * 100) / 100));
  const rawSubtotal = mode === 'flat'
    ? total * (1 - cleanTaxPct / 100)
    : total / (1 + cleanTaxPct / 100);
  const subtotalPence = Math.max(0, Math.min(total, Math.round(rawSubtotal)));
  return {
    subtotalPence,
    taxPence: total - subtotalPence,
    taxPercent: cleanTaxPct,
    taxCalcMode: mode,
  };
}

class AppError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

function toPence(value) {
  if (value === null || value === undefined || value === '') return 0;
  const cleaned = typeof value === 'string' ? value.replace(/[^0-9.-]/g, '') : value;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) {
    throw new AppError('Please enter a valid money amount.');
  }
  return Math.round(num * 100);
}

function formatIsoNow() {
  return new Date().toISOString();
}

function parseCustomPercent(val) {
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new AppError('Reward percentage must be between 0 and 100.');
  }
  return Math.round(num * 100) / 100;
}

function sanitizeCardNumber(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  // Strip common magnetic stripe track sentinels (%B...^...?;...?)
  if (s.startsWith('%') || s.startsWith(';')) {
    const track2 = s.match(/;([0-9A-Za-z=-]+)\?/);
    if (track2 && track2[1]) {
      s = track2[1].split('=')[0];
    } else {
      s = s.replace(/^[%;]+/, '').split('?')[0].split('^')[0].split('=')[0];
    }
  }
  return s.trim();
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password, storedHash) {
  if (!storedHash || !String(storedHash).includes(':')) return false;
  const [salt, keyHex] = String(storedHash).split(':');
  if (!salt || !keyHex) return false;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derived = crypto.scryptSync(String(password || ''), salt, 64);
    if (keyBuf.length !== derived.length) return false;
    return crypto.timingSafeEqual(keyBuf, derived);
  } catch {
    return false;
  }
}

function initDatabase(dbPath) {
  const resolved = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      card_number TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      rewards_balance_pence INTEGER NOT NULL DEFAULT 0,
      legacy_cash_purse2_pence INTEGER NOT NULL DEFAULT 0,
      custom_reward_percent REAL,
      is_test INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
    CREATE INDEX IF NOT EXISTS idx_customers_address ON customers(address);
    CREATE INDEX IF NOT EXISTS idx_customers_card ON customers(card_number);
    CREATE INDEX IF NOT EXISTS idx_customers_test ON customers(is_test);

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK(type IN ('PURCHASE', 'REDEEM', 'OPENING_BALANCE', 'ADJUSTMENT')),
      purchase_amount_pence INTEGER NOT NULL DEFAULT 0,
      subtotal_amount_pence INTEGER,
      tax_percent_applied REAL,
      tax_calc_mode TEXT,
      reward_percent_applied REAL,
      reward_delta_pence INTEGER NOT NULL,
      previous_balance_pence INTEGER NOT NULL,
      new_balance_pence INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      deleted_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id);
    CREATE INDEX IF NOT EXISTS idx_tx_created_at ON transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
  `);

  const custCols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!custCols.includes('legacy_cash_purse2_pence')) {
    db.exec('ALTER TABLE customers ADD COLUMN legacy_cash_purse2_pence INTEGER NOT NULL DEFAULT 0');
  }

  const txCols = db.prepare('PRAGMA table_info(transactions)').all().map((c) => c.name);
  if (!txCols.includes('is_deleted')) {
    db.exec('ALTER TABLE transactions ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0');
  }
  if (!txCols.includes('deleted_at')) {
    db.exec('ALTER TABLE transactions ADD COLUMN deleted_at TEXT');
  }
  if (!txCols.includes('subtotal_amount_pence')) {
    db.exec('ALTER TABLE transactions ADD COLUMN subtotal_amount_pence INTEGER');
  }
  if (!txCols.includes('tax_percent_applied')) {
    db.exec('ALTER TABLE transactions ADD COLUMN tax_percent_applied REAL');
  }
  if (!txCols.includes('tax_calc_mode')) {
    db.exec('ALTER TABLE transactions ADD COLUMN tax_calc_mode TEXT');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_tx_deleted ON transactions(is_deleted)');

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, String(v));
  }
  const existingAdminHash = db
    .prepare("SELECT value FROM settings WHERE key = 'admin_password_hash'")
    .get();
  if (!existingAdminHash || !existingAdminHash.value) {
    insertSetting.run('admin_password_hash', hashPassword(DEFAULT_ADMIN_PASSWORD));
  }

  db._dbPath = resolved;
  return db;
}

function getRawSetting(db, key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    if (row.key === 'admin_password_hash') continue;
    out[row.key] = row.value;
  }
  return out;
}

function verifyAdminPassword(db, password) {
  const stored = getRawSetting(db, 'admin_password_hash');
  if (!stored) return String(password) === DEFAULT_ADMIN_PASSWORD;
  return verifyPasswordHash(password, stored);
}

function changeAdminPassword(db, { currentPassword, newPassword } = {}) {
  if (!verifyAdminPassword(db, currentPassword)) {
    throw new AppError('Current admin password is incorrect.', 401);
  }
  const cleanNew = String(newPassword || '');
  if (cleanNew.length < 4) {
    throw new AppError('New admin password must be at least 4 characters long.', 400);
  }
  const newHash = hashPassword(cleanNew);
  db.prepare(
    "INSERT INTO settings (key, value) VALUES ('admin_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(newHash);
  return { updated: true };
}

function updateDefaultRewardPercent(db, { percent, scope = 'future' } = {}) {
  const num = Number(percent);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new AppError('Default reward percentage must be between 0 and 100.');
  }
  const cleanPct = Math.round(num * 100) / 100;
  const cleanScope = scope === 'all' ? 'all' : 'future';

  db.exec('BEGIN');
  try {
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('default_reward_percent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    ).run(String(cleanPct));

    let updatedCustomers = 0;
    let updatedPurchases = 0;

    if (cleanScope === 'all') {
      const txRows = db
        .prepare(
          `SELECT t.id, t.customer_id, t.type, t.purchase_amount_pence, t.subtotal_amount_pence, t.reward_delta_pence
           FROM transactions t
           JOIN customers c ON c.id = t.customer_id
           WHERE c.custom_reward_percent IS NULL AND t.is_deleted = 0
           ORDER BY t.customer_id ASC, t.created_at ASC, t.id ASC`
        )
        .all();

      const updateTx = db.prepare(
        `UPDATE transactions
         SET reward_percent_applied = ?, reward_delta_pence = ?, previous_balance_pence = ?, new_balance_pence = ?
         WHERE id = ?`
      );
      const updateCustBal = db.prepare(
        'UPDATE customers SET rewards_balance_pence = ? WHERE id = ?'
      );

      let currentCustId = null;
      let runningBal = 0;

      for (const tx of txRows) {
        if (tx.customer_id !== currentCustId) {
          if (currentCustId !== null) {
            updateCustBal.run(runningBal, currentCustId);
            updatedCustomers++;
          }
          currentCustId = tx.customer_id;
          runningBal = 0;
        }

        const prev = runningBal;
        let nextPct = null;
        let nextDelta = Number(tx.reward_delta_pence || 0);
        let nextBal;

        if (tx.type === 'PURCHASE') {
          nextPct = cleanPct;
          const basisPence =
            tx.subtotal_amount_pence !== null && tx.subtotal_amount_pence !== undefined
              ? Number(tx.subtotal_amount_pence)
              : Number(tx.purchase_amount_pence || 0);
          nextDelta = Math.round((basisPence * cleanPct) / 100);
          nextBal = prev + nextDelta;
          updatedPurchases++;
        } else if (tx.type === 'REDEEM') {
          const requestedRedeem = Math.abs(nextDelta);
          const actualRedeem = Math.min(prev, requestedRedeem);
          nextDelta = -actualRedeem;
          nextBal = prev - actualRedeem;
        } else {
          nextBal = Math.max(0, prev + nextDelta);
        }

        updateTx.run(nextPct, nextDelta, prev, nextBal, tx.id);
        runningBal = nextBal;
      }

      if (currentCustId !== null) {
        updateCustBal.run(runningBal, currentCustId);
        updatedCustomers++;
      }
    }

    db.exec('COMMIT');
    return {
      settings: getSettings(db),
      scope: cleanScope,
      updated_customers: updatedCustomers,
      updated_purchases: updatedPurchases,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function updateSettings(db, patch) {
  const allowed = new Set(Object.keys(DEFAULT_SETTINGS));
  const upsert = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  db.exec('BEGIN');
  try {
    for (const [key, rawVal] of Object.entries(patch || {})) {
      if (!allowed.has(key)) continue;
      let val = rawVal === null || rawVal === undefined ? '' : String(rawVal).trim();
      if (key === 'default_reward_percent') {
        const pct = Number(val);
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
          throw new AppError('Default reward percentage must be between 0 and 100.');
        }
        val = String(Math.round(pct * 100) / 100);
      }
      if (key === 'sales_tax_percent') {
        const taxPct = Number(val);
        if (!Number.isFinite(taxPct) || taxPct < 0 || taxPct > 100) {
          throw new AppError('Sales tax percentage must be between 0 and 100.');
        }
        val = String(Math.round(taxPct * 100) / 100);
      }
      if (key === 'tax_calc_mode') {
        val = val === 'flat' ? 'flat' : 'inclusive';
      }
      if (
        key === 'auto_backup_enabled' ||
        key === 'card_swiper_enabled' ||
        key === 'seeded_once' ||
        key === 'delete_tx_requires_admin' ||
        key === 'show_extra_fields' ||
        key === 'receipt_for_purchase' ||
        key === 'include_legacy_purse2'
      ) {
        val = val === '1' || val === 'true' ? '1' : '0';
      }
      if (key === 'auto_backup_time' && val && !/^\d{2}:\d{2}$/.test(val)) {
        throw new AppError('Auto-backup time must be in HH:MM format.');
      }
      upsert.run(key, val);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return getSettings(db);
}

function decorateCustomer(row, defaultPercent, includeLegacyPurse2 = false) {
  if (!row) return null;
  const effective =
    row.custom_reward_percent !== null && row.custom_reward_percent !== undefined
      ? Number(row.custom_reward_percent)
      : Number(defaultPercent);
  const baseBalance = Number(row.rewards_balance_pence || 0);
  const purse2 = Number(row.legacy_cash_purse2_pence || 0);
  return {
    ...row,
    base_rewards_balance_pence: baseBalance,
    legacy_cash_purse2_pence: purse2,
    rewards_balance_pence: includeLegacyPurse2 ? baseBalance + purse2 : baseBalance,
    effective_reward_percent: effective,
    has_custom_percent: row.custom_reward_percent !== null && row.custom_reward_percent !== undefined,
  };
}

function findCustomersPage(db, { query = '', limit = 120, offset = 0 } = {}) {
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const includeLegacy = settings.include_legacy_purse2 === '1';
  const trimmed = String(query || '').trim();
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 120));
  const safeOffset = Math.max(0, Number(offset) || 0);

  let rows;
  let total;

  const nameQualityTier = `
    CASE
      WHEN TRIM(c.name) GLOB '*[A-Za-z]* *[A-Za-z]*' THEN 0
      WHEN TRIM(c.name) GLOB '*[A-Za-z]*' THEN 1
      WHEN TRIM(c.phone) != '' OR TRIM(c.address) != '' THEN 2
      ELSE 3
    END
  `;

  if (!trimmed) {
    const countRow = db.prepare('SELECT COUNT(*) AS total FROM customers').get();
    total = Number(countRow.total || 0);
    rows = db
      .prepare(
        `SELECT c.*
         FROM customers c
         ORDER BY
           ${nameQualityTier} ASC,
           c.updated_at DESC,
           c.name COLLATE NOCASE ASC,
           c.id ASC
         LIMIT ? OFFSET ?`
      )
      .all(safeLimit, safeOffset);
  } else {
    const cleanCard = sanitizeCardNumber(trimmed);
    const like = `%${trimmed.toLowerCase()}%`;
    const cardLike = `%${cleanCard.toLowerCase()}%`;
    const digitsOnly = trimmed.replace(/\D/g, '');
    const digitsLike = digitsOnly.length >= 3 ? `%${digitsOnly}%` : null;

    if (digitsLike) {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS total
           FROM customers c
           WHERE LOWER(c.name) LIKE ?
              OR LOWER(c.phone) LIKE ?
              OR LOWER(c.address) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.phone, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') LIKE ?`
        )
        .get(like, like, like, like, cardLike, digitsLike);
      total = Number(countRow.total || 0);

      rows = db
        .prepare(
          `SELECT c.*
           FROM customers c
           WHERE LOWER(c.name) LIKE ?
              OR LOWER(c.phone) LIKE ?
              OR LOWER(c.address) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(c.phone, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') LIKE ?
           ORDER BY
             CASE WHEN LOWER(c.card_number) = ? AND c.card_number != '' THEN 0
                  WHEN LOWER(c.name) LIKE ? THEN 1
                  ELSE 2 END,
             ${nameQualityTier} ASC,
             c.updated_at DESC,
             c.name COLLATE NOCASE ASC,
             c.id ASC
           LIMIT ? OFFSET ?`
        )
        .all(
          like,
          like,
          like,
          like,
          cardLike,
          digitsLike,
          cleanCard.toLowerCase(),
          `${trimmed.toLowerCase()}%`,
          safeLimit,
          safeOffset
        );
    } else {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS total
           FROM customers c
           WHERE LOWER(c.name) LIKE ?
              OR LOWER(c.phone) LIKE ?
              OR LOWER(c.address) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR LOWER(c.card_number) LIKE ?`
        )
        .get(like, like, like, like, cardLike);
      total = Number(countRow.total || 0);

      rows = db
        .prepare(
          `SELECT c.*
           FROM customers c
           WHERE LOWER(c.name) LIKE ?
              OR LOWER(c.phone) LIKE ?
              OR LOWER(c.address) LIKE ?
              OR LOWER(c.card_number) LIKE ?
              OR LOWER(c.card_number) LIKE ?
           ORDER BY
             CASE WHEN LOWER(c.card_number) = ? AND c.card_number != '' THEN 0
                  WHEN LOWER(c.name) LIKE ? THEN 1
                  ELSE 2 END,
             ${nameQualityTier} ASC,
             c.updated_at DESC,
             c.name COLLATE NOCASE ASC,
             c.id ASC
           LIMIT ? OFFSET ?`
        )
        .all(
          like,
          like,
          like,
          like,
          cardLike,
          cleanCard.toLowerCase(),
          `${trimmed.toLowerCase()}%`,
          safeLimit,
          safeOffset
        );
    }
  }

  return {
    customers: rows.map((r) => decorateCustomer(r, defaultPercent, includeLegacy)),
    total,
    limit: safeLimit,
    offset: safeOffset,
    has_more: safeOffset + rows.length < total,
  };
}

function findCustomers(db, query = '', limit = 120, offset = 0) {
  return findCustomersPage(db, { query, limit, offset }).customers;
}

function getCustomerWithHistory(db, customerId) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const includeLegacy = settings.include_legacy_purse2 === '1';
  const row = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!row) {
    throw new AppError('Customer not found.', 404);
  }
  const transactions = db
    .prepare(
      'SELECT * FROM transactions WHERE customer_id = ? ORDER BY created_at DESC, id DESC'
    )
    .all(id);

  const stats = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN type = 'PURCHASE' THEN purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
        COALESCE(SUM(CASE WHEN reward_delta_pence > 0 THEN reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
        COALESCE(SUM(CASE WHEN type = 'REDEEM' THEN -reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence
       FROM transactions WHERE customer_id = ? AND is_deleted = 0`
    )
    .get(id);

  return {
    customer: decorateCustomer(row, defaultPercent, includeLegacy),
    transactions,
    stats,
  };
}

function isCustomPercentAuthorized(db, data = {}) {
  if (data._adminAuthorized === true) return true;
  try {
    const pm = JSON.parse(getSettings(db).permissions || '{}');
    if (pm.edit_percent && pm.edit_percent.a && !pm.edit_percent.p) return true;
  } catch (_) { /* ignore */ }
  const candidate = data.admin_password !== undefined ? data.admin_password : data.override_code;
  if (candidate === undefined || candidate === null || String(candidate) === '') return false;
  return verifyAdminPassword(db, String(candidate));
}

function createCustomer(db, data = {}) {
  const name = String(data.name || '').trim();
  const phone = String(data.phone || '').trim();
  const address = String(data.address || '').trim();
  const cardNumber = sanitizeCardNumber(data.card_number || '');
  const notes = String(data.notes || '').trim();
  const isTest = data.is_test ? 1 : 0;

  if (!name && !phone && !address) {
    throw new AppError('Please fill in at least one of Name, Telephone Number, or Address.');
  }

  const customPercent = parseCustomPercent(data.custom_reward_percent);
  if (customPercent !== null && !isCustomPercentAuthorized(db, data)) {
    throw new AppError('Valid Admin password is required to set a custom customer reward %.', 403);
  }

  const openingPence = toPence(data.opening_balance || 0);
  if (openingPence < 0) {
    throw new AppError('Opening rewards balance cannot be negative.');
  }

  let createdIso = data.created_at ? String(data.created_at) : formatIsoNow();
  if (!data.created_at && data.customer_since) {
    const parsedSince = parseLocalYmd(data.customer_since, false);
    if (!parsedSince) {
      throw new AppError('Customer Since must be a valid YYYY-MM-DD date.');
    }
    parsedSince.setHours(12, 0, 0, 0);
    createdIso = parsedSince.toISOString();
  }
  const updatedIso = formatIsoNow();

  db.exec('BEGIN');
  try {
    const result = db
      .prepare(
        `INSERT INTO customers (
          name, phone, address, card_number, notes,
          rewards_balance_pence, custom_reward_percent, is_test, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(name, phone, address, cardNumber, notes, openingPence, customPercent, isTest, createdIso, updatedIso);

    const customerId = Number(result.lastInsertRowid);

    if (openingPence > 0) {
      db.prepare(
        `INSERT INTO transactions (
          customer_id, type, purchase_amount_pence, reward_percent_applied,
          reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
        ) VALUES (?, 'OPENING_BALANCE', 0, NULL, ?, 0, ?, ?, ?)`
      ).run(customerId, openingPence, openingPence, 'Transferred opening balance', createdIso);
    }

    db.exec('COMMIT');
    return getCustomerWithHistory(db, customerId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function updateCustomer(db, customerId, data = {}) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!existing) {
    throw new AppError('Customer not found.', 404);
  }

  const name = data.name !== undefined ? String(data.name || '').trim() : existing.name;
  const phone = data.phone !== undefined ? String(data.phone || '').trim() : existing.phone;
  const address = data.address !== undefined ? String(data.address || '').trim() : existing.address;
  const cardNumber =
    data.card_number !== undefined ? sanitizeCardNumber(data.card_number || '') : existing.card_number;
  const notes = data.notes !== undefined ? String(data.notes || '').trim() : existing.notes;

  if (!name && !phone && !address) {
    throw new AppError('At least one of Name, Telephone Number, or Address must be filled in.');
  }

  let nextCustomPercent = existing.custom_reward_percent;
  if (data.custom_reward_percent !== undefined) {
    const parsed = parseCustomPercent(data.custom_reward_percent);
    const existingNormalized =
      existing.custom_reward_percent === null || existing.custom_reward_percent === undefined
        ? null
        : Number(existing.custom_reward_percent);
    if (parsed !== existingNormalized) {
      if (!isCustomPercentAuthorized(db, data)) {
        throw new AppError(
          'Valid Admin password is required to change an individual customer reward %.',
          403
        );
      }
      nextCustomPercent = parsed;
    }
  }

  let nextCreatedAt = existing.created_at;
  if (data.customer_since !== undefined && data.customer_since !== '') {
    const parsedSince = parseLocalYmd(data.customer_since, false);
    if (!parsedSince) {
      throw new AppError('Customer Since must be a valid YYYY-MM-DD date.');
    }
    parsedSince.setHours(12, 0, 0, 0);
    nextCreatedAt = parsedSince.toISOString();
  }

  const now = formatIsoNow();
  db.prepare(
    `UPDATE customers
     SET name = ?, phone = ?, address = ?, card_number = ?, notes = ?,
         custom_reward_percent = ?, created_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(name, phone, address, cardNumber, notes, nextCustomPercent, nextCreatedAt, now, id);

  return getCustomerWithHistory(db, id);
}

function deleteCustomer(db, customerId) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const res = db.prepare('DELETE FROM customers WHERE id = ?').run(id);
  if (res.changes === 0) {
    throw new AppError('Customer not found.', 404);
  }
  return { deleted: true, id };
}

function addPurchase(db, customerId, { amount, note = '', created_at = null } = {}) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const purchasePence = toPence(amount);
  if (purchasePence <= 0) {
    throw new AppError('Purchase amount must be greater than zero.');
  }

  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const now = created_at ? String(created_at) : formatIsoNow();
  const cleanNote = String(note || '').trim() || 'In-store purchase';

  db.exec('BEGIN');
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) {
      throw new AppError('Customer not found.', 404);
    }

    const effectivePercent =
      customer.custom_reward_percent !== null && customer.custom_reward_percent !== undefined
        ? Number(customer.custom_reward_percent)
        : defaultPercent;

    const taxCalc = calculatePurchaseSubtotal(
      purchasePence,
      settings.sales_tax_percent,
      settings.tax_calc_mode
    );
    const rewardDeltaPence = Math.round((taxCalc.subtotalPence * effectivePercent) / 100);
    const includeLegacy = settings.include_legacy_purse2 === '1';
    const basePrev = Number(customer.rewards_balance_pence);
    const purse2 = Number(customer.legacy_cash_purse2_pence || 0);
    const prevBalance = includeLegacy ? basePrev + purse2 : basePrev;
    const newBase = basePrev + rewardDeltaPence;
    const newBalance = prevBalance + rewardDeltaPence;

    db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, updated_at = ? WHERE id = ?'
    ).run(newBase, now, id);

    const txRes = db
      .prepare(
        `INSERT INTO transactions (
          customer_id, type, purchase_amount_pence, subtotal_amount_pence, tax_percent_applied,
          tax_calc_mode, reward_percent_applied, reward_delta_pence, previous_balance_pence,
          new_balance_pence, note, created_at
        ) VALUES (?, 'PURCHASE', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        purchasePence,
        taxCalc.subtotalPence,
        taxCalc.taxPercent,
        taxCalc.taxCalcMode,
        effectivePercent,
        rewardDeltaPence,
        prevBalance,
        newBalance,
        cleanNote,
        now
      );

    db.exec('COMMIT');

    const transaction = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(Number(txRes.lastInsertRowid));
    const updated = getCustomerWithHistory(db, id);
    return {
      ...updated,
      transaction,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function redeemRewards(db, customerId, { amount, note = '', created_at = null } = {}) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const redeemPence = toPence(amount);
  if (redeemPence <= 0) {
    throw new AppError('Redeem amount must be greater than zero.');
  }

  const now = created_at ? String(created_at) : formatIsoNow();
  const cleanNote = String(note || '').trim() || 'Rewards redeemed for till discount';

  db.exec('BEGIN');
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) {
      throw new AppError('Customer not found.', 404);
    }

    const includeLegacy = getSettings(db).include_legacy_purse2 === '1';
    const basePrev = Number(customer.rewards_balance_pence);
    const purse2 = Number(customer.legacy_cash_purse2_pence || 0);
    const prevBalance = includeLegacy ? basePrev + purse2 : basePrev;
    if (redeemPence > prevBalance) {
      throw new AppError('Cannot redeem more than the customer’s available rewards balance.');
    }

    const newBase = Math.max(0, basePrev - redeemPence);
    const remainderFromPurse2 = Math.max(0, redeemPence - basePrev);
    const newPurse2 = includeLegacy ? Math.max(0, purse2 - remainderFromPurse2) : purse2;
    const newBalance = prevBalance - redeemPence;
    const rewardDeltaPence = -redeemPence;

    db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, legacy_cash_purse2_pence = ?, updated_at = ? WHERE id = ?'
    ).run(newBase, newPurse2, now, id);

    const txRes = db
      .prepare(
        `INSERT INTO transactions (
          customer_id, type, purchase_amount_pence, reward_percent_applied,
          reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
        ) VALUES (?, 'REDEEM', 0, NULL, ?, ?, ?, ?, ?)`
      )
      .run(id, rewardDeltaPence, prevBalance, newBalance, cleanNote, now);

    db.exec('COMMIT');

    const transaction = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(Number(txRes.lastInsertRowid));
    const updated = getCustomerWithHistory(db, id);
    return {
      ...updated,
      transaction,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function adjustBalance(db, customerId, { amount, mode = 'add', note = '', created_at = null } = {}) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }

  const magnitude = toPence(amount);
  if (magnitude <= 0) {
    throw new AppError('Balance amount must be greater than zero.');
  }
  const cleanMode = String(mode || '').trim().toLowerCase();
  if (!['add', 'remove'].includes(cleanMode)) {
    throw new AppError('Choose Add or Remove for the balance update.');
  }

  const now = created_at ? String(created_at) : formatIsoNow();
  const cleanNote = String(note || '').trim() ||
    (cleanMode === 'add' ? 'Rewards balance added by shopkeeper' : 'Rewards balance removed by shopkeeper');

  db.exec('BEGIN');
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) {
      throw new AppError('Customer not found.', 404);
    }

    const includeLegacy = getSettings(db).include_legacy_purse2 === '1';
    const basePrev = Number(customer.rewards_balance_pence);
    const purse2 = Number(customer.legacy_cash_purse2_pence || 0);
    const prevBalance = includeLegacy ? basePrev + purse2 : basePrev;
    const delta = cleanMode === 'add' ? magnitude : -magnitude;
    const newBalance = prevBalance + delta;
    if (newBalance < 0) {
      throw new AppError('Cannot remove more than the customer’s available rewards balance.');
    }

    let newBase = basePrev;
    let newPurse2 = purse2;
    if (cleanMode === 'add') {
      newBase = basePrev + magnitude;
    } else {
      newBase = Math.max(0, basePrev - magnitude);
      const remainderFromPurse2 = Math.max(0, magnitude - basePrev);
      newPurse2 = includeLegacy ? Math.max(0, purse2 - remainderFromPurse2) : purse2;
    }

    db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, legacy_cash_purse2_pence = ?, updated_at = ? WHERE id = ?'
    ).run(newBase, newPurse2, now, id);

    const txRes = db.prepare(
      `INSERT INTO transactions (
        customer_id, type, purchase_amount_pence, reward_percent_applied,
        reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
      ) VALUES (?, 'ADJUSTMENT', 0, NULL, ?, ?, ?, ?, ?)`
    ).run(id, delta, prevBalance, newBalance, cleanNote, now);

    db.exec('COMMIT');
    const transaction = db
      .prepare('SELECT * FROM transactions WHERE id = ?')
      .get(Number(txRes.lastInsertRowid));
    return {
      ...getCustomerWithHistory(db, id),
      transaction,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function transferCustomerCard(db, customerId, data = {}) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const newCardNumber = sanitizeCardNumber(data.new_card_number || data.card_number || '');
  if (!newCardNumber) {
    throw new AppError('Swipe or enter the new Card ID.');
  }

  const now = formatIsoNow();
  db.exec('BEGIN');
  try {
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) {
      throw new AppError('Customer not found.', 404);
    }
    if (newCardNumber !== customer.card_number) {
      const usedBy = db
        .prepare('SELECT id, name, phone FROM customers WHERE card_number = ? AND id != ?')
        .get(newCardNumber, id);
      if (usedBy) {
        throw new AppError(
          `That Card ID is already assigned to ${usedBy.name || usedBy.phone || `customer #${usedBy.id}`}.`,
          409
        );
      }
    }

    const includeLegacy = getSettings(db).include_legacy_purse2 === '1';
    const effectiveBalance = includeLegacy
      ? Number(customer.rewards_balance_pence) + Number(customer.legacy_cash_purse2_pence || 0)
      : Number(customer.rewards_balance_pence);

    const oldCardNumber = customer.card_number || 'no card';
    db.prepare(
      'UPDATE customers SET card_number = ?, updated_at = ? WHERE id = ?'
    ).run(newCardNumber, now, id);

    const txRes = db.prepare(
      `INSERT INTO transactions (
        customer_id, type, purchase_amount_pence, reward_percent_applied,
        reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
      ) VALUES (?, 'ADJUSTMENT', 0, NULL, 0, ?, ?, ?, ?)`
    ).run(
      id,
      effectiveBalance,
      effectiveBalance,
      `Transferred account from ${oldCardNumber} to ${newCardNumber}`,
      now
    );

    db.exec('COMMIT');
    return {
      ...getCustomerWithHistory(db, id),
      transaction: db.prepare('SELECT * FROM transactions WHERE id = ?').get(Number(txRes.lastInsertRowid)),
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function getTransactionReceipt(db, transactionId) {
  const id = Number(transactionId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid transaction ID.', 400);
  }
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
  if (!tx) {
    throw new AppError('Transaction not found.', 404);
  }
  const settings = getSettings(db);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(tx.customer_id);
  return {
    transaction: tx,
    customer: decorateCustomer(
      customer,
      Number(settings.default_reward_percent || 5),
      settings.include_legacy_purse2 === '1'
    ),
    settings,
  };
}

function deleteTransaction(db, transactionId) {
  const id = Number(transactionId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid transaction ID.', 400);
  }

  db.exec('BEGIN');
  try {
    const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(id);
    if (!tx) {
      throw new AppError('Transaction not found.', 404);
    }
    if (Number(tx.is_deleted) === 1) {
      throw new AppError('Transaction is already marked as DELETED.', 400);
    }

    const nowIso = formatIsoNow();
    db.prepare('UPDATE transactions SET is_deleted = 1, deleted_at = ? WHERE id = ?').run(nowIso, id);

    const remaining = db
      .prepare(
        `SELECT id, type, reward_delta_pence
         FROM transactions
         WHERE customer_id = ? AND is_deleted = 0
         ORDER BY created_at ASC, id ASC`
      )
      .all(tx.customer_id);

    const updateTxBal = db.prepare(
      'UPDATE transactions SET reward_delta_pence = ?, previous_balance_pence = ?, new_balance_pence = ? WHERE id = ?'
    );
    let runningBal = 0;
    for (const row of remaining) {
      const prev = runningBal;
      let nextDelta = Number(row.reward_delta_pence || 0);
      let nextBal;
      if (row.type === 'REDEEM') {
        const requested = Math.abs(nextDelta);
        const actual = Math.min(prev, requested);
        nextDelta = -actual;
        nextBal = prev - actual;
      } else {
        nextBal = Math.max(0, prev + nextDelta);
      }
      updateTxBal.run(nextDelta, prev, nextBal, row.id);
      runningBal = nextBal;
    }

    db.prepare('UPDATE customers SET rewards_balance_pence = ?, updated_at = ? WHERE id = ?').run(
      runningBal,
      nowIso,
      tx.customer_id
    );

    db.exec('COMMIT');
    return {
      ...getCustomerWithHistory(db, tx.customer_id),
      deleted_transaction_id: id,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function deleteTestCustomers(db) {
  db.exec('BEGIN');
  try {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM customers WHERE is_test = 1').get();
    db.prepare('DELETE FROM customers WHERE is_test = 1').run();
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('seeded_once', '1') ON CONFLICT(key) DO UPDATE SET value = '1'"
    ).run();
    db.exec('COMMIT');
    return { deleted_count: Number(countRow.cnt || 0) };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function getCounts(db) {
  const includeLegacy = getRawSetting(db, 'include_legacy_purse2') === '1' ? 1 : 0;
  const row = db
    .prepare(
      `SELECT
        COUNT(*) AS total_customers,
        COALESCE(SUM(CASE WHEN is_test = 1 THEN 1 ELSE 0 END), 0) AS test_customers,
        COALESCE(SUM(CASE WHEN is_test = 0 THEN 1 ELSE 0 END), 0) AS real_customers,
        COALESCE(SUM(rewards_balance_pence + CASE WHEN ? = 1 THEN legacy_cash_purse2_pence ELSE 0 END), 0) AS total_outstanding_pence,
        COALESCE(SUM(legacy_cash_purse2_pence), 0) AS total_legacy_purse2_pence,
        COALESCE(SUM(CASE WHEN legacy_cash_purse2_pence > 0 THEN 1 ELSE 0 END), 0) AS legacy_purse2_customers
       FROM customers`
    )
    .get(includeLegacy);
  return {
    total_customers: Number(row.total_customers || 0),
    test_customers: Number(row.test_customers || 0),
    real_customers: Number(row.real_customers || 0),
    total_outstanding_pence: Number(row.total_outstanding_pence || 0),
    total_legacy_purse2_pence: Number(row.total_legacy_purse2_pence || 0),
    legacy_purse2_customers: Number(row.legacy_purse2_customers || 0),
  };
}

function localDateKey(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getWeekStartKey(dateObj) {
  const d = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
  const day = d.getDay(); // 0 = Sun
  const diffToMon = (day + 6) % 7;
  d.setDate(d.getDate() - diffToMon);
  return localDateKey(d);
}

function getMonthKey(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parseLocalYmd(ymd, endOfDay = false) {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(String(ymd).trim())) return null;
  const [y, m, d] = String(ymd).trim().split('-').map(Number);
  const dt = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function getEndOfDaySummary(db, dateStr = '') {
  const clean = String(dateStr || '').trim();
  const now = new Date();
  let dayStart;
  let dayEnd;

  if (!clean) {
    dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  } else {
    dayStart = parseLocalYmd(clean, false);
    dayEnd = parseLocalYmd(clean, true);
    if (!dayStart || !dayEnd) {
      throw new AppError('Invalid date format. Use YYYY-MM-DD.', 400);
    }
  }

  const y = dayStart.getFullYear();
  const m = String(dayStart.getMonth() + 1).padStart(2, '0');
  const d = String(dayStart.getDate()).padStart(2, '0');
  const dateYmd = `${y}-${m}-${d}`;

  const startIso = dayStart.toISOString();
  const endIso = dayEnd.toISOString();

  const row = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN type != 'OPENING_BALANCE' AND reward_delta_pence > 0 THEN reward_delta_pence ELSE 0 END), 0) AS added_rewards_pence,
        COALESCE(SUM(CASE WHEN type = 'REDEEM' THEN -reward_delta_pence ELSE 0 END), 0) AS redeemed_rewards_pence,
        COALESCE(SUM(CASE WHEN type = 'PURCHASE' THEN purchase_amount_pence ELSE 0 END), 0) AS total_purchase_pence,
        COALESCE(SUM(CASE WHEN type = 'PURCHASE' THEN COALESCE(subtotal_amount_pence, purchase_amount_pence) ELSE 0 END), 0) AS total_subtotal_pence
       FROM transactions
       WHERE created_at >= ? AND created_at <= ? AND is_deleted = 0`
    )
    .get(startIso, endIso);

  const transactions = db
    .prepare(
      `SELECT
        t.id, t.type, t.purchase_amount_pence, t.subtotal_amount_pence, t.tax_percent_applied,
        t.reward_delta_pence, t.created_at, t.note,
        c.name AS customer_name, c.card_number AS customer_card, c.phone AS customer_phone
       FROM transactions t
       LEFT JOIN customers c ON c.id = t.customer_id
       WHERE t.created_at >= ? AND t.created_at <= ? AND t.is_deleted = 0 AND t.type != 'OPENING_BALANCE'
       ORDER BY t.created_at ASC, t.id ASC`
    )
    .all(startIso, endIso);

  return {
    date: dateYmd,
    added_rewards_pence: Number(row.added_rewards_pence || 0),
    redeemed_rewards_pence: Number(row.redeemed_rewards_pence || 0),
    total_purchase_pence: Number(row.total_purchase_pence || 0),
    total_subtotal_pence: Number(row.total_subtotal_pence || 0),
    transactions,
  };
}

function getAnalysis(db, options = 'month') {
  const opts = typeof options === 'string' ? { period: options } : (options || {});
  const requestedPeriod = ['auto', 'day', 'week', 'month', 'year'].includes(opts.period)
    ? opts.period
    : 'month';
  const counts = getCounts(db);

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  let rangeStart = parseLocalYmd(opts.from, false);
  let rangeEnd = parseLocalYmd(opts.to, true);

  if (!rangeEnd) {
    rangeEnd = todayEnd;
  }
  if (!rangeStart) {
    if (requestedPeriod === 'day' || requestedPeriod === 'auto') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() - 29, 0, 0, 0, 0);
    } else if (requestedPeriod === 'week') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() - 181, 0, 0, 0, 0);
    } else if (requestedPeriod === 'month') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth() - 6, 1, 0, 0, 0, 0);
    } else {
      const minRow = db.prepare('SELECT MIN(created_at) AS min_dt FROM transactions WHERE is_deleted = 0').get();
      let minYear = now.getFullYear() - 2;
      if (minRow && minRow.min_dt) {
        const dt = new Date(minRow.min_dt);
        if (!Number.isNaN(dt.getTime()) && dt.getFullYear() < minYear) {
          minYear = dt.getFullYear();
        }
      }
      rangeStart = new Date(minYear, 0, 1, 0, 0, 0, 0);
    }
  }

  if (rangeStart.getTime() > rangeEnd.getTime()) {
    throw new AppError('Start date ("From") cannot be after end date ("To").', 400);
  }

  let validPeriod = requestedPeriod;
  if (requestedPeriod === 'auto') {
    const spanDays = Math.max(1, Math.ceil((rangeEnd.getTime() - rangeStart.getTime()) / 86400000));
    if (spanDays <= 35) validPeriod = 'day';
    else if (spanDays <= 180) validPeriod = 'week';
    else if (spanDays <= 730) validPeriod = 'month';
    else validPeriod = 'year';
  }

  const startIso = rangeStart.toISOString();
  const endIso = rangeEnd.toISOString();

  const includeLegacy = getRawSetting(db, 'include_legacy_purse2') === '1' ? 1 : 0;

  const asOfRow = db
    .prepare(
      'SELECT COALESCE(SUM(reward_delta_pence), 0) AS bal FROM transactions WHERE created_at <= ? AND is_deleted = 0'
    )
    .get(endIso);
  const asOfOutstandingPence = Math.max(0, Number(asOfRow.bal || 0)) + (includeLegacy ? counts.total_legacy_purse2_pence : 0);

  const txRows = db
    .prepare(
      `SELECT type, purchase_amount_pence, reward_delta_pence, created_at
       FROM transactions
       WHERE created_at >= ? AND created_at <= ? AND is_deleted = 0
       ORDER BY created_at ASC, id ASC`
    )
    .all(startIso, endIso);

  const todayRow = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN type = 'PURCHASE' THEN purchase_amount_pence ELSE 0 END), 0) AS today_purchase_pence,
        COALESCE(SUM(CASE WHEN type = 'PURCHASE' AND reward_delta_pence > 0 THEN reward_delta_pence ELSE 0 END), 0) AS today_earned_pence,
        COALESCE(SUM(CASE WHEN type = 'REDEEM' THEN -reward_delta_pence ELSE 0 END), 0) AS today_redeemed_pence
       FROM transactions
       WHERE created_at >= ? AND created_at <= ? AND is_deleted = 0`
    )
    .get(todayStart.toISOString(), todayEnd.toISOString());

  let totalPurchasePence = 0;
  let totalEarnedPence = 0;
  let totalRedeemedPence = 0;
  let totalOpeningPence = 0;
  let filteredTxCount = 0;

  const buckets = new Map();

  // Pre-build empty chronological buckets spanning [rangeStart, rangeEnd]
  if (validPeriod === 'day') {
    const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate());
    const endDay = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate());
    let safety = 0;
    while (cursor.getTime() <= endDay.getTime() && safety < 4000) {
      const key = localDateKey(cursor);
      const label = cursor.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
      buckets.set(key, {
        key,
        label,
        purchase_pence: 0,
        earned_pence: 0,
        redeemed_pence: 0,
        tx_count: 0,
      });
      cursor.setDate(cursor.getDate() + 1);
      safety++;
    }
  } else if (validPeriod === 'week') {
    const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate());
    const endDay = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate());
    let safety = 0;
    while (cursor.getTime() <= endDay.getTime() && safety < 600) {
      const key = getWeekStartKey(cursor);
      if (!buckets.has(key)) {
        const [yy, mm, dd] = key.split('-').map(Number);
        const wd = new Date(yy, mm - 1, dd);
        buckets.set(key, {
          key,
          label: `Wk ${wd.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}`,
          purchase_pence: 0,
          earned_pence: 0,
          redeemed_pence: 0,
          tx_count: 0,
        });
      }
      cursor.setDate(cursor.getDate() + 7);
      safety++;
    }
    const endWeekKey = getWeekStartKey(endDay);
    if (!buckets.has(endWeekKey)) {
      const [yy, mm, dd] = endWeekKey.split('-').map(Number);
      const wd = new Date(yy, mm - 1, dd);
      buckets.set(endWeekKey, {
        key: endWeekKey,
        label: `Wk ${wd.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}`,
        purchase_pence: 0,
        earned_pence: 0,
        redeemed_pence: 0,
        tx_count: 0,
      });
    }
  } else if (validPeriod === 'month') {
    const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), 1);
    const endMonth = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), 1);
    let safety = 0;
    while (cursor.getTime() <= endMonth.getTime() && safety < 240) {
      const key = getMonthKey(cursor);
      const label = cursor.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' });
      buckets.set(key, {
        key,
        label,
        purchase_pence: 0,
        earned_pence: 0,
        redeemed_pence: 0,
        tx_count: 0,
      });
      cursor.setMonth(cursor.getMonth() + 1);
      safety++;
    }
  } else {
    const startYear = rangeStart.getFullYear();
    const endYear = rangeEnd.getFullYear();
    for (let yr = startYear; yr <= endYear; yr++) {
      const key = String(yr);
      buckets.set(key, {
        key,
        label: key,
        purchase_pence: 0,
        earned_pence: 0,
        redeemed_pence: 0,
        tx_count: 0,
      });
    }
  }

  for (const tx of txRows) {
    const dt = new Date(tx.created_at);
    if (Number.isNaN(dt.getTime())) continue;

    const purchase = tx.type === 'PURCHASE' ? Number(tx.purchase_amount_pence || 0) : 0;
    const earned = tx.type === 'PURCHASE' && tx.reward_delta_pence > 0 ? Number(tx.reward_delta_pence) : 0;
    const redeemed = tx.type === 'REDEEM' ? Math.abs(Number(tx.reward_delta_pence || 0)) : 0;
    const opening = tx.type === 'OPENING_BALANCE' ? Number(tx.reward_delta_pence || 0) : 0;

    totalPurchasePence += purchase;
    totalEarnedPence += earned;
    totalRedeemedPence += redeemed;
    totalOpeningPence += opening;
    filteredTxCount++;

    let bucketKey;
    if (validPeriod === 'day') bucketKey = localDateKey(dt);
    else if (validPeriod === 'week') bucketKey = getWeekStartKey(dt);
    else if (validPeriod === 'month') bucketKey = getMonthKey(dt);
    else bucketKey = String(dt.getFullYear());

    if (buckets.has(bucketKey)) {
      const b = buckets.get(bucketKey);
      b.purchase_pence += purchase;
      b.earned_pence += earned;
      b.redeemed_pence += redeemed;
      b.tx_count += 1;
    }
  }

  const topSpenders = db
    .prepare(
      `SELECT c.id, c.name, c.phone, c.rewards_balance_pence, c.is_test,
        COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' THEN t.purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
        COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' THEN t.reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
        COALESCE(SUM(CASE WHEN t.type = 'REDEEM' THEN -t.reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
       WHERE t.created_at >= ? AND t.created_at <= ? AND t.is_deleted = 0
       GROUP BY c.id
       HAVING total_spent_pence > 0 OR total_redeemed_pence > 0
       ORDER BY total_spent_pence DESC, c.id ASC
       LIMIT 10`
    )
    .all(startIso, endIso);

  const topBalances = db
    .prepare(
      `SELECT id, name, phone, card_number,
        (rewards_balance_pence + CASE WHEN ? = 1 THEN legacy_cash_purse2_pence ELSE 0 END) AS rewards_balance_pence,
        custom_reward_percent, is_test
       FROM customers
       ORDER BY (rewards_balance_pence + CASE WHEN ? = 1 THEN legacy_cash_purse2_pence ELSE 0 END) DESC, id ASC
       LIMIT 10`
    )
    .all(includeLegacy, includeLegacy);

  return {
    period: validPeriod,
    range: {
      from: localDateKey(rangeStart),
      to: localDateKey(rangeEnd),
    },
    summary: {
      ...counts,
      total_purchase_pence: totalPurchasePence,
      total_earned_pence: totalEarnedPence,
      total_redeemed_pence: totalRedeemedPence,
      total_opening_pence: totalOpeningPence,
      net_rewards_delta_pence: totalEarnedPence - totalRedeemedPence,
      as_of_outstanding_pence: asOfOutstandingPence,
      transaction_count: filteredTxCount,
      today_purchase_pence: Number(todayRow.today_purchase_pence || 0),
      today_earned_pence: Number(todayRow.today_earned_pence || 0),
      today_redeemed_pence: Number(todayRow.today_redeemed_pence || 0),
    },
    series: Array.from(buckets.values()),
    topSpenders,
    topBalances,
  };
}

function resolveExportBounds(from = '', to = '') {
  const cleanFrom = String(from || '').trim();
  const cleanTo = String(to || '').trim();
  if (!cleanFrom && !cleanTo) return null;

  let rangeStart = cleanFrom ? parseLocalYmd(cleanFrom, false) : new Date(1970, 0, 1, 0, 0, 0, 0);
  if (cleanFrom && !rangeStart) {
    throw new AppError('Start date ("From") must be in YYYY-MM-DD format.', 400);
  }

  let rangeEnd;
  if (cleanTo) {
    rangeEnd = parseLocalYmd(cleanTo, true);
    if (!rangeEnd) {
      throw new AppError('End date ("To") must be in YYYY-MM-DD format.', 400);
    }
  } else {
    const now = new Date();
    rangeEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  }

  if (rangeStart.getTime() > rangeEnd.getTime()) {
    throw new AppError('Start date ("From") cannot be after end date ("To").', 400);
  }

  return {
    startIso: rangeStart.toISOString(),
    endIso: rangeEnd.toISOString(),
    from: cleanFrom || localDateKey(rangeStart),
    to: cleanTo || localDateKey(rangeEnd),
  };
}

function getAllCustomersForExport(db, { from = '', to = '' } = {}) {
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const includeLegacy = settings.include_legacy_purse2 === '1';
  const bounds = resolveExportBounds(from, to);

  const rows = bounds
    ? db
        .prepare(
          `SELECT c.*,
            COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' THEN t.purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
            COALESCE(SUM(CASE WHEN t.reward_delta_pence > 0 THEN t.reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
            COALESCE(SUM(CASE WHEN t.type = 'REDEEM' THEN -t.reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence,
            MAX(t.created_at) AS last_activity_at
           FROM customers c
           JOIN transactions t ON t.customer_id = c.id
           WHERE t.created_at >= ? AND t.created_at <= ? AND t.is_deleted = 0
           GROUP BY c.id
           ORDER BY c.name COLLATE NOCASE ASC, c.id ASC`
        )
        .all(bounds.startIso, bounds.endIso)
    : db
        .prepare(
          `SELECT c.*,
            COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' THEN t.purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
            COALESCE(SUM(CASE WHEN t.reward_delta_pence > 0 THEN t.reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
            COALESCE(SUM(CASE WHEN t.type = 'REDEEM' THEN -t.reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence,
            MAX(t.created_at) AS last_activity_at
           FROM customers c
           LEFT JOIN transactions t ON t.customer_id = c.id AND t.is_deleted = 0
           GROUP BY c.id
           ORDER BY c.name COLLATE NOCASE ASC, c.id ASC`
        )
        .all();

  return rows.map((r) => decorateCustomer(r, defaultPercent, includeLegacy));
}

function getAllTransactionsForExport(db, { from = '', to = '' } = {}) {
  const bounds = resolveExportBounds(from, to);
  if (bounds) {
    return db
      .prepare(
        `SELECT t.*, c.name AS customer_name, c.phone AS customer_phone
         FROM transactions t
         JOIN customers c ON c.id = t.customer_id
         WHERE t.created_at >= ? AND t.created_at <= ? AND t.is_deleted = 0
         ORDER BY t.created_at DESC, t.id DESC`
      )
      .all(bounds.startIso, bounds.endIso);
  }

  return db
    .prepare(
      `SELECT t.*, c.name AS customer_name, c.phone AS customer_phone
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
       WHERE t.is_deleted = 0
       ORDER BY t.created_at DESC, t.id DESC`
    )
    .all();
}

function exportAllData(db) {
  return {
    app: 'Cookies Reward Center',
    version: 1,
    exported_at: formatIsoNow(),
    settings: getSettings(db),
    customers: db.prepare('SELECT * FROM customers ORDER BY id ASC').all(),
    transactions: db.prepare('SELECT * FROM transactions ORDER BY id ASC').all(),
  };
}

function restoreAllData(db, payload) {
  if (!payload || !Array.isArray(payload.customers) || !Array.isArray(payload.transactions)) {
    throw new AppError('Invalid backup file format. Expected customers and transactions lists.');
  }

  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM transactions; DELETE FROM customers;');

    const insertCustomer = db.prepare(
      `INSERT INTO customers (
        id, name, phone, address, card_number, notes,
        rewards_balance_pence, legacy_cash_purse2_pence, custom_reward_percent, is_test, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const c of payload.customers) {
      insertCustomer.run(
        Number(c.id),
        String(c.name || ''),
        String(c.phone || ''),
        String(c.address || ''),
        String(c.card_number || ''),
        String(c.notes || ''),
        Number(c.rewards_balance_pence || 0),
        Number(c.legacy_cash_purse2_pence || 0),
        c.custom_reward_percent === null || c.custom_reward_percent === undefined
          ? null
          : Number(c.custom_reward_percent),
        c.is_test ? 1 : 0,
        String(c.created_at || formatIsoNow()),
        String(c.updated_at || formatIsoNow())
      );
    }

    const insertTx = db.prepare(
      `INSERT INTO transactions (
        id, customer_id, type, purchase_amount_pence, subtotal_amount_pence, tax_percent_applied,
        tax_calc_mode, reward_percent_applied, reward_delta_pence, previous_balance_pence,
        new_balance_pence, note, is_deleted, deleted_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const t of payload.transactions) {
      insertTx.run(
        Number(t.id),
        Number(t.customer_id),
        String(t.type),
        Number(t.purchase_amount_pence || 0),
        t.subtotal_amount_pence === null || t.subtotal_amount_pence === undefined
          ? null
          : Number(t.subtotal_amount_pence),
        t.tax_percent_applied === null || t.tax_percent_applied === undefined
          ? null
          : Number(t.tax_percent_applied),
        t.tax_calc_mode ? String(t.tax_calc_mode) : null,
        t.reward_percent_applied === null || t.reward_percent_applied === undefined
          ? null
          : Number(t.reward_percent_applied),
        Number(t.reward_delta_pence || 0),
        Number(t.previous_balance_pence || 0),
        Number(t.new_balance_pence || 0),
        String(t.note || ''),
        t.is_deleted ? 1 : 0,
        t.deleted_at ? String(t.deleted_at) : null,
        String(t.created_at || formatIsoNow())
      );
    }

    if (payload.settings && typeof payload.settings === 'object') {
      const upsertSetting = db.prepare(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      );
      for (const [k, v] of Object.entries(payload.settings)) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k)) {
          upsertSetting.run(k, String(v ?? ''));
        }
      }
    }

    db.exec('COMMIT');
    return {
      restored_customers: payload.customers.length,
      restored_transactions: payload.transactions.length,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = {
  DEFAULT_SETTINGS,
  DEFAULT_ADMIN_PASSWORD,
  AppError,
  toPence,
  calculatePurchaseSubtotal,
  sanitizeCardNumber,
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
};
