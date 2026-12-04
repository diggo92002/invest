// 「分析」分頁：用試算頁目前的數字做幾種情境，回答「撐不撐得住、會變成怎樣」。
// 讀取主程式的 window.lastCalc（calc() 每次重算時更新）與 $, money, dividendTax, holders。
// 簡化假設：股價不變、配息平均分到每月；補充保費依目前試算的扣費比例；所得稅依當年股利逐年計算。
const insightKey = 'cashflow-insight-v1';
let insightPrefs = { yield: null, birthYear: 1979, retireAge: 60 };
try { insightPrefs = { ...insightPrefs, ...(JSON.parse(localStorage.getItem(insightKey) || '{}') || {}) }; } catch {}
const saveInsight = () => { try { localStorage.setItem(insightKey, JSON.stringify(insightPrefs)); } catch {} };

function insightNetAnnual(gross, c) {
  // 每年淨股息＝股利 −（依目前比例估的補充保費）− 股利所得稅
  const feeRatio = c.divGross > 0 ? c.fees / c.divGross : 0;
  return gross - gross * feeRatio - dividendTax(gross);
}
function insightPayment(principal, monthlyRate, n) {
  return monthlyRate ? principal * monthlyRate * Math.pow(1 + monthlyRate, n) / (Math.pow(1 + monthlyRate, n) - 1) : principal / n;
}
// 長期推估：每月股息扣月付金後，剩的再買（股價不變、殖利率固定）；不夠時賣股補足。
// 抵利：只就（剩餘本金 − 不投入存款）計息，月付金不變。
function insightProject(c, y, years = 30) {
  let H = c.invest, B = c.principal, out = [], netYear = 0, capYear = null;
  for (let m = 1; m <= years * 12; m++) {
    if ((m - 1) % 12 === 0) netYear = insightNetAnnual(H * y, c) / Math.max(1, H * y) || 0; // 當年淨額比例
    const gross = H * y / 12, net = gross * netYear;
    let pay = 0;
    if (B > 0.5) { const i = Math.max(0, B - c.reserve) * c.rate; pay = Math.min(c.pay, B + i); B -= pay - i; }
    H += net - pay;
    if (capYear === null && H * y >= 941176) capYear = Math.ceil(m / 12);
    if (m % 12 === 0) out.push({ year: m / 12, H, B: Math.max(0, B), net: net * 12, gross: H * y, worth: H + c.reserve - Math.max(0, B) });
  }
  return { rows: out, capYear };
}

