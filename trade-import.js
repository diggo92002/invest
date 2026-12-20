/* 批次輸入／CSV 匯入的解析（不碰畫面）：ledger.js 與 trade-import.test.mjs 共用，改這裡記得跑 node --test。
   吃三種格式：
   1. 本工具「匯出 Excel（CSV）」的檔案（買賣與配息都會讀回來）。
   2. 有標題列的 CSV（券商對帳單等）：認得 日期／成交日期、代號／股票代號、買賣／買賣別、股數／成交股數、成交價 等欄名。
   3. 沒有標題、一行一筆：日期 買/賣 代號 股數 成交價 [手續費] [證交稅] [持有人]，用逗號、Tab 或空白分隔。 */
(function (root) {
  // 一行 CSV 拆欄：支援雙引號包住的欄位（裡面可有逗號、"" 代表一個 "）。
  function splitCSV(line) {
    const out = []; let cur = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out.map(s => s.trim());
  }
  const splitLine = line => (line.includes(',') ? splitCSV(line) : line.includes('\t') ? line.split('\t').map(s => s.trim()) : line.trim().split(/\s+/));

  // 日期：2026-12-20、2026/12/20、20261220、民國 115/12/20 都轉成 2026-12-20。
  function parseDate(text) {
    const s = String(text || '').trim();
    let m = s.match(/^(\d{2,4})[-/.](\d{1,2})[-/.](\d{1,2})$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    let y = +m[1]; const mo = +m[2], d = +m[3];
    if (y < 1000) y += 1911; // 民國年
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
    return date.toISOString().slice(0, 10);
  }
  // 數字：去掉千分位逗號、$、元；空白回傳 null（代表沒填）。
  function parseNum(text) {
    const s = String(text ?? '').replace(/[,，$元\s]/g, '');
    if (s === '' || s === '-' || s === '—') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  function parseSide(text) {
    const s = String(text || '').trim().toLowerCase();
    if (/^(買|買進|買入|現買|現股買進|普買|零買|定期定額|定額|b|buy)$/.test(s) || /買/.test(s)) return 'buy';
    if (/^(賣|賣出|現賣|現股賣出|普賣|零賣|s|sell)$/.test(s) || /賣/.test(s)) return 'sell';
    return null;
  }
  const codeOf = text => {
    const s = String(text || '').trim().toUpperCase().replace(/^=?"?|"$/g, '');
    const m = s.match(/^([0-9]{4,6}[A-Z]?)(?:\s|$|[^0-9A-Z])/) || s.match(/^([0-9]{4,6}[A-Z]?)$/);
    return m ? m[1] : null;
  };

  // 欄名對照：第一個符合的欄名就用那一欄。
  const headerAliases = {
    kind: ['類型'],
    date: ['日期', '成交日期', '交易日期', '交割日期', '入帳日'],
    owner: ['持有人', '帳戶', '戶名'],
    code: ['代號', '股票代號', '證券代號', '商品代號', '代碼'],
    side: ['買賣', '買賣別', '交易類別', '交易別', '類別'],
    shares: ['股數', '成交股數', '成交數量', '數量'],
    price: ['成交價', '成交單價', '成交價格', '價格', '單價'],
    fee: ['手續費'],
    tax: ['證交稅', '交易稅'],
    amount: ['配息總額'],
    premium: ['補充保費'],
    wire: ['匯費'],
  };
  function headerMap(cells) {
    const map = {};
    Object.entries(headerAliases).forEach(([key, names]) => {
      for (const name of names) { const i = cells.findIndex(c => c.replace(/\s/g, '') === name); if (i >= 0) { map[key] = i; break; } }
    });
    return map.date != null && map.code != null && (map.shares != null || map.amount != null) ? map : null;
  }

  // people＝持有人名單；持有人欄填名字或第幾人（1 起算）。認不得的回傳 null，由畫面用預設持有人。
  function ownerIndex(text, people) {
    const s = String(text || '').trim(); if (!s) return null;
    const i = people.findIndex(p => p === s);
    if (i >= 0) return i;
    const n = Number(s.replace(/^持有人\s*/, ''));
    return Number.isInteger(n) && n >= 1 && n <= people.length ? n - 1 : undefined;
  }

  function parseTrades(text, { people = [] } = {}) {
    const lines = String(text || '').replace(/^\ufeff/, '').split(/\r?\n/);
    const rows = [], errors = [];
    let map = null;
    lines.forEach((raw, idx) => {
      const lineNo = idx + 1, line = raw.trim();
      if (!line || line.startsWith('#')) return;
      const cells = splitLine(line);
      const asHeader = headerMap(cells);
      if (asHeader) { map = asHeader; return; }
      const fail = reason => errors.push({ line: lineNo, text: line, reason });
      let r;
      if (map) {
        const at = key => (map[key] != null ? cells[map[key]] : '');
        r = { kind: at('kind'), date: at('date'), owner: at('owner'), code: at('code'), side: at('side'), shares: at('shares'), price: at('price'), fee: at('fee'), tax: at('tax'), amount: at('amount'), premium: at('premium'), wire: at('wire') };
      } else {
        // 沒標題：日期 買/賣 代號 股數 成交價 [手續費] [證交稅] [持有人]；買賣和代號順序可對調。
        let [date, a, b, shares, price, fee, tax, ...rest] = cells;
        if (parseSide(b) && !parseSide(a)) [a, b] = [b, a];
        r = { kind: '', date, side: a, code: b, shares, price, fee, tax, owner: rest.join(' ') };
      }
      const date = parseDate(r.date);
      if (!date) return fail('日期看不懂（例如 2026-12-20 或 115/12/20）');
      const code = codeOf(r.code);
      if (!code) return fail('代號看不懂（例如 0056）');
      const owner = ownerIndex(r.owner, people);
      if (owner === undefined) return fail('持有人「' + r.owner + '」不在設定頁的名單裡');
      if (String(r.kind).trim() === '配息') {
        const amount = parseNum(r.amount);
        if (!(amount > 0)) return fail('配息總額要大於 0');
        const premium = parseNum(r.premium), wire = parseNum(r.wire);
        if (Number.isNaN(premium) || Number.isNaN(wire)) return fail('補充保費或匯費不是數字');
        return rows.push({ kind: 'dividend', line: lineNo, date, code, owner, amount, premium, wire });
      }
      const side = parseSide(r.side);
      if (!side) return fail('看不出是買進還是賣出');
      const shares = parseNum(r.shares), price = parseNum(r.price), fee = parseNum(r.fee), tax = parseNum(r.tax);
      if (!(shares > 0) || !Number.isInteger(shares)) return fail('股數要是正整數（1 張＝1000 股）');
      if (!(price > 0)) return fail('成交價要大於 0');
      if (Number.isNaN(fee) || (fee != null && fee < 0)) return fail('手續費不是數字');
      if (Number.isNaN(tax) || (tax != null && tax < 0)) return fail('證交稅不是數字');
      rows.push({ kind: 'trade', line: lineNo, date, side, code, shares, price, fee, tax, owner });
    });
    return { rows, errors };
  }

  // 同一天、同一人、同代號、同買賣、同股數、同價格視為重複（重匯同一份檔案不會加兩次）。
  const tradeKey = t => [t.date, t.owner || 0, t.code, t.side, Number(t.shares), Number(t.price)].join('|');
  const dividendKey = x => [x.date, x.owner || 0, x.code].join('|');

  root.CashflowImport = { splitCSV, parseDate, parseNum, parseSide, parseTrades, tradeKey, dividendKey };
})(typeof window !== 'undefined' ? window : globalThis);
