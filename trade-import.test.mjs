import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('./trade-import.js', import.meta.url), 'utf8');
const sandbox = {window: {}};
vm.runInNewContext(source, sandbox);
const I = sandbox.window.CashflowImport;
const plain = x => JSON.parse(JSON.stringify(x));
const people = ['小明', '小華'];

test('日期：西元、斜線、民國、八碼都認得，錯日期回傳 null', () => {
  assert.equal(I.parseDate('2026-12-20'), '2026-12-20');
  assert.equal(I.parseDate('2026/1/5'), '2026-01-05');
  assert.equal(I.parseDate('115/12/20'), '2026-12-20');
  assert.equal(I.parseDate('20261220'), '2026-12-20');
  assert.equal(I.parseDate('2026-02-30'), null);
  assert.equal(I.parseDate('昨天'), null);
});

test('CSV 拆欄：引號內的逗號與雙引號', () => {
  assert.deepEqual(plain(I.splitCSV('a,"1,000","說""好"""')), ['a', '1,000', '說"好"']);
});

test('沒標題一行一筆：空白、逗號、Tab 都可以，手續費留空是 null', () => {
  const { rows, errors } = I.parseTrades('2026-12-01 買 0056 1000 36.5\n2026/12/02,賣,00878,500,22.1,20,11,小華\n2026-12-03\t00919\t買進\t2000\t23', { people });
  assert.equal(errors.length, 0);
  assert.deepEqual(plain(rows.map(r => [r.date, r.side, r.code, r.shares, r.price, r.fee, r.tax, r.owner])), [
    ['2026-12-01', 'buy', '0056', 1000, 36.5, null, null, null],
    ['2026-12-02', 'sell', '00878', 500, 22.1, 20, 11, 1],
    ['2026-12-03', 'buy', '00919', 2000, 23, null, null, null],
  ]);
});

test('讀回本工具匯出的 CSV（含配息與 BOM）', () => {
  const csv = '\ufeff類型,日期,持有人,代號,名稱,買賣,股數,成交價,手續費,證交稅,配息總額,補充保費,匯費,入帳金額,備註\r\n'
    + '買賣,2026-11-01,小明,0056,元大高股息,買進,3000,35.2,150,0,,,,,\r\n'
    + '配息,2026-11-20,小華,0056,元大高股息,,3000,,,,2400,0,10,2390,自動\r\n';
  const { rows, errors } = I.parseTrades(csv, { people });
  assert.equal(errors.length, 0);
  assert.equal(rows.length, 2);
  assert.deepEqual(plain(rows[0]), { kind: 'trade', line: 2, date: '2026-11-01', side: 'buy', code: '0056', shares: 3000, price: 35.2, fee: 150, tax: 0, owner: 0 });
  assert.deepEqual(plain(rows[1]), { kind: 'dividend', line: 3, date: '2026-11-20', code: '0056', owner: 1, amount: 2400, premium: 0, wire: 10 });
});

test('券商風格標題：民國日期、千分位、代號後面接名稱', () => {
  const csv = '成交日期,股票代號,買賣別,成交股數,成交單價,手續費,交易稅\n115/12/18,"00878 國泰永續高股息",現股買進,"1,000",22.35,31,0';
  const { rows, errors } = I.parseTrades(csv, { people });
  assert.equal(errors.length, 0);
  assert.deepEqual(plain(rows[0]), { kind: 'trade', line: 2, date: '2026-12-18', side: 'buy', code: '00878', shares: 1000, price: 22.35, fee: 31, tax: 0, owner: null });
});

test('看不懂的行列出行號與原因，其餘照常讀', () => {
  const { rows, errors } = I.parseTrades('2026-12-01 買 0056 1000 36.5\n2026-12-01 借 0056 1000 36.5\n2026-12-01 買 0056 1.5 36.5\n2026-12-01 買 0056 1000 36.5 0 0 阿忠', { people });
  assert.equal(rows.length, 1);
  assert.deepEqual(plain(errors.map(e => e.line)), [2, 3, 4]);
  assert.match(errors[2].reason, /阿忠/);
});

test('重複判斷鍵：同日同人同檔同買賣同股數同價格', () => {
  assert.equal(I.tradeKey({ date: '2026-12-01', code: '0056', side: 'buy', shares: 1000, price: 36.5 }),
    I.tradeKey({ date: '2026-12-01', owner: 0, code: '0056', side: 'buy', shares: '1000', price: '36.5' }));
});
