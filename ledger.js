// 記帳追蹤分頁 + 分頁切換。
// Loaded after the main inline script, so it shares its top-level bindings:
// $, money, escapeHTML, codePattern, closingPrices, marketRecords, allStocks, visibleStocks, renderFlow.
(() => {
  // ---------- 分頁切換（可固定開啟頁） ----------
  const pageKey = 'cashflow-page-v1';
  const pages = ['calc', 'ledger', 'insight'];
  let pinned = 'calc', current = 'calc';
  try { const v = localStorage.getItem(pageKey); if (pages.includes(v)) pinned = v; } catch {}

  function showPage(page) {
    current = page;
    pages.forEach(p => { $('#page-' + p).hidden = p !== page; });
    document.querySelectorAll('.tabs [data-page]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.page === page)));
    const pin = $('#pinPage'), on = pinned === page;
    pin.setAttribute('aria-pressed', String(on));
    pin.textContent = on ? '★ 開啟時顯示此頁' : '☆ 設為開啟頁';
    if (page === 'ledger') renderLedger();
    if (page === 'calc' && typeof calc === 'function') calc(); // 記帳的持股變了，卡片的補充保費判斷要跟著更新
    if (page === 'insight' && typeof renderInsight === 'function') renderInsight();
  }
  document.querySelector('.tabs').addEventListener('click', event => {
    const tab = event.target.closest('[data-page]');
    if (tab) return showPage(tab.dataset.page);
    if (event.target.closest('#pinPage')) {
      pinned = pinned === current ? 'calc' : current;
      try { localStorage.setItem(pageKey, pinned); } catch {}
      showPage(current);
    }
  });

  // ---------- 資料 ----------
  const ledgerKey = 'cashflow-ledger-v1';
  const blank = () => ({ loan: { date: '', amount: '', rate: '', years: '', payDay: '', grace: '' }, rates: [], trades: [], dividends: [] });
  let data = blank();
  try {
    const saved = JSON.parse(localStorage.getItem(ledgerKey) || 'null');
    if (saved && typeof saved === 'object') {
      data.loan = { ...data.loan, ...(saved.loan || {}) };
      if (saved.prefs && typeof saved.prefs === 'object') data.prefs = saved.prefs;
      if (Array.isArray(saved.dismissed)) data.dismissed = saved.dismissed.filter(x => typeof x === 'string');
      ['rates', 'trades', 'dividends'].forEach(k => { if (Array.isArray(saved[k])) data[k] = saved[k].filter(x => x && typeof x === 'object'); });
    }
  } catch {}
  const save = () => { try { localStorage.setItem(ledgerKey, JSON.stringify(data)); } catch {} };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const num = v => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 台北日期
  const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const sharesText = s => Math.floor(s / 1000).toLocaleString('zh-TW') + ' 張＋' + (s % 1000) + ' 股';
  const priceOf = code => { const r = closingPrices[code] || marketRecords[code]; return r?.price > 0 ? r.price : 0; };
  const nameOf = code => allStocks().find(s => s.code === code)?.name || marketRecords[code]?.name || '';
  const signed = v => (v >= 0 ? '+' : '−') + money(Math.abs(v));
  // 持有人：每筆買賣、配息記在某個人名下（owner＝第幾人，舊資料視為第 1 人）。人數預設跟試算頁的「人數」一樣。
  const people = () => (Array.isArray(data.prefs?.people) && data.prefs.people.length ? data.prefs.people : Array.from({ length: Math.max(1, holders || 1) }, (_, i) => '持有人 ' + (i + 1)));
  const ownerOf = x => (Number.isInteger(x.owner) && x.owner >= 0 ? x.owner : 0);
  const ownerName = i => people()[i] || '持有人 ' + (i + 1);
  let viewOwner = 'all';
  const mine = x => viewOwner === 'all' || ownerOf(x) === viewOwner;
  const dismissKey = x => x.code + '|' + x.date + '|' + ownerOf(x);

  // ---------- 計算 ----------
  // 本息平均攤還，逐期計算；利率變動時以剩餘本金、剩餘期數重算月付金。寬限期內只繳利息。
  function loanStatus() {
    const L = data.loan, amount = num(L.amount) * 10000, n = Math.round(num(L.years) * 12);
    if (!amount || !n || !/^\d{4}-\d{2}-\d{2}$/.test(L.date)) return null;
    const [y, m, d] = L.date.split('-').map(Number);
    const payDay = Math.min(31, Math.max(1, Math.round(num(L.payDay)) || d)), grace = Math.max(0, Math.round(num(L.grace)));
    const changes = data.rates.filter(r => r.date && Number.isFinite(+r.rate)).sort(byDate);
    const rateAt = date => { let r = num(L.rate); changes.forEach(c => { if (c.date <= date) r = +c.rate; }); return r; };
    const now = today();
    let balance = amount, paid = 0, interestAll = 0, next = null;
    const interestByYear = {};
    for (let k = 1; k <= n; k++) {
      const last = new Date(Date.UTC(y, m - 1 + k + 1, 0)).getUTCDate();
      const date = new Date(Date.UTC(y, m - 1 + k, Math.min(payDay, last))).toISOString().slice(0, 10);
      const rate = rateAt(date), r = rate / 100 / 12, interest = balance * r, left = n - k + 1;
      const pay = k <= grace ? interest : r ? balance * r / (1 - Math.pow(1 + r, -left)) : balance / left;
      if (date > now) { next = { date, pay, rate, k }; break; }
      balance -= pay - interest; paid = k; interestAll += interest;
      interestByYear[date.slice(0, 4)] = (interestByYear[date.slice(0, 4)] || 0) + interest;
    }
    return { amount, n, paid, balance: Math.max(0, balance), interestAll, interestByYear, next, rate: rateAt(now) };
  }

  // 平均成本法：買進累加成本；賣出依平均成本扣除並計算已實現損益。
  function positions(owner = viewOwner) {
    const map = {}, inView = x => owner === 'all' || ownerOf(x) === owner;
    [...data.trades].filter(inView).sort(byDate).forEach(t => {
      const p = map[t.code] ||= { code: t.code, shares: 0, cost: 0, realized: 0, byOwner: {} };
      p.byOwner[ownerOf(t)] = (p.byOwner[ownerOf(t)] || 0) + (t.side === 'sell' ? -1 : 1) * num(t.shares);
      const qty = num(t.shares), gross = qty * num(t.price);
      if (t.side === 'sell') {
        const q = Math.min(qty, p.shares), avg = p.shares ? p.cost / p.shares : 0;
        p.realized += q * num(t.price) - num(t.fee) - num(t.tax) - avg * q;
        p.cost -= avg * q; p.shares -= q;
      } else { p.shares += qty; p.cost += gross + num(t.fee); }
    });
    return Object.values(map).map(p => {
      const price = priceOf(p.code), value = p.shares * price;
      const div = data.dividends.filter(x => x.code === p.code && inView(x)).reduce((a, x) => a + netOf(x), 0);
      return { ...p, price, value, unrealized: price ? value - p.cost : 0, div };
    }).sort((a, b) => a.code.localeCompare(b.code));
  }
  // 手續費：牌告 0.1425% × 折數，最低 20 元；證交稅：ETF 0.1%、個股 0.3%（可改選）。
  const feeModes = [['1', '原價 0.1425%'], ['0.6', '6 折'], ['0.5', '5 折'], ['0.38', '3.8 折'], ['0.3', '3 折'], ['0.28', '2.8 折'], ['0.2', '2 折'], ['0', '免手續費'], ['custom', '自訂金額']];
  const taxModes = [['auto', '自動（ETF 0.1%、個股 0.3%）'], ['0.001', '0.1%'], ['0.003', '0.3%'], ['0.0015', '0.15%（當沖）'], ['0', '免稅'], ['custom', '自訂金額']];
  const options = list => list.map(([v, t]) => '<option value="' + v + '">' + t + '</option>').join('');
  const autoFee = (gross, mode = '1') => (gross > 0 && +mode > 0 ? Math.max(20, Math.floor(gross * 0.001425 * +mode)) : 0);
  const autoTax = (code, gross, mode = 'auto') => Math.floor(gross * (mode === 'auto' ? (/^00/.test(code) ? 0.001 : 0.003) : +mode));
  // 匯費：配息匯入銀行通常扣 10 元；舊紀錄沒有這個欄位時，自動紀錄視為 10 元、手動視為 0。
  const wireFee = 10;
  const feeOf = x => (x.fee != null ? num(x.fee) : x.auto ? wireFee : 0);
  const netOf = x => num(x.amount) - num(x.premium) - feeOf(x);
  const autoPremium = amount => (amount >= 20000 ? Math.round(Math.min(amount, 10000000) * 0.0211) : 0);

  // ---------- 畫面 ----------
  const el = $('#page-ledger');
  el.innerHTML = `
    <div class="people-bar"><span>持有人</span><div class="owner-chips" id="ownerChips" role="group" aria-label="篩選持有人"></div><button type="button" class="link-btn" id="editPeople">修改名字／人數</button></div>
    <section class="summary" id="ledgerSummary"></section>
    <div class="ledger-grid">
      <article class="card"><details class="loan-fold" id="loanFold"><summary><h2>貸款實際條件</h2><span class="sub" id="loanBrief"></span><span class="fold-hint">展開</span></summary>
        <p class="sub">撥款後依銀行資料填寫；利率調整時在下方新增一筆。</p>
        <div class="form-grid ledger-form" id="loanForm">
          <div class="field"><label>撥款日</label><input type="date" name="date"></div>
          <div class="field"><label>撥款金額 <span>萬元</span></label><input type="number" inputmode="decimal" min="0" step="0.0001" name="amount"></div>
          <div class="field"><label>初始年利率 <span>%</span></label><input type="number" inputmode="decimal" min="0" step="0.001" name="rate"></div>
          <div class="field"><label>年限 <span>年</span></label><input type="number" inputmode="decimal" min="1" step="1" name="years"></div>
          <div class="field"><label>每月扣款日 <span>日</span></label><input type="number" inputmode="numeric" min="1" max="31" step="1" name="payDay" placeholder="同撥款日"></div>
          <div class="field"><label>寬限期 <span>月</span></label><input type="number" inputmode="numeric" min="0" step="1" name="grace" placeholder="0"></div>
        </div>
        <button type="button" class="allocation-preset" id="loanToCalc">帶入試算頁</button>
        <h3 class="ledger-h3">利率變動</h3>
        <form class="ledger-add" id="rateAdd"><input type="date" name="date" required aria-label="生效日"><input type="number" inputmode="decimal" min="0" step="0.001" name="rate" required placeholder="新利率 %" aria-label="新利率"><button class="allocation-preset" type="submit">＋ 新增</button></form>
        <div class="ledger-list" id="rateList"></div>
      </details></article>
      <article class="card"><div class="section-head"><div><h2>持股</h2><p class="sub" id="posNote">由下方買賣紀錄自動加總，市值用最新收盤價。</p></div></div>
        <div class="table-wrap"><table class="ledger-table" id="posTable"></table></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>買賣紀錄</h2><p class="sub">代號從試算頁顯示的標的選；手續費選券商折數（最低 20 元），證交稅賣出時才收。</p></div></div>
        <form class="ledger-add trade-add" id="tradeAdd">
          <input type="date" name="date" required aria-label="日期">
          <select name="owner" class="owner-pick" aria-label="持有人"></select>
          <select name="side" aria-label="買或賣"><option value="buy">買進</option><option value="sell">賣出</option></select>
          <select name="code" class="code-pick" aria-label="代號"></select>
          <input name="codeOther" class="code-other" maxlength="7" placeholder="輸入代號" autocapitalize="characters" aria-label="其他代號" hidden>
          <input type="number" inputmode="numeric" min="0" step="1" name="lots" placeholder="張" aria-label="張數">
          <input type="number" inputmode="numeric" min="0" max="999" step="1" name="odd" placeholder="股" aria-label="零股股數">
          <input type="number" inputmode="decimal" min="0" step="0.01" name="price" required placeholder="成交價" aria-label="成交價">
          <select name="feeMode" aria-label="手續費折數">${options(feeModes)}</select>
          <input type="number" inputmode="numeric" min="0" step="1" name="feeAmt" placeholder="手續費金額" aria-label="手續費金額" hidden>
          <select name="taxMode" aria-label="證交稅">${options(taxModes)}</select>
          <input type="number" inputmode="numeric" min="0" step="1" name="taxAmt" placeholder="證交稅金額" aria-label="證交稅金額" hidden>
          <button class="allocation-preset" type="submit">＋ 新增</button>
        </form>
        <p class="sub" id="tradeCost"></p>
        <p class="sub ledger-msg" id="tradeMsg" role="status" aria-live="polite"></p>
        <div class="ledger-list" id="tradeList"></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>配息入帳</h2><p class="sub">有買進紀錄的 ETF，發放日一到會依除息前持股自動新增（標「自動」）；金額不對時按「編輯」修改，不要的按 × 刪除。補充保費留空時，單筆滿 2 萬以 2.11% 估算；匯費留空扣 10 元。</p></div></div>
        <form class="ledger-add div-add" id="divAdd">
          <input type="date" name="date" required aria-label="入帳日">
          <select name="owner" class="owner-pick" aria-label="持有人"></select>
          <select name="code" class="code-pick" aria-label="代號"></select>
          <input name="codeOther" class="code-other" maxlength="7" placeholder="輸入代號" autocapitalize="characters" aria-label="其他代號" hidden>
          <input type="number" inputmode="numeric" min="0" step="1" name="amount" required placeholder="配息總額" aria-label="配息總額">
          <input type="number" inputmode="numeric" min="0" step="1" name="premium" placeholder="補充保費" aria-label="補充保費">
          <input type="number" inputmode="numeric" min="0" step="1" name="fee" placeholder="匯費 10" aria-label="匯費">
          <button class="allocation-preset" type="submit">＋ 新增</button>
        </form>
        <div class="div-tools"><label class="auto-switch"><input type="checkbox" id="autoDivToggle"> 自動新增配息</label><button type="button" class="link-btn" id="restoreAuto" hidden></button></div>
        <p class="sub ledger-msg" id="divMsg" role="status" aria-live="polite"></p>
        <div class="ledger-list" id="divList"></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>備份</h2><p class="sub">資料只存在這個瀏覽器。手機和電腦不會同步，清除瀏覽器資料會消失；請定期按「匯出」複製到 LINE 保存，換裝置時再「匯入」貼上。</p></div></div>
        <div class="toolbar"><button type="button" class="allocation-preset" id="openExport">匯出</button><button type="button" class="allocation-preset" id="openImport">匯入</button></div>
        <dialog class="backup-dialog" id="exportDialog"><h3>匯出備份</h3>
          <p class="sub">按「一鍵複製」後，貼到 LINE（例如傳給自己或 Keep 筆記）保存。</p>
          <textarea id="exportArea" rows="8" readonly spellcheck="false" aria-label="備份內容"></textarea>
          <div class="toolbar"><button type="button" class="cta" id="copyExport">一鍵複製</button></div>
          <div class="toolbar"><button type="button" class="link-btn" id="saveExport">另存成檔案</button><button type="button" class="link-btn" data-close>關閉</button></div>
        </dialog>
        <dialog class="backup-dialog" id="importDialog"><h3>匯入備份</h3>
          <p class="sub">在 LINE 長按備份訊息 →「複製」，回來按「貼上」或直接在框內長按貼上，再按「匯入」。匯入會覆蓋這個瀏覽器目前的資料。</p>
          <textarea id="importArea" rows="8" spellcheck="false" autocomplete="off" placeholder="把備份內容貼在這裡" aria-label="備份內容"></textarea>
          <div class="toolbar"><button type="button" class="allocation-preset" id="pasteClip">貼上</button><button type="button" class="cta" id="doImport">匯入</button></div>
          <p class="sub ledger-msg" id="importMsg" role="status" aria-live="polite"></p>
          <div class="toolbar"><label class="link-btn">從檔案匯入<input type="file" id="importFile" accept="application/json,.json,.txt" hidden></label><button type="button" class="link-btn" data-close>關閉</button></div>
        </dialog>
        <p class="sub ledger-msg" id="backupMsg" role="status" aria-live="polite"></p>
      </article>
    </div>`;

  // 填好後通常不再看：已填寫就預設收合，摘要列只顯示一行重點。
  $('#loanFold').open = !loanStatus();
  const loanForm = $('#loanForm');
  Object.entries(data.loan).forEach(([k, v]) => { const input = loanForm.querySelector('[name="' + k + '"]'); if (input) input.value = v ?? ''; });
  loanForm.addEventListener('input', event => { const t = event.target; if (t.name) { data.loan[t.name] = t.value; save(); renderLedger(); if (t.name === 'date') renderFlow(); } });
  $('#loanToCalc').addEventListener('click', () => {
    const L = data.loan, s = loanStatus();
    if (!s) return alert('請先填寫撥款日、撥款金額與年限。');
    $('#principal').value = num(L.amount); $('#rate').value = s.rate; $('#years').value = num(L.years);
    ['principal', 'rate', 'years'].forEach(id => $('#' + id).dispatchEvent(new Event('input', { bubbles: true })));
    showPage('calc');
  });

  const formValues = form => Object.fromEntries(new FormData(form).entries());
  $('#rateAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target);
    data.rates.push({ id: uid(), date: v.date, rate: +v.rate }); save(); event.target.reset(); renderLedger();
  });
  const pickedCode = v => (v.code === 'other' ? v.codeOther || '' : v.code || '').trim().toUpperCase();
  function tradeCosts(v) {
    const code = pickedCode(v), shares = Math.floor(num(v.lots)) * 1000 + Math.min(999, Math.floor(num(v.odd))), gross = shares * num(v.price);
    const fee = v.feeMode === 'custom' ? num(v.feeAmt) : autoFee(gross, v.feeMode);
    const tax = v.side !== 'sell' ? 0 : v.taxMode === 'custom' ? num(v.taxAmt) : autoTax(code, gross, v.taxMode);
    return { code, shares, gross, fee, tax };
  }
  function syncTradeForm() {
    const f = $('#tradeAdd'), v = formValues(f), sell = v.side === 'sell';
    f.codeOther.hidden = v.code !== 'other'; f.feeAmt.hidden = v.feeMode !== 'custom';
    f.taxMode.disabled = !sell; f.taxMode.hidden = !sell; f.taxAmt.hidden = !sell || v.taxMode !== 'custom';
    const price = priceOf(pickedCode(v)); f.price.placeholder = price ? '成交價（收盤 ' + price + '）' : '成交價';
    const c = tradeCosts(v);
    $('#tradeCost').textContent = c.gross ? '成交金額 ' + money(c.gross) + '・手續費 ' + money(c.fee) + (sell ? '・證交稅 ' + money(c.tax) + '・實收 ' + money(c.gross - c.fee - c.tax) : '・應付 ' + money(c.gross + c.fee)) : '';
  }
  $('#tradeAdd').addEventListener('input', syncTradeForm);
  $('#tradeAdd').addEventListener('change', event => {
    if (event.target.name === 'feeMode') { data.prefs = { ...(data.prefs || {}), feeMode: event.target.value }; save(); }
    syncTradeForm();
  });
  $('#divAdd').addEventListener('change', () => { const f = $('#divAdd'); f.codeOther.hidden = f.code.value !== 'other'; });
  // 代號選單：試算頁顯示中的標的優先，再加上記帳裡出現過的代號，最後是「其他代號」。
  function fillCodePicks() {
    const seen = new Set(), list = [];
    const add = (code, name) => { if (code && !seen.has(code)) { seen.add(code); list.push([code, name]); } };
    visibleStocks().forEach(s => add(s.code, s.name));
    [...data.trades, ...data.dividends].forEach(x => add(x.code, nameOf(x.code)));
    document.querySelectorAll('#page-ledger .code-pick').forEach(sel => {
      const keep = sel.value;
      sel.innerHTML = list.map(([c, n]) => '<option value="' + c + '">' + c + (n ? ' ' + escapeHTML(n) : '') + '</option>').join('') + '<option value="other">其他代號…</option>';
      if (keep && [...sel.options].some(o => o.value === keep)) sel.value = keep;
      sel.form.codeOther.hidden = sel.value !== 'other';
    });
    const names = people();
    document.querySelectorAll('#page-ledger .owner-pick').forEach(sel => {
      const keep = sel.value;
      sel.innerHTML = names.map((n, i) => '<option value="' + i + '">' + escapeHTML(n) + '</option>').join('');
      sel.value = viewOwner !== 'all' ? String(viewOwner) : keep && +keep < names.length ? keep : '0';
      sel.hidden = names.length < 2;
    });
    $('#ownerChips').innerHTML = names.length < 2 ? '<span class="sub">只有 1 人</span>' : ['all', ...names.map((_, i) => i)].map(o =>
      '<button type="button" data-owner="' + o + '" aria-pressed="' + (o === viewOwner) + '">' + (o === 'all' ? '全部' : escapeHTML(names[o])) + '</button>').join('');
    syncTradeForm();
  }
  $('#ownerChips').addEventListener('click', event => {
    const b = event.target.closest('[data-owner]'); if (!b) return;
    viewOwner = b.dataset.owner === 'all' ? 'all' : +b.dataset.owner; renderLedger();
  });
  $('#editPeople').addEventListener('click', () => {
    const text = prompt('輸入持有人名字，用「、」或逗號分隔（人數＝名字數量）：', people().join('、'));
    if (text == null) return;
    const names = text.split(/[、,，\s]+/).map(x => x.trim()).filter(Boolean).slice(0, 10);
    if (!names.length) return;
    const used = Math.max(-1, ...data.trades.map(ownerOf), ...data.dividends.map(ownerOf));
    if (names.length <= used) return alert('第 ' + (used + 1) + ' 人已有紀錄，名字至少要 ' + (used + 1) + ' 個。');
    data.prefs = { ...(data.prefs || {}), people: names }; save();
    if (viewOwner !== 'all' && viewOwner >= names.length) viewOwner = 'all';
    renderLedger();
  });
  $('#tradeAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = pickedCode(v);
    const shares = Math.floor(num(v.lots)) * 1000 + Math.min(999, Math.floor(num(v.odd))), price = num(v.price);
    if (!codePattern.test(code)) return msg('#tradeMsg', '代號格式不正確，例如 0056。', true);
    if (!shares || !price) return msg('#tradeMsg', '請填張數或股數，以及成交價。', true);
    const owner = Math.max(0, Math.floor(num(v.owner)));
    if (v.side === 'sell') { const held = positions(owner).find(p => p.code === code)?.shares || 0; if (shares > held) return msg('#tradeMsg', ownerName(owner) + ' 的 ' + code + ' 目前只持有 ' + sharesText(held) + '，不能賣出更多。', true); }
    const { fee, tax } = tradeCosts(v);
    data.trades.push({ id: uid(), owner, date: v.date, side: v.side, code, shares, price, fee, tax });
    save(); const f = event.target; ['lots', 'odd', 'price', 'feeAmt', 'taxAmt'].forEach(n => { f[n].value = ''; });
    msg('#tradeMsg', '已新增 ' + (people().length > 1 ? ownerName(owner) + ' ' : '') + (v.side === 'sell' ? '賣出 ' : '買進 ') + code + ' ' + sharesText(shares) + '。'); renderLedger();
  });
  $('#divAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = pickedCode(v), amount = num(v.amount);
    if (!codePattern.test(code)) return msg('#divMsg', '代號格式不正確，例如 0056。', true);
    if (!amount) return msg('#divMsg', '請填配息總額。', true);
    data.dividends.push({ id: uid(), owner: Math.max(0, Math.floor(num(v.owner))), date: v.date, code, amount, premium: v.premium === '' ? autoPremium(amount) : num(v.premium), fee: v.fee === '' ? wireFee : num(v.fee) });
    save(); event.target.amount.value = ''; event.target.premium.value = '';
    msg('#divMsg', '已新增 ' + code + ' 配息 ' + money(amount) + '。'); renderLedger();
  });
  // 配息紀錄：編輯（日期、總額、補充保費）、自動新增開關、恢復已刪除的自動紀錄。
  let editingDiv = null;
  $('#autoDivToggle').checked = data.prefs?.autoDiv !== false;
  $('#autoDivToggle').addEventListener('change', event => {
    data.prefs = { ...(data.prefs || {}), autoDiv: event.target.checked }; save();
    msg('#divMsg', event.target.checked ? '已開啟自動新增配息。' : '已關閉自動新增配息，之後只記手動新增的資料；已存在的紀錄不受影響。');
    renderLedger();
  });
  $('#restoreAuto').addEventListener('click', () => {
    if (!confirm('恢復後，之前刪除的自動配息會重新依持股新增，確定嗎？')) return;
    data.dismissed = []; save(); renderLedger();
  });
  el.addEventListener('click', event => {
    const edit = event.target.closest('[data-edit]');
    if (edit) { editingDiv = edit.dataset.edit; renderLedger(); el.querySelector('.div-edit input')?.focus(); return; }
    if (event.target.closest('[data-cancel]')) { editingDiv = null; renderLedger(); return; }
    const saveBtn = event.target.closest('[data-save]');
    if (saveBtn) {
      const row = saveBtn.closest('.div-edit'), x = data.dividends.find(d => d.id === saveBtn.dataset.save); if (!x) return;
      const date = row.querySelector('[name="date"]').value, amount = num(row.querySelector('[name="amount"]').value), premiumText = row.querySelector('[name="premium"]').value, feeText = row.querySelector('[name="fee"]').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amount) return msg('#divMsg', '請填日期與配息總額。', true);
      // 改過的自動紀錄不再被自動覆蓋；改日期時也記住原本那筆，避免又自動補一筆。
      if (x.auto && date !== x.date) data.dismissed = [...(data.dismissed || []), dismissKey(x)];
      Object.assign(x, { date, amount, premium: premiumText === '' ? autoPremium(amount) : num(premiumText), fee: feeText === '' ? wireFee : num(feeText), edited: x.auto ? true : x.edited });
      editingDiv = null; save(); msg('#divMsg', '已更新 ' + x.code + ' ' + date + ' 的配息。'); renderLedger(); return;
    }
    const b = event.target.closest('[data-del]'); if (!b) return;
    const [list, id] = b.dataset.del.split(':');
    if (!confirm('確定刪除這筆紀錄？')) return;
    const gone = data[list].find(x => x.id === id);
    // 刪掉自動新增的配息後記住它，之後不會再自動補回來。
    if (gone?.auto) data.dismissed = [...(data.dismissed || []), dismissKey(gone)];
    data[list] = data[list].filter(x => x.id !== id); save(); renderLedger();
  });

  // 備份：匯出／匯入所有 cashflow- 開頭的資料。
  function backupJSON() {
    const dump = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('cashflow-')) dump[k] = localStorage.getItem(k); }
    return { dump, text: JSON.stringify({ app: 'cashflow', exportedAt: new Date().toISOString(), data: dump }) };
  }
  // 從 LINE 貼上時可能多選到前後文字，只取第一個 { 到最後一個 } 之間的內容。
  function importText(text, out = '#importMsg') {
    try {
      const start = text.indexOf('{'), end = text.lastIndexOf('}');
      if (start < 0 || end < start) throw new SyntaxError();
      const parsed = JSON.parse(text.slice(start, end + 1));
      const entries = Object.entries(parsed?.data || {}).filter(([k, v]) => k.startsWith('cashflow-') && typeof v === 'string');
      if (parsed?.app !== 'cashflow' || !entries.length) throw new Error('不是這個工具的備份');
      if (!confirm('匯入會覆蓋這個瀏覽器目前的資料（' + entries.length + ' 項），確定嗎？')) return;
      entries.forEach(([k, v]) => localStorage.setItem(k, v));
      location.reload();
    } catch (error) { msg(out, '匯入失敗：' + (error instanceof SyntaxError ? '內容不完整或格式不對，請確認整段都有複製到' : error.message) + '。', true); }
  }
  const openDialog = d => (d.showModal ? d.showModal() : d.setAttribute('open', ''));
  el.querySelectorAll('.backup-dialog').forEach(d => {
    d.addEventListener('click', event => { if (event.target === d || event.target.closest('[data-close]')) d.close ? d.close() : d.removeAttribute('open'); });
  });
  let exportText = '';
  $('#openExport').addEventListener('click', () => {
    const { dump, text } = backupJSON(); exportText = text;
    $('#exportArea').value = text; $('#copyExport').textContent = '一鍵複製（' + Object.keys(dump).length + ' 項）';
    openDialog($('#exportDialog'));
  });
  $('#copyExport').addEventListener('click', async () => {
    const area = $('#exportArea'), button = $('#copyExport');
    try { await navigator.clipboard.writeText(exportText); }
    catch { area.focus(); area.select(); area.setSelectionRange(0, area.value.length); document.execCommand('copy'); }
    button.textContent = '已複製 ✓ 可以貼到 LINE 了';
  });
  $('#saveExport').addEventListener('click', () => {
    const blob = new Blob([exportText], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cashflow-backup-' + today().replace(/-/g, '') + '.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('#openImport').addEventListener('click', () => { $('#importArea').value = ''; msg('#importMsg', ''); openDialog($('#importDialog')); });
  $('#pasteClip').addEventListener('click', async () => {
    try { $('#importArea').value = await navigator.clipboard.readText(); msg('#importMsg', '已貼上，確認後按「匯入」。'); }
    catch { $('#importArea').focus(); msg('#importMsg', '瀏覽器不允許直接讀取剪貼簿，請在框內長按（電腦按 Ctrl+V）貼上。', true); }
  });
  $('#doImport').addEventListener('click', () => {
    const text = $('#importArea').value.trim();
    if (!text) return msg('#importMsg', '請先把備份內容貼進框內。', true);
    importText(text);
  });
  $('#importFile').addEventListener('change', async event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    importText(await file.text());
  });

  function msg(sel, text, error = false) { const n = $(sel); n.textContent = text; n.classList.toggle('error', error); }
  const rows = (list, render) => list.length ? list.map(render).join('') : '<p class="sub">尚無紀錄。</p>';

  // 自動新增配息：依證交所近一年的每次配息（除息日、發放日、每單位金額），
  // 以除息日前一天的持有股數計算；發放日到了才新增，已有同代號同日期的紀錄就略過。
  function autoDividends() {
    if (data.prefs?.autoDiv === false) return;
    const now = today(), dismissed = new Set(data.dismissed || []), added = [];
    const codes = [...new Set(data.trades.map(t => t.code))];
    codes.forEach(code => {
      const payouts = marketRecords[code]?.payouts; if (!Array.isArray(payouts)) return;
      payouts.forEach(p => {
        const date = p.payDate || p.exDate; if (!date || !p.exDate || date > now || !(p.amount > 0)) return;
        // 每個持有人分開計算（補充保費也以每人每筆判斷）；舊的刪除紀錄（沒有人別）視為第 1 人。
        [...new Set(data.trades.filter(t => t.code === code).map(ownerOf))].forEach(owner => {
          const key = { code, date, owner };
          if (dismissed.has(dismissKey(key)) || (owner === 0 && dismissed.has(code + '|' + date))) return;
          if (data.dividends.some(x => x.code === code && x.date === date && ownerOf(x) === owner)) return;
          const shares = data.trades.filter(t => t.code === code && ownerOf(t) === owner && t.date < p.exDate).reduce((a, t) => a + (t.side === 'sell' ? -1 : 1) * num(t.shares), 0);
          if (shares <= 0) return;
          const amount = Math.round(shares * p.amount);
          data.dividends.push({ id: uid(), owner, date, code, amount, premium: autoPremium(amount), fee: wireFee, auto: true, exDate: p.exDate, perUnit: p.amount, shares });
          added.push((people().length > 1 ? ownerName(owner) + ' ' : '') + code + ' ' + date.slice(5).replace('-', '/'));
        });
      });
    });
    if (added.length) { save(); msg('#divMsg', '已自動新增 ' + added.length + ' 筆配息：' + added.join('、') + '。金額以除息前持股估算，已扣匯費 10 元，請對照存摺修改。'); }
  }
  // 給「分析」分頁的實際成績單：全部持有人合計。
  window.ledgerReport = () => {
    autoDividends();
    const s = loanStatus(), pos = positions('all'), year = today().slice(0, 4);
    const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
    const divs = data.dividends, divYear = divs.filter(x => x.date?.startsWith(year));
    return {
      hasTrades: data.trades.length > 0, loan: s, year,
      cost: sum(pos, p => p.cost), value: sum(pos, p => p.value), unrealized: sum(pos, p => p.unrealized), realized: sum(pos, p => p.realized),
      tradeFees: sum(data.trades, t => num(t.fee) + num(t.tax)),
      divNet: sum(divs, netOf), divPremium: sum(divs, x => num(x.premium)), divCount: divs.length,
      divYearNet: sum(divYear, netOf), divYearGross: sum(divYear, x => num(x.amount)),
      positions: pos.filter(p => p.shares > 0).map(p => ({ code: p.code, value: p.value, shares: p.shares })),
      firstTrade: [...data.trades].sort(byDate)[0]?.date || ''
    };
  };
  function renderLedger() {
    autoDividends();
    fillCodePicks();
    const s = loanStatus(), pos = positions(), year = today().slice(0, 4);
    const value = pos.reduce((a, p) => a + p.value, 0), unreal = pos.reduce((a, p) => a + p.unrealized, 0);
    $('#loanBrief').textContent = s
      ? num(data.loan.amount) + ' 萬・' + s.rate + '%・' + num(data.loan.years) + ' 年・' + data.loan.date.replace(/-/g, '/') + ' 撥款' + (data.rates.length ? '・利率變動 ' + data.rates.length + ' 筆' : '')
      : '尚未填寫';
    const divYear = data.dividends.filter(x => mine(x) && x.date?.startsWith(year)), divNet = divYear.reduce((a, x) => a + netOf(x), 0);
    $('#ledgerSummary').innerHTML =
      '<div class="metric good"><div class="label">剩餘本金</div><div class="value">' + (s ? money(s.balance) : '—') + '</div><div class="delta">' + (s ? '已繳 ' + s.paid + '／' + s.n + ' 期・利率 ' + s.rate + '%' : '尚未填寫貸款') + '</div></div>'
      + '<div class="metric"><div class="label">下期月付</div><div class="value">' + (s?.next ? money(s.next.pay) : '—') + '</div><div class="delta">' + (s?.next ? s.next.date + ' 扣款' : s ? '已繳清' : '—') + '</div></div>'
      + '<div class="metric"><div class="label">持股市值' + (viewOwner === 'all' ? '' : '・' + escapeHTML(ownerName(viewOwner))) + '</div><div class="value">' + money(value) + '</div><div class="delta">未實現 ' + signed(unreal) + '</div></div>'
      + '<div class="metric"><div class="label">' + year + ' 年配息（扣補充保費）</div><div class="value">' + money(divNet) + '</div><div class="delta">' + divYear.length + ' 筆・利息 ' + (s ? money(s.interestByYear[year] || 0) : '—') + '</div></div>';
    $('#rateList').innerHTML = rows([...data.rates].sort(byDate), r =>
      '<div class="ledger-row"><span>' + escapeHTML(r.date) + ' 起</span><strong>' + r.rate + '%</strong><button type="button" class="row-del" data-del="rates:' + r.id + '" aria-label="刪除">×</button></div>');
    $('#posTable').innerHTML = pos.filter(p => p.shares || p.realized || p.div).length
      ? '<tr><th>標的</th><th>持有</th><th>平均成本</th><th>市值</th><th>未實現</th><th>累計配息</th></tr>' + pos.filter(p => p.shares || p.realized || p.div).map(p =>
        '<tr><td>' + p.code + '<small>' + escapeHTML(nameOf(p.code)) + '</small></td><td>' + sharesText(p.shares) + (viewOwner === 'all' && people().length > 1 ? '<small>' + Object.entries(p.byOwner).filter(([, n]) => n > 0).map(([o, n]) => escapeHTML(ownerName(+o)) + ' ' + sharesText(n)).join('<br>') + '</small>' : '') + '</td><td>' + (p.shares ? (p.cost / p.shares).toFixed(2) : '—') + '</td><td>' + (p.price ? money(p.value) : '無收盤價') + '</td><td class="' + (p.unrealized >= 0 ? 'up' : 'down') + '">' + signed(p.unrealized) + (p.realized ? '<small>已實現 ' + signed(p.realized) + '</small>' : '') + '</td><td>' + money(p.div) + '</td></tr>').join('')
      : '<tr><td class="sub">新增買進紀錄後，這裡會自動顯示持股。</td></tr>';
    const tag = x => (people().length > 1 && viewOwner === 'all' ? '<span class="owner-tag">' + escapeHTML(ownerName(ownerOf(x))) + '</span>' : '');
    $('#tradeList').innerHTML = rows([...data.trades].filter(mine).sort(byDate).reverse(), t =>
      '<div class="ledger-row"><span>' + escapeHTML(t.date) + '</span>' + tag(t) + '<span class="' + (t.side === 'sell' ? 'down' : 'up') + '">' + (t.side === 'sell' ? '賣' : '買') + '</span><strong>' + escapeHTML(t.code) + '</strong><span>' + sharesText(num(t.shares)) + ' @' + num(t.price) + '</span><span>費 ' + num(t.fee) + (t.side === 'sell' ? '・稅 ' + num(t.tax) : '') + '</span><button type="button" class="row-del" data-del="trades:' + t.id + '" aria-label="刪除">×</button></div>');
    const restore = $('#restoreAuto'), dn = (data.dismissed || []).length;
    restore.hidden = !dn || data.prefs?.autoDiv === false; restore.textContent = '恢復已刪除的自動配息（' + dn + ' 筆）';
    $('#divList').innerHTML = rows([...data.dividends].filter(mine).sort(byDate).reverse(), x => x.id === editingDiv
      ? '<div class="ledger-row div-edit"><input type="date" name="date" value="' + escapeHTML(x.date) + '" aria-label="入帳日"><strong>' + escapeHTML(x.code) + '</strong>'
        + '<label>總額 <input type="number" inputmode="numeric" min="0" step="1" name="amount" value="' + num(x.amount) + '"></label>'
        + '<label>保費 <input type="number" inputmode="numeric" min="0" step="1" name="premium" value="' + num(x.premium) + '" placeholder="自動"></label>'
        + '<label>匯費 <input type="number" inputmode="numeric" min="0" step="1" name="fee" value="' + feeOf(x) + '" placeholder="10"></label>'
        + '<button type="button" class="allocation-preset" data-save="' + x.id + '">儲存</button><button type="button" class="link-btn" data-cancel>取消</button></div>'
      : '<div class="ledger-row"><span>' + escapeHTML(x.date) + '</span>' + tag(x) + '<strong>' + escapeHTML(x.code) + '</strong>'
        + (x.auto ? '<span class="auto-tag" title="除息日 ' + escapeHTML(x.exDate || '') + '・' + num(x.shares) + ' 股 × ' + num(x.perUnit) + ' 元">' + (x.edited ? '自動・已改' : '自動') + '</span>' : '')
        + '<span>' + money(num(x.amount)) + '</span><span>保費 ' + num(x.premium) + '</span><span>匯費 ' + feeOf(x) + '</span><span>入帳 ' + money(netOf(x)) + '</span>'
        + '<button type="button" class="link-btn row-edit" data-edit="' + x.id + '">編輯</button><button type="button" class="row-del" data-del="dividends:' + x.id + '" aria-label="刪除">×</button></div>');
  }

  ['#tradeAdd', '#divAdd'].forEach(sel => { $(sel).date.value = today(); });
  if (feeModes.some(([v]) => v === data.prefs?.feeMode)) $('#tradeAdd').feeMode.value = data.prefs.feeMode;
  showPage(pinned);
})();
