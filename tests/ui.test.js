// 画面表示のうち、ブラウザに触れない純粋な関数のテスト。
// 実行: node --test
//
// app.js はブラウザ用の1ファイルで、読み込んだ時点で localStorage や document を使うため、
// そのまま require できない。ここではソースから対象の関数だけを取り出して評価している。
// （app.js の起動処理を書き換えずに、実物のコードを検証するため）
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function pickFunction(name) {
  // 関数宣言から、行頭の閉じ括弧までを取り出す
  const re = new RegExp('^function ' + name + '\\([\\s\\S]*?^\\}', 'm');
  const m = SRC.match(re);
  assert.ok(m, `app.js に function ${name} が見つかりません`);
  return m[0];
}

const load = new Function(
  'state', 'window',
  pickFunction('fmtDateJP') + '\n' +
  pickFunction('aiPickWhenText') + '\n' +
  pickFunction('splitUrlFromText') + '\n' +
  pickFunction('todoEvents') + '\n' +
  'const REPEAT_MAX = 20;\n' +
  pickFunction('newId') + '\n' +
  pickFunction('addDaysStr') + '\n' +
  pickFunction('addMonthsStr') + '\n' +
  pickFunction('daysBetweenStr') + '\n' +
  pickFunction('isDailyOnSpan') + '\n' +
  pickFunction('expandRepeat') + '\n' +
  "const REPEAT_LABELS = { daily: '毎日', weekly: '毎週', biweekly: '隔週', monthly: '毎月' };\n" +
  pickFunction('aiRepeatOf') + '\n' +
  pickFunction('aiRepeatText') + '\n' +
  'return { fmtDateJP, aiPickWhenText, splitUrlFromText, todoEvents, expandRepeat, aiRepeatOf, aiRepeatText };'
);

// todoEvents は state.events を見るため、テスト用の入れ物を渡す
const state = { events: [] };
const { fmtDateJP, aiPickWhenText, splitUrlFromText, todoEvents, expandRepeat, aiRepeatOf, aiRepeatText } = load(state, globalThis);

test('expandRepeat: 毎週×4回は7日ずつ、1件目だけ元のID', () => {
  const ev = { id: 'orig', '開始日': '2026-11-03', '終了日': '2026-11-03', 'タイトル': 'x' };
  const list = expandRepeat(ev, 'weekly', 4);
  assert.deepStrictEqual(list.map((e) => e['開始日']), ['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24']);
  assert.strictEqual(list[0].id, 'orig');
  assert.strictEqual(new Set(list.map((e) => e.id)).size, 4);
});

test('expandRepeat: 期間のある予定は日数を保ち、月またぎ・年またぎもずれない', () => {
  const ev = { id: 'a', '開始日': '2026-12-30', '終了日': '2027-01-01' };
  const list = expandRepeat(ev, 'biweekly', 2);
  assert.strictEqual(list[1]['開始日'], '2027-01-13');
  assert.strictEqual(list[1]['終了日'], '2027-01-15');
});

test('expandRepeat: 毎月31日は短い月で月末に寄せ、次の月で31日に戻る', () => {
  const ev = { id: 'a', '開始日': '2026-01-31', '終了日': '2026-01-31' };
  const days = expandRepeat(ev, 'monthly', 4).map((e) => e['開始日']);
  assert.deepStrictEqual(days, ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
});

test('expandRepeat: しない・1回・上限超えの扱い', () => {
  const ev = { id: 'a', '開始日': '2026-11-03', '終了日': '2026-11-03' };
  assert.strictEqual(expandRepeat(ev, 'none', 5).length, 1);
  assert.strictEqual(expandRepeat(ev, 'daily', 1).length, 1);
  assert.strictEqual(expandRepeat(ev, 'daily', 99).length, 20);
});

test('expandRepeat: 期間のある予定に毎日は付けない（帯が重なるため1件のまま）', () => {
  const ev = { id: 'a', '開始日': '2026-11-05', '終了日': '2026-11-24' };
  assert.strictEqual(expandRepeat(ev, 'daily', 4).length, 1);
  assert.strictEqual(expandRepeat(ev, 'weekly', 4).length, 4);
  assert.strictEqual(expandRepeat({ id: 'b', '開始日': '2026-11-05', '終了日': '2026-11-05' }, 'daily', 4).length, 4);
});

test('aiRepeatOf: 期間のある予定の毎日は繰り返しなし扱い', () => {
  const rep = { '種類': 'daily', '回数': 4 };
  assert.strictEqual(aiRepeatOf({ '開始日': '2026-11-05', '終了日': '2026-11-24', '繰り返し': rep }), null);
  assert.deepStrictEqual(aiRepeatOf({ '開始日': '2026-11-05', '終了日': '2026-11-05', '繰り返し': rep }), { kind: 'daily', count: 4 });
});

test('fmtDateJP: 月日と曜日を出す', () => {
  assert.strictEqual(fmtDateJP('2026-09-01'), '9/1(火)');
  assert.strictEqual(fmtDateJP('2026-08-21'), '8/21(金)');
});

test('aiPickWhenText: 時刻ありの1日の予定', () => {
  // 印西市のページから読み取った実例
  const ev = {
    '開始日': '2026-09-01', '終了日': '2026-09-01',
    '終日': 'OFF', '開始時刻': '18:30', '終了時刻': '20:30',
  };
  assert.strictEqual(aiPickWhenText(ev), '9/1(火) 18:30〜20:30');
});

test('aiPickWhenText: 終日の予定は「終日」と出す', () => {
  const ev = { '開始日': '2026-08-21', '終了日': '2026-08-21', '終日': 'ON', '開始時刻': '', '終了時刻': '' };
  assert.strictEqual(aiPickWhenText(ev), '8/21(金) 終日');
});

test('aiPickWhenText: 複数日にまたがる予定は期間で出す', () => {
  const ev = { '開始日': '2026-09-01', '終了日': '2026-09-03', '終日': 'ON' };
  assert.strictEqual(aiPickWhenText(ev), '9/1(火)〜9/3(木) 終日');
});

test('aiPickWhenText: 終了時刻が無ければ開始時刻だけ出す', () => {
  const ev = { '開始日': '2026-09-01', '終日': 'OFF', '開始時刻': '18:30', '終了時刻': '' };
  assert.strictEqual(aiPickWhenText(ev), '9/1(火) 18:30');
});

test('aiPickWhenText: 終日OFFなのに時刻が無ければ「終日」と出す', () => {
  // AIの読み取り結果は欠けることがあるので、空の時間が表示されないこと
  const ev = { '開始日': '2026-09-01', '終日': 'OFF', '開始時刻': '', '終了時刻': '' };
  assert.strictEqual(aiPickWhenText(ev), '9/1(火) 終日');
});

test('aiPickWhenText: 終了日が無ければ開始日と同じ扱いにする', () => {
  const ev = { '開始日': '2026-09-01', '終日': 'ON' };
  assert.strictEqual(aiPickWhenText(ev), '9/1(火) 終日');
});

// --- 文章欄にURLを貼られたときの拾い上げ ---

const PAGE = 'https://www.city.inzai.lg.jp/0000022254.html';

test('splitUrlFromText: 文章欄にURLだけ貼られたら、URLとして扱う', () => {
  // URLを文章として渡すと、AIがURLをタイトルにして今日の日付を当ててしまう
  const r = splitUrlFromText(PAGE, '');
  assert.strictEqual(r.url, PAGE);
  assert.strictEqual(r.text, '');
});

test('splitUrlFromText: 文章とURLが混ざっていれば、両方を活かす', () => {
  const r = splitUrlFromText(`このお知らせを登録して ${PAGE}`, '');
  assert.strictEqual(r.url, PAGE);
  assert.strictEqual(r.text, 'このお知らせを登録して');
});

test('splitUrlFromText: URL欄が埋まっていれば文章には手を触れない', () => {
  const r = splitUrlFromText(`${PAGE} を見て`, 'https://example.com/a');
  assert.strictEqual(r.url, 'https://example.com/a');
  assert.strictEqual(r.text, `${PAGE} を見て`);
});

test('splitUrlFromText: URLが無ければそのまま返す', () => {
  const r = splitUrlFromText('来週金曜の10時から歯医者', '');
  assert.strictEqual(r.url, '');
  assert.strictEqual(r.text, '来週金曜の10時から歯医者');
});

test('splitUrlFromText: 全角スペースで区切られていてもURLを切り出す', () => {
  const r = splitUrlFromText(`${PAGE}　これを登録`, '');
  assert.strictEqual(r.url, PAGE);
  assert.strictEqual(r.text, 'これを登録');
});

test('splitUrlFromText: 空でも落ちない', () => {
  assert.deepStrictEqual(splitUrlFromText('', ''), { text: '', url: '' });
  assert.deepStrictEqual(splitUrlFromText(null, ''), { text: null, url: '' });
});

// --- やること（要対応の予定） ---

test('todoEvents: 印の付いた予定だけを拾う', () => {
  state.events = [
    { id: '1', 'タイトル': '申込', '開始日': '2026-09-01', '要対応': 'ON' },
    { id: '2', 'タイトル': 'ただの予定', '開始日': '2026-09-02', '要対応': 'OFF' },
    { id: '3', 'タイトル': '印なし', '開始日': '2026-09-03' },
  ];
  const out = todoEvents();
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].id, '1');
});

