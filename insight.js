// 「分析」分頁：用試算頁目前的數字做幾種情境，回答「撐不撐得住、會變成怎樣」。
// 讀取主程式的 window.lastCalc（calc() 每次重算時更新）與 $, money, dividendTax, holders, capMap, visibleStocks, allocation；
// 持股集中度讀 ledger.js 的 window.ledgerReport()；實際成績單（renderReportCard）顯示在記帳追蹤頁。
// 簡化假設：配息平均分到每月；殖利率以「市值」計（股價變動時股息跟著變）；所得稅依當年股利逐年計算。
const insightKey = 'cashflow-insight-v1';
let insightPrefs = { stressTab: 0, yield: null, birthYear: 1979, retireAge: 60, growth: 0, living: 50000 };
try { insightPrefs = { ...insightPrefs, ...(JSON.parse(localStorage.getItem(insightKey) || '{}') || {}) }; } catch {}
const saveInsight = () => { try { localStorage.setItem(insightKey, JSON.stringify(insightPrefs)); } catch {} };

// 每年淨股息＝股利 − 補充保費 − 股利所得稅；feeRatio 省略時用目前試算的扣費比例。
function insightNetAnnual(gross, c, feeRatio = c.divGross > 0 ? c.fees / c.divGross : 0) {
  return gross - gross * feeRatio - dividendTax(gross);
}
function insightPayment(principal, monthlyRate, n) {
  return monthlyRate ? principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1) : principal / n;
}
// 全家「每一期都不被扣補充保費」的持股上限（以目前股價計的市值）：每人每檔全年上限股數 × 收盤價 × 人數。
function insightCapValue() {
  const items = Object.values(typeof capMap === 'object' && capMap ? capMap : {}).filter(x => x.alloc > 0);
  return items.length ? items.reduce((a, x) => a + x.yearCap * x.price, 0) * Math.max(1, holders) : Infinity;
}
// 長期推估：每月股息扣月付金。mode 'invest'＝剩的再買；'prepay'＝剩的拿去提前還房貸（還清後再買）。不夠時賣股補足。
// 抵利：只就（剩餘本金 − 不投入存款）計息，月付金不變。growth＝股價年漲跌幅。
// 持股（以股數計）超過全家上限後，再投入的部分也會被扣，扣費比例改以 2.11% 估。
function insightProject(c, y, years, { mode = 'invest', growth = 0, capValue = Infinity } = {}) {
  const g = Math.pow(1 + growth, 1 / 12) - 1, baseFee = c.divGross > 0 ? c.fees / c.divGross : 0;
  let H = c.invest, B = c.principal, idx = 1, out = [], netYear = 0, capYear = null, feeYear = null, paidOff = null;
  for (let m = 1; m <= years * 12; m++) {
    if ((m - 1) % 12 === 0) {
      const over = H / idx > capValue; // 以股數比較（股價漲，上限的市值也跟著漲）
      if (over && feeYear === null) feeYear = Math.ceil(m / 12);
      netYear = insightNetAnnual(H * y, c, over ? Math.max(baseFee, premiumRate) : baseFee) / Math.max(1, H * y) || 0;
    }
    const net = H * y / 12 * netYear;
    let pay = 0;
    if (B > 0.5) { const i = Math.max(0, B - c.reserve) * c.rate; pay = m <= (c.grace || 0) ? i : Math.min(c.pay, B + i); B -= pay - i; } // 寬限期內只繳利息
    const surplus = net - pay;
    if (mode === 'prepay' && B > 0.5 && surplus > 0) B -= Math.min(B, surplus); else H += surplus;
    if (paidOff === null && B <= 0.5) paidOff = Math.ceil(m / 12);
    H *= 1 + g; idx *= 1 + g;
    if (capYear === null && H * y >= 941176) capYear = Math.ceil(m / 12);
    if (m % 12 === 0) out.push({ year: m / 12, H, B: Math.max(0, B), net: net * 12, worth: H + c.reserve - Math.max(0, B) });
  }
  return { rows: out, capYear, feeYear, paidOff };
}
// 投信（名稱開頭）：用來看是否集中在同一家。
const insightIssuer = name => (String(name || '').match(/^(第一金|中國信託|中信|[^\s\d]{2})/) || ['', '其他'])[1];

