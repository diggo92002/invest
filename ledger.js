// 記帳追蹤分頁 + 分頁切換。
// Loaded after the main inline script, so it shares its top-level bindings:
// $, money, escapeHTML, codePattern, closingPrices, marketRecords, holdings, saveHoldings,
// hidden, savePortfolio, allStocks, setMode.
(() => {
  // ---------- 分頁切換（可固定開啟頁） ----------
  const pageKey = 'cashflow-page-v1';
  const pages = ['calc', 'ledger'];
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
  function positions() {
    const map = {};
    [...data.trades].sort(byDate).forEach(t => {
      const p = map[t.code] ||= { code: t.code, shares: 0, cost: 0, realized: 0 };
      const qty = num(t.shares), gross = qty * num(t.price);
      if (t.side === 'sell') {
        const q = Math.min(qty, p.shares), avg = p.shares ? p.cost / p.shares : 0;
        p.realized += q * num(t.price) - num(t.fee) - num(t.tax) - avg * q;
        p.cost -= avg * q; p.shares -= q;
      } else { p.shares += qty; p.cost += gross + num(t.fee); }
    });
    return Object.values(map).map(p => {
      const price = priceOf(p.code), value = p.shares * price;
      const div = data.dividends.filter(x => x.code === p.code).reduce((a, x) => a + num(x.amount) - num(x.premium), 0);
      return { ...p, price, value, unrealized: price ? value - p.cost : 0, div };
    }).sort((a, b) => a.code.localeCompare(b.code));
  }
  const autoFee = gross => (gross > 0 ? Math.max(20, Math.floor(gross * 0.001425)) : 0);
  const autoTax = (code, gross) => Math.floor(gross * (/^00/.test(code) ? 0.001 : 0.003));
  const autoPremium = amount => (amount >= 20000 ? Math.round(Math.min(amount, 10000000) * 0.0211) : 0);

  // ---------- 畫面 ----------
  const el = $('#page-ledger');
  el.innerHTML = `
    <section class="summary" id="ledgerSummary"></section>
    <div class="ledger-grid">
      <article class="card"><div class="section-head"><div><h2>貸款實際條件</h2><p class="sub">撥款後依銀行資料填寫；利率調整時在下方新增一筆。</p></div></div>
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
      </article>
      <article class="card"><div class="section-head"><div><h2>持股</h2><p class="sub" id="posNote">由下方買賣紀錄自動加總，市值用最新收盤價。</p></div></div>
        <div class="table-wrap"><table class="ledger-table" id="posTable"></table></div>
        <button type="button" class="allocation-preset" id="posToCalc">套用到試算頁的「目前持有」</button>
      </article>
      <article class="card"><div class="section-head"><div><h2>買賣紀錄</h2><p class="sub">手續費、證交稅留空會自動估算（手續費 0.1425%、最低 20 元；ETF 證交稅 0.1%、個股 0.3%）。</p></div></div>
        <form class="ledger-add trade-add" id="tradeAdd">
          <input type="date" name="date" required aria-label="日期">
          <select name="side" aria-label="買或賣"><option value="buy">買進</option><option value="sell">賣出</option></select>
          <input name="code" required maxlength="7" placeholder="代號" autocapitalize="characters" aria-label="代號">
          <input type="number" inputmode="numeric" min="0" step="1" name="lots" placeholder="張" aria-label="張數">
          <input type="number" inputmode="numeric" min="0" max="999" step="1" name="odd" placeholder="股" aria-label="零股股數">
          <input type="number" inputmode="decimal" min="0" step="0.01" name="price" required placeholder="成交價" aria-label="成交價">
          <input type="number" inputmode="numeric" min="0" step="1" name="fee" placeholder="手續費" aria-label="手續費">
          <input type="number" inputmode="numeric" min="0" step="1" name="tax" placeholder="證交稅" aria-label="證交稅">
          <button class="allocation-preset" type="submit">＋ 新增</button>
        </form>
        <p class="sub ledger-msg" id="tradeMsg" role="status" aria-live="polite"></p>
        <div class="ledger-list" id="tradeList"></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>配息入帳</h2><p class="sub">填配息總額；補充保費留空時，單筆滿 2 萬自動以 2.11% 估算。</p></div></div>
        <form class="ledger-add div-add" id="divAdd">
          <input type="date" name="date" required aria-label="入帳日">
          <input name="code" required maxlength="7" placeholder="代號" autocapitalize="characters" aria-label="代號">
          <input type="number" inputmode="numeric" min="0" step="1" name="amount" required placeholder="配息總額" aria-label="配息總額">
          <input type="number" inputmode="numeric" min="0" step="1" name="premium" placeholder="補充保費" aria-label="補充保費">
          <button class="allocation-preset" type="submit">＋ 新增</button>
        </form>
        <p class="sub ledger-msg" id="divMsg" role="status" aria-live="polite"></p>
        <div class="ledger-list" id="divList"></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>備份</h2><p class="sub">資料只存在這個瀏覽器。手機和電腦不會同步，清除瀏覽器資料會消失；請定期匯出備份，換裝置時再匯入。</p></div></div>
        <div class="toolbar"><button type="button" class="allocation-preset" id="exportData">匯出備份檔</button><label class="allocation-preset ghost import-btn">匯入備份檔<input type="file" id="importData" accept="application/json,.json" hidden></label></div>
        <details class="backup-text" id="backupText"><summary>用文字複製／貼上</summary>
          <p class="sub">打開時會放入目前的備份文字，可全選複製後貼到記事本、LINE 或另一台裝置；要還原時，把備份文字貼進框內再按「匯入框內文字」。</p>
          <textarea id="backupArea" rows="6" spellcheck="false" autocomplete="off" aria-label="備份文字"></textarea>
          <div class="toolbar"><button type="button" class="allocation-preset" id="copyBackup">複製</button><button type="button" class="allocation-preset ghost" id="refreshBackup">重新產生</button><button type="button" class="allocation-preset" id="pasteImport">匯入框內文字</button></div>
        </details>
        <p class="sub ledger-msg" id="backupMsg" role="status" aria-live="polite"></p>
      </article>
    </div>`;

  const loanForm = $('#loanForm');
  Object.entries(data.loan).forEach(([k, v]) => { const input = loanForm.querySelector('[name="' + k + '"]'); if (input) input.value = v ?? ''; });
  loanForm.addEventListener('input', event => { const t = event.target; if (t.name) { data.loan[t.name] = t.value; save(); renderLedger(); } });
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
  $('#tradeAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = v.code.trim().toUpperCase();
    const shares = Math.floor(num(v.lots)) * 1000 + Math.min(999, Math.floor(num(v.odd))), price = num(v.price);
    if (!codePattern.test(code)) return msg('#tradeMsg', '代號格式不正確，例如 0056。', true);
    if (!shares || !price) return msg('#tradeMsg', '請填張數或股數，以及成交價。', true);
    if (v.side === 'sell') { const held = positions().find(p => p.code === code)?.shares || 0; if (shares > held) return msg('#tradeMsg', code + ' 目前只持有 ' + sharesText(held) + '，不能賣出更多。', true); }
    const gross = shares * price;
    data.trades.push({ id: uid(), date: v.date, side: v.side, code, shares, price,
      fee: v.fee === '' ? autoFee(gross) : num(v.fee), tax: v.side === 'sell' ? (v.tax === '' ? autoTax(code, gross) : num(v.tax)) : 0 });
    save(); const date = v.date; event.target.reset(); event.target.date.value = date;
    msg('#tradeMsg', '已新增 ' + (v.side === 'sell' ? '賣出 ' : '買進 ') + code + ' ' + sharesText(shares) + '。'); renderLedger();
  });
  $('#divAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = v.code.trim().toUpperCase(), amount = num(v.amount);
    if (!codePattern.test(code)) return msg('#divMsg', '代號格式不正確，例如 0056。', true);
    if (!amount) return msg('#divMsg', '請填配息總額。', true);
    data.dividends.push({ id: uid(), date: v.date, code, amount, premium: v.premium === '' ? autoPremium(amount) : num(v.premium) });
    save(); const date = v.date; event.target.reset(); event.target.date.value = date;
    msg('#divMsg', '已新增 ' + code + ' 配息 ' + money(amount) + '。'); renderLedger();
  });
  el.addEventListener('click', event => {
    const b = event.target.closest('[data-del]'); if (!b) return;
    const [list, id] = b.dataset.del.split(':');
    if (!confirm('確定刪除這筆紀錄？')) return;
    data[list] = data[list].filter(x => x.id !== id); save(); renderLedger();
  });
  $('#posToCalc').addEventListener('click', () => {
    const list = positions(), known = new Set(allStocks().map(s => s.code)), missing = [];
    Object.keys(holdings).forEach(code => { holdings[code] = 0; });
    list.forEach(p => { if (!known.has(p.code)) { if (p.shares) missing.push(p.code); return; } holdings[p.code] = p.shares; if (p.shares) hidden.delete(p.code); });
    saveHoldings(); savePortfolio(); setMode('hold'); showPage('calc');
    if (missing.length) alert('以下代號不在試算頁的標的清單，請先在試算頁新增：' + missing.join('、'));
  });

  // 備份：匯出／匯入所有 cashflow- 開頭的資料。
  function backupJSON() {
    const dump = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k.startsWith('cashflow-')) dump[k] = localStorage.getItem(k); }
    return { dump, text: JSON.stringify({ app: 'cashflow', exportedAt: new Date().toISOString(), data: dump }, null, 1) };
  }
  function importText(text) {
    try {
      const parsed = JSON.parse(text);
      const entries = Object.entries(parsed?.data || {}).filter(([k, v]) => k.startsWith('cashflow-') && typeof v === 'string');
      if (parsed?.app !== 'cashflow' || !entries.length) throw new Error('不是這個工具的備份');
      if (!confirm('匯入會覆蓋這個瀏覽器目前的資料（' + entries.length + ' 項），確定嗎？')) return;
      entries.forEach(([k, v]) => localStorage.setItem(k, v));
      location.reload();
    } catch (error) { msg('#backupMsg', '匯入失敗：' + (error instanceof SyntaxError ? '內容不完整或格式不對' : error.message) + '。', true); }
  }
  const fillBackup = () => { const { dump, text } = backupJSON(); $('#backupArea').value = text; msg('#backupMsg', '已產生備份文字（' + Object.keys(dump).length + ' 項）。'); };
  $('#backupText').addEventListener('toggle', event => { if (event.target.open) fillBackup(); });
  $('#refreshBackup').addEventListener('click', fillBackup);
  $('#copyBackup').addEventListener('click', async () => {
    const area = $('#backupArea'); if (!area.value) fillBackup();
    try { await navigator.clipboard.writeText(area.value); }
    catch { area.select(); document.execCommand('copy'); }
    msg('#backupMsg', '已複製備份文字，可貼到記事本或另一台裝置。');
  });
  $('#pasteImport').addEventListener('click', () => {
    const text = $('#backupArea').value.trim();
    if (!text) return msg('#backupMsg', '請先把備份文字貼進框內。', true);
    importText(text);
  });
  $('#exportData').addEventListener('click', () => {
    const { dump, text } = backupJSON();
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cashflow-backup-' + today().replace(/-/g, '') + '.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    msg('#backupMsg', '已匯出 ' + Object.keys(dump).length + ' 項資料。');
  });
  $('#importData').addEventListener('change', async event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    importText(await file.text());
  });

  function msg(sel, text, error = false) { const n = $(sel); n.textContent = text; n.classList.toggle('error', error); }
  const rows = (list, render) => list.length ? list.map(render).join('') : '<p class="sub">尚無紀錄。</p>';

  function renderLedger() {
    const s = loanStatus(), pos = positions(), year = today().slice(0, 4);
    const value = pos.reduce((a, p) => a + p.value, 0), unreal = pos.reduce((a, p) => a + p.unrealized, 0);
    const divYear = data.dividends.filter(x => x.date?.startsWith(year)), divNet = divYear.reduce((a, x) => a + num(x.amount) - num(x.premium), 0);
    $('#ledgerSummary').innerHTML =
      '<div class="metric good"><div class="label">剩餘本金</div><div class="value">' + (s ? money(s.balance) : '—') + '</div><div class="delta">' + (s ? '已繳 ' + s.paid + '／' + s.n + ' 期・利率 ' + s.rate + '%' : '尚未填寫貸款') + '</div></div>'
      + '<div class="metric"><div class="label">下期月付</div><div class="value">' + (s?.next ? money(s.next.pay) : '—') + '</div><div class="delta">' + (s?.next ? s.next.date + ' 扣款' : s ? '已繳清' : '—') + '</div></div>'
      + '<div class="metric"><div class="label">持股市值</div><div class="value">' + money(value) + '</div><div class="delta">未實現 ' + signed(unreal) + '</div></div>'
      + '<div class="metric"><div class="label">' + year + ' 年配息（扣補充保費）</div><div class="value">' + money(divNet) + '</div><div class="delta">' + divYear.length + ' 筆・利息 ' + (s ? money(s.interestByYear[year] || 0) : '—') + '</div></div>';
    $('#rateList').innerHTML = rows([...data.rates].sort(byDate), r =>
      '<div class="ledger-row"><span>' + escapeHTML(r.date) + ' 起</span><strong>' + r.rate + '%</strong><button type="button" class="row-del" data-del="rates:' + r.id + '" aria-label="刪除">×</button></div>');
    $('#posTable').innerHTML = pos.filter(p => p.shares || p.realized || p.div).length
      ? '<tr><th>標的</th><th>持有</th><th>平均成本</th><th>市值</th><th>未實現</th><th>累計配息</th></tr>' + pos.filter(p => p.shares || p.realized || p.div).map(p =>
        '<tr><td>' + p.code + '<small>' + escapeHTML(nameOf(p.code)) + '</small></td><td>' + sharesText(p.shares) + '</td><td>' + (p.shares ? (p.cost / p.shares).toFixed(2) : '—') + '</td><td>' + (p.price ? money(p.value) : '無收盤價') + '</td><td class="' + (p.unrealized >= 0 ? 'up' : 'down') + '">' + signed(p.unrealized) + (p.realized ? '<small>已實現 ' + signed(p.realized) + '</small>' : '') + '</td><td>' + money(p.div) + '</td></tr>').join('')
      : '<tr><td class="sub">新增買進紀錄後，這裡會自動顯示持股。</td></tr>';
    $('#tradeList').innerHTML = rows([...data.trades].sort(byDate).reverse(), t =>
      '<div class="ledger-row"><span>' + escapeHTML(t.date) + '</span><span class="' + (t.side === 'sell' ? 'down' : 'up') + '">' + (t.side === 'sell' ? '賣' : '買') + '</span><strong>' + escapeHTML(t.code) + '</strong><span>' + sharesText(num(t.shares)) + ' @' + num(t.price) + '</span><span>費 ' + num(t.fee) + (t.side === 'sell' ? '・稅 ' + num(t.tax) : '') + '</span><button type="button" class="row-del" data-del="trades:' + t.id + '" aria-label="刪除">×</button></div>');
    $('#divList').innerHTML = rows([...data.dividends].sort(byDate).reverse(), x =>
      '<div class="ledger-row"><span>' + escapeHTML(x.date) + '</span><strong>' + escapeHTML(x.code) + '</strong><span>' + money(num(x.amount)) + '</span><span>保費 ' + num(x.premium) + '</span><span>入帳 ' + money(num(x.amount) - num(x.premium)) + '</span><button type="button" class="row-del" data-del="dividends:' + x.id + '" aria-label="刪除">×</button></div>');
  }

  ['#tradeAdd', '#divAdd'].forEach(sel => { $(sel).date.value = today(); });
  showPage(pinned);
})();
