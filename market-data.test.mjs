import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('./market-data.js', import.meta.url), 'utf8');
function setup(handler, saved = '{}', offline = () => false) {
  const requests = [];
  // Serve the data/market.js snapshot from the same fixtures as the live TWSE URLs; a route
  // whose fixture throws is left out of the snapshot, as when the daily job misses it.
  const snapshot = () => {
    const body = {};
    for (const [route, name] of [['prices', 'STOCK_DAY_ALL'], ['yields', 'BWIBBU_ALL']]) {
      try { body[route] = handler('https://openapi.twse.com.tw/v1/exchangeReport/' + name); } catch {}
    }
    return body;
  };
  const window = {};
  const document = {
    createElement: () => ({remove() {}}),
    head: {appendChild(script) {
      requests.push(script.src.split('?')[0]);
      queueMicrotask(() => {
        if (offline()) return script.onerror();
        window.CashflowMarketSnapshot = snapshot();
        script.onload();
      });
    }}
  };
  const sandbox = {
    window, document, localStorage: {getItem: () => saved, setItem: () => {}},
    URL, URLSearchParams, AbortController, setTimeout, clearTimeout,
    fetch: async url => { requests.push(String(url)); if (offline()) throw new Error('Offline'); return {ok: true, json: async () => handler(String(url))}; }
  };
  vm.runInNewContext(source, sandbox);
  return Object.assign(sandbox.window.CashflowMarket, {requests});
}
const fields = ['證券代號', '除息交易日', '收益分配金額 (每1受益權益單位)'];
const fixtures = url => {
  if (url.includes('BWIBBU_ALL')) return [
    {Code: '1101', DividendYield: '2.89', Date: '1151111'},
    {Code: '1216', DividendYield: '-', Date: '1151111'}
  ];
  if (url.includes('STOCK_DAY_ALL')) return [{Code: '0056', ClosingPrice: '40.00', Date: '1151111'}];
  return {stat: 'OK', fields, data: [
    ['0056', '114年11月11日', '10'], // Outside the trailing window.
    ['0056', '115年01月15日', '1.0'],
    ['0056', '115年04月15日', '1.0'],
    ['0056', '115年07月15日', '1.0'],
    ['0056', '115年10月15日', '1.0'],
    ['0056', '115年12月15日', '99'] // Future announcements are excluded.
  ]};
};
const withDividends = rows => url => url.includes('etfDiv') ? {stat: 'OK', fields, data: rows} : fixtures(url);

test('latest closing prices remain available when dividend data fails', async () => {
  const market = setup(url => {
    if (url.includes('STOCK_DAY_ALL')) return [
      {Code:'0056',ClosingPrice:'41.5',Date:'1151112'},
      {Code:'0056',ClosingPrice:'40',Date:'1151111'},
      {Code:'1101',ClosingPrice:'32.1',Date:'1151112'}
    ];
    throw new Error('Dividend service unavailable');
  });
  const result = await market.update(['0056','1101']);
  assert.equal(result.prices['0056'].price,41.5);
  assert.equal(result.prices['0056'].priceDate,'2026-11-12');
  assert.equal(result.prices['1101'].price,32.1);
  assert.equal(Object.keys(result.records).length,0);
});

test('automatic stock lookup uses payment months rather than ex-dividend months', async () => {
  const market=setup(url=>url.includes('finmindtrade')?{status:200,data:[
    {stock_id:'1101',CashEarningsDistribution:1,CashStatutorySurplus:0,CashDividendPaymentDate:'2026-08-15',CashExDividendTradingDate:'2026-07-15'},
    {stock_id:'1101',CashEarningsDistribution:1,CashStatutorySurplus:0,CashDividendPaymentDate:'2025-08-15'},
    {stock_id:'1101',CashEarningsDistribution:1,CashStatutorySurplus:0,CashDividendPaymentDate:'2027-01-15'}
  ]}:fixtures(url));
  const record=await market.lookup('1101');
  assert.deepEqual(Array.from(record.months),[8]);
  assert.ok(Math.abs(record.yield-.0289)<1e-12);
});

test('automatic lookup rejects missing payment dates instead of inventing months', async () => {
  const market=setup(url=>url.includes('finmindtrade')?{status:200,data:[]}:fixtures(url));
  await assert.rejects(market.lookup('1101'),/現金股利發放日/);
});