function renderInsight() {
  const box = $('#page-insight'), c = window.lastCalc;
  if (!box || !c) return;
  const wan = v => (v / 10000).toFixed(Math.abs(v) >= 1e7 ? 0 : 1) + ' 萬';
  const pct = v => (v * 100).toFixed(1) + '%';
  const yNow = c.weighted || 0;
  const y = insightPrefs.yield != null ? insightPrefs.yield / 100 : yNow;
  const growth = (Number(insightPrefs.growth) || 0) / 100;
  const startYear = (() => { try { const d = JSON.parse(localStorage.getItem('cashflow-ledger-v1') || '{}')?.loan?.date; if (/^\d{4}/.test(d || '')) return +d.slice(0, 4) + (d.slice(5, 7) === '12' ? 1 : 0); } catch {} return new Date().getFullYear() + 1; })();
  const loanYears = Math.ceil(c.n / 12);

  // 1. 損益兩平：殖利率至少要多少，配息（扣保費、稅）才夠付月付金
  let lo = 0, hi = 0.3;
  for (let k = 0; k < 40; k++) { const mid = (lo + hi) / 2; if (insightNetAnnual(c.invest * mid, c) / 12 >= c.pay) hi = mid; else lo = mid; }
  const breakEven = hi, drop = yNow > 0 ? 1 - breakEven / yNow : 0;

  // 2. 殖利率壓力測試
  const yields = [...new Set([0.04, 0.05, 0.06, 0.07, 0.08, Math.round(yNow * 1000) / 1000])].filter(v => v > 0).sort((a, b) => a - b);
  const stressRows = yields.map(v => { const net = insightNetAnnual(c.invest * v, c) / 12, gap = net - c.pay; return { v, net, gap }; });

  // 3. 利率上升
  const baseRate = c.rate * 12, netNow = insightNetAnnual(c.invest * yNow, c) / 12;
  const rateRows = [0, 0.005, 0.01, 0.015, 0.02].map(d => { const p = insightPayment(c.principal, (baseRate + d) / 12, c.n); return { r: baseRate + d, p, gap: netNow - p }; });

  // 4. 股價下跌：現在若跌，持股市值與淨資產
  const dropRows = [0, 0.1, 0.2, 0.3, 0.4].map(d => { const H = c.invest * (1 - d); return { d, H, worth: H + c.reserve - c.principal }; });

  // 5. 最壞情況：配息少 20%、利率升 1%、股價跌 30% 同時發生
  const worst = (() => {
    const net = insightNetAnnual(c.invest * yNow * 0.8, c) / 12, pay = insightPayment(c.principal, (baseRate + 0.01) / 12, c.n), gap = net - pay;
    return { net, pay, gap, value: c.invest * 0.7, worth: c.invest * 0.7 + c.reserve - c.principal, months: gap < 0 ? c.reserve / -gap : Infinity };
  })();

  // 6. 長期推估（含補充保費上限、股價變動）與提前還款比較
  const capValue = insightCapValue(), years = loanYears + 5;
  const proj = insightProject(c, y, years, { growth, capValue });
  const prepay = insightProject(c, y, years, { growth, capValue, mode: 'prepay' });
  const retireYear = insightPrefs.birthYear + insightPrefs.retireAge, retireIdx = retireYear - startYear + 1;
  const marks = [...new Set([5, 10, 15, 20, 25, loanYears, retireIdx, proj.feeYear].filter(v => v >= 1 && v <= proj.rows.length))].sort((a, b) => a - b);
  const netYieldNow = c.invest > 0 ? insightNetAnnual(c.invest * yNow, c) / c.invest : 0;

  // 7. 退休後每月收入
  const living = Math.max(0, Number(insightPrefs.living) || 0);
  const retireRow = retireIdx >= 1 && retireIdx <= proj.rows.length ? proj.rows[retireIdx - 1] : null;
  const retireIncome = retireRow ? retireRow.net / 12 - (retireRow.B > 0.5 ? c.pay : 0) : null;

  // 8. 記帳追蹤的實際持股（給持股集中度）
  const rep = typeof window.ledgerReport === 'function' ? window.ledgerReport() : null;

  // 9. 持股集中度：試算配置比例；有記帳持股時另看實際市值。
  const plan = visibleStocks().filter(s => (allocation[s.code] || 0) > 0).map(s => ({ code: s.code, name: s.name || '', note: s.note || '', w: (allocation[s.code] || 0) / 100 }));
  const planTotal = plan.reduce((a, x) => a + x.w, 0) || 1;
  plan.forEach(x => { x.w /= planTotal; });
  const byIssuer = {};
  plan.forEach(x => { const k = insightIssuer(x.name); byIssuer[k] = (byIssuer[k] || 0) + x.w; });
  const actualPos = rep?.positions?.filter(p => p.value > 0) || [], actualTotal = actualPos.reduce((a, p) => a + p.value, 0);
  const nameOfCode = code => (visibleStocks().find(s => s.code === code) || allStocks().find(s => s.code === code))?.name || '';
  const concWarn = [...plan.filter(x => x.w > 0.4).map(x => x.code + ' 占 ' + pct(x.w) + '（超過 40%）'),
    ...Object.entries(byIssuer).filter(([, w]) => w > 0.5 && plan.length > 1).map(([k, w]) => k + ' 旗下合計 ' + pct(w) + '（超過 50%）')];

  const row = cells => '<tr>' + cells.map(x => '<td>' + x + '</td>').join('') + '</tr>';
  const head = cells => '<tr>' + cells.map(x => '<th>' + x + '</th>').join('') + '</tr>';
  const gapCell = g => '<span class="' + (g >= 0 ? 'up' : 'down') + '">' + (g >= 0 ? '+' : '−') + money(Math.abs(g)) + '</span>';
  const reserveNeed = c.pay * 6;
  const yr = k => k ? '第 ' + k + ' 年（' + (startYear + k - 1) + '）' : '試算期間內不會';
  const cmpYears = [...new Set([5, 10, loanYears].filter(k => k >= 1 && k <= proj.rows.length))].sort((a, b) => a - b);

  box.innerHTML = `
    <section class="summary">
      <div class="metric good"><div class="label">損益兩平殖利率</div><div class="value">${pct(breakEven)}</div><div class="delta">殖利率低於這個，配息就不夠付房貸</div></div>
      <div class="metric"><div class="label">配息可以再少</div><div class="value">${drop > 0 ? pct(drop) : '已不夠'}</div><div class="delta">目前加權 ${pct(yNow)}</div></div>
      <div class="metric"><div class="label">股利用滿 8 萬抵減</div><div class="value">${proj.capYear ? '第 ' + proj.capYear + ' 年' : '試算期間內未達'}</div><div class="delta">約 ${proj.capYear ? startYear + proj.capYear - 1 + ' 年' : '—'}；之後考慮改買成長型</div></div>
      <div class="metric"><div class="label">預備金</div><div class="value">${c.reserve >= reserveNeed ? '足夠' : '差 ' + money(reserveNeed - c.reserve)}</div><div class="delta">建議 6 個月月付金 ${money(reserveNeed)}</div></div>
    </section>
    <div class="ledger-grid">
      <article class="card"><div class="section-head"><div><h2>壓力測試</h2><p class="sub">最壞情況：配息少 20%、房貸利率升 1%、股價跌 30% 同時發生。</p></div></div>
        <div class="table-wrap"><table class="ledger-table">
          ${row(['每月淨配息', money(worst.net) + '<small>目前 ' + money(netNow) + '</small>'])}
          ${row(['月付金', money(worst.pay) + '<small>目前 ' + money(c.pay) + '</small>'])}
          ${row(['每月餘額', gapCell(worst.gap)])}
          ${row(['持股市值', money(worst.value) + '<small>淨資產 ' + gapCell(worst.worth) + '</small>'])}
          ${row(['預備金能撐', worst.gap >= 0 ? '不用動用預備金' : c.reserve > 0 ? '約 ' + (worst.months >= 120 ? '10 年以上' : Math.floor(worst.months) + ' 個月') + '<small>不投入 ' + money(c.reserve) + ' ÷ 每月缺 ' + money(-worst.gap) + '</small>' : '<span class="down">沒有預備金，每月要另外補 ' + money(-worst.gap) + '</span>'])}
        </table></div><p class="sub">股價跌不影響配息夠不夠付，但缺錢要賣股時會賣在低點；預備金撐得越久，越不用在低點賣。</p>
        <h3 class="ledger-h3">單一狀況</h3>
        <div class="mode-toggle ins-tabs" id="insStressTabs" role="group" aria-label="單一狀況"><button type="button" data-st="0" aria-pressed="${insightPrefs.stressTab == 0}">配息變少</button><button type="button" data-st="1" aria-pressed="${insightPrefs.stressTab == 1}">利率上升</button><button type="button" data-st="2" aria-pressed="${insightPrefs.stressTab == 2}">股價下跌</button></div>
        <div data-stp="0" ${insightPrefs.stressTab == 0 ? '' : 'hidden'}><p class="sub">每月淨配息已扣補充保費與所得稅；月付金 ${money(c.pay)}。</p><div class="table-wrap"><table class="ledger-table">${head(['殖利率', '每月淨配息', '每月餘額'])}${stressRows.map(r => row([pct(r.v) + (Math.abs(r.v - yNow) < 0.0006 ? '（目前）' : ''), money(r.net), gapCell(r.gap)])).join('')}</table></div>
      </div>
        <div data-stp="1" ${insightPrefs.stressTab == 1 ? '' : 'hidden'}><p class="sub">配息維持目前水準（每月淨 ${money(netNow)}）。</p><div class="table-wrap"><table class="ledger-table">${head(['利率', '月付金', '每月餘額'])}${rateRows.map(r => row([(r.r * 100).toFixed(2) + '%' + (r.r === baseRate ? '（目前）' : ''), money(r.p), gapCell(r.gap)])).join('')}</table></div>
      </div>
        <div data-stp="2" ${insightPrefs.stressTab == 2 ? '' : 'hidden'}><p class="sub">淨資產＝持股市值＋不投入存款－貸款。股價跌不影響配息是否夠付，但會影響要賣股時的金額。</p><div class="table-wrap"><table class="ledger-table">${head(['跌幅', '持股市值', '淨資產'])}${dropRows.map(r => row([r.d ? '−' + Math.round(r.d * 100) + '%' : '不跌', money(r.H), gapCell(r.worth)])).join('')}</table></div>
      </div>
      </article>
      <article class="card"><div class="section-head"><div><h2>持股集中度</h2><p class="sub">依試算頁的配置比例${actualTotal ? '；右欄為記帳追蹤的實際市值占比' : ''}。</p></div></div>
        ${plan.length ? `<div class="table-wrap"><table class="ledger-table">${head(['標的', '類型', '配置' + (actualTotal ? '／實際' : '')])}${plan.map(x => { const a = actualPos.find(p => p.code === x.code); return row([x.code + '<small>' + escapeHTML(x.name) + '</small>', escapeHTML(x.note.split('·').pop().trim() || '—'), pct(x.w) + (actualTotal ? '／' + (a ? pct(a.value / actualTotal) : '0%') : '')]); }).join('')}
          ${actualPos.filter(p => !plan.some(x => x.code === p.code)).map(p => row([p.code + '<small>' + escapeHTML(nameOfCode(p.code)) + '</small>', '試算未配置', '0%／' + pct(p.value / actualTotal)])).join('')}</table></div>
          <p class="sub">依投信：${Object.entries(byIssuer).sort((a, b) => b[1] - a[1]).map(([k, w]) => escapeHTML(k) + ' ' + pct(w)).join('、')}。</p>
          ${concWarn.length ? '<p class="sub down">⚠ ' + concWarn.map(escapeHTML).join('；') + '。單一標的或同一家投信比重太高，遇到該檔調降配息或清算時影響較大。</p>' : '<p class="sub up">✓ 沒有單一標的超過 40%、同一家投信超過 50%。</p>'}
          <p class="sub">同類型的高股息 ETF 成分股可能高度重疊；這裡沒有成分股資料，未計算重疊比例。</p>`
        : '<p class="sub">試算頁還沒有配置比例。</p>'}
      </article>
      <article class="card"><div class="section-head"><div><h2>提前還款 vs 繼續投資</h2><p class="sub">每月股息扣月付金後剩的錢：「繼續投資」再買股；「提前還款」拿去還房貸本金，還清後再買股。</p></div></div>
        <div class="table-wrap"><table class="ledger-table">${head(['第幾年', '繼續投資 淨資產', '提前還款 淨資產', '差'])}${cmpYears.map(k => { const a = proj.rows[k - 1], b = prepay.rows[k - 1]; return row([k + '（' + (startYear + k - 1) + '）', wan(a.worth), wan(b.worth), gapCell(a.worth - b.worth)]); }).join('')}</table></div>
        <p class="sub">提前還款約 ${prepay.paidOff ? yr(prepay.paidOff) : '試算期間內不會'}還清（原本 ${loanYears} 年）。目前淨殖利率（扣補充保費與所得稅）約 ${pct(netYieldNow)}，房貸利率 ${(baseRate * 100).toFixed(2)}%：淨殖利率${netYieldNow > baseRate ? '高於房貸利率，股價不跌時繼續投資較有利' : '不高於房貸利率，提前還款較穩'}；但繼續投資要承擔股價波動，提前還款的報酬就是省下的利息，沒有風險。</p>
      </article>
      <article class="card"><div class="section-head"><div><h2>長期推估（剩的再投入）</h2><p class="sub">殖利率固定（以市值計）；從 ${startYear} 年起算，貸款 ${loanYears} 年。</p></div></div>
        <div class="insight-form"><label>推估殖利率 <input type="number" id="insYield" step="0.1" min="0" max="30" value="${(y * 100).toFixed(1)}"> %</label><button type="button" class="link-btn" id="insYieldReset">用目前 ${pct(yNow)}</button>
          <label>股價每年 <input type="number" id="insGrowth" step="0.5" min="-20" max="20" value="${(growth * 100).toFixed(1)}"> %</label>
          <label>出生年 <input type="number" id="insBirth" min="1930" max="2010" value="${insightPrefs.birthYear}"></label><label>退休年齡 <input type="number" id="insRetire" min="40" max="80" value="${insightPrefs.retireAge}"></label><label>每月生活費 <input type="number" id="insLiving" step="1000" min="0" value="${living}" style="width:90px"> 元</label></div>
        <div class="table-wrap"><table class="ledger-table">${head(['第幾年', '持股市值', '剩餘貸款', '淨資產', '每月淨股息'])}${marks.map(k => { const r = proj.rows[k - 1]; return row([k + '（' + (startYear + k - 1) + '）' + (k === retireIdx ? ' 退休' : '') + (k === loanYears ? ' 還清' : '') + (k === proj.feeYear ? ' 開始被扣' : ''), wan(r.H), wan(r.B), wan(r.worth), money(r.net / 12)]); }).join('')}</table></div>
        <p class="sub ${proj.feeYear ? 'down' : ''}">${capValue === Infinity ? '補充保費上限：試算頁沒有可計算的標的。' : proj.feeYear
          ? '⚠ 再投入到' + yr(proj.feeYear) + '，持股會超過全家「每一期都不被扣」的上限（目前股價約 ' + wan(capValue) + '，' + holders + ' 人合計），之後配息會被扣 2.11%（已計入推估）。到時可改買其他標的、改用其他家人名義，或把多的錢拿去還房貸。'
          : '✓ 試算期間內，持股都不會超過全家每一期不被扣的上限（目前股價約 ' + wan(capValue) + '）。'}</p>
        <p class="sub">股價每年 ${(growth * 100).toFixed(1)}%：股價漲跌會讓市值與股息同步變動（殖利率以市值計）。貸款還清前會先扣月付金，「每月淨股息」是扣月付金前的金額。</p>
        <h3 class="ledger-h3">退休後每月收入</h3><p class="sub">退休那年（${retireYear} 年、${insightPrefs.retireAge} 歲）的每月淨股息${holders > 1 ? '（' + holders + ' 人合計）' : ''}，與每月生活費比較。</p>
        ${retireRow ? `<div class="table-wrap"><table class="ledger-table">
          ${row(['每月淨股息', money(retireRow.net / 12)])}
          ${retireRow.B > 0.5 ? row(['房貸還沒還清', '−' + money(c.pay) + '<small>剩餘 ' + wan(retireRow.B) + '</small>']) : ''}
          ${row(['可用來生活', money(retireIncome)])}
          ${living ? row(['生活費', money(living)]) + row(['<strong>能付幾成</strong>', '<strong class="' + (retireIncome >= living ? 'up' : 'down') + '">' + pct(Math.max(0, retireIncome) / living) + '</strong>' + (retireIncome < living ? '<small>每月還差 ' + money(living - retireIncome) + '</small>' : '<small>每月多 ' + money(retireIncome - living) + '</small>')]) : ''}
        </table></div><p class="sub">依上面的殖利率與股價假設；未含勞保、勞退等其他退休收入。</p>`
        : '<p class="sub">退休年份不在推估期間內（' + startYear + '～' + (startYear + years - 1) + ' 年），請調整出生年或退休年齡。</p>'}
      </article>
    </div>
    <p class="sub">以上為試算，不是保證；股價、配息、利率與稅法都可能變動。</p>`;

  const num = v => Number(v);
  const setPref = (id, key, ok, round = false) => $(id).addEventListener('change', e => { let v = num(e.target.value); if (round) v = Math.round(v); if (Number.isFinite(v) && ok(v)) { insightPrefs[key] = v; saveInsight(); renderInsight(); } });
  setPref('#insYield', 'yield', v => v >= 0 && v <= 30);
  setPref('#insGrowth', 'growth', v => v >= -20 && v <= 20);
  setPref('#insBirth', 'birthYear', v => v >= 1930 && v <= 2010, true);
  setPref('#insRetire', 'retireAge', v => v >= 40 && v <= 80, true);
  setPref('#insLiving', 'living', v => v >= 0, true);
  box.querySelectorAll('#insStressTabs [data-st]').forEach(btn => btn.addEventListener('click', () => { insightPrefs.stressTab = +btn.dataset.st; saveInsight(); box.querySelectorAll('#insStressTabs [data-st]').forEach(x => x.setAttribute('aria-pressed', x === btn)); box.querySelectorAll('[data-stp]').forEach(x => { x.hidden = x.dataset.stp !== btn.dataset.st; }); }));
  $('#insYieldReset').addEventListener('click', () => { insightPrefs.yield = null; saveInsight(); renderInsight(); });
}