test('todoEvents: 期限が近い順に並べる', () => {
  // 締切が迫っているものほど上に来ないと、一覧の意味がない
  state.events = [
    { id: 'c', '開始日': '2026-12-01', '要対応': 'ON' },
    { id: 'a', '開始日': '2026-08-21', '要対応': 'ON' },
    { id: 'b', '開始日': '2026-09-08', '要対応': 'ON' },
  ];
  assert.deepStrictEqual(todoEvents().map((e) => e.id), ['a', 'b', 'c']);
});

test('todoEvents: 期限が過ぎたものは先頭に来る', () => {
  // 取りこぼしに気づけるよう、過ぎたものを隠さず一番上に置く
  state.events = [
    { id: 'future', '開始日': '2026-12-01', '要対応': 'ON' },
    { id: 'overdue', '開始日': '2026-07-01', '要対応': 'ON' },
  ];
  assert.strictEqual(todoEvents()[0].id, 'overdue');
});

test('todoEvents: 印が1つも無ければ空', () => {
  state.events = [{ id: '1', '開始日': '2026-09-01', '要対応': 'OFF' }];
  assert.deepStrictEqual(todoEvents(), []);
  state.events = [];
  assert.deepStrictEqual(todoEvents(), []);
});

test('todoEvents: 元の配列を並べ替えない', () => {
  // state.events の順番が変わると、カレンダーの表示に影響する
  state.events = [
    { id: 'c', '開始日': '2026-12-01', '要対応': 'ON' },
    { id: 'a', '開始日': '2026-08-21', '要対応': 'ON' },
  ];
  todoEvents();
  assert.deepStrictEqual(state.events.map((e) => e.id), ['c', 'a']);
});

// ---------- 保存まわり ----------
// サーバーには保存できたのに、端末側の都合で「エラー」と表示されていた不具合の再発防止

test('isSameSavedEvent: 送った内容と同じ行なら保存済みとみなす', () => {
  const { isSameSavedEvent } = new Function(pickFunction('isSameSavedEvent') + '\nreturn { isSameSavedEvent };')();
  const sent = {
    id: 'ca02', 'タイトル': 'CBIポスター作り', '開始日': '2026-10-04', '終了日': '2026-10-04',
    '開始時刻': '08:30', 'メンバー': 'b5b9', 'メモ': 'パレットII',
  };
  // スプレッドシートから返る時刻は先頭の0が落ちることがある
  const saved = { ...sent, '開始時刻': '8:30', '更新日時': '2026-09-28 22:58:44' };
  assert.strictEqual(isSameSavedEvent(saved, sent), true);
  assert.strictEqual(isSameSavedEvent({ ...saved, id: 'other' }, sent), false);
  // 編集前の行が残っているだけ（メモが古い）なら保存できていない
  assert.strictEqual(isSameSavedEvent({ ...saved, 'メモ': '' }, sent), false);
  assert.strictEqual(isSameSavedEvent(undefined, sent), false);
});

test('applyData: 端末の保存領域がいっぱいでも例外を出さず、データは反映する', () => {
  const removed = [];
  const fullStorage = {
    setItem() { throw new Error('QuotaExceededError'); },
    removeItem(k) { removed.push(k); },
  };
  const st = { members: [], events: [], settings: {} };
  const { applyData } = new Function('state', 'localStorage', 'LS_CACHE',
    "const ORDER_SOURCE = 'orderprogress';\n" + pickFunction('isOrderEvent') + '\n' + pickFunction('isOrderSumEvent') + '\n' +
    pickFunction('applyData') + '\nreturn { applyData };')(st, fullStorage, 'famcal_cache');
  assert.doesNotThrow(() => applyData({ events: [{ id: 'a' }] }));
  assert.deepStrictEqual(st.events, [{ id: 'a' }]);
  // 古い控えは消しておく
  assert.deepStrictEqual(removed, ['famcal_cache']);
});

test('aiRepeatOf: 使える繰り返しだけ通し、不正な値・1回・null は捨てる', () => {
  assert.deepStrictEqual(aiRepeatOf({ '繰り返し': { '種類': 'weekly', '回数': 8 } }), { kind: 'weekly', count: 8 });
  assert.deepStrictEqual(aiRepeatOf({ '繰り返し': { '種類': 'daily', '回数': '5' } }), { kind: 'daily', count: 5 });
  assert.strictEqual(aiRepeatOf({ '繰り返し': { '種類': 'weekly', '回数': 1 } }), null);
  assert.strictEqual(aiRepeatOf({ '繰り返し': { '種類': 'yearly', '回数': 4 } }), null);
  assert.strictEqual(aiRepeatOf({ '繰り返し': null }), null);
  assert.strictEqual(aiRepeatOf({}), null);
  assert.strictEqual(aiRepeatOf({ '繰り返し': { '種類': 'weekly', '回数': 99 } }).count, 20);
});

