const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const OVERRIDE_CODE = '987654321';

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
  card_swiper_enabled: '1',
  seeded_once: '0',
};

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
      reward_percent_applied REAL,
      reward_delta_pence INTEGER NOT NULL,
      previous_balance_pence INTEGER NOT NULL,
      new_balance_pence INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tx_customer ON transactions(customer_id);
    CREATE INDEX IF NOT EXISTS idx_tx_created_at ON transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(type);
  `);

  const insertSetting = db.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    insertSetting.run(k, String(v));
  }

  db._dbPath = resolved;
  return db;
}

function getSettings(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    out[row.key] = row.value;
  }
  return out;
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
      if (key === 'auto_backup_enabled' || key === 'card_swiper_enabled' || key === 'seeded_once') {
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

function decorateCustomer(row, defaultPercent) {
  if (!row) return null;
  const effective =
    row.custom_reward_percent !== null && row.custom_reward_percent !== undefined
      ? Number(row.custom_reward_percent)
      : Number(defaultPercent);
  return {
    ...row,
    effective_reward_percent: effective,
    has_custom_percent: row.custom_reward_percent !== null && row.custom_reward_percent !== undefined,
  };
}

function findCustomers(db, query = '', limit = 100) {
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const trimmed = String(query || '').trim();
  const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));

  let rows;
  if (!trimmed) {
    rows = db
      .prepare(
        `SELECT c.*,
          (SELECT MAX(t.created_at) FROM transactions t WHERE t.customer_id = c.id) AS last_activity_at,
          (SELECT COUNT(*) FROM transactions t WHERE t.customer_id = c.id) AS transaction_count
         FROM customers c
         ORDER BY c.updated_at DESC, c.id DESC
         LIMIT ?`
      )
      .all(safeLimit);
  } else {
    const cleanCard = sanitizeCardNumber(trimmed);
    const like = `%${trimmed.toLowerCase()}%`;
    const cardLike = `%${cleanCard.toLowerCase()}%`;
    const digitsOnly = trimmed.replace(/\D/g, '');
    const digitsLike = digitsOnly.length >= 3 ? `%${digitsOnly}%` : null;

    if (digitsLike) {
      rows = db
        .prepare(
          `SELECT c.*,
            (SELECT MAX(t.created_at) FROM transactions t WHERE t.customer_id = c.id) AS last_activity_at,
            (SELECT COUNT(*) FROM transactions t WHERE t.customer_id = c.id) AS transaction_count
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
             c.updated_at DESC, c.id DESC
           LIMIT ?`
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
          safeLimit
        );
    } else {
      rows = db
        .prepare(
          `SELECT c.*,
            (SELECT MAX(t.created_at) FROM transactions t WHERE t.customer_id = c.id) AS last_activity_at,
            (SELECT COUNT(*) FROM transactions t WHERE t.customer_id = c.id) AS transaction_count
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
             c.updated_at DESC, c.id DESC
           LIMIT ?`
        )
        .all(
          like,
          like,
          like,
          like,
          cardLike,
          cleanCard.toLowerCase(),
          `${trimmed.toLowerCase()}%`,
          safeLimit
        );
    }
  }

  return rows.map((r) => decorateCustomer(r, defaultPercent));
}

function getCustomerWithHistory(db, customerId) {
  const id = Number(customerId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError('Invalid customer ID.', 400);
  }
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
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
       FROM transactions WHERE customer_id = ?`
    )
    .get(id);

  return {
    customer: decorateCustomer(row, defaultPercent),
    transactions,
    stats,
  };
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
  if (customPercent !== null) {
    if (String(data.override_code || '').trim() !== OVERRIDE_CODE) {
      throw new AppError('Valid override code (987654321) is required to set a custom customer reward %.', 403);
    }
  }

  const openingPence = toPence(data.opening_balance || 0);
  if (openingPence < 0) {
    throw new AppError('Opening rewards balance cannot be negative.');
  }

  const now = data.created_at ? String(data.created_at) : formatIsoNow();

  db.exec('BEGIN');
  try {
    const result = db
      .prepare(
        `INSERT INTO customers (
          name, phone, address, card_number, notes,
          rewards_balance_pence, custom_reward_percent, is_test, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(name, phone, address, cardNumber, notes, openingPence, customPercent, isTest, now, now);

    const customerId = Number(result.lastInsertRowid);

    if (openingPence > 0) {
      db.prepare(
        `INSERT INTO transactions (
          customer_id, type, purchase_amount_pence, reward_percent_applied,
          reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
        ) VALUES (?, 'OPENING_BALANCE', 0, NULL, ?, 0, ?, ?, ?)`
      ).run(customerId, openingPence, openingPence, 'Transferred opening balance', now);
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
      if (String(data.override_code || '').trim() !== OVERRIDE_CODE) {
        throw new AppError(
          'Valid override code (987654321) is required to change an individual customer reward %.',
          403
        );
      }
      nextCustomPercent = parsed;
    }
  }

  const now = formatIsoNow();
  db.prepare(
    `UPDATE customers
     SET name = ?, phone = ?, address = ?, card_number = ?, notes = ?,
         custom_reward_percent = ?, updated_at = ?
     WHERE id = ?`
  ).run(name, phone, address, cardNumber, notes, nextCustomPercent, now, id);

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

    const rewardDeltaPence = Math.round((purchasePence * effectivePercent) / 100);
    const prevBalance = Number(customer.rewards_balance_pence);
    const newBalance = prevBalance + rewardDeltaPence;

    db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, updated_at = ? WHERE id = ?'
    ).run(newBalance, now, id);

    const txRes = db
      .prepare(
        `INSERT INTO transactions (
          customer_id, type, purchase_amount_pence, reward_percent_applied,
          reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
        ) VALUES (?, 'PURCHASE', ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, purchasePence, effectivePercent, rewardDeltaPence, prevBalance, newBalance, cleanNote, now);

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

    const prevBalance = Number(customer.rewards_balance_pence);
    if (redeemPence > prevBalance) {
      throw new AppError('Cannot redeem more than the customer’s available rewards balance.');
    }

    const newBalance = prevBalance - redeemPence;
    const rewardDeltaPence = -redeemPence;

    db.prepare(
      'UPDATE customers SET rewards_balance_pence = ?, updated_at = ? WHERE id = ?'
    ).run(newBalance, now, id);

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

function getTransactionReceipt(db, transactionId) {
  const txId = Number(transactionId);
  if (!Number.isInteger(txId) || txId <= 0) {
    throw new AppError('Invalid transaction ID.', 400);
  }
  const tx = db.prepare('SELECT * FROM transactions WHERE id = ?').get(txId);
  if (!tx) {
    throw new AppError('Transaction not found.', 404);
  }
  const settings = getSettings(db);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(tx.customer_id);
  return {
    transaction: tx,
    customer: decorateCustomer(customer, Number(settings.default_reward_percent || 5)),
    settings,
  };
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
  const row = db
    .prepare(
      `SELECT
        COUNT(*) AS total_customers,
        COALESCE(SUM(CASE WHEN is_test = 1 THEN 1 ELSE 0 END), 0) AS test_customers,
        COALESCE(SUM(CASE WHEN is_test = 0 THEN 1 ELSE 0 END), 0) AS real_customers,
        COALESCE(SUM(rewards_balance_pence), 0) AS total_outstanding_pence
       FROM customers`
    )
    .get();
  return {
    total_customers: Number(row.total_customers || 0),
    test_customers: Number(row.test_customers || 0),
    real_customers: Number(row.real_customers || 0),
    total_outstanding_pence: Number(row.total_outstanding_pence || 0),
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

function getAnalysis(db, options = 'month') {
  const opts = typeof options === 'string' ? { period: options } : (options || {});
  const validPeriod = ['day', 'week', 'month', 'year'].includes(opts.period) ? opts.period : 'month';
  const counts = getCounts(db);

  const txRows = db
    .prepare(
      `SELECT t.*, c.name AS customer_name, c.is_test
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
       ORDER BY t.created_at ASC, t.id ASC`
    )
    .all();

  const now = new Date();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  const todayKey = localDateKey(now);

  let rangeStart = parseLocalYmd(opts.from, false);
  let rangeEnd = parseLocalYmd(opts.to, true);

  if (!rangeEnd) {
    rangeEnd = todayEnd;
  }
  if (!rangeStart) {
    if (validPeriod === 'day') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() - 29, 0, 0, 0, 0);
    } else if (validPeriod === 'week') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate() - 181, 0, 0, 0, 0);
    } else if (validPeriod === 'month') {
      rangeStart = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth() - 6, 1, 0, 0, 0, 0);
    } else {
      // 'year' default: cover earliest transaction year (or at least 3 years)
      let minYear = now.getFullYear() - 2;
      for (const tx of txRows) {
        const dt = new Date(tx.created_at);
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

  let totalPurchasePence = 0;
  let totalEarnedPence = 0;
  let totalRedeemedPence = 0;
  let totalOpeningPence = 0;
  let filteredTxCount = 0;

  let todayPurchasePence = 0;
  let todayEarnedPence = 0;
  let todayRedeemedPence = 0;

  const buckets = new Map();

  // Pre-build empty chronological buckets spanning [rangeStart, rangeEnd]
  if (validPeriod === 'day') {
    const cursor = new Date(rangeStart.getFullYear(), rangeStart.getMonth(), rangeStart.getDate());
    const endDay = new Date(rangeEnd.getFullYear(), rangeEnd.getMonth(), rangeEnd.getDate());
    let safety = 0;
    while (cursor.getTime() <= endDay.getTime() && safety < 1500) {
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
    while (cursor.getTime() <= endDay.getTime() && safety < 500) {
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

  const startMs = rangeStart.getTime();
  const endMs = rangeEnd.getTime();

  for (const tx of txRows) {
    const dt = new Date(tx.created_at);
    if (Number.isNaN(dt.getTime())) continue;

    const txMs = dt.getTime();
    const txDay = localDateKey(dt);
    const purchase = tx.type === 'PURCHASE' ? Number(tx.purchase_amount_pence || 0) : 0;
    const earned = tx.type === 'PURCHASE' && tx.reward_delta_pence > 0 ? Number(tx.reward_delta_pence) : 0;
    const redeemed = tx.type === 'REDEEM' ? Math.abs(Number(tx.reward_delta_pence || 0)) : 0;
    const opening = tx.type === 'OPENING_BALANCE' ? Number(tx.reward_delta_pence || 0) : 0;

    if (txDay === todayKey) {
      todayPurchasePence += purchase;
      todayEarnedPence += earned;
      todayRedeemedPence += redeemed;
    }

    if (txMs < startMs || txMs > endMs) continue;

    totalPurchasePence += purchase;
    totalEarnedPence += earned;
    totalRedeemedPence += redeemed;
    totalOpeningPence += opening;
    filteredTxCount++;

    let bucketKey;
    if (validPeriod === 'day') bucketKey = txDay;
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
        COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' AND t.created_at >= ? AND t.created_at <= ? THEN t.purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
        COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' AND t.created_at >= ? AND t.created_at <= ? THEN t.reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
        COALESCE(SUM(CASE WHEN t.type = 'REDEEM' AND t.created_at >= ? AND t.created_at <= ? THEN -t.reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence
       FROM customers c
       LEFT JOIN transactions t ON t.customer_id = c.id
       GROUP BY c.id
       ORDER BY total_spent_pence DESC, c.id ASC
       LIMIT 10`
    )
    .all(
      rangeStart.toISOString(),
      rangeEnd.toISOString(),
      rangeStart.toISOString(),
      rangeEnd.toISOString(),
      rangeStart.toISOString(),
      rangeEnd.toISOString()
    );

  const topBalances = db
    .prepare(
      `SELECT id, name, phone, card_number, rewards_balance_pence, custom_reward_percent, is_test
       FROM customers
       ORDER BY rewards_balance_pence DESC, id ASC
       LIMIT 10`
    )
    .all();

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
      transaction_count: filteredTxCount,
      today_purchase_pence: todayPurchasePence,
      today_earned_pence: todayEarnedPence,
      today_redeemed_pence: todayRedeemedPence,
    },
    series: Array.from(buckets.values()),
    topSpenders,
    topBalances,
  };
}

function getAllCustomersForExport(db) {
  const settings = getSettings(db);
  const defaultPercent = Number(settings.default_reward_percent || 5);
  const rows = db
    .prepare(
      `SELECT c.*,
        COALESCE(SUM(CASE WHEN t.type = 'PURCHASE' THEN t.purchase_amount_pence ELSE 0 END), 0) AS total_spent_pence,
        COALESCE(SUM(CASE WHEN t.reward_delta_pence > 0 THEN t.reward_delta_pence ELSE 0 END), 0) AS total_earned_pence,
        COALESCE(SUM(CASE WHEN t.type = 'REDEEM' THEN -t.reward_delta_pence ELSE 0 END), 0) AS total_redeemed_pence,
        MAX(t.created_at) AS last_activity_at
       FROM customers c
       LEFT JOIN transactions t ON t.customer_id = c.id
       GROUP BY c.id
       ORDER BY c.name COLLATE NOCASE ASC, c.id ASC`
    )
    .all();

  return rows.map((r) => decorateCustomer(r, defaultPercent));
}

function getAllTransactionsForExport(db) {
  return db
    .prepare(
      `SELECT t.*, c.name AS customer_name, c.phone AS customer_phone
       FROM transactions t
       JOIN customers c ON c.id = t.customer_id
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
        rewards_balance_pence, custom_reward_percent, is_test, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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
        id, customer_id, type, purchase_amount_pence, reward_percent_applied,
        reward_delta_pence, previous_balance_pence, new_balance_pence, note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    for (const t of payload.transactions) {
      insertTx.run(
        Number(t.id),
        Number(t.customer_id),
        String(t.type),
        Number(t.purchase_amount_pence || 0),
        t.reward_percent_applied === null || t.reward_percent_applied === undefined
          ? null
          : Number(t.reward_percent_applied),
        Number(t.reward_delta_pence || 0),
        Number(t.previous_balance_pence || 0),
        Number(t.new_balance_pence || 0),
        String(t.note || ''),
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
  OVERRIDE_CODE,
  DEFAULT_SETTINGS,
  AppError,
  toPence,
  sanitizeCardNumber,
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
};
