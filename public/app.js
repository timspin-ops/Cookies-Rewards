(() => {
  const state = {
    settings: {
      default_reward_percent: '5',
      currency_symbol: '£',
      shop_name: 'Cookies Pet Shop',
      card_swiper_enabled: '1',
      delete_tx_requires_admin: '1',
    },
    counts: {
      total_customers: 0,
      test_customers: 0,
      real_customers: 0,
      total_outstanding_pence: 0,
    },
    customers: [],
    pageLimit: 120,
    pageOffset: 0,
    totalMatching: 0,
    hasMore: false,
    currentCustomerData: null,
    currentPeriod: 'auto',
    activeAnalysisPreset: '30d',
    analysisInitialized: false,
    overrideUnlocked: false,
    unlockedCode: '',
    lastReceiptTxId: null,
    pendingDeleteTxId: null,
    adminToken: '',
    adminUnlocked: false,
    pendingDeleteCustomerId: null,
    pendingDeleteAction: '',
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
    const formatted = (Math.abs(num) / 100).toLocaleString('en-GB', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `${sign}${sym}${formatted}`;
  }

  function formatDateOnly(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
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
    const extraHeaders = state.adminToken ? { 'X-Admin-Token': state.adminToken } : {};
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...extraHeaders, ...(options.headers || {}) },
      ...options,
    });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (!res.ok) {
      if (res.status === 401 && state.adminUnlocked && url !== '/api/admin/login') {
        state.adminToken = '';
        state.adminUnlocked = false;
        syncAdminUi();
      }
      throw new Error((data && data.error) || `Request failed (${res.status})`);
    }
    return data;
  }

  function syncCurrencySymbols() {
    document.body.classList.toggle('hide-extra-fields', state.settings.show_extra_fields !== '1');
    const sym = state.settings.currency_symbol || '£';
    document.querySelectorAll('.curr-sym').forEach((el) => {
      el.textContent = sym;
    });
    $('rateBadge').textContent = `Store Rate: ${state.settings.default_reward_percent || 5}%`;
    $('shopSubtitle').textContent = `${state.settings.shop_name || 'Cookies Pet Shop'} • Local Counter System`;
  }

  function syncStickyOffset() {
    const topbar = document.querySelector('.topbar');
    if (topbar) {
      document.documentElement.style.setProperty('--topbar-height', `${topbar.offsetHeight}px`);
    }
  }

  function syncDemoBanner() {
    const testCount = Number(state.counts.test_customers || 0);
    const banner = $('demoBanner');
    if (testCount > 0) {
      banner.classList.remove('hidden');
      $('demoBannerMsg').textContent = `${testCount.toLocaleString()} test customers loaded with 10 years of sample history for demonstration.`;
    } else {
      banner.classList.add('hidden');
    }
    $('setupTestCount').textContent = testCount;
    $('setupRealCount').textContent = Number(state.counts.real_customers || 0);
    if ($('setupTestPill')) {
      $('setupTestPill').textContent = testCount > 0 ? `${testCount.toLocaleString()} Test` : 'Clean (0 Test)';
    }
    $('confirmTestCount').textContent = testCount;
    syncStickyOffset();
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
      if (!state.analysisInitialized) {
        state.analysisInitialized = true;
        applyAnalysisPreset('30d');
      } else {
        loadAnalysis($('analysisGroupBy').value || 'auto', true);
      }
    } else if (viewName === 'setup') {
      loadSetupView();
    }
  }

  // --- Bootstrap & Home / Find ---
  async function loadBootstrap() {
    const data = await api('/api/bootstrap');
    state.settings = data.settings;
    state.counts = data.counts;
    syncCurrencySymbols();
    syncDemoBanner();

    $('swiperStatusChip').textContent =
      state.settings.card_swiper_enabled === '1' ? '💳 Card Swiper Ready' : '💳 Card Swiper Paused';

    const q = $('searchInput').value.trim();
    if (q) {
      await refreshCustomers(q);
    } else {
      state.customers = data.customers;
      state.totalMatching = Number(data.total ?? data.customers.length);
      state.hasMore = Boolean(data.has_more);
      state.pageOffset = data.customers.length;
      renderCustomerMatrix('');
    }
  }

  let searchTimer = null;
  async function refreshCustomers(query = '', append = false) {
    const q = String(query || '').trim();
    $('clearSearchBtn').classList.toggle('hidden', !q);
    const offset = append ? state.pageOffset : 0;
    const data = await api(
      `/api/customers?q=${encodeURIComponent(q)}&limit=${state.pageLimit}&offset=${offset}`
    );

    if (append) {
      state.customers = [...state.customers, ...data.customers];
    } else {
      state.customers = data.customers;
    }
    state.totalMatching = Number(data.total ?? state.customers.length);
    state.hasMore = Boolean(data.has_more);
    state.pageOffset = state.customers.length;
    renderCustomerMatrix(q);
  }

  function renderCustomerMatrix(query = '') {
    const grid = $('customerGrid');
    const q = String(query || '').trim();
    const list = state.customers;

    $('recentCountBadge').textContent = `${state.totalMatching} total`;
    $('customerListHeading').textContent = q
      ? `Matching Customers (${state.totalMatching})`
      : 'All / Recent Customers';
    $('searchCountLabel').textContent = q
      ? `Found ${state.totalMatching} matching customer${state.totalMatching === 1 ? '' : 's'}`
      : `Showing ${list.length} of ${state.totalMatching} customers`;

    const footer = $('customerMatrixFooter');
    if (state.totalMatching > list.length || state.hasMore) {
      footer.classList.remove('hidden');
      $('matrixShowingLabel').textContent = `Showing ${list.length} of ${state.totalMatching} customers`;
      $('loadMoreCustomersBtn').classList.toggle('hidden', !state.hasMore);
    } else if (list.length > 0) {
      footer.classList.remove('hidden');
      $('matrixShowingLabel').textContent = `Showing all ${list.length} matching customer${list.length === 1 ? '' : 's'}`;
      $('loadMoreCustomersBtn').classList.add('hidden');
    } else {
      footer.classList.add('hidden');
    }

    if (!list.length) {
      grid.innerHTML = `
        <div class="card" style="grid-column:1/-1; text-align:center; padding:32px;">
          <h3>No matching customer found</h3>
          <p class="muted">Try another name, phone, or address — or click <strong>+ Add New Customer</strong> above.</p>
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
                <span class="extra-field">🏠 ${escapeHtml(c.address || 'No address')}</span>
                <span>💳 ${escapeHtml(c.card_number || 'No card ID')}</span>
                <span class="extra-field">📅 Since ${escapeHtml(formatDateOnly(c.created_at))}</span>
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
      $('justRedeemedCard').classList.add('hidden');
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
    $('custSinceText').textContent = formatDateOnly(customer.created_at);
    $('custNotesText').textContent = customer.notes || '—';

    $('custBalanceBig').textContent = formatMoney(customer.rewards_balance_pence);
    $('custTotalSpent').textContent = formatMoney(stats.total_spent_pence);
    $('custTotalEarned').textContent = formatMoney(stats.total_earned_pence);
    $('custTotalRedeemed').textContent = formatMoney(stats.total_redeemed_pence);

    $('purchaseRateLabel').textContent = `${customer.effective_reward_percent}%`;
    $('redeemAvailLabel').textContent = formatMoney(customer.rewards_balance_pence);
    $('adjustAvailLabel').textContent = formatMoney(customer.rewards_balance_pence);
    $('transferOldCardText').value = customer.card_number || 'No card assigned';
    $('transferNewCardInput').value = '';
    $('purchaseAmountInput').value = '';
    $('purchaseNoteInput').value = '';
    $('redeemAmountInput').value = '';
    $('redeemNoteInput').value = '';
    $('adjustBalanceAmount').value = '';
    $('adjustBalanceNote').value = '';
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
            <th>Actions</th>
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
              const isDeleted = Number(tx.is_deleted) === 1;
              const delta = Number(tx.reward_delta_pence || 0);
              const deltaStr = `${delta >= 0 ? '+' : ''}${formatMoney(delta)}`;
              const deltaCls = isDeleted ? 'muted tx-strike' : (delta >= 0 ? 'delta-pos' : 'delta-neg');
              const purchaseStr =
                tx.type === 'PURCHASE'
                  ? `${formatMoney(tx.purchase_amount_pence)} (${tx.reward_percent_applied}%)`
                  : '—';
              const deletedBadge = isDeleted
                ? ` <span class="tx-badge tx-deleted">DELETED</span>${
                    tx.deleted_at
                      ? `<div class="tx-deleted-meta">Deleted ${escapeHtml(formatDateOnly(tx.deleted_at))}</div>`
                      : ''
                  }`
                : '';

              return `
                <tr class="${isDeleted ? 'tx-row-deleted' : ''}">
                  <td>${escapeHtml(formatDateTime(tx.created_at))}</td>
                  <td><span class="tx-badge ${badgeCls}">${typeLabel}</span>${deletedBadge}</td>
                  <td class="${isDeleted ? 'tx-strike' : ''}">${purchaseStr}</td>
                  <td class="${deltaCls}">${deltaStr}</td>
                  <td class="${isDeleted ? 'tx-strike' : ''}">${formatMoney(tx.previous_balance_pence)} → <strong>${formatMoney(tx.new_balance_pence)}</strong></td>
                  <td>${escapeHtml(tx.note || '')}</td>
                  <td>
                    <div class="tx-actions-cell">
                      ${
                        isDeleted
                          ? '<span class="muted" style="font-size:0.8rem; font-weight:700;">Not counted</span>'
                          : `<button class="btn btn-soft btn-sm" type="button" data-print-tx="${tx.id}">🖨️ Receipt</button>
                             <button class="btn btn-ghost btn-sm" type="button" data-delete-tx="${tx.id}" title="Mark transaction as DELETED">🗑️</button>`
                      }
                    </div>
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
      showJustRedeemedCard(result.transaction);
      showRedeemModal(result.transaction, result.customer);
      loadBootstrap();
      showToast('Rewards deducted — take discount to the till!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleUpdateBalance(e) {
    e.preventDefault();
    if (!state.currentCustomerData) return;
    const customerId = state.currentCustomerData.customer.id;
    const mode = $('adjustBalanceMode').value;
    try {
      const result = await api(`/api/customers/${customerId}/adjust-balance`, {
        method: 'POST',
        body: JSON.stringify({
          amount: $('adjustBalanceAmount').value,
          mode,
          note: $('adjustBalanceNote').value,
        }),
      });
      state.currentCustomerData = result;
      renderCustomerDetail(result);
      showTxResultBanner('adjustment', result.transaction, result.customer);
      loadBootstrap();
      showToast(mode === 'add' ? 'Rewards balance added!' : 'Rewards balance removed!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleTransferCard(e) {
    e.preventDefault();
    if (!state.currentCustomerData) return;
    const customerId = state.currentCustomerData.customer.id;
    const newCardNumber = $('transferNewCardInput').value.trim();
    if (!newCardNumber) {
      showToast('Swipe or enter the new Card ID.', 'error');
      $('transferNewCardInput').focus();
      return;
    }
    try {
      const result = await api(`/api/customers/${customerId}/transfer-card`, {
        method: 'POST',
        body: JSON.stringify({ new_card_number: newCardNumber }),
      });
      state.currentCustomerData = result;
      renderCustomerDetail(result);
      showTxResultBanner('transfer', result.transaction, result.customer);
      loadBootstrap();
      showToast('Account transferred to the new card!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function showJustRedeemedCard(tx) {
    const used = Math.abs(Number(tx.reward_delta_pence || 0));
    state.lastReceiptTxId = tx.id;
    $('justRedeemedAmount').textContent = formatMoney(used);
    $('justRedeemedTime').textContent = `Discount for till • ${formatDateTime(tx.created_at)}`;
    $('justRedeemedCard').classList.remove('hidden');
  }

  function showRedeemModal(tx, customer) {
    const used = Math.abs(Number(tx.reward_delta_pence || 0));
    state.lastReceiptTxId = tx.id;
    $('redeemModalAmount').textContent = formatMoney(used);
    $('redeemModalCustomer').textContent = `Customer: ${customer.name || customer.phone || '#' + customer.id}`;
    $('redeemModalBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  Remaining Balance: ${formatMoney(tx.new_balance_pence)}`;
    $('redeemModalTime').textContent = formatDateTime(tx.created_at);
    $('redeemSuccessModal').classList.remove('hidden');
  }

  function showTxResultBanner(kind, tx, customer) {
    const banner = $('txResultBanner');
    banner.classList.remove('hidden', 'is-redeem', 'is-purchase', 'is-adjustment', 'is-transfer');
    state.lastReceiptTxId = tx.id;

    if (kind === 'redeem') {
      const used = Math.abs(Number(tx.reward_delta_pence || 0));
      banner.classList.add('is-redeem');
      $('txResultTitle').textContent = `TAKE THIS DISCOUNT TO THE TILL: ${formatMoney(used)}`;
      $('txResultSub').textContent = `Deduct ${formatMoney(used)} from ${customer.name || 'customer'}’s till total • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  New Balance: ${formatMoney(tx.new_balance_pence)}`;
    } else if (kind === 'adjustment') {
      const delta = Number(tx.reward_delta_pence || 0);
      banner.classList.add('is-adjustment');
      $('txResultTitle').textContent = `BALANCE ${delta >= 0 ? 'ADDED' : 'REMOVED'}: ${delta >= 0 ? '+' : '-'}${formatMoney(Math.abs(delta))}`;
      $('txResultSub').textContent = `${tx.note || 'Balance updated by shopkeeper'} • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  New Balance: ${formatMoney(tx.new_balance_pence)}`;
    } else if (kind === 'transfer') {
      banner.classList.add('is-transfer');
      $('txResultTitle').textContent = `ACCOUNT TRANSFERRED TO CARD ${customer.card_number}`;
      $('txResultSub').textContent = `${tx.note} • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Balance kept at ${formatMoney(customer.rewards_balance_pence)} — name and phone kept on this account`;
    } else {
      const added = Number(tx.reward_delta_pence || 0);
      banner.classList.add('is-purchase');
      $('txResultTitle').textContent = `PURCHASE SAVED — REWARDS ADDED: +${formatMoney(added)}`;
      $('txResultSub').textContent = `Purchase: ${formatMoney(tx.purchase_amount_pence)} at ${tx.reward_percent_applied}% • ${formatDateTime(tx.created_at)}`;
      $('txResultBalances').textContent = `Previous Balance: ${formatMoney(tx.previous_balance_pence)}  →  New Balance: ${formatMoney(tx.new_balance_pence)}`;
    }
  }

  // --- Add / Edit Customer Modal & Admin Override ---
  function openCustomerModal(customer = null) {
    const adminSessionActive = Boolean(state.adminUnlocked && state.adminToken);
    state.overrideUnlocked = adminSessionActive;
    state.unlockedCode = '';
    $('customerFormError').classList.add('hidden');
    $('overrideCodeInput').value = '';
    $('overrideCodePrompt').classList.add('hidden');
    $('customPercentRow').classList.toggle('hidden', !adminSessionActive);
    $('unlockOverrideBtn').classList.toggle('hidden', adminSessionActive);
    $('editCustomerDangerZone').classList.toggle('hidden', !customer || !adminSessionActive);

    const defaultPct = state.settings.default_reward_percent || 5;

    if (customer) {
      $('customerModalTitle').textContent = `Edit Customer: ${customer.name || customer.phone || '#' + customer.id}`;
      $('custFormId').value = customer.id;
      const nameParts = String(customer.name || '').trim().split(/\s+/);
      $('custFormFirst').value = nameParts[0] || '';
      $('custFormLast').value = nameParts.slice(1).join(' ');
      $('custFormPhone').value = customer.phone || '';
      $('custFormAddress').value = customer.address || '';
      $('custFormCard').value = customer.card_number || '';
      $('removeCustomerCardBtn').classList.toggle('hidden', !customer.card_number);
      $('custFormSince').value = customer.created_at ? String(customer.created_at).slice(0, 10) : '';
      $('custFormNotes').value = customer.notes || '';
      $('openingBalanceGroup').classList.add('hidden');

      if (customer.custom_reward_percent !== null && customer.custom_reward_percent !== undefined) {
        $('custFormCustomPercent').value = customer.custom_reward_percent;
        $('overrideStatusSub').textContent = adminSessionActive
          ? `Admin unlocked — currently custom ${customer.custom_reward_percent}% (leave blank for Store Default).`
          : `Currently set to custom ${customer.custom_reward_percent}%. Enter Admin password to change or reset.`;
      } else {
        $('custFormCustomPercent').value = '';
        $('overrideStatusSub').textContent = adminSessionActive
          ? `Admin unlocked — using store default (${defaultPct}%). Enter a custom % below if needed.`
          : `Using store default (${defaultPct}%). Enter Admin password to set custom %.`;
      }
    } else {
      $('customerModalTitle').textContent = 'Add New Customer';
      $('custFormId').value = '';
      $('custFormFirst').value = '';
      $('custFormLast').value = '';
      $('custFormPhone').value = '';
      $('custFormAddress').value = '';
      $('custFormCard').value = '';
      $('removeCustomerCardBtn').classList.add('hidden');
      $('custFormSince').value = formatLocalYmd(new Date());
      $('custFormNotes').value = '';
      $('custFormOpeningBalance').value = '';
      $('custFormCustomPercent').value = '';
      $('openingBalanceGroup').classList.remove('hidden');
      $('overrideStatusSub').textContent = adminSessionActive
        ? `Admin unlocked — enter a custom % below or leave blank for Store Default (${defaultPct}%).`
        : `Using store default (${defaultPct}%). Admin password required to customize.`;
    }

    $('customerModal').classList.remove('hidden');
    setTimeout(() => $('custFormFirst').focus(), 40);
  }

  function closeCustomerModal() {
    $('customerModal').classList.add('hidden');
  }

  async function verifyOverrideCode() {
    const password = $('overrideCodeInput').value;
    try {
      await api('/api/verify-override-code', {
        method: 'POST',
        body: JSON.stringify({ password, code: password }),
      });
      state.overrideUnlocked = true;
      state.unlockedCode = password;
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
      name: `${$('custFormFirst').value.trim()} ${$('custFormLast').value.trim()}`.trim(),
      phone: $('custFormPhone').value,
      address: $('custFormAddress').value,
      card_number: $('custFormCard').value,
      customer_since: $('custFormSince').value,
      notes: $('custFormNotes').value,
    };

    if (!id) {
      payload.opening_balance = $('custFormOpeningBalance').value || 0;
    }

    const hasFullName = $('custFormFirst').value.trim() && $('custFormLast').value.trim();
    const hasAddress = payload.address.trim();
    if (!payload.phone.trim() && !hasFullName && !hasAddress) {
      $('customerFormError').textContent =
        'Please enter at least a Telephone Number, Name, or Address.';
      $('customerFormError').classList.remove('hidden');
      return;
    }

    if (state.overrideUnlocked) {
      const rawPct = $('custFormCustomPercent').value.trim();
      payload.custom_reward_percent = rawPct === '' ? null : Number(rawPct);
      if (state.unlockedCode) {
        payload.admin_password = state.unlockedCode;
      }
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
        <img src="/assets/cookies-logo-dog.png" alt="Cookies Logo" class="receipt-logo" />
        <h3>${shopName}</h3>
        <div>Cookies Reward Center • Customer Receipt</div>
        <div class="receipt-meta">Date &amp; Time: ${escapeHtml(nowStr)}</div>
      </div>

      <div class="receipt-grid">
        <div><strong>Customer:</strong> ${escapeHtml(customer.name || '—')}</div>
        <div><strong>Phone:</strong> ${escapeHtml(customer.phone || '—')}</div>
        <div><strong>Card ID:</strong> ${escapeHtml(customer.card_number || '—')}</div>
        <div><strong>Customer Since:</strong> ${escapeHtml(formatDateOnly(customer.created_at))}</div>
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

  const PRESET_LABELS = {
    today: 'Today',
    last_week: 'Last Week',
    '30d': 'Last 30 Days',
    '6m': 'Last 6 Months',
    '1y': 'Last 12 Months',
    all: 'All Time',
    custom: 'Custom Range',
  };

  function setActiveAnalysisPreset(preset) {
    state.activeAnalysisPreset = preset;
    document.querySelectorAll('[data-range-preset]').forEach((btn) => {
      btn.classList.toggle('active-preset', btn.dataset.rangePreset === preset);
    });
  }

  function applyAnalysisPreset(preset) {
    setActiveAnalysisPreset(preset);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let fromDate = new Date(today);
    let toDate = new Date(today);
    let targetPeriod = 'day';

    if (preset === 'today') {
      targetPeriod = 'day';
    } else if (preset === 'last_week') {
      const day = today.getDay();
      const diffToMon = (day + 6) % 7;
      const thisMon = new Date(today);
      thisMon.setDate(today.getDate() - diffToMon);
      fromDate = new Date(thisMon);
      fromDate.setDate(thisMon.getDate() - 7);
      toDate = new Date(thisMon);
      toDate.setDate(thisMon.getDate() - 1);
      targetPeriod = 'day';
    } else if (preset === '30d') {
      fromDate.setDate(today.getDate() - 29);
      targetPeriod = 'day';
    } else if (preset === '6m') {
      fromDate = new Date(today.getFullYear(), today.getMonth() - 6, 1);
      targetPeriod = 'month';
    } else if (preset === '1y') {
      fromDate = new Date(today.getFullYear() - 1, today.getMonth(), 1);
      targetPeriod = 'month';
    } else if (preset === 'all') {
      $('analysisFromDate').value = '';
      $('analysisToDate').value = '';
      $('analysisGroupBy').value = 'year';
      loadAnalysis('year', false);
      return;
    }

    $('analysisFromDate').value = formatLocalYmd(fromDate);
    $('analysisToDate').value = formatLocalYmd(toDate);
    $('analysisGroupBy').value = targetPeriod;
    loadAnalysis(targetPeriod, true);
  }

  async function loadAnalysis(period = 'auto', useDates = true) {
    state.currentPeriod = period;
    const params = new URLSearchParams({ period });
    const fromVal = $('analysisFromDate').value;
    const toVal = $('analysisToDate').value;
    if (useDates && (fromVal || toVal)) {
      if (fromVal) params.set('from', fromVal);
      if (toVal) params.set('to', toVal);
    }

    try {
      const data = await api(`/api/analysis?${params.toString()}`);
      if (!data.range || data.summary.as_of_outstanding_pence === undefined) {
        showToast(
          'Older server still running! Double-click "Restart Cookies Server.bat" and refresh this page.',
          'error'
        );
      }
      if (data.range) {
        $('analysisFromDate').value = data.range.from;
        $('analysisToDate').value = data.range.to;
      }

      const presetLabel = PRESET_LABELS[state.activeAnalysisPreset] || 'Custom Range';
      const rangeStr = data.range ? `${data.range.from} to ${data.range.to}` : presetLabel;
      $('analysisActiveRangeBadge').textContent = `${presetLabel} • ${rangeStr}`;

      $('kpiPurchasesLabel').textContent = `Purchases (${presetLabel})`;
      $('kpiEarnedLabel').textContent = `Rewards Earned (${presetLabel})`;
      $('kpiRedeemedLabel').textContent = `Rewards Used at Till (${presetLabel})`;
      $('kpiLiabilityLabel').textContent = `Net Rewards (${presetLabel})`;

      $('kpiTotalPurchases').textContent = formatMoney(data.summary.total_purchase_pence);
      $('kpiTotalEarned').textContent = formatMoney(data.summary.total_earned_pence);
      $('kpiTotalRedeemed').textContent = formatMoney(data.summary.total_redeemed_pence);

      const net = Number(
        data.summary.net_rewards_delta_pence ??
          (Number(data.summary.total_earned_pence || 0) - Number(data.summary.total_redeemed_pence || 0))
      );
      $('kpiOutstanding').textContent = `${net >= 0 ? '+' : ''}${formatMoney(net)}`;
      const unspent = Number(
        data.summary.as_of_outstanding_pence ?? data.summary.total_outstanding_pence ?? 0
      );
      $('kpiNetSub').textContent = data.range
        ? `Total Unspent Balance (${data.range.to}): ${formatMoney(unspent)}`
        : `Total Unspent Balance: ${formatMoney(unspent)}`;

      const periodNames = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' };
      const pName = periodNames[data.period] || 'Period';
      $('rewardsChartTitle').textContent = `${pName} Rewards Earned vs Rewards Used (${rangeStr})`;
      $('purchasesChartTitle').textContent = `${pName} Customer Purchases (${rangeStr})`;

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

  // --- Setup View & Admin Access ---
  function syncAdminUi() {
    const unlocked = Boolean(state.adminUnlocked && state.adminToken);
    $('adminStatusBadge').textContent = unlocked ? 'Unlocked' : 'Locked';
    $('adminStatusBadge').className = unlocked ? 'badge badge-rate' : 'badge badge-test';
    $('adminLoginForm').classList.toggle('hidden', unlocked);
    $('adminUnlockedActions').classList.toggle('hidden', !unlocked);

    document.querySelectorAll('.admin-section').forEach((sec) => {
      sec.classList.toggle('admin-locked', !unlocked);
      if (!unlocked) {
        sec.open = false;
      }
    });

    document.querySelectorAll('.admin-lock-pill').forEach((el) => {
      el.classList.toggle('hidden', unlocked);
    });
    document.querySelectorAll('.admin-unlocked-pill').forEach((el) => {
      el.classList.toggle('hidden', !unlocked);
    });

    syncExportLinks();
  }

  async function handleAdminLogin(e) {
    e.preventDefault();
    const password = $('adminPasswordInput').value;
    try {
      const res = await api('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      state.adminToken = res.token;
      state.adminUnlocked = true;
      $('adminPasswordInput').value = '';
      syncAdminUi();
      loadDrives();
      showToast('Admin tools unlocked!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleAdminLogout() {
    try {
      await api('/api/admin/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    state.adminToken = '';
    state.adminUnlocked = false;
    syncAdminUi();
    showToast('Admin tools locked');
  }

  async function handleChangeAdminPassword(e) {
    e.preventDefault();
    const currentPassword = $('adminCurrentPw').value;
    const newPassword = $('adminNewPw').value;
    const confirmPassword = $('adminConfirmPw').value;
    if (newPassword !== confirmPassword) {
      showToast('New password and confirmation do not match.', 'error');
      return;
    }
    try {
      await api('/api/admin/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      $('adminCurrentPw').value = '';
      $('adminNewPw').value = '';
      $('adminConfirmPw').value = '';
      showToast('Admin password updated!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openDeleteCustomerModal(action) {
    if (!state.currentCustomerData || !(state.adminUnlocked && state.adminToken)) return;
    state.pendingDeleteCustomerId = state.currentCustomerData.customer.id;
    state.pendingDeleteAction = action;
    const customer = state.currentCustomerData.customer;
    const displayName = customer.name || customer.phone || `Customer #${customer.id}`;
    if (action === 'card') {
      $('confirmDeleteCustomerTitle').textContent = 'Remove Card?';
      $('confirmDeleteCustomerMessage').textContent =
        `Remove Card ${customer.card_number} from ${displayName}? Their customer account and rewards balance will remain.`;
      $('confirmDeleteCustomerBtn').textContent = 'Yes, Remove Card';
    } else {
      $('confirmDeleteCustomerTitle').textContent = 'Delete Customer?';
      $('confirmDeleteCustomerMessage').textContent =
        `Permanently delete ${displayName}, including their card, rewards balance, and transaction history?`;
      $('confirmDeleteCustomerBtn').textContent = 'Yes, Delete Customer';
    }
    $('confirmDeleteCustomerModal').classList.remove('hidden');
  }

  function closeDeleteCustomerModal() {
    state.pendingDeleteCustomerId = null;
    state.pendingDeleteAction = '';
    $('confirmDeleteCustomerModal').classList.add('hidden');
  }

  async function executeDeleteCustomer() {
    if (!state.pendingDeleteCustomerId) return;
    const customerId = state.pendingDeleteCustomerId;
    const action = state.pendingDeleteAction;
    try {
      if (action === 'card') {
        const result = await api(`/api/customers/${customerId}/card`, { method: 'DELETE' });
        state.currentCustomerData = result;
        closeDeleteCustomerModal();
        closeCustomerModal();
        renderCustomerDetail(result);
        await loadBootstrap();
        showToast('Card removed. Customer account and balance are still available by name or phone.');
        return;
      }

      await api(`/api/customers/${customerId}`, { method: 'DELETE' });
      closeDeleteCustomerModal();
      closeCustomerModal();
      $('searchInput').value = '';
      switchView('home');
      await loadBootstrap();
      showToast('Customer, card, balance, and history deleted.');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function loadSetupView() {
    const data = await api('/api/settings');
    state.settings = data.settings;
    state.counts = data.counts;
    syncCurrencySymbols();
    syncDemoBanner();
    syncAdminUi();

    $('settingDefaultPercent').value = state.settings.default_reward_percent || '5';
    $('settingCurrency').value = state.settings.currency_symbol || '£';
    $('settingShopName').value = state.settings.shop_name || 'Cookies Pet Shop';
    $('settingBackupPath').value = state.settings.backup_path || '';
    $('settingAutoBackup').checked = state.settings.auto_backup_enabled === '1';
    $('settingAutoBackupTime').value = state.settings.auto_backup_time || '17:00';
    $('settingEmailTo').value = state.settings.default_email_to || '';
    $('backupEmailToInput').value = state.settings.default_email_to || '';
    $('settingSwiperEnabled').checked = state.settings.card_swiper_enabled === '1';
    $('settingShowExtraFields').checked = state.settings.show_extra_fields === '1';
    $('settingDeleteTxRequiresAdmin').checked = state.settings.delete_tx_requires_admin !== '0';

    updateBackupStatusText();
    syncExportLinks();
    if (state.adminUnlocked && state.adminToken) {
      loadDrives();
    }
  }

  function updateBackupStatusText() {
    const at = state.settings.last_backup_at ? formatDateTime(state.settings.last_backup_at) : 'Never';
    const st = state.settings.last_backup_status || 'No backup has been run yet.';
    $('backupStatusBox').innerHTML = `<strong>Last Backup:</strong> ${escapeHtml(at)}<br/><span class="muted">${escapeHtml(st)}</span>`;
    if ($('backupHeaderPill')) {
      $('backupHeaderPill').textContent = state.settings.last_backup_at
        ? `Last: ${formatDateOnly(state.settings.last_backup_at)}`
        : 'Last: Never';
    }
  }

  function selectBackupMethod(method) {
    document.querySelectorAll('.backup-choice-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.backupMethod === method);
    });

    const folderPanel = $('backupMethodFolderPanel');
    const emailPanel = $('backupMethodEmailPanel');
    const usbHelp = $('usbOnlyHelp');
    const diskHelp = $('diskOnlyHelp');

    if (method === 'usb') {
      folderPanel.classList.remove('hidden');
      emailPanel.classList.add('hidden');
      usbHelp.classList.remove('hidden');
      diskHelp.classList.add('hidden');
      $('backupNowBtn').textContent = '💾 Save Backup to Flash Drive Now';
      loadDrives();
    } else if (method === 'disk') {
      folderPanel.classList.remove('hidden');
      emailPanel.classList.add('hidden');
      usbHelp.classList.add('hidden');
      diskHelp.classList.remove('hidden');
      $('backupNowBtn').textContent = '💾 Save Backup to Computer Now';
    } else if (method === 'email') {
      folderPanel.classList.add('hidden');
      emailPanel.classList.remove('hidden');
      if (!$('backupEmailToInput').value && $('settingEmailTo').value) {
        $('backupEmailToInput').value = $('settingEmailTo').value;
      }
    }
  }

  function applyExportPreset(preset) {
    document.querySelectorAll('[data-export-preset]').forEach((btn) => {
      btn.classList.toggle('active-preset', btn.dataset.exportPreset === preset);
    });

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let from = '';
    let to = '';

    if (preset === 'this_week') {
      const day = today.getDay();
      const diffToMon = (day + 6) % 7;
      const start = new Date(today);
      start.setDate(today.getDate() - diffToMon);
      from = formatLocalYmd(start);
      to = formatLocalYmd(today);
    } else if (preset === 'last_week') {
      const day = today.getDay();
      const diffToMon = (day + 6) % 7;
      const thisMon = new Date(today);
      thisMon.setDate(today.getDate() - diffToMon);
      const lastMon = new Date(thisMon);
      lastMon.setDate(thisMon.getDate() - 7);
      const lastSun = new Date(thisMon);
      lastSun.setDate(thisMon.getDate() - 1);
      from = formatLocalYmd(lastMon);
      to = formatLocalYmd(lastSun);
    } else if (preset === 'this_month') {
      from = formatLocalYmd(new Date(today.getFullYear(), today.getMonth(), 1));
      to = formatLocalYmd(today);
    } else if (preset === 'last_month') {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const end = new Date(today.getFullYear(), today.getMonth(), 0);
      from = formatLocalYmd(start);
      to = formatLocalYmd(end);
    } else if (preset === 'last_3_months') {
      const start = new Date(today.getFullYear(), today.getMonth() - 3, today.getDate());
      from = formatLocalYmd(start);
      to = formatLocalYmd(today);
    } else if (preset === 'last_year') {
      const start = new Date(today.getFullYear() - 1, today.getMonth(), today.getDate());
      from = formatLocalYmd(start);
      to = formatLocalYmd(today);
    }

    $('exportFromDate').value = from;
    $('exportToDate').value = to;
    syncExportLinks();
  }

  function syncExportLinks() {
    const from = $('exportFromDate').value.trim();
    const to = $('exportToDate').value.trim();
    const params = new URLSearchParams();
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (state.adminToken) params.set('admin_token', state.adminToken);
    const qs = params.toString() ? `?${params.toString()}` : '';

    const unlocked = Boolean(state.adminUnlocked && state.adminToken);
    $('downloadXlsxBtn').href = unlocked ? `/api/export/xlsx${qs}` : '#';
    $('downloadPdfBtn').href = unlocked ? `/api/export/pdf${qs}` : '#';
    $('downloadXlsxBtn').classList.toggle('is-disabled', !unlocked);
    $('downloadPdfBtn').classList.toggle('is-disabled', !unlocked);

    if (from && to) {
      $('exportRangeSummary').textContent = `Selected: ${from} to ${to}`;
    } else if (from) {
      $('exportRangeSummary').textContent = `Selected: From ${from}`;
    } else if (to) {
      $('exportRangeSummary').textContent = `Selected: Up to ${to}`;
    } else {
      $('exportRangeSummary').textContent = 'Selected: All Time';
    }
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
    const newPct = Number($('settingDefaultPercent').value);
    const scopeEl = document.querySelector('input[name="defaultPercentScope"]:checked');
    const scope = scopeEl ? scopeEl.value : 'future';

    if (scope === 'all') {
      const ok = window.confirm(
        `Recalculate ALL historical purchases and balances for store-rate customers at ${newPct}%?\n\nCustomers with a custom % will NOT be changed.`
      );
      if (!ok) return;
    }

    try {
      const pctRes = await api('/api/admin/default-percent', {
        method: 'POST',
        body: JSON.stringify({ percent: newPct, scope }),
      });
      const data = await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          currency_symbol: $('settingCurrency').value,
          shop_name: $('settingShopName').value,
          delete_tx_requires_admin: $('settingDeleteTxRequiresAdmin').checked ? '1' : '0',
          show_extra_fields: $('settingShowExtraFields').checked ? '1' : '0',
        }),
      });
      state.settings = data.settings;
      syncCurrencySymbols();
      await loadBootstrap();
      if (pctRes.scope === 'all') {
        showToast(
          `Saved ${newPct}% and recalculated ${pctRes.updated_purchases.toLocaleString()} historical purchases across ${pctRes.updated_customers.toLocaleString()} customers!`
        );
      } else {
        showToast(`Saved ${newPct}% for new purchases (historical records unchanged)!`);
      }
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

  async function handleEmailBackupDraft() {
    try {
      const to = $('backupEmailToInput').value.trim() || $('settingEmailTo').value.trim();
      if (to) {
        $('settingEmailTo').value = to;
        $('backupEmailToInput').value = to;
        await api('/api/settings', {
          method: 'PUT',
          body: JSON.stringify({ default_email_to: to }),
        });
      }
      const res = await api('/api/backup/email-draft', {
        method: 'POST',
        body: JSON.stringify({ to, mode: 'save_and_open' }),
      });
      const box = $('backupEmailResult');
      box.classList.remove('hidden');
      box.innerHTML = `
        <strong>Backup email draft (.eml) created with all ${res.customer_count} customers attached!</strong><br/>
        Saved to: <code>${escapeHtml(res.file_path)}</code> (folder opened in Windows Explorer — double-click the <code>.eml</code> file, then press Send).<br/>
        <div style="margin-top:8px; display:flex; gap:8px; flex-wrap:wrap;">
          <a class="btn btn-soft btn-sm" href="${res.download_url}">Download .eml Draft</a>
          <a class="btn btn-ghost btn-sm" href="${res.mailto_url}">Open Blank Email (mailto:)</a>
        </div>
      `;
      showToast('Backup email draft created!');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleCreateEmailDraft() {
    try {
      const to = $('settingEmailTo').value.trim();
      const from = $('exportFromDate').value.trim();
      const toDate = $('exportToDate').value.trim();
      await api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({ default_email_to: to }),
      });
      const res = await api('/api/export/email-draft', {
        method: 'POST',
        body: JSON.stringify({ to, from, toDate, mode: 'save_and_open' }),
      });
      const box = $('emailDraftResult');
      box.classList.remove('hidden');
      box.innerHTML = `
        <strong>Email draft (.eml) created with Excel + PDF attached!</strong><br/>
        Saved to: <code>${escapeHtml(res.file_path)}</code> (folder opened in Windows Explorer — double-click the <code>.eml</code> file, then press Send).<br/>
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
    $('loadMoreCustomersBtn').addEventListener('click', () => {
      refreshCustomers($('searchInput').value, true);
    });
    window.addEventListener('resize', syncStickyOffset);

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
      const deleteTxBtn = e.target.closest('[data-delete-tx]');
      if (deleteTxBtn) {
        openDeleteTxModal(Number(deleteTxBtn.dataset.deleteTx));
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
    $('updateBalanceForm').addEventListener('submit', handleUpdateBalance);
    $('transferCardForm').addEventListener('submit', handleTransferCard);

    $('txResultPrintBtn').addEventListener('click', () => {
      if (state.lastReceiptTxId) openReceiptForTransaction(state.lastReceiptTxId);
    });
    $('txResultDismissBtn').addEventListener('click', () => {
      $('txResultBanner').classList.add('hidden');
    });
    $('justRedeemedPrintBtn').addEventListener('click', () => {
      if (state.lastReceiptTxId) openReceiptForTransaction(state.lastReceiptTxId);
    });
    $('justRedeemedDismissBtn').addEventListener('click', () => {
      $('justRedeemedCard').classList.add('hidden');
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
    $('overrideCodeInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        verifyOverrideCode();
      }
    });

    // Unified Analysis date range controls
    $('applyDateRangeBtn').addEventListener('click', () => {
      setActiveAnalysisPreset('custom');
      loadAnalysis($('analysisGroupBy').value || 'auto', true);
    });
    $('analysisGroupBy').addEventListener('change', () => {
      loadAnalysis($('analysisGroupBy').value || 'auto', true);
    });
    $('analysisFromDate').addEventListener('change', () => {
      setActiveAnalysisPreset('custom');
      if ($('analysisFromDate').value && $('analysisToDate').value) {
        loadAnalysis($('analysisGroupBy').value || 'auto', true);
      }
    });
    $('analysisToDate').addEventListener('change', () => {
      setActiveAnalysisPreset('custom');
      if ($('analysisFromDate').value && $('analysisToDate').value) {
        loadAnalysis($('analysisGroupBy').value || 'auto', true);
      }
    });
    document.querySelectorAll('[data-range-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyAnalysisPreset(btn.dataset.rangePreset));
    });

    // Setup & Admin actions
    document.querySelectorAll('.admin-section > .accordion-summary').forEach((summary) => {
      summary.addEventListener('click', (e) => {
        if (!state.adminUnlocked || !state.adminToken) {
          e.preventDefault();
          $('adminPasswordInput').focus();
          showToast('Enter Admin password above to unlock.', 'error');
        }
      });
    });
    $('adminLoginForm').addEventListener('submit', handleAdminLogin);
    $('adminLockBtn').addEventListener('click', handleAdminLogout);
    $('changePasswordForm').addEventListener('submit', handleChangeAdminPassword);
    $('removeCustomerCardBtn').addEventListener('click', () => openDeleteCustomerModal('card'));
    $('deleteCustomerAccountBtn').addEventListener('click', () => openDeleteCustomerModal('customer'));
    $('closeDeleteCustomerModalBtn').addEventListener('click', closeDeleteCustomerModal);
    $('cancelDeleteCustomerBtn').addEventListener('click', closeDeleteCustomerModal);
    $('confirmDeleteCustomerBtn').addEventListener('click', executeDeleteCustomer);
    $('settingsForm').addEventListener('submit', saveStoreSettings);
    document.querySelectorAll('.backup-choice-btn').forEach((btn) => {
      btn.addEventListener('click', () => selectBackupMethod(btn.dataset.backupMethod));
    });
    $('refreshDrivesBtn').addEventListener('click', loadDrives);
    $('browseFolderBtn').addEventListener('click', handleBrowseFolder);
    $('saveBackupSettingsBtn').addEventListener('click', saveBackupSchedule);
    $('backupNowBtn').addEventListener('click', handleBackupNow);
    $('emailBackupBtn').addEventListener('click', handleEmailBackupDraft);
    $('restoreFileInput').addEventListener('change', (e) => {
      handleRestoreBackup(e.target.files[0]);
    });

    document.querySelectorAll('[data-export-preset]').forEach((btn) => {
      btn.addEventListener('click', () => applyExportPreset(btn.dataset.exportPreset));
    });
    $('exportFromDate').addEventListener('change', () => {
      document.querySelectorAll('[data-export-preset]').forEach((b) => b.classList.remove('active-preset'));
      syncExportLinks();
    });
    $('exportToDate').addEventListener('change', () => {
      document.querySelectorAll('[data-export-preset]').forEach((b) => b.classList.remove('active-preset'));
      syncExportLinks();
    });
    $('toggleExportEmailBtn').addEventListener('click', () => {
      $('exportEmailPanel').classList.toggle('hidden');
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

    // Redeem Confirmation Modal
    $('redeemModalPrintBtn').addEventListener('click', () => {
      $('redeemSuccessModal').classList.add('hidden');
      if (state.lastReceiptTxId) openReceiptForTransaction(state.lastReceiptTxId);
    });
    $('redeemModalDoneBtn').addEventListener('click', () => {
      $('redeemSuccessModal').classList.add('hidden');
    });

    // Delete Transaction Modal
    $('closeDeleteTxModalBtn').addEventListener('click', closeDeleteTxModal);
    $('cancelDeleteTxBtn').addEventListener('click', closeDeleteTxModal);
    $('confirmDeleteTxBtn').addEventListener('click', confirmDeleteTx);
    $('deleteTxAdminPw').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmDeleteTx();
      }
    });

    // Receipt Modal
    $('closeReceiptModalBtn').addEventListener('click', () => $('receiptModal').classList.add('hidden'));
    $('printNowBtn').addEventListener('click', () => window.print());
  }

  function openDeleteTxModal(txId) {
    if (!state.currentCustomerData) return;
    const tx = (state.currentCustomerData.transactions || []).find((t) => Number(t.id) === Number(txId));
    if (!tx || Number(tx.is_deleted) === 1) return;

    state.pendingDeleteTxId = Number(tx.id);
    const typeLabel =
      tx.type === 'REDEEM'
        ? 'Till Discount'
        : tx.type === 'OPENING_BALANCE'
        ? 'Transferred Balance'
        : 'Purchase';
    const delta = Number(tx.reward_delta_pence || 0);
    const deltaStr = `${delta >= 0 ? '+' : ''}${formatMoney(delta)}`;
    const purchaseLine =
      tx.type === 'PURCHASE'
        ? `<div><strong>Purchase:</strong> ${formatMoney(tx.purchase_amount_pence)} (${tx.reward_percent_applied}%)</div>`
        : '';

    $('deleteTxSummary').innerHTML = `
      <div><strong>Date:</strong> ${escapeHtml(formatDateTime(tx.created_at))}</div>
      <div><strong>Type:</strong> ${typeLabel}</div>
      ${purchaseLine}
      <div><strong>Reward Change:</strong> ${deltaStr}</div>
      ${tx.note ? `<div><strong>Note:</strong> ${escapeHtml(tx.note)}</div>` : ''}
    `;

    const needsPassword =
      (state.settings.delete_tx_requires_admin ?? '1') === '1' &&
      !(state.adminUnlocked && state.adminToken);
    $('deleteTxAdminBox').classList.toggle('hidden', !needsPassword);
    $('deleteTxAdminPw').value = '';
    $('deleteTxError').textContent = '';
    $('deleteTxError').classList.add('hidden');
    $('deleteTxModal').classList.remove('hidden');

    if (needsPassword) {
      setTimeout(() => $('deleteTxAdminPw').focus(), 40);
    }
  }

  function closeDeleteTxModal() {
    state.pendingDeleteTxId = null;
    $('deleteTxModal').classList.add('hidden');
  }

  async function confirmDeleteTx() {
    const txId = state.pendingDeleteTxId;
    if (!txId) return;

    const needsPassword =
      (state.settings.delete_tx_requires_admin ?? '1') === '1' &&
      !(state.adminUnlocked && state.adminToken);
    const adminPassword = $('deleteTxAdminPw').value;
    if (needsPassword && !adminPassword) {
      $('deleteTxError').textContent = 'Please enter the Admin password to delete this transaction.';
      $('deleteTxError').classList.remove('hidden');
      $('deleteTxAdminPw').focus();
      return;
    }

    $('confirmDeleteTxBtn').disabled = true;
    try {
      const data = await api(`/api/transactions/${txId}/delete`, {
        method: 'POST',
        body: JSON.stringify(needsPassword ? { admin_password: adminPassword } : {}),
      });
      state.currentCustomerData = data;
      renderCustomerDetail(data);
      $('txResultBanner').classList.add('hidden');
      $('justRedeemedCard').classList.add('hidden');
      closeDeleteTxModal();
      showToast('Transaction marked as DELETED and balance recalculated.');
      loadBootstrap().catch(() => {});
    } catch (err) {
      $('deleteTxError').textContent = err.message;
      $('deleteTxError').classList.remove('hidden');
    } finally {
      $('confirmDeleteTxBtn').disabled = false;
    }
  }

  initEvents();
  loadBootstrap().catch((err) => showToast(err.message, 'error'));
})();
