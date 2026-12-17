/* 家族カレンダー Phase 1（PWA） */
'use strict';

// 端末でどの版が動いているか確認できるよう、設定画面の最下部に表示する
const APP_VERSION = 'v55';

const API_URL = 'https://script.google.com/macros/s/AKfycbyZ87FzDagftCc9Dcw-L-d_3uqjK1VqyLJsck3y2pToaeOyDJxdyvfd02NZl_cQBmU/exec';
const LS_KEY = 'famcal_key';
const LS_CACHE = 'famcal_cache';
const LS_HIDDEN = 'famcal_hidden';

const state = {
  key: readKeyFast(),
  members: [],
  events: [],
  orderSums: [],   // 売上の月まとめ（1〜3月・画面に出さない）
  settings: {},
  year: 0,
  month: 0, // 0-11
  selectedDate: '',
  editingEventId: '',
  editingMemberId: '',
  evSelectedMembers: new Set(),
  memberPhoto: '',
  hidden: new Set(JSON.parse(localStorage.getItem(LS_HIDDEN) || '[]')),
  showHolidays: localStorage.getItem('famcal_holidays') !== 'off',
  // 受注の表示: 'show'=私的な予定と一緒に／'only'=受注だけ／'off'=受注を隠す。
  // 'only' は保存しない（開き直して予定が消えたと誤解しないよう、再読み込みで通常に戻す）
  ordersMode: localStorage.getItem('famcal_orders') === 'off' ? 'off' : 'show',
  offline: false,
};

const HOLIDAY_MEMBER = '__holiday__';
// オーダー進捗から自動で入る予定（受注）の「取込元」。私的な予定と区別する印。
// 書き込み側はオーダー進捗GAS（family_calendar_sync.js）。値を変えるときは両方そろえる
const ORDER_SOURCE = 'orderprogress';

const $ = (id) => document.getElementById(id);

// ---------- 家族コードの保存（iOSのホーム画面アプリで消えても戻せるよう3か所に持つ） ----------

function readKeyFast() {
  try {
    const v = localStorage.getItem(LS_KEY);
    if (v) return v;
  } catch (e) { /* 保存領域が使えない端末 */ }
  try {
    const m = document.cookie.match(/(?:^|;\s*)famcal_key=([^;]*)/);
    if (m) return decodeURIComponent(m[1]);
  } catch (e) { /* 同上 */ }
  return '';
}

function idbOpen() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('famcal', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function readKeyIdb() {
  try {
    const db = await idbOpen();
    return await new Promise((resolve) => {
      const q = db.transaction('kv').objectStore('kv').get(LS_KEY);
      q.onsuccess = () => resolve(q.result || '');
      q.onerror = () => resolve('');
    });
  } catch (e) {
    return '';
  }
}

async function saveKey(key) {
  try { localStorage.setItem(LS_KEY, key); } catch (e) { /* 他の保存先に任せる */ }
  try {
    document.cookie = 'famcal_key=' + encodeURIComponent(key) +
      '; max-age=34560000; path=/; SameSite=Lax; Secure';
  } catch (e) { /* 同上 */ }
  try {
    const db = await idbOpen();
    db.transaction('kv', 'readwrite').objectStore('kv').put(key, LS_KEY);
  } catch (e) { /* 同上 */ }
}


// ---------- API ----------

async function api(action, payload = {}) {
  const body = JSON.stringify({ action, key: state.key, ...payload });
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body,
  });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || '通信エラー');
  return data;
}

// fromCache=true は端末の控えを画面に出すだけの呼び出し。控えを書き直すと
// 「保存した時刻」が今に変わり、古いデータが新しく見えてしまうため書き戻さない
function applyData(data, fromCache) {
  if (data.members) state.members = data.members;
  if (data.events) {
    // 売上の月まとめ（1〜3月）は画面に出さず、売上合計にだけ使う
    state.orderSums = data.events.filter(isOrderSumEvent);
    state.events = data.events.filter((ev) => !isOrderSumEvent(ev));
  }
  if (data.settings) state.settings = data.settings;
  if (fromCache) return;
  // 端末の控えは、起動時に最初に出す表示と、読み込み失敗時の予備に使う。このサイト（github.io）は他のツールと
  // 保存領域を共有しているため、容量いっぱいで書き込めないことがある。
  // ここで例外を出すと、サーバーには保存できたのに「エラー」と表示されてしまう
  try {
    localStorage.setItem(LS_CACHE, JSON.stringify({
      members: state.members, events: state.events.concat(state.orderSums), settings: state.settings,
      savedAt: Date.now(),
    }));
  } catch (e) {
    // 古い控えが残ると、次にオフラインになったとき古い予定を見せてしまうため消しておく
    try { localStorage.removeItem(LS_CACHE); } catch (e2) { /* 消せなくても続行 */ }
  }
}

const isAuthError = (e) => String(e.message).indexOf('認証エラー') >= 0;

// 端末に残した前回データを読む。壊れている・予定の配列が無いときは null（空の画面を出さない）
function parseCachedData(str) {
  if (!str) return null;
  try {
    const d = JSON.parse(str);
    return d && Array.isArray(d.events) ? d : null;
  } catch (e) {
    return null;
  }
}

// 帯に出す「いつの表示か」。savedAt（ミリ秒）が無い古い控えは、時刻なしで案内する
function cacheBannerText(savedAt, suffix) {
  if (!savedAt) return '前回の表示です' + suffix;
  const d = new Date(savedAt);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `前回更新 ${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm} の表示です${suffix}`;
}

function setBanner(text) {
  const el = $('offlineBanner');
  el.textContent = text || '';
  el.classList.toggle('hidden', !text);
}

async function loadAll() {
  try {
    // GASの転送でコードが落ちる一時的な認証エラーがあるため、最大2回まで送り直す
    for (let retry = 0; ; retry++) {
      try {
        applyData(await api('listAll'));
        break;
      } catch (e) {
        if (!isAuthError(e) || retry >= 2) throw e;
        await new Promise((r) => setTimeout(r, 800 + retry * 700));
      }
    }
    state.offline = false;
  } catch (e) {
    // 家族コード変更（認証エラー）時はキャッシュに逃がさず再入力へ誘導
    if (String(e.message).indexOf('認証エラー') >= 0) throw e;
    const cache = parseCachedData(localStorage.getItem(LS_CACHE));
    if (cache) {
      applyData(cache, true);
      state.offline = true;
      setBanner(cacheBannerText(cache.savedAt, '（更新できませんでした）'));
      return;
    }
    throw e;
  }
  setBanner('');
}

// ---------- 日付ユーティリティ ----------

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayStr = () => ymd(new Date());

function eventsOnDay(dstr) {
  return state.events
    .filter((ev) => ev['開始日'] && ev['開始日'] <= dstr && dstr <= (ev['終了日'] || ev['開始日']))
    .filter(isEventVisible)
    // 受注は私的な予定の後ろへ。同じグループの中は従来どおり終日→開始時刻の順
    .sort((a, b) => (Number(isOrderEvent(a)) - Number(isOrderEvent(b))) ||
      (a['終日'] === 'ON' ? '0' : '1' + a['開始時刻']).localeCompare(b['終日'] === 'ON' ? '0' : '1' + b['開始時刻']));
}

function isHoliday(ev) {
  return (ev['メンバー'] || '') === HOLIDAY_MEMBER;
}

// オーダー進捗から自動で入った予定か（私的な予定と区別する印は「取込元」）
function isOrderEvent(ev) {
  return !!ev && ev['取込元'] === ORDER_SOURCE;
}

// 受注の「ステータス」は、オーダー進捗の同期が予定のメモに「ステータス: ○○」と書く
// （書き手は family_calendar_sync.js。この書式を変えるときは両方そろえる）
function orderStatus(ev) {
  const m = /ステータス[:：]\s*([^\s]+)/.exec((ev && ev['メモ']) || '');
  return m ? m[1] : '';
}

// 相談だけ・お客様の返事待ちで、まだ製作に入っていない受注のステータス（帯を黄色にする）
const ORDER_WAITING_STATUSES = ['相談受付', 'ご連絡先待ち', 'ご連絡待ち'];

function isWaitingOrder(ev) {
  return isOrderEvent(ev) && ORDER_WAITING_STATUSES.indexOf(orderStatus(ev)) >= 0;
}

// 私的な予定を先に、受注を後ろに並べる（同じグループの中の順は変えない）。
// 月表示の帯は1週あたりの段数に限りがある。受注が私的な予定を押し出さないよう、
// 段は私的な予定から先に使い、受注は余った段だけに入れる
function privateFirst(evs) {
  return evs.filter((ev) => !isOrderEvent(ev)).concat(evs.filter(isOrderEvent));
}

// 今日受付の受注（取込元=orderprogress・開始日が今日）。月表示の帯は段数に限りがあり、
// 新しい受注ほど後ろに回って「🛠n」に隠れる。今日入った受注は、月表の上の1行帯にも必ず出す
function todayOrderEvents(events, today) {
  return events
    .filter((ev) => isOrderEvent(ev) && ev['開始日'] === today)
    .sort((a, b) => String(a['取込キー'] || a['タイトル']).localeCompare(String(b['取込キー'] || b['タイトル'])));
}

// ---------- 受注の売上合計（「受注のみ」のときに月表の上へ出す・2026-12-03）----------
// 数えるのは完了した受注だけ。月は予定の終了日（お渡し・完了・発送の日）で決める（事業主決定B）。
// ⛔ 値は family_calendar_sync.js の FC_DONE_STATUSES ＋ FC_SHIPPED_STATUSES とそろえる
const ORDER_DONE_STATUSES = ['お渡し済み', '作業完了', '受領評価済', '発送済み'];

// 受注の金額（税込・円）。同期が予定のメモに「金額: 38,000円」と書く。無ければ null
// （書き手は family_calendar_sync.js。この書式を変えるときは両方そろえる）
function orderAmount(ev) {
  const m = /金額[:：]\s*([\d,]+)\s*円/.exec((ev && ev['メモ']) || '');
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  return isFinite(n) ? n : null;
}

// フリマ（メルカリ個人・ラクマ・PayPayフリマ等）で売った受注か。同期（オーダー進捗GAS family_calendar_sync.js の FC_FLEA_RE）が
// 金額行の後ろに「（フリマ）」を付ける。⛔ 書式を変えるときは同期側も直す
// フリマの売上は2025年と同じく事業所得（2026-12-03 夜 事業主決定A）。売上合計に含め、「うちフリマ」を添えて出す（v52）
function orderIsFlea(ev) {
  return /金額[:：]\s*[\d,]+\s*円（フリマ）/.test((ev && ev['メモ']) || '');
}

// オーダー進捗より前（1〜3月）の売上の月まとめ。同期（family_calendar_sync.js の FC_PRE_MONTH_SUMS）が
// id「op-sum-年-月」・メモ「ステータス: 月まとめ／金額: …円／件数: n／フリマ: …円 n件」で入れる。画面には描かず売上合計にだけ足す
// （金額を公開リポジトリに置かないため・2026-12-03 事業主決定A）。⛔ 書式を変えるときは同期側も直す
function isOrderSumEvent(ev) {
  return isOrderEvent(ev) && String(ev.id || '').indexOf('op-sum-') === 0;
}

function orderSumValues(ev) {
  const memo = (ev && ev['メモ']) || '';
  const num = (re) => { const m = re.exec(memo); return m ? Number(m[1].replace(/,/g, '')) || 0 : 0; };
  return {
    sum: num(/金額[:：]\s*([\d,]+)\s*円/), count: num(/件数[:：]\s*([\d,]+)/),
    flea: num(/フリマ[:：]\s*([\d,]+)\s*円/), fleaCount: num(/フリマ[:：]\s*[\d,]+\s*円\s*([\d,]+)\s*件/),
  };
}

// 講師謝礼（ジョイフル本田）の入金（2026-12-11 事業主指示）。監理部\post_lecture_fees_famcal.py が振込明細書から、
// 入金日に id「lec-YYYYMMDD」・取込元「lecture」の予定を入れる。メモ1行目「金額: 11,103円（講師謝礼）」は
// 当月支払額（源泉を引く前・帳簿の売上と同じ・事業主決定A）。⛔ 書式を変えるときは書き手も直す
const LECTURE_SOURCE = 'lecture';
function isLectureEvent(ev) {
  return !!ev && ev['取込元'] === LECTURE_SOURCE;
}

