(() => {
  const state = {
    settings: {
      default_reward_percent: '5',
      currency_symbol: '£',
      shop_name: 'Cookies Pet Shop',
      card_swiper_enabled: '1',
    },
    counts: {
      total_customers: 0,
      test_customers: 0,
      real_customers: 0,
      total_outstanding_pence: 0,
    },
    customers: [],
    currentCustomerData: null,
    currentPeriod: 'month',
    overrideUnlocked: false,
    unlockedCode: '',
    lastReceiptTxId: null,
  };

  // --- Helpers ---
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMoney(pence) {
    const sym = state.settings.currency_symbol || '£';
    const num = Number(pence || 0);
    const sign = num < 0 ? '-' : '';
    return `${sign}${sym}${(Math.abs(num) / 100).toFixed(2)}`;
  }

  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }

  function cleanCardSwipe(raw) {
    let s = String(raw || '').trim();
    if (s.startsWith('%') || s.startsWith(';')) {
      const m = s.match(/;([0-9A-Za-z=-]+)\?/);
      if (m && m[1]) s = m[1].split('=')[0];
      else s = s.replace(/^[%;]+/, '').split('?')[0].split('^')[0].split('=')[0];
    }
    return s.trim();
  }

  function showToast(message, type = 'success') {
    const area = $('toastArea');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = message;
    area.appendChild(el);
    setTimeout(() => el.remove(), 4000);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      throw new Error((data && data.error) || `Request failed (${res.status})`);
    }
    return data;
  }

  function syncCurrencySymbols() {
    const sym = state.settings.currency_symbol || '£';
    document.querySelectorAll('.curr-sym').forEach((el) => {
      el.textContent = sym;
    });
    $('rateBadge').textContent = `Store Rate: ${state.settings.default_reward_percent || 5}%`;
    $('shopSubtitle').textContent = `${state.settings.shop_name || 'Cookies Pet Shop'} • Local Counter System`;
  }

  function syncDemoBanner() {
    const testCount = Number(state.counts.test_customers || 0);
    const banner = $('demoBanner');
    if (testCount > 0) {
      banner.classList.remove('hidden');
      $('demoBannerMsg').textContent = `${testCount} test customers loaded with 6 months of sample history for demonstration.`;
    } else {
      banner.classList.add('hidden');
    }
    $('setupTestCount').textContent = testCount;
    $('setupRealCount').textContent = Number(state.counts.real_customers || 0);
    $('confirmTestCount').textContent = testCount;
  }

  // --- Navigation ---
  function switchView(viewName) {
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    const target = $(`view-${viewName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });

    if (viewName === 'home') {
      refreshCustomers($('searchInput').value);
    } else if (viewName === 'analysis') {
      loadAnalysis(state.currentPeriod);
    } else if (viewName === 'setup') {
      loadSetupView();
    }
  }

  // --- Bootstrap & Home / Find ---
  async function loadBootstrap() {
    const data = await api('/api/bootstrap');
    state.settings = data.settings;
    state.counts = data.counts;
    state.customers = data.customers;
    syncCurrencySymbols();
    syncDemoBanner();

    $('swiperStatusChip').textContent =
      state.settings.card_swiper_enabled === '1' ? '💳 Card Swiper Ready' : '💳 Card Swiper Paused';

    renderRecentList(data.customers);
    const q = $('searchInput').value.trim();
    if (q) {
      await refreshCustomers(q);
    } else {
      $('searchResultsBox').classList.add('hidden');
      $('searchCountLabel').textContent = 'Type above to search all customers';
    }
  }

  let searchTimer = null;
  async function refreshCustomers(query = '') {
    const q = String(query || '').trim();
    $('clearSearchBtn').classList.toggle('hidden', !q);
    if (!q) {
      $('searchResultsBox').classList.add('hidden');
      $('searchCountLabel').textContent = 'Type above to search all customers';
      const recentData = await api('/api/customers?limit=40');
      renderRecentList(recentData.customers);
      return;
    }

    const data = await api(`/api/customers?q=${encodeURIComponent(q)}&limit=100`);
    state.customers = data.customers;
    renderSearchResults(data.customers, q);
  }

  function renderRecentList(list) {
    const container = $('recentCustomerList');
    $('recentCountBadge').textContent = list.length;
    if (!list.length) {
      container.innerHTML = `<p class="muted" style="padding:12px 0;">No customers yet. Click <strong>+ Add New Customer</strong> to begin.</p>`;
      return;
    }

    container.innerHTML = list
      .map((c) => {
        const displayName = escapeHtml(c.name || c.phone || c.address || `Customer #${c.id}`);
        const testTag = c.is_test ? `<span class="badge badge-test">TEST</span>` : '';
        const customTag = c.has_custom_percent
          ? `<span class="badge badge-rate">${c.effective_reward_percent}%</span>`
          : '';
        const sub = [c.phone, c.card_number].filter(Boolean).join(' • ') || c.address || 'No contact info';
        return `
          <button type="button" class="recent-item" data-open-customer="${c.id}">
            <div>
              <div class="recent-item-name">${displayName} ${testTag} ${customTag}</div>
              <div class="recent-item-sub">${escapeHtml(sub)}</div>
            </div>
            <div class="recent-item-bal">${formatMoney(c.rewards_balance_pence)}</div>
          </button>
        `;
      })
      .join('');
  }

  function renderSearchResults(list, query) {
    const box = $('searchResultsBox');
    const grid = $('customerGrid');
    box.classList.remove('hidden');

    $('searchCountLabel').textContent = `Found ${list.length} matching customer${list.length === 1 ? '' : 's'}`;
    $('resultsHeading').textContent = `Search Results for "${query}" (${list.length})`;

    if (!list.length) {
      grid.innerHTML = `
        <div class="card" style="grid-column:1/-1; text-align:center; padding:24px;">
          <h3>No matching customer found</h3>
          <p class="muted">Try another name, phone, or address — or click <strong>+ Add New Customer</strong> below.</p>
        </div>
      `;
      return;
    }

    grid.innerHTML = list
      .map((c) => {
        const displayName = escapeHtml(c.name || c.phone || c.address || `Customer #${c.id}`);
        const testTag = c.is_test ? `<span class="badge badge-test">TEST</span>` : '';
        const customTag = c.has_custom_percent
          ? `<span class="badge badge-rate">${c.effective_reward_percent}% Custom</span>`
          : '';
        return `
          <button type="button" class="customer-card" data-open-customer="${c.id}">
            <div>
              <div class="cust-card-name">${displayName} ${testTag} ${customTag}</div>
              <div class="cust-card-meta">
                <span>📞 ${escapeHtml(c.phone || 'No phone')}</span>
                <span>🏠 ${escapeHtml(c.address || 'No address')}</span>
                ${c.card_number ? `<span>💳 ${escapeHtml(c.card_number)}</span>` : ''}
              </div>
            </div>
            <div class="cust-card-balance">
              <span class="bal-lbl">Rewards</span>
              <span class="bal-val">${formatMoney(c.rewards_balance_pence)}</span>
            </div>
          </button>
        `;
      })
      .join('');
  }

  // --- Customer Account View ---
  async function openCustomer(id, keepBanner = false) {
    const data = await api(`/api/customers/${id}`);
    state.currentCustomerData = data;
    if (!keepBanner) {
      $('txResultBanner').classList.add('hidden');
    }
    renderCustomerDetail(data);
    switchView('customer');
  }

  function renderCustomerDetail(data) {
    const { customer, transactions, stats } = data;
    $('custNameHeading').textContent = customer.name || customer.phone || customer.address || `Customer #${customer.id}`;
    $('custTestBadge').classList.toggle('hidden', !customer.is_test);
    $('custRateBadge').textContent = customer.has_custom_percent
      ? `${customer.effective_reward_percent}% Custom Rate`
      : `${customer.effective_reward_percent}% Store Rate`;

    $('custPhoneText').textContent = customer.phone || '—';
    $('custAddressText').textContent = customer.address || '—';
    $('custCardText').textContent = customer.card_number || '—';
    $('custNotesText').textContent = customer.notes || '—';

    $('custBalanceBig').textContent = formatMoney(customer.rewards_balance_pence);
    $('custTotalSpent').textContent = formatMoney(stats.total_spent_pence);
    $('custTotalEarned').textContent = formatMoney(stats.total_earned_pence);
    $('custTotalRedeemed').textContent = formatMoney(stats.total_redeemed_pence);

    $('purchaseRateLabel').textContent = `${customer.effective_reward_percent}%`;
    $('redeemAvailLabel').textContent = formatMoney(customer.rewards_balance_pence);

    $('purchaseAmountInput').value = '';
    $('purchaseNoteInput').value = '';
    $('redeemAmountInput').value = '';
    $('redeemNoteInput').value = '';
    updatePurchasePreview();
    updateRedeemPreview();

    const canRedeem = Number(customer.rewards_balance_pence) > 0;
    $('useFullBalanceBtn').disabled = !canRedeem;
    $('redeemSubmitBtn').disabled = !canRedeem;

    $('txCountBadge').textContent = `${transactions.length} row${transactions.length === 1 ? '' : 's'}`;

    if (!transactions.length) {
      $('txHistoryContainer').innerHTML = `<p class="muted">No purchases or reward events recorded yet.</p>`;
      return;
    }

    $('txHistoryContainer').innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Date &amp; Time</th>
            <th>Type</th>
            <th>Purchase</th>
            <th>Reward Change</th>
            <th>Prev → New Balance</th>
            <th>Note</th>
            <th>Receipt</th>
          </tr>
        </thead>
        <tbody>
          ${transactions
            .map((tx) => {
              let badgeCls = 'tx-purchase';
              let typeLabel = 'Purchase';
              if (tx.type === 'REDEEM') {
                badgeCls = 'tx-redeem';
                typeLabel = 'Till Discount';
              } else if (tx.type === 'OPENING_BALANCE') {
                badgeCls = 'tx-opening';
                typeLabel = 'Transferred Bal';
              }
              const delta = Number(tx.reward_delta_pence || 0);
              const deltaStr = `${delta >= 0 ? '+' : ''}${formatMoney(delta)}`;
              const deltaCls = delta >= 0 ? 'delta-pos' : 'delta-neg';
              const purchaseStr =
                tx.type === 'PURCHASE'
                  ? `${formatMoney(tx.purchase_amount_pence)} (${tx.reward_percent_applied}%)`
                  : '—';

              return `
                <tr>
                  <td>${escapeHtml(formatDateTime(tx.created_at))}</td>
                  <td><span class="tx-badge ${badgeCls}">${typeLabel}</span></td>
                  <td>${purchaseStr}</td>
                  <td class="${deltaCls}">${deltaStr}</td>
                  <td>${formatMoney(tx.previous_balance_pence)} → <strong>${formatMoney(tx.new_balance_pence)}</strong></td>
                  <td>${escapeHtml(tx.note || '')}</td>
                  <td>
                    <button class="btn btn-soft btn-sm" type="button" data-print-tx="${tx.id}">
                      🖨️ Receipt
                    </button>
                  </td>
                </tr>
              `;
            })
            .join('')}
        </tbody>
      </table>
    `;
  }

  function updatePurchasePreview() {
    if (!state.currentCustomerData) return;
    const raw = Number($('purchaseAmountInput').value || 0);
    const pct = Number(state.currentCustomerData.customer.effective_reward_percent || 0);
    const rewardPence = raw > 0 ? Math.round(raw * 100 * (pct / 100)) : 0;
    $('purchaseRewardPreview').innerHTML = `Reward to add at ${pct}%: <strong>+${formatMoney(rewardPence)}</strong>`;
  }

  function updateRedeemPreview() {
    if (!state.currentCustomerData) return;
    const avail = Number(state.currentCustomerData.customer.rewards_balance_pence || 0);
    const raw = Number($('redeemAmountInput').value || 0);
    const usePence = raw > 0 ? Math.round(raw * 100) : 0;
    const after = Math.max(0, avail - usePence);
    if (usePence > avail) {
      $('redeemBalancePreview').innerHTML = `<span style="color:#B91C1C;"><strong>Exceeds available balance (${formatMoney(avail)})</strong></span>`;
    } else {
      $('redeemBalancePreview').innerHTML = `Balance after discount: <strong>${formatMoney(after)}</strong>`;
    }
  }

  async function handleAddPurchase(e) {
    e.preventDefault();
    if (!state.currentCustomerData) return;
    const customerId = state.currentCustomerData.customer.id;
    try {
      const result = await api(`/api/customers/${customerId}/purchase`, {
        method: 'POST',
        body: JSON.stringify({
          amount: $('purchaseAmountInput').value,
          note: $('purchaseNoteInput').value,
        }),
      });
      state.currentCustomerData = result;
      renderCustomerDetail(result);
      showTxResultBanner('purchase', result.transaction, result.customer);
      loadBootstrap();
      showToast('Purchase saved & rewards added!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleRedeemRewards(e) {
    e.preventDefault();
    if (!state.currentCustomerData) return;
    const customerId = state.currentCustomerData.customer.id;
    try {
      const result = await api(`/api/customers/${customerId}/redeem`, {
        method: 'POST',
        body: JSON.stringify({
          amount: $('redeemAmountInput').value,
          note: $('redeemNoteInput').value,
        }),
      });
      state.currentCustomerData = result;
      renderCustomerDetail(result);
      showTxResultBanner('redeem', result.transaction, result.customer);
      loadBootstrap();
      showToast('Rewards deducted — take discount to the till!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function showTxResultBanner(kind, tx, customer) {
    const banner = $('txResultBanner');
    banner.classList.remove('hidden', 'is-redeem', 'is-purchase');
    state.lastReceiptTxId = tx.id;

    if (kind === 'redeem') {
      const used = Math.abs(Number(tx.reward_delta_pence || 0));
      banner.classList.add('is-redeem');
      $('txResultTitle').textContent = `TAKE THIS DISCOUNT TO THE TILL: ${formatMoney(used)}`;
      $('txResultSub').textContent = `Deduct ${formatMoney(used)} from ${customer.name || 'customer'}’s till total • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  New Balance: ${formatMoney(tx.new_balance_pence)}`;
    } else {
      const added = Number(tx.reward_delta_pence || 0);
      banner.classList.add('is-purchase');
      $('txResultTitle').textContent = `PURCHASE SAVED — REWARDS ADDED: +${formatMoney(added)}`;
      $('txResultSub').textContent = `Purchase: ${formatMoney(tx.purchase_amount_pence)} at ${tx.reward_percent_applied}% • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  New Balance: ${formatMoney(tx.new_balance_pence)}`;
    }
  }

  // --- Add / Edit Customer Modal & 987654321 Override ---
  function openCustomerModal(customer = null) {
    state.overrideUnlocked = false;
    state.unlockedCode = '';
    $('customerFormError').classList.add('hidden');
    $('overrideCodeInput').value = '';
    $('overrideCodePrompt').classList.add('hidden');
    $('customPercentRow').classList.add('hidden');
    $('unlockOverrideBtn').classList.remove('hidden');

    const defaultPct = state.settings.default_reward_percent || 5;

    if (customer) {
      $('customerModalTitle').textContent = `Edit Customer: ${customer.name || customer.phone || '#' + customer.id}`;
      $('custFormId').value = customer.id;
      $('custFormName').value = customer.name || '';
      $('custFormPhone').value = customer.phone || '';
      $('custFormAddress').value = customer.address || '';
      $('custFormCard').value = customer.card_number || '';
      $('custFormNotes').value = customer.notes || '';
      $('openingBalanceGroup').classList.add('hidden');

      if (customer.custom_reward_percent !== null && customer.custom_reward_percent !== undefined) {
        $('custFormCustomPercent').value = customer.custom_reward_percent;
        $('overrideStatusSub').textContent = `Currently set to custom ${customer.custom_reward_percent}%. Enter code to change or reset.`;
      } else {
        $('custFormCustomPercent').value = '';
        $('overrideStatusSub').textContent = `Using store default (${defaultPct}%). Enter code to set custom %.`;
      }
    } else {
      $('customerModalTitle').textContent = 'Add New Customer';
      $('custFormId').value = '';
      $('custFormName').value = '';
      $('custFormPhone').value = '';
      $('custFormAddress').value = '';
      $('custFormCard').value = '';
      $('custFormNotes').value = '';
      $('custFormOpeningBalance').value = '';
      $('custFormCustomPercent').value = '';
      $('openingBalanceGroup').classList.remove('hidden');
      $('overrideStatusSub').textContent = `Using store default (${defaultPct}%). Code required to customize.`;
    }

    $('customerModal').classList.remove('hidden');
    setTimeout(() => $('custFormName').focus(), 40);
  }

  function closeCustomerModal() {
    $('customerModal').classList.add('hidden');
  }

  async function verifyOverrideCode() {
    const code = $('overrideCodeInput').value.trim();
    try {
      await api('/api/verify-override-code', {
        method: 'POST',
        body: JSON.stringify({ code }),
      });
      state.overrideUnlocked = true;
      state.unlockedCode = code;
      $('overrideCodePrompt').classList.add('hidden');
      $('unlockOverrideBtn').classList.add('hidden');
      $('customPercentRow').classList.remove('hidden');
      $('overrideStatusSub').textContent = 'Unlocked! Enter a custom % below or leave blank for Store Default.';
      $('custFormCustomPercent').focus();
      showToast('Custom % unlocked');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleSaveCustomer(e) {
    e.preventDefault();
    $('customerFormError').classList.add('hidden');
    const id = $('custFormId').value.trim();

    const payload = {
      name: $('custFormName').value,
      phone: $('custFormPhone').value,
      address: $('custFormAddress').value,
      card_number: $('custFormCard').value,
      notes: $('custFormNotes').value,
    };

    if (!id) {
      payload.opening_balance = $('custFormOpeningBalance').value || 0;
    }

    if (state.overrideUnlocked) {
      const rawPct = $('custFormCustomPercent').value.trim();
      payload.custom_reward_percent = rawPct === '' ? null : Number(rawPct);
      payload.override_code = state.unlockedCode;
    }

    try {
      let result;
      if (id) {
        result = await api(`/api/customers/${id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('Customer updated!');
      } else {
        result = await api('/api/customers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('New customer added!');
      }
      closeCustomerModal();
      await loadBootstrap();
      await openCustomer(result.customer.id);
    } catch (err) {
      $('customerFormError').textContent = err.message;
      $('customerFormError').classList.remove('hidden');
    }
  }

  // --- 1-Page Printable Receipt ---
  async function openReceiptForTransaction(txId) {
    try {
      const data = await api(`/api/transactions/${txId}`);
      renderReceiptSheet(data);
      $('receiptModal').classList.remove('hidden');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openCurrentBalanceReceipt() {
    if (!state.currentCustomerData) return;
    const { customer } = state.currentCustomerData;
    renderReceiptSheet({
      customer,
      settings: state.settings,
      transaction: null,
    });
    $('receiptModal').classList.remove('hidden');
  }

  function renderReceiptSheet({ customer, transaction, settings }) {
    const shopName = escapeHtml(settings.shop_name || 'Cookies Pet Shop');
    const nowStr = formatDateTime(transaction ? transaction.created_at : new Date().toISOString());

    let detailRows = '';
    if (transaction) {
      if (transaction.type === 'PURCHASE') {
        detailRows = `
          <div class="receipt-line"><span>Transaction Type</span><strong>Purchase (Rewards Added)</strong></div>
          <div class="receipt-line"><span>Purchase Amount</span><strong>${formatMoney(transaction.purchase_amount_pence)}</strong></div>
          <div class="receipt-line"><span>Reward Rate Applied</span><strong>${transaction.reward_percent_applied}%</strong></div>
          <div class="receipt-line"><span>Previous Rewards Balance</span><strong>${formatMoney(transaction.previous_balance_pence)}</strong></div>
          <div class="receipt-line"><span>Rewards Added Today</span><strong>+${formatMoney(transaction.reward_delta_pence)}</strong></div>
          <div class="receipt-line big"><span>Current Rewards Balance</span><span>${formatMoney(transaction.new_balance_pence)}</span></div>
        `;
      } else if (transaction.type === 'REDEEM') {
        const used = Math.abs(Number(transaction.reward_delta_pence || 0));
        detailRows = `
          <div class="receipt-line"><span>Transaction Type</span><strong>Rewards Used (Till Discount)</strong></div>
          <div class="receipt-line"><span>Previous Rewards Balance</span><strong>${formatMoney(transaction.previous_balance_pence)}</strong></div>
          <div class="receipt-line"><span>Rewards Used / Discount</span><strong>-${formatMoney(used)}</strong></div>
          <div class="receipt-line big"><span>Current Rewards Balance</span><span>${formatMoney(transaction.new_balance_pence)}</span></div>
        `;
      } else {
        detailRows = `
          <div class="receipt-line"><span>Transaction Type</span><strong>Opening Balance Transfer</strong></div>
          <div class="receipt-line"><span>Previous Balance</span><strong>${formatMoney(transaction.previous_balance_pence)}</strong></div>
          <div class="receipt-line"><span>Transferred Amount</span><strong>+${formatMoney(transaction.reward_delta_pence)}</strong></div>
          <div class="receipt-line big"><span>Current Rewards Balance</span><span>${formatMoney(transaction.new_balance_pence)}</span></div>
        `;
      }
    } else {
      detailRows = `
        <div class="receipt-line"><span>Statement Type</span><strong>Current Rewards Balance</strong></div>
        <div class="receipt-line"><span>Reward Rate</span><strong>${customer.effective_reward_percent}%</strong></div>
        <div class="receipt-line big"><span>Current Rewards Balance</span><span>${formatMoney(customer.rewards_balance_pence)}</span></div>
      `;
    }

    $('receiptSheet').innerHTML = `
      <div class="receipt-header">
        <h3>${shopName}</h3>
        <div>Cookies Reward Center • Customer Receipt</div>
        <div class="receipt-meta">Date &amp; Time: ${escapeHtml(nowStr)}</div>
      </div>

      <div class="receipt-grid">
        <div><strong>Customer:</strong> ${escapeHtml(customer.name || '—')}</div>
        <div><strong>Phone:</strong> ${escapeHtml(customer.phone || '—')}</div>
        <div><strong>Address:</strong> ${escapeHtml(customer.address || '—')}</div>
        <div><strong>Card ID:</strong> ${escapeHtml(customer.card_number || '—')}</div>
      </div>

      <div class="receipt-box">
        ${detailRows}
      </div>

      ${transaction && transaction.note ? `<div style="margin-bottom:10px;"><strong>Note:</strong> ${escapeHtml(transaction.note)}</div>` : ''}

      <div class="receipt-footer">
        Thank you for shopping at ${shopName}!<br/>
        Keep this receipt for your rewards balance record.
      </div>
    `;
  }

  // --- Analysis View ---
  function formatLocalYmd(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function applyAnalysisPreset(preset) {
    const now = new Date();
    let fromDate = new Date(now);
    let targetPeriod = state.currentPeriod;

    if (preset === '30d') {
      fromDate.setDate(fromDate.getDate() - 29);
      targetPeriod = 'day';
    } else if (preset === '6m') {
      fromDate = new Date(now.getFullYear(), now.getMonth() - 6, 1);
      targetPeriod = 'month';
    } else if (preset === '1y') {
      fromDate = new Date(now.getFullYear() - 1, now.getMonth(), 1);
      targetPeriod = 'month';
    } else if (preset === 'all') {
      fromDate = new Date(now.getFullYear() - 2, 0, 1);
      targetPeriod = 'year';
    }

    $('analysisFromDate').value = formatLocalYmd(fromDate);
    $('analysisToDate').value = formatLocalYmd(now);
    loadAnalysis(targetPeriod, true);
  }

  async function loadAnalysis(period = 'month', useDates = false) {
    state.currentPeriod = period;
    document.querySelectorAll('.seg-btn[data-period]').forEach((b) => {
      b.classList.toggle('active', b.dataset.period === period);
    });

    const params = new URLSearchParams({ period });
    const fromVal = $('analysisFromDate').value;
    const toVal = $('analysisToDate').value;
    if (useDates && fromVal && toVal) {
      params.set('from', fromVal);
      params.set('to', toVal);
    }

    try {
      const data = await api(`/api/analysis?${params.toString()}`);
      if (data.range) {
        $('analysisFromDate').value = data.range.from;
        $('analysisToDate').value = data.range.to;
      }

      $('kpiTotalPurchases').textContent = formatMoney(data.summary.total_purchase_pence);
      $('kpiTotalEarned').textContent = formatMoney(data.summary.total_earned_pence);
      $('kpiTotalRedeemed').textContent = formatMoney(data.summary.total_redeemed_pence);
      $('kpiOutstanding').textContent = formatMoney(data.summary.total_outstanding_pence);

      const periodNames = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' };
      const pName = periodNames[period] || 'Period';
      const rangeStr = data.range ? ` (${data.range.from} to ${data.range.to})` : '';
      $('rewardsChartTitle').textContent = `${pName} Rewards Earned vs Rewards Used${rangeStr}`;
      $('purchasesChartTitle').textContent = `${pName} Customer Purchases${rangeStr}`;

      renderRewardsChart(data.series);
      renderPurchasesChart(data.series);
      renderAnalysisTables(data.series, data.topSpenders);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderRewardsChart(series) {
    const wrap = $('rewardsChartWrap');
    if (!series.length) {
      wrap.innerHTML = `<p class="muted">No data for this date range.</p>`;
      return;
    }

    const maxVal = Math.max(
      100,
      ...series.map((b) => Math.max(b.earned_pence, b.redeemed_pence))
    );

    const barGroupWidth = Math.max(36, Math.floor(880 / series.length));
    const width = Math.max(680, series.length * barGroupWidth + 90);
    const height = 250;
    const padL = 64;
    const padB = 46;
    const padT = 18;
    const chartH = height - padT - padB;
    const sym = state.settings.currency_symbol || '£';
    const showDecimals = maxVal < 2000;

    let gridLines = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + chartH - (chartH * i) / 4;
      const val = (maxVal * i) / 4 / 100;
      const labelTxt = showDecimals ? val.toFixed(2) : val.toFixed(0);
      gridLines += `
        <line x1="${padL}" y1="${y}" x2="${width - 14}" y2="${y}" stroke="#E6DDD0" stroke-dasharray="3 3"/>
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#6F6256">${sym}${labelTxt}</text>
      `;
    }

    const bars = series
      .map((b, idx) => {
        const x0 = padL + idx * barGroupWidth + 5;
        const innerW = Math.max(12, barGroupWidth - 10);
        const bw = Math.max(5, Math.floor(innerW / 2) - 2);

        const hEarn = (b.earned_pence / maxVal) * chartH;
        const hRed = (b.redeemed_pence / maxVal) * chartH;

        const showLabel = series.length <= 16 || idx % Math.ceil(series.length / 10) === 0;
        const tooltip = `${b.label}: Rewards Earned ${formatMoney(b.earned_pence)}, Rewards Used ${formatMoney(b.redeemed_pence)}`;

        return `
          <g>
            <title>${escapeHtml(tooltip)}</title>
            <rect x="${x0}" y="${padT + chartH - hEarn}" width="${bw}" height="${Math.max(1, hEarn)}" rx="3" fill="#10B981"/>
            <rect x="${x0 + bw + 3}" y="${padT + chartH - hRed}" width="${bw}" height="${Math.max(1, hRed)}" rx="3" fill="#0F766E"/>
            ${
              showLabel
                ? `<text x="${x0 + innerW / 2}" y="${height - 16}" text-anchor="middle" font-size="10.5" fill="#6F6256">${escapeHtml(b.label)}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" style="width:100%; min-width:${Math.min(width, 640)}px; height:auto;">
        ${gridLines}
        ${bars}
      </svg>
    `;
  }

  function renderPurchasesChart(series) {
    const wrap = $('purchasesChartWrap');
    if (!series.length) {
      wrap.innerHTML = `<p class="muted">No data for this date range.</p>`;
      return;
    }

    const maxVal = Math.max(100, ...series.map((b) => b.purchase_pence));
    const barGroupWidth = Math.max(36, Math.floor(880 / series.length));
    const width = Math.max(680, series.length * barGroupWidth + 90);
    const height = 220;
    const padL = 64;
    const padB = 46;
    const padT = 18;
    const chartH = height - padT - padB;
    const sym = state.settings.currency_symbol || '£';

    let gridLines = '';
    for (let i = 0; i <= 4; i++) {
      const y = padT + chartH - (chartH * i) / 4;
      const val = (maxVal * i) / 4 / 100;
      gridLines += `
        <line x1="${padL}" y1="${y}" x2="${width - 14}" y2="${y}" stroke="#E6DDD0" stroke-dasharray="3 3"/>
        <text x="${padL - 8}" y="${y + 4}" text-anchor="end" font-size="11" fill="#6F6256">${sym}${val.toFixed(0)}</text>
      `;
    }

    const bars = series
      .map((b, idx) => {
        const x0 = padL + idx * barGroupWidth + 6;
        const bw = Math.max(8, barGroupWidth - 12);
        const hPur = (b.purchase_pence / maxVal) * chartH;
        const showLabel = series.length <= 16 || idx % Math.ceil(series.length / 10) === 0;
        const tooltip = `${b.label}: Purchases ${formatMoney(b.purchase_pence)} (${b.tx_count} transactions)`;

        return `
          <g>
            <title>${escapeHtml(tooltip)}</title>
            <rect x="${x0}" y="${padT + chartH - hPur}" width="${bw}" height="${Math.max(1, hPur)}" rx="3" fill="#D97706"/>
            ${
              showLabel
                ? `<text x="${x0 + bw / 2}" y="${height - 16}" text-anchor="middle" font-size="10.5" fill="#6F6256">${escapeHtml(b.label)}</text>`
                : ''
            }
          </g>
        `;
      })
      .join('');

    wrap.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" style="width:100%; min-width:${Math.min(width, 640)}px; height:auto;">
        ${gridLines}
        ${bars}
      </svg>
    `;
  }

  function renderAnalysisTables(series, topSpenders) {
    const revSeries = [...series].reverse();
    $('analysisBreakdownTable').innerHTML = `
      <table>
        <thead>
          <tr><th>Period</th><th>Purchases</th><th>Earned</th><th>Used</th><th>Tx</th></tr>
        </thead>
        <tbody>
          ${revSeries
            .map(
              (b) => `
            <tr>
              <td><strong>${escapeHtml(b.label)}</strong></td>
              <td>${formatMoney(b.purchase_pence)}</td>
              <td class="delta-pos">+${formatMoney(b.earned_pence)}</td>
              <td class="delta-neg">-${formatMoney(b.redeemed_pence)}</td>
              <td>${b.tx_count}</td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;

    $('topCustomersTable').innerHTML = `
      <table>
        <thead>
          <tr><th>Customer</th><th>Spent</th><th>Earned</th><th>Current Bal</th></tr>
        </thead>
        <tbody>
          ${topSpenders
            .map(
              (c) => `
            <tr class="clickable-row" data-open-customer="${c.id}">
              <td><strong>${escapeHtml(c.name || c.phone || '#' + c.id)}</strong></td>
              <td>${formatMoney(c.total_spent_pence)}</td>
              <td>${formatMoney(c.total_earned_pence)}</td>
              <td><strong>${formatMoney(c.rewards_balance_pence)}</strong></td>
            </tr>
          `
            )
            .join('')}
        </tbody>
      </table>
    `;
  }

  // --- Setup View ---
  async function loadSetupView() {
    const data = await api('/api/settings');
    state.settings = data.settings;
    state.counts = data.counts;
    syncCurrencySymbols();
    syncDemoBanner();

    $('settingDefaultPercent').value = state.settings.default_reward_percent || '5';
    $('settingCurrency').value = state.settings.currency_symbol || '£';
    $('settingShopName').value = state.settings.shop_name || 'Cookies Pet Shop';
    $('settingBackupPath').value = state.settings.backup_path || '';
    $('settingAutoBackup').checked = state.settings.auto_backup_enabled === '1';
    $('settingAutoBackupTime').value = state.settings.auto_backup_time || '17:00';
    $('settingEmailTo').value = state.settings.default_email_to || '';
    $('settingSwiperEnabled').checked = state.settings.card_swiper_enabled === '1';

    updateBackupStatusText();
    loadDrives();
  }

  function updateBackupStatusText() {
    const at = state.settings.last_backup_at ? formatDateTime(state.settings.last_backup_at) : 'Never';
    const st = state.settings.last_backup_status || 'No backup has been run yet.';
    $('backupStatusBox').innerHTML = `<strong>Last Backup:</strong> ${escapeHtml(at)}<br/><span class="muted">${escapeHtml(st)}</span>`;
  }

  async function loadDrives() {
    $('drivesChips').innerHTML = `<span class="muted">Checking drives...</span>`;
    try {
      const data = await api('/api/drives');
      if (!data.drives.length) {
        $('drivesChips').innerHTML = `<span class="muted">No drives listed — use Choose Folder or type a path.</span>`;
        return;
      }
      $('drivesChips').innerHTML = data.drives
        .map((d) => {
          const suggested = `${d.path}CookiesBackups`;
          return `
            <button type="button" class="drive-chip ${d.isRemovable ? 'is-usb' : ''}" data-pick-drive="${escapeHtml(suggested)}">
              ${d.isRemovable ? '🔌 USB:' : '💽'} ${escapeHtml(d.id)} (${escapeHtml(d.label)})
            </button>
          `;
        })
        .join('');
    } catch {
      $('drivesChips').innerHTML = `<span class="muted">Could not read drive list.</span>`;
    }
  }

  async function saveStoreSettings(e) {
    e.preventDefault();
    try {
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          default_reward_percent: $('settingDefaultPercent').value,
          currency_symbol: $('settingCurrency').value,
          shop_name: $('settingShopName').value,
        }),
      });
      state.settings = data.settings;
      syncCurrencySymbols();
      await loadBootstrap();
      showToast('Store settings saved!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function saveBackupSchedule() {
    try {
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          backup_path: $('settingBackupPath').value,
          auto_backup_enabled: $('settingAutoBackup').checked ? '1' : '0',
          auto_backup_time: $('settingAutoBackupTime').value || '17:00',
        }),
      });
      state.settings = data.settings;
      updateBackupStatusText();
      showToast('Backup location & daily schedule saved!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleBrowseFolder() {
    try {
      const data = await api('/api/browse-folder', {
        method: 'POST',
        body: JSON.stringify({ initialPath: $('settingBackupPath').value }),
      });
      if (!data.cancelled && data.path) {
        $('settingBackupPath').value = data.path;
        await saveBackupSchedule();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleBackupNow() {
    try {
      const chosenPath = $('settingBackupPath').value.trim();
      if (chosenPath) {
        await api('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ backup_path: chosenPath }),
        });
      }
      const res = await api('/api/backup/now', {
        method: 'POST',
        body: JSON.stringify({ path: chosenPath }),
      });
      state.settings = res.settings;
      updateBackupStatusText();
      showToast(`Backup saved (${res.customer_count} customers)!`);
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleRestoreBackup(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await api('/api/backup/restore', {
        method: 'POST',
        body: JSON.stringify(json),
      });
      state.counts = res.counts;
      state.settings = res.settings;
      syncCurrencySymbols();
      syncDemoBanner();
      showToast(`Restored ${res.restored_customers} customers & ${res.restored_transactions} transactions!`);
      await loadBootstrap();
    } catch (err) {
      showToast(`Restore failed: ${err.message}`, 'error');
    } finally {
      $('restoreFileInput').value = '';
    }
  }

  async function handleCreateEmailDraft() {
    try {
      const to = $('settingEmailTo').value.trim();
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ default_email_to: to }),
      });
      const res = await api('/api/export/email-draft', {
        method: 'POST',
        body: JSON.stringify({ to, mode: 'save_and_open' }),
      });
      const box = $('emailDraftResult');
      box.classList.remove('hidden');
      box.innerHTML = `
        <strong>Email draft (.eml) created with Excel + PDF attached!</strong><br/>
        Saved to: <code>${escapeHtml(res.file_path)}</code> (folder opened in Windows Explorer — double-click the <code>.eml</code> file to send).<br/>
        <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
          <a class="btn btn-soft btn-sm" href="${res.mailto_url}">Open Blank Email (mailto:)</a>
        </div>
      `;
      showToast('Email draft with Excel & PDF created!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // --- Delete Test Customers ---
  function openConfirmDeleteTest() {
    $('confirmTestCount').textContent = state.counts.test_customers || 0;
    $('confirmDeleteTestModal').classList.remove('hidden');
  }

  async function executeDeleteTestCustomers() {
    try {
      const res = await api('/api/test-data/delete', { method: 'POST' });
      $('confirmDeleteTestModal').classList.add('hidden');
      state.counts = res.counts;
      syncDemoBanner();
      showToast(`Deleted ${res.deleted_count} test customers!`);
      await loadBootstrap();
      if ($('view-customer').classList.contains('active')) {
        switchView('home');
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleReseedTestCustomers() {
    try {
      const res = await api('/api/test-data/reseed', { method: 'POST' });
      state.counts = res.counts;
      syncDemoBanner();
      showToast(`Seeded ${res.customers} demo customers with 6 months of history!`);
      await loadBootstrap();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  // --- Global Keyboard-Wedge Card Swiper Support ---
  let swipeBuf = '';
  let lastKeyTime = 0;
  document.addEventListener('keydown', (e) => {
    if (state.settings.card_swiper_enabled !== '1') return;
    const active = document.activeElement;
    const isTypingInField =
      active &&
      ['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) &&
      active.id !== 'searchInput';

    if (isTypingInField) return;

    const now = Date.now();
    if (now - lastKeyTime > 120) {
      swipeBuf = '';
    }
    lastKeyTime = now;

    if (e.key === 'Enter' && swipeBuf.length >= 4 && (swipeBuf.startsWith('%') || swipeBuf.startsWith(';'))) {
      e.preventDefault();
      const cardId = cleanCardSwipe(swipeBuf);
      swipeBuf = '';
      if (cardId) {
        $('searchInput').value = cardId;
        switchView('home');
        refreshCustomers(cardId);
        showToast(`Card swiped: ${cardId}`);
      }
      return;
    }

    if (e.key.length === 1) {
      swipeBuf += e.key;
    }
  });

  // --- Wire Events ---
  function initEvents() {
    $('brandHomeBtn').addEventListener('click', () => switchView('home'));
    document.querySelectorAll('.nav-btn[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelector('[data-action="open-add-customer"]').addEventListener('click', () => {
      openCustomerModal(null);
    });
    $('heroAddCustomerBtn').addEventListener('click', () => openCustomerModal(null));
    $('homeGoAnalysisBtn').addEventListener('click', () => switchView('analysis'));
    $('homeGoBackupBtn').addEventListener('click', () => switchView('setup'));

    $('searchInput').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      const val = e.target.value;
      searchTimer = setTimeout(() => refreshCustomers(val), 120);
    });

    $('clearSearchBtn').addEventListener('click', () => {
      $('searchInput').value = '';
      refreshCustomers('');
      $('searchInput').focus();
    });

    document.addEventListener('click', (e) => {
      const openBtn = e.target.closest('[data-open-customer]');
      if (openBtn) {
        openCustomer(Number(openBtn.dataset.openCustomer));
        return;
      }
      const printTxBtn = e.target.closest('[data-print-tx]');
      if (printTxBtn) {
        openReceiptForTransaction(Number(printTxBtn.dataset.printTx));
        return;
      }
      const driveBtn = e.target.closest('[data-pick-drive]');
      if (driveBtn) {
        $('settingBackupPath').value = driveBtn.dataset.pickDrive;
        showToast(`Selected ${driveBtn.dataset.pickDrive}`);
      }
    });

    $('backToFindBtn').addEventListener('click', () => switchView('home'));
    $('editCustomerBtn').addEventListener('click', () => {
      if (state.currentCustomerData) {
        openCustomerModal(state.currentCustomerData.customer);
      }
    });
    $('printBalanceReceiptBtn').addEventListener('click', openCurrentBalanceReceipt);

    $('purchaseAmountInput').addEventListener('input', updatePurchasePreview);
    $('redeemAmountInput').addEventListener('input', updateRedeemPreview);
    $('useFullBalanceBtn').addEventListener('click', () => {
      if (!state.currentCustomerData) return;
      const avail = Number(state.currentCustomerData.customer.rewards_balance_pence || 0);
      $('redeemAmountInput').value = (avail / 100).toFixed(2);
      updateRedeemPreview();
    });

    $('addPurchaseForm').addEventListener('submit', handleAddPurchase);
    $('redeemForm').addEventListener('submit', handleRedeemRewards);

    $('txResultPrintBtn').addEventListener('click', () => {
      if (state.lastReceiptTxId) openReceiptForTransaction(state.lastReceiptTxId);
    });
    $('txResultDismissBtn').addEventListener('click', () => {
      $('txResultBanner').classList.add('hidden');
    });

    // Customer Modal
    $('closeCustomerModalBtn').addEventListener('click', closeCustomerModal);
    $('cancelCustomerModalBtn').addEventListener('click', closeCustomerModal);
    $('customerForm').addEventListener('submit', handleSaveCustomer);
    $('unlockOverrideBtn').addEventListener('click', () => {
      $('overrideCodePrompt').classList.remove('hidden');
      $('overrideCodeInput').focus();
    });
    $('verifyOverrideBtn').addEventListener('click', verifyOverrideCode);

    // Analysis tabs & date range controls
    document.querySelectorAll('.seg-btn[data-period]').forEach((btn) => {
      btn.addEventListener('click', () => loadAnalysis(btn.dataset.period, false));
    });
    $('applyDateRangeBtn').addEventListener('click', () => {
      loadAnalysis(state.currentPeriod, true);
    });
    $('analysisFromDate').addEventListener('change', () => {
      if ($('analysisFromDate').value && $('analysisToDate').value) {
        loadAnalysis(state.currentPeriod, true);
      }
    });
    $('analysisToDate').addEventListener('change', () => {
      if ($('analysisFromDate').value && $('analysisToDate').value) {
        loadAnalysis(state.currentPeriod, true);
      }
    });
    document.querySelectorAll('[data-range-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyAnalysisPreset(btn.dataset.rangePreset));
    });

    // Setup actions
    $('settingsForm').addEventListener('submit', saveStoreSettings);
    $('refreshDrivesBtn').addEventListener('click', loadDrives);
    $('browseFolderBtn').addEventListener('click', handleBrowseFolder);
    $('saveBackupSettingsBtn').addEventListener('click', saveBackupSchedule);
    $('backupNowBtn').addEventListener('click', handleBackupNow);
    $('downloadBackupBtn').addEventListener('click', () => {
      window.location.href = '/api/backup/download';
    });
    $('restoreFileInput').addEventListener('change', (e) => {
      handleRestoreBackup(e.target.files[0]);
    });
    $('createEmailDraftBtn').addEventListener('click', handleCreateEmailDraft);

    $('settingSwiperEnabled').addEventListener('change', async (e) => {
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ card_swiper_enabled: e.target.checked ? '1' : '0' }),
      });
      state.settings = data.settings;
      $('swiperStatusChip').textContent =
        state.settings.card_swiper_enabled === '1' ? '💳 Card Swiper Ready' : '💳 Card Swiper Paused';
      showToast('Card swiper setting updated');
    });

    $('swiperTestInput').addEventListener('input', (e) => {
      const raw = e.target.value;
      const cleaned = cleanCardSwipe(raw);
      $('swiperTestOutput').innerHTML = `Raw: <code>${escapeHtml(raw)}</code><br/>Cleaned Card ID: <strong>${escapeHtml(cleaned || '—')}</strong>`;
    });

    // Delete Test Customers
    $('bannerDeleteTestBtn').addEventListener('click', openConfirmDeleteTest);
    $('setupDeleteTestBtn').addEventListener('click', openConfirmDeleteTest);
    document.querySelectorAll('.close-confirm-test').forEach((btn) => {
      btn.addEventListener('click', () => $('confirmDeleteTestModal').classList.add('hidden'));
    });
    $('confirmDeleteTestBtn').addEventListener('click', executeDeleteTestCustomers);
    $('setupReseedBtn').addEventListener('click', handleReseedTestCustomers);

    // Receipt Modal
    $('closeReceiptModalBtn').addEventListener('click', () => $('receiptModal').classList.add('hidden'));
    $('printNowBtn').addEventListener('click', () => window.print());
  }

  initEvents();
  loadBootstrap().catch((err) => showToast(err.message, 'error'));
})();