test('aiRepeatText: 種類・回数・最初と最後の日を出す', () => {
  const ev = { '開始日': '2026-11-10', '終了日': '2026-11-10', '繰り返し': { '種類': 'weekly', '回数': 8 } };
  assert.strictEqual(aiRepeatText(ev), '毎週・全8回（11/10(火)〜12/29(火)）');
  assert.strictEqual(aiRepeatText({ '開始日': '2026-11-10' }), '');
});

test('findDuplicateEvent: 同じタイトルと日付の別IDを見つける（空白のゆれは無視・自分自身は除く）', () => {
  const { findDuplicateEvent } = new Function(pickFunction('findDuplicateEvent') + '\nreturn { findDuplicateEvent };')();
  const events = [{ id: 'a', 'タイトル': '竹中敏雄　逝去', '開始日': '2026-09-09' }];
  assert.strictEqual(findDuplicateEvent(events, { id: 'b', 'タイトル': '竹中敏雄 逝去', '開始日': '2026-09-09' }).id, 'a');
  assert.strictEqual(findDuplicateEvent(events, { id: 'a', 'タイトル': '竹中敏雄　逝去', '開始日': '2026-09-09' }), null);
  assert.strictEqual(findDuplicateEvent(events, { id: 'b', 'タイトル': '竹中敏雄　逝去', '開始日': '2026-09-10' }), null);
});

test('countHiddenEvents: 担当が全員隠れている予定だけ数える（一部だけ隠れ・祝日・期間外は数えない）', () => {
  const { countHiddenEvents } = new Function(
    "const HOLIDAY_MEMBER = '__holiday__';\nconst ORDER_SOURCE = 'orderprogress';\n" +
    pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' +
    pickFunction('countHiddenEvents') + '\nreturn { countHiddenEvents };')();
  const hidden = new Set(['x', 'y']);
  const ev = (m, d, e) => ({ 'メンバー': m, '開始日': d, '終了日': e || d });
  const events = [
    ev('x,y', '2026-09-09'),          // 全員隠れ → 数える
    ev('x,z', '2026-09-10'),          // zは見える → 数えない
    ev('__holiday__', '2026-09-21'),  // 祝日 → 数えない
    ev('x', '2026-10-01'),            // 期間外 → 数えない
    ev('y', '2026-08-30', '2026-09-02'), // 期間にかかる → 数える
    ev('', '2026-09-05'),             // 担当なし → 数えない
  ];
  assert.strictEqual(countHiddenEvents(events, hidden, '2026-09-01', '2026-09-31'), 2);
  assert.strictEqual(countHiddenEvents(events, new Set(), '2026-09-01', '2026-09-31'), 0);
});

// ---------- 受注（オーダー進捗から自動で入る予定）----------

const loadOrder = () => new Function(
  "const HOLIDAY_MEMBER = '__holiday__';\nconst ORDER_SOURCE = 'orderprogress';\n" +
  pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' +
  pickFunction('privateFirst') + '\n' + pickFunction('countHiddenEvents') + '\n' +
  pickFunction('todayOrderEvents') + '\n' +
  'return { isOrderEvent, privateFirst, countHiddenEvents, todayOrderEvents };')();

test('isOrderEvent: 取込元が orderprogress の予定だけが受注（Googleカレンダー取込・手入力・空は違う）', () => {
  const { isOrderEvent } = loadOrder();
  assert.strictEqual(isOrderEvent({ '取込元': 'orderprogress' }), true);
  assert.strictEqual(isOrderEvent({ '取込元': 'gcal' }), false);
  assert.strictEqual(isOrderEvent({ '取込元': '' }), false);
  assert.strictEqual(isOrderEvent({}), false);
  assert.strictEqual(isOrderEvent(undefined), false);
});

test('privateFirst: 私的な予定を先に・受注を後ろに並べ、同じグループの中の順は保つ', () => {
  const { privateFirst } = loadOrder();
  const p = (id) => ({ id, '取込元': '' });
  const o = (id) => ({ id, '取込元': 'orderprogress' });
  const out = privateFirst([o('o1'), p('p1'), o('o2'), p('p2'), { id: 'g', '取込元': 'gcal' }]);
  assert.deepStrictEqual(out.map((e) => e.id), ['p1', 'p2', 'g', 'o1', 'o2']);
  // 受注が無いときは入力と同じ順（月表示の段の割り当てが従来と変わらない）
  const only = [p('a'), p('b'), p('c')];
  assert.deepStrictEqual(privateFirst(only).map((e) => e.id), ['a', 'b', 'c']);
});

test('countHiddenEvents: 受注は担当が隠れていても数えない（受注は専用の切替があるため）', () => {
  const { countHiddenEvents } = loadOrder();
  const events = [
    { 'メンバー': 'x', '開始日': '2026-09-09', '終了日': '2026-09-09', '取込元': 'orderprogress' },
    { 'メンバー': 'x', '開始日': '2026-09-09', '終了日': '2026-09-09', '取込元': '' },
  ];
  assert.strictEqual(countHiddenEvents(events, new Set(['x']), '2026-09-01', '2026-09-31'), 1);
});

test('nextOrdersMode: 通常 → 受注だけ → 受注を隠す → 通常 と一巡する', () => {
  const { nextOrdersMode } = new Function(pickFunction('nextOrdersMode') + '\nreturn { nextOrdersMode };')();
  assert.strictEqual(nextOrdersMode('show'), 'only');
  assert.strictEqual(nextOrdersMode('only'), 'off');
  assert.strictEqual(nextOrdersMode('off'), 'show');
});