function lectureAmount(ev) {
  const m = /金額[:：]\s*([\d,]+)\s*円（講師謝礼）/.exec((ev && ev['メモ']) || '');
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

// 表示中の月（ym='2026-12'）と年（'2026'）の売上合計。
// 戻り値: { month: {sum, count, missing, flea, fleaCount, lecture, lectureCount,
//                   pending, pendingCount, pendingMissing, waiting, waitingCount}, year: {...} }
//   sum・count＝売上（フリマ・講師謝礼を含む）／flea・fleaCount＝そのうちフリマの分／lecture・lectureCount＝そのうち講師謝礼（入金日の月）
//   missing＝完了しているが金額が未入力の件数
//   pending・pendingCount＝まだ完了していない受注（製作中・完成・返事待ちなど）の金額と件数。見込＝sum＋pending（2026-12-17 事業主指示）
//   月は完了と同じく予定の終了日で決める（進行中の受注は同期が終了日を今日まで伸ばすので、今の月に入る）
//   waiting・waitingCount＝pending のうちお客様の返事待ち（相談受付・ご連絡待ち・ご連絡先待ち）。まだ決まっていない分
//   pendingMissing＝まだ完了していない受注のうち金額が未入力の件数
function orderSalesTotals(events, ym) {
  const yy = ym.slice(0, 4);
  const zero = () => ({ sum: 0, count: 0, missing: 0, flea: 0, fleaCount: 0, lecture: 0, lectureCount: 0,
    pending: 0, pendingCount: 0, pendingMissing: 0, waiting: 0, waitingCount: 0 });
  const t = { month: zero(), year: zero() };
  (events || []).forEach((ev) => {
    if (isLectureEvent(ev)) {
      const day = String(ev['開始日'] || '');
      const amt = lectureAmount(ev);
      if (day.slice(0, 4) !== yy || amt == null) return;
      (day.slice(0, 7) === ym ? [t.year, t.month] : [t.year]).forEach((b) => {
        b.sum += amt; b.count++; b.lecture += amt; b.lectureCount++;
      });
      return;
    }
    if (isOrderSumEvent(ev)) {
      const end = String(ev['終了日'] || ev['開始日'] || '');
      if (end.slice(0, 4) !== yy) return;
      const v = orderSumValues(ev);
      (end.slice(0, 7) === ym ? [t.year, t.month] : [t.year]).forEach((b) => {
        // 月まとめの「金額」はフリマを除いた額なので、フリマ分を足して合計にする
        b.sum += v.sum + v.flea; b.count += v.count + v.fleaCount; b.flea += v.flea; b.fleaCount += v.fleaCount;
      });
      return;
    }
    if (!isOrderEvent(ev)) return;
    const end = String(ev['終了日'] || ev['開始日'] || '');
    if (end.slice(0, 4) !== yy) return;
    const amt = orderAmount(ev);
    if (ORDER_DONE_STATUSES.indexOf(orderStatus(ev)) < 0) {
      // まだ完了していない受注 → 見込にだけ足す（売上には入れない）
      const waiting = ORDER_WAITING_STATUSES.indexOf(orderStatus(ev)) >= 0;
      (end.slice(0, 7) === ym ? [t.year, t.month] : [t.year]).forEach((b) => {
        if (amt == null) { b.pendingMissing++; return; }
        b.pending += amt; b.pendingCount++;
        if (waiting) { b.waiting += amt; b.waitingCount++; }
      });
      return;
    }
    const flea = amt != null && orderIsFlea(ev);
    const buckets = end.slice(0, 7) === ym ? [t.year, t.month] : [t.year];
    buckets.forEach((b) => {
      if (amt == null) b.missing++;
      else {
        b.sum += amt; b.count++;
        if (flea) { b.flea += amt; b.fleaCount++; }
      }
    });
  });
  return t;
}

const yen = (n) => '¥' + Number(n || 0).toLocaleString('ja-JP');

// 月表の上の売上合計の1行帯。「受注のみ」のときだけ出す（家族の予定を見ているときは出さない）
function renderOrderSalesBar() {
  const bar = $('orderSalesBar');
  if (!bar) return;
  const show = state.ordersMode === 'only';
  bar.classList.toggle('hidden', !show);
  if (!show) { bar.innerHTML = ''; return; }
  const ym = `${state.year}-${pad(state.month + 1)}`;
  const t = orderSalesTotals(state.events.concat(state.orderSums || []), ym);
  const item = (label, b) => `<span class="order-sales-item">${label} <b>${yen(b.sum)}</b>` +
    ` <span class="order-sales-sub">（${b.count}件）</span>` +
    (b.fleaCount ? ` <span class="order-sales-flea">うちフリマ ${yen(b.flea)}（${b.fleaCount}件）</span>` : '') +
    (b.lectureCount ? ` <span class="order-sales-lecture">うち講師謝礼 ${yen(b.lecture)}（${b.lectureCount}回）</span>` : '') +
    (b.missing ? ` <span class="order-sales-missing">金額未入力 ${b.missing}件</span>` : '') + '</span>';
  // 見込＝完了した売上＋まだ完了していない受注（2026-12-17 事業主指示・v55）
  const plan = (label, b) => `<span class="order-sales-item">${label} <b>${yen(b.sum + b.pending)}</b>` +
    ` <span class="order-sales-sub">（${b.count + b.pendingCount}件）</span>` +
    (b.pendingCount ? ` <span class="order-sales-pending">うち未完了 ${yen(b.pending)}（${b.pendingCount}件）</span>` : '') +
    (b.waitingCount ? ` <span class="order-sales-waiting">うち返事待ち ${yen(b.waiting)}（${b.waitingCount}件）</span>` : '') +
    (b.pendingMissing ? ` <span class="order-sales-missing">金額未入力 ${b.pendingMissing}件</span>` : '') + '</span>';
  bar.innerHTML =
    '<div class="order-sales-row"><span class="order-sales-item">💴 売上（完了）</span>' +
    item(`${state.month + 1}月`, t.month) + item(`${state.year}年`, t.year) + '</div>' +
    '<div class="order-sales-row order-sales-plan"><span class="order-sales-item">📈 見込（未完了を含む）</span>' +
    plan(`${state.month + 1}月`, t.month) + plan(`${state.year}年`, t.year) + '</div>';
  bar.title = '売上（完了）：完了・お渡し・発送済みの受注を、その日の月で数えています（税込）。' +
    '見込：売上に、まだ完了していない受注（製作中・完成・お客様の返事待ちなど）の金額を足した額です。月は予定の終了日（進行中は今日）で数えます。' +
    '「うち返事待ち」はまだ決まっていない分です。1〜3月はオーダー進捗より前のため、売上ダッシュボードの注文の月の集計を足しています。フリマ（メルカリ個人・ラクマ・PayPayフリマ等）で売った分も合計に含み、「うちフリマ」にその内訳を出しています。講師謝礼（ジョイフル本田）は入金日の月に、源泉所得税を引く前の当月支払額で足し、「うち講師謝礼」に出しています';
}

// 受注チップを押したときの次の状態（通常 → 受注だけ → 受注を隠す → 通常）
function nextOrdersMode(mode) {
  return mode === 'show' ? 'only' : mode === 'only' ? 'off' : 'show';
}

function isEventVisible(ev) {
  // 「受注だけ」のときは、私的な予定・祝日・家族の絞り込みに関係なく受注だけを出す
  // 講師謝礼の入金（取込元=lecture）も事業の予定として受注と同じに扱う（受注のみで出す・受注を隠すで隠す・2026-12-11）
  if (state.ordersMode === 'only') return isOrderEvent(ev) || isLectureEvent(ev);
  if (isHoliday(ev)) return state.showHolidays;
  if ((isOrderEvent(ev) || isLectureEvent(ev)) && state.ordersMode === 'off') return false;
  const ids = (ev['メンバー'] || '').split(',').filter(String);
  if (ids.length === 0) return true;
  return ids.some((id) => !state.hidden.has(id));
}

// 予定に関係する家族の色を表示順（設定の家族の並び）で返す。
// 以前は「メンバー欄に保存された順の先頭」だったため、誰の色になるかが分かりにくかった
function eventColors(ev) {
  if (isHoliday(ev)) return ['#d66'];
  const ids = (ev['メンバー'] || '').split(',').filter(String);
  const cols = ids
    .map((id) => memberById(id))
    .filter(Boolean)
    .sort((a, b) => Number(a['表示順'] || 99) - Number(b['表示順'] || 99))
    .map((m) => m['色'] || '#4a7cf0');
  return cols.length ? cols : ['#9aa3af'];
}

// 複数人に関係する予定は、関係する家族の色を並べた帯にして一目で分かるようにする
// タイトルが【不参加】で始まる予定は、メンバーの色でなく灰色で出す（出ない予定を残したまま目立たせない・2026-12-06 事業主決定A・v53）
const ABSENT_COLOR = '#9e9e9e';
function isAbsentEvent(ev) {
  return String((ev && ev['タイトル']) || '').trim().startsWith('【不参加】');
}

function eventBackground(ev, dir) {
  if (isAbsentEvent(ev)) return ABSENT_COLOR;
  const cols = eventColors(ev);
  if (cols.length === 1) return cols[0];
  const step = 100 / cols.length;
  const stops = cols
    .map((c, i) => `${c} ${(i * step).toFixed(2)}%, ${c} ${((i + 1) * step).toFixed(2)}%`)
    .join(', ');
  return `linear-gradient(${dir || 'to right'}, ${stops})`;
}

// 受注は担当の色に白い斜線を重ねて、私的な予定の帯と一目で見分けられるようにする。
// 相談だけ・返事待ちの受注は、担当の色でなく黄色にする（斜線は同じ）
const ORDER_WAITING_COLOR = '#f5c518';
function orderBackground(ev, dir) {
  return 'repeating-linear-gradient(135deg, rgba(255,255,255,.28) 0 4px, rgba(255,255,255,0) 4px 8px), ' +
    (isWaitingOrder(ev) ? ORDER_WAITING_COLOR : eventBackground(ev, dir));
}

function memberById(id) {
  return state.members.find((m) => m.id === id);
}

// ---------- 描画 ----------

function renderAll() {
  renderHeader();
  renderMemberBar();
  renderGrid();
}

function renderHeader() {
  $('monthTitle').textContent = `${state.year}年${state.month + 1}月`;
}

function avatarStyle(m) {
  if (m['写真']) return `background-image:url(${m['写真']});`;
  return `background-color:${m['色'] || '#4a7cf0'};`;
}

function avatarInitial(m) {
  return m['写真'] ? '' : (m['名前'] || '？').slice(0, 1);
}

function renderMemberBar() {
  const bar = $('memberBar');
  bar.innerHTML = '';
  bar.classList.toggle('orders-only', state.ordersMode === 'only'); // 受注以外のチップを薄くする（styles.css）
  const sorted = [...state.members].sort((a, b) => Number(a['表示順'] || 99) - Number(b['表示順'] || 99));
  sorted.forEach((m) => {
    const btn = document.createElement('button');
    btn.className = 'member-chip' + (state.hidden.has(m.id) ? ' off' : '');
    btn.innerHTML = `<div class="avatar" style="${avatarStyle(m)};border-color:${m['色']}">${avatarInitial(m)}</div>
      <div class="chip-name">${esc(m['名前'])}</div>`;
    btn.onclick = () => toggleMember(m.id);
    bar.appendChild(btn);
  });
  const hol = document.createElement('button');
  hol.className = 'member-chip' + (state.showHolidays ? '' : ' off');
  hol.innerHTML = '<div class="avatar holiday-avatar">🎌</div><div class="chip-name">祝日</div>';
  hol.onclick = () => {
    state.showHolidays = !state.showHolidays;
    localStorage.setItem('famcal_holidays', state.showHolidays ? 'on' : 'off');
    renderMemberBar();
    renderGrid();
  };
  bar.appendChild(hol);
  // 受注の予定が1件でもあるときだけ出す（オーダー進捗の連動が動くまでは画面を変えない）
  if (state.events.some(isOrderEvent)) {
    const ord = document.createElement('button');
    ord.className = 'member-chip order-chip' + (state.ordersMode === 'off' ? ' off' : '');
    ord.innerHTML = '<div class="avatar order-avatar">🛠️</div><div class="chip-name">' +
      (state.ordersMode === 'only' ? '受注のみ' : '受注') + '</div>';
    ord.onclick = () => {
      state.ordersMode = nextOrdersMode(state.ordersMode);
      // 'only' は保存しない。再読み込みでは「隠す」か通常だけを引き継ぐ
      try { localStorage.setItem('famcal_orders', state.ordersMode === 'off' ? 'off' : 'on'); } catch (e) { /* 保存できなくても切替は効く */ }
      renderMemberBar();
      renderGrid();
    };
    bar.appendChild(ord);
  }
  const add = document.createElement('button');
  add.className = 'member-chip add-chip';
  add.innerHTML = '<div class="avatar">＋</div><div class="chip-name">追加</div>';
  add.onclick = () => openMemberEditor(null);
  bar.appendChild(add);
  // 隠している家族の予定がこの月にあるときの印（件数・表示は renderHiddenNotice が決める）。
  // 右端に貼り付く（styles.css）ので、スマホで横にスクロールしても見える
  const pill = document.createElement('button');
  pill.id = 'hiddenNotice';
  pill.className = 'hidden-pill hidden';
  pill.onclick = () => {
    state.hidden.clear();
    localStorage.setItem(LS_HIDDEN, JSON.stringify([]));
    renderMemberBar();
    renderGrid();
  };
  bar.appendChild(pill);
}

// 指定の期間（開始日〜終了日）にかかる予定のうち、担当の家族が全員「隠す」設定で見えない予定の件数。
// 祝日・受注は数えない（どちらも専用の表示切替があるため）
function countHiddenEvents(events, hidden, fromStr, toStr) {
  return (events || []).filter((ev) => {
    if (!ev['開始日'] || isHoliday(ev) || isOrderEvent(ev)) return false;
    if (ev['開始日'] > toStr || (ev['終了日'] || ev['開始日']) < fromStr) return false;
    const ids = (ev['メンバー'] || '').split(',').filter(String);
    return ids.length > 0 && ids.every((id) => hidden.has(id));
  }).length;
}

// 隠している家族のせいで見えない予定が表示中の月にあれば、家族アイコン列の右端に小さな印を出す
// （タップで全員表示に戻す）。印そのものは renderMemberBar が作り、ここで件数と表示を更新する。
// 以前は1行ぶんの帯だったが、上部のスペースを週の行に回すため小さな印にした
function renderHiddenNotice() {
  const el = $('hiddenNotice');
  if (!el) return;
  const from = `${state.year}-${pad(state.month + 1)}-01`;
  const to = `${state.year}-${pad(state.month + 1)}-31`;
  const n = countHiddenEvents(state.events, state.hidden, from, to);
  const msg = `非表示の家族の予定がこの月に${n}件あります（タップで全員表示）`;
  el.textContent = `非表示 ${n}件`;
  el.title = msg;
  el.setAttribute('aria-label', msg);
  el.classList.toggle('hidden', n === 0 || state.ordersMode === 'only'); // 受注だけの間は家族の絞り込みを知らせない
}

// 月表の上の「本日の受注」1行帯。今日受付の受注がある日だけ出す。帯の段数・家族の絞り込みに関係なく出し、
// 「受注を隠す」にしているときだけ隠す。帯の高さは月表の高さ計算（measureGridLayout）に含まれる
function renderOrderTodayBar() {
  const bar = $('orderTodayBar');
  if (!bar) return;
  const list = state.ordersMode === 'off' ? [] : todayOrderEvents(state.events, todayStr());
  bar.innerHTML = '';
  bar.classList.toggle('hidden', list.length === 0);
  if (!list.length) return;
  const label = document.createElement('span');
  label.className = 'order-today-label';
  label.textContent = '🛠 本日の受注 ' + list.length + '件';
  bar.appendChild(label);
  list.forEach((ev) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'order-today-chip' + (isWaitingOrder(ev) ? ' order-wait' : '');
    chip.textContent = ev['タイトル'];
    chip.onclick = () => {
      state.selectedDate = ev['開始日'];
      openEventEditor(ev);
    };
    bar.appendChild(chip);
  });
}