test('individual yield and trailing ETF yield use official fields and ROC dates', async () => {
  const {records, warnings} = await setup(fixtures).update(['1101', '1216', '0056']);
  assert.ok(Math.abs(records['1101'].yield - .0289) < 1e-12);
  assert.equal(records['1101'].date, '2026-11-11');
  assert.equal(records['0056'].yield, .1);
  assert.equal(records['0056'].date, '2026-11-11');
  assert.equal(records['1216'], undefined);
  assert.ok(warnings.some(w => w.includes('1216')));
});
test('known frequency keeps only the latest N distributions when ex-dates drift', async () => {
  // Last year's November ex-date falls one day inside the strict one-year window: 5 quarters.
  const {records} = await setup(withDividends([
    ['0056', '114年11月12日', '1.0'], ['0056', '115年01月15日', '1.0'], ['0056', '115年04月15日', '1.0'],
    ['0056', '115年07月15日', '1.0'], ['0056', '115年10月15日', '1.0']
  ])).update(['0056'], {'0056': 4});
  assert.equal(records['0056'].yield, .1);
});
test('known frequency still finds a quarter that drifted just past one year', async () => {
  // Only 3 quarters lie strictly inside one year; the 4th is a few days earlier.
  const {records} = await setup(withDividends([
    ['0056', '114年11月05日', '1.0'], ['0056', '115年02月15日', '1.0'],
    ['0056', '115年05月15日', '1.0'], ['0056', '115年08月15日', '1.0']
  ])).update(['0056'], {'0056': 4});
  assert.equal(records['0056'].yield, .1);
});
test('ETF with less than a year of distributions is not annualised', async () => {
  const {records, warnings} = await setup(withDividends([
    ['0056', '115年07月15日', '1.0'], ['0056', '115年10月15日', '1.0']
  ])).update(['0056'], {'0056': 4});
  assert.equal(records['0056'], undefined);
  assert.ok(warnings.some(w => w.includes('2/4')));
});
test('implausibly high yields are rejected', async () => {
  const {records, warnings} = await setup(withDividends([
    ['0056', '115年01月15日', '5'], ['0056', '115年04月15日', '5'],
    ['0056', '115年07月15日', '5'], ['0056', '115年10月15日', '5']
  ])).update(['0056'], {'0056': 4});
  assert.equal(records['0056'], undefined);
  assert.ok(warnings.some(w => w.includes('合理範圍')));
});
test('dividend query starts early enough for the earliest ETF price date', async () => {
  const urls = [];
  await setup(url => {
    urls.push(url);
    if (url.includes('STOCK_DAY_ALL')) return [
      {Code: '0056', ClosingPrice: '40', Date: '1151111'},
      {Code: '00878', ClosingPrice: '20', Date: '1151105'}
    ];
    return fixtures(url);
  }).update(['0056', '00878'], {'0056': 4, '00878': 4});
  const query = new URL(urls.find(url => url.includes('etfDiv'))).searchParams;
  // 往前抓到 3 年前的 1 月 1 日（給選年份用），也涵蓋近一年所需的 2025-10-05 之後。
  assert.equal(query.get('startDate'), '20230101');
  assert.equal(query.get('endDate'), '20261111');
});
test('ETF failure preserves successful individual updates and is reported', async () => {
  const {records, warnings} = await setup(url => {
    if (url.includes('etfDiv')) throw new Error('Network error');
    return fixtures(url);
  }).update(['1101', '0056']);
  assert.ok(Math.abs(records['1101'].yield - .0289) < 1e-12);
  assert.equal(records['0056'], undefined);
  assert.ok(warnings.includes('ETF 配息資料取得失敗'));
});
test('missing ETF distribution amounts are not silently treated as zero', async () => {
  const {records} = await setup(url => {
    const data = fixtures(url);
    if (data.data) data.data[1][2] = '--';
    return data;
  }).update(['0056']);
  assert.equal(records['0056'], undefined);
});
test('complete network failure returns no fabricated updates', async () => {
  const {records, warnings} = await setup(() => {throw new Error('Offline');}).update(['1101', '0056']);
  assert.equal(Object.keys(records).length, 0);
  assert.equal(warnings.length, 2);
});
test('cache rejects invalid yield and date values', () => {
  const records = setup(fixtures, JSON.stringify({
    '1101': {yield: .0289, date: '2026-11-11'},
    '1216': {yield: null, date: '2026-11-11'},
    '0056': {yield: .1, date: '2026-02-30'},
    '00919': {yield: .5, date: '2026-11-11'}
  })).cached();
  assert.deepEqual(Object.keys(records), ['1101']);
});
test('prices and yields share one download of the daily snapshot', async () => {
  const market = setup(() => []);
  await market.update(['1101']);
  assert.deepEqual(Array.from(market.requests), ['data/market.js']);
});
test('a failed snapshot download is retried on the next update', async () => {
  let offline = true;
  const market = setup(fixtures, '{}', () => offline);
  assert.equal(Object.keys((await market.update(['1101'])).records).length, 0);
  offline = false;
  const {records} = await market.update(['1101']);
  assert.ok(Math.abs(records['1101'].yield - .0289) < 1e-12);
  assert.equal(market.requests.length, 2);
});
test('records carry official names and unknown codes are reported', async () => {
  const {records, warnings} = await setup(url => {
    if (url.includes('BWIBBU_ALL')) return [{Code: '2884', Name: '玉山金', DividendYield: '4.10', Date: '1151111'}];
    if (url.includes('STOCK_DAY_ALL')) return [{Code: '0056', Name: '元大高股息', ClosingPrice: '40.00', Date: '1151111'}];
    return fixtures(url);
  }).update(['2884', '9999', '0056', '00999'], {'0056': 4});
  assert.equal(records['2884'].name, '玉山金');
  assert.equal(records['0056'].name, '元大高股息');
  assert.ok(warnings.includes('9999 查無上市資料（可能為上櫃或代號錯誤）'));
  assert.ok(warnings.includes('00999 查無上市資料（可能為上櫃或代號錯誤）'));
});
test('ETF dividends accept the newer {status: "ok"} response format', async () => {
  const {records} = await setup(url => {
    if (!url.includes('etfDiv')) return fixtures(url);
    const {stat, ...rest} = fixtures(url);
    return {...rest, status: 'ok'};
  }).update(['0056'], {'0056': 4});
  assert.equal(records['0056'].yield, .1);
});
test('ETF records keep each actual distribution with its payment date', async () => {
  const payFields = [...fields, '收益分配發放日'];
  const {records} = await setup(url => url.includes('etfDiv') ? {stat: 'OK', fields: payFields, data: [
    ['0056', '115年01月15日', '0.8', '115年02月10日'], ['0056', '115年04月15日', '1.2', '115年05月12日'],
    ['0056', '115年07月15日', '0.9', '115年08月11日'], ['0056', '115年10月15日', '1.1', '115年11月10日']
  ]} : fixtures(url)).update(['0056'], {'0056': 4});
  assert.deepEqual(JSON.parse(JSON.stringify(records['0056'].payouts.map(p => [p.payDate, p.amount]))),
    [['2026-02-10', .8], ['2026-05-12', 1.2], ['2026-08-11', .9], ['2026-11-10', 1.1]]);
  assert.ok(Math.abs(records['0056'].yield - .1) < 1e-12);
});
test('ETF records list complete past years for the year picker', async () => {
  const {records} = await setup(withDividends([
    ['0056', '113年01月15日', '0.5'], ['0056', '113年04月15日', '0.5'], ['0056', '113年07月15日', '0.5'], ['0056', '113年10月15日', '0.5'],
    ['0056', '114年04月15日', '0.7'], ['0056', '114年07月15日', '0.7'], // 2025 只有 2 次：不完整，不列
    ['0056', '115年01月15日', '1.0'], ['0056', '115年04月15日', '1.0'], ['0056', '115年07月15日', '1.0'], ['0056', '115年10月15日', '1.0']
  ])).update(['0056'], {'0056': 4});
  const y = records['0056'].yearly;
  assert.deepEqual(JSON.parse(JSON.stringify(Object.keys(y))), ['2024']);
  assert.deepEqual(JSON.parse(JSON.stringify(y['2024'].map(p => p.amount))), [.5, .5, .5, .5]);
  assert.ok(Math.abs(records['0056'].yield - .1) < 1e-12); // 近一年不受影響
});