test('isEventVisible: 受注だけ／通常／受注を隠す の3状態で、私的な予定・祝日・受注の出方が変わる', () => {
  const make = (state) => new Function('state',
    "const HOLIDAY_MEMBER = '__holiday__';\nconst ORDER_SOURCE = 'orderprogress';\nconst LECTURE_SOURCE = 'lecture';\n" +
    pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' + pickFunction('isLectureEvent') + '\n' +
    pickFunction('isEventVisible') + '\nreturn isEventVisible;')(state);
  const lecture = { 'メンバー': '', '取込元': 'lecture' };   // 講師謝礼の入金（受注と同じ扱い・2026-12-11）
  const order = { 'メンバー': 'yu', '取込元': 'orderprogress' };
  const priv = { 'メンバー': 'yu', '取込元': '' };
  const other = { 'メンバー': 'chie', '取込元': '' };
  const noOwner = { 'メンバー': '', '取込元': '' };
  const holiday = { 'メンバー': '__holiday__', '取込元': 'gcal' };

  // 受注だけ: 受注以外は全部出ない（祝日・担当なしも）。家族を隠していても受注は出る
  const only = make({ ordersMode: 'only', showHolidays: true, hidden: new Set(['yu']) });
  assert.strictEqual(only(order), true, '受注だけ: ゆうきを隠していても受注は出る');
  assert.strictEqual(only(priv), false);
  assert.strictEqual(only(other), false);
  assert.strictEqual(only(noOwner), false);
  assert.strictEqual(only(holiday), false, '受注だけ: 祝日も出ない');

  // 通常: 従来どおり（家族の絞り込みと祝日の切替が効く）
  const show = make({ ordersMode: 'show', showHolidays: true, hidden: new Set(['chie']) });
  assert.strictEqual(show(order), true);
  assert.strictEqual(show(priv), true);
  assert.strictEqual(show(other), false);
  assert.strictEqual(show(noOwner), true);
  assert.strictEqual(show(holiday), true);

  // 受注を隠す: 受注だけが消える
  const off = make({ ordersMode: 'off', showHolidays: true, hidden: new Set() });
  assert.strictEqual(off(order), false);
  assert.strictEqual(off(priv), true);

  // 講師謝礼の入金: 受注だけで出る・通常で出る・受注を隠すで消える
  assert.strictEqual(only(lecture), true);
  assert.strictEqual(show(lecture), true);
  assert.strictEqual(off(lecture), false);
});

// ---------- 受注の状態（相談だけ・返事待ちは黄色）----------

// app.js の1行の const を取り出す（テストと本体で語彙がずれないように、複製せず実物を読む）
function pickConst(name) {
  const m = SRC.match(new RegExp('^const ' + name + ' = .*;$', 'm'));
  assert.ok(m, `app.js に const ${name} が見つかりません`);
  return m[0];
}

const loadWait = (state) => new Function('state',
  "const HOLIDAY_MEMBER = '__holiday__';\nconst ORDER_SOURCE = 'orderprogress';\n" +
  pickConst('ORDER_WAITING_STATUSES') + '\n' + pickConst('ORDER_WAITING_COLOR') + '\n' +
  pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' +
  pickFunction('orderStatus') + '\n' + pickFunction('isWaitingOrder') + '\n' +
  pickFunction('memberById') + '\n' + pickFunction('eventColors') + '\n' +
  pickConst('ABSENT_COLOR') + '\n' + pickFunction('isAbsentEvent') + '\n' +
  pickFunction('eventBackground') + '\n' + pickFunction('orderBackground') + '\n' +
  'return { orderStatus, isWaitingOrder, orderBackground, ORDER_WAITING_COLOR };')(state);

const ordEv = (status, extra) => Object.assign({
  'メンバー': 'yu', '取込元': 'orderprogress',
  'メモ': `品名: ロングウォレット\nステータス: ${status}\nサイズ: 革小物\n進捗ページ: https://example.com/`,
}, extra || {});

test('orderStatus: メモの「ステータス: ○○」を読む（全角コロン・CRLF・無しにも対応）', () => {
  const { orderStatus } = loadWait({ members: [] });
  assert.strictEqual(orderStatus(ordEv('相談受付')), '相談受付');
  assert.strictEqual(orderStatus({ 'メモ': 'ステータス：ご連絡待ち\r\nサイズ: x' }), 'ご連絡待ち');
  assert.strictEqual(orderStatus({ 'メモ': '品名: x' }), '');
  assert.strictEqual(orderStatus({}), '');
  assert.strictEqual(orderStatus(undefined), '');
});

test('isWaitingOrder: 相談受付・ご連絡先待ち・ご連絡待ちの受注だけ。製作中以降・受注以外は対象外', () => {
  const { isWaitingOrder } = loadWait({ members: [] });
  ['相談受付', 'ご連絡先待ち', 'ご連絡待ち'].forEach((s) => assert.strictEqual(isWaitingOrder(ordEv(s)), true, s));
  ['見積書作成', '設計中', '受付中', '素材準備中', '制作中', '仕上げ中', '完成', '発送済み', 'お渡し済み']
    .forEach((s) => assert.strictEqual(isWaitingOrder(ordEv(s)), false, s));
  // 私的な予定のメモに同じ文言があっても黄色にしない
  assert.strictEqual(isWaitingOrder(ordEv('相談受付', { '取込元': '' })), false);
  assert.strictEqual(isWaitingOrder(ordEv('相談受付', { '取込元': 'gcal' })), false);
});

test('orderBackground: 返事待ちの受注は黄色・それ以外の受注は担当の色（どちらも斜線つき）', () => {
  const state = { members: [{ id: 'yu', '色': '#4a7cf0', '表示順': '1' }] };
  const { orderBackground, ORDER_WAITING_COLOR } = loadWait(state);
  const wait = orderBackground(ordEv('ご連絡待ち'));
  const work = orderBackground(ordEv('制作中'));
  assert.ok(wait.includes(ORDER_WAITING_COLOR) && !wait.includes('#4a7cf0'), wait);
  assert.ok(work.includes('#4a7cf0') && !work.includes(ORDER_WAITING_COLOR), work);
  assert.ok(wait.startsWith('repeating-linear-gradient') && work.startsWith('repeating-linear-gradient'), '斜線は共通');
});

// ---------- 月表示の寸法（画面の残りの大きさから行の高さ・段数・文字を決める）----------

const { calcGridLayout } = new Function(pickFunction('calcGridLayout') + '\nreturn { calcGridLayout };')();

test('calcGridLayout: 広い画面は文字12px・段数が増え、スマホは従来どおり10px・15px', () => {
  // 実測した画面（PC 1356x930 で上部92px／スマホ 375x812 で上部137px／タブレット 768x1024 で上部140px）
  const pc = calcGridLayout(930, 92, 1356);
  assert.deepStrictEqual([pc.fs, pc.laneH, pc.barH, pc.rowH, pc.lanes], [12, 17, 15, 136, 6]);
  const phone = calcGridLayout(812, 137, 375);
  assert.deepStrictEqual([phone.fs, phone.laneH, phone.barH, phone.rowH, phone.lanes], [10, 15, 13, 112, 5]);
  const tablet = calcGridLayout(1024, 140, 768);
  assert.deepStrictEqual([tablet.fs, tablet.laneH, tablet.rowH, tablet.lanes], [11, 16, 144, 6]);
});