// 月表示の週の行の高さと、帯の段数・文字の大きさを、画面の残りの大きさから決める。
// 上部を詰めて空いた高さを週の行に回し、段数を増やして帯の文字も読める大きさにする（以前は4段・10px固定）。
// viewH: 画面の高さ／gridTop: 月の表の上端（ページ先頭からの距離）／gridW: 月の表の幅
function calcGridLayout(viewH, gridTop, gridW) {
  const LANE_TOP = 22;  // 日付数字の下から帯が始まる位置(px)
  const MORE_H = 12;    // 入りきらない件数の表示に空けておく高さ(px)
  const cellW = gridW / 7;
  // 1日の幅が広い画面ほど文字を大きく。スマホ（1日≒53px）は従来どおり10px
  const fs = cellW >= 150 ? 12 : cellW >= 90 ? 11 : 10;
  const laneH = fs + 5;                              // 帯1段の高さ（12→17／11→16／10→15）
  const minRow = Math.max(98, LANE_TOP + MORE_H + 4 * laneH); // どの画面でも最低4段は入る高さ
  // 表の幅が測れない（画面が隠れている）ときは、画面の高さに合わせず最小の高さで描く
  const fit = gridW > 0 ? Math.floor((viewH - gridTop) / 6) : 0;
  const rowH = Math.min(240, Math.max(minRow, fit - (fit % 4)));  // 4px刻み（画面のわずかな変化で描き直さない）
  const lanes = Math.max(4, Math.floor((rowH - LANE_TOP - MORE_H) / laneH));
  return { rowH, lanes, laneH, laneTop: LANE_TOP, barH: laneH - 2, fs, moreFs: Math.max(9, fs - 1) };
}

let gridLayoutSig = '';  // 直近に描いたときの寸法。画面の大きさが変わって寸法が変わったときだけ描き直すための比較用
function measureGridLayout() {
  const grid = $('monthGrid');
  const top = grid.getBoundingClientRect().top + (window.pageYOffset || 0);
  return calcGridLayout(document.documentElement.clientHeight || window.innerHeight, top, grid.clientWidth);
}

// 回転・ウインドウの拡大縮小で、行の高さや段数が変わるときだけ描き直す
let gridResizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(gridResizeTimer);
  gridResizeTimer = setTimeout(() => {
    const main = $('mainScreen');
    if (!main || main.classList.contains('hidden') || !state.year) return;
    if (JSON.stringify(measureGridLayout()) !== gridLayoutSig) renderGrid();
  }, 150);
});

function toggleMember(id) {
  if (state.hidden.has(id)) state.hidden.delete(id);
  else state.hidden.add(id);
  localStorage.setItem(LS_HIDDEN, JSON.stringify([...state.hidden]));
  renderMemberBar();
  renderGrid();
}

function renderGrid() {
  // 予定が変わるたびに必ずここを通るので、やることの件数もあわせて出し直す
  renderTodoBadge();
  renderHiddenNotice();
  renderOrderSalesBar(); // 月表の高さの計測より前に出し入れする
  renderOrderTodayBar(); // 同上
  const grid = $('monthGrid');
  grid.innerHTML = '';
  const first = new Date(state.year, state.month, 1);
  const start = new Date(first);
  start.setDate(1 - first.getDay());
  const today = todayStr();
  // 週の行の高さ・帯の段数・文字の大きさは画面の残りの大きさから決める（calcGridLayout）
  const layout = measureGridLayout();
  gridLayoutSig = JSON.stringify(layout);
  grid.style.setProperty('--bar-h', layout.barH + 'px');
  grid.style.setProperty('--bar-fs', layout.fs + 'px');
  grid.style.setProperty('--more-fs', layout.moreFs + 'px');
  const LANES = layout.lanes;      // 1週あたりの帯の最大段数
  const LANE_H = layout.laneH;     // 帯1段の高さ(px)
  const LANE_TOP = layout.laneTop; // 日付数字の下からの開始位置(px)

  const spanDays = (ev) =>
    (new Date((ev['終了日'] || ev['開始日']) + 'T00:00:00') - new Date(ev['開始日'] + 'T00:00:00')) / 86400000;
  const timeKey = (ev) => (ev['終日'] === 'ON' ? '0' : '1' + (ev['開始時刻'] || ''));

  for (let w = 0; w < 6; w++) {
    const weekEl = document.createElement('div');
    weekEl.className = 'week-row';
    weekEl.style.minHeight = layout.rowH + 'px';
    const dates = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + w * 7 + i);
      dates.push(d);
    }
    const wStart = ymd(dates[0]);
    const wEnd = ymd(dates[6]);
    const colOf = (dstr) => {
      if (dstr <= wStart) return 0;
      if (dstr >= wEnd) return 6;
      return Math.round((new Date(dstr + 'T00:00:00') - dates[0]) / 86400000);
    };

    // 日セル（祝日は日付の下に赤文字で名称表示）
    dates.forEach((d) => {
      const dstr = ymd(d);
      const dow = d.getDay();
      const holidays = state.showHolidays && state.ordersMode !== 'only'
        ? state.events.filter((ev) => isHoliday(ev) && ev['開始日'] <= dstr && dstr <= (ev['終了日'] || ev['開始日']))
        : [];
      const cell = document.createElement('div');
      cell.className = 'day-cell' +
        (d.getMonth() !== state.month ? ' other' : '') +
        (dow === 0 || holidays.length ? ' sun' : dow === 6 ? ' sat' : '') +
        (dstr === today ? ' today' : '');
      cell.innerHTML = `<div class="day-num">${d.getDate()}</div>` +
        (holidays.length ? `<div class="holiday-name">${esc(holidays[0]['タイトル'])}</div>` : '');
      cell.onclick = () => openDaySheet(dstr);
      weekEl.appendChild(cell);
    });

    // 予定帯（期間予定は週ごとに1本の連結バー・タイトルをフル表示）
    const evs = state.events
      .filter((ev) => ev['開始日'] && !isHoliday(ev) &&
        ev['開始日'] <= wEnd && (ev['終了日'] || ev['開始日']) >= wStart)
      .filter(isEventVisible)
      .sort((a, b) => a['開始日'].localeCompare(b['開始日']) ||
        spanDays(b) - spanDays(a) || timeKey(a).localeCompare(timeKey(b)));

    const laneEnd = [];                 // 各段の占有済み最終列
    const overflow = new Array(7).fill(0);
    const ordOverflow = new Array(7).fill(0); // 段に入りきらなかった受注の件数（私的な予定とは分けて数える）
    privateFirst(evs).forEach((ev) => {
      const isOrd = isOrderEvent(ev);
      const c0 = colOf(ev['開始日']);
      const c1 = colOf(ev['終了日'] || ev['開始日']);
      let lane = 0;
      while (lane < laneEnd.length && laneEnd[lane] >= c0) lane++;
      if (lane >= LANES) {
        for (let c = c0; c <= c1; c++) (isOrd ? ordOverflow : overflow)[c]++;
        return;
      }
      laneEnd[lane] = c1;
      const bar = document.createElement('button');
      bar.type = 'button';
      bar.className = 'ev-bar' +
        (isOrd ? ' order' : '') +
        (isWaitingOrder(ev) ? ' order-wait' : '') +
        (ev['開始日'] < wStart ? ' cont-l' : '') +
        ((ev['終了日'] || ev['開始日']) > wEnd ? ' cont-r' : '');
      bar.style.cssText =
        `left:calc(${c0} * 100% / 7 + 1px);` +
        `width:calc(${c1 - c0 + 1} * 100% / 7 - 3px);` +
        `top:${LANE_TOP + lane * LANE_H}px;` +
        `background:${isOrd ? orderBackground(ev) : eventBackground(ev)}`;
      bar.textContent = (isOrd ? '🛠 ' : '') + ev['タイトル'];
      bar.onclick = (e) => {
        e.stopPropagation();
        state.selectedDate = ev['開始日'];
        openEventEditor(ev);
      };
      weekEl.appendChild(bar);
    });
    for (let i = 0; i < 7; i++) {
      if (!overflow[i] && !ordOverflow[i]) continue;
      const m = document.createElement('div');
      m.className = 'ev-more-abs';
      m.style.left = `calc(${i} * 100% / 7 + 2px)`;
      m.textContent = (overflow[i] ? '+' + overflow[i] : '') +
        (ordOverflow[i] ? (overflow[i] ? ' ' : '') + '🛠' + ordOverflow[i] : '');
      weekEl.appendChild(m);
    }

    grid.appendChild(weekEl);
  }
}

