// 記帳追蹤分頁 + 設定分頁 + 分頁切換。
// 設定頁：家庭與報稅（欄位寫在 index.html）、持有人名單、貸款人／配偶（存在 cashflow-split-v2，經 window.splitRoles）、
// 交易預設值、貸款實際條件。資料仍存在原本的 key，備份與舊資料不受影響。
// Loaded after the main inline script, so it shares its top-level bindings:
// $, money, escapeHTML, codePattern, closingPrices, marketRecords, allStocks, visibleStocks, renderFlow.
(() => {
  // ---------- 分頁切換（可固定開啟頁） ----------
  const pageKey = 'cashflow-page-v1';
  const pages = ['calc', 'ledger', 'insight', 'split', 'settings'];
  let pinned = 'calc', current = 'calc';
  try { const v = localStorage.getItem(pageKey); if (pages.includes(v)) pinned = v; } catch {}

  function showPage(page) {
    current = page;
    pages.forEach(p => { $('#page-' + p).hidden = p !== page; });
    document.querySelectorAll('.tabs [data-page]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.page === page)));
    const pin = $('#pinPage'), on = pinned === page;
    pin.setAttribute('aria-pressed', String(on));
    // 圖示和文字分開，窄螢幕只顯示星號
    pin.innerHTML = '<span class="pin-ic">' + (on ? '★' : '☆') + '</span><span class="pin-tx">' + (on ? '開啟時顯示此頁' : '設為開啟頁') + '</span>';
    pin.title = on ? '開啟時顯示此頁（再按一下取消）' : '設為開啟頁：下次打開直接顯示這一頁';
    if (page === 'ledger') renderLedger();
    if (page === 'calc' && typeof calc === 'function') calc(); // 記帳的持股變了，卡片的補充保費判斷要跟著更新
    if (page === 'insight' && typeof renderInsight === 'function') renderInsight();
    if (page === 'split' && typeof window.renderSplit === 'function') window.renderSplit();
    if (page === 'settings') renderSettings();
    renderBrief();
  }
  // 各頁「修改設定」等按鈕：data-goto＝要切到的分頁。
  document.addEventListener('click', event => {
    const b = event.target.closest && event.target.closest('[data-goto]');
    if (!b || !pages.includes(b.dataset.goto)) return;
    showPage(b.dataset.goto);
    const target = b.dataset.scroll && document.querySelector(b.dataset.scroll);
    if (target) target.scrollIntoView({ block: 'start' }); else window.scrollTo({ top: 0 });
  });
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
  // 每一期的扣款日、月付金、利息（每月對帳、行事曆也用）。
  function loanSchedule() {
    const L = data.loan, amount = num(L.amount) * 10000, n = Math.round(num(L.years) * 12);
    if (!amount || !n || !/^\d{4}-\d{2}-\d{2}$/.test(L.date)) return null;
    const [y, m, d] = L.date.split('-').map(Number);
    const payDay = Math.min(31, Math.max(1, Math.round(num(L.payDay)) || d)), grace = Math.max(0, Math.round(num(L.grace)));
    const changes = data.rates.filter(r => r.date && Number.isFinite(+r.rate)).sort(byDate);
    const rateAt = date => { let r = num(L.rate); changes.forEach(c => { if (c.date <= date) r = +c.rate; }); return r; };
    const rows = []; let balance = amount;
    for (let k = 1; k <= n; k++) {
      const last = new Date(Date.UTC(y, m - 1 + k + 1, 0)).getUTCDate();
      const date = new Date(Date.UTC(y, m - 1 + k, Math.min(payDay, last))).toISOString().slice(0, 10);
      const rate = rateAt(date), r = rate / 100 / 12, interest = balance * r, left = n - k + 1;
      const pay = k <= grace ? interest : r ? balance * r / (1 - Math.pow(1 + r, -left)) : balance / left;
      rows.push({ k, date, pay, interest, rate });
      balance -= pay - interest;
    }
    return { amount, n, rows, rateAt };
  }
  function loanStatus() {
    const S = loanSchedule(); if (!S) return null;
    const now = today();
    let balance = S.amount, paid = 0, interestAll = 0, next = null;
    const interestByYear = {};
    for (const row of S.rows) {
      if (row.date > now) { next = { date: row.date, pay: row.pay, rate: row.rate, k: row.k }; break; }
      balance -= row.pay - row.interest; paid = row.k; interestAll += row.interest;
      interestByYear[row.date.slice(0, 4)] = (interestByYear[row.date.slice(0, 4)] || 0) + row.interest;
    }
    return { amount: S.amount, n: S.n, paid, balance: Math.max(0, balance), interestAll, interestByYear, next, rate: S.rateAt(now) };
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
  // 預設匯費（每筆配息匯入扣多少）：可在配息入帳設定，預設 10 元；同銀行免匯費可設 0。
  const wireFee = () => (Number.isFinite(+data.prefs?.wireFee) && +data.prefs.wireFee >= 0 ? +data.prefs.wireFee : 10);
  const feeOf = x => (x.fee != null ? num(x.fee) : x.auto ? wireFee() : 0);
  // 依日期逐筆檢查某人某檔的持股，任何時點變成負數就回傳那一筆（同一天先算買進再算賣出）。
  function negativeAt(trades, owner, code) {
    let bal = 0;
    const list = trades.filter(t => t.code === code && ownerOf(t) === owner).sort((a, b) => byDate(a, b) || (a.side === 'sell') - (b.side === 'sell'));
    for (const t of list) { bal += (t.side === 'sell' ? -1 : 1) * num(t.shares); if (bal < 0) return t; }
    return null;
  }
  const backupKey = 'cashflow-backup-at-v1';
  const markBackup = () => { try { localStorage.setItem(backupKey, new Date().toISOString()); } catch {} };
  const netOf = x => num(x.amount) - num(x.premium) - feeOf(x);
  const autoPremium = amount => (amount >= 20000 ? Math.round(Math.min(amount, 10000000) * 0.0211) : 0);

  // ---------- 畫面 ----------
  const el = $('#page-ledger');
  el.innerHTML = `
    <p class="backup-remind" id="backupRemind" hidden></p>
    <p class="set-brief" data-brief></p>
    <div class="people-bar"><span>持有人</span><div class="owner-chips" id="ownerChips" role="group" aria-label="篩選持有人"></div></div>
    <section class="summary" id="ledgerSummary"></section>
    <div class="ledger-grid">
      <article class="card"><div class="section-head"><div><h2>持股</h2><p class="sub" id="posNote">由下方買賣紀錄自動加總，市值用最新收盤價。</p></div></div>
        <div class="table-wrap"><table class="ledger-table" id="posTable"></table></div>
      </article>
      <div id="reportSlot" style="display:contents"></div>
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
        <div class="toolbar"><button type="button" class="link-btn" id="openBatch">批次輸入／匯入 CSV</button></div>
        <dialog class="backup-dialog batch-dialog" id="batchDialog"><h3>批次輸入買賣</h3>
          <p class="sub">一行一筆：<b>日期 買/賣 代號 股數 成交價</b>，後面可再加手續費、證交稅、持有人，用空白、逗號或 Tab 隔開，例如<br><code>2026-12-01 買 0056 1000 36.5</code><br>也可以直接選 CSV 檔：本工具匯出的 CSV（買賣與配息都會讀回）、或有「成交日期、股票代號、買賣別、成交股數、成交單價」欄位的券商檔案。手續費留空照設定頁的折數算，賣出的證交稅留空自動算；日期可用民國年。</p>
          <textarea id="batchArea" rows="7" spellcheck="false" autocomplete="off" placeholder="2026-12-01 買 0056 1000 36.5&#10;2026-12-05 買 00878 2000 22.1" aria-label="買賣紀錄"></textarea>
          <div class="toolbar"><label class="link-btn">選 CSV 檔<input type="file" id="batchFile" accept=".csv,text/csv,.txt" hidden></label><span class="sub batch-owner">沒寫持有人的算給 <select class="owner-pick" id="batchOwner" aria-label="預設持有人"></select></span></div>
          <div class="batch-preview" id="batchPreview"></div>
          <div class="toolbar"><button type="button" class="cta" id="doBatch" disabled>加入</button></div>
          <p class="sub ledger-msg" id="batchMsg" role="status" aria-live="polite"></p>
          <div class="toolbar"><span></span><button type="button" class="link-btn" data-close>關閉</button></div>
        </dialog>
        <div class="ledger-list" id="tradeList"></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>配息入帳</h2><p class="sub">有買進紀錄的 ETF，發放日一到會依除息前持股自動新增（標「自動」）；金額不對時按「編輯」修改，不要的按 × 刪除。補充保費留空時，單筆滿 2 萬以 2.11% 估算；匯費留空扣設定頁的預設匯費。按「再投入」可把這次配息帶到下方的股利再投入試算。</p></div></div>
        <form class="ledger-add div-add" id="divAdd">
          <input type="date" name="date" required aria-label="入帳日">
          <select name="owner" class="owner-pick" aria-label="持有人"></select>
          <select name="code" class="code-pick" aria-label="代號"></select>
          <input name="codeOther" class="code-other" maxlength="7" placeholder="輸入代號" autocapitalize="characters" aria-label="其他代號" hidden>
          <input type="number" inputmode="numeric" min="0" step="1" name="amount" required placeholder="配息總額" aria-label="配息總額">
          <input type="number" inputmode="numeric" min="0" step="1" name="premium" placeholder="補充保費" aria-label="補充保費">
          <input type="number" inputmode="numeric" min="0" step="1" name="fee" placeholder="匯費" aria-label="匯費">
          <button class="allocation-preset" type="submit">＋ 新增</button>
        </form>
        <div class="div-tools"><label class="auto-switch"><input type="checkbox" id="autoDivToggle"> 自動新增配息</label><button type="button" class="link-btn" id="restoreAuto" hidden></button></div>
        <p class="sub ledger-msg" id="divMsg" role="status" aria-live="polite"></p>
        <div class="ledger-list" id="divList"></div>
      </article>
      <article class="card" id="monthCard"><div class="section-head"><div><h2>每月對帳</h2><p class="sub" id="monthSub"></p></div></div>
        <div class="owner-chips" id="monthYears" role="group" aria-label="年度"></div>
        <div class="mbars" id="monthBars"></div>
        <div class="legend"><span><i class="mk act"></i>實際入帳</span><span><i class="mk exp"></i>預計</span><span><i class="mk pay"></i>房貸月付</span></div>
        <div class="table-wrap"><table class="ledger-table" id="monthTable"></table></div>
        <p class="sub" id="monthNote"></p>
        <h3 class="ledger-h3">加到手機行事曆</h3>
        <p class="sub">把未來 12 個月的除息日、發放日、房貸扣款日存成行事曆檔，手機會在前一天提醒。iPhone：下載後點檔案 →「加入全部」。Android：用電腦版 Google 日曆的「設定 → 匯入」。</p>
        <div class="toolbar"><button type="button" class="allocation-preset" id="exportICS">下載行事曆檔</button></div>
        <p class="sub ledger-msg" id="icsMsg" role="status" aria-live="polite"></p>
      </article>
      <div id="reinvestSlot" hidden></div>
      <article class="card"><div class="section-head"><div><h2>年度報稅彙總</h2><p class="sub">依配息入帳紀錄（入帳日）加總，5 月報稅時對照。實際股利所得、利息所得等分類以扣繳憑單或國稅局所得資料為準。</p></div></div>
        <div class="owner-chips" id="taxYears" role="group" aria-label="年度"></div>
        <div class="table-wrap"><table class="ledger-table" id="taxTable"></table></div>
        <p class="sub" id="taxNoteLedger"></p>
      </article>
      <article class="card" id="backupCard"><div class="section-head"><div><h2>備份</h2><p class="sub">資料只存在這個瀏覽器。手機和電腦不會同步，清除瀏覽器資料會消失；請定期按「匯出」複製到 LINE 保存，換裝置時再「匯入」貼上。</p></div></div>
        <div class="toolbar"><button type="button" class="allocation-preset" id="openExport">匯出</button><button type="button" class="allocation-preset" id="openImport">匯入</button><button type="button" class="link-btn" id="exportCSV" title="買賣與配息紀錄，可用 Excel 開啟">匯出 Excel（CSV）</button></div>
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

  // 股利再投入試算：卡片與程式在 index.html（試算頁載入時就綁好事件），這裡把整張卡片搬到「配息入帳」下面。
  { const card = document.querySelector('.card-reinvest'), slot = $('#reinvestSlot'); if (card && slot) slot.replaceWith(card); }
  const setEl = $('#settingsMore');
  setEl.innerHTML = `
    <article class="card"><div class="section-head"><div><h2>持有人</h2><p class="sub">股票平均分給名單上的人持有，人數就是名單的人數。補充保費以每人每筆是否滿 2 萬判斷；記帳的買賣、配息也記在各人名下。</p></div></div>
      <form class="people-edit" id="peopleEdit"></form>
      <p class="sub ledger-msg settings-msg" id="peopleMsg" role="status" aria-live="polite"></p>
      <div class="form-grid settings-form settings-roles" id="setRoles">
        <div class="field"><label for="setMe">貸款人 <span>股利付房貸</span></label><select id="setMe"></select></div>
        <div class="field"><label for="setSpouse">配偶 <span>贈與稅不算</span></label><select id="setSpouse"></select></div>
      </div>
    </article>
    <article class="card"><div class="section-head"><div><h2>交易預設值</h2><p class="sub">記帳新增買賣、配息時預先帶入，單筆仍可另外改。</p></div></div>
      <div class="form-grid settings-form">
        <div class="field"><label for="setFeeMode">手續費折數 <span>最低 20 元</span></label><select id="setFeeMode">${options(feeModes.filter(([v]) => v !== 'custom'))}</select></div>
        <div class="field"><label for="wireFeeInput">配息匯費 <span>元／筆</span></label><input type="number" inputmode="numeric" min="0" step="1" id="wireFeeInput"></div>
      </div>
      <p class="sub ledger-msg settings-msg" id="feeMsg" role="status" aria-live="polite"></p>
    </article>
    <article class="card"><div class="section-head"><div><h2>貸款實際條件</h2><p class="sub" id="loanBrief"></p></div></div>
      <p class="sub">撥款後依銀行資料填寫；利率調整時在下方新增一筆。試算頁切到「實際」時用這裡的條件。</p>
      <div class="form-grid ledger-form" id="loanForm">
        <div class="field"><label>撥款日</label><input type="date" name="date"></div>
        <div class="field"><label>撥款金額 <span>萬元</span></label><input type="number" inputmode="decimal" min="0" step="0.0001" name="amount"></div>
        <div class="field"><label>初始年利率 <span>%</span></label><input type="number" inputmode="decimal" min="0" step="0.001" name="rate"></div>
        <div class="field"><label>年限 <span>年</span></label><input type="number" inputmode="decimal" min="1" step="1" name="years"></div>
        <div class="field"><label>每月扣款日 <span>日</span></label><input type="number" inputmode="numeric" min="1" max="31" step="1" name="payDay" placeholder="同撥款日"></div>
        <div class="field"><label>寬限期 <span>月</span></label><input type="number" inputmode="numeric" min="0" step="1" name="grace" placeholder="0"></div>
      </div>
      <button type="button" class="allocation-preset" id="loanToCalc" title="把實際條件複製到試算頁的試算欄位，之後可以自行修改">帶入試算頁</button>
      <h3 class="ledger-h3">利率變動</h3>
      <form class="ledger-add" id="rateAdd"><input type="date" name="date" required aria-label="生效日"><input type="number" inputmode="decimal" min="0" step="0.001" name="rate" required placeholder="新利率 %" aria-label="新利率"><button class="allocation-preset" type="submit">＋ 新增</button></form>
      <div class="ledger-list" id="rateList"></div>
    </article>`;

  const loanForm = $('#loanForm');
  Object.entries(data.loan).forEach(([k, v]) => { const input = loanForm.querySelector('[name="' + k + '"]'); if (input) input.value = v ?? ''; });
  loanForm.addEventListener('input', event => { const t = event.target; if (t.name) { data.loan[t.name] = t.value; save(); renderLedger(); if (t.name === 'date') renderFlow(); } });
  // 帶入試算頁：把實際條件複製到試算欄位（切回「試算」模式，之後可以自行修改）。
  $('#loanToCalc').addEventListener('click', () => {
    const A = window.getActualLoan();
    if (!A) return alert('請先填寫撥款日、撥款金額與年限。');
    if (typeof window.setLoanMode === 'function') window.setLoanMode('trial');
    $('#principal').value = A.amount; $('#rate').value = A.rate; $('#years').value = A.years; $('#grace').value = A.graceYears;
    ['principal', 'rate', 'years', 'grace'].forEach(id => $('#' + id).dispatchEvent(new Event('input', { bubbles: true })));
    $('#graceField').hidden = !(A.graceYears > 0); $('#graceToggle').textContent = A.graceYears > 0 ? '隱藏寬限期' : '＋ 寬限期';
    showPage('calc');
  });
  // 試算頁「實際」模式讀這裡：本金（萬）、目前利率、年限、寬限期（年）。沒填完回傳 null。
  const loanBriefText = s => num(data.loan.amount) + ' 萬・' + s.rate + '%・' + num(data.loan.years) + ' 年・' + data.loan.date.replace(/-/g, '/') + ' 撥款';
  window.getActualLoan = () => {
    const s = loanStatus(); if (!s) return null;
    const g = Math.max(0, Math.round(num(data.loan.grace)));
    return { amount: num(data.loan.amount), rate: s.rate, years: num(data.loan.years), graceYears: g ? +(g / 12).toFixed(4) : 0, brief: loanBriefText(s) };
  };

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
    $('.batch-owner').hidden = names.length < 2;
    $('#ownerChips').innerHTML = names.length < 2 ? '<span class="sub">只有 1 人</span>' : ['all', ...names.map((_, i) => i)].map(o =>
      '<button type="button" data-owner="' + o + '" aria-pressed="' + (o === viewOwner) + '">' + (o === 'all' ? '全部' : escapeHTML(names[o])) + '</button>').join('');
    syncTradeForm();
  }
  $('#ownerChips').addEventListener('click', event => {
    const b = event.target.closest('[data-owner]'); if (!b) return;
    viewOwner = b.dataset.owner === 'all' ? 'all' : +b.dataset.owner; renderLedger();
  });
  // 持有人名單（設定頁）：每人一格分開填；已有紀錄的人不能刪（紀錄是用第幾人記的）。
  const usedOwners = () => Math.max(-1, ...data.trades.map(ownerOf), ...data.dividends.map(ownerOf)) + 1;
  function drawPeopleEdit(names) {
    const used = usedOwners();
    $('#peopleEdit').innerHTML = '<div class="people-rows">' + names.map((n, i) =>
      '<label class="people-row"><span>第 ' + (i + 1) + ' 人</span><input name="p" maxlength="20" value="' + escapeHTML(n) + '" placeholder="名字">'
      + (names.length > 1 && i >= used && i === names.length - 1 ? '<button type="button" class="link-btn" data-del>刪除</button>' : '') + '</label>').join('') + '</div>'
      + '<div class="people-actions">' + (names.length < 10 ? '<button type="button" class="link-btn" data-add>＋ 新增一人</button>' : '')
      + '<button type="submit" class="pill-btn">儲存</button><button type="button" class="link-btn" data-cancel>還原</button></div>'
      + (used > 1 ? '<p class="sub">前 ' + used + ' 人已有買賣或配息紀錄，不能刪除，只能改名字。</p>' : '');
  }
  const editNames = () => [...$('#peopleEdit').querySelectorAll('input[name="p"]')].map(x => x.value);
  $('#peopleEdit').addEventListener('click', event => {
    if (event.target.closest('[data-add]')) { const n = editNames(); drawPeopleEdit([...n, '']); $('#peopleEdit').querySelectorAll('input[name="p"]')[n.length].focus(); }
    else if (event.target.closest('[data-del]')) drawPeopleEdit(editNames().slice(0, -1));
    else if (event.target.closest('[data-cancel]')) { drawPeopleEdit(people()); msg('#peopleMsg', ''); }
  });
  $('#peopleEdit').addEventListener('submit', event => {
    event.preventDefault();
    const names = editNames().map((x, i) => x.trim() || '持有人 ' + (i + 1)).slice(0, 10);
    if (names.length < usedOwners()) return;
    data.prefs = { ...(data.prefs || {}), people: names }; save();
    // 試算頁的人數跟著名單；舊的 cashflow-holders-v1 一起更新，保持一致。
    holders = names.length; try { localStorage.setItem('cashflow-holders-v1', String(holders)); } catch {}
    if (viewOwner !== 'all' && viewOwner >= names.length) viewOwner = 'all';
    drawPeopleEdit(names); renderRoles();
    msg('#peopleMsg', '已儲存，持有人 ' + names.length + ' 位。');
    renderLedger(); if (typeof calc === 'function') calc(); renderBrief();
  });
  // 貸款人、配偶：存在分攤頁的設定（cashflow-split-v2）。
  function renderRoles() {
    const names = people(), r = window.splitRoles ? window.splitRoles.get() : { me: 0, spouse: -1 };
    $('#setMe').innerHTML = names.map((n, i) => '<option value="' + i + '"' + (i === r.me ? ' selected' : '') + '>' + escapeHTML(n) + '</option>').join('');
    $('#setSpouse').innerHTML = '<option value="-1">無</option>' + names.map((n, i) => i === r.me ? '' : '<option value="' + i + '"' + (i === r.spouse ? ' selected' : '') + '>' + escapeHTML(n) + '</option>').join('');
    $('#setRoles').style.display = names.length < 2 ? 'none' : '';
  }
  ['#setMe', '#setSpouse'].forEach(sel => $(sel).addEventListener('change', () => {
    if (!window.splitRoles) return;
    window.splitRoles.set(+$('#setMe').value, +$('#setSpouse').value);
    renderRoles(); renderBrief(); if (typeof calc === 'function') calc();
  }));
  // 交易預設值：手續費折數（記帳新增買賣時預先選好）。
  $('#setFeeMode').value = feeModes.some(([v]) => v !== 'custom' && v === data.prefs?.feeMode) ? data.prefs.feeMode : '1';
  $('#setFeeMode').addEventListener('change', event => {
    data.prefs = { ...(data.prefs || {}), feeMode: event.target.value }; save();
    $('#tradeAdd').feeMode.value = event.target.value; syncTradeForm();
    msg('#feeMsg', '手續費預設改為「' + event.target.selectedOptions[0].textContent + '」，之後新增買賣時預先帶入。');
  });
  function renderSettings() { drawPeopleEdit(people()); renderRoles(); msg('#peopleMsg', ''); }
  // 各頁上方的一行設定摘要；還沒設定過持有人名單時改成提醒。
  function renderBrief() {
    const named = Array.isArray(data.prefs?.people) && data.prefs.people.length > 0, names = people();
    const r = window.splitRoles ? window.splitRoles.get() : { me: 0 }, eld = Math.max(0, Math.round(num($('#elders').value)));
    const html = named
      ? '<span>報稅 ' + escapeHTML($('#family').value) + ' 人' + (eld ? '（70 歲以上 ' + eld + '）' : '') + '・持有人 ' + names.length + ' 位：' + names.map(n => escapeHTML(n)).join('、')
        + (names.length > 1 ? '・貸款人 ' + escapeHTML(names[r.me] || names[0]) : '') + '</span><button type="button" class="link-btn" data-goto="settings">修改設定</button>'
      : '<span>尚未設定家庭與持有人，請先到設定頁填寫，人數、補充保費與所得稅才會正確。</span><button type="button" class="link-btn" data-goto="settings">前往設定</button>';
    document.querySelectorAll('[data-brief]').forEach(p => { p.innerHTML = html; p.classList.toggle('need', !named); });
  }
  window.renderSettingsBrief = renderBrief;
  ['#family', '#elders'].forEach(sel => $(sel).addEventListener('input', renderBrief));
  $('#tradeAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = pickedCode(v);
    const shares = Math.floor(num(v.lots)) * 1000 + Math.min(999, Math.floor(num(v.odd))), price = num(v.price);
    if (!codePattern.test(code)) return msg('#tradeMsg', '代號格式不正確，例如 0056。', true);
    if (!shares || !price) return msg('#tradeMsg', '請填張數或股數，以及成交價。', true);
    const owner = Math.max(0, Math.floor(num(v.owner)));
    const { fee, tax } = tradeCosts(v), trade = { id: uid(), owner, date: v.date, side: v.side, code, shares, price, fee, tax };
    if (v.side === 'sell' && negativeAt([...data.trades, trade], owner, code)) {
      const held = data.trades.filter(t => t.code === code && ownerOf(t) === owner && t.date <= v.date).reduce((a, t) => a + (t.side === 'sell' ? -1 : 1) * num(t.shares), 0);
      return msg('#tradeMsg', ownerName(owner) + ' 的 ' + code + ' 在 ' + v.date + ' 只持有 ' + sharesText(Math.max(0, held)) + '（或之後的賣出會不夠），不能賣出這麼多。', true);
    }
    data.trades.push(trade);
    save(); const f = event.target; ['lots', 'odd', 'price', 'feeAmt', 'taxAmt'].forEach(n => { f[n].value = ''; });
    msg('#tradeMsg', '已新增 ' + (people().length > 1 ? ownerName(owner) + ' ' : '') + (v.side === 'sell' ? '賣出 ' : '買進 ') + code + ' ' + sharesText(shares) + '。'); renderLedger();
  });
  $('#divAdd').addEventListener('submit', event => {
    event.preventDefault(); const v = formValues(event.target), code = pickedCode(v), amount = num(v.amount);
    if (!codePattern.test(code)) return msg('#divMsg', '代號格式不正確，例如 0056。', true);
    if (!amount) return msg('#divMsg', '請填配息總額。', true);
    data.dividends.push({ id: uid(), owner: Math.max(0, Math.floor(num(v.owner))), date: v.date, code, amount, premium: v.premium === '' ? autoPremium(amount) : num(v.premium), fee: v.fee === '' ? wireFee() : num(v.fee) });
    save(); event.target.amount.value = ''; event.target.premium.value = '';
    msg('#divMsg', '已新增 ' + code + ' 配息 ' + money(amount) + '。'); renderLedger();
  });
  // 配息紀錄：編輯（日期、總額、補充保費）、自動新增開關、恢復已刪除的自動紀錄。
  let editingDiv = null, editingTrade = null, editingRate = null;
  const defaultTaxYear = () => { const t = today(); return String(+t.slice(0, 4) - (+t.slice(5, 7) <= 6 ? 1 : 0)); }; // 上半年看去年（5 月要報）
  let taxYear = defaultTaxYear();
  // 離全年上限：每人每檔全年上限股數來自試算頁（近一年配最多那一期，每一期都不滿 2 萬）。
  function capText(p) {
    const cap = typeof capMap === 'object' && capMap ? capMap[p.code]?.yearCap : null;
    if (!cap) return '—';
    const one = n => { const r = cap - n; return r >= 0 ? '<span class="up">可加買 ' + sharesText(r) + '</span>' : '<span class="down">超過 ' + sharesText(-r) + '</span>'; };
    if (viewOwner !== 'all' || people().length < 2) return one(p.shares);
    return Object.entries(p.byOwner).filter(([, n]) => n > 0).map(([o, n]) => escapeHTML(ownerName(+o)) + ' ' + one(n)).join('<br>');
  }
  $('#wireFeeInput').value = wireFee();
  $('#wireFeeInput').addEventListener('change', event => {
    const v = Math.round(num(event.target.value)); if (v < 0) return;
    data.prefs = { ...(data.prefs || {}), wireFee: v }; save();
    msg('#feeMsg', '預設匯費改為 ' + v + ' 元，之後新增的配息會套用；已存在的紀錄要改請到記帳頁按「編輯」。'); renderLedger();
  });
  $('#taxYears').addEventListener('click', event => { const b = event.target.closest('[data-taxyear]'); if (b) { taxYear = b.dataset.taxyear; renderLedger(); } });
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
  const onRowClick = event => {
    const edit = event.target.closest('[data-edit]');
    if (edit) { editingDiv = edit.dataset.edit; renderLedger(); el.querySelector('.div-edit input')?.focus(); return; }
    if (event.target.closest('[data-cancel]')) { editingDiv = editingTrade = editingRate = null; renderLedger(); return; }
    if (event.target.closest('[data-backup]')) { $('#openExport').click(); return; }
    const tedit = event.target.closest('[data-tedit]'), redit = event.target.closest('[data-redit]');
    if (tedit || redit) { editingTrade = tedit?.dataset.tedit || null; editingRate = redit?.dataset.redit || null; renderLedger(); return; }
    const rsave = event.target.closest('[data-rsave]');
    if (rsave) {
      const row = rsave.closest('.div-edit'), r = data.rates.find(x => x.id === rsave.dataset.rsave); if (!r) return;
      const date = row.querySelector('[name="date"]').value, rate = row.querySelector('[name="rate"]').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || rate === '' || !(+rate >= 0)) return alert('請填生效日與利率。');
      Object.assign(r, { date, rate: +rate }); editingRate = null; save(); renderLedger(); return;
    }
    const tsave = event.target.closest('[data-tsave]');
    if (tsave) {
      const row = tsave.closest('.div-edit'), t = data.trades.find(x => x.id === tsave.dataset.tsave); if (!t) return;
      const val = n => row.querySelector('[name="' + n + '"]')?.value;
      const next = { ...t, date: val('date'), side: val('side') === 'sell' ? 'sell' : 'buy', shares: Math.floor(num(val('shares'))), price: num(val('price')), fee: num(val('fee')), tax: num(val('tax')) };
      if (val('owner') != null) next.owner = Math.max(0, Math.floor(num(val('owner'))));
      if (next.side === 'buy') next.tax = 0;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(next.date) || !next.shares || !next.price) return msg('#tradeMsg', '請填日期、股數與成交價。', true);
      const trial = data.trades.map(x => (x.id === t.id ? next : x));
      const bad = negativeAt(trial, ownerOf(next), next.code) || negativeAt(trial, ownerOf(t), t.code);
      if (bad) return msg('#tradeMsg', '這樣改之後，' + ownerName(ownerOf(bad)) + ' 的 ' + bad.code + ' 在 ' + bad.date + ' 賣出時持股不夠，請確認日期與股數。', true);
      Object.assign(t, next); editingTrade = null; save(); msg('#tradeMsg', '已更新 ' + t.code + ' ' + t.date + ' 的' + (t.side === 'sell' ? '賣出' : '買進') + '紀錄。'); renderLedger(); return;
    }
    const rein = event.target.closest('[data-reinvest]');
    if (rein) {
      const x = data.dividends.find(d => d.id === rein.dataset.reinvest); if (!x) return;
      // 同一天、同一檔，每個人自己的實領配息，分別填進股利再投入各人的區塊（貸款人的區塊不顯示）
      const byOwner = {};
      data.dividends.filter(d => d.code === x.code && d.date === x.date).forEach(d => { const o = ownerOf(d); byOwner[o] = (byOwner[o] || 0) + netOf(d); });
      if (typeof window.setReinvestAmounts !== 'function') return;
      window.setReinvestAmounts(byOwner);
      const fold = $('#reinvestFold'); if (fold) fold.open = true;
      setTimeout(() => document.querySelector('.card-reinvest')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      return;
    }
    const saveBtn = event.target.closest('[data-save]');
    if (saveBtn) {
      const row = saveBtn.closest('.div-edit'), x = data.dividends.find(d => d.id === saveBtn.dataset.save); if (!x) return;
      const date = row.querySelector('[name="date"]').value, amount = num(row.querySelector('[name="amount"]').value), premiumText = row.querySelector('[name="premium"]').value, feeText = row.querySelector('[name="fee"]').value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !amount) return msg('#divMsg', '請填日期與配息總額。', true);
      // 改過的自動紀錄不再被自動覆蓋；改日期時也記住原本那筆，避免又自動補一筆。
      if (x.auto && date !== x.date) data.dismissed = [...(data.dismissed || []), dismissKey(x)];
      Object.assign(x, { date, amount, premium: premiumText === '' ? autoPremium(amount) : num(premiumText), fee: feeText === '' ? wireFee() : num(feeText), edited: x.auto ? true : x.edited });
      editingDiv = null; save(); msg('#divMsg', '已更新 ' + x.code + ' ' + date + ' 的配息。'); renderLedger(); return;
    }
    const b = event.target.closest('[data-del]'); if (!b) return;
    const [list, id] = b.dataset.del.split(':');
    const gone = data[list].find(x => x.id === id);
    if (list === 'trades' && gone) { const bad = negativeAt(data.trades.filter(x => x.id !== id), ownerOf(gone), gone.code); if (bad) return msg('#tradeMsg', '刪掉這筆後，' + ownerName(ownerOf(bad)) + ' 在 ' + bad.date + ' 賣出 ' + bad.code + ' 時持股不夠；請先刪除或修改那筆賣出。', true); }
    // 刪掉自動新增的配息後記住它，之後不會再自動補回來。
    if (!confirm('確定刪除這筆紀錄？')) return;
    if (gone?.auto) data.dismissed = [...(data.dismissed || []), dismissKey(gone)];
    data[list] = data[list].filter(x => x.id !== id); save(); renderLedger();
  };
  el.addEventListener('click', onRowClick);
  setEl.addEventListener('click', onRowClick);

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
    button.textContent = '已複製 ✓ 可以貼到 LINE 了'; markBackup(); renderLedger();
  });
  $('#saveExport').addEventListener('click', () => {
    const blob = new Blob([exportText], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cashflow-backup-' + today().replace(/-/g, '') + '.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    markBackup(); renderLedger();
  });
  // 匯出 Excel：買賣與配息放在同一個 CSV（加 BOM，Excel 才不會亂碼）。
  $('#exportCSV').addEventListener('click', () => {
    const q = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const lines = [['類型', '日期', '持有人', '代號', '名稱', '買賣', '股數', '成交價', '手續費', '證交稅', '配息總額', '補充保費', '匯費', '入帳金額', '備註']];
    [...data.trades].sort(byDate).forEach(t => lines.push(['買賣', t.date, ownerName(ownerOf(t)), t.code, nameOf(t.code), t.side === 'sell' ? '賣出' : '買進', num(t.shares), num(t.price), num(t.fee), num(t.tax), '', '', '', '', '']));
    [...data.dividends].sort(byDate).forEach(x => lines.push(['配息', x.date, ownerName(ownerOf(x)), x.code, nameOf(x.code), '', x.shares || '', '', '', '', num(x.amount), num(x.premium), feeOf(x), netOf(x), x.auto ? (x.edited ? '自動・已改' : '自動') : '']));
    const blob = new Blob(['\ufeff' + lines.map(l => l.map(q).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'cashflow-紀錄-' + today().replace(/-/g, '') + '.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  // ---------- 批次輸入／CSV 匯入（解析在 trade-import.js） ----------
  // 貼上或選檔後先預覽：列出可加入幾筆、略過幾筆重複、哪幾行看不懂；按「加入」才寫進記帳。
  let batch = null;
  function previewBatch() {
    const text = $('#batchArea').value, button = $('#doBatch'), out = $('#batchPreview');
    batch = null; button.disabled = true; button.textContent = '加入'; msg('#batchMsg', '');
    if (!text.trim()) { out.innerHTML = ''; return; }
    const I = window.CashflowImport, { rows, errors } = I.parseTrades(text, { people: people() });
    const def = Math.min(people().length - 1, Math.max(0, Math.floor(num($('#batchOwner').value))));
    const feeMode = feeModes.some(([v]) => v !== 'custom' && v === data.prefs?.feeMode) ? data.prefs.feeMode : '1';
    const tradeKeys = new Set(data.trades.map(t => I.tradeKey({ ...t, owner: ownerOf(t) })));
    const divKeys = new Set(data.dividends.map(x => I.dividendKey({ ...x, owner: ownerOf(x) })));
    const trades = [], dividends = []; let dup = 0;
    rows.forEach(r => {
      const owner = r.owner ?? def;
      if (r.kind === 'dividend') {
        const x = { id: uid(), owner, date: r.date, code: r.code, amount: r.amount, premium: r.premium ?? autoPremium(r.amount), fee: r.wire ?? wireFee() };
        const k = I.dividendKey(x); if (divKeys.has(k)) { dup++; return; }
        divKeys.add(k); dividends.push(x); return;
      }
      const gross = r.shares * r.price;
      const t = { id: uid(), owner, date: r.date, side: r.side, code: r.code, shares: r.shares, price: r.price,
        fee: r.fee ?? autoFee(gross, feeMode), tax: r.tax ?? (r.side === 'sell' ? autoTax(r.code, gross) : 0) };
      const k = I.tradeKey(t); if (tradeKeys.has(k)) { dup++; return; }
      tradeKeys.add(k); trades.push(t);
    });
    // 加進去之後任何人任何一檔在某天變成負持股，就整批不加，列出是哪一筆。
    const all = [...data.trades, ...trades], short = [];
    [...new Set(trades.map(t => t.owner + '|' + t.code))].forEach(key => {
      const [o, code] = key.split('|'), bad = negativeAt(all, +o, code);
      if (bad) short.push(ownerName(+o) + ' ' + code + ' 在 ' + bad.date + ' 賣出時持股不夠');
    });
    const sideText = t => (t.side === 'sell' ? '賣出' : '買進');
    const multi = people().length > 1;
    let html = '<p class="sub"><b>可加入：買賣 ' + trades.length + ' 筆' + (dividends.length ? '、配息 ' + dividends.length + ' 筆' : '') + '</b>'
      + (dup ? '・略過已存在的 ' + dup + ' 筆' : '') + (errors.length ? '・<span class="down">看不懂 ' + errors.length + ' 行</span>' : '') + '</p>';
    if (errors.length) html += '<ul class="batch-errors">' + errors.slice(0, 8).map(e => '<li>第 ' + e.line + ' 行：' + escapeHTML(e.reason) + '<br><code>' + escapeHTML(e.text.slice(0, 60)) + '</code></li>').join('') + (errors.length > 8 ? '<li>…還有 ' + (errors.length - 8) + ' 行</li>' : '') + '</ul>';
    if (short.length) html += '<ul class="batch-errors">' + short.map(t => '<li>' + escapeHTML(t) + '，請補上之前的買進</li>').join('') + '</ul>';
    if (trades.length) html += '<div class="table-wrap"><table class="ledger-table"><tr><th>日期</th>' + (multi ? '<th>持有人</th>' : '') + '<th>買賣</th><th>代號</th><th>股數</th><th>成交價</th><th>手續費</th><th>證交稅</th></tr>'
      + [...trades].sort(byDate).slice(0, 30).map(t => '<tr><td>' + t.date + '</td>' + (multi ? '<td>' + escapeHTML(ownerName(t.owner)) + '</td>' : '') + '<td>' + sideText(t) + '</td><td>' + t.code + '</td><td>' + t.shares.toLocaleString('zh-TW') + '</td><td>' + t.price + '</td><td>' + money(t.fee) + '</td><td>' + money(t.tax) + '</td></tr>').join('')
      + '</table></div>' + (trades.length > 30 ? '<p class="sub">只列前 30 筆。</p>' : '');
    out.innerHTML = html;
    if ((trades.length || dividends.length) && !short.length) {
      batch = { trades, dividends };
      button.disabled = false; button.textContent = '加入 ' + (trades.length + dividends.length) + ' 筆' + (errors.length ? '（看不懂的行不加）' : '');
    }
  }
  $('#openBatch').addEventListener('click', () => { $('#batchArea').value = ''; previewBatch(); openDialog($('#batchDialog')); });
  $('#batchArea').addEventListener('input', previewBatch);
  $('#batchOwner').addEventListener('change', previewBatch);
  // 台灣券商的 CSV 常是 Big5：用 UTF-8 讀出亂碼時改用 Big5。
  $('#batchFile').addEventListener('change', async event => {
    const file = event.target.files[0]; event.target.value = ''; if (!file) return;
    const bytes = await file.arrayBuffer();
    let text = new TextDecoder('utf-8').decode(bytes);
    if (text.includes('\ufffd')) { try { text = new TextDecoder('big5').decode(bytes); } catch {} }
    $('#batchArea').value = text; previewBatch();
  });
  $('#doBatch').addEventListener('click', () => {
    if (!batch) return;
    const { trades, dividends } = batch;
    data.trades.push(...trades); data.dividends.push(...dividends); save(); batch = null;
    $('#batchArea').value = ''; previewBatch();
    msg('#batchMsg', '已加入買賣 ' + trades.length + ' 筆' + (dividends.length ? '、配息 ' + dividends.length + ' 筆' : '') + '。');
    msg('#tradeMsg', '批次加入買賣 ' + trades.length + ' 筆' + (dividends.length ? '、配息 ' + dividends.length + ' 筆' : '') + '。');
    renderLedger();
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
          data.dividends.push({ id: uid(), owner, date, code, amount, premium: autoPremium(amount), fee: wireFee(), auto: true, exDate: p.exDate, perUnit: p.amount, shares });
          added.push((people().length > 1 ? ownerName(owner) + ' ' : '') + code + ' ' + date.slice(5).replace('-', '/'));
        });
      });
    });
    if (added.length) { save(); msg('#divMsg', '已自動新增 ' + added.length + ' 筆配息：' + added.join('、') + '。金額以除息前持股估算，已扣匯費 ' + wireFee() + ' 元，請對照存摺修改。'); }
  }
  // 給實際成績單（記帳頁）與持股集中度（分析頁）：owner 省略時為全部持有人合計。
  window.ledgerReport = (owner = 'all') => {
    autoDividends();
    const s = loanStatus(), pos = positions(owner), year = today().slice(0, 4);
    const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
    const own = x => owner === 'all' || ownerOf(x) === owner;
    const trades = data.trades.filter(own), divs = data.dividends.filter(own), divYear = divs.filter(x => x.date?.startsWith(year));
    return {
      hasTrades: trades.length > 0, loan: s, year,
      cost: sum(pos, p => p.cost), value: sum(pos, p => p.value), unrealized: sum(pos, p => p.unrealized), realized: sum(pos, p => p.realized),
      tradeFees: sum(trades, t => num(t.fee) + num(t.tax)),
      divNet: sum(divs, netOf), divPremium: sum(divs, x => num(x.premium)), divCount: divs.length,
      divYearNet: sum(divYear, netOf), divYearGross: sum(divYear, x => num(x.amount)),
      positions: pos.filter(p => p.shares > 0).map(p => ({ code: p.code, value: p.value, shares: p.shares })),
      firstTrade: [...trades].sort(byDate)[0]?.date || ''
    };
  };
  window.ledgerView = () => ({ owner: viewOwner, name: viewOwner === 'all' ? '' : ownerName(viewOwner) });
  // ---------- 每月對帳與行事曆 ----------
  // 要算預計配息的標的與每人股數：有買進紀錄時依實際持股，沒有時依試算頁的配置（每人平分）。回傳 [{code, stock, price, per:[[持有人, 股數]]}]
  function holdingsPlan() {
    const c = window.lastCalc, hasTrades = data.trades.length > 0, P = Math.max(1, holders);
    const codes = hasTrades ? [...new Set(data.trades.map(t => t.code))] : (c?.stocks || []).filter(x => x.weight > 0).map(x => x.code);
    const pos = hasTrades ? positions('all') : [];
    return codes.map(code => {
      const stock = allStocks().find(x => x.code === code), price = priceOf(code);
      if (!stock || !price) return null;
      let per;
      if (hasTrades) per = Object.entries(pos.find(x => x.code === code)?.byOwner || {}).filter(([, n]) => n > 0).map(([o, n]) => [+o, n]);
      else { const w = c.stocks.find(x => x.code === code)?.weight || 0, sh = CashflowCore.buyShares(c.invest * w / P, price); per = Array.from({ length: P }, (_, o) => [o, sh]); }
      return per.length ? { code, stock, price, per } : null;
    }).filter(Boolean);
  }
  // 試算頁的未來 12 個月每單位配息（跟著殖利率依據），不能算時回傳空陣列。
  const unitPayouts = h => { try { return typeof upcomingPayouts === 'function' ? upcomingPayouts(h.stock, 1, h.price).filter(x => x.gross > 0) : []; } catch { return []; } };
  let monthYear = today().slice(0, 4);
  function renderMonth() {
    const owner = viewOwner, now = today(), thisYear = now.slice(0, 4);
    const years = [...new Set([thisYear, ...data.dividends.map(x => x.date?.slice(0, 4)).filter(y => /^\d{4}$/.test(y || ''))])].sort();
    if (!years.includes(monthYear)) monthYear = thisYear;
    $('#monthYears').innerHTML = years.length > 1 ? years.map(y => '<button type="button" data-monthyear="' + y + '" aria-pressed="' + (y === monthYear) + '">' + y + ' 年</button>').join('') : '';
    const act = Array(12).fill(0), exp = Array(12).fill(0), pay = Array(12).fill(0);
    data.dividends.filter(x => mine(x) && x.date?.startsWith(monthYear)).forEach(x => { act[+x.date.slice(5, 7) - 1] += netOf(x); });
    holdingsPlan().forEach(h => {
      const per = owner === 'all' ? h.per : h.per.filter(([o]) => o === owner);
      unitPayouts(h).forEach(x => { const m = x.date ? +x.date.slice(5, 7) : x.month; per.forEach(([, n]) => { const g = n * x.gross; exp[m - 1] += g - CashflowCore.premiumOf(g, 1); }); });
    });
    let borrower = null; try { borrower = window.splitRoles?.get()?.me ?? null; } catch {}
    const countLoan = owner === 'all' || owner === borrower, S = loanSchedule();
    if (S && countLoan) S.rows.filter(r => r.date.startsWith(monthYear)).forEach(r => { pay[+r.date.slice(5, 7) - 1] += r.pay; });
    const future = m => monthYear > thisYear || (monthYear === thisYear && m > +now.slice(5, 7));
    const top = Math.max(1, ...act, ...exp, ...pay), h = v => Math.min(100, v / top * 100);
    $('#monthBars').innerHTML = act.map((a, i) => '<div class="mcol" title="' + (i + 1) + ' 月　實際 ' + (future(i + 1) ? '—' : money(a)) + '／預計 ' + money(exp[i]) + (pay[i] ? '／房貸 ' + money(pay[i]) : '') + '"><div class="mtrack">'
      + '<span class="mb act" style="height:' + (future(i + 1) ? 0 : h(a)) + '%"></span><span class="mb exp" style="height:' + h(exp[i]) + '%"></span>'
      + (pay[i] ? '<i class="mpay" style="bottom:' + h(pay[i]) + '%"></i>' : '') + '</div><small>' + (i + 1) + '</small></div>').join('');
    const cell = (v, f) => (f ? '<span class="sub">—</span>' : money(v));
    const gap = (a, p, f) => (f || !p ? '<span class="sub">—</span>' : '<span class="' + (a >= p ? 'up' : 'down') + '">' + signed(a - p) + '</span>');
    const sum = a => a.reduce((x, y) => x + y, 0), pastAct = act.filter((_, i) => !future(i + 1)), pastPay = pay.filter((_, i) => !future(i + 1));
    $('#monthTable').innerHTML = '<tr><th>月份</th><th>實際入帳</th><th>預計</th><th>房貸</th><th>實際－房貸</th></tr>'
      + act.map((a, i) => '<tr><td>' + (i + 1) + ' 月</td><td>' + cell(a, future(i + 1)) + '</td><td>' + money(exp[i]) + '</td><td>' + (pay[i] ? money(pay[i]) : '<span class="sub">—</span>') + '</td><td>' + gap(a, pay[i], future(i + 1)) + '</td></tr>').join('')
      + '<tr class="total"><td><strong>合計</strong></td><td><strong>' + money(sum(pastAct)) + '</strong></td><td><strong>' + money(sum(exp)) + '</strong></td><td><strong>' + money(sum(pay)) + '</strong></td><td>' + (sum(pastPay) ? gap(sum(pastAct), sum(pastPay), false) : '<span class="sub">—</span>') + '</td></tr>';
    $('#monthSub').textContent = (owner === 'all' ? '全部持有人合計' : ownerName(owner)) + '・' + monthYear + ' 年。綠色是實際入帳，淺綠是預計，橘色虛線是房貸月付金。';
    $('#monthNote').textContent = '實際＝配息入帳紀錄（依入帳日，已扣補充保費與匯費）。預計＝' + (data.trades.length ? '目前實際持股' : '試算頁的配置（每人平分）') + ' × 試算頁的每單位配息，按月份對照，已扣補充保費、未扣匯費。'
      + (countLoan ? (S ? '' : '房貸：設定頁還沒填貸款實際條件。') : '房貸不在這個人名下，不列。') + '合計的實際與差額只算到這個月。';
  }
  window.renderLedgerMonth = renderMonth; // 試算頁重算後更新「預計」
  $('#monthYears').addEventListener('click', event => { const b = event.target.closest('[data-monthyear]'); if (b) { monthYear = b.dataset.monthyear; renderMonth(); } });
  // 行事曆檔（.ics）：未來 12 個月的除息日（前一天提醒）、發放日、房貸扣款日（前一天提醒）。
  function icsFile() {
    const now = today(), limit = (+now.slice(0, 4) + 1) + now.slice(4);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
    const esc = t => String(t).replace(/\\/g, '\\\\').replace(/;/g, '\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
    const d8 = d => d.replace(/-/g, ''), nextDay = d => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
    const enc = new TextEncoder(), fold = line => { const out = []; let cur = '', bytes = 0; for (const ch of line) { const b = enc.encode(ch).length; if (bytes + b > 73) { out.push(cur); cur = ' ' + ch; bytes = 1 + b; } else { cur += ch; bytes += b; } } out.push(cur); return out; };
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//cashflow//invest//ZH-TW', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:投資配息', 'X-WR-TIMEZONE:Asia/Taipei'];
    let count = 0;
    const ev = (uid, date, summary, desc, remind) => {
      count++;
      lines.push('BEGIN:VEVENT', 'UID:' + uid + '@cashflow-invest', 'DTSTAMP:' + stamp, 'DTSTART;VALUE=DATE:' + d8(date), 'DTEND;VALUE=DATE:' + d8(nextDay(date)), 'SUMMARY:' + esc(summary));
      if (desc) lines.push('DESCRIPTION:' + esc(desc));
      if (remind) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + esc(summary), 'TRIGGER:-PT15H', 'END:VALARM'); // 前一天早上 9 點
      lines.push('END:VEVENT');
    };
    holdingsPlan().forEach(h => {
      const shares = h.per.reduce((a, [, n]) => a + n, 0), name = h.stock.name || '';
      unitPayouts(h).filter(x => x.date && x.date > now && x.date <= limit).forEach(x => {
        const tag = x.announced ? '' : '（推估）';
        if (x.exDate && x.exDate > now) ev('ex-' + h.code + '-' + x.exDate, x.exDate, h.code + ' 除息' + tag, h.code + ' ' + name + '。要在除息日前一個交易日（含）之前買進才領得到；有人落在虧損區時，要在除息前處理。', true);
        ev('pay-' + h.code + '-' + x.date, x.date, h.code + ' 配息發放' + tag + ' 約 ' + money(shares * x.gross), h.code + ' ' + name + '，全部持有人合計、扣補充保費前' + (x.announced ? '（已公告）' : '（推估，日期照去年同期）') + '。', false);
      });
    });
    const S = loanSchedule();
    if (S) S.rows.filter(r => r.date > now && r.date <= limit).forEach(r => ev('loan-' + r.date, r.date, '房貸扣款 ' + money(r.pay), '第 ' + r.k + ' 期，利率 ' + r.rate + '%。請確認扣款帳戶餘額足夠。', true));
    lines.push('END:VCALENDAR');
    return { text: lines.flatMap(fold).join('\r\n') + '\r\n', count };
  }
  $('#exportICS').addEventListener('click', () => {
    const { text, count } = icsFile();
    if (!count) return msg('#icsMsg', '未來 12 個月沒有可加入的日期：請先在試算頁配置標的或新增買進紀錄、在設定頁填貸款。', true);
    const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '投資-配息行事曆.ics';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    msg('#icsMsg', '已下載 ' + count + ' 個日期。日期或金額變了（例如公告後）再下載一次即可更新。');
  });
  let lastLoanSig = '';
  function renderLedger() {
    autoDividends();
    fillCodePicks();
    const s = loanStatus(), pos = positions(), year = today().slice(0, 4);
    const value = pos.reduce((a, p) => a + p.value, 0), unreal = pos.reduce((a, p) => a + p.unrealized, 0);
    $('#loanBrief').textContent = s ? loanBriefText(s) + (data.rates.length ? '・利率變動 ' + data.rates.length + ' 筆' : '') : '尚未填寫';
    // 貸款實際條件或利率變動改了：試算頁在「實際」模式時跟著重算。
    const loanSig = JSON.stringify([data.loan, data.rates]);
    if (typeof window.renderReportCard === 'function') window.renderReportCard();
    if (loanSig !== lastLoanSig) { lastLoanSig = loanSig; if (typeof window.applyLoanMode === 'function') window.applyLoanMode(); }
    const divYear = data.dividends.filter(x => mine(x) && x.date?.startsWith(year)), divNet = divYear.reduce((a, x) => a + netOf(x), 0);
    $('#ledgerSummary').innerHTML =
      '<div class="metric good"><div class="label">剩餘本金</div><div class="value">' + (s ? money(s.balance) : '—') + '</div><div class="delta">' + (s ? '已繳 ' + s.paid + '／' + s.n + ' 期・利率 ' + s.rate + '%' : '尚未填寫貸款（在設定頁填寫）') + '</div></div>'
      + '<div class="metric"><div class="label">下期月付</div><div class="value">' + (s?.next ? money(s.next.pay) : '—') + '</div><div class="delta">' + (s?.next ? s.next.date + ' 扣款' : s ? '已繳清' : '—') + '</div></div>'
      + '<div class="metric"><div class="label">持股市值' + (viewOwner === 'all' ? '' : '・' + escapeHTML(ownerName(viewOwner))) + '</div><div class="value">' + money(value) + '</div><div class="delta">未實現 ' + signed(unreal) + '</div></div>'
      + '<div class="metric"><div class="label">' + year + ' 年配息（扣補充保費）</div><div class="value">' + money(divNet) + '</div><div class="delta">' + divYear.length + ' 筆・利息 ' + (s ? money(s.interestByYear[year] || 0) : '—') + '</div></div>';
    $('#rateList').innerHTML = rows([...data.rates].sort(byDate), r => r.id === editingRate
      ? '<div class="ledger-row div-edit"><input type="date" name="date" value="' + escapeHTML(r.date) + '" aria-label="生效日"><label>利率 <input type="number" inputmode="decimal" min="0" step="0.001" name="rate" value="' + num(r.rate) + '"> %</label>'
        + '<button type="button" class="allocation-preset" data-rsave="' + r.id + '">儲存</button><button type="button" class="link-btn" data-cancel>取消</button></div>'
      : '<div class="ledger-row"><span>' + escapeHTML(r.date) + ' 起</span><strong>' + r.rate + '%</strong><button type="button" class="link-btn row-edit" data-redit="' + r.id + '">編輯</button><button type="button" class="row-del" data-del="rates:' + r.id + '" aria-label="刪除">×</button></div>');
    $('#posTable').innerHTML = pos.filter(p => p.shares || p.realized || p.div).length
      ? '<tr><th>標的</th><th>持有</th><th>離全年上限</th><th>平均成本</th><th>市值</th><th>未實現</th><th>累計配息</th></tr>' + pos.filter(p => p.shares || p.realized || p.div).map(p =>
        '<tr><td>' + p.code + '<small>' + escapeHTML(nameOf(p.code)) + '</small></td><td>' + sharesText(p.shares) + (viewOwner === 'all' && people().length > 1 ? '<small>' + Object.entries(p.byOwner).filter(([, n]) => n > 0).map(([o, n]) => escapeHTML(ownerName(+o)) + ' ' + sharesText(n)).join('<br>') + '</small>' : '') + '</td><td>' + capText(p) + '</td><td>' + (p.shares ? (p.cost / p.shares).toFixed(2) : '—') + '</td><td>' + (p.price ? money(p.value) : '無收盤價') + '</td><td class="' + (p.unrealized >= 0 ? 'up' : 'down') + '">' + signed(p.unrealized) + (p.realized ? '<small>已實現 ' + signed(p.realized) + '</small>' : '') + '</td><td>' + money(p.div) + '</td></tr>').join('')
      : '<tr><td class="sub">新增買進紀錄後，這裡會自動顯示持股。</td></tr>';
    // 年度報稅彙總：依入帳年份，每位持有人的股利總額、補充保費與 8.5% 可抵減稅額（每一申報戶上限 8 萬）。
    const years = [...new Set(data.dividends.map(x => (x.date || '').slice(0, 4)).filter(y => /^\d{4}$/.test(y)))].sort().reverse();
    if (!years.includes(taxYear)) taxYear = years.includes(defaultTaxYear()) ? defaultTaxYear() : years[0] || defaultTaxYear();
    $('#taxYears').innerHTML = years.length > 1 ? years.map(y => '<button type="button" data-taxyear="' + y + '" aria-pressed="' + (y === taxYear) + '">' + y + ' 年</button>').join('') : '';
    const inYear = data.dividends.filter(x => x.date?.startsWith(taxYear));
    const byOwner = people().map((n, i) => { const l = inYear.filter(x => ownerOf(x) === i); return { n, count: l.length, gross: l.reduce((a, x) => a + num(x.amount), 0), premium: l.reduce((a, x) => a + num(x.premium), 0) }; }).filter(r => r.count);
    const tg = byOwner.reduce((a, r) => a + r.gross, 0), tp = byOwner.reduce((a, r) => a + r.premium, 0);
    $('#taxTable').innerHTML = byOwner.length
      ? '<tr><th>持有人</th><th>筆數</th><th>配息總額</th><th>補充保費</th><th>8.5% 可抵減</th></tr>' + byOwner.map(r => '<tr><td>' + escapeHTML(r.n) + '</td><td>' + r.count + '</td><td>' + money(r.gross) + '</td><td>' + money(r.premium) + '</td><td>' + money(r.gross * 0.085) + '</td></tr>').join('')
        + (byOwner.length > 1 ? '<tr><td><strong>合計</strong></td><td>' + inYear.length + '</td><td><strong>' + money(tg) + '</strong></td><td>' + money(tp) + '</td><td>' + money(Math.min(tg * 0.085, 80000)) + (tg * 0.085 > 80000 ? '<small>已到上限 8 萬</small>' : '') + '</td></tr>' : '')
      : '<tr><td class="sub">' + taxYear + ' 年還沒有配息紀錄。</td></tr>';
    renderMonth();
    $('#taxNoteLedger').textContent = byOwner.length ? taxYear + ' 年的所得在 ' + (+taxYear + 1) + ' 年 5 月申報。8.5% 可抵減稅額每一申報戶合計上限 8 萬（夫妻同一戶時合併計算）；選擇合併或分開計稅以報稅軟體試算為準。' : '';
    // 備份提醒：有紀錄卻從沒備份、或超過 30 天沒備份時標紅。
    const hasData = data.trades.length || data.dividends.length || loanStatus();
    let lastBackup = null; try { lastBackup = localStorage.getItem(backupKey); } catch {}
    const days = lastBackup ? Math.floor((Date.now() - Date.parse(lastBackup)) / 864e5) : null, br = $('#backupRemind');
    br.hidden = !hasData;
    br.classList.toggle('late', days === null || days > 30);
    br.innerHTML = days === null ? '⚠ 記帳資料只存在這個瀏覽器，還沒備份過。<button type="button" class="link-btn" data-backup>現在備份</button>'
      : (days > 30 ? '⚠ ' : '✓ ') + '上次備份是 ' + (days ? days + ' 天前' : '今天') + '（' + lastBackup.slice(0, 10) + '）。' + (days > 30 ? '<button type="button" class="link-btn" data-backup>現在備份</button>' : '');
    const tag = x => (people().length > 1 && viewOwner === 'all' ? '<span class="owner-tag">' + escapeHTML(ownerName(ownerOf(x))) + '</span>' : '');
    $('#tradeList').innerHTML = rows([...data.trades].filter(mine).sort(byDate).reverse(), t => t.id === editingTrade
      ? '<div class="ledger-row div-edit"><input type="date" name="date" value="' + escapeHTML(t.date) + '" aria-label="日期">'
        + (people().length > 1 ? '<select name="owner" aria-label="持有人">' + people().map((n, i) => '<option value="' + i + '"' + (i === ownerOf(t) ? ' selected' : '') + '>' + escapeHTML(n) + '</option>').join('') + '</select>' : '')
        + '<select name="side" aria-label="買或賣"><option value="buy"' + (t.side !== 'sell' ? ' selected' : '') + '>買</option><option value="sell"' + (t.side === 'sell' ? ' selected' : '') + '>賣</option></select><strong>' + escapeHTML(t.code) + '</strong>'
        + '<label>股數 <input type="number" inputmode="numeric" min="1" step="1" name="shares" value="' + num(t.shares) + '"></label>'
        + '<label>價 <input type="number" inputmode="decimal" min="0" step="0.01" name="price" value="' + num(t.price) + '"></label>'
        + '<label>費 <input type="number" inputmode="numeric" min="0" step="1" name="fee" value="' + num(t.fee) + '"></label>'
        + '<label>稅 <input type="number" inputmode="numeric" min="0" step="1" name="tax" value="' + num(t.tax) + '"></label>'
        + '<button type="button" class="allocation-preset" data-tsave="' + t.id + '">儲存</button><button type="button" class="link-btn" data-cancel>取消</button></div>'
      : '<div class="ledger-row"><span>' + escapeHTML(t.date) + '</span>' + tag(t) + '<span class="' + (t.side === 'sell' ? 'down' : 'up') + '">' + (t.side === 'sell' ? '賣' : '買') + '</span><strong>' + escapeHTML(t.code) + '</strong><span>' + sharesText(num(t.shares)) + ' @' + num(t.price) + '</span><span>費 ' + num(t.fee) + (t.side === 'sell' ? '・稅 ' + num(t.tax) : '') + '</span><button type="button" class="link-btn row-edit" data-tedit="' + t.id + '">編輯</button><button type="button" class="row-del" data-del="trades:' + t.id + '" aria-label="刪除">×</button></div>');
    const restore = $('#restoreAuto'), dn = (data.dismissed || []).length;
    restore.hidden = !dn || data.prefs?.autoDiv === false; restore.textContent = '恢復已刪除的自動配息（' + dn + ' 筆）';
    $('#divList').innerHTML = rows([...data.dividends].filter(mine).sort(byDate).reverse(), x => x.id === editingDiv
      ? '<div class="ledger-row div-edit"><input type="date" name="date" value="' + escapeHTML(x.date) + '" aria-label="入帳日"><strong>' + escapeHTML(x.code) + '</strong>'
        + '<label>總額 <input type="number" inputmode="numeric" min="0" step="1" name="amount" value="' + num(x.amount) + '"></label>'
        + '<label>保費 <input type="number" inputmode="numeric" min="0" step="1" name="premium" value="' + num(x.premium) + '" placeholder="自動"></label>'
        + '<label>匯費 <input type="number" inputmode="numeric" min="0" step="1" name="fee" value="' + feeOf(x) + '" placeholder="' + wireFee() + '"></label>'
        + '<button type="button" class="allocation-preset" data-save="' + x.id + '">儲存</button><button type="button" class="link-btn" data-cancel>取消</button></div>'
      : '<div class="ledger-row"><span>' + escapeHTML(x.date) + '</span>' + tag(x) + '<strong>' + escapeHTML(x.code) + '</strong>'
        + (x.auto ? '<span class="auto-tag" title="除息日 ' + escapeHTML(x.exDate || '') + '・' + num(x.shares) + ' 股 × ' + num(x.perUnit) + ' 元">' + (x.edited ? '自動・已改' : '自動') + '</span>' : '')
        + '<span>' + money(num(x.amount)) + '</span><span>保費 ' + num(x.premium) + '</span><span>匯費 ' + feeOf(x) + '</span><span>入帳 ' + money(netOf(x)) + '</span>'
        + '<button type="button" class="link-btn" data-reinvest="' + x.id + '" title="把這次 ' + escapeHTML(x.code) + ' 配息（同一天每人的入帳金額）帶到下方的股利再投入試算（每人填進自己的區塊）">再投入</button><button type="button" class="link-btn row-edit" data-edit="' + x.id + '">編輯</button><button type="button" class="row-del" data-del="dividends:' + x.id + '" aria-label="刪除">×</button></div>');
  }

  window.renderLedger = renderLedger;
  ['#tradeAdd', '#divAdd'].forEach(sel => { $(sel).date.value = today(); });
  if (feeModes.some(([v]) => v === data.prefs?.feeMode)) $('#tradeAdd').feeMode.value = data.prefs.feeMode;
  renderLedger(); // 也會套用試算頁的試算／實際模式
  // 備份卡搬到設定頁最下面（事件已在上面綁好，搬節點不影響）。
  { const bk = $('#backupCard'); if (bk) setEl.appendChild(bk); }
  // 網址帶 #split 等分頁名稱時直接開那一頁（舊的分攤頁會轉到 index.html#split）。
  const fromHash = location.hash.slice(1);
  showPage(pages.includes(fromHash) ? fromHash : pinned);
})();