test('calcGridLayout: 低い画面でも最低4段が入り、行の高さは4px刻み。幅が測れないときは最小の高さ', () => {
  const low = calcGridLayout(600, 92, 1280);
  assert.ok(low.lanes >= 4 && low.rowH >= 98);
  // 画面のわずかな高さの違いで寸法が変わらない（描き直しの連発を防ぐ）
  assert.strictEqual(calcGridLayout(931, 92, 1356).rowH % 4, 0);
  assert.strictEqual(calcGridLayout(931, 92, 1356).rowH, calcGridLayout(930, 92, 1356).rowH);
  assert.ok(Math.abs(calcGridLayout(933, 92, 1356).rowH - calcGridLayout(930, 92, 1356).rowH) <= 4);
  // 表が隠れていて幅が0のときは、画面の高さに合わせず最小の高さ・4段
  const hidden = calcGridLayout(930, 0, 0);
  assert.deepStrictEqual([hidden.rowH, hidden.lanes, hidden.fs], [98, 4, 10]);
  // 巨大な画面でも行は伸びすぎない
  assert.strictEqual(calcGridLayout(4000, 92, 3000).rowH, 240);
});

// ---------- 本日の受注（月表の上の1行帯）----------

test('todayOrderEvents: 今日受付の受注だけを取り出す（私的な予定・昨日までの受注・他の取込元は除く）', () => {
  const { todayOrderEvents } = loadOrder();
  const evs = [
    { id: 'op-OP-2610-014', '取込元': 'orderprogress', '取込キー': 'OP-2610-014', '開始日': '2026-10-25', 'タイトル': 'OP-2610-014 高橋' },
    { id: 'op-OP-2610-013', '取込元': 'orderprogress', '取込キー': 'OP-2610-013', '開始日': '2026-10-22', 'タイトル': 'OP-2610-013 濱田' },
    { id: 'mine', '取込元': '', '開始日': '2026-10-25', 'タイトル': '私的な予定' },
    { id: 'g', '取込元': 'gcal', '開始日': '2026-10-25', 'タイトル': 'Googleから' },
  ];
  assert.deepStrictEqual(todayOrderEvents(evs, '2026-10-25').map((e) => e.id), ['op-OP-2610-014']);
});

test('todayOrderEvents: 件数が多くても全件返し、受付番号の順に並べる（段数に左右されない）', () => {
  const { todayOrderEvents } = loadOrder();
  const evs = [];
  for (let i = 12; i >= 1; i--) {
    const no = 'OP-2610-' + String(i).padStart(3, '0');
    evs.push({ id: 'op-' + no, '取込元': 'orderprogress', '取込キー': no, '開始日': '2026-10-25', 'タイトル': no + ' x' });
  }
  const got = todayOrderEvents(evs, '2026-10-25').map((e) => e['取込キー']);
  assert.strictEqual(got.length, 12);
  assert.deepStrictEqual(got, got.slice().sort());
});

test('todayOrderEvents: 今日の受注が無ければ空、取込キーが無くてもタイトルで並べて落ちない', () => {
  const { todayOrderEvents } = loadOrder();
  assert.deepStrictEqual(todayOrderEvents([], '2026-10-25'), []);
  const got = todayOrderEvents([
    { id: 'b', '取込元': 'orderprogress', '開始日': '2026-10-25', 'タイトル': 'B案件' },
    { id: 'a', '取込元': 'orderprogress', '開始日': '2026-10-25', 'タイトル': 'A案件' },
  ], '2026-10-25');
  assert.deepStrictEqual(got.map((e) => e.id), ['a', 'b']);
});

// ---- 起動時に先に出す「前回データ」（v36） ----
const loadCache = new Function(
  pickFunction('parseCachedData') + '\n' +
  pickFunction('cacheBannerText') + '\n' +
  'return { parseCachedData, cacheBannerText };'
);

test('parseCachedData: 予定の配列がある控えだけ使い、空・壊れ・別形式は null（空の画面を出さない）', () => {
  const { parseCachedData } = loadCache();
  const ok = parseCachedData(JSON.stringify({ members: [], events: [{ id: 'a' }], settings: {}, savedAt: 1 }));
  assert.strictEqual(ok.events.length, 1);
  assert.strictEqual(ok.savedAt, 1);
  assert.strictEqual(parseCachedData(''), null);
  assert.strictEqual(parseCachedData(null), null);
  assert.strictEqual(parseCachedData('{壊れた'), null);
  assert.strictEqual(parseCachedData('null'), null);
  assert.strictEqual(parseCachedData(JSON.stringify({ events: 'x' })), null);
  // 予定が0件でも「控えがある」ことは正しい（予定ゼロの家族もある）
  assert.deepStrictEqual(parseCachedData(JSON.stringify({ events: [] })).events, []);
});

test('cacheBannerText: 保存した日時を月/日 時:分で出し、時刻の無い古い控えは時刻なしで案内する', () => {
  const { cacheBannerText } = loadCache();
  const t = new Date(2026, 10, 5, 8, 5).getTime(); // 端末の時刻で 11/5 08:05
  assert.strictEqual(cacheBannerText(t, '（更新中…）'), '前回更新 11/5 08:05 の表示です（更新中…）');
  assert.strictEqual(cacheBannerText(t, '（更新できませんでした）'), '前回更新 11/5 08:05 の表示です（更新できませんでした）');
  assert.strictEqual(cacheBannerText(undefined, '（更新中…）'), '前回の表示です（更新中…）');
});

// ---- 場所欄（v37）：アプリの画面に場所の表示・入力が無かった ----
const loadPlace = new Function(
  pickFunction('esc') + '\n' +
  pickFunction('mapSearchUrl') + '\n' +
  pickFunction('placeLinkHtml') + '\n' +
  'return { mapSearchUrl, placeLinkHtml };'
);

test('mapSearchUrl: 日本語・記号を含む場所を地図検索のURLにし、空は空文字', () => {
  const { mapSearchUrl } = loadPlace();
  assert.strictEqual(
    mapSearchUrl('印西市立中央公民館 3階 学級講座室（印西市大森3934番地1）'),
    'https://www.google.com/maps/search/?api=1&query=' +
      encodeURIComponent('印西市立中央公民館 3階 学級講座室（印西市大森3934番地1）'));
  assert.ok(mapSearchUrl('A&B=C#1').indexOf('A%26B%3DC%231') > 0, '& = # はそのまま入れない');
  assert.strictEqual(mapSearchUrl(''), '');
  assert.strictEqual(mapSearchUrl('   '), '');
  assert.strictEqual(mapSearchUrl(undefined), '');
});

test('placeLinkHtml: 場所があるときだけ「📍」付きの地図リンク。HTMLは無害化し、編集画面を開かない a.memo-link', () => {
  const { placeLinkHtml } = loadPlace();
  assert.strictEqual(placeLinkHtml(''), '');
  assert.strictEqual(placeLinkHtml(undefined), '');
  const h = placeLinkHtml('公民館');
  assert.ok(h.includes('📍') && h.includes('class="memo-link"') && h.includes('rel="noopener noreferrer"'));
  assert.ok(h.includes('query=' + encodeURIComponent('公民館')));
  const evil = placeLinkHtml('<script>alert(1)</script>"x');
  assert.ok(!evil.includes('<script>'), 'タグは文字として出す');
  assert.ok(evil.includes('&lt;script&gt;'));
});