// ---------- 日別シート ----------

function openDaySheet(dstr) {
  state.selectedDate = dstr;
  const d = new Date(dstr + 'T00:00:00');
  const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  $('daySheetTitle').textContent = `${d.getMonth() + 1}月${d.getDate()}日（${wd}）`;
  const list = $('daySheetList');
  list.innerHTML = '';
  const evs = eventsOnDay(dstr);
  if (evs.length === 0) {
    list.innerHTML = '<div class="empty-note">予定はありません</div>';
  }
  evs.forEach((ev) => {
    const item = document.createElement('div');
    item.className = 'day-event-item';
    const time = ev['終日'] === 'ON' ? '終日' :
      `${ev['開始時刻'] || ''}${ev['終了時刻'] ? '〜' + ev['終了時刻'] : ''}`;
    const period = ev['開始日'] !== (ev['終了日'] || ev['開始日']) ? `（${ev['開始日']}〜${ev['終了日']}）` : '';
    const faces = (ev['メンバー'] || '').split(',').filter(String).map((id) => {
      const m = memberById(id);
      if (!m) return '';
      return `<div class="mini" style="${avatarStyle(m)}">${avatarInitial(m)}</div>`;
    }).join('');
    const isOrd = isOrderEvent(ev);
    if (isOrd) item.classList.add('order');
    const gcalMark = isOrd ? '🛠 受注 ・ ' : ev['取込元'] === 'gcal' ? '📅 ' : '';
    const barBg = isOrd ? orderBackground(ev, 'to bottom') : eventBackground(ev, 'to bottom');
    item.innerHTML = `<div class="bar" style="background:${barBg}"></div>
      <div class="info"><div class="t">${esc(ev['タイトル'])}</div>
      <div class="sub">${gcalMark}${esc(time)}${esc(period)}${placeLinkHtml(ev['場所'])}${ev['メモ'] ? ' ・ ' + linkify(ev['メモ']) : ''}</div></div>
      <div class="faces">${faces}</div>`;
    // 受注には依頼者の名前が入っているため、家族のLINEへ誤って送らないよう共有ボタンを出さない
    if (!isOrd) {
      const lineBtn = document.createElement('button');
      lineBtn.type = 'button';
      lineBtn.className = 'line-btn';
      lineBtn.textContent = 'LINE';
      lineBtn.onclick = (e) => {
        e.stopPropagation();
        shareEventToLine(ev);
      };
      item.appendChild(lineBtn);
    }
    // メモ内リンクをタップしたときは編集画面を開かず、リンク先へ飛ばす
    item.onclick = (e) => {
      if (e.target.closest && e.target.closest('a.memo-link')) return;
      closeOverlay('daySheet');
      openEventEditor(ev);
    };
    list.appendChild(item);
  });
  $('daySheet').classList.remove('hidden');
}

// ---------- 場所（地図） ----------

// 場所欄の文字から、地図で開くURLを作る。空なら空文字
function mapSearchUrl(place) {
  const q = String(place || '').trim();
  return q ? 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q) : '';
}

// 日の一覧に出す「📍場所」。タップすると地図が開く（a.memo-link なので編集画面は開かない）。空なら何も出さない
function placeLinkHtml(place) {
  const url = mapSearchUrl(place);
  if (!url) return '';
  return ` ・ 📍<a href="${esc(url)}" class="memo-link" target="_blank" rel="noopener noreferrer">${esc(String(place).trim())}</a>`;
}

// 編集画面の場所欄の直下に、地図で開くリンクを出す
function renderPlaceLink() {
  const box = $('evPlaceLink');
  const place = $('evPlace').value.trim();
  box.innerHTML = '';
  box.classList.toggle('hidden', !place);
  if (!place) return;
  const a = document.createElement('a');
  a.className = 'memo-link-chip';
  a.href = mapSearchUrl(place);
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = '📍 地図で開く';
  box.appendChild(a);
}

// ---------- LINE共有 ----------

function fmtDateJP(dstr) {
  const d = new Date(dstr + 'T00:00:00');
  const wd = ['日', '月', '火', '水', '木', '金', '土'][d.getDay()];
  return `${d.getMonth() + 1}/${d.getDate()}(${wd})`;
}

function shareEventToLine(ev) {
  const end = ev['終了日'] || ev['開始日'];
  const period = ev['開始日'] === end ? fmtDateJP(ev['開始日']) : `${fmtDateJP(ev['開始日'])}〜${fmtDateJP(end)}`;
  const time = ev['終日'] === 'ON' ? '終日' : `${ev['開始時刻'] || ''}${ev['終了時刻'] ? '〜' + ev['終了時刻'] : ''}`;
  const names = (ev['メンバー'] || '').split(',').filter(String)
    .map((id) => (memberById(id) || {})['名前']).filter(Boolean).join('・');
  let text = `【家族カレンダー】\n■ ${ev['タイトル']}\n${period} ${time}`;
  if (names) text += `\n対象: ${names}`;
  if (ev['場所']) text += `\n場所: ${ev['場所']}`;
  if (ev['メモ']) text += `\nメモ: ${ev['メモ']}`;
  sendTextToLine(text);
}

// ---------- カレンダーそのものを家族へ送る ----------

// 家族コード付きのURL。開くだけで入れる（起動時に ?code= を読む）ので、家族以外には送らない
function inviteUrl(base, key) {
  return base + '?code=' + encodeURIComponent(key);
}

function inviteLineText(base, key) {
  return `【家族カレンダー】\n下のリンクを開くと、家族の予定が見られます。\n${inviteUrl(base, key)}\n家族コード：${key}（聞かれたときだけ入力）\n※家族専用のリンクです。ほかの人には送らないでください。`;
}

// LINEの共有リンク（line.me/R/share）はスマホのLINEアプリでしか開かない。
// PCのブラウザではLINEのトップページへ飛ぶだけなので、スマホかどうかで送り方を分ける
function isPhoneLike(ua, touchPoints) {
  if (/Android|iPhone|iPad|iPod/i.test(ua || '')) return true;
  // iPadは「Macintosh」と名乗るので、指で触れる点の数で見分ける
  return /Macintosh/i.test(ua || '') && Number(touchPoints || 0) > 1;
}

async function copyText(text, fallbackEl) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    // 古い端末・許可のない画面では、入力欄を選んでからコピーの命令を出す
    const el = fallbackEl || document.createElement('textarea');
    if (!fallbackEl) { el.value = text; document.body.appendChild(el); }
    el.select();
    const ok = document.execCommand('copy');
    if (!fallbackEl) el.remove();
    return ok;
  }
}

async function sendTextToLine(text) {
  if (isPhoneLike(navigator.userAgent, navigator.maxTouchPoints)) {
    window.location.href = 'https://line.me/R/share?text=' + encodeURIComponent(text);
    return;
  }
  const ok = await copyText(text);
  toast(ok ? 'コピーしました。LINEのトークに貼り付けて送ってください' : 'コピーできませんでした');
}

function shareAppToLine() {
  if (!state.key) return toast('家族コードが読み込めていません');
  if (!confirm('カレンダーを開くリンクをLINEで送ります。\n開くだけで予定が見られるリンクなので、家族だけに送ってください。')) return;
  const base = location.origin + location.pathname;
  sendTextToLine(inviteLineText(base, state.key));
}

// ---------- 予定を文章にする（期間と家族で絞る） ----------

// 期間（開始日〜終了日）にかかり、選んだ家族が1人でも関係する予定を、日付順の文章にする。
// 受注（依頼者の名前が入る）と祝日、家族の指定がない予定は入れない。名前は選んだ家族だけを出す
function eventsText(events, members, memberIds, fromStr, toStr) {
  const nameOf = (id) => ((members || []).find((m) => m.id === id) || {})['名前'];
  const picked = (members || []).filter((m) => memberIds.has(m.id)).map((m) => m['名前']);
  const list = (events || []).filter((ev) => {
    if (!ev['開始日'] || isHoliday(ev) || isOrderEvent(ev)) return false;
    if (ev['開始日'] > toStr || (ev['終了日'] || ev['開始日']) < fromStr) return false;
    // 題に「記念日」を含む終日の予定は入れない（Googleカレンダーから本人の予定として入る記念日があるため）
    if (ev['終日'] === 'ON' && String(ev['タイトル'] || '').includes('記念日')) return false;
    const ids = (ev['メンバー'] || '').split(',').filter(String);
    return ids.some((id) => memberIds.has(id));
  }).sort((a, b) => (a['開始日'] + (a['終日'] === 'ON' ? '0' : '1' + (a['開始時刻'] || '')))
    .localeCompare(b['開始日'] + (b['終日'] === 'ON' ? '0' : '1' + (b['開始時刻'] || ''))));
  const lines = list.map((ev) => {
    const end = ev['終了日'] || ev['開始日'];
    const day = ev['開始日'] === end ? fmtDateJP(ev['開始日']) : `${fmtDateJP(ev['開始日'])}〜${fmtDateJP(end)}`;
    const time = ev['終日'] === 'ON' ? '' : ` ${ev['開始時刻'] || ''}${ev['終了時刻'] ? '〜' + ev['終了時刻'] : ''}`;
    const names = (ev['メンバー'] || '').split(',').filter((id) => memberIds.has(id)).map(nameOf).filter(Boolean).join('・');
    // だれの予定かは、2人以上を選んだときだけ添える（1人なら見出しで分かる）
    const who = picked.length > 1 && names ? `（${names}）` : '';
    return `${day}${time} ${ev['タイトル'] || ''}${ev['場所'] ? ' ＠' + ev['場所'] : ''}${who}`;
  });
  const head = `【予定】${fmtDateJP(fromStr)}〜${fmtDateJP(toStr)}${picked.length ? ' ' + picked.join('・') : ''}`;
  return head + '\n' + (lines.length ? lines.join('\n') : '予定はありません');
}

// 期間のうち、選んだ曜日で、選んだ家族のだれにも予定がない日を文章にする。今日より前の日は出さない。
// 終日・日をまたぐ予定がある日は出さず、時刻の決まった予定だけの日は時間帯を添えて出す。
// 予定として数えないもの：受注・祝日・題に「記念日」を含む終日の予定・だれの予定でもないもの（eventsText と同じ）
function freeDaysText(events, members, memberIds, fromStr, toStr, weekdays, today) {
  const picked = (members || []).filter((m) => memberIds.has(m.id)).map((m) => m['名前']);
  const busy = (events || []).filter((ev) => {
    if (!ev['開始日'] || isHoliday(ev) || isOrderEvent(ev)) return false;
    if (ev['開始日'] > toStr || (ev['終了日'] || ev['開始日']) < fromStr) return false;
    if (ev['終日'] === 'ON' && String(ev['タイトル'] || '').includes('記念日')) return false;
    return (ev['メンバー'] || '').split(',').some((id) => memberIds.has(id));
  });
  const lines = [];
  // 日付は文字のまま1日ずつ進める（端末の時差で日がずれないよう、UTCの正午で数える）
  for (let t = Date.parse(fromStr + 'T12:00:00Z'), end = Date.parse(toStr + 'T12:00:00Z'); t <= end; t += 86400000) {
    const d = new Date(t);
    const dstr = d.toISOString().slice(0, 10);
    if (dstr < today || !weekdays.has(d.getUTCDay())) continue;
    const on = busy.filter((ev) => ev['開始日'] <= dstr && dstr <= (ev['終了日'] || ev['開始日']));
    // 終日・日をまたぐ予定がある日は、空いていない
    if (on.some((ev) => ev['終日'] === 'ON' || (ev['終了日'] || ev['開始日']) !== ev['開始日'])) continue;
    const times = on.map((ev) => `${ev['開始時刻'] || ''}${ev['終了時刻'] ? '〜' + ev['終了時刻'] : '〜'}`).sort();
    lines.push(fmtDateJP(dstr) + (times.length ? `（${times.join('・')}は予定あり）` : ''));
  }
  const head = `【空いている日】${fmtDateJP(fromStr)}〜${fmtDateJP(toStr)}${picked.length ? ' ' + picked.join('・') : ''}`;
  return head + '\n' + (lines.length ? lines.join('\n') : '空いている日はありません');
}

