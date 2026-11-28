const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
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

  async function req(method, urlPath, body = null) {
    const opts = { method, headers: {} };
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
    // 1. Bootstrap & 50 pre-populated test customers with 6 months history
    const boot = await req('GET', '/api/bootstrap');
    assert.equal(boot.status, 200);
    assert.equal(boot.data.counts.test_customers, 50, 'Should seed 50 test customers');
    assert.equal(boot.data.counts.real_customers, 0);

    // Check every seeded customer has >= 0 balance and consistent transactions
    const allSeeded = await req('GET', '/api/customers?limit=100');
    assert.equal(allSeeded.data.customers.length, 50);
    let totalTxCount = 0;
    for (const c of allSeeded.data.customers) {
      assert.ok(c.rewards_balance_pence >= 0, `Customer ${c.id} balance should be >= 0`);
      totalTxCount += Number(c.transaction_count || 0);
    }
    assert.ok(totalTxCount >= 250, 'Should have rich 6-month history across 50 customers');

    // 2. Search by name, phone (with/without spaces), address, and card swipe
    const firstCust = allSeeded.data.customers[0];
    const byName = await req('GET', `/api/customers?q=${encodeURIComponent(firstCust.name.split(' ')[0])}`);
    assert.ok(byName.data.customers.some((c) => c.id === firstCust.id));

    const digitsPhone = firstCust.phone.replace(/\s+/g, '');
    const byPhone = await req('GET', `/api/customers?q=${encodeURIComponent(digitsPhone.slice(-6))}`);
    assert.ok(byPhone.data.customers.some((c) => c.id === firstCust.id));

    const byAddr = await req('GET', `/api/customers?q=${encodeURIComponent(firstCust.address.split(',')[1].trim())}`);
    assert.ok(byAddr.data.customers.length > 0);

    const bySwipe = await req('GET', `/api/customers?q=${encodeURIComponent(';CK-1001=2612?')}`);
    assert.ok(bySwipe.data.customers.some((c) => c.card_number === 'CK-1001'));

    // 3. Validation: creating customer with all 3 contact fields empty must fail
    const emptyCust = await req('POST', '/api/customers', { name: '', phone: '', address: '' });
    assert.equal(emptyCust.status, 400);

    // Creating customer with 1 contact field + opening balance transfer succeeds
    const realCust = await req('POST', '/api/customers', {
      name: '',
      phone: '07999 123456',
      address: '',
      card_number: 'CK-9001',
      opening_balance: 12.5,
    });
    assert.equal(realCust.status, 201);
    assert.equal(realCust.data.customer.rewards_balance_pence, 1250);
    assert.equal(realCust.data.customer.is_test, 0);
    assert.equal(realCust.data.transactions[0].type, 'OPENING_BALANCE');
    const realId = realCust.data.customer.id;

    // 4. Override code 987654321 enforcement for custom customer %
    const badCode = await req('PUT', `/api/customers/${realId}`, {
      custom_reward_percent: 10,
      override_code: '000000000',
    });
    assert.equal(badCode.status, 403);

    const verifyBad = await req('POST', '/api/verify-override-code', { code: '1234' });
    assert.equal(verifyBad.status, 403);

    const verifyOk = await req('POST', '/api/verify-override-code', { code: '987654321' });
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.data.valid, true);

    const goodCode = await req('PUT', `/api/customers/${realId}`, {
      name: 'Martha RealCustomer',
      custom_reward_percent: 10,
      override_code: '987654321',
    });
    assert.equal(goodCode.status, 200);
    assert.equal(goodCode.data.customer.effective_reward_percent, 10);

    // 5. Add Purchase & verify auto reward calculation + receipt data
    const purchase = await req('POST', `/api/customers/${realId}/purchase`, {
      amount: 40.0,
      note: 'Giant Dog Bed',
    });
    assert.equal(purchase.status, 201);
    // 10% of £40.00 = £4.00 -> 12.50 + 4.00 = 16.50 (1650p)
    assert.equal(purchase.data.transaction.reward_delta_pence, 400);
    assert.equal(purchase.data.transaction.previous_balance_pence, 1250);
    assert.equal(purchase.data.transaction.new_balance_pence, 1650);
    assert.ok(purchase.data.transaction.created_at);

    const receipt = await req('GET', `/api/transactions/${purchase.data.transaction.id}`);
    assert.equal(receipt.status, 200);
    assert.equal(receipt.data.transaction.new_balance_pence, 1650);

    // 6. Redeem Rewards & over-redemption guard
    const overRedeem = await req('POST', `/api/customers/${realId}/redeem`, { amount: 25.0 });
    assert.equal(overRedeem.status, 400);

    const redeem = await req('POST', `/api/customers/${realId}/redeem`, { amount: 6.5 });
    assert.equal(redeem.status, 201);
    assert.equal(redeem.data.transaction.reward_delta_pence, -650);
    assert.equal(redeem.data.transaction.previous_balance_pence, 1650);
    assert.equal(redeem.data.transaction.new_balance_pence, 1000);

    // 7. Analysis endpoints (day / week / month / year + custom date range)
    for (const period of ['day', 'week', 'month', 'year']) {
      const an = await req('GET', `/api/analysis?period=${period}`);
      assert.equal(an.status, 200);
      assert.ok(an.data.series.length > 0, `Series should not be empty for ${period}`);
      assert.ok(an.data.range && an.data.range.from && an.data.range.to);
      assert.ok(an.data.summary.total_purchase_pence > 0);
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    const customRange = await req('GET', `/api/analysis?period=day&from=${todayStr}&to=${todayStr}`);
    assert.equal(customRange.status, 200);
    assert.equal(customRange.data.series.length, 1);
    assert.ok(customRange.data.summary.total_purchase_pence >= 4000);

    const badRange = await req('GET', '/api/analysis?period=day&from=2026-12-01&to=2026-11-01');
    assert.equal(badRange.status, 400);

    // 8. Excel (.xlsx) export verification
    const xlsxRes = await req('GET', '/api/export/xlsx');
    assert.equal(xlsxRes.status, 200);
    assert.equal(xlsxRes.data.slice(0, 2).toString('utf8'), 'PK');
    const zipEntries = parseZipEntries(xlsxRes.data);
    assert.ok(zipEntries['xl/worksheets/sheet1.xml'].includes('Martha RealCustomer'));
    assert.ok(zipEntries['xl/worksheets/sheet2.xml'].includes('Giant Dog Bed'));

    // 9. PDF (.pdf) export verification
    const pdfRes = await req('GET', '/api/export/pdf');
    assert.equal(pdfRes.status, 200);
    const pdfStr = pdfRes.data.toString('latin1');
    assert.ok(pdfStr.startsWith('%PDF-1.4'));
    assert.ok(pdfStr.includes('%%EOF'));
    assert.ok(pdfStr.includes('Martha RealCustomer'));

    // 10. Email draft (.eml) verification
    const emlRes = await req('POST', '/api/export/email-draft', {
      to: 'shop@cookies.local',
      mode: 'download',
    });
    assert.equal(emlRes.status, 200);
    const emlStr = emlRes.data.toString('utf8');
    assert.ok(emlStr.includes('To: shop@cookies.local'));
    assert.ok(emlStr.includes('cookies-rewards-balances-'));
    assert.ok(emlStr.includes('.xlsx'));
    assert.ok(emlStr.includes('.pdf'));

    // 11. Backup now & restore verification
    const bkpRes = await req('POST', '/api/backup/now', { path: backupDir });
    assert.equal(bkpRes.status, 200);
    assert.ok(fs.existsSync(bkpRes.data.json_file));
    assert.ok(fs.existsSync(bkpRes.data.sqlite_file));

    // 12. DELETE TEST CUSTOMERS removes 50 test customers while keeping real customer intact
    const delTest = await req('POST', '/api/test-data/delete');
    assert.equal(delTest.status, 200);
    assert.equal(delTest.data.deleted_count, 50);
    assert.equal(delTest.data.counts.test_customers, 0);
    assert.equal(delTest.data.counts.real_customers, 1);

    const checkReal = await req('GET', `/api/customers/${realId}`);
    assert.equal(checkReal.status, 200);
    assert.equal(checkReal.data.customer.rewards_balance_pence, 1000);

    // Restore from backup brings back 51 customers cleanly
    const backupPayload = JSON.parse(fs.readFileSync(bkpRes.data.json_file, 'utf8'));
    const restoreRes = await req('POST', '/api/backup/restore', backupPayload);
    assert.equal(restoreRes.status, 200);
    assert.equal(restoreRes.data.counts.total_customers, 51);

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
