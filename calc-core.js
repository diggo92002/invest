/* 純計算（不碰畫面）：index.html 與 calc-core.test.mjs 共用，改這裡記得跑 node --test。 */
(function (root) {
  // 二代健保補充保費：每人單筆配息滿 2 萬，整筆扣 2.11%（每人基數上限 1,000 萬）。
  const premiumRate = 0.0211, premiumThreshold = 20000, premiumCap = 10000000;
  // amount＝全部持有人合計的單筆配息，平均分給 holders 人。
  const premiumOf = (amount, holders = 1) =>
    amount / holders >= premiumThreshold ? Math.min(amount / holders, premiumCap) * premiumRate * holders : 0;
  // 每單位配 per 元時，每人最多持有幾股單筆才不滿 2 萬。
  const capShares = per => (per > 0 ? Math.floor((premiumThreshold - 0.01) / per) : null);
  // 打平點：持有股數 × 每單位 × (1 − 2.11%) ≥ 上限股數 × 每單位（壓在上限能領的最多），約扣費前 20,431 元。
  const evenShares = per => { const cap = capShares(per); return cap === null ? null : Math.ceil(cap / (1 - premiumRate) - 1e-9); };
  // good＝不會扣；loss＝虧損區（剛超過一點，扣的比多領的多）；worth＝會扣但持有較划算。
  function zoneOf(shares, per) {
    const cap = capShares(per);
    if (cap === null || shares <= cap) return 'good';
    return shares < evenShares(per) ? 'loss' : 'worth';
  }

  // 收盤資料落後幾個交易日（只算週一到週五，不認得國定假日）。
  // 每日資料台北 18:30 後才更新，所以 19 點前以前一個交易日為「應有的最新日」。
  function staleLag(latest, nowMs) {
    const wk = d => d.getUTCDay() % 6 !== 0, iso = d => d.toISOString().slice(0, 10);
    const want = new Date(nowMs + 8 * 3600e3);
    if (want.getUTCHours() < 19) want.setUTCDate(want.getUTCDate() - 1);
    while (!wk(want)) want.setUTCDate(want.getUTCDate() - 1);
    let lag = 0;
    const d = new Date(latest + 'T00:00:00Z');
    while (iso(d) < iso(want)) { d.setUTCDate(d.getUTCDate() + 1); if (wk(d)) lag++; }
    return lag;
  }

  // 股利再投入分配（單一個人）：items＝[{code, price, yearCap, alloc}]，cur(x)＝這個人目前股數。
  // mode 'far'：離全年上限（金額）最遠的那一檔先買，買到上限再換下一檔。
  // mode 'alloc'：先依配置比例分給各檔（不超過上限），買不下的再用 'far' 補。
  function allocateReinvest(items, budget, cur, mode = 'far') {
    const room = new Map(items.map(x => [x, Math.max(0, x.yearCap - cur(x))])), got = new Map();
    let left = budget;
    const fit = (x, money) => Math.min(room.get(x), Math.floor(Number((money / x.price).toPrecision(12))));
    const buy = (x, n) => { if (n <= 0) return; got.set(x, (got.get(x) || 0) + n); room.set(x, room.get(x) - n); left -= n * x.price; };
    if (mode === 'alloc') {
      const sum = items.reduce((a, x) => a + (x.alloc > 0 ? x.alloc : 0), 0);
      if (sum > 0) items.forEach(x => { if (x.alloc > 0) buy(x, fit(x, Math.min(left, budget * x.alloc / sum))); });
    }
    [...items].sort((a, b) => room.get(b) * b.price - room.get(a) * a.price).forEach(x => buy(x, fit(x, left)));
    const buys = [...got].map(([x, n]) => ({ x, n, cost: n * x.price, after: room.get(x) }));
    return { buys, left: Math.max(0, left), more: [...room.values()].some(r => r > 0) };
  }

  // 綜合所得稅（114 年度級距）。
  const taxBrackets = [[610000, 0.05], [1380000, 0.12], [2770000, 0.2], [5190000, 0.3], [Infinity, 0.4]];
  function incomeTax(x) {
    let t = 0, prev = 0; x = Math.max(0, x);
    for (const [cap, r] of taxBrackets) { if (x > prev) t += (Math.min(x, cap) - prev) * r; prev = cap; }
    return t;
  }
  // 夫妻薪資（元）換算所得淨額（不含股利）：減薪資特別扣除額、免稅額、標準扣除額，再減基本生活費差額。
  // 114 年度：免稅額 9.7 萬（70 歲以上 14.55 萬）、夫妻標準扣除額 26.2 萬、薪資特別扣除額每人 21.8 萬、基本生活費每人 21 萬。
  function otherNetIncome(a, b, family, elders) {
    family = Math.max(2, Math.round(family || 2));
    elders = Math.min(family, Math.max(0, Math.round(elders || 0)));
    const exemption = (family - elders) * 97000 + elders * 145500, standard = 262000;
    const salary = Math.min(a, 218000) + Math.min(b, 218000);
    const basicGap = Math.max(0, family * 210000 - (exemption + standard));
    return a + b - salary - exemption - standard - basicGap;
  }
  // 股利增加的稅（負數＝退稅）：合併計稅（8.5% 抵減，上限 8 萬）與分開計稅 28% 取低。
  function dividendTax(dividends, other) {
    if (!(dividends > 0)) return 0;
    const combined = incomeTax(other + dividends) - incomeTax(other) - Math.min(dividends * 0.085, 80000);
    return Math.min(combined, dividends * 0.28);
  }

  // 可買股數（含買進手續費 0.1425%，最低 20 元）：股數 × 股價 ＋ 手續費 ≤ 預算。
  function buyShares(budget, price, feeRate = 0.001425, minFee = 20) {
    if (!(price > 0) || !(budget > 0)) return 0;
    let n = Math.floor(Number((budget / (price * (1 + feeRate))).toPrecision(15)));
    if (n > 0 && n * price * feeRate < minFee) n = Math.floor(Number(((budget - minFee) / price).toPrecision(15)));
    return Math.max(0, n);
  }
  // 房貸月付金：寬限期 graceMonths 個月只繳利息，之後在剩下的期數本息平均攤還。
  function loanPayments(principal, monthlyRate, n, graceMonths = 0) {
    const g = Math.max(0, Math.min(Math.round(graceMonths), n - 1)), left = n - g;
    const pay = monthlyRate ? principal * monthlyRate / (1 - Math.pow(1 + monthlyRate, -left)) : principal / left;
    return { grace: g, gracePay: principal * monthlyRate, pay };
  }

  root.CashflowCore = { premiumRate, premiumThreshold, premiumCap, premiumOf, capShares, evenShares, zoneOf,
    staleLag, allocateReinvest, taxBrackets, incomeTax, otherNetIncome, dividendTax, buyShares, loanPayments };
})(typeof window !== 'undefined' ? window : globalThis);