// mode: 'events'＝予定を書き出す／'free'＝空いている日を拾う
function openTextModal(mode) {
  // 最初は、表示中の月の1日〜末日・いま表示している家族・全部の曜日
  state.txMode = mode === 'free' ? 'free' : 'events';
  state.txWeekdays = new Set([0, 1, 2, 3, 4, 5, 6]);
  $('txFrom').value = ymd(new Date(state.year, state.month, 1));
  $('txTo').value = ymd(new Date(state.year, state.month + 1, 0));
  state.txMembers = new Set(state.members.filter((m) => !state.hidden.has(m.id)).map((m) => m.id));
  renderTextModal();
  $('textModal').classList.remove('hidden');
}

function renderTextModal() {
  const box = $('txMembers');
  box.innerHTML = '';
  state.members.forEach((m) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'member-chip' + (state.txMembers.has(m.id) ? ' sel' : '');
    btn.innerHTML = `<div class="avatar" style="${avatarStyle(m)};border-color:${m['色']}">${avatarInitial(m)}</div>
      <div class="chip-name">${esc(m['名前'])}</div>`;
    btn.onclick = () => {
      if (state.txMembers.has(m.id)) state.txMembers.delete(m.id);
      else state.txMembers.add(m.id);
      renderTextModal();
    };
    box.appendChild(btn);
  });
  const free = state.txMode === 'free';
  $('txTitle').textContent = free ? '空いている日を調べる' : '予定を文章にする';
  $('txModeEvents').classList.toggle('sel', !free);
  $('txModeFree').classList.toggle('sel', free);
  $('txWeekdayWrap').classList.toggle('hidden', !free);
  $('txHint').textContent = free
    ? '選んだ人のだれにも予定がない日です。終日の予定がある日は出ません。受注・祝日・記念日は予定に数えません。'
    : '受注・祝日・記念日と、だれの予定でもないものは入りません。';
  const wbox = $('txWeekdays');
  wbox.innerHTML = '';
  ['日', '月', '火', '水', '木', '金', '土'].forEach((label, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'weekday-chip' + (state.txWeekdays.has(i) ? ' sel' : '');
    b.textContent = label;
    b.onclick = () => {
      if (state.txWeekdays.has(i)) state.txWeekdays.delete(i);
      else state.txWeekdays.add(i);
      renderTextModal();
    };
    wbox.appendChild(b);
  });
  const from = $('txFrom').value;
  const to = $('txTo').value;
  $('txOut').value = !from || !to || from > to
    ? '期間を選んでください（開始日は終了日より前にします）'
    : state.txMembers.size === 0
      ? '家族を1人以上選んでください'
      : !free
        ? eventsText(state.events, state.members, state.txMembers, from, to)
        : state.txWeekdays.size === 0
          ? '曜日を1つ以上選んでください'
          : freeDaysText(state.events, state.members, state.txMembers, from, to, state.txWeekdays, todayStr());
}

async function copyEventsText() {
  const ok = await copyText($('txOut').value, $('txOut'));
  toast(ok ? 'コピーしました' : 'コピーできませんでした');
}

// ---------- 予定エディタ ----------

function newId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

// ---------- 繰り返し・連続日程 ----------

const REPEAT_MAX = 20; // GASのsaveEventsが1回で受け付ける上限（AI_MAX_EVENTS）に合わせる

