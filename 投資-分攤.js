// 「分攤」分頁：貸款在一人名下、持股分給多人。
// 資料串接：試算頁 window.lastCalc（投入金額、月付金、各檔配置比例、收盤價、未來 12 個月每股配息）、
// 記帳頁（持有人名字、實際持股），所得稅用主程式的 dividendTax（試算頁的家庭所得）。
// 讀取主程式的 $, money, escapeHTML, holders, dividendTax, ledgerHoldings, allStocks, CashflowCore。
// 載入順序：在 ledger.js 之前（ledger.js 啟動時可能直接切到這個分頁）。
(() => {
  const key = 'cashflow-split-v2';
  const GIFT_FREE = 2440000; // 贈與稅免稅額：每位贈與人每年 244 萬
  const read = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
  const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
  const signed = v => (v >= 0 ? '+' : '−') + money(Math.abs(v));
  const minus = v => '−' + money(Math.abs(v));
  const wan = v => (Math.round(v / 1000) / 10).toLocaleString('zh-TW') + ' 萬';
  const esc = s => escapeHTML(String(s));

  const peopleList = () => {
    const p = read('cashflow-ledger-v1')?.prefs?.people;
    return Array.isArray(p) && p.length ? p.map(String) : Array.from({ length: Math.max(1, holders || 1) }, (_, i) => '持有人 ' + (i + 1));
  };

  // 設定：第一次開啟時，從舊的兩個分攤頁（cashflow-splitwc-v1、cashflow-split-v1）搬過來。
  function load() {
    const v2 = read(key);
    if (v2 && typeof v2 === 'object') return v2;
    const wc = read('cashflow-splitwc-v1') || {}, v1 = read('cashflow-split-v1') || {};
    const spouse = Number.isInteger(wc.spouse) ? wc.spouse : Array.isArray(v1.roles) ? v1.roles.indexOf('spouse') : -1;
    return { mode: 'div', basis: 'plan', me: Number.isInteger(wc.me) ? wc.me : Number.isInteger(v1.me) ? v1.me : 0, spouse,
      each: num(wc.each) || num(v1.kid) || 0, custom: {}, payDay: v1.payDay ?? null, lead: Number.isFinite(v1.lead) ? v1.lead : 3 };
  }
  const st = load();
  const save = () => { try { localStorage.setItem(key, JSON.stringify(st)); } catch {} };
  function normalize(N) {
    if (!Number.isInteger(st.me) || st.me < 0 || st.me >= N) st.me = 0;
    if (!Number.isInteger(st.spouse) || st.spouse < -1 || st.spouse >= N || st.spouse === st.me) st.spouse = -1;
    if (!st.custom || typeof st.custom !== 'object') st.custom = {};
    if (!['div', 'transfer'].includes(st.mode)) st.mode = 'div';
    if (!['plan', 'actual'].includes(st.basis)) st.basis = 'plan';
    st.each = Math.max(0, num(st.each));
    st.lead = Math.min(20, Math.max(0, Math.round(num(st.lead))));
  }

  // 記帳頁：每人買股的成本（買進－賣出），實際持股模式下當作「分到的錢」。
  function costByOwner(N) {
    const cost = Array(N).fill(0);
    (read('cashflow-ledger-v1')?.trades || []).forEach(t => {
      if (!t || typeof t !== 'object') return;
      const o = Number.isInteger(t.owner) && t.owner >= 0 && t.owner < N ? t.owner : 0, g = num(t.shares) * num(t.price);
      cost[o] += t.side === 'sell' ? -(g - num(t.fee) - num(t.tax)) : g + num(t.fee);
    });
    return cost.map(v => Math.max(0, v));
  }

  // 計算：每人分到的錢、未來 12 個月每期配息、補充保費（每人每筆判斷）。
  function compute() {
    const c = window.lastCalc;
    if (!c) return null;
    const people = peopleList(), N = people.length;
    normalize(N);
    const hold = ledgerHoldings();
    const hasActual = allStocks().some(s => hold.held(s.code).length);
    const actual = st.basis === 'actual' && hasActual;
    const invest = c.invest, loan = c.principal, pay = c.grace > 0 ? c.gracePay : c.pay;

    const share = i => (st.custom[i] != null && st.custom[i] !== '' ? num(st.custom[i]) : st.each) * 10000;
    let amt = people.map((_, i) => (i === st.me ? 0 : share(i)));
    const othersPlan = amt.reduce((a, b) => a + b, 0), short = !actual && othersPlan > invest;
    amt[st.me] = Math.max(0, invest - othersPlan);
    if (actual) amt = costByOwner(N);

    const rows = people.map(() => ({ gross: 0, fee: 0, count: 0, feeCount: 0, months: Array(12).fill(0) }));
    const add = (i, month, gross) => {
      if (!(gross > 0)) return;
      const r = rows[i], fee = CashflowCore.premiumOf(gross, 1);
      r.gross += gross; r.fee += fee; r.count++; if (fee) r.feeCount++; r.months[month - 1] += gross - fee;
    };
    if (actual) {
      allStocks().forEach(s => {
        const units = c.unitsOf ? c.unitsOf(s) : null;
        if (!units) return;
        hold.held(s.code).forEach(a => { if (a.o < N) units.forEach(u => add(a.o, u.month, a.shares * u.per)); });
      });
    } else {
      people.forEach((_, i) => (c.stocks || []).forEach(s => {
        if (!(s.weight > 0)) return;
        const budget = amt[i] * s.weight;
        if (s.units && s.price > 0) { const sh = CashflowCore.buyShares(budget, s.price); s.units.forEach(u => add(i, u.month, sh * u.per)); }
        else s.months.forEach(m => add(i, m, budget * s.y / s.months.length));
      }));
    }
    rows.forEach(r => { r.net = r.gross - r.fee; });
    const totalGross = rows.reduce((a, r) => a + r.gross, 0), tax = dividendTax(totalGross);
    return { c, people, N, hasActual, actual, invest, loan, pay, amt, short, rows, totalGross, tax };
  }

  // ---------- 畫面 ----------
  const box = () => $('#page-split');
  let shellFor = '';

  function shell(R) {
    const { people, N } = R;
    const others = people.map((p, i) => i === st.me ? '' :
      '<div class="field"><label>' + esc(p) + ' <span>萬元</span></label><input type="number" inputmode="decimal" min="0" step="1" data-custom="' + i + '" value="' + (st.custom[i] ?? '') + '" placeholder="' + (st.each || '同上') + '"></div>').join('');
    box().innerHTML = `
      <div class="ledger-grid split-grid">
        <article class="card split-set"><div class="section-head"><div><h2>設定</h2><p class="sub" id="splitSrc"></p></div></div>
          <div class="split-toggles">
            <div class="mode-toggle" id="splitMode" role="group" aria-label="房貸怎麼繳"><button type="button" data-mode="div">股利付房貸</button><button type="button" data-mode="transfer">每月轉帳分攤</button></div>
            <div class="mode-toggle" id="splitBasis" role="group" aria-label="計算基準" title="計畫＝依下面的分法和試算頁的配置；實際持股＝依記帳追蹤每人的股數"><button type="button" data-basis="plan">計畫</button><button type="button" data-basis="actual">實際持股</button></div>
          </div>
          <p class="sub" id="splitModeNote"></p>
          <div class="form-grid split-form">
            <div class="field key"><label>其他人各分 <span>萬元</span></label><input type="number" inputmode="decimal" min="0" step="1" id="splitEach" value="${st.each || ''}" placeholder="例：95"></div>
            <div class="field"><label>貸款人</label><select id="splitMe">${people.map((p, i) => '<option value="' + i + '"' + (i === st.me ? ' selected' : '') + '>' + esc(p) + '</option>').join('')}</select></div>
            <div class="field"><label>配偶</label><select id="splitSpouse"><option value="-1">無</option>${people.map((p, i) => i === st.me ? '' : '<option value="' + i + '"' + (i === st.spouse ? ' selected' : '') + '>' + esc(p) + '</option>').join('')}</select></div>
            <div class="field transfer-only"><label>每月扣款日</label><input type="number" min="1" max="31" step="1" id="splitPayDay" value="${st.payDay ?? ''}"></div>
            <div class="field transfer-only"><label>提前幾天轉入</label><input type="number" min="0" max="20" step="1" id="splitLead" value="${st.lead}"></div>
          </div>
          ${N > 1 ? '<details class="split-custom"><summary>個別調整（空白＝用「其他人各分」）</summary><div class="form-grid split-form">' + others + '</div></details>' : ''}
          <div class="split-bar" id="splitBar"></div>
        </article>
        <article class="card"><div class="section-head"><div><h2>每人分多少、配多少</h2><p class="sub" id="splitDivSub"></p></div></div>
          <div class="table-scroll"><table class="ledger-table split-table" id="splitDiv"></table></div>
          <p class="sub split-note" id="splitDivNote"></p>
        </article>
        <article class="card div-only"><div class="section-head"><div><h2>貸款人的股利夠不夠付房貸</h2><p class="sub">貸款人的股利入帳到房貸扣款帳戶，銀行自動扣房貸。</p></div></div>
          <p class="split-verdict" id="splitVerdict"></p>
          <div class="table-scroll"><table class="ledger-table split-table" id="splitPay"></table></div>
          <div class="table-scroll"><table class="ledger-table split-table split-months" id="splitMonths"></table></div>
          <p class="sub split-note" id="splitPayNote"></p>
        </article>
        <article class="card transfer-only"><div class="section-head"><div><h2>每月轉帳表</h2><p class="sub" id="splitXferSub"></p></div></div>
          <div class="table-scroll"><table class="ledger-table split-table" id="splitXfer"></table></div>
          <p class="sub split-note" id="splitXferNote"></p>
        </article>
        <article class="card"><div class="section-head"><div><h2>要不要繳贈與稅</h2><p class="sub" id="splitGiftSub"></p></div></div>
          <div class="table-scroll"><table class="ledger-table split-table" id="splitGift"></table></div>
          <p class="sub split-note" id="splitGiftNote"></p>
        </article>
        <article class="card"><div class="section-head"><div><h2>怎麼做</h2></div></div>
          <ol class="split-steps" id="splitSteps"></ol>
          <p class="sub split-note">以上是一般情況，實際以國稅局說法為準。不確定時，可以打國稅局免付費電話 0800-000-321 問。</p>
        </article>
      </div>`;
  }

  function render() {
    const el = box();
    if (!el) return;
    const R = compute();
    if (!R) { el.innerHTML = '<article class="card"><p class="sub">尚無資料，請先在試算頁輸入貸款。</p></article>'; shellFor = ''; return; }
    const sig = R.people.join('|') + '#' + st.me;
    if (sig !== shellFor || !$('#splitDiv')) { shell(R); shellFor = sig; }
    const { c, people, hasActual, actual, invest, loan, pay, amt, short, rows, totalGross, tax } = R;
    const meName = people[st.me], who = esc(meName), transfer = st.mode === 'transfer';

    el.querySelectorAll('#splitMode button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === st.mode)));
    el.querySelectorAll('#splitBasis button').forEach(b => b.setAttribute('aria-pressed', String((b.dataset.basis === 'actual') === actual)));
    $('#splitBasis').hidden = !hasActual;
    el.querySelectorAll('.div-only').forEach(x => { x.hidden = transfer; });
    el.querySelectorAll('.transfer-only').forEach(x => { x.hidden = !transfer; });
    $('#splitModeNote').textContent = transfer
      ? '其他人每月把自己負擔的房貸轉給 ' + meName + '，' + meName + ' 的帳戶扣房貸。'
      : '房貸全部由 ' + meName + ' 的股利付，其他人分到的錢自己買股、股利自己留，不用轉來轉去。';
    const funds = (c.stocks || []).filter(s => s.weight > 0);
    $('#splitSrc').textContent = '投入 ' + wan(invest) + '、每月房貸 ' + money(pay) + '、配置 ' + funds.length + ' 檔，都取自試算頁，改試算頁這裡會跟著變。'
      + (actual ? '目前依記帳追蹤的實際持股計算。' : '');
    $('#splitBar').innerHTML = (actual ? '' : people.map((p, i) => '<span' + (i === st.me ? ' class="me"' : '') + '>' + esc(p) + ' ' + wan(amt[i]) + '</span>').join(''))
      + (short ? '<span class="bad">其他人合計超過投入金額</span>' : '');

    // 每人分多少、配多少
    const sum = f => rows.reduce((a, r, i) => a + f(r, i), 0);
    $('#splitDivSub').textContent = actual ? '依記帳追蹤每人的實際股數，配息用試算頁的未來 12 個月預計配息。'
      : '依試算頁的配置比例幫每人買股，配息用試算頁的未來 12 個月預計配息（已公告用公告金額，其餘推估）。';
    $('#splitDiv').innerHTML = '<thead><tr><th>持有人</th><th>' + (actual ? '買股成本' : '分到') + '</th><th>一年股利</th><th>扣 2.11%</th><th>一年實拿</th><th>每月平均</th></tr></thead><tbody>'
      + people.map((p, i) => { const r = rows[i];
        return '<tr' + (i === st.me ? ' class="split-me"' : '') + '><td>' + esc(p) + (i === st.me ? '<small>貸款人</small>' : i === st.spouse ? '<small>配偶</small>' : '') + '</td>'
          + '<td>' + money(amt[i]) + '</td><td>' + money(r.gross) + '</td>'
          + '<td>' + (r.fee ? '<b class="split-warn">' + money(r.fee) + '</b><small>' + r.feeCount + '／' + r.count + ' 次滿 2 萬</small>' : '0') + '</td>'
          + '<td>' + money(r.net) + '</td><td>' + money(r.net / 12) + '</td></tr>'; }).join('')
      + '</tbody><tfoot><tr><td>合計</td><td>' + money(sum((r, i) => amt[i])) + '</td><td>' + money(totalGross) + '</td><td>' + money(sum(r => r.fee)) + '</td><td>' + money(sum(r => r.net)) + '</td><td>' + money(sum(r => r.net) / 12) + '</td></tr></tfoot>';
    $('#splitDivNote').textContent = '補充保費每人每筆判斷：單次配息滿 2 萬，整筆扣 2.11%。5 月所得稅全家合併計算，約 ' + (tax > 0 ? '補 ' + money(tax) : '退 ' + money(-tax)) + '（跟試算頁同一套算法）。';

    // 股利付房貸
    const me = rows[st.me];
    if (!transfer) {
      const left1 = me.net - pay * 12, left2 = left1 - Math.max(0, tax), ok = left2 >= 0;
      const v = $('#splitVerdict');
      v.className = 'split-verdict ' + (ok ? 'ok' : 'bad');
      v.textContent = !pay ? '尚無每月房貸金額' : ok ? '夠付，一年還多 ' + money(left2) : '不夠付，一年少 ' + money(-left2) + '（每月約 ' + money(-left2 / 12) + '）';
      const line = (t, y, m, cls = '') => '<tr><td>' + t + '</td><td class="' + cls + '">' + y + '</td><td class="' + cls + '">' + m + '</td></tr>';
      $('#splitPay').innerHTML = '<thead><tr><th>項目</th><th>一年</th><th>每月</th></tr></thead><tbody>'
        + line(who + ' 的股利（扣 2.11% 後）', money(me.net), money(me.net / 12))
        + line('房貸', minus(pay * 12), minus(pay), 'split-warn')
        + line('<b>付完房貸剩下</b>', '<b>' + signed(left1) + '</b>', '<b>' + signed(left1 / 12) + '</b>', left1 >= 0 ? 'split-ok' : 'split-warn')
        + (tax > 0 ? line('5 月股利所得稅（全家合併）', minus(tax), minus(tax / 12), 'split-warn')
          + line('<b>再付完所得稅剩下</b>', '<b>' + signed(left2) + '</b>', '<b>' + signed(left2 / 12) + '</b>', ok ? 'split-ok' : 'split-warn') : '')
        + '</tbody>';
      // 每月：貸款人當月股利 − 房貸（5 月再扣所得稅）
      const diff = me.months.map((v, m) => v - pay - (m === 4 ? Math.max(0, tax) : 0));
      $('#splitMonths').innerHTML = '<thead><tr><th>月份</th>' + diff.map((_, m) => '<th>' + (m + 1) + '月</th>').join('') + '</tr></thead><tbody>'
        + '<tr><td>股利</td>' + me.months.map(v => '<td>' + money(v) + '</td>').join('') + '</tr>'
        + '<tr><td>付完房貸' + (tax > 0 ? '<small>5 月含所得稅</small>' : '') + '</td>' + diff.map(v => '<td class="' + (v >= 0 ? 'split-ok' : 'split-warn') + '">' + signed(v) + '</td>').join('') + '</tr></tbody>';
      const shortMonths = diff.map((v, m) => v < 0 ? m + 1 : 0).filter(Boolean);
      const be = amt[st.me] > 0 && me.gross > 0 ? c.weighted * pay * 12 / me.net * 100 : 0;
      $('#splitPayNote').textContent = (shortMonths.length ? shortMonths.join('、') + ' 月的股利不夠付當月房貸，用其他月份多出來的錢或扣款帳戶的備用金墊。' : '每個月的股利都夠付當月房貸。')
        + (be > 0 && !actual ? '平均殖利率掉到約 ' + be.toFixed(2) + '% 以下（現在 ' + (c.weighted * 100).toFixed(2) + '%），一年的股利就不夠付房貸。' : '')
        + (c.reserve > 0 ? '不投入的 ' + wan(c.reserve) + ' 留在扣款帳戶，可以當備用金。' : '');
    } else {
      // 每月轉帳分攤：每人負擔＝自己分到的錢 ÷ 貸款總額；不投入的部分算在貸款人身上。
      const basis = actual ? costByOwner(R.N) : amt;
      const shares = basis.map((a, i) => i === st.me || !(loan > 0) ? 0 : Math.round(pay * a / loan));
      shares[st.me] = Math.round(pay) - shares.reduce((a, b) => a + b, 0);
      const inbound = shares.reduce((a, b, i) => i === st.me ? a : a + b, 0);
      const due = st.payDay ? Math.max(1, st.payDay - st.lead) : null;
      $('#splitXferSub').textContent = '其他人每月轉入 ' + meName + ' 的帳戶，' + (due ? '最晚每月 ' + due + ' 日前到帳（扣款日 ' + st.payDay + ' 日）' : '在扣款日前幾天到帳') + '。每人負擔＝自己分到的錢 ÷ 貸款總額。';
      $('#splitXfer').innerHTML = '<thead><tr><th>持有人</th><th>負擔比例</th><th>每月負擔</th><th>每月轉給 ' + who + '</th><th>每月平均股利</th><th>股利夠付</th></tr></thead><tbody>'
        + people.map((p, i) => { const own = rows[i].net / 12, ok = own >= shares[i];
          return '<tr' + (i === st.me ? ' class="split-me"' : '') + '><td>' + esc(p) + '</td><td>' + (pay ? (shares[i] / pay * 100).toFixed(1) : '0') + '%</td><td>' + money(shares[i]) + '</td>'
            + '<td>' + (i === st.me ? '—' : '<b>' + money(shares[i]) + '</b>') + '</td><td>' + money(own) + '</td>'
            // 股利夠付只看貸款人（其他人的分攤額自己出，不用比）
            + (i === st.me ? '<td class="' + (ok ? 'split-ok' : 'split-warn') + '">' + (shares[i] ? (ok ? '夠' : '少 ' + money(shares[i] - own)) : '—') + '</td>' : '<td></td>') + '</tr>'; }).join('')
        + '</tbody><tfoot><tr><td>合計</td><td>100%</td><td>' + money(pay) + '</td><td>' + money(inbound) + '</td><td></td><td></td></tr></tfoot>';
      $('#splitXferNote').textContent = '每人金額取整數元，除不盡的尾差算在 ' + meName + '。股利夠付＝' + meName + ' 的每月平均股利（扣 2.11% 後）是否大於自己的每月負擔；5 月所得稅另計。';
    }

    // 贈與稅：給配偶的不算；股利付房貸時，其他人分到的錢等於送的。
    const counted = i => i !== st.me && i !== st.spouse;
    const giftSum = amt.reduce((a, v, i) => counted(i) ? a + v : a, 0), over = giftSum > GIFT_FREE;
    $('#splitGiftSub').textContent = (transfer ? '錢是用 ' + meName + ' 的名字借的，其他人拿去買股，國稅局看來等於 ' + meName + ' 把錢「借給」或「送給」他們。'
      : '房貸全部由 ' + meName + ' 付，等於把其他人分到的錢送給他們。') + '一個人一年送出去的錢，加起來超過 244 萬就要繳贈與稅；給配偶的不算。';
    $('#splitGift').innerHTML = '<thead><tr><th>持有人</th><th>' + (actual ? '買股成本' : '分到') + '</th><th>算不算贈與</th></tr></thead><tbody>'
      + people.map((p, i) => i === st.me ? '' : '<tr><td>' + esc(p) + '</td><td>' + money(amt[i]) + '</td><td>' + (i === st.spouse ? '不算（夫妻之間免稅）' : '算') + '</td></tr>').join('')
      + '</tbody><tfoot><tr><td>要算的合計 <small class="' + (over ? 'split-warn' : 'split-ok') + '">' + (over ? '超過 244 萬' : '未超過 244 萬') + '</small></td><td>' + money(giftSum) + '</td><td></td></tr></tfoot>';
    $('#splitGiftNote').textContent = (st.spouse < 0 ? '「配偶」選「無」，所以每個人都算進去；有配偶的話請在設定裡選。' : '')
      + (over ? '合計超過 244 萬：可以分兩年給，或超過的部分由配偶用自己的 244 萬額度給。'
        : '合計沒超過，不用繳贈與稅。' + (transfer ? '每月轉帳紀錄留著就好。' : ''));

    // 怎麼做
    const steps = transfer ? [
      ['房貸只從一個帳戶扣。', '銀行每月從 ' + who + ' 的帳戶扣錢，其他人不要自己去繳，才不會漏繳。'],
      ['每人設定每月自動轉帳。', '在網路銀行設定「約定轉帳」，每月固定一天、固定金額（看上表）轉給 ' + who + '。'],
      ['轉帳備註寫一樣的字。', '例如「房貸分攤 ' + new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7).replace('-', '/') + '」，存摺上就看得出每筆是在還錢。'],
      ['股利全部存扣款帳戶，大跌時加碼。', who + ' 每月把股利全部存進扣款帳戶，平常不買股；等股票大跌時，再用帳戶裡的錢加碼買進。帳戶低於 6 萬時賣股票補回 9 萬。'],
      ['房貸金額變了。', '利率調整或提前還款後，試算頁改好，這裡的金額會跟著變，再告訴大家改自動轉帳。']
    ] : [
      ['配息入帳帳戶設成房貸扣款帳戶。', who + ' 的證券戶「配息入帳帳戶」改成扣房貸的那個銀行帳戶，股利一進來就直接扣房貸，不用自己轉。'],
      ['其他人的錢同一年匯完。', '從 ' + who + ' 的帳戶匯到每個人自己的證券交割帳戶，備註寫「贈與」，存摺紀錄留著。'],
      ['每人自己買股、股利自己留。', '其他人不用轉錢給 ' + who + '。'],
      ['每年 5 月所得稅。', '從 ' + who + ' 帳戶每月多出來的錢付。'],
      ['股利全部存扣款帳戶，大跌時加碼。', who + ' 每月把股利全部存進扣款帳戶，平常不買股；等股票大跌時，再用帳戶裡的錢加碼買進。帳戶低於 6 萬時賣股票補回 9 萬。上面每月表格標橘色的月份最容易低於 6 萬。']
    ];
    $('#splitSteps').innerHTML = steps.map(([b, t]) => '<li><b>' + b + '</b>' + t + '</li>').join('');
  }

  // ---------- 事件 ----------
  document.addEventListener('input', e => {
    const t = e.target; if (!t.closest || !t.closest('#page-split')) return;
    if (t.id === 'splitEach') st.each = Math.max(0, num(t.value));
    else if (t.id === 'splitPayDay') { const v = Math.round(num(t.value)); st.payDay = v >= 1 && v <= 31 ? v : null; }
    else if (t.id === 'splitLead') { const v = Math.round(num(t.value)); if (v >= 0 && v <= 20) st.lead = v; else return; }
    else if (t.dataset.custom != null) { if (t.value === '') delete st.custom[t.dataset.custom]; else st.custom[t.dataset.custom] = Math.max(0, num(t.value)); }
    else return;
    if (t.id === 'splitEach') document.querySelectorAll('#page-split [data-custom]').forEach(x => { x.placeholder = st.each || '同上'; });
    save(); render();
  });
  document.addEventListener('change', e => {
    const t = e.target; if (!t.closest || !t.closest('#page-split')) return;
    if (t.id === 'splitMe') { st.me = +t.value; delete st.custom[st.me]; if (st.spouse === st.me) st.spouse = -1; shellFor = ''; }
    else if (t.id === 'splitSpouse') st.spouse = +t.value;
    else return;
    save(); render();
  });
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('#page-split [data-mode], #page-split [data-basis]'); if (!b) return;
    if (b.dataset.mode) st.mode = b.dataset.mode; else st.basis = b.dataset.basis;
    save(); render();
  });

  window.renderSplit = render;
})();
