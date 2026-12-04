import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

// calc-core.js 是瀏覽器腳本（掛在 window.CashflowCore），在沙盒裡執行後取出。
const source = await readFile(new URL('./calc-core.js', import.meta.url), 'utf8');
const sandbox = {window: {}};
vm.runInNewContext(source, sandbox);
const C = sandbox.window.CashflowCore;
const plain = x => JSON.parse(JSON.stringify(x));   // 沙盒裡的陣列跨 realm，先轉成一般物件再比對

test('補充保費：每人單筆滿 2 萬才扣 2.11%，以每人判斷', () => {
  assert.equal(C.premiumOf(19999), 0);
  assert.equal(C.premiumOf(20000), 20000 * 0.0211);
  assert.equal(C.premiumOf(60000, 4), 0);                     // 每人 15,000
  assert.equal(C.premiumOf(80000, 4), 80000 * 0.0211);        // 每人剛好 2 萬
  assert.equal(C.premiumOf(30000000), 10000000 * 0.0211);     // 基數上限 1,000 萬
});

test('上限股數與打平點', () => {
  assert.equal(C.capShares(1), 19999);
  assert.equal(C.capShares(0), null);
  assert.ok(1 * C.capShares(1.72) < 20000 && 1.72 * (C.capShares(1.72) + 1) >= 20000);
  assert.equal(C.evenShares(1), 20431);                       // 上限 19,999 股 ÷ 0.9789 ≈ 20,430.07
  const per = 1.72, even = C.evenShares(per), cap = C.capShares(per);
  assert.ok(even * per * (1 - 0.0211) >= cap * per);          // 打平點扣完不比上限少
  assert.ok((even - 1) * per * (1 - 0.0211) < cap * per);
});

test('三種狀態：不會扣／虧損區／會扣但划算', () => {
  assert.equal(C.zoneOf(19999, 1), 'good');
  assert.equal(C.zoneOf(20000, 1), 'loss');
  assert.equal(C.zoneOf(20430, 1), 'loss');
  assert.equal(C.zoneOf(20431, 1), 'worth');
  assert.equal(C.zoneOf(5000, 0), 'good');                    // 沒有配息資料
});

test('資料過期：只算週一到週五，台北 19 點前以前一個交易日為準', () => {
  const at = t => Date.parse(t + '+08:00');
  assert.equal(C.staleLag('2026-12-03', at('2026-12-04T10:00')), 0);  // 週五早上，週四資料
  assert.equal(C.staleLag('2026-12-03', at('2026-12-04T20:00')), 1);  // 週五晚上應有週五資料
  assert.equal(C.staleLag('2026-12-04', at('2026-12-07T10:00')), 0);  // 週一早上，跨週末
  assert.equal(C.staleLag('2026-12-01', at('2026-12-04T20:00')), 3);
  assert.equal(C.staleLag('2026-12-04', at('2026-12-06T12:00')), 0);  // 週日
});

test('再投入：離上限最遠先買，不超過上限，剩下零頭', () => {
  const a = {code: 'A', price: 10, yearCap: 1000}, b = {code: 'B', price: 20, yearCap: 500};
  const cur = x => ({A: 900, B: 0}[x.code]);                   // A 剩 100 股（1,000 元）、B 剩 500 股（10,000 元）
  const r = C.allocateReinvest([a, b], 12005, cur, 'far');
  assert.deepEqual(plain(r.buys.map(x => [x.x.code, x.n])), [['B', 500], ['A', 100]]);
  assert.equal(r.left, 1005);
  assert.equal(r.more, false);                                 // 兩檔都到上限
  const r2 = C.allocateReinvest([a, b], 5005, cur, 'far');
  assert.deepEqual(plain(r2.buys.map(x => [x.x.code, x.n])), [['B', 250]]);
  assert.equal(r2.left, 5);
  assert.equal(r2.more, true);                                 // 還有空間，只是剩不足一股
});

test('再投入：依配置比例，買不下的補到其他檔', () => {
  const a = {code: 'A', price: 10, yearCap: 1000, alloc: 50}, b = {code: 'B', price: 10, yearCap: 1000, alloc: 50};
  const r = C.allocateReinvest([a, b], 2000, () => 0, 'alloc');
  assert.deepEqual(plain(r.buys.map(x => [x.x.code, x.n])), [['A', 100], ['B', 100]]);
  const full = {...a, yearCap: 30};                             // A 只剩 30 股
  const r2 = C.allocateReinvest([full, b], 2000, () => 0, 'alloc');
  const got = Object.fromEntries(r2.buys.map(x => [x.x.code, x.n]));
  assert.equal(got.A, 30);
  assert.equal(got.B, 170);
  assert.equal(r2.left, 0);
  for (const x of r2.buys) assert.ok(x.after >= 0);
});

test('所得稅：級距、所得淨額、合併與分開計稅取低', () => {
  assert.equal(C.incomeTax(610000), 30500);
  assert.equal(C.incomeTax(1000000), 30500 + 390000 * 0.12);
  // 夫妻各 100 萬、5 人（1 位 70 歲以上）
  const other = C.otherNetIncome(1000000, 1000000, 5, 1);
  assert.equal(other, 2000000 - 436000 - (4 * 97000 + 145500) - 262000 - Math.max(0, 5 * 210000 - (4 * 97000 + 145500 + 262000)));
  assert.equal(C.dividendTax(0, other), 0);
  const d = 200000, tax = C.dividendTax(d, other);
  assert.equal(tax, Math.min(C.incomeTax(other + d) - C.incomeTax(other) - d * 0.085, d * 0.28));
  assert.ok(C.dividendTax(100000, 0) < 0);                     // 所得低時 8.5% 抵減可退稅
  assert.ok(C.dividendTax(5000000, 5000000) <= 5000000 * 0.28); // 高所得時分開計稅封頂
});

test('可買股數含手續費（0.1425%，最低 20 元）', () => {
  const n = C.buyShares(1000000, 50);
  assert.ok(n * 50 * 1.001425 <= 1000000 && (n + 1) * 50 * 1.001425 > 1000000);
  assert.equal(C.buyShares(10000, 50), 199);                  // 手續費 14 元不到 20，以 20 元計：(10000−20)/50
  assert.equal(C.buyShares(0, 50), 0);
  assert.equal(C.buyShares(1000, 0), 0);
});

test('寬限期：先只繳利息，之後在剩下期數攤還', () => {
  const r = 0.024 / 12, P = 7000000;
  const none = C.loanPayments(P, r, 360);
  assert.equal(none.grace, 0);
  assert.ok(Math.abs(none.pay - P * r / (1 - Math.pow(1 + r, -360))) < 1e-6);
  const g = C.loanPayments(P, r, 360, 36);
  assert.equal(g.gracePay, P * r);
  assert.ok(Math.abs(g.pay - P * r / (1 - Math.pow(1 + r, -324))) < 1e-6);
  assert.ok(g.pay > none.pay);                                // 寬限期後月付金變高
  assert.equal(C.loanPayments(P, 0, 120, 12).pay, P / 108);   // 零利率
});