// 實際成績單：放在記帳追蹤頁「持股」下方，跟著上方選的持有人。
// 只列上方四格沒有的數字；房貸利息只算在貸款人名下。
function renderReportCard() {
  const slot = document.getElementById('reportSlot');
  if (!slot) return;
  const view = typeof window.ledgerView === 'function' ? window.ledgerView() : { owner: 'all', name: '' };
  const rep = typeof window.ledgerReport === 'function' ? window.ledgerReport(view.owner) : null;
  let borrower = null; try { borrower = window.splitRoles?.get()?.me ?? null; } catch {}
  const countInterest = rep?.loan && (view.owner === 'all' || view.owner === borrower);
  const interestPaid = countInterest ? rep.loan.interestAll : 0;
  const actualGain = rep ? rep.unrealized + rep.realized + rep.divNet - interestPaid : 0;
  const row = cells => '<tr>' + cells.map(x => '<td>' + x + '</td>').join('') + '</tr>';
  const gapCell = g => '<span class="' + (g >= 0 ? 'up' : 'down') + '">' + (g >= 0 ? '+' : '−') + money(Math.abs(g)) + '</span>';
  const who = view.owner === 'all' ? '全部持有人合計' : view.name;
  slot.innerHTML = `
      <article class="card" style="margin:0"><div class="section-head"><div><h2>實際成績單</h2><p class="sub">${escapeHTML(who)}，依下方買賣、配息紀錄計算。</p></div></div>
        ${rep && rep.hasTrades ? `<div class="table-wrap"><table class="ledger-table">
          ${row(['投入成本', money(rep.cost)])}
          ${row(['累計淨股息', money(rep.divNet) + '<small>' + rep.divCount + ' 筆・已扣補充保費 ' + money(rep.divPremium) + '</small>'])}
          ${row(['已繳房貸利息', !rep.loan ? '<small>設定頁尚未填貸款，未扣利息</small>' : countInterest ? money(interestPaid) + '<small>已繳 ' + rep.loan.paid + '／' + rep.loan.n + ' 期</small>' : '<small>貸款不在這個人名下，不扣</small>'])}
          ${row(['<strong>實際損益</strong>', '<strong>' + gapCell(actualGain) + '</strong><small>未實現 ' + gapCell(rep.unrealized) + (rep.realized ? '・已實現 ' + gapCell(rep.realized) : '') + (rep.firstTrade ? '・自 ' + rep.firstTrade + ' 起' : '') + '</small>'])}
        </table></div><p class="sub">實際損益＝未實現＋已實現＋累計淨股息－已繳房貸利息；手續費與證交稅已含在成本裡。</p>`
        : '<p class="sub">' + (view.owner === 'all' ? '' : escapeHTML(who) + ' ') + '還沒有買進紀錄。</p>'}
      </article>`;
}
window.renderReportCard = renderReportCard;