function renderInsight() {
  const box = $('#page-insight'), c = window.lastCalc;
  if (!box || !c) return;
  const wan = v => (v / 10000).toFixed(v >= 1e7 || v <= -1e7 ? 0 : 1) + ' 萬';
  const pct = v => (v * 100).toFixed(1) + '%';
  const yNow = c.weighted || 0;
  const y = insightPrefs.yield != null ? insightPrefs.yield / 100 : yNow;
  const startYear = (() => { try { const d = JSON.parse(localStorage.getItem('cashflow-ledger-v1') || '{}')?.loan?.date; if (/^\d{4}/.test(d || '')) return +d.slice(0, 4) + (d.slice(5, 7) === '12' ? 1 : 0); } catch {} return new Date().getFullYear() + 1; })();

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

  // 5. 長期推估
  const proj = insightProject(c, y, Math.ceil(c.n / 12) + 5);
  const retireYear = insightPrefs.birthYear + insightPrefs.retireAge, retireIdx = retireYear - startYear + 1;
  const marks = [...new Set([5, 10, 15, 20, 25, Math.ceil(c.n / 12), retireIdx].filter(v => v >= 1 && v <= proj.rows.length))].sort((a, b) => a - b);

  const row = cells => '<tr>' + cells.map(x => '<td>' + x + '</td>').join('') + '</tr>';
  const head = cells => '<tr>' + cells.map(x => '<th>' + x + '</th>').join('') + '</tr>';
  const gapCell = g => '<span class="' + (g >= 0 ? 'up' : 'down') + '">' + (g >= 0 ? '+' : '−') + money(Math.abs(g)) + '</span>';
  const reserveNeed = c.pay * 6;

  box.innerHTML = `
    <section class="summary">
      <div class="metric good"><div class="label">損益兩平殖利率</div><div class="value">${pct(breakEven)}</div><div class="delta">殖利率低於這個，配息就不夠付房貸</div></div>
      <div class="metric"><div class="label">配息可以再少</div><div class="value">${drop > 0 ? pct(drop) : '已不夠'}</div><div class="delta">目前加權 ${pct(yNow)}</div></div>
      <div class="metric"><div class="label">股利用滿 8 萬抵減</div><div class="value">${proj.capYear ? '第 ' + proj.capYear + ' 年' : '試算期間內未達'}</div><div class="delta">約 ${proj.capYear ? startYear + proj.capYear - 1 + ' 年' : '—'}；之後考慮改買成長型</div></div>
      <div class="metric"><div class="label">預備金</div><div class="value">${c.reserve >= reserveNeed ? '足夠' : '差 ' + money(reserveNeed - c.reserve)}</div><div class="delta">建議 6 個月月付金 ${money(reserveNeed)}</div></div>
    </section>
    <div class="ledger-grid">
      <article class="card"><div class="section-head"><div><h2>配息變少時</h2><p class="sub">每月淨配息已扣補充保費與所得稅；月付金 ${money(c.pay)}。</p></div></div>
        <div class="table-wrap"><table class="ledger-table">${head(['殖利率', '每月淨配息', '每月餘額'])}${stressRows.map(r => row([pct(r.v) + (Math.abs(r.v - yNow) < 0.0006 ? '（目前）' : ''), money(r.net), gapCell(r.gap)])).join('')}</table></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>房貸利率上升時</h2><p class="sub">配息維持目前水準（每月淨 ${money(netNow)}）。</p></div></div>
        <div class="table-wrap"><table class="ledger-table">${head(['利率', '月付金', '每月餘額'])}${rateRows.map(r => row([(r.r * 100).toFixed(2) + '%' + (r.r === baseRate ? '（目前）' : ''), money(r.p), gapCell(r.gap)])).join('')}</table></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>股價下跌時（現在）</h2><p class="sub">淨資產＝持股市值＋不投入存款－貸款。股價跌不影響配息是否夠付，但會影響要賣股時的金額。</p></div></div>
        <div class="table-wrap"><table class="ledger-table">${head(['跌幅', '持股市值', '淨資產'])}${dropRows.map(r => row([r.d ? '−' + Math.round(r.d * 100) + '%' : '不跌', money(r.H), gapCell(r.worth)])).join('')}</table></div>
      </article>
      <article class="card"><div class="section-head"><div><h2>長期推估（剩的再投入）</h2><p class="sub">股價不變、殖利率固定；從 ${startYear} 年起算，貸款 ${Math.ceil(c.n / 12)} 年。</p></div></div>
        <div class="insight-form"><label>推估殖利率 <input type="number" id="insYield" step="0.1" min="0" max="30" value="${(y * 100).toFixed(1)}"> %</label><button type="button" class="link-btn" id="insYieldReset">用目前 ${pct(yNow)}</button>
          <label>出生年 <input type="number" id="insBirth" min="1930" max="2010" value="${insightPrefs.birthYear}"></label><label>退休年齡 <input type="number" id="insRetire" min="40" max="80" value="${insightPrefs.retireAge}"></label></div>
        <div class="table-wrap"><table class="ledger-table">${head(['第幾年', '持股市值', '剩餘貸款', '淨資產', '每月淨股息'])}${marks.map(k => { const r = proj.rows[k - 1]; return row([k + '（' + (startYear + k - 1) + '）' + (k === retireIdx ? ' 退休' : '') + (k === Math.ceil(c.n / 12) ? ' 還清' : ''), wan(r.H), wan(r.B), wan(r.worth), money(r.net / 12)]); }).join('')}</table></div>
        <p class="sub">退休那年每月淨股息約 ${retireIdx >= 1 && retireIdx <= proj.rows.length ? money(proj.rows[retireIdx - 1].net / 12) + (holders > 1 ? '（' + holders + ' 人合計）' : '') : '—'}；貸款還清前會先扣月付金，數字是扣月付金前的股息。</p>
      </article>
    </div>
    <p class="sub">以上為試算，不是保證；股價、配息、利率與稅法都可能變動。</p>`;

  const num = v => Number(v);
  $('#insYield').addEventListener('change', e => { const v = num(e.target.value); if (Number.isFinite(v) && v >= 0 && v <= 30) { insightPrefs.yield = v; saveInsight(); renderInsight(); } });
  $('#insYieldReset').addEventListener('click', () => { insightPrefs.yield = null; saveInsight(); renderInsight(); });
  $('#insBirth').addEventListener('change', e => { const v = Math.round(num(e.target.value)); if (v >= 1930 && v <= 2010) { insightPrefs.birthYear = v; saveInsight(); renderInsight(); } });
  $('#insRetire').addEventListener('change', e => { const v = Math.round(num(e.target.value)); if (v >= 40 && v <= 80) { insightPrefs.retireAge = v; saveInsight(); renderInsight(); } });
}