test('inviteLineText: 家族コード付きのURLを入れ、家族専用だと書く', () => {
  const f = new Function(pickFunction('inviteUrl') + '\n' + pickFunction('inviteLineText') + '\nreturn { inviteUrl, inviteLineText };')();
  const base = 'https://example.test/family-calendar/';
  assert.strictEqual(f.inviteUrl(base, 'ab c&d'), base + '?code=ab%20c%26d');
  const text = f.inviteLineText(base, 'KEY1');
  assert.ok(text.includes(base + '?code=KEY1'));
  assert.ok(text.includes('家族専用'));
  assert.ok(text.includes('家族コード：KEY1'));
  // 起動側が同じ名前（code）で読んでいること
  assert.ok(SRC.includes("new URLSearchParams(location.search).get('code')"));
});

test('eventsText: 期間と家族で絞り、受注・祝日・家族の指定がない予定を除いて日付順の文章にする', () => {
  const f = new Function(
    "const HOLIDAY_MEMBER = '__holiday__'; const ORDER_SOURCE = 'orderprogress';\n" +
    pickFunction('fmtDateJP') + '\n' + pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' +
    pickFunction('eventsText') + '\nreturn eventsText;')();
  const members = [{ id: 'a', '名前': 'ゆうき' }, { id: 'b', '名前': 'ちえみ' }];
  const ev = (o) => Object.assign({ '終日': 'ON', '開始時刻': '', '終了時刻': '', 'メンバー': 'a', '取込元': '', '場所': '' }, o);
  const events = [
    ev({ 'タイトル': '交流会', '開始日': '2026-12-19', '終了日': '2026-12-19', '終日': 'OFF', '開始時刻': '13:30', '終了時刻': '15:30', '場所': '活動室' }),
    ev({ 'タイトル': '締切', '開始日': '2026-12-05', '終了日': '2026-12-05' }),
    ev({ 'タイトル': '旅行', '開始日': '2026-11-30', '終了日': '2026-12-02', 'メンバー': 'a,b' }),
    ev({ 'タイトル': '妻の用事', '開始日': '2026-12-10', '終了日': '2026-12-10', 'メンバー': 'b' }),
    ev({ 'タイトル': '全員', '開始日': '2026-12-11', '終了日': '2026-12-11', 'メンバー': '' }),
    ev({ 'タイトル': '受注の人', '開始日': '2026-12-12', '終了日': '2026-12-12', '取込元': 'orderprogress' }),
    ev({ 'タイトル': '祝日', '開始日': '2026-12-13', '終了日': '2026-12-13', 'メンバー': '__holiday__' }),
    ev({ 'タイトル': '来月', '開始日': '2027-01-01', '終了日': '2027-01-01' }),
  ];
  assert.strictEqual(f(events, members, new Set(['a']), '2026-12-01', '2026-12-31'), [
    '【予定】12/1(火)〜12/31(木) ゆうき',
    '11/30(月)〜12/2(水) 旅行',
    '12/5(土) 締切',
    '12/19(土) 13:30〜15:30 交流会 ＠活動室',
  ].join('\n'));
  const both = f(events, members, new Set(['a', 'b']), '2026-12-01', '2026-12-31');
  assert.ok(both.includes('12/10(木) 妻の用事（ちえみ）'));
  assert.ok(both.includes('旅行（ゆうき・ちえみ）'));
  assert.ok(!both.includes('受注の人') && !both.includes('祝日'));
  // 家族の指定がない予定は入れない
  assert.ok(!both.includes('全員'));
  // 題に「記念日」を含む終日の予定は入れない。誕生日と、時刻のある予定は入れる
  const anniv = f([
    ev({ 'タイトル': '敗戦記念日', '開始日': '2026-12-08', '終了日': '2026-12-08', '取込元': 'gcal' }),
    ev({ 'タイトル': '誕生日（えり）', '開始日': '2026-12-04', '終了日': '2026-12-04' }),
    ev({ 'タイトル': '記念日の食事', '開始日': '2026-12-09', '終了日': '2026-12-09', '終日': 'OFF', '開始時刻': '18:00' }),
  ], members, new Set(['a']), '2026-12-01', '2026-12-31');
  assert.ok(!anniv.includes('敗戦記念日'));
  assert.ok(anniv.includes('誕生日（えり）') && anniv.includes('18:00 記念日の食事'));
  // 選んでいない人の名前は出さない
  const three = members.concat([{ id: 'c', '名前': 'こども' }]);
  const ab = f([ev({ 'タイトル': '外食', '開始日': '2026-12-08', '終了日': '2026-12-08', 'メンバー': 'a,b,c' })], three, new Set(['a', 'b']), '2026-12-01', '2026-12-31');
  assert.ok(ab.includes('外食（ゆうき・ちえみ）') && !ab.includes('こども'));
  assert.strictEqual(f(events, members, new Set(['b']), '2026-12-20', '2026-12-25'), '【予定】12/20(日)〜12/25(金) ちえみ\n予定はありません');
});

test('freeDaysText: 選んだ曜日のうち、選んだ家族に予定がない日を拾う', () => {
  const f = new Function(
    "const HOLIDAY_MEMBER = '__holiday__'; const ORDER_SOURCE = 'orderprogress';\n" +
    pickFunction('fmtDateJP') + '\n' + pickFunction('isHoliday') + '\n' + pickFunction('isOrderEvent') + '\n' +
    pickFunction('freeDaysText') + '\nreturn freeDaysText;')();
  const members = [{ id: 'a', '名前': 'ゆうき' }, { id: 'b', '名前': 'ちえみ' }];
  const ev = (o) => Object.assign({ '終日': 'ON', '開始時刻': '', '終了時刻': '', 'メンバー': 'a', '取込元': '', '場所': '' }, o);
  const events = [
    ev({ 'タイトル': '終日の用事', '開始日': '2026-12-05', '終了日': '2026-12-05' }),
    ev({ 'タイトル': '旅行', '開始日': '2026-12-12', '終了日': '2026-12-13', '終日': 'OFF', '開始時刻': '09:00' }),
    ev({ 'タイトル': '交流会', '開始日': '2026-12-19', '終了日': '2026-12-19', '終日': 'OFF', '開始時刻': '13:30', '終了時刻': '15:30' }),
    ev({ 'タイトル': '夜の会', '開始日': '2026-12-19', '終了日': '2026-12-19', '終日': 'OFF', '開始時刻': '09:00' }),
    ev({ 'タイトル': '妻の用事', '開始日': '2026-12-06', '終了日': '2026-12-06', 'メンバー': 'b' }),
    ev({ 'タイトル': '敗戦記念日', '開始日': '2026-12-20', '終了日': '2026-12-20' }),
    ev({ 'タイトル': '受注', '開始日': '2026-12-26', '終了日': '2026-12-26', '取込元': 'orderprogress' }),
    ev({ 'タイトル': '祝日', '開始日': '2026-12-27', '終了日': '2026-12-27', 'メンバー': '__holiday__' }),
    ev({ 'タイトル': 'だれでもない', '開始日': '2026-12-27', '終了日': '2026-12-27', 'メンバー': '' }),
  ];
  const weekend = new Set([0, 6]);
  // ゆうきだけ：12/5 は終日、12/12・13 は日またぎで出ない。12/19 は時刻つきなので時間帯を添える
  assert.strictEqual(f(events, members, new Set(['a']), '2026-12-01', '2026-12-31', weekend, '2026-12-01'), [
    '【空いている日】12/1(火)〜12/31(木) ゆうき',
    '12/6(日)',
    '12/19(土)（09:00〜・13:30〜15:30は予定あり）',
    '12/20(日)',
    '12/26(土)',
    '12/27(日)',
  ].join('\n'));
  // 2人とも：妻の用事がある 12/6 も出ない
  const both = f(events, members, new Set(['a', 'b']), '2026-12-01', '2026-12-31', weekend, '2026-12-01');
  assert.ok(!both.includes('12/6(日)') && both.includes('12/20(日)'));
  // 今日より前の日は出さない。曜日を絞ると、その曜日だけ
  const later = f(events, members, new Set(['a']), '2026-12-01', '2026-12-31', new Set([0]), '2026-12-21');
  assert.strictEqual(later, '【空いている日】12/1(火)〜12/31(木) ゆうき\n12/27(日)');
  assert.ok(f(events, members, new Set(['a']), '2026-12-05', '2026-12-05', weekend, '2026-12-01').endsWith('空いている日はありません'));
});