function addDaysStr(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// 毎月は元の日付の「日」に揃える。その月に無い日（31日など）は月末に寄せる
function addMonthsStr(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

function daysBetweenStr(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

// 期間のある予定（開始日≠終了日）に「毎日」を付けると、1日ずつずれた同じ帯が重なって並ぶ
// （2026-11-04 書類提出期限が4本重なった）。期間予定では毎日を使わせない
function isDailyOnSpan(kind, start, end) {
  return kind === 'daily' && !!start && !!end && start !== end;
}

// 1件の予定を、繰り返しの種類（daily/weekly/biweekly/monthly）と回数ぶんに増やす。
// 1件目は元のIDのまま、2件目以降は新しいID。期間のある予定は日数を保ったままずらす
function expandRepeat(ev, kind, count) {
  const n = Math.max(1, Math.min(REPEAT_MAX, Number(count) || 1));
  if (kind === 'none' || n === 1) return [ev];
  if (isDailyOnSpan(kind, ev['開始日'], ev['終了日'])) return [ev];
  const span = daysBetweenStr(ev['開始日'], ev['終了日'] || ev['開始日']);
  const out = [];
  for (let i = 0; i < n; i++) {
    let start;
    if (kind === 'daily') start = addDaysStr(ev['開始日'], i);
    else if (kind === 'weekly') start = addDaysStr(ev['開始日'], i * 7);
    else if (kind === 'biweekly') start = addDaysStr(ev['開始日'], i * 14);
    else start = addMonthsStr(ev['開始日'], i);
    out.push(Object.assign({}, ev, {
      id: i === 0 ? ev.id : newId(),
      '開始日': start,
      '終了日': addDaysStr(start, span),
    }));
  }
  return out;
}

const REPEAT_LABELS = { daily: '毎日', weekly: '毎週', biweekly: '隔週', monthly: '毎月' };

// AIが返した「繰り返し」を {kind, count} にする。使えない値は null（繰り返しなし）
function aiRepeatOf(ev) {
  const r = ev && ev['繰り返し'];
  if (!r || !REPEAT_LABELS[r['種類']]) return null;
  const count = Math.floor(Number(r['回数']));
  if (!(count >= 2)) return null;
  if (isDailyOnSpan(r['種類'], ev['開始日'], ev['終了日'])) return null;
  return { kind: r['種類'], count: Math.min(count, REPEAT_MAX) };
}

// 選択画面に出す「毎週・全8回（11/10(火)〜12/29(火)）」の表記
function aiRepeatText(ev) {
  const rep = aiRepeatOf(ev);
  if (!rep) return '';
  const list = expandRepeat({ id: '', '開始日': ev['開始日'], '終了日': ev['終了日'] || ev['開始日'] }, rep.kind, rep.count);
  return `${REPEAT_LABELS[rep.kind]}・全${list.length}回（${fmtDateJP(list[0]['開始日'])}〜${fmtDateJP(list[list.length - 1]['開始日'])}）`;
}

function openEventEditor(ev) {
  const isNew = !ev || !ev.id;
  // 新規予定はここでIDを確定させる。保存ボタンが多重タップされても
  // 同じIDで送信されるため、サーバー側は同じ行を上書きするだけになり重複行が生まれない
  state.editingEventId = isNew ? newId() : ev.id;
  $('eventModalTitle').textContent = ev ? '予定を編集' : '予定を追加';
  $('evTitle').value = ev ? ev['タイトル'] : '';
  const base = state.selectedDate || todayStr();
  $('evStart').value = ev ? ev['開始日'] : base;
  $('evEnd').value = ev ? (ev['終了日'] || ev['開始日']) : base;
  $('evAllDay').checked = ev ? ev['終日'] === 'ON' : true;
  $('evTimeStart').value = ev ? ev['開始時刻'] : '';
  $('evTimeEnd').value = ev ? ev['終了時刻'] : '';
  $('evPlace').value = ev ? (ev['場所'] || '') : '';
  renderPlaceLink();
  $('evMemo').value = ev ? ev['メモ'] : '';
  renderMemoLinks();
  $('evGmail').checked = ev ? ev['Gmail転記'] === 'ON' : false;
  $('evTodo').checked = ev ? ev['要対応'] === 'ON' : false;
  $('evDelete').classList.toggle('hidden', isNew);
  $('evSave').disabled = false;
  $('evSave').textContent = '保存';
  state.dupConfirmKey = '';
  // 繰り返しは新規予定だけ。取込予定や既存予定の編集では出さない
  state.aiNeedMember = false;
  $('evRepeatRow').classList.toggle('hidden', !isNew);
  $('evRepeat').value = 'none';
  $('evRepeatCount').value = '4';
  updateRepeatRow();
  state.evSelectedMembers = new Set((ev ? ev['メンバー'] : '').split(',').filter(String));
  renderEvMemberSelect();
  updateTimeRow();
  applyGcalNotice(ev);
  applyOrderNotice(ev);
  $('eventModal').classList.remove('hidden');
}

// 受注の予定は、オーダー進捗の同期が毎時上書きする。ここで直しても戻ってしまうため、
// 編集画面は見るだけにして、案内と進捗ページへのリンクを出す。
// 編集画面は他の予定と使い回すので、受注でないときは必ず元の状態へ戻す
const ORDER_LOCK_FIELDS = ['evTitle', 'evStart', 'evEnd', 'evAllDay', 'evTimeStart', 'evTimeEnd', 'evPlace', 'evMemo', 'evTodo', 'evGmail'];
function applyOrderNotice(ev) {
  const isOrd = isOrderEvent(ev);
  $('evOrderNotice').classList.toggle('hidden', !isOrd);
  $('eventModal').classList.toggle('order-readonly', isOrd);
  ORDER_LOCK_FIELDS.forEach((id) => { $(id).disabled = isOrd; });
  $('evSave').classList.toggle('hidden', isOrd);
  if (isOrd) {
    $('eventModalTitle').textContent = '受注の予定（自動で更新されます）';
    $('evDelete').classList.add('hidden');
  }
}

// 編集画面のメモはtextareaでリンクにできないため、直下にタップできるリンクを並べる
function renderMemoLinks() {
  const box = $('evMemoLinks');
  const urls = [...new Set(extractUrls($('evMemo').value))];
  box.innerHTML = '';
  box.classList.toggle('hidden', urls.length === 0);
  if (!urls.length) return;
  const label = document.createElement('div');
  label.className = 'field-label';
  label.textContent = 'メモ内のリンク（タップで開きます）';
  box.appendChild(label);
  urls.forEach((u) => {
    const a = document.createElement('a');
    a.className = 'memo-link-chip';
    a.href = u;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = u;
    box.appendChild(a);
  });
}

function updateRepeatRow() {
  // 期間予定では「毎日」を選べなくする。選ばれていたら「しない」へ戻す
  const span = isDailyOnSpan('daily', $('evStart').value, $('evEnd').value);
  const dailyOpt = $('evRepeat').querySelector('option[value="daily"]');
  if (dailyOpt) {
    dailyOpt.disabled = span;
    dailyOpt.textContent = span ? '毎日（期間のある予定では使えません）' : '毎日';
  }
  if (span && $('evRepeat').value === 'daily') {
    $('evRepeat').value = 'none';
    toast('期間のある予定は「毎日」で繰り返せません（帯が重なるため）');
  }
  $('evRepeatCountWrap').classList.toggle('hidden', $('evRepeat').value === 'none');
}

function renderEvMemberSelect() {
  const box = $('evMembers');
  box.innerHTML = '';
  // AIが担当者を読み取れなかったときは、選ぶまで保存できないことを枠と文言で示す
  const need = state.aiNeedMember && state.evSelectedMembers.size === 0;
  box.classList.toggle('need-pick', need);
  $('evMembersLabel').textContent = need
    ? '誰の予定ですか？（家族をタップして選んでください）'
    : '関係する家族（タップで選択）';
  state.members.forEach((m) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'member-chip' + (state.evSelectedMembers.has(m.id) ? ' sel' : '');
    btn.innerHTML = `<div class="avatar" style="${avatarStyle(m)};border-color:${m['色']}">${avatarInitial(m)}</div>
      <div class="chip-name">${esc(m['名前'])}</div>`;
    btn.onclick = () => {
      if (state.evSelectedMembers.has(m.id)) state.evSelectedMembers.delete(m.id);
      else state.evSelectedMembers.add(m.id);
      renderEvMemberSelect();
    };
    box.appendChild(btn);
  });
}

// 取込予定であることと、日付変更がGoogleカレンダー側へ書き戻される旨を出す
function applyGcalNotice(ev) {
  const isGcal = !!(ev && ev['取込元'] === 'gcal');
  $('evGcalNotice').classList.toggle('hidden', !isGcal);
  if (isGcal) {
    const d = String(ev['開始日'] || '').split('-');
    $('evGcalOpen').href = d.length === 3
      ? `https://calendar.google.com/calendar/u/0/r/day/${d[0]}/${Number(d[1])}/${Number(d[2])}`
      : 'https://calendar.google.com/calendar/u/0/r';
  }
}

// 取込予定の日付・時刻が変更されたか
function gcalTimeChanged(orig, ev) {
  if (!orig || orig['取込元'] !== 'gcal' || !orig['取込キー']) return false;
  return orig['開始日'] !== ev['開始日'] ||
    (orig['終了日'] || orig['開始日']) !== ev['終了日'] ||
    (orig['終日'] === 'ON' ? 'ON' : 'OFF') !== ev['終日'] ||
    (orig['開始時刻'] || '') !== ev['開始時刻'] ||
    (orig['終了時刻'] || '') !== ev['終了時刻'];
}

// 取込予定の日付変更は、Googleカレンダー側のその回を書き換えてから取り込み直す。
// 移動した回は取込キー（元の開始日時）が変わって別の行として入るため、
// 同期後に元の行を消して重複を残さない
async function moveGcalEvent(orig, ev) {
  try {
    await api('updateGcalTime', {
      gkey: orig['取込キー'],
      startDate: ev['開始日'],
      endDate: ev['終了日'],
      allDay: ev['終日'],
      startTime: ev['開始時刻'],
      endTime: ev['終了時刻'],
    });
  } catch (e) {
    // ここで失敗した場合、Googleカレンダーは変更されていない
    throw new Error(`①Googleカレンダーの更新に失敗（${e.message}）。予定は変更されていません`);
  }
  try {
    applyData(await api('syncNow'));
  } catch (e) {
    // Googleカレンダーは動いているので、取り込み直しだけやり直せば復旧する
    throw new Error(`②取り込み直しに失敗（${e.message}）。Googleカレンダー側は変更済みなので、⚙設定の「Googleカレンダーを今すぐ同期」を押してください`);
  }
  if (state.events.some((x) => x.id === orig.id)) {
    try {
      applyData(await api('deleteEvent', { id: orig.id }));
    } catch (e) {
      // 同期側が取込元に無くなった行を掃除している場合はここで落ちても問題ない
    }
  }
}

function updateTimeRow() {
  $('timeRow').style.display = $('evAllDay').checked ? 'none' : 'flex';
}

async function saveEvent() {
  // 画面側で保存ボタンは隠しているが、万一ここへ来ても受注の予定は書き換えない
  if (isOrderEvent(state.events.find((x) => x.id === state.editingEventId))) {
    return toast('受注の予定はここでは変更できません（オーダー進捗で更新してください）');
  }
  const title = $('evTitle').value.trim();
  if (!title) return toast('タイトルを入力してください');
  if (!$('evStart').value) return toast('開始日を入力してください');
  let end = $('evEnd').value || $('evStart').value;
  if (end < $('evStart').value) end = $('evStart').value;
  if (state.aiNeedMember && state.evSelectedMembers.size === 0) {
    renderEvMemberSelect();
    return toast('誰の予定か、家族をタップして選んでください');
  }
  const ev = {
    id: state.editingEventId,
    'タイトル': title,
    '開始日': $('evStart').value,
    '終了日': end,
    '終日': $('evAllDay').checked ? 'ON' : 'OFF',
    '開始時刻': $('evAllDay').checked ? '' : $('evTimeStart').value,
    '終了時刻': $('evAllDay').checked ? '' : $('evTimeEnd').value,
    'メンバー': [...state.evSelectedMembers].join(','),
    // 場所は空でも送る（GASは「送られなかった項目」だけ元の値を残すので、消したいときは空文字が必要）。
    // 編集画面を開いた時点で元の場所が入力欄に入っているため、触らなければ元のまま保存される
    '場所': $('evPlace').value.trim(),
    'メモ': $('evMemo').value.trim(),
    'Gmail転記': $('evGmail').checked ? 'ON' : 'OFF',
    '要対応': $('evTodo').checked ? 'ON' : 'OFF',
  };
  // 同じ予定がすでにあれば、1回目の保存では登録せず確認を出す（もう一度押すと登録）
  const dup = findDuplicateEvent(state.events, ev);
  if (dup) {
    const key = ev['タイトル'] + '|' + ev['開始日'];
    if (state.dupConfirmKey !== key) {
      state.dupConfirmKey = key;
      $('evSave').textContent = 'それでも登録';
      return toast(`同じ予定が登録済みです（${dup['開始日']}「${dup['タイトル']}」）。それでも登録するなら、もう一度押してください`);
    }
  }
  // Googleカレンダー取込予定の編集時はタグを引き継ぐ（次回同期で洗い替え対象に保つ）
  const orig = state.events.find((x) => x.id === state.editingEventId);
  if (orig && orig['取込元']) {
    ev['取込元'] = orig['取込元'];
    ev['取込キー'] = orig['取込キー'];
  }
  // disabledにするとブラウザは以降のクリックを無視するため、多重タップでも二重送信されない
  const saveBtn = $('evSave');
  saveBtn.disabled = true;
  saveBtn.textContent = '保存中…';
  await busy(async () => {
    if (gcalTimeChanged(orig, ev)) {
      await moveGcalEvent(orig, ev);
      closeOverlay('eventModal');
      renderGrid();
      toast('Googleカレンダーを更新して取り込み直しました');
      return;
    }
    const repeatKind = $('evRepeatRow').classList.contains('hidden') ? 'none' : $('evRepeat').value;
    if (repeatKind !== 'none') {
      // 繰り返しは新規予定のみ。Gmail転記は大量送信を避けるため付けない（GAS側も転記しない）
      const events = expandRepeat(Object.assign({}, ev, { 'Gmail転記': 'OFF' }), repeatKind, $('evRepeatCount').value);
      const res = await api('saveEvents', { events });
      applyData(res);
      closeOverlay('eventModal');
      renderGrid();
      toast(`${res.saved}件の予定を登録しました`);
      return;
    }
    let data;
    try {
      data = await api('saveEvent', { event: ev });
    } catch (e) {
      // 通信の途中で切れると、サーバー側は保存済みでも応答だけ受け取れないことがある。
      // IDは端末側で決めているので、読み直してその予定が届いているかを確かめる
      if (!(await confirmEventSaved(ev))) throw e;
      data = {};
    }
    applyData(data);
    closeOverlay('eventModal');
    renderGrid();
    toast(data.mail ? `保存しました（Gmail: ${data.mail}）` : '保存しました');
  });
  saveBtn.disabled = false;
  saveBtn.textContent = '保存';
}

// 同じタイトル・同じ開始日の別の予定があれば返す（空白の種類と全角半角のゆれは無視する）
function findDuplicateEvent(events, ev) {
  const norm = (t) => String(t || '').normalize('NFKC').replace(/\s+/g, '');
  const key = norm(ev['タイトル']);
  return (events || []).find((x) => x.id !== ev.id && x['開始日'] === ev['開始日'] && norm(x['タイトル']) === key) || null;
}

// 保存時に通信エラーになった予定が、実際にはサーバーへ届いているかを確かめる
async function confirmEventSaved(ev) {
  try {
    applyData(await api('listAll'));
  } catch (e) {
    return false;
  }
  return state.events.some((x) => isSameSavedEvent(x, ev));
}

// サーバーに届いた行が、送った内容と一致するか。
// 時刻はスプレッドシート側で「8:30」のように先頭の0が落ちることがあるため比べない
function isSameSavedEvent(saved, sent) {
  if (!saved || !sent || saved.id !== sent.id) return false;
  return ['タイトル', '開始日', '終了日', 'メンバー', 'メモ']
    .every((k) => String(saved[k] || '') === String(sent[k] || ''));
}

async function deleteEvent() {
  if (isOrderEvent(state.events.find((x) => x.id === state.editingEventId))) {
    return toast('受注の予定はここでは削除できません（オーダー進捗で更新してください）');
  }
  if (!confirm('この予定を削除しますか？')) return;
  await busy(async () => {
    applyData(await api('deleteEvent', { id: state.editingEventId }));
    closeOverlay('eventModal');
    renderGrid();
    toast('削除しました');
  });
}

// ---------- メンバーエディタ ----------

function openMemberEditor(m) {
  state.editingMemberId = m ? m.id : '';
  state.memberPhoto = m ? m['写真'] : '';
  photoEdit.img = null;
  $('photoAdjust').classList.add('hidden');
  $('mPhoto').value = '';
  $('memberModalTitle').textContent = m ? '家族を編集' : '家族を追加';
  $('mName').value = m ? m['名前'] : '';
  $('mColor').value = m && /^#[0-9a-fA-F]{6}$/.test(m['色']) ? m['色'] : '#4a7cf0';
  $('mEmail').value = m ? m['メール'] : '';
  $('mPhone').value = m ? (m['電話番号'] || '') : '';
  $('mGcal').value = m ? (m['GoogleカレンダーID'] || '') : '';
  $('mNotify').checked = m ? m['通知'] === 'ON' : true;
  $('mDelete').classList.toggle('hidden', !m);
  updatePhotoPreview();
  $('memberModal').classList.remove('hidden');
}

function updatePhotoPreview() {
  const p = $('mPhotoPreview');
  if (state.memberPhoto) {
    p.style.backgroundImage = `url(${state.memberPhoto})`;
    p.textContent = '';
  } else {
    p.style.backgroundImage = '';
    p.style.backgroundColor = $('mColor').value;
    p.textContent = ($('mName').value || '？').slice(0, 1);
  }
}

// 写真トリミング編集（ドラッグ=位置 / スライダー=拡大率）
const photoEdit = { img: null, scale: 1, cx: 0.5, cy: 0.5 };

function handlePhoto(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      photoEdit.img = img;
      photoEdit.scale = 1;
      photoEdit.cx = 0.5;
      photoEdit.cy = 0.5;
      $('mZoom').value = '1';
      $('photoAdjust').classList.remove('hidden');
      renderPhotoCrop();
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function renderPhotoCrop() {
  const img = photoEdit.img;
  if (!img) return;
  const crop = Math.min(img.width, img.height) / photoEdit.scale;
  // 切り抜き中心を画像内に収める
  const cx = Math.min(Math.max(photoEdit.cx * img.width, crop / 2), img.width - crop / 2);
  const cy = Math.min(Math.max(photoEdit.cy * img.height, crop / 2), img.height - crop / 2);
  photoEdit.cx = cx / img.width;
  photoEdit.cy = cy / img.height;
  const size = 192;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d').drawImage(img, cx - crop / 2, cy - crop / 2, crop, crop, 0, 0, size, size);
  state.memberPhoto = canvas.toDataURL('image/jpeg', 0.75);
  updatePhotoPreview();
}

function bindPhotoAdjust() {
  const preview = $('mPhotoPreview');
  let dragging = false;
  let lastX = 0;
  let lastY = 0;
  let raf = 0;
  preview.addEventListener('pointerdown', (e) => {
    if (!photoEdit.img) return;
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    try { preview.setPointerCapture(e.pointerId); } catch (err) {}
  });
  preview.addEventListener('pointermove', (e) => {
    if (!dragging || !photoEdit.img) return;
    const img = photoEdit.img;
    const crop = Math.min(img.width, img.height) / photoEdit.scale;
    const previewPx = preview.clientWidth;
    // 指の移動方向に画像が付いてくるよう中心を逆方向へ
    photoEdit.cx -= (e.clientX - lastX) * crop / (previewPx * img.width);
    photoEdit.cy -= (e.clientY - lastY) * crop / (previewPx * img.height);
    lastX = e.clientX;
    lastY = e.clientY;
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; renderPhotoCrop(); });
  });
  const end = () => { dragging = false; };
  preview.addEventListener('pointerup', end);
  preview.addEventListener('pointercancel', end);
  $('mZoom').oninput = () => {
    photoEdit.scale = Number($('mZoom').value);
    renderPhotoCrop();
  };
}

async function saveMember() {
  const name = $('mName').value.trim();
  if (!name) return toast('名前を入力してください');
  const m = {
    id: state.editingMemberId,
    '名前': name,
    '色': $('mColor').value,
    '写真': state.memberPhoto,
    'メール': $('mEmail').value.trim(),
    '電話番号': $('mPhone').value.trim(),
    'GoogleカレンダーID': $('mGcal').value.trim(),
    '通知': $('mNotify').checked ? 'ON' : 'OFF',
    '表示順': state.editingMemberId
      ? (memberById(state.editingMemberId) || {})['表示順'] || String(state.members.length)
      : String(state.members.length + 1),
  };
  await busy(async () => {
    applyData(await api('saveMember', { member: m }));
    closeOverlay('memberModal');
    renderAll();
    renderSettingsMembers();
    toast('保存しました');
  });
}

async function deleteMember() {
  if (!confirm('この家族を削除しますか？（予定は残ります）')) return;
  await busy(async () => {
    applyData(await api('deleteMember', { id: state.editingMemberId }));
    closeOverlay('memberModal');
    renderAll();
    renderSettingsMembers();
    toast('削除しました');
  });
}

// ---------- 設定 ----------

function openSettings() {
  $('sFamilyName').value = state.settings.familyName || '';
  const sel = $('sNotifyHour');
  sel.innerHTML = '';
  for (let h = 0; h < 24; h++) {
    const opt = document.createElement('option');
    opt.value = String(h);
    opt.textContent = `${h}時台`;
    sel.appendChild(opt);
  }
  sel.value = state.settings.notifyHour || '17';
  $('sSound').checked = (state.settings.sound || 'ON') === 'ON';
  $('sFamilyCal').value = state.settings.familyCalendarId || '';
  renderSettingsMembers();
  $('settingsModal').classList.remove('hidden');
}

function renderSettingsMembers() {
  const list = $('sMemberList');
  list.innerHTML = '';
  state.members.forEach((m) => {
    const row = document.createElement('div');
    row.className = 'settings-member-row';
    row.innerHTML = `<div class="avatar" style="${avatarStyle(m)};border-color:${m['色']}">${avatarInitial(m)}</div>
      <div class="nm">${esc(m['名前'])}</div>
      <div class="meta">${m['メール'] ? '📧' : ''}${m['通知'] === 'ON' ? '🔔' : ''}</div>`;
    if (m['電話番号']) {
      const tel = document.createElement('button');
      tel.type = 'button';
      tel.className = 'tel-btn';
      tel.textContent = '📞 電話';
      tel.onclick = (e) => {
        e.stopPropagation();
        window.location.href = 'tel:' + m['電話番号'].replace(/[^\d+]/g, '');
      };
      row.appendChild(tel);
    }
    row.onclick = () => openMemberEditor(m);
    list.appendChild(row);
  });
}

async function saveSettings() {
  await busy(async () => {
    applyData(await api('saveSettings', {
      settings: {
        familyName: $('sFamilyName').value.trim(),
        notifyHour: $('sNotifyHour').value,
        sound: $('sSound').checked ? 'ON' : 'OFF',
        familyCalendarId: $('sFamilyCal').value.trim(),
      },
    }));
    closeOverlay('settingsModal');
    toast('設定を保存しました（通知時刻を更新）');
  });
}

// ---------- AI予定作成 ----------

let aiImage = null; // { data: base64, mime }

function openAiModal() {
  $('aiText').value = '';
  $('aiUrl').value = '';
  aiImage = null;
  $('aiImage').value = '';
  $('aiImgPreview').classList.add('hidden');
  $('aiModal').classList.remove('hidden');
}

function handleAiImage(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      // 読み取り精度と転送量のバランスで長辺1024pxに縮小
      const sc = Math.min(1, 1024 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * sc);
      c.height = Math.round(img.height * sc);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const dataUrl = c.toDataURL('image/jpeg', 0.8);
      aiImage = { data: dataUrl.split(',')[1], mime: 'image/jpeg' };
      const p = $('aiImgPreview');
      p.style.backgroundImage = `url(${dataUrl})`;
      p.classList.remove('hidden');
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

// 文章欄にURLだけ貼られることが多い。URL欄が空ならそちらから拾って
// ページ取得に回す（拾ったURLは文章から外す。URLが予定名になってしまうため）
function splitUrlFromText(text, url) {
  if (url) return { text: text, url: url };
  const m = String(text || '').match(/https?:\/\/[^\s　]+/);
  if (!m) return { text: text, url: '' };
  return { text: String(text).replace(m[0], '').trim(), url: m[0] };
}

async function runAiParse() {
  const input = splitUrlFromText($('aiText').value.trim(), $('aiUrl').value.trim());
  const text = input.text;
  const url = input.url;
  if (!text && !url && !aiImage) return toast('文章・ホームページ・写真のどれかを入れてください');
  if (url && !/^https?:\/\//i.test(url)) return toast('ホームページのURLは http:// か https:// から入れてください');
  const btn = $('aiRun');
  btn.disabled = true;
  btn.textContent = url ? 'ホームページを読んでいます…' : 'AIが考えています…';
  try {
    const payload = { text, url };
    if (aiImage) {
      payload.image = aiImage.data;
      payload.mime = aiImage.mime;
    }
    const data = await api('aiExtract', payload);
    closeOverlay('aiModal');
    const events = data.events || [];
    if (events.length === 1) {
      // 1件だけなら選ぶ必要がないので、今までどおり確認用のエディタへ流し込む
      const ev = events[0];
      state.selectedDate = ev['開始日'];
      // openEventEditorがev.id未設定＝新規と判定し、IDの発行と削除ボタン非表示を行う
      openEventEditor(ev);
      $('eventModalTitle').textContent = '予定を追加（AI作成・内容を確認してください）';
      // 担当者を読み取れなかった場合は、家族を選ぶまで保存できないようにする
      state.aiNeedMember = state.evSelectedMembers.size === 0;
      renderEvMemberSelect();
      // 文章から繰り返しを読み取れていたら、繰り返し欄に入れておく（確認・変更できる）
      const rep = aiRepeatOf(ev);
      if (rep) {
        $('evRepeat').value = rep.kind;
        $('evRepeatCount').value = String(rep.count);
        updateRepeatRow();
      }
    } else {
      openAiPickModal(events);
    }
  } catch (e) {
    toast('エラー: ' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'AIで作成';
  }
}

// ---------- やること（要対応の予定） ----------

// 期限が近い順。日付が過ぎたものを先頭に置き、取りこぼしに気づけるようにする
function todoEvents() {
  return state.events
    .filter((ev) => ev['要対応'] === 'ON')
    .sort((a, b) => String(a['開始日']).localeCompare(String(b['開始日'])));
}

function renderTodoBadge() {
  const n = todoEvents().length;
  const badge = $('todoBadge');
  badge.textContent = String(n);
  badge.classList.toggle('hidden', n === 0);
}

function openTodoModal() {
  renderTodoList();
  $('todoModal').classList.remove('hidden');
}

function renderTodoList() {
  const box = $('todoList');
  box.textContent = '';
  const list = todoEvents();
  if (list.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'todo-empty';
    empty.textContent = 'やることはありません。予定の編集画面で「要対応」にチェックを入れると、ここに出ます。';
    box.appendChild(empty);
    return;
  }
  const today = todayStr();
  list.forEach((ev) => {
    const row = document.createElement('label');
    row.className = 'todo-item';
    if (ev['開始日'] < today) row.classList.add('todo-overdue');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.onchange = () => clearTodo(ev.id);
    row.appendChild(cb);

    const body = document.createElement('div');
    body.className = 'todo-body';
    // 取込予定のタイトルにはよそのサイトの文字が入ることがあるため、文字として入れる
    body.appendChild(aiPickLine('todo-title', ev['タイトル'] || '(タイトルなし)'));
    const when = aiPickLine('todo-when', aiPickWhenText(ev) + (ev['開始日'] < today ? '  期限切れ' : ''));
    body.appendChild(when);
    if (ev['メモ']) body.appendChild(aiPickLine('todo-memo', ev['メモ']));
    row.appendChild(body);

    box.appendChild(row);
  });
}

async function clearTodo(id) {
  await busy(async () => {
    const data = await api('setTodo', { id, value: 'OFF' });
    applyData(data);
    renderTodoList();
    renderTodoBadge();
    renderGrid();
    toast('やることから外しました');
  });
}

// ---------- AIが見つけた予定の選択 ----------

let aiFoundEvents = []; // 選択画面に表示している、AIが読み取った予定
let aiDupConfirmKey = ''; // 重複の確認を出した時の選択内容（同じ選択でもう一度押されたら登録する）

function openAiPickModal(events) {
  aiFoundEvents = events || [];
  if (aiFoundEvents.length === 0) return toast('予定を見つけられませんでした');
  aiDupConfirmKey = '';
  renderAiPickList();
  $('aiPickModal').classList.remove('hidden');
}

function renderAiPickList() {
  const box = $('aiPickList');
  box.textContent = '';
  aiFoundEvents.forEach((ev, i) => {
    const row = document.createElement('label');
    row.className = 'ai-pick-item';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = true;
    cb.dataset.index = String(i);
    cb.onchange = updateAiPickCount;
    row.appendChild(cb);

    const body = document.createElement('div');
    body.className = 'ai-pick-body';
    // 読み取り結果にはよそのサイトの文字が入るため、HTMLとしてではなく文字として入れる
    body.appendChild(aiPickLine('ai-pick-title', ev['タイトル'] || '(タイトルなし)'));
    body.appendChild(aiPickLine('ai-pick-when', aiPickWhenText(ev)));
    const repText = aiRepeatText(ev);
    if (repText) body.appendChild(aiPickLine('ai-pick-repeat', '🔁 ' + repText));

    // 担当者は読み取れた場合も含め、1件ずつ家族アイコンで付け外しできる
    const who = document.createElement('div');
    who.className = 'ai-pick-members';
    body.appendChild(who);
    renderAiPickMembers(who, ev);
    if (ev['メモ']) body.appendChild(aiPickLine('ai-pick-memo', ev['メモ']));

    row.appendChild(body);
    box.appendChild(row);
  });
  updateAiPickCount();
}

// 選択画面の1件ぶんの担当者チップ。行全体を描き直すとチェック状態が戻るため、ここだけ描き直す
function renderAiPickMembers(box, ev) {
  box.innerHTML = '';
  const sel = new Set((ev['メンバー'] || '').split(',').filter(String));
  box.classList.toggle('need-pick', sel.size === 0);
  if (sel.size === 0) box.appendChild(aiPickLine('ai-pick-who-label', '誰の予定ですか？（タップして選択）'));
  const chips = document.createElement('div');
  chips.className = 'member-select ai-pick-chips';
  state.members.forEach((m) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'member-chip' + (sel.has(m.id) ? ' sel' : '');
    btn.innerHTML = `<div class="avatar" style="${avatarStyle(m)};border-color:${m['色']}">${avatarInitial(m)}</div>
      <div class="chip-name">${esc(m['名前'])}</div>`;
    btn.onclick = (e) => {
      // 行のラベルに反応してチェックが切り替わらないようにする
      e.preventDefault();
      e.stopPropagation();
      if (sel.has(m.id)) sel.delete(m.id); else sel.add(m.id);
      ev['メンバー'] = [...sel].join(',');
      renderAiPickMembers(box, ev);
    };
    chips.appendChild(btn);
  });
  box.appendChild(chips);
}

function aiPickLine(cls, text) {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  return el;
}

function aiPickWhenText(ev) {
  const end = ev['終了日'] || ev['開始日'];
  const period = ev['開始日'] === end
    ? fmtDateJP(ev['開始日'])
    : `${fmtDateJP(ev['開始日'])}〜${fmtDateJP(end)}`;
  const time = ev['終日'] === 'ON' || !ev['開始時刻']
    ? '終日'
    : `${ev['開始時刻']}${ev['終了時刻'] ? '〜' + ev['終了時刻'] : ''}`;
  return `${period} ${time}`;
}

function aiPickCheckboxes() {
  return [...$('aiPickList').querySelectorAll('input[type=checkbox]')];
}

function aiPickChecked() {
  return aiPickCheckboxes().filter((c) => c.checked).map((c) => aiFoundEvents[Number(c.dataset.index)]);
}

function updateAiPickCount() {
  const n = aiPickChecked().length;
  $('aiPickCount').textContent = `${n} / ${aiFoundEvents.length}件を選択中`;
  $('aiPickSave').disabled = n === 0;
  aiDupConfirmKey = '';
  $('aiPickSave').textContent = '選んだ予定を登録';
}

function setAiPickAll(checked) {
  aiPickCheckboxes().forEach((c) => { c.checked = checked; });
  updateAiPickCount();
}

async function saveAiPicked() {
  const picked = aiPickChecked();
  if (picked.length === 0) return toast('登録する予定を選んでください');
  if (picked.some((ev) => !ev['メンバー'])) {
    return toast('誰の予定か決まっていない予定があります。家族をタップして選んでください');
  }
  const btn = $('aiPickSave');
  // 登録済みの予定と同じものが混ざっていたら、1回目は登録せず確認を出す（同じ選択でもう一度押すと登録）
  const dups = picked.filter((ev) => findDuplicateEvent(state.events, { id: '', 'タイトル': ev['タイトル'], '開始日': ev['開始日'] }));
  if (dups.length > 0) {
    const key = picked.map((ev) => ev['タイトル'] + '|' + ev['開始日']).join(',');
    if (aiDupConfirmKey !== key) {
      aiDupConfirmKey = key;
      btn.textContent = 'それでも登録';
      return toast(`登録済みと同じ予定が${dups.length}件あります（${dups[0]['開始日']}「${dups[0]['タイトル']}」など）。外すか、それでも登録するならもう一度押してください`);
    }
  }
  // disabledにするとブラウザは以降のクリックを無視するため、多重タップでも二重送信されない
  btn.disabled = true;
  btn.textContent = '登録中…';
  await busy(async () => {
    // 二重登録を防ぐため、送る前に端末側でIDを発行する
    const events = picked.flatMap((ev) => {
      const base = {
        id: newId(),
        'タイトル': ev['タイトル'],
        '開始日': ev['開始日'],
        '終了日': ev['終了日'] || ev['開始日'],
        '終日': ev['終日'] === 'OFF' ? 'OFF' : 'ON',
        '開始時刻': ev['終日'] === 'OFF' ? (ev['開始時刻'] || '') : '',
        '終了時刻': ev['終日'] === 'OFF' ? (ev['終了時刻'] || '') : '',
        'メンバー': ev['メンバー'] || '',
        '場所': ev['場所'] || '',
        'メモ': ev['メモ'] || '',
        'Gmail転記': 'OFF',
      };
      const rep = aiRepeatOf(ev);
      return rep ? expandRepeat(base, rep.kind, rep.count) : [base];
    });
    // GASは1回20件までしか受け付けないため、超える分は小分けにして送る（黙って切り捨てられるのを防ぐ）
    let data = null;
    let saved = 0;
    for (let i = 0; i < events.length; i += REPEAT_MAX) {
      data = await api('saveEvents', { events: events.slice(i, i + REPEAT_MAX) });
      saved += data.saved || 0;
    }
    applyData(data);
    closeOverlay('aiPickModal');
    renderGrid();
    toast(`${saved}件の予定を登録しました`);
  });
  btn.disabled = false;
  btn.textContent = '選んだ予定を登録';
}

// ---------- 共通UI ----------

function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// メモ欄に書いたURLを拾う。全角の括弧・句読点はURLの区切りとして扱い、
// 末尾に付いた句読点・閉じ括弧・ひらがな（「〜です」等の助詞）はURLに含めない
const URL_RE = /https?:\/\/[^\s<>"'　、。，．！？；：（）「」『』【】〈〉《》〔〕｛｝＜＞”’…・]+/g;
const URL_TAIL_RE = /(?:[.,:;!?)\]]|[ぁ-ん])+$/;

function extractUrls(s) {
  return (String(s || '').match(URL_RE) || [])
    .map((u) => u.replace(URL_TAIL_RE, ''))
    .filter(Boolean);
}

// メモ内のURLだけをリンクにする。URL以外はエスケープしたまま表示する
function linkify(s) {
  const str = String(s || '');
  let out = '';
  let last = 0;
  let m;
  URL_RE.lastIndex = 0;
  while ((m = URL_RE.exec(str)) !== null) {
    const url = m[0].replace(URL_TAIL_RE, '');
    out += esc(str.slice(last, m.index));
    out += `<a href="${esc(url)}" class="memo-link" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
    out += esc(m[0].slice(url.length));
    last = m.index + m[0].length;
  }
  out += esc(str.slice(last));
  return out;
}

function closeOverlay(id) {
  $(id).classList.add('hidden');
}

// 端末に古いアプリ本体が残ってしまったときの手段。保存済みのアプリ本体と
// Service Workerを消してから読み直す（予定データはサーバー側にあるので消えない）
async function hardReload() {
  if (!confirm('アプリを最新版にします。予定データは消えません。続けますか？')) return;
  try {
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if (navigator.serviceWorker) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch (e) {
    // 消せなくても読み直しは試す
  }
  location.reload();
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}

async function busy(fn) {
  document.body.style.opacity = '0.6';
  try {
    await fn();
  } catch (e) {
    toast('エラー: ' + e.message);
  } finally {
    document.body.style.opacity = '';
  }
}

// ---------- 起動 ----------

function moveMonth(diff) {
  const d = new Date(state.year, state.month + diff, 1);
  state.year = d.getFullYear();
  state.month = d.getMonth();
  renderHeader();
  renderGrid();
}

async function start() {
  const now = new Date();
  state.year = now.getFullYear();
  state.month = now.getMonth();

  // QRコード等のURLに ?code=家族コード が付いていれば自動ログイン
  // （URLは書き換えない：このまま「ホーム画面に追加」するとPWA側にもコードが引き継がれる）
  const urlCode = new URLSearchParams(location.search).get('code');
  if (urlCode && !state.key) {
    state.key = urlCode;
    saveKey(urlCode);
  }

  // iOSが保存を消さないよう永続化を要求し、localStorageが空ならIndexedDBから復元する
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* 非対応 */ }
  if (!state.key) {
    state.key = await readKeyIdb();
    if (state.key) saveKey(state.key); // 他の保存先にも書き戻す
  }

  if (!state.key) {
    $('setupScreen').classList.remove('hidden');
    return;
  }
  $('mainScreen').classList.remove('hidden');
  // サーバー（GAS）の返事を待つ間、空の画面にしない。端末に残した前回データを先に出し、
  // 通信が終わったら最新に置き換える（失敗したときは前回の表示のまま帯で知らせる）
  let cached = null;
  try { cached = parseCachedData(localStorage.getItem(LS_CACHE)); } catch (e) { /* 読めなければ従来どおり */ }
  if (cached) {
    applyData(cached, true);
    setBanner(cacheBannerText(cached.savedAt, '（更新中…）'));
  }
  renderAll();
  try {
    await loadAll();
    renderAll();
  } catch (e) {
    if (isAuthError(e)) {
      // 再試行しても認証エラーなら入力画面へ戻す（保存コードは消さず入力欄に残す）
      $('familyKeyInput').value = state.key;
      state.key = '';
      setBanner('');
      $('mainScreen').classList.add('hidden');
      $('setupScreen').classList.remove('hidden');
      $('setupError').textContent = '認証できませんでした。コードが新しくなった場合は入力し直してください（そのまま「はじめる」で再試行できます）';
      return;
    }
    toast('読み込みエラー: ' + e.message);
  }
}

async function connect() {
  let key = $('familyKeyInput').value.trim();
  if (!key) return;
  $('setupError').textContent = '';
  $('connectBtn').disabled = true;
  $('connectBtn').textContent = '接続中…';
  try {
    if (/^[0-9]{6,12}$/.test(key)) {
      // 数字だけなら暗証コード。GASが正しければ家族コードを返すので、以降はそれを端末に保存する
      state.key = '';
      key = (await api('unlockWithPin', { pin: key })).key;
    }
    state.key = key;
    await api('listAll').then(applyData);
    saveKey(key);
    $('setupScreen').classList.add('hidden');
    $('mainScreen').classList.remove('hidden');
    renderAll();
  } catch (e) {
    state.key = '';
    $('setupError').textContent = e.message;
  } finally {
    $('connectBtn').disabled = false;
    $('connectBtn').textContent = 'はじめる';
  }
}

function bindEvents() {
  $('connectBtn').onclick = connect;
  $('prevMonth').onclick = () => moveMonth(-1);
  $('nextMonth').onclick = () => moveMonth(1);
  $('todayBtn').onclick = () => {
    const now = new Date();
    state.year = now.getFullYear();
    state.month = now.getMonth();
    renderHeader();
    renderGrid();
  };
  $('settingsBtn').onclick = openSettings;
  $('fab').onclick = () => { state.selectedDate = todayStr(); openEventEditor(null); };
  $('aiFab').onclick = openAiModal;
  $('aiRun').onclick = runAiParse;
  $('aiImage').onchange = (e) => e.target.files[0] && handleAiImage(e.target.files[0]);
  $('todoBtn').onclick = openTodoModal;
  $('aiPickAll').onclick = () => setAiPickAll(true);
  $('aiPickNone').onclick = () => setAiPickAll(false);
  $('aiPickSave').onclick = saveAiPicked;
  $('addEventFromDay').onclick = () => { closeOverlay('daySheet'); openEventEditor(null); };
  $('evAllDay').onchange = updateTimeRow;
  $('evRepeat').onchange = updateRepeatRow;
  $('evStart').addEventListener('change', updateRepeatRow);
  $('evEnd').addEventListener('change', updateRepeatRow);
  $('evMemo').oninput = renderMemoLinks;
  $('evPlace').oninput = renderPlaceLink;
  $('evSave').onclick = saveEvent;
  $('evDelete').onclick = deleteEvent;
  $('mSave').onclick = saveMember;
  $('mDelete').onclick = deleteMember;
  $('mPhoto').onchange = (e) => e.target.files[0] && handlePhoto(e.target.files[0]);
  bindPhotoAdjust();
  $('mName').oninput = updatePhotoPreview;
  $('mColor').oninput = updatePhotoPreview;
  $('sAddMember').onclick = () => openMemberEditor(null);
  $('sSave').onclick = saveSettings;
  $('sReload').onclick = () => busy(async () => { await loadAll(); renderAll(); toast('再読み込みしました'); });
  $('sHardReload').onclick = hardReload;
  // 🔗 は「家族に送る」メニュー（リンクを送る／予定を文章にして送る）を開く
  const shareMenu = $('shareMenu');
  const setShareMenu = (open) => {
    shareMenu.classList.toggle('hidden', !open);
    $('shareAppBtn').setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  $('shareAppBtn').onclick = (e) => {
    e.stopPropagation();
    setShareMenu(shareMenu.classList.contains('hidden'));
  };
  $('shareMenuLink').onclick = () => { setShareMenu(false); shareAppToLine(); };
  $('shareMenuText').onclick = () => { setShareMenu(false); openTextModal('events'); };
  $('shareMenuFree').onclick = () => { setShareMenu(false); openTextModal('free'); };
  $('txModeEvents').onclick = () => { state.txMode = 'events'; renderTextModal(); };
  $('txModeFree').onclick = () => { state.txMode = 'free'; renderTextModal(); };
  // メニューの外を押したら閉じる
  document.addEventListener('click', (e) => {
    if (!shareMenu.classList.contains('hidden') && !shareMenu.contains(e.target)) setShareMenu(false);
  });
  $('txFrom').onchange = renderTextModal;
  $('txTo').onchange = renderTextModal;
  $('txCopy').onclick = copyEventsText;
  $('txLine').onclick = () => sendTextToLine($('txOut').value);
  $('sSetPin').onclick = () => busy(async () => {
    const pin = (window.prompt('暗証コードを数字6〜12桁で入力してください（新しい端末ではこれだけで入れます）') || '').trim();
    if (!pin) return;
    await api('setPin', { pin });
    toast('暗証コードを設定しました');
  });
  $('sVersion').textContent = '家族カレンダー ' + APP_VERSION + '（PWA版）';
  $('sSyncGcal').onclick = () => busy(async () => {
    const data = await api('syncNow');
    applyData(data);
    renderGrid();
    toast((data.sync || []).map((r) => `${r.member ? r.member + ': ' : ''}${r.status}`).join(' / '));
  });
  $('sNotifyTest').onclick = () => busy(async () => {
    const data = await api('notifyNow');
    toast(data.sent && data.sent.length ? `送信: ${data.sent.join('・')}` : '明日の予定がある通知対象者がいません');
  });
  document.querySelectorAll('[data-close]').forEach((el) => {
    el.onclick = () => closeOverlay(el.dataset.close);
  });
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

bindEvents();
start();
