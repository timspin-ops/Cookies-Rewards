const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { DatabaseSync } = require('node:sqlite');
const { createAppServer } = require('../server');

function parseZipEntries(zipBuf) {
  const entries = {};
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compMethod = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const name = zipBuf.slice(nameStart, nameStart + nameLen).toString('utf8');
    const dataStart = nameStart + nameLen + extraLen;
    const compData = zipBuf.slice(dataStart, dataStart + compSize);
    entries[name] = compMethod === 8 ? zlib.inflateRawSync(compData).toString('utf8') : compData.toString('utf8');
    offset = dataStart + compSize;
  }
  return entries;
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cookies-rewards-test-'));
  const dbPath = path.join(tmpDir, 'test.sqlite');
  const backupDir = path.join(tmpDir, 'usb-backup');
  fs.mkdirSync(backupDir, { recursive: true });

  const { server } = createAppServer({ dbPath, enableScheduler: false });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function req(method, urlPath, body = null, adminToken = '') {
    const opts = { method, headers: {} };
    if (adminToken) {
      opts.headers['X-Admin-Token'] = adminToken;
    }
    if (body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${urlPath}`, opts);
    const ct = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    const data = ct.includes('application/json') ? JSON.parse(buf.toString('utf8')) : buf;
    return { status: res.status, headers: res.headers, data };
  }

  try {
    // 1. Bootstrap & 7,000 pre-populated test customers over 10 years
    const boot = await req('GET', '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.data.counts.test_customers, 7000, 'Should seed 7,000 test customers');
    assert.equal(boot.data.counts.real_customers, 0);
    assert.equal(boot.data.customers.length, 120);
    assert.equal(boot.data.total, 7000);
    assert.equal(boot.data.has_more, true);
    assert.equal(boot.data.settings.sales_tax_percent, '9.3');
    assert.equal(boot.data.settings.tax_calc_mode, 'inclusive');
    assert.equal(boot.data.settings.include_legacy_purse2, '0');

    // Check pagination (offset + limit) across 7,000 customers
    const page1 = await req('GET', '/api/customers?limit=120&offset=0');
    const page2 = await req('GET', '/api/customers?limit=120&offset=120');
    assert.equal(page1.data.customers.length, 120);
    assert.equal(page1.data.total, 7000);
    assert.equal(page1.data.has_more, true);
    assert.equal(page2.data.customers.length, 120);
    assert.notEqual(page1.data.customers[0].id, page2.data.customers[0].id);

    for (const c of page1.data.customers) {
      assert.ok(c.rewards_balance_pence >= 0, `Customer ${c.id} balance should be >= 0`);
      assert.ok(c.created_at, 'Customer should have Customer Since (created_at)');
    }

    // 2. Search by name, phone (with/without spaces), address, and card swipe
    const firstCust = page1.data.customers[0];
    const byName = await req('GET', `/api/customers?q=${encodeURIComponent(firstCust.name.split(' ')[0])}`);
    assert.ok(byName.data.customers.length > 0);

    const digitsPhone = firstCust.phone.replace(/\s+/g, '');
    const byPhone = await req('GET', `/api/customers?q=${encodeURIComponent(digitsPhone.slice(-6))}`);
    assert.ok(byPhone.data.customers.length > 0);

    const byAddr = await req('GET', `/api/customers?q=${encodeURIComponent(firstCust.address.split(',')[1].trim())}`);
    assert.ok(byAddr.data.customers.length > 0);

    const bySwipe = await req('GET', `/api/customers?q=${encodeURIComponent(';CK-10001=2612?')}`);
    assert.ok(bySwipe.data.customers.some((c) => c.card_number === 'CK-10001'));

    // 3. Validation: creating customer with all 3 contact fields empty must fail
    const emptyCust = await req('POST', '/api/customers', { name: '', phone: '', address: '' });
    assert.equal(emptyCust.status, 400);

    // Creating customer with 1 contact field + Customer Since + opening balance transfer succeeds
    const realCust = await req('POST', '/api/customers', {
      name: '',
      phone: '07999 123456',
      address: '',
      card_number: 'CK-9001',
      customer_since: '2018-05-14',
      opening_balance: 12.5,
    });
    assert.equal(realCust.status, 201);
    assert.equal(realCust.data.customer.rewards_balance_pence, 1250);
    assert.equal(realCust.data.customer.is_test, 0);
    assert.ok(realCust.data.customer.created_at.startsWith('2018-05-14'));
    assert.equal(realCust.data.transactions[0].type, 'OPENING_BALANCE');
    const realId = realCust.data.customer.id;

    // Phone-only account with no name and no card ID
    const phoneOnly = await req('POST', '/api/customers', {
      phone: '07000 111222',
    });
    assert.equal(phoneOnly.status, 201);
    assert.equal(phoneOnly.data.customer.phone, '07000 111222');
    assert.equal(phoneOnly.data.customer.card_number, '');

    // 4. Admin password enforcement for custom customer % (legacy 987654321 rejected)
    const badCode = await req('PUT', `/api/customers/${realId}`, {
      custom_reward_percent: 10,
      admin_password: '987654321',
    });
    assert.equal(badCode.status, 403);

    const verifyBad = await req('POST', '/api/verify-override-code', { password: '987654321' });
    assert.equal(verifyBad.status, 403);

    const verifyOk = await req('POST', '/api/verify-override-code', { password: 'Admin123' });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.data.valid, true);

    const goodCode = await req('PUT', `/api/customers/${realId}`, {
      name: 'Martha RealCustomer',
      custom_reward_percent: 10,
      admin_password: 'Admin123',
    });
    assert.equal(goodCode.status, 200);
    assert.equal(goodCode.data.customer.effective_reward_percent, 10);

    // 5. Add Purchase & verify auto reward calculation (after 9.3% Option A tax deduction) + receipt data
    const purchase = await req('POST', `/api/customers/${realId}/purchase`, {
      amount: 40.0,
      note: 'Giant Dog Bed',
    });
    assert.equal(purchase.status, 201);
    // 40.00 / 1.093 = 36.60 (3660p) subtotal; 10% of 3660p = 366p -> 1250 + 366 = 1616p
    assert.equal(purchase.data.transaction.subtotal_amount_pence, 3660);
    assert.equal(purchase.data.transaction.tax_percent_applied, 9.3);
    assert.equal(purchase.data.transaction.tax_calc_mode, 'inclusive');
    assert.equal(purchase.data.transaction.reward_delta_pence, 366);
    assert.equal(purchase.data.transaction.previous_balance_pence, 1250);
    assert.equal(purchase.data.transaction.new_balance_pence, 1616);
    assert.ok(purchase.data.transaction.created_at);

    const receipt = await req('GET', `/api/transactions/${purchase.data.transaction.id}`);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.data.transaction.new_balance_pence, 1616);

    // 6. Redeem Rewards & over-redemption guard
    const overRedeem = await req('POST', `/api/customers/${realId}/redeem`, { amount: 25.0 });
    assert.equal(overRedeem.status, 400);

    const redeem = await req('POST', `/api/customers/${realId}/redeem`, { amount: 6.5 });
    assert.equal(redeem.status, 201);
    assert.equal(redeem.data.transaction.reward_delta_pence, -650);
    assert.equal(redeem.data.transaction.previous_balance_pence, 1616);
    assert.equal(redeem.data.transaction.new_balance_pence, 966);

    // 6b. Shopkeeper balance add/remove adjustment
    const phoneOnlyId = phoneOnly.data.customer.id;
    const adjustAdd = await req('POST', `/api/customers/${phoneOnlyId}/adjust-balance`, {
      amount: 3.25,
      mode: 'add',
      note: 'Corrected old-system balance',
    });
    assert.equal(adjustAdd.status, 201);
    assert.equal(adjustAdd.data.transaction.type, 'ADJUSTMENT');
    assert.equal(adjustAdd.data.transaction.reward_delta_pence, 325);
    assert.equal(adjustAdd.data.customer.rewards_balance_pence, 325);

    const adjustRemove = await req('POST', `/api/customers/${phoneOnlyId}/adjust-balance`, {
      amount: 1.25,
      mode: 'remove',
    });
    assert.equal(adjustRemove.status, 201);
    assert.equal(adjustRemove.data.transaction.reward_delta_pence, -125);
    assert.equal(adjustRemove.data.customer.rewards_balance_pence, 200);

    // 6c. Transfer account details and balance to a new card
    const transfer = await req('POST', `/api/customers/${phoneOnlyId}/transfer-card`, {
      new_card_number: 'CK-NEW-9001',
    });
    assert.equal(transfer.status, 200);
    assert.equal(transfer.data.customer.card_number, 'CK-NEW-9001');
    assert.equal(transfer.data.customer.phone, '07000 111222');
    assert.equal(transfer.data.customer.rewards_balance_pence, 200);

    // 7. Analysis endpoints (day / week / month / year spanning 10 years + custom date range)
    for (const period of ['day', 'week', 'month', 'year']) {
      const an = await req('GET', `/api/analysis?period=${period}`);
      assert.equal(an.status, 200);
      assert.ok(an.data.series.length > 0, `Series should not be empty for ${period}`);
      assert.ok(an.data.range && an.data.range.from && an.data.range.to);
      assert.ok(an.data.summary.total_purchase_pence > 0);
      if (period === 'year') {
        assert.ok(an.data.series.length >= 10, `Expected >= 10 years in year analysis, got ${an.data.series.length}`);
      }
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const customRange = await req('GET', `/api/analysis?period=auto&from=${todayStr}&to=${todayStr}`);
    assert.equal(customRange.status, 200);
    assert.equal(customRange.data.period, 'day');
    assert.equal(customRange.data.series.length, 1);
    assert.ok(customRange.data.summary.total_purchase_pence >= 4000);
    assert.ok(typeof customRange.data.summary.as_of_outstanding_pence === 'number');
    assert.ok(typeof customRange.data.summary.net_rewards_delta_pence === 'number');

    const lastWeekDate = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
    const lastWeekRange = await req('GET', `/api/analysis?period=auto&from=${lastWeekDate}&to=${todayStr}`);
    assert.equal(lastWeekRange.status, 200);
    assert.equal(lastWeekRange.data.period, 'day');
    assert.ok(lastWeekRange.data.summary.as_of_outstanding_pence <= customRange.data.summary.as_of_outstanding_pence || lastWeekRange.data.summary.as_of_outstanding_pence >= 0);

    const badRange = await req('GET', '/api/analysis?period=day&from=2026-12-01&to=2026-11-01');
    assert.equal(badRange.status, 400);

    // 8. Admin authentication & authorization checks (exports, backups, email, default %)
    const unauthXlsx = await req('GET', `/api/export/xlsx?from=${todayStr}&to=${todayStr}`);
    assert.equal(unauthXlsx.status, 401);
    const unauthPdf = await req('GET', `/api/export/pdf?from=${todayStr}&to=${todayStr}`);
    assert.equal(unauthPdf.status, 401);
    const unauthBackup = await req('POST', '/api/backup/now', { path: backupDir });
    assert.equal(unauthBackup.status, 401);
    const unauthBackupEmail = await req('POST', '/api/backup/email-draft', { to: 'backup@cookies.local', mode: 'download' });
    assert.equal(unauthBackupEmail.status, 401);
    const unauthExportEmail = await req('POST', '/api/export/email-draft', { to: 'shop@cookies.local', mode: 'download' });
    assert.equal(unauthExportEmail.status, 401);
    const unauthPct = await req('POST', '/api/admin/default-percent', { percent: 8, scope: 'future' });
    assert.equal(unauthPct.status, 401);

    const badLogin = await req('POST', '/api/admin/login', { password: 'WrongPassword' });
    assert.equal(badLogin.status, 401);

    const loginRes = await req('POST', '/api/admin/login', { password: 'Admin123' });
    assert.equal(loginRes.status, 200);
    const adminToken = loginRes.data.token;
    assert.ok(adminToken);

    // Removing a card requires Admin, removes card lookup, and preserves the account and balance
    const unauthRemoveCard = await req('DELETE', `/api/customers/${phoneOnlyId}/card`);
    assert.equal(unauthRemoveCard.status, 401);
    const removeCard = await req('DELETE', `/api/customers/${phoneOnlyId}/card`, null, adminToken);
    assert.equal(removeCard.status, 200);
    assert.equal(removeCard.data.customer.card_number, '');
    assert.equal(removeCard.data.customer.phone, '07000 111222');
    assert.equal(removeCard.data.customer.rewards_balance_pence, 200);
    const oldCardLookup = await req('GET', '/api/customers?q=CK-NEW-9001');
    assert.equal(oldCardLookup.data.customers.some((c) => c.id === phoneOnlyId), false);
    const retainedAccount = await req('GET', `/api/customers/${phoneOnlyId}`);
    assert.equal(retainedAccount.status, 200);

    // 8b. Customer deletion requires the unlocked Admin session
    const deleteCandidate = await req('POST', '/api/customers', {
      name: 'Temporary Admin Delete Test',
      phone: '07000 999888',
    });
    assert.equal(deleteCandidate.status, 201);
    const deleteCandidateId = deleteCandidate.data.customer.id;
    const unauthDeleteCustomer = await req('DELETE', `/api/customers/${deleteCandidateId}`);
    assert.equal(unauthDeleteCustomer.status, 401);
    const authDeleteCustomer = await req(
      'DELETE',
      `/api/customers/${deleteCandidateId}`,
      null,
      adminToken
    );
    assert.equal(authDeleteCustomer.status, 200);

    // 9. Default % update: future-only vs all historical records
    const stdCust = await req('POST', '/api/customers', {
      name: 'Standard Rate Shopper',
      phone: '07888 555666',
    });
    assert.equal(stdCust.status, 201);
    const stdId = stdCust.data.customer.id;
    const stdBuy = await req('POST', `/api/customers/${stdId}/purchase`, { amount: 20.0 });
    // £20 / 1.093 = £18.30 (1830p) subtotal; 5% of 1830p = 92p
    assert.equal(stdBuy.data.transaction.subtotal_amount_pence, 1830);
    assert.equal(stdBuy.data.transaction.reward_delta_pence, 92);

    const futureChange = await req(
      'POST',
      '/api/admin/default-percent',
      { percent: 8, scope: 'future' },
      adminToken
    );
    assert.equal(futureChange.status, 200);
    assert.equal(futureChange.data.scope, 'future');
    const stdAfterFuture = await req('GET', `/api/customers/${stdId}`);
    assert.equal(stdAfterFuture.data.customer.rewards_balance_pence, 92); // historical unchanged!

    const allChange = await req(
      'POST',
      '/api/admin/default-percent',
      { percent: 10, scope: 'all' },
      adminToken
    );
    assert.equal(allChange.status, 200);
    assert.equal(allChange.data.scope, 'all');
    const stdAfterAll = await req('GET', `/api/customers/${stdId}`);
    assert.equal(stdAfterAll.data.customer.rewards_balance_pence, 183); // recalculated to 10% of 1830p!
    // Custom % customer Martha RealCustomer stays untouched at 966p
    const marthaAfterAll = await req('GET', `/api/customers/${realId}`);
    assert.equal(marthaAfterAll.data.customer.rewards_balance_pence, 966);

    // Restore store default to 5% across all history before exports/cleanup
    await req('POST', '/api/admin/default-percent', { percent: 5, scope: 'all' }, adminToken);

    // 9b. Soft-delete transaction tests (Admin toggle ON vs OFF, history marked DELETED, balance & analytics recalculated)
    const delCustRes = await req('POST', '/api/customers', {
      name: 'Delete Tx Tester',
      phone: '07777 888999',
    });
    assert.equal(delCustRes.status, 201);
    const delCustId = delCustRes.data.customer.id;
    const dTx1 = await req('POST', `/api/customers/${delCustId}/purchase`, { amount: 40.0, note: 'Keep tx1' });
    const dTx2 = await req('POST', `/api/customers/${delCustId}/purchase`, { amount: 20.0, note: 'Delete tx2' });
    const dTx3 = await req('POST', `/api/customers/${delCustId}/redeem`, { amount: 0.5, note: 'Redeem after' });
    assert.equal(dTx3.data.customer.rewards_balance_pence, 225); // 183 + 92 - 50

    const tx1Id = dTx1.data.transaction.id;
    const tx2Id = dTx2.data.transaction.id;

    // Toggle defaults to Admin required ('1')
    const unauthDelTx = await req('POST', `/api/transactions/${tx2Id}/delete`, {});
    assert.equal(unauthDelTx.status, 401);
    const badPwDelTx = await req('POST', `/api/transactions/${tx2Id}/delete`, { admin_password: 'wrong' });
    assert.equal(badPwDelTx.status, 401);

    // Inline admin password succeeds without adminToken header
    const okPwDelTx = await req('POST', `/api/transactions/${tx2Id}/delete`, { admin_password: 'Admin123' });
    assert.equal(okPwDelTx.status, 200);
    assert.equal(okPwDelTx.data.customer.rewards_balance_pence, 133); // 183 - 50
    assert.equal(okPwDelTx.data.transactions.length, 3); // Deleted row kept!
    const deletedRow = okPwDelTx.data.transactions.find((t) => t.id === tx2Id);
    assert.equal(deletedRow.is_deleted, 1);
    assert.ok(deletedRow.deleted_at);
    const redeemRowAfter = okPwDelTx.data.transactions.find((t) => t.id === dTx3.data.transaction.id);
    assert.equal(redeemRowAfter.previous_balance_pence, 183);
    assert.equal(redeemRowAfter.new_balance_pence, 133);
    assert.equal(okPwDelTx.data.stats.total_spent_pence, 4000); // Deleted £20 purchase not counted

    // 9c. Sales tax options (Option A inclusive, Option B flat, and 0% tax off)
    await req('POST', '/api/admin/default-percent', { percent: 2, scope: 'future' }, adminToken);
    const optATx = await req('POST', `/api/customers/${stdId}/purchase`, { amount: 100.0, note: 'Tax Opt A' });
    assert.equal(optATx.data.transaction.subtotal_amount_pence, 9149);
    assert.equal(optATx.data.transaction.tax_percent_applied, 9.3);
    assert.equal(optATx.data.transaction.tax_calc_mode, 'inclusive');
    assert.equal(optATx.data.transaction.reward_delta_pence, 183);

    await req('PUT', '/api/settings', { tax_calc_mode: 'flat' }, adminToken);
    const optBTx = await req('POST', `/api/customers/${stdId}/purchase`, { amount: 100.0, note: 'Tax Opt B' });
    assert.equal(optBTx.data.transaction.subtotal_amount_pence, 9070);
    assert.equal(optBTx.data.transaction.tax_percent_applied, 9.3);
    assert.equal(optBTx.data.transaction.tax_calc_mode, 'flat');
    assert.equal(optBTx.data.transaction.reward_delta_pence, 181);

    await req('PUT', '/api/settings', { sales_tax_percent: '0' }, adminToken);
    const taxOffTx = await req('POST', `/api/customers/${stdId}/purchase`, { amount: 100.0, note: 'Tax Off' });
    assert.equal(taxOffTx.data.transaction.subtotal_amount_pence, 10000);
    assert.equal(taxOffTx.data.transaction.tax_percent_applied, 0);
    assert.equal(taxOffTx.data.transaction.reward_delta_pence, 200);

    await req('PUT', '/api/settings', { sales_tax_percent: '9.3', tax_calc_mode: 'inclusive' }, adminToken);
    await req('POST', '/api/admin/default-percent', { percent: 5, scope: 'future' }, adminToken);

    // 9d. Legacy CashPurse2 accumulator toggle (hidden & OFF by default, never recalculated)
    const legacyDb = new DatabaseSync(dbPath);
    legacyDb.prepare('UPDATE customers SET rewards_balance_pence = 100, legacy_cash_purse2_pence = 75 WHERE id = ?').run(stdId);
    legacyDb.close();

    // Default OFF: customer shows 100p only; redeeming 150p fails
    const stdLegacyOff = await req('GET', `/api/customers/${stdId}`);
    assert.equal(stdLegacyOff.data.customer.rewards_balance_pence, 100);
    assert.equal(stdLegacyOff.data.customer.base_rewards_balance_pence, 100);
    assert.equal(stdLegacyOff.data.customer.legacy_cash_purse2_pence, 75);
    const overRedeemOff = await req('POST', `/api/customers/${stdId}/redeem`, { amount: 1.5 });
    assert.equal(overRedeemOff.status, 400);

    const bootBeforeToggle = await req('GET', '/api/bootstrap');
    const outBeforeToggle = bootBeforeToggle.data.counts.total_outstanding_pence;
    assert.equal(bootBeforeToggle.data.counts.legacy_purse2_customers, 1);
    assert.equal(bootBeforeToggle.data.counts.total_legacy_purse2_pence, 75);

    // Toggle ON (Admin): balance becomes 175p, total outstanding increases by 75p
    const legacyToggleOn = await req('PUT', '/api/settings', { include_legacy_purse2: '1' }, adminToken);
    assert.equal(legacyToggleOn.status, 200);
    assert.equal(legacyToggleOn.data.settings.include_legacy_purse2, '1');
    assert.equal(legacyToggleOn.data.counts.total_outstanding_pence, outBeforeToggle + 75);

    // New purchase does NOT recalculate or change legacy_cash_purse2_pence
    const taxOffForPurse2 = await req('PUT', '/api/settings', { sales_tax_percent: '0' }, adminToken);
    assert.equal(taxOffForPurse2.status, 200);
    const purse2Buy = await req('POST', `/api/customers/${stdId}/purchase`, { amount: 20.0, note: 'Legacy test buy' });
    // 5% of 2000p = 100p -> prev 175p (100 base + 75 purse2), new 275p (200 base + 75 purse2)
    assert.equal(purse2Buy.data.transaction.previous_balance_pence, 175);
    assert.equal(purse2Buy.data.transaction.new_balance_pence, 275);
    assert.equal(purse2Buy.data.customer.legacy_cash_purse2_pence, 75);

    // Redeem 225p draws down base (200p) first, then 25p from legacy_cash_purse2_pence (leaving 50p)
    const purse2Redeem = await req('POST', `/api/customers/${stdId}/redeem`, { amount: 2.25, note: 'Use partial legacy' });
    assert.equal(purse2Redeem.status, 201);
    assert.equal(purse2Redeem.data.customer.base_rewards_balance_pence, 0);
    assert.equal(purse2Redeem.data.customer.legacy_cash_purse2_pence, 50);
    assert.equal(purse2Redeem.data.customer.rewards_balance_pence, 50);

    // Toggle back OFF: unspent 50p remainder is hidden again
    await req('PUT', '/api/settings', { include_legacy_purse2: '0', sales_tax_percent: '9.3' }, adminToken);
    const stdLegacyBackOff = await req('GET', `/api/customers/${stdId}`);
    assert.equal(stdLegacyBackOff.data.customer.rewards_balance_pence, 0);
    assert.equal(stdLegacyBackOff.data.customer.legacy_cash_purse2_pence, 50);

    // Confirm OPENING_BALANCE rows do not pollute End of Day summary and purchase subtotals are included
    const eodCheck = await req('GET', `/api/end-of-day?date=${todayStr}`);
    assert.equal(eodCheck.status, 200);
    assert.equal(eodCheck.data.transactions.some((t) => t.type === 'OPENING_BALANCE'), false);
    assert.ok(eodCheck.data.total_purchase_pence > 0);
    assert.ok(eodCheck.data.total_subtotal_pence > 0);
    assert.ok(eodCheck.data.transactions.some((t) => t.type === 'PURCHASE' && t.subtotal_amount_pence !== null));

    // Toggle Admin requirement OFF -> staff can delete without Admin password
    const toggleOff = await req('PUT', '/api/settings', { delete_tx_requires_admin: '0' }, adminToken);
    assert.equal(toggleOff.status, 200);
    assert.equal(toggleOff.data.settings.delete_tx_requires_admin, '0');

    const staffDelTx = await req('DELETE', `/api/transactions/${tx1Id}`, {});
    assert.equal(staffDelTx.status, 200);
    assert.equal(staffDelTx.data.customer.rewards_balance_pence, 0);
    assert.equal(staffDelTx.data.stats.total_spent_pence, 0);

    // Turn Admin requirement back ON for remaining checks
    await req('PUT', '/api/settings', { delete_tx_requires_admin: '1' }, adminToken);

    // 10. Excel (.xlsx) export verification (Admin authenticated, date-ranged)
    const xlsxRes = await req('GET', `/api/export/xlsx?from=${todayStr}&to=${todayStr}`, null, adminToken);
    assert.equal(xlsxRes.status, 200);
    assert.equal(xlsxRes.data.slice(0, 2).toString('utf8'), 'PK');
    const zipEntries = parseZipEntries(xlsxRes.data);
    assert.ok(zipEntries['xl/worksheets/sheet1.xml'].includes('Martha RealCustomer'));
    assert.ok(zipEntries['xl/worksheets/sheet2.xml'].includes('Giant Dog Bed'));

    // 11. PDF (.pdf) export verification (Admin authenticated, period label)
    const pdfRes = await req('GET', `/api/export/pdf?from=${todayStr}&to=${todayStr}`, null, adminToken);
    assert.equal(pdfRes.status, 200);
    const pdfStr = pdfRes.data.toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4'));
    assert.ok(pdfStr.includes('%%EOF'));
    assert.ok(pdfStr.includes(`Period: ${todayStr} to ${todayStr}`));
    assert.ok(pdfStr.includes('Martha RealCustomer'));

    // 12. Email draft (.eml) verification (Admin authenticated, date-ranged)
    const emlRes = await req(
      'POST',
      '/api/export/email-draft',
      {
        to: 'shop@cookies.local',
        from: todayStr,
        toDate: todayStr,
        mode: 'download',
      },
      adminToken
    );
    assert.equal(emlRes.status, 200);
    const emlStr = emlRes.data.toString('utf8');
    assert.ok(emlStr.includes('To: shop@cookies.local'));
    assert.ok(emlStr.includes(`${todayStr} to ${todayStr}`));
    assert.ok(emlStr.includes('cookies-rewards-balances-'));
    assert.ok(emlStr.includes('.xlsx'));
    assert.ok(emlStr.includes('.pdf'));

    // 13. Backup now, email backup draft, change password & restore verification (Admin authenticated)
    const bkpRes = await req('POST', '/api/backup/now', { path: backupDir }, adminToken);
    assert.equal(bkpRes.status, 200);
    assert.ok(fs.existsSync(bkpRes.data.json_file));
    assert.ok(fs.existsSync(bkpRes.data.sqlite_file));

    const bkpEml = await req(
      'POST',
      '/api/backup/email-draft',
      {
        to: 'backup@cookies.local',
        mode: 'download',
      },
      adminToken
    );
    assert.equal(bkpEml.status, 200);
    const bkpEmlStr = bkpEml.data.toString('utf8');
    assert.ok(bkpEmlStr.includes('To: backup@cookies.local'));
    assert.ok(bkpEmlStr.includes('cookies-rewards-backup-'));
    assert.ok(bkpEmlStr.includes('.json'));

    const pwChange = await req(
      'POST',
      '/api/admin/change-password',
      { currentPassword: 'Admin123', newPassword: 'CookieBoss2026' },
      adminToken
    );
    assert.equal(pwChange.status, 200);
    const oldLoginFail = await req('POST', '/api/admin/login', { password: 'Admin123' });
    assert.equal(oldLoginFail.status, 401);
    const newLoginOk = await req('POST', '/api/admin/login', { password: 'CookieBoss2026' });
    assert.equal(newLoginOk.status, 200);
    const oldOverrideFail = await req('POST', '/api/verify-override-code', { password: 'Admin123' });
    assert.equal(oldOverrideFail.status, 403);
    const newOverrideOk = await req('POST', '/api/verify-override-code', { password: 'CookieBoss2026' });
    assert.equal(newOverrideOk.status, 200);
    const tokenOverrideOk = await req(
      'PUT',
      `/api/customers/${realId}`,
      { custom_reward_percent: 12 },
      newLoginOk.data.token
    );
    assert.equal(tokenOverrideOk.status, 200);
    assert.equal(tokenOverrideOk.data.customer.effective_reward_percent, 12);
    await req('PUT', `/api/customers/${realId}`, { custom_reward_percent: 10 }, newLoginOk.data.token);

    // 14. DELETE TEST CUSTOMERS removes 7,000 test customers while keeping real customers intact
    const delTest = await req('POST', '/api/test-data/delete');
    assert.equal(delTest.status, 200);
    assert.equal(delTest.data.deleted_count, 7000);
    assert.equal(delTest.data.counts.test_customers, 0);
    assert.equal(delTest.data.counts.real_customers, 4);

    // 14b. Named (First Last) accounts sort ahead of phone-only/nameless accounts
    const sortedList = await req('GET', '/api/customers?limit=20&offset=0');
    const marthaIdx = sortedList.data.customers.findIndex((c) => c.id === realId);
    const phoneOnlyIdx = sortedList.data.customers.findIndex((c) => c.id === phoneOnlyId);
    assert.ok(marthaIdx >= 0 && phoneOnlyIdx > marthaIdx, 'First Last accounts must appear ahead of nameless accounts');

    const checkReal = await req('GET', `/api/customers/${realId}`);
    assert.equal(checkReal.status, 200);
    assert.equal(checkReal.data.customer.rewards_balance_pence, 966);

    // Restore from backup requires Admin auth and preserves DELETED transactions + tax metadata
    const backupPayload = JSON.parse(fs.readFileSync(bkpRes.data.json_file, 'utf8'));
    const unauthRestore = await req('POST', '/api/backup/restore', backupPayload);
    assert.equal(unauthRestore.status, 401);
    const restoreRes = await req('POST', '/api/backup/restore', backupPayload, adminToken);
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.counts.total_customers, 7004);
    const restoredDelCust = await req('GET', `/api/customers/${delCustId}`);
    assert.equal(restoredDelCust.data.transactions.filter((t) => t.is_deleted === 1).length, 2);
    const restoredStd = await req('GET', `/api/customers/${stdId}`);
    assert.equal(restoredStd.data.customer.legacy_cash_purse2_pence, 50);
    const restoredOptBTx = restoredStd.data.transactions.find((t) => t.note === 'Tax Opt B');
    assert.equal(restoredOptBTx.subtotal_amount_pence, 9070);
    assert.equal(restoredOptBTx.tax_percent_applied, 9.3);
    assert.equal(restoredOptBTx.tax_calc_mode, 'flat');

    console.log('ALL VERIFICATION CHECKS PASSED!');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