test('isPhoneLike:スマホとiPadだけ真。PCのブラウザは偽（LINEの共有リンクを開かない）', () => {
  const f = new Function(pickFunction('isPhoneLike') + ' return isPhoneLike;')();
  assert.strictEqual(f('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5), true);
  assert.strictEqual(f('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5), true);
  assert.strictEqual(f('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), true);
  assert.strictEqual(f('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), false);
  assert.strictEqual(f('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131', 0), false);
  assert.strictEqual(f('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Edg/131', 10), false);
});

// ---------- 受注の売上合計（「受注のみ」のときの月・年の合計・2026-12-03）----------

// 見込（まだ完了していない受注）の項目。完了だけの例では全部0（v55）
const NOP = { pending: 0, pendingCount: 0, pendingMissing: 0, waiting: 0, waitingCount: 0 };

const loadSales = () => new Function(
  "const ORDER_SOURCE = 'orderprogress';\n" +
  "const LECTURE_SOURCE = 'lecture';\n" +
  "const ORDER_DONE_STATUSES = ['お渡し済み', '作業完了', '受領評価済', '発送済み'];\n" +
  "const ORDER_WAITING_STATUSES = ['相談受付', 'ご連絡先待ち', 'ご連絡待ち'];\n" +
  pickFunction('isOrderEvent') + '\n' + pickFunction('orderStatus') + '\n' +
  pickFunction('orderAmount') + '\n' + pickFunction('orderIsFlea') + '\n' +
  pickFunction('isOrderSumEvent') + '\n' + pickFunction('orderSumValues') + '\n' + pickFunction('orderSalesTotals') + '\n' +
  pickFunction('isLectureEvent') + '\n' + pickFunction('lectureAmount') + '\n' +
  'return { orderAmount, orderIsFlea, isOrderSumEvent, orderSalesTotals, isLectureEvent, lectureAmount };')();

test('orderAmount: メモの「金額: 38,000円」を数字で読む（無ければ null）', () => {
  const { orderAmount } = loadSales();
  assert.strictEqual(orderAmount({ 'メモ': '品名: 手帳\nステータス: お渡し済み\n金額: 38,000円\n進捗ページ: x' }), 38000);
  assert.strictEqual(orderAmount({ 'メモ': '金額：1,234,567円' }), 1234567);
  assert.strictEqual(orderAmount({ 'メモ': 'ステータス: 製作中' }), null);
  assert.strictEqual(orderAmount({}), null);
});

test('orderSalesTotals: 完了した受注だけを終了日の月・年で数え、金額なしは未入力として数える', () => {
  const { orderSalesTotals } = loadSales();
  const ev = (status, end, amount, src) => ({
    '取込元': src || 'orderprogress', '開始日': '2026-10-01', '終了日': end,
    'メモ': 'ステータス: ' + status + (amount != null ? '\n金額: ' + amount + '円' : ''),
  });
  const events = [
    ev('お渡し済み', '2026-12-05', '38,000'),   // 12月・年
    ev('発送済み', '2026-12-20', '12,000'),     // 12月・年（発送済みも完了）
    ev('お渡し済み', '2026-12-10', null),       // 12月・金額未入力
    ev('お渡し済み', '2026-11-30', '50,000'),   // 11月 → 年だけ
    ev('製作中', '2026-12-03', '99,000'),       // 進行中 → 数えない
    ev('お渡し済み', '2025-12-05', '70,000'),   // 前年 → 数えない
    ev('お渡し済み', '2026-12-06', '5,000', 'gcal'), // 受注でない予定 → 数えない
  ];
  const t = orderSalesTotals(events, '2026-12');
  // 製作中の 99,000円は売上に入れず、見込（pending）にだけ入る
  assert.deepStrictEqual(t.month, { sum: 50000, count: 2, missing: 1, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0, ...NOP, pending: 99000, pendingCount: 1 });
  assert.deepStrictEqual(t.year, { sum: 100000, count: 3, missing: 1, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0, ...NOP, pending: 99000, pendingCount: 1 });
  assert.deepStrictEqual(orderSalesTotals(events, '2026-11').month, { sum: 50000, count: 1, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0, ...NOP });
  assert.deepStrictEqual(orderSalesTotals([], '2026-12').year, { sum: 0, count: 0, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0, ...NOP });
});

test('orderIsFlea・orderSalesTotals: 金額行の「（フリマ）」を読み、フリマも売上に含めたうえで「うちフリマ」を数える', () => {
  const { orderAmount, orderIsFlea, orderSalesTotals } = loadSales();
  const flea = { '取込元': 'orderprogress', '開始日': '2026-12-01', '終了日': '2026-12-02', 'メモ': 'ステータス: お渡し済み\n金額: 30,500円（フリマ）' };
  const shop = { '取込元': 'orderprogress', '開始日': '2026-12-01', '終了日': '2026-12-03', 'メモ': 'ステータス: お渡し済み\n金額: 9,500円' };
  const old = { '取込元': 'orderprogress', '開始日': '2026-10-01', '終了日': '2026-10-29', 'メモ': 'ステータス: お渡し済み\n金額: 25,000円（フリマ）' };
  assert.strictEqual(orderAmount(flea), 30500);   // 印が付いても金額は読める
  assert.strictEqual(orderIsFlea(flea), true);
  assert.strictEqual(orderIsFlea(shop), false);
  assert.strictEqual(orderIsFlea({ 'メモ': 'メルカリで購入\nステータス: お渡し済み' }), false); // 金額行の印だけを見る
  const t = orderSalesTotals([flea, shop, old], '2026-12');
  assert.deepStrictEqual(t.month, { sum: 40000, count: 2, missing: 0, flea: 30500, fleaCount: 1, lecture: 0, lectureCount: 0, ...NOP });
  assert.deepStrictEqual(t.year, { sum: 65000, count: 3, missing: 0, flea: 55500, fleaCount: 2, lecture: 0, lectureCount: 0, ...NOP });
});

test('isOrderSumEvent・orderSalesTotals: 1〜3月の月まとめ（op-sum-）は「金額＋フリマ」を売上に足し、未入力には数えない', () => {
  const { isOrderSumEvent, orderSalesTotals } = loadSales();
  const sum = (ym, date, s, c, f, fc) => ({ id: 'op-sum-' + ym, '取込元': 'orderprogress', '開始日': date, '終了日': date,
    'メモ': 'ステータス: 月まとめ\n金額: ' + s + '円\n件数: ' + c + '\nフリマ: ' + f + '円 ' + fc + '件\n出典: 売上ダッシュボード（注文の月）' });
  const jan = sum('2026-01', '2026-01-31', '102,820', 15, '30,000', 5);
  const feb = sum('2026-02', '2026-02-28', '261,620', 15, '69,200', 12);
  const dec = { id: 'op-OP-2612-001', '取込元': 'orderprogress', '開始日': '2026-12-01', '終了日': '2026-12-02', 'メモ': 'ステータス: お渡し済み\n金額: 9,500円' };
  assert.strictEqual(isOrderSumEvent(jan), true);
  assert.strictEqual(isOrderSumEvent(dec), false);
  assert.strictEqual(isOrderSumEvent({ id: 'op-sum-2026-01', '取込元': 'gcal' }), false);  // 受注の印が無ければ違う
  const t = orderSalesTotals([jan, feb, dec], '2026-01');
  assert.deepStrictEqual(t.month, { sum: 102820 + 30000, count: 20, missing: 0, flea: 30000, fleaCount: 5, lecture: 0, lectureCount: 0, ...NOP });
  assert.deepStrictEqual(t.year, { sum: 102820 + 261620 + 9500 + 99200, count: 48, missing: 0, flea: 99200, fleaCount: 17, lecture: 0, lectureCount: 0, ...NOP });
  assert.deepStrictEqual(orderSalesTotals([jan], '2025-01').year, { sum: 0, count: 0, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0, ...NOP });
});

test('講師謝礼（取込元 lecture）: 入金日の月で売上に足し、「うち講師謝礼」に数える。受注の未入力には数えない', () => {
  const { isLectureEvent, lectureAmount, orderSalesTotals } = loadSales();
  const lec = (d, amt) => ({ id: 'lec-' + d.replace(/-/g, ''), '取込元': 'lecture', '開始日': d, '終了日': d,
    'メモ': '金額: ' + amt + '円（講師謝礼）\n源泉所得税: 1,030円\n振込額: 10,073円（口座に入る額）' });
  const dec = lec('2026-12-18', '11,103');
  const nov = lec('2026-11-20', '18,124');
  const old = lec('2025-12-19', '20,000');
  const shop = { '取込元': 'orderprogress', '開始日': '2026-12-01', '終了日': '2026-12-03', 'メモ': 'ステータス: お渡し済み\n金額: 9,500円' };
  assert.strictEqual(isLectureEvent(dec), true);
  assert.strictEqual(isLectureEvent(shop), false);
  assert.strictEqual(lectureAmount(dec), 11103);
  assert.strictEqual(lectureAmount({ '取込元': 'lecture', 'メモ': '振込額: 10,073円' }), null); // 当月支払額の行だけを読む
  const t = orderSalesTotals([dec, nov, old, shop], '2026-12');
  assert.deepStrictEqual(t.month, { sum: 11103 + 9500, count: 2, missing: 0, flea: 0, fleaCount: 0, lecture: 11103, lectureCount: 1, ...NOP });
  assert.deepStrictEqual(t.year, { sum: 11103 + 18124 + 9500, count: 3, missing: 0, flea: 0, fleaCount: 0, lecture: 29227, lectureCount: 2, ...NOP });
});

// 【不参加】で始まる予定は灰色（v53・2026-12-06）
test('【不参加】で始まる予定はメンバーの色でなく灰色になる', () => {
  const f = new Function(
    pickFunction('isAbsentEvent') + '\n' +
    "const ABSENT_COLOR = '#9e9e9e';\n" +
    'const eventColors = () => ["#4a7cf0", "#e22400"];\n' +
    pickFunction('eventBackground') + '\n' +
    'return { isAbsentEvent, eventBackground };'
  )();
  assert.strictEqual(f.eventBackground({ 'タイトル': '【不参加】空き店舗 第2回' }), '#9e9e9e');
  assert.strictEqual(f.eventBackground({ 'タイトル': ' 【不参加】前に空白' }), '#9e9e9e');
  assert.match(f.eventBackground({ 'タイトル': '空き店舗 第2回【不参加】' }), /linear-gradient/);
  assert.strictEqual(f.isAbsentEvent({}), false);
  assert.strictEqual(f.isAbsentEvent(null), false);
});

test('orderSalesTotals: 見込＝まだ完了していない受注を終了日の月で数え、返事待ちと金額未入力を分ける（v55）', () => {
  const { orderSalesTotals } = loadSales();
  const ev = (status, end, amount, flea) => ({
    '取込元': 'orderprogress', '開始日': '2026-12-01', '終了日': end,
    'メモ': 'ステータス: ' + status + (amount != null ? '\n金額: ' + amount + '円' + (flea ? '（フリマ）' : '') : ''),
  });
  const events = [
    ev('お渡し済み', '2026-12-05', '10,000'),        // 完了 → 売上
    ev('完成', '2026-12-17', '24,500'),             // 未完了 → 見込
    ev('ご連絡待ち', '2026-12-17', '35,000', true),  // 返事待ち（フリマ）→ 見込・うち返事待ち。うちフリマには入れない
    ev('ご連絡待ち', '2026-12-17', null),           // 返事待ち・金額なし → 見込の金額未入力
    ev('制作中', '2026-11-20', '8,000'),            // 11月の終了日 → 12月には入らず、年だけ
    ev('制作中', '2027-01-10', '7,000'),            // 翌年 → 数えない
  ];
  const t = orderSalesTotals(events, '2026-12');
  assert.deepStrictEqual(t.month, { sum: 10000, count: 1, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0,
    pending: 59500, pendingCount: 2, pendingMissing: 1, waiting: 35000, waitingCount: 1 });
  assert.deepStrictEqual(t.year, { sum: 10000, count: 1, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0,
    pending: 67500, pendingCount: 3, pendingMissing: 1, waiting: 35000, waitingCount: 1 });
});
