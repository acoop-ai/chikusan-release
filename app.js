(() => {
  'use strict';
  // テンチャク【畜産】（畜産発注）の画面（画面の版は SCREEN_VERSION・窓口と比べる版は APP_VERSION）。業務データ・アカウント表・鍵は置かない。だれか・何ができるかは、毎回 GAS が決める。
  // 0.2.6（速さ・PO 2026-10-31）: 送っている間に入れた欄はためて、終わったら1回で送る・保存の返事の残数をそのまま当てる（読み直さない）・
  //   BY の商品の操作は返事の表で描く（読み直さない）・札があるときは bootstrap を呼ばない（ログインの画面を出すときだけ）・待ち時間の記録（版の行を長押し）
  // 信頼境界: GAS から届く文字（商品名・店名など）は、人が打った文字。画面に出すときは textContent か esc() を通す。
  // 0.2.12（画面だけ・2026-11-26 PO「ハチの動きOK　他へ広げて下さい」）: 待つ間・つながらない・空のミツバチ（共通の部品 mitsubachi.js 0.3.1 の写し）・
  //   右上のアカウント（▾）に選ぶ所と見本（bee-demo.js）・上の帯に「← ひとつ前に戻る」「↑ TOP」・新しい版の自動の読み直し（ver.js）
  //   信頼境界（足した所）: ハチの絵は部品の中の決まった形だけ（外の値を絵に入れない）・カードの字は textContent・探した字（打った字）も字のまま・ver.js の版の字は形を確かめてから使う
  // 0.2.16（画面だけ・PO 2026-12-27「いつ消し終わりなのか蜂のアニメーションが出ません」「保存も出ない」＝惣菜 v2.21 と同じ直し）: 窓口の返事を待つ操作は、どこを押しても全部、幕のハチ → 終わりの知らせ（runOnOverlay）。
  //   前は Excel・集約の確定・前の月の商品・この月に追加／外す・商品の保存・登録用紙・操作履歴・更新・（印刷・Excel・月の切り替えの前の）保存待ち が、釦や窓の中の字だけだった。「もう一度」は同じ操作番号で送る＝2重に書かない
  const APP_VERSION = 'livestock-order-api-0.2.14';    // 窓口（GAS）と比べる版＝GAS の APP_VERSION と同じ字（違うと版の行に赤字）。画面だけの公開では上げない（0.2.14 は GAS も一緒）
  const SCREEN_VERSION = 'livestock-order-api-0.2.16'; // 画面の版（版の表示・読み込む部品の ?v=・ver.js と比べる）。画面を公開するたびに上げる
  const CONFIG = window.APP_CONFIG || {};
  const GAS_URL = String(CONFIG.gasUrl || '');
  const GAS_URL_OK = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(GAS_URL);
  const REDIRECT_URI = String(CONFIG.oauthRedirectUri || '');
  const SESSION_KEY = 'livestock-order-session-v2';
  const DRAFT_KEY = 'livestock-order-draft-v1';
  const SESSION_MSG = 'ログインの期限が切れました。もう一度ログインしてください。';
  const GIVEUP_MS = 30000; // 返事を待つのは 30 秒まで（それより長いと、固まったと思われる）
  // やり直せば直る失敗の字（api と、ハチの見本 bee-demo.js が同じ字を使う）
  const NET_MSG = Object.freeze({ timeout: '30 秒たっても返事がありません。通信を確かめて、もう一度お試しください（入れた数は消えません）。', offline: '通信できませんでした。電波の良い所で、もう一度お試しください。' });
  const retryable = (error) => Boolean(error && (error.code === 'NETWORK' || error.code === 'BUSY')); // やり直せば直る（通信・30 秒・混雑）。権限・入力・札の期限は人が直す＝ハチを出さない
  const L = window.LivestockLogin;
  const SN = window.SearchNorm || null;
  const PS = window.ProductSheet || null; // 登録用紙を読む・確かめる部品（product-sheet.js）
  const OB = window.OrderBook || null;    // Excel を作る部品・確定と未確定の決まり（order-book.js）
  const state = { clientId: '', serverVersion: '', serverBuild: '', session: null, data: null, view: 'week', search: '', terms: null, matches: null, keys: new Map(), tokenClient: null, tokenJob: null, gisLoading: null, loggingIn: false, leaving: false, searchTimer: 0, pending: new Map(), capPending: new Map(), weekKey: '' };
  // pending: 保存していない入力（日付・商品・店 → 数）。週のタブを切り替えても消えないよう、画面でなくここに持つ。weekKey: 開いている週（週の最初の日）

  const $ = (selector) => document.querySelector(selector);
  const text = (node, value) => { if (node) node.textContent = value == null ? '' : String(value); };
  const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const setStatus = (label, ready) => { text($('#status-label'), label); $('.live-dot')?.classList.toggle('is-ready', Boolean(ready)); };
  const appError = (message, code) => { const e = new Error(message); e.code = code || 'ERROR'; return e; };
  const store = (kind) => { try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch { return null; } };

  // ------------------------------------------------------------ 通信
  async function api(action, data = {}, authenticated = true) {
    if (!GAS_URL_OK) throw appError('GASの接続先が、まだ設定されていません。導入の担当へ連絡してください。', 'SETUP');
    const body = { action, data };
    if (data && data.requestId) body.requestId = data.requestId;
    if (authenticated) {
      if (!state.session || Date.now() > state.session.e) { clearSession(); throw appError(SESSION_MSG, 'SESSION'); }
      body.session = state.session.t;
    }
    const sent = body.session;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let gaveUp = false;
    const timer = controller ? window.setTimeout(() => { gaveUp = true; controller.abort(); }, GIVEUP_MS) : 0; // 30 秒で止める（いつまでも待たせない）
    const t0 = performance.now();
    let response;
    const noReply = () => appError(gaveUp ? NET_MSG.timeout : NET_MSG.offline, 'NETWORK');
    try { response = await fetch(GAS_URL, { method: 'POST', mode: 'cors', redirect: 'follow', cache: 'no-store', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), signal: controller?.signal }); }
    catch { if (timer) window.clearTimeout(timer); perfNote('api:' + action, t0, 'error'); throw noReply(); }
    if (!response.ok) { if (timer) window.clearTimeout(timer); throw appError(`通信に失敗しました（${response.status}）。時間をおいて、もう一度お試しください。`, 'NETWORK'); }
    let result, size = 0;
    try { const raw = await response.text(); size = raw.length; result = JSON.parse(raw); } catch { throw gaveUp ? noReply() : appError('サーバーの返事を読めませんでした。少し待ってから、もう一度お試しください。', 'NETWORK'); }
    finally { if (timer) window.clearTimeout(timer); } // 返事を読み終えるまでが 30 秒
    perfNote('api:' + action, t0, result && result.ok === false ? String(result.code || 'ERROR') : '', { server: result && result.ms, kb: Math.round(size / 102.4) / 10 }); // サーバーの中の時間（ms）と返事の大きさも、同じ行に（メモリだけ）
    if (result && result.version) noteServerVersion(result.version, result.build || (result.data && result.data.build));
    if (!result || result.ok !== true) {
      const error = appError(result?.message || '処理を完了できませんでした。', result?.code || 'ERROR');
      if (result && result.cell && typeof result.cell === 'object') error.cell = result.cell; // 断った欄（GAS が、送った欄の中から返す）
      if (error.code === 'SESSION' && authenticated && state.session && state.session.t === sent) clearSession();
      throw error;
    }
    return result.data;
  }

  // 版の表示（0.2.11・PO 2026-11-10「版を確認する場所が UI 上に見当たりません」）: 「画面 ／ 窓口（GAS）」の2つの版を、PC は左サイドの下・スマホはページの最後に、いつも出す。
  //   窓口の版（build）は、どの返事にも入っている。食い違うとき（画面と GAS の版の文字が違うとき）だけ赤字。長押し（5回押し）で待ち時間の記録は、2つとも同じ。
  const shortVersion = (v) => String(v || '').replace(/^livestock-order-api-/, '');
  function noteServerVersion(version, build) {
    state.serverVersion = String(version || '');
    if (build) state.serverBuild = String(build);
    const mismatch = Boolean(state.serverVersion && state.serverVersion !== APP_VERSION);
    const screen = `画面 ${shortVersion(SCREEN_VERSION)}`; // 0.2.12: 画面の版（窓口と比べる版 APP_VERSION とは別に持つ＝画面だけの公開でも、新しい画面か分かる）
    const gasShort = state.serverBuild ? shortVersion(state.serverBuild) : (state.serverVersion ? '不明' : '確認中'); // 古い GAS は build を返さない
    const gas = `窓口 ${gasShort}`;
    const hint = `画面 ${SCREEN_VERSION} ／ 窓口 ${state.serverBuild || (state.serverVersion ? '不明（古い版）' : '確認中')}。長押し（または5回続けて押す）で、待ち時間の記録`;
    const foot = $('#app-version');
    if (foot) { text(foot, mismatch ? `${screen} ／ ${gas}（版が食い違っています）` : `${screen} ／ ${gas}`); foot.classList.toggle('is-mismatch', mismatch); foot.title = hint; }
    const side = $('#side-version');
    if (side) {
      text($('#side-version-screen'), screen); text($('#side-version-gas'), gas);
      const warn = $('#side-version-warn'); if (warn) warn.hidden = !mismatch;
      side.classList.toggle('is-mismatch', mismatch); side.title = hint;
    }
  }

  // ------------------------------------------------------------ アプリの札（端末に7日）
  function readSession() {
    try { const o = JSON.parse(store('local')?.getItem(SESSION_KEY) || 'null'); if (!o || typeof o.t !== 'string' || !o.e || Date.now() > o.e - 60000) return null; return { t: o.t, e: Number(o.e) }; } catch { return null; }
  }
  function saveSession(value) { state.session = value; try { store('local')?.setItem(SESSION_KEY, JSON.stringify(value)); } catch {} }
  function clearSession() { state.session = null; try { store('local')?.removeItem(SESSION_KEY); } catch {} }

  // ------------------------------------------------------------ お知らせ
  // 0.2.12: やり直せば直る失敗（通信・30 秒・混雑）のお知らせには、困り顔のハチ（小さく・動かさない）を字の前に添える（bee: true のときだけ。人が直す失敗には出さない）
  const mb = () => window.Mitsubachi || null; // ミツバチの部品（defer で読む・読めない端末では null＝前と同じ字だけ）
  function sadBee(cls, style) { const MB = mb(); if (!MB) return null; const b = MB.bee({ view: 'F', mood: 'sad', size: 's32', style }); b.classList.add(cls); b.setAttribute('aria-hidden', 'true'); return b; }
  function showNotice(message, kind = 'info', title, retry, bee) {
    const box = $('#notice');
    box.querySelector('.notice-retry')?.remove(); box.querySelector('.notice-bee')?.remove(); box.classList.remove('has-bee');
    if (!message) { box.hidden = true; return; }
    box.hidden = false;
    box.className = `notice ${kind === 'error' ? 'notice-error' : 'notice-info'}`;
    text(box.querySelector('.notice-icon'), kind === 'error' ? '!' : 'i');
    const copy = box.querySelector('div'); copy.replaceChildren();
    const strong = document.createElement('strong'); strong.textContent = title || (kind === 'error' ? '確かめてください' : 'お知らせ');
    const p = document.createElement('p'); p.textContent = message; copy.append(strong, p);
    const face = bee && retry ? sadBee('notice-bee') : null; if (face) { box.prepend(face); box.classList.add('has-bee'); } // ハチは「!」の代わり（字が先・ハチは添えるだけ）
    if (retry) { const b = makeButton('もう一度', () => { b.remove(); retry(); }, 'button button-secondary notice-retry'); box.append(b); }
  }
  function toast(message, error = false) {
    const node = $('#toast'); text(node, message); node.classList.toggle('is-error', error); node.hidden = false;
    window.clearTimeout(toast.timer); toast.timer = window.setTimeout(hideToast, 5200);
  }
  function hideToast() { window.clearTimeout(toast.timer); $('#toast').hidden = true; }
  // ------------------------------------------------------------ 待ちの印（PO 2026-10-28「フリーズ誤認防止」・2026-12-27「いつ終わりなのか、ハチが出ない」）
  //   窓口の返事を待つ操作は、どこを押しても全部、下の幕（ハチ）。釦や窓の中の字だけで待たせない（0.2.16）。8 秒で「時間がかかっています」、30 秒で通信を止めて理由と「もう一度」（api の GIVEUP_MS）。
  //   幕を出さない所: 欄の自動保存（欄の「保存中」）・1分ごとの裏の読み直し（残数の札の印）・ログアウト（送るだけで待たない）
  const SLOW_MS = 8000;
  const SLOW_TEXT = '時間がかかっています（通信を確かめています）…';
  function spinner() { const s = document.createElement('span'); s.className = 'spinner'; s.setAttribute('aria-hidden', 'true'); return s; }
  // ------------------------------------------------------------ 長い待ちの幕（0.2.12・ハチ＝共通の部品 mitsubachi.js の写し）
  //   決まり（提案書 V1・PO 2026-11-24〜26）: 字（何をしているか）が先、ハチは横に添える／0.3 秒までの待ちには何も作らない／8 秒で「時間がかかっています」／
  //   30 秒は api が打ち切り、やり直せば直る失敗は同じ幕に困り顔と「もう一度」（showRetry）。ハチを出さない所: 欄ごとの自動保存・表の中の仮の行・人が直す失敗・印刷した紙。
  //   押した直後は透明の幕（下を押せない＝二度押ししない）・0.3 秒を超えたら薄く敷いてカード。部品が読めない端末は、前と同じ回る印と字（0.3 秒たってから）。
  //   opts.style（B／C）は、ハチの見本（bee-demo.js）だけが使う＝この1枚だけ絵の案を決める（この PC の選びは変えない）
  const BEE_HINT_MS = 300;
  const wait = { h: null, plain: null, timers: [] };
  function clearProgressCard() {
    if (wait.h) { wait.h.end(); wait.h = null; }
    wait.plain = null; wait.timers.forEach((x) => window.clearTimeout(x)); wait.timers = [];
    const card = $('#progress-card'); if (card) card.replaceChildren();
  }
  /** 待ちの幕を出す。幕が出たまま続けて呼ぶと、字だけ替えて 8 秒を数え直す */
  function showProgress(message, opts = {}) {
    const node = $('#progress'), card = $('#progress-card'); if (!node || !card) return;
    message = message || '読み込んでいます…'; if (node.hidden) hideToast(); // 前の知らせを下げる（終わった知らせと、いまの待ちを混ぜない）
    if (node.classList.contains('is-error')) { clearProgressCard(); node.classList.remove('is-error', 'is-shown', 'is-plain'); }
    node.hidden = false;
    if (wait.h) { wait.h.stage(message); return; }
    if (wait.plain) { text(wait.plain, message); return; }
    const MB = mb();
    if (MB) { wait.h = MB.wait(card, { text: message, delay: BEE_HINT_MS, slowMs: SLOW_MS, slowText: SLOW_TEXT, style: opts.style, onShown: () => node.classList.add('is-shown') }); return; }
    const box = document.createElement('div'); box.className = 'progress-plain'; box.setAttribute('role', 'status'); box.setAttribute('aria-live', 'polite');
    const ring = document.createElement('i'); ring.setAttribute('aria-hidden', 'true'); wait.plain = document.createElement('span'); wait.plain.textContent = message;
    box.append(ring, wait.plain); card.append(box); node.classList.add('is-plain');
    wait.timers.push(window.setTimeout(() => node.classList.add('is-shown'), BEE_HINT_MS));
    wait.timers.push(window.setTimeout(() => { if (wait.plain) text(wait.plain, SLOW_TEXT); }, SLOW_MS));
  }
  function hideProgress() { clearProgressCard(); const node = $('#progress'); if (node) { node.hidden = true; node.classList.remove('is-shown', 'is-error', 'is-plain'); } }
  /**
   * やり直せば直る失敗（通信・30 秒・混雑）を、待ちの幕の同じ所に出す: ハチの困り顔・何ができなかったか・理由・「もう一度」「閉じる」（Esc＝閉じる）。
   *   o: { title, text, retryLabel, retry, closeLabel, close, style }。押すと幕を消してから retry／close（押した釦はすぐ薄く＝二度押しで2回送らない）
   */
  function showRetry(o) {
    const node = $('#progress'), card = $('#progress-card'); if (!node || !card) return;
    clearProgressCard();
    node.hidden = false; node.classList.remove('is-plain'); node.classList.add('is-shown', 'is-error');
    const run = (fn) => () => { hideProgress(); if (fn) fn(); };
    const MB = mb();
    if (MB) MB.error(card, { title: o.title, text: o.text, retryLabel: o.retryLabel || 'もう一度', onRetry: run(o.retry), closeLabel: o.closeLabel || '閉じる', onClose: run(o.close), size: 's64', style: o.style });
    else {
      const box = document.createElement('div'); box.className = 'progress-plain-err'; box.setAttribute('role', 'alert');
      const t = document.createElement('strong'); t.textContent = o.title; const p = document.createElement('p'); p.textContent = o.text;
      const acts = document.createElement('div'); acts.className = 'progress-plain-acts';
      const a = document.createElement('button'); a.type = 'button'; a.className = 'button button-primary'; a.textContent = o.retryLabel || 'もう一度';
      const b = document.createElement('button'); b.type = 'button'; b.className = 'button button-secondary'; b.textContent = o.closeLabel || '閉じる';
      const once = (fn) => () => { if (a.disabled) return; a.disabled = b.disabled = true; fn(); };
      a.addEventListener('click', once(run(o.retry))); b.addEventListener('click', once(run(o.close)));
      acts.append(a, b); box.append(t, p, acts); card.append(box);
    }
    const first = card.querySelector('button'); if (first) first.focus();
  }
  document.addEventListener('keydown', (e) => { // Esc＝「閉じる」（やり直せば直る失敗のカードが出ているときだけ）
    if (e.key !== 'Escape') return; const node = $('#progress'); if (!node || node.hidden || !node.classList.contains('is-error')) return;
    const bs = $('#progress-card').querySelectorAll('button'); const last = bs[bs.length - 1]; if (bs.length > 1 && last && !last.disabled) last.click();
  });
  /**
   * 画面ぜんたいが待つ読み込み（開く・月の切り替え・読み込み直す）を幕で包む（0.2.12）。
   *   o: { text（幕の字）, skeleton（表の仮の行の字・省けば出さない）, title（読めなかったときの題）, run（読む関数＝Promise）, closeLabel, close, perf: [記録の名前, t0] }
   *   やり直せば直る失敗＝同じ幕にハチと「もう一度」（同じ読み込みを、ログインし直さずに・読むだけなので何回でも同じ）／それ以外＝幕を消す（お知らせ・ログインの画面は run の中が出す）
   */
  async function loadOnOverlay(o) {
    showProgress(o.text); if (o.skeleton) renderSkeleton(o.skeleton);
    try { await o.run(); if (o.perf) perfNote(o.perf[0], o.perf[1]); hideProgress(); return true; }
    catch (error) {
      if (!retryable(error)) { hideProgress(); return false; }
      showRetry({ title: o.title || '注文を読み込めませんでした', text: error.message, retry: () => loadOnOverlay({ ...o, skeleton: '', perf: o.perf ? [o.perf[0], performance.now()] : null }), closeLabel: o.closeLabel, close: o.close });
      return false;
    }
  }
  /**
   * 押した操作の共通の流れ（0.2.16）: 前の知らせを下げる → 幕（0.3 秒を超えたらハチ）→ 窓口と描き直し（run）→ 幕を消す → 終わりの知らせ（done）。
   *   o: { button（押した釦＝待つ間は押せない）, text（何をしているか）, run(操作番号)＝Promise, done(run の値), failed（できなかったときの題）, unsure（書く操作だけ: 済んだか分からないときの題）,
   *        settle（先に、入れた数の保存を待つ。文字なら、保存できない欄⚠があるとき止めて「直して保存されてから、◯◯。」／true なら待つだけ）, lost（札の期限のときの一言）, closeLabel, rid（操作番号を呼ぶ側が決めるとき）, perf（記録の名前） }
   *   失敗: やり直せば直る（通信・30 秒・混雑）＝同じ幕に題と理由と「もう一度」。同じ操作番号で送るので、窓口は2回書かない（GAS の idempotentWrite_）／札の期限＝窓を閉じてログインの画面／人が直す＝幕を消してお知らせ
   */
  const WRITE_AFTER = 'もう一度押しても、2重にはなりません。閉じたあとは、「更新」を押すと、いまの状態が分かります。';
  const veilUp = () => { const n = $('#progress'); return Boolean(n && !n.hidden); };
  async function runOnOverlay(o, again) {
    const b = o.button; if (veilUp() || (b && b.disabled)) return; // 待つ間は、次の操作を受けない（マウスは幕が受ける・キーの連打はここで止める）
    const rid = o.rid || requestId(); let res;
    const free = () => { if (!b) return; b.disabled = false; if (b.isConnected && document.activeElement === document.body) b.focus({ preventScroll: true }); };
    if (b) b.disabled = true;
    try {
      if (o.settle) {
        const unsaved = await settleOnVeil(o.text);
        if (unsaved && o.settle !== true) { hideProgress(); free(); if (state.session) toast(`保存できていない欄（⚠）があります。直して保存されてから、${o.settle}。`, true); return; } // 札の期限なら、ログインの画面が知らせている
      } else showProgress(o.text);
      const t0 = performance.now(); res = await o.run(rid); if (o.perf) perfNote(o.perf, t0);
    } catch (error) {
      if (retryable(error)) {
        const unsure = o.unsure && error.code !== 'BUSY'; // 混雑は、窓口が書く前に断っている
        showRetry({ title: unsure ? o.unsure : o.failed, text: error.message + (unsure ? ' ' + WRITE_AFTER : ''), retry: () => { if (b) b.disabled = false; runOnOverlay({ ...o, rid }, true); }, closeLabel: o.closeLabel, close: free });
        return;
      }
      hideProgress(); free();
      if (error.code === 'SESSION') $('#modal-root').replaceChildren(); // ログインの画面を、窓で隠さない
      if (error.shown) return; // 読み直し（refreshWorkspace）が、もう知らせている
      if (error.code === 'SESSION') showLoginPanel(error.message + (o.lost && !again ? '　' + o.lost : ''), 'info'); else toast(error.message, true);
      return;
    }
    hideProgress(); free(); if (o.done) o.done(res);
  }
  /** いま開いている月を、幕で読み直す（空のカードの「読み込み直す」・読めなかったときの「読み込む」） */
  function reloadMonth(label) { return loadOnOverlay({ text: label || '注文を読み込んでいます…', title: '注文を読み込めませんでした', run: () => refreshWorkspace(state.data?.month?.month || undefined, { overlay: true }) }); }
  /** 表を読む間の仮の行（形だけ）。空白のままにしない */
  function renderSkeleton(message) {
    const host = $('#order-content'); if (!host) return;
    host.innerHTML = `<div class="skeleton-card" aria-hidden="true">${'<div class="skeleton-row"><i></i><i></i><i></i><i></i></div>'.repeat(6)}</div>`;
    host.dataset.week = '';
    const p = document.createElement('p'); p.className = 'skeleton-note'; p.setAttribute('role', 'status'); p.append(spinner(), document.createTextNode(message || '読み込み中…')); host.prepend(p);
  }
  // 速さの記録（画面の中の時間）。中身（数・名前・メール）は持たない。操作の名前とミリ秒・サーバーの ms・返事の大きさ（KB）だけ、新しい 200 件。
  //   メモリだけ（端末に保存しない・閉じると消える）。版の行を長押しすると、操作ごとの最後の値と中央値の表（showPerfPanel）
  const perfLog = [];
  const perfCount = { busy: 0, network: 0, resend: 0 }; // 保存の BUSY・通信の失敗・同じ操作番号の送り直しの回数
  // 0.2.7（PO 2026-11-01）: サーバーの中の内訳（返事の ms のうち、この7つだけ）。ms.n（その月の全店の注文の行数）は、どの役割でも持たない・出さない
  const SERVER_PARTS = [['auth', 'ログインの確かめ'], ['open', 'ブックを開く'], ['wait', 'ロックの待ち'], ['hold', 'ロックの中'], ['read', 'シートを読む'], ['write', 'シートに書く'], ['audit', '記録を書く']];
  function perfNote(what, t0, note, extra) {
    const row = { what, ms: Math.round(performance.now() - t0), note: note || '', at: Date.now() };
    if (extra && extra.server && typeof extra.server === 'object') {
      row.server = Number(extra.server.t) || 0; row.parts = {};
      SERVER_PARTS.forEach(([k]) => { const v = extra.server[k]; if (typeof v === 'number' && Number.isFinite(v)) row.parts[k] = v; });
    }
    if (extra && Number.isFinite(extra.kb)) row.kb = extra.kb;
    perfLog.push(row); if (perfLog.length > 200) perfLog.shift();
  }
  window.__livestockPerf = perfLog;

  // ------------------------------------------------------------ ログイン
  const LOGIN_HELP = {
    popup_failed_to_open: 'ログインの窓を開けませんでした。ブラウザのポップアップを許可してから、もう一度押してください。',
    popup_closed: 'ログインの窓が閉じられました。もう一度「Googleでログイン」を押してください。',
    slow: 'ログインの窓が出ないときは、もう一度押してください。',
    redirect_state: 'ログインを完了できませんでした（時間が経ちすぎたか、別の画面で戻りました）。もう一度「Googleでログイン」を押してください。',
    redirect_denied: 'ログインが取り消されました。もう一度「Googleでログイン」を押してください。',
    redirect_failed: 'ログインを完了できませんでした。もう一度「Googleでログイン」を押してください。',
    redirect_going: 'Googleのログイン画面へ移動しています…',
    redirect_slow: 'Googleのログイン画面へ移動できませんでした。通信や社内のネットワークを確かめて、もう一度押してください。',
    gis_missing: 'Googleのログインの部品を読み込めませんでした。通信を確かめて、画面を読み込み直してください。',
    unknown: 'ログインを続けられませんでした。もう一度押してください。'
  };
  function setLoginHelp(message) { text($('#login-help'), message); }
  function showLoginHelpKind(kind) { setLoginHelp(LOGIN_HELP[kind] || LOGIN_HELP.unknown); }
  function setLoginButton(enabled, label) { const b = $('#login-button'); b.disabled = !enabled; text(b, label); }
  function isStandalone() { try { return window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; } catch { return false; } }
  function entryUrl() { return location.origin + location.pathname.replace(/[^/]*$/, ''); }

  function renderInAppWarning() {
    const box = $('#inapp-warning'); if (!box || !L) return;
    const advice = L.inAppAdvice(L.detectBrowser(navigator.userAgent, isStandalone()));
    if (!advice) { box.hidden = true; return; }
    box.replaceChildren();
    const title = document.createElement('strong'); title.textContent = advice.title;
    const p = document.createElement('p'); p.textContent = advice.text;
    box.append(title, p);
    const url = entryUrl();
    const button = document.createElement('button'); button.type = 'button'; button.className = 'button button-primary';
    if (advice.action === 'line') { button.textContent = 'ブラウザで開く'; button.addEventListener('click', () => { location.href = url + '?openExternalBrowser=1'; }); }
    else if (advice.action === 'chrome') { button.textContent = 'Chrome で開く'; button.addEventListener('click', () => { location.href = L.chromeIntentUrl(url); }); }
    else { button.textContent = 'アドレスをコピー'; button.addEventListener('click', () => { try { navigator.clipboard.writeText(url).then(() => toast('コピーしました。Safari に貼り付けて開いてください。'), () => {}); } catch {} }); }
    box.append(button);
    const hint = document.createElement('p'); hint.textContent = `うまく開かないときは、下のアドレスを長押ししてコピーし、${advice.browser} に貼り付けてください。`;
    const code = document.createElement('code'); code.className = 'inapp-url'; code.textContent = url;
    box.append(hint, code); box.hidden = false;
  }

  function beginLogin() {
    if (state.loggingIn || !state.clientId || !L) return;
    const choice = L.chooseMode({ ua: navigator.userAgent, standalone: isStandalone(), redirectUri: REDIRECT_URI, origin: location.origin, hasUnsaved: pendingCount() > 0 });
    if (choice.mode === 'redirect') startRedirectLogin(); else startPopupLogin();
  }

  function startRedirectLogin() {
    saveDraft();
    let st;
    try { st = L.randomState(window.crypto); L.rememberState(store('local'), st, Date.now()); }
    catch { showLoginHelpKind('redirect_failed'); return; }
    state.leaving = true;
    setLoginButton(false, 'Googleへ移動しています…'); showLoginHelpKind('redirect_going');
    location.assign(L.buildRedirectUrl(state.clientId, REDIRECT_URI, st));
    window.setTimeout(() => { state.leaving = false; setLoginButton(true, 'Googleでログイン'); showLoginHelpKind('redirect_slow'); }, 15000);
  }

  /** Google のログインの部品（窓の方式だけで使う）。ふだんの道（同じタブで移って戻る）では読み込まない＝ほかの会社のスクリプトを動かさない */
  function loadGis() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    if (state.gisLoading) return state.gisLoading;
    state.gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
      s.onload = () => resolve(); s.onerror = () => { state.gisLoading = null; reject(new Error('gis')); };
      document.head.append(s);
    });
    return state.gisLoading;
  }
  /** 窓の方式になりそうなとき（アプリの中の画面・ホーム画面のアプリ・手元・PC で入力の途中）は、押す前に読んでおく（押してから読むと、窓が止められやすい） */
  function preloadGisIfPopup(hasUnsaved) {
    if (!L || !state.clientId) return;
    const choice = L.chooseMode({ ua: navigator.userAgent, standalone: isStandalone(), redirectUri: REDIRECT_URI, origin: location.origin, hasUnsaved: Boolean(hasUnsaved) });
    if (choice.mode === 'popup') loadGis().catch(() => {});
  }

  async function startPopupLogin() {
    if (!window.google?.accounts?.oauth2) {
      setLoginButton(false, 'ログインの窓を開いています…');
      try { await loadGis(); } catch { setLoginButton(true, 'Googleでログイン'); showLoginHelpKind('gis_missing'); return; }
    }
    if (!state.tokenClient) {
      state.tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: state.clientId, scope: 'openid email profile', prompt: 'select_account',
        callback: (resp) => { if (state.tokenJob) state.tokenJob.onResponse(resp); },
        error_callback: (err) => { if (state.tokenJob) state.tokenJob.onError(err); }
      });
    }
    const slow = window.setTimeout(() => { setLoginButton(true, 'Googleでログイン'); showLoginHelpKind('slow'); }, 20000);
    state.tokenJob = {
      onResponse(resp) {
        window.clearTimeout(slow); state.tokenJob = null;
        if (resp && resp.access_token) finishLogin(resp.access_token);
        else { setLoginButton(true, 'Googleでログイン'); showLoginHelpKind(resp && resp.error === 'access_denied' ? 'redirect_denied' : 'unknown'); }
      },
      onError(err) {
        const type = (err && err.type) || 'unknown';
        setLoginButton(true, 'Googleでログイン');
        if (type === 'popup_closed') { showLoginHelpKind('popup_closed'); return; } // 後から返事が届く端末があるので、待ちは残す
        window.clearTimeout(slow); state.tokenJob = null; showLoginHelpKind(type === 'popup_failed_to_open' ? 'popup_failed_to_open' : 'unknown');
      }
    };
    setLoginButton(false, 'ログインの窓を開いています…'); setLoginHelp('');
    try { state.tokenClient.requestAccessToken(); } catch { window.clearTimeout(slow); state.tokenJob = null; setLoginButton(true, 'Googleでログイン'); showLoginHelpKind('unknown'); }
  }

  /** Google の札を GAS に確かめてもらい、アプリの札を受け取る（Google の札はここで捨てる・端末に残さない） */
  async function finishLogin(accessToken) {
    state.loggingIn = true;
    const keep = pendingChanges(); const draft = readDraft();
    showProgress('ログインして、注文を読み込んでいます…'); setLoginButton(false, '確かめています…');
    const t0 = performance.now();
    try {
      const month = (keep && keep.month) || (draft && draft.month) || '';
      const data = await api('startSession', { accessToken, withWorkspace: true, month }, false); // 札と、その後の読み込みを1回の通信で
      saveSession({ t: data.session, e: Number(data.expiresAt) || Date.now() + 7 * 86400000 });
      if (data.workspace) applyWorkspace(data.workspace, { reapply: keep, restoreDraft: true });
      else await refreshWorkspace(month || undefined, { reapply: keep, restoreDraft: true, overlay: true });
      perfNote('login', t0);
      hideProgress();
    } catch (error) {
      if (retryable(error)) {
        // 0.2.12: 通信・30 秒・混雑なら、同じ幕にハチと「もう一度」。Google の画面へ移り直さずに、同じ Google の札でもう一度（札はこの呼び出しの中だけ・閉じたら捨てる）
        showRetry({ title: 'ログインを続けられませんでした', text: error.message, retry: () => finishLogin(accessToken), close: () => { clearSession(); showLoginPanel(error.message, 'error'); } });
      } else { hideProgress(); clearSession(); showLoginPanel(error.message, error.code === 'SESSION' ? 'info' : 'error'); }
    } finally {
      state.loggingIn = false; setLoginButton(Boolean(state.clientId), state.clientId ? 'Googleでログイン' : 'ログインの準備中'); // 準備（bootstrap）がまだなら、終わってから押せる
    }
  }

  function showLoginPanel(message, kind = 'error') {
    const hasPending = pendingCount() > 0 && !$('#workspace').hidden;
    $('#login-panel').hidden = false;
    if (!hasPending) { $('#workspace').hidden = true; $('#period-control').hidden = true; $('#signout-button').hidden = true; text($('#account-label'), '未ログイン'); text($('#acct-who'), 'ログインしていません'); nav.stack = []; }
    paintNav();
    setStatus('ログインしてください', false);
    if (message) showNotice(hasPending ? message + '　保存していない入力は、ログインし直すと戻ります。' : message, kind);
    ensureBootstrap().then(() => preloadGisIfPopup(hasPending)); // ログインの準備（bootstrap）は、ログインの画面を出すときだけ（0.2.6）
    $('#login-panel').scrollIntoView({ block: 'nearest' });
  }

  /** ログインの準備（Google のログインの番号を受け取る）。1回だけ・失敗したら次に呼んだときにもう一度。札があって開けたときは呼ばない（開くたびの GAS の実行 2 → 1） */
  let bootJob = null;
  function ensureBootstrap() {
    if (state.clientId) return Promise.resolve(true);
    if (bootJob) return bootJob;
    setLoginButton(false, 'ログインの準備中');
    bootJob = api('bootstrap', {}, false).then((cfg) => {
      state.clientId = cfg.clientId || '';
      if (!state.clientId) { bootJob = null; setLoginHelp('ログインの設定が終わっていません（E-SETUP）。導入の担当へ連絡してください。'); if (!state.data) setStatus('接続できません', false); return false; }
      setLoginButton(true, 'Googleでログイン'); if (!state.data) setStatus('ログインできます', true); setLoginHelp('会社のアカウント（本部・店舗）を選んでください。');
      return true;
    }, (error) => {
      bootJob = null; setLoginButton(false, 'ログインの準備中'); setLoginHelp(error.message);
      if (!state.data) { setStatus('接続できません', false); showNotice(error.message, 'error', '', () => location.reload(), retryable(error)); }
      return false;
    });
    return bootJob;
  }

  function signOut() {
    if (pendingCount() && !window.confirm('保存できていない欄（保存中・⚠）があります。ログアウトすると消えます。ログアウトしますか？')) return;
    if (state.session) api('endSession', { requestId: requestId() }).catch(() => {});
    clearSession(); state.data = null; clearPendingMarks(); stopRemainPolling(); remain.at = '';
    $('#workspace').hidden = true; $('#period-control').hidden = true; $('#signout-button').hidden = true; $('#login-panel').hidden = false;
    showNotice(''); text($('#account-label'), '未ログイン'); text($('#acct-who'), 'ログインしていません'); nav.stack = []; paintNav(); setStatus('ログアウトしました', false); setLoginHelp('会社のアカウント（本部・店舗）を選んでください。');
    ensureBootstrap().then(() => preloadGisIfPopup(false)); // 前回の札で開いていたときは、まだ準備していない
  }

  // ------------------------------------------------------------ 画面
  async function refreshWorkspace(month, opts = {}) {
    try {
      const payload = await api('getWorkspace', { month: month || $('#month-select').value || '' });
      applyWorkspace(payload, opts);
    } catch (error) {
      if (error.code === 'SESSION' || error.code === 'DENIED' || error.code === 'LOGIN') { showLoginPanel(error.message, error.code === 'SESSION' ? 'info' : 'error'); }
      else { setStatus('情報を取得できません', false);
        // 0.2.12: 幕の読み込み（opts.overlay）で、やり直せば直る失敗は、呼んだ側が同じ幕にハチと「もう一度」を出す＝上のお知らせは重ねない
        if (!(opts.overlay && retryable(error))) showNotice(error.message, 'error', '', () => { loadOnOverlay({ text: '読み込み中…', title: '注文を読み込めませんでした', run: () => refreshWorkspace(month, { ...opts, overlay: true }) }); }, retryable(error));
        if (state.data) renderWorkspace(); // 読めなかったときは、いま持っている月の表に戻す（仮の行のままにしない）
        else { const host = $('#order-content'); if (host) fillEmpty(host, 'notLoaded'); } }
      error.shown = !(opts.overlay && retryable(error)); // もう知らせた（呼んだ側が重ねて知らせない）
      throw error;
    }
  }
  /** BY の商品の操作の返事に入っている新しい表で描く（0.2.6 直し3: もう1往復しない）。入っていなければ（前の版の GAS）読み直す */
  async function useWorkspace(res, month) {
    if (res && res.workspace && res.workspace.month) { const t0 = performance.now(); applyWorkspace(res.workspace); perfNote('render:reply-workspace', t0); return; }
    await refreshWorkspace(month, { overlay: true });
  }
  /** 受け取った中身（getWorkspace・ログインの返事）を画面にする */
  function applyWorkspace(payload, opts = {}) {
    {
      const t0 = performance.now();
      state.data = payload; buildSearchKeys(); remain.appliedAt = ''; // pending（保存できていない欄）は残す（自動保存の途中の読み直しで消さない）。表を読み直したら、残数は次の返事から当てる
      $('#login-panel').hidden = true; $('#workspace').hidden = false; $('#period-control').hidden = false; $('#signout-button').hidden = false;
      const who = payload.principal || {};
      text($('#account-label'), who.shortLabel || who.label || who.email || 'ログイン中'); $('#account-label').title = who.label || who.email || '';
      text($('#acct-who'), 'ログイン中: ' + (who.label || who.email || who.shortLabel || '') + (who.roleLabel ? '（' + who.roleLabel + '）' : '')); // 右上のメニューの1行め（字のまま）
      setStatus('接続中', true); showNotice('');
      if (!remain.at) remain.at = nowLabel(); startRemainPolling();
      if (nav.month && nav.month !== payload.month?.month) nav.stack = []; // 月が替わったら、前の月の表へは戻さない（月は「対象月」で選ぶ）
      nav.month = payload.month?.month || '';
      renderWorkspace(); paintNav();
      if (opts.reapply && opts.reapply.month === payload.month?.month) { const n = applyChanges(opts.reapply.changes); if (n) toast(`保存できていなかった入力を ${n} 件戻しました。自動で保存します。`); }
      if (opts.restoreDraft) restoreDraft();
      perfNote('render:workspace', t0);
    }
  }

  function renderWorkspace() {
    const data = state.data; if (!data) return;
    const config = data.month || {};
    const select = $('#month-select'); select.replaceChildren();
    const months = Array.isArray(data.months) ? data.months.slice() : [];
    if (config.month && !months.some((m) => m.month === config.month)) months.push({ month: config.month, label: config.label || config.month });
    months.sort((a, b) => String(a.month).localeCompare(String(b.month)));
    months.forEach((item) => { const opt = document.createElement('option'); opt.value = item.month; opt.textContent = item.label || item.month; opt.selected = item.month === config.month; select.append(opt); });
    $('#excel-button').hidden = !(data.principal?.role === 'BY' || data.principal?.role === 'WAREHOUSE'); // 押せる人は GAS も確かめる
    renderSummary(data);
    renderRoleNotice(data, config);
    renderLeadWarning(data);
    renderRoleActions(data);
    renderOrders();
  }

  /** 商品マスターの知らせ（BY だけ・2つに分ける）。押すと、その商品の編集へ（空の欄に印）
   *   締切が未設定＝店で注文できない（すぐ直す）。埋めていない項目（メーカー・規格・JAN・入数・原価・売価のどれか）＝注文はできる（あとで埋める） */
  function productGaps() {
    const list = masterProducts();
    return { noLead: list.filter((p) => OB && OB.leadDaysOf(p.leadDays) === null), unfilled: PS ? list.filter((p) => PS.missingFields(p).length) : [] };
  }
  function gapNotice(kind, products, title, note) {
    const box = document.createElement('div'); box.className = 'product-notice is-' + kind;
    const head = document.createElement('p'); head.className = 'product-notice-head';
    const strong = document.createElement('strong'); strong.textContent = `${title} ${products.length} 件`;
    const small = document.createElement('span'); small.textContent = note;
    head.append(strong, small);
    const chips = document.createElement('div'); chips.className = 'product-notice-list';
    products.slice(0, 12).forEach((p) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'lead-chip';
      b.textContent = p.name || '（名前なし）';
      if (kind === 'fill' && PS) { const m = document.createElement('small'); m.textContent = '空: ' + PS.missingLabel(PS.missingFields(p)); b.append(m); }
      b.addEventListener('click', () => openProductEditor(p)); chips.append(b);
    });
    if (products.length > 12) { const more = document.createElement('span'); more.className = 'product-notice-more'; more.textContent = `ほか ${products.length - 12} 件（「商品マスター」の印）`; chips.append(more); }
    box.append(head, chips);
    return box;
  }
  /** BY・倉庫への知らせ（PO 2026-10-29）: 在庫数が未入力の商品（店は注文できない・押すと「在庫数と注文の合計」のその欄へ）と、
   *   集約発注で BY の確定待ちの分（締切を過ぎてまだ BY が確定していない 商品×着く日・押すとその週のその行へ） */
  function stockMissingProducts(data) { return (data.products || []).filter((p) => data.caps?.[p.id] == null); }
  function aggWaiting(data) {
    const byId = new Map((data.products || []).map((p) => [String(p.id), p])); const out = [];
    (data.weeks || []).forEach((w) => (w.rows || []).forEach((r) => {
      const p = byId.get(String(r.productId)); if (!p || !OB || !OB.isAggregate(p) || r.inMonth === false) return;
      const st = OB.rowStatus(r, p); if (st.code === 'aggwait') out.push({ row: r, product: p }); // 注文の無い日は rowStatus が「確定」を返す（知らせに数えない）
    }));
    return out;
  }
  function chipNotice(kind, title, note, items, help) {
    const box = document.createElement('div'); box.className = 'product-notice is-' + kind;
    const head = document.createElement('p'); head.className = 'product-notice-head';
    const strong = document.createElement('strong'); strong.textContent = `${title} ${items.length} 件`;
    const small = document.createElement('span'); small.textContent = note; head.append(strong, small);
    if (help) { const a = document.createElement('a'); a.className = 'help-icon'; a.href = 'guide.html#' + help; a.title = title + 'の説明'; a.setAttribute('aria-label', title + 'の説明を開く'); a.textContent = '?'; head.append(a); }
    const chips = document.createElement('div'); chips.className = 'product-notice-list';
    items.slice(0, 12).forEach((it) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'lead-chip'; b.textContent = it.label; b.addEventListener('click', it.go); chips.append(b); });
    if (items.length > 12) { const more = document.createElement('span'); more.className = 'product-notice-more'; more.textContent = `ほか ${items.length - 12} 件`; chips.append(more); }
    box.append(head, chips); return box;
  }
  function renderLeadWarning(data) {
    const host = $('#lead-warning'); if (!host) return;
    const role = data.principal?.role; const staff = role === 'BY' || role === 'WAREHOUSE';
    const gaps = role === 'BY' ? productGaps() : { noLead: [], unfilled: [] };
    const noStock = staff ? stockMissingProducts(data) : []; const waiting = staff ? aggWaiting(data) : [];
    host.replaceChildren(); host.hidden = !gaps.noLead.length && !gaps.unfilled.length && !noStock.length && !waiting.length; if (host.hidden) return;
    if (gaps.noLead.length) host.append(gapNotice('lead', gaps.noLead, '締切が未設定の商品', '店で注文できません。押して、すぐ「締切（何日前）」を入れてください。'));
    if (noStock.length) host.append(chipNotice('stock', '在庫数が未入力の商品', '店で注文できません。押して「在庫数」を入れてください。', noStock.map((p) => ({ label: p.name || '（名前なし）', go: () => focusStock(p.id) })), 'stock'));
    if (waiting.length) host.append(chipNotice('agg', '集約発注で BY の確定待ち', role === 'BY' ? '締切を過ぎました。押して振り分けを確かめ「確定する」を押してください。' : '締切を過ぎ、BY が振り分けて確定するのを待っています（数が変わることがあります）。', waiting.map((x) => ({ label: `${x.product.name || ''} ${md(x.row.date)}`, go: () => focusAggRow(x.row.date, x.row.productId) })), 'aggregate'));
    if (gaps.unfilled.length) host.append(gapNotice('fill', gaps.unfilled, '埋めていない項目がある商品', '注文はできます。押して、あとで埋めてください。'));
  }
  /** 「在庫数と注文の合計」のその商品の欄へ（週ごとの表の上。月間合計を見ていたら週ごとに戻す） */
  function focusStock(productId) {
    if (state.view !== 'week') { const b = document.querySelector('[data-view="week"]'); if (b) b.click(); }
    state.search = ''; state.matches = null; const input0 = $('#product-search'); if (input0) input0.value = ''; renderOrders();
    const input = document.querySelector(`[data-cap-input][data-product="${CSS.escape(String(productId))}"]`); if (!input) return;
    input.scrollIntoView({ block: 'center' }); input.focus(); flashNode(input.closest('tr'));
  }
  /** 集約発注のその行（週のタブを合わせて開き、行を光らせる） */
  function focusAggRow(date, productId) {
    if (state.view !== 'week') { const b = document.querySelector('[data-view="week"]'); if (b) b.click(); }
    const week = (state.data?.weeks || []).find((w) => weekDates(w).includes(date)); if (week) state.weekKey = weekKeyOf(week);
    state.search = ''; state.matches = null; const input0 = $('#product-search'); if (input0) input0.value = ''; renderOrders();
    const tr = document.querySelector(`[data-agg-row="${CSS.escape(date + '|' + productId)}"]`); if (!tr) return;
    tr.scrollIntoView({ block: 'center' }); flashNode(tr); const b = tr.querySelector('[data-agg-confirm],[data-agg-undo]'); if (b && !b.disabled) b.focus();
  }
  function flashNode(node) { if (!node) return; node.classList.remove('is-flash'); void node.offsetWidth; node.classList.add('is-flash'); window.setTimeout(() => node.classList.remove('is-flash'), 2200); }

  /** 利用区分・店・締切の考え方・残数を、1行の細い帯にまとめる（PO 2026-10-28「4枚の札を1行に」。表が画面の上の方から始まるように）。
   *   0.2.5: 月の締切は無い（PO 2026-10-29）。締切は商品ごと＝帯には「締切は商品ごと」と説明への「?」だけ */
  function renderSummary(data) {
    const principal = data.principal || {};
    const host = $('#summary-strip'); host.replaceChildren();
    const part = (label, value, cls, title) => { const s = document.createElement('span'); s.className = 'summary-item ' + (cls || ''); if (label) { const l = document.createElement('small'); l.textContent = label; s.append(l); } const b = document.createElement('b'); b.textContent = value; s.append(b); if (title) s.title = title; host.append(s); return s; };
    part('', principal.roleLabel || principal.role || '', 'is-role');
    if (principal.role === 'STORE') part('', principal.shortLabel || principal.label || '', 'is-store', principal.label || '');
    const dl = part('締切', '商品ごと（着く日の何日前の 12:00）', 'is-deadline', '締切は商品ごとに決まっています。日の見出しと欄の印を見てください');
    const help = document.createElement('a'); help.className = 'help-icon'; help.href = 'guide.html#deadline'; help.title = '締切と確定の説明'; help.setAttribute('aria-label', '締切と確定の説明を開く'); help.textContent = '?'; dl.append(help);
    const at = part('残数', remain.at ? `${remain.at} 時点` : '—', 'is-remain'); at.id = 'remain-at';
    const btn = document.createElement('button'); btn.type = 'button'; btn.id = 'refresh-button'; btn.className = 'button button-secondary refresh-button';
    btn.textContent = '更新'; btn.title = '在庫数・残数・BY の確定と、注文の数を読み直します（保存中の欄は、終わってから）';
    btn.addEventListener('click', refreshAll); host.append(btn);
  }

  function renderRoleNotice(data, config) {
    const host = $('#role-notice'); const role = data.principal?.role;
    let message = '', kind = 'info';
    if (role === 'STORE') message = config.hasProducts === false ? '' : '週はタブで切り替えます。日の欄にケース数を入れると、自動で保存されます（右上に「✓ 自動保存」）。締切は商品ごと（着く日の何日前の 12:00）です。';
    else if (role === 'WAREHOUSE') message = '注文の入っていない欄は灰色です。注文と在庫数は、確定の後も直せます（入れると自動で保存）。紫の地は集約発注（BY が確定するまで未確定）。';
    else if (role === 'BY' && config.hasProducts === false) { message = 'この月の商品は、まだありません。下の「前の月の商品をこの月にも入れる」か「商品マスター」で入れると、店舗にも表示されます。'; kind = 'wait'; }
    host.hidden = !message; text(host, message); host.className = `role-notice ${kind === 'wait' ? 'is-wait' : ''}`;
  }

  function renderRoleActions(data) {
    const role = data.principal?.role;
    const host = $('#role-actions'); host.replaceChildren();
    if (role === 'BY') {
      host.append(makeButton('商品マスター', () => openProductManager(), 'button button-secondary'));
      const log = makeButton('操作履歴', () => openAuditLog(log), 'button button-secondary'); host.append(log);
    }
    if (role === 'BY' || role === 'WAREHOUSE' || role === 'STORE') { const ind = document.createElement('span'); ind.id = 'save-indicator'; ind.setAttribute('role', 'status'); ind.setAttribute('aria-live', 'polite'); host.append(ind); } // 保存のボタンは作らない（自動保存）。倉庫は注文と在庫数
    renderIndicator();
  }

  function renderOrders() {
    const t0 = performance.now();
    try { renderOrdersNow(); } finally { perfNote('render:orders', t0); }
  }
  function renderOrdersNow() {
    const data = state.data; if (!data) return;
    const config = data.month || {};
    const host = $('#order-content');
    const products = filteredProducts(data.products || []);
    // 0.2.12: 空は、点線の箱の中に止まったハチ・ひとこと・次の一手（fillEmpty）。BY の商品が無い月は、前と同じ「入れ方」の札（renderSetupCard）
    if (state.view === 'month') { if (!products.length && (data.products || []).length) { fillEmpty(host, 'search'); return; } if (!products.length && data.principal?.role !== 'BY') { fillEmpty(host, 'none'); return; } host.innerHTML = renderMonthSummary(data, products, config); scrollToOwnColumn(host); return; }
    const weeks = Array.isArray(data.weeks) ? data.weeks : [];
    if (!(data.products || []).length) { if (data.principal?.role === 'BY') renderSetupCard(host, config); else fillEmpty(host, 'none'); return; }
    if (!weeks.length) { fillEmpty(host, 'none'); return; }
    if (!products.length) { fillEmpty(host, 'search'); return; }
    // 週はタブで切り替える（PO 2026-10-28）。店は横に7日・BY と倉庫は縦に日付（日ごとの帯）。BY と倉庫は、週のタブの上に「在庫数と注文の合計」（PO 2026-10-29）
    const idx = currentWeekIndex(weeks); const week = weeks[idx];
    const before = host.querySelector('.week-card .table-scroll'); const keep = before && host.dataset.week === weekKeyOf(week) ? { top: before.scrollTop, left: before.scrollLeft } : null;
    state.weekKey = weekKeyOf(week); host.dataset.week = state.weekKey;
    const isStore = data.principal?.role === 'STORE';
    host.innerHTML = (isStore ? '' : stockCardMarkup(data, products)) + weekTabsMarkup(weeks, idx) + (isStore ? renderStoreWeek(week, data, products, config) : renderWeek(week, data, products, config, { bands: true }));
    const card = host.querySelector('details.stock-card'); if (card) card.addEventListener('toggle', () => { state.stockOpen = card.open; });
    setTheadHeights(host); markWeekTabs();
    const box = host.querySelector('.week-card .table-scroll'); if (keep && box) { box.scrollTop = keep.top; box.scrollLeft = keep.left; } else if (isStore && box) scrollToFirstOpenDay(box);
  }
  /**
   * BY・倉庫: 「在庫数と注文の合計（月）」（PO 2026-10-29「発注の合計数の横に、在庫数を表示する場所」）。週ごとの表の上に、商品ごと1行。
   *   在庫数は入れると自動で保存（BY と倉庫・だれがいつ直したか）。空欄＝未入力＝店はその商品を注文できない（赤い印）。残り・不足も並べる。
   *   たたむと見出しの1行だけ（未入力と不足の件数は見出しに出す）。たたんだかどうかは、開いている間だけ覚える
   */
  function stockCardMarkup(data, products) {
    const totals = data.allTotals || {}; const info = data.capsInfo || {};
    let missing = 0, short = 0;
    const rows = products.map((p) => {
      const pid = String(p.id); const total = Number(totals[pid]) || 0; const cap = data.caps?.[pid];
      const pend = state.capPending.get(pid); const value = pend ? (pend.quantity == null ? '' : pend.quantity) : (cap == null ? '' : cap);
      const shortage = cap != null && total > Number(cap) ? total - Number(cap) : 0; if (cap == null) missing++; if (shortage) short++;
      const by = info[pid] && info[pid].who ? `${info[pid].who} ${info[pid].at}` : '';
      const agg = OB && OB.isAggregate(p);
      return `<tr class="${agg ? 'is-aggregate' : ''} ${cap == null ? 'is-stock-missing' : ''}"><td class="stock-product">${agg ? '<span class="agg-badge">集約</span>' : ''}<strong>${esc(p.name || '')}</strong><small>${esc(p.manufacturer || '')}　${esc(p.specification || '')}</small></td><td class="stock-total">${total || '—'}</td><td class="cap-cell ${cap == null ? 'is-missing' : ''} ${capCellClass(pid)}"><input class="cap-input" data-cap-input data-product="${esc(pid)}" type="number" inputmode="numeric" min="0" step="1" placeholder="未入力" value="${esc(value)}" aria-label="${esc(p.name)}の在庫数"><small class="cap-who">${cap == null ? '<b class="stock-missing-note">未入力（店は注文できません）</b>' : esc(by)}</small>${capStateMarkup(pid)}</td><td class="stock-rest is-${stockFigures(pid, data).level}" data-card-rest="${esc(pid)}">${cap == null ? '—' : esc(Math.max(0, Number(cap) - total))}</td><td class="stock-short ${shortage ? 'cap-short' : ''}" data-card-short="${esc(pid)}">${shortage ? `不足 ${esc(shortage)}` : '—'}</td></tr>`;
    }).join('');
    const counts = [missing ? `<b class="stock-count is-missing">未入力 ${missing} 件</b>` : '', short ? `<b class="stock-count is-short">不足 ${short} 件</b>` : ''].filter(Boolean).join('');
    const open = state.stockOpen !== false;
    return `<details class="stock-card" ${open ? 'open' : ''}><summary><span class="stock-title">在庫数と注文の合計（月）</span>${counts}<span class="stock-sub">在庫数は入れると自動で保存（BY と倉庫）・空欄の商品は、店が注文できません　<b class="unit-note">数はケース</b></span></summary><div class="stock-scroll"><table class="stock-table"><thead><tr><th>商品</th><th>注文の合計</th><th>在庫数</th><th>残り</th><th>不足</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  }
  /** 店の7日の表: 入れられる最初の日（今日が月の中なら今日）が、商品の列のすぐ右に見えるように、横の位置を合わせる（スマホで探さない） */
  function scrollToFirstOpenDay(box) {
    const heads = [...box.querySelectorAll('thead th.day-head')]; const target = heads.find((th) => th.classList.contains('is-today') && !th.classList.contains('is-outside')) || heads.find((th) => !th.classList.contains('is-outside')); if (!target) return;
    const sticky = box.querySelector('thead th.sd-product'); const left = target.offsetLeft - (sticky ? sticky.offsetWidth : 0) - 8;
    if (target.offsetLeft + target.offsetWidth > box.clientWidth && left > 0) box.scrollLeft = left;
  }

  // ------------------------------------------------------------ 週のタブ
  const p2 = (n) => String(n).padStart(2, '0');
  function todayKey() { if (OB) return OB.jstToday(); const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; } // 日本時間の今日
  const md = (date) => { const [, m, d] = String(date).split('-').map(Number); return `${m}/${d}`; };
  const WEEKDAY = '日月火水木金土';
  const weekdayOf = (date) => { const [y, m, d] = String(date).split('-').map(Number); return new Date(y, m - 1, d).getDay(); };
  const dayClass = (date) => { const w = weekdayOf(date); return w === 6 ? 'is-sat' : (w === 0 ? 'is-sun' : ''); };
  const weekKeyOf = (week) => String((week.rows && week.rows[0] && week.rows[0].date) || week.label || '');
  const weekDates = (week) => [...new Set((week.rows || []).map((r) => r.date))];
  /** 開く週: 選んだ週 → 今日を含む週 → 対象月の最初の週 */
  function currentWeekIndex(weeks) {
    let i = weeks.findIndex((w) => weekKeyOf(w) === state.weekKey); if (i >= 0) return i;
    const today = todayKey(); i = weeks.findIndex((w) => weekDates(w).includes(today)); if (i >= 0) return i;
    i = weeks.findIndex((w) => (w.rows || []).some((r) => r.inMonth !== false)); return i >= 0 ? i : 0;
  }
  function weekTabsMarkup(weeks, active) {
    const today = todayKey();
    return `<div class="week-tabs" role="tablist" aria-label="週を選ぶ">${weeks.map((w, i) => { const dates = weekDates(w); const key = weekKeyOf(w); return `<button type="button" role="tab" class="week-tab ${i === active ? 'is-active' : ''}" aria-selected="${i === active}" data-week="${esc(key)}"><b>${esc(w.label || '週')}</b><span>${esc(md(dates[0]))}〜${esc(md(dates[dates.length - 1]))}</span>${dates.includes(today) ? '<small class="tab-now">今週</small>' : ''}<i class="tab-pending" hidden></i></button>`; }).join('')}</div>`;
  }
  /** 保存していない入力がある週のタブに印（文字の印。色だけにしない） */
  function markWeekTabs() {
    document.querySelectorAll('.week-tab').forEach((tab) => {
      const week = (state.data?.weeks || []).find((w) => weekKeyOf(w) === tab.dataset.week); const mark = tab.querySelector('.tab-pending'); if (!week || !mark) return;
      const dates = new Set(weekDates(week)); const here = [...state.pending.values()].filter((c) => dates.has(c.date));
      const err = here.some((c) => c.status === 'error'); mark.textContent = err ? '⚠ 保存できない欄' : (here.length ? '保存中…' : ''); mark.hidden = !here.length;
      tab.classList.toggle('has-pending', here.length > 0); tab.classList.toggle('has-error', err);
    });
  }
  /** 日ごとの帯を、表の見出しのすぐ下に止める（見出しの高さを測って渡す・CSSOM なので CSP に当たらない） */
  function setTheadHeights(host) { host.querySelectorAll('table.order-table').forEach((t) => { const h = t.tHead ? t.tHead.getBoundingClientRect().height : 0; if (h) t.style.setProperty('--thead-h', Math.round(h) + 'px'); }); }

  /** 店の表（横に7日）: 行＝商品・列＝その週の7日・いちばん右に週の合計。自店の1列ぶんしか無いので、日を横に並べる */
  function renderStoreWeek(week, data, products, config) {
    const own = String(data.principal?.storeId || ''); const ownStore = (data.stores || []).find((s) => String(s.id) === own) || {};
    const today = todayKey(); const days = []; const seen = new Set();
    (week.rows || []).forEach((r) => { if (!seen.has(r.date)) { seen.add(r.date); days.push({ date: r.date, label: r.dateLabel, inMonth: r.inMonth !== false }); } });
    const byKey = new Map((week.rows || []).map((r) => [r.date + '|' + r.productId, r]));
    // 確定は 着く日×商品 で決まる（商品ごとの「何日前」）。日の見出しには、その日の全部の商品が同じときだけ「確定」か「〜M/D HH:MM」を出し、
    //   商品で違う日は「商品で違う」と出して、欄の中に印を出す（表の幅は広げない）
    const nowMs = Date.now();
    const dayInfo = new Map(days.map((d) => {
      if (!d.inMonth || !OB) return [d.date, { uniform: true, st: null }];
      const sts = products.map((p) => { const row = byKey.get(d.date + '|' + p.id); return row ? OB.rowStatus(row, p, nowMs) : null; }).filter(Boolean);
      const keyOf = (x) => (x.code === 'nolead' || x.code === 'nostock' || x.code === 'aggwait' ? x.code : x.locked ? 'locked' : x.code + '|' + x.until);
      return [d.date, { uniform: sts.length > 0 && sts.every((x) => keyOf(x) === keyOf(sts[0])), st: sts[0] || null }];
    }));
    const head = days.map((d) => {
      const info = dayInfo.get(d.date); const st = info.st;
      const mark = !d.inMonth ? '<span class="dh-out">月の外</span>' : !st ? '' : !info.uniform ? '<span class="row-status is-mixed" title="商品ごとに締切の日が違います。欄の印を見てください">商品で違う</span>'
        : st.code === 'nolead' ? `<span class="row-status is-nolead" title="${esc(st.label)}">未設定</span>` : st.code === 'nostock' ? `<span class="row-status is-nostock" title="${esc(st.label)}">在庫待ち</span>` : st.code === 'aggwait' ? `<span class="row-status is-aggwait" title="${esc(st.label)}">BYの確定待ち</span>` : st.locked ? `<span class="row-status is-${st.code}" title="${esc(st.label)}">確定</span>` : `<span class="row-status is-${st.code}" title="${esc(st.label)}">〜${esc(st.until)}</span>`;
      return `<th class="day-head ${dayClass(d.date)} ${d.date === today ? 'is-today' : ''} ${d.inMonth ? '' : 'is-outside'}"><span class="dh-date">${esc(md(d.date))}</span><span class="dh-wd">${WEEKDAY.charAt(weekdayOf(d.date))}</span>${d.date === today ? '<span class="dh-today">今日</span>' : ''}${mark}</th>`;
    }).join('');
    const body = products.map((p) => {
      let total = 0; let remaining = null;
      const cells = days.map((d) => {
        const row = byKey.get(d.date + '|' + p.id);
        const cls = `store-cell is-own day-cell ${dayClass(d.date)} ${d.date === today ? 'is-today' : ''}`;
        if (!row || !d.inMonth) return `<td class="${cls} is-outside"><span class="qty-view" aria-label="${esc(md(d.date))} 月の外">—</span></td>`;
        if (row.remaining != null) remaining = row.remaining;
        const pend = state.pending.get(pkey(row.date, String(row.productId), own)); const saved = row.quantities?.[own];
        const value = pend ? (pend.quantity == null ? '' : pend.quantity) : (saved == null || saved === '' ? '' : saved);
        total += Number(value) || 0;
        const st = OB ? OB.rowStatus(row, p, nowMs) : null; const mixed = !dayInfo.get(d.date).uniform;
        if (!cellEditable(row, own)) return `<td class="${cls} ${st && st.locked ? 'is-locked is-' + st.code : ''} ${value === '' ? 'is-empty' : 'has-qty'}" title="${esc(st ? st.label : '')}"><span class="qty-view" aria-label="${esc(md(d.date))} ${esc(p.name)} のケース数・${esc(st ? st.label : '')}">${value === '' ? '' : esc(value)}</span>${cellLockMark(st)}${editedMark(row, own)}</td>`;
        const k = pkey(row.date, String(row.productId), own);
        return `<td class="${cls} ${value === '' ? 'is-empty' : 'has-qty'} ${cellClass(k)}"><input aria-label="${esc(md(d.date))}（${WEEKDAY.charAt(weekdayOf(d.date))}） ${esc(p.name)} のケース数・${esc(st ? st.label : '')}" type="number" inputmode="numeric" min="0" step="1" value="${esc(value)}" data-order-input data-date="${esc(row.date)}" data-product="${esc(row.productId)}" data-store="${esc(own)}">${mixed && st && !st.locked ? `<span class="cell-until">〜${esc(st.until)}</span>` : ''}${editedMark(row, own)}${cellStateMarkup(k)}</td>`;
      }).join('');
      const noLead = OB && OB.leadDaysOf(p.leadDays) === null; const agg = OB && OB.isAggregate(p);
      const noStock = !noLead && (week.rows || []).some((r) => String(r.productId) === String(p.id) && r.inMonth !== false && r.stockMissing);
      const note = noLead ? '<small class="nolead-note">締切が未設定のため入れられません（畜産BYへ）</small>' : noStock ? '<small class="nostock-note">在庫数の入力待ち（入れられません）</small>' : capHint(p.id, remaining);
      return `<tr class="${noLead ? 'is-nolead-row' : ''} ${agg ? 'is-aggregate' : ''}"><td class="col-product product-cell sd-product"><small class="sd-maker">${esc(p.manufacturer || '')}</small>${agg ? '<span class="agg-badge">集約</span>' : ''}<strong>${esc(p.name || '')}</strong><small>${esc(p.specification || '')}　${esc(p.jan || '')}</small>${productDetailsMarkup(p)}${note}</td>${cells}<td class="total-cell sd-total" data-week-total>${total || '—'}</td></tr>`;
    }).join('');
    const dates = days.map((d) => d.date);
    return `<section class="week-card store-week"><div class="week-heading"><h3>${esc(week.label || '週')}　${esc(md(dates[0]))}〜${esc(md(dates[dates.length - 1]))}</h3><span>自店: ${esc(ownStore.short || ownStore.name || '')}　<b class="unit-note">数はケース</b></span></div><div class="table-scroll"><table class="order-table store-week-table"><thead><tr><th class="col-product sd-product">商品・規格・JAN</th>${head}<th class="sd-total">週の合計</th></tr></thead><tbody>${body}</tbody></table></div>${legendLine()}</section>`;
  }
  /** 店の表: 打っている途中から、その行の週の合計を出し直す（保存の印は change で付ける） */
  function updateWeekTotal(input) {
    const tr = input.closest('tr'); const cell = tr && tr.querySelector('[data-week-total]'); if (!cell) return;
    const sum = [...tr.querySelectorAll('td.day-cell')].reduce((n, td) => { const i = td.querySelector('input'); const v = i ? (i.validity && i.validity.badInput ? Number(state.pending.get(pkey(i.dataset.date, i.dataset.product, i.dataset.store))?.quantity) : Number(i.value)) : Number(td.querySelector('.qty-view')?.textContent); return n + (Number.isFinite(v) ? v : 0); }, 0); // 0.2.13: 数でない字の欄は、保存してある数で数える
    cell.textContent = sum || '—';
  }

  /** 印刷は今までどおり、全部の週を縦に（日付×商品・横に店）。保存済みの数だけ（保存していない入力は入れない） */
  function fillPrintAll() {
    const host = $('#print-all'); if (!host) return;
    const data = state.data; host.replaceChildren(); document.body.classList.remove('print-all-weeks');
    if (!data || state.view === 'month') return;
    const products = filteredProducts(data.products || []);
    host.innerHTML = (data.weeks || []).map((w) => renderWeek(w, data, products, data.month || {}, { bands: true, readOnly: true })).join('');
    document.body.classList.add('print-all-weeks');
  }
  function clearPrintAll() { const host = $('#print-all'); if (host) host.replaceChildren(); document.body.classList.remove('print-all-weeks'); }

  /** 店の列の見出し: 短い店名（正式な名前はホバー）。数の単位（ケース）は表の上に1回だけ書く */
  function storeHeads(stores, ownId) {
    return stores.map((s) => { const own = String(s.id) === String(ownId); return `<th class="store-head ${own ? 'is-own' : ''}" title="${esc(s.name)}">${own ? '<span class="own-badge">自店</span>' : ''}${esc(s.short || s.name)}</th>`; }).join('');
  }
  /** 行の「確定・未確定」の小さな印（日付の下・表の幅を広げない）。決まりは order-book.js の rowStatus（印刷・Excel と同じ） */
  function statusMark(st) {
    if (!st || !st.code) return '';
    const text = st.code === 'aggwait' || st.code === 'aggsold' ? 'BY の確定待ち' : st.code === 'nostock' ? '在庫待ち' : st.mark;
    return `<span class="row-status is-${st.code}" title="${esc(st.label)}">${esc(text)}</span>`;
  }
  /** 店の欄（入れられないとき）の小さな印 */
  function cellLockMark(st) {
    if (!st) return '';
    if (st.code === 'soldout' || st.code === 'aggsold') return '<span class="sold-out">SOLD OUT</span>';
    if (st.code === 'nolead') return '<span class="cell-lock is-nolead">未設定</span>';
    if (st.code === 'nostock') return '<span class="cell-lock is-nostock">在庫待ち</span>';
    if (st.code === 'aggwait') return '<span class="cell-lock is-aggwait">BYの確定待ち</span>';
    return st.locked ? '<span class="cell-lock">確定</span>' : '';
  }
  /**
   * 集約発注の行の「BY の確定」（PO 2026-10-29「確定は締め切りと同時ではなく、BY が確定をして初めて確定」「倉庫側には BY がきちんと承認したかどうかがわかるように」）。
   *   BY の画面: 締切の後＝「確定する」・確定した後＝「✓ BY 確定 時刻」と「確定を取り消す」・締切の前＝押せない「確定する」と、いつから押せるか
   *   倉庫と印刷: 「✓ BY 確定 時刻」か「BY の確定待ち」（締切の前は「締切の後に BY が確定」）
   */
  function aggControl(row, product, st, opts) {
    if (!OB || !OB.isAggregate(product) || row.inMonth === false || !st || st.code === 'nolead') return '';
    const done = row.agg && row.agg.confirmed; const at = row.agg && row.agg.at ? ` ${row.agg.at}` : '';
    const key = esc(row.date + '|' + row.productId);
    const after = st.code === 'aggwait' || st.code === 'aggdone';
    if (st.code === 'lead') return state.data?.principal?.role === 'BY' && !opts.readOnly ? '<span class="agg-ctl"><small class="agg-wait-note">注文なし（確定は要りません）</small></span>' : ''; // 締切の後で注文の無い日（rowStatus が「確定」）は、確定するものが無い
    if (state.data?.principal?.role === 'BY' && !opts.readOnly) {
      if (done) return `<span class="agg-ctl"><b class="agg-done">✓ BY 確定${esc(at)}</b><button type="button" class="agg-undo" data-agg-undo="${key}">確定を取り消す</button></span>`;
      if (after) return `<span class="agg-ctl"><button type="button" class="agg-confirm" data-agg-confirm="${key}">確定する</button><small class="agg-wait-note">振り分けを確かめて押す</small></span>`;
      return `<span class="agg-ctl"><button type="button" class="agg-confirm" disabled>確定する</button><small class="agg-wait-note">締切 ${esc(st.until)} の後に確定できます</small></span>`;
    }
    if (done) return `<span class="agg-ctl"><b class="agg-done">✓ BY 確定${esc(at)}</b></span>`;
    return `<span class="agg-ctl"><b class="agg-wait">${after ? 'BY の確定待ち' : '締切の後に BY が確定'}</b></span>`;
  }
  /** その欄を BY・倉庫が直したときの小さな印（店の画面。店が自分の数と違うと迷わないように） */
  function editedMark(row, storeId) { const who = row && row.editedBy && row.editedBy[storeId]; return who ? `<span class="edited-by">${esc(who === '畜産BY' ? 'BY ' : who)}が直しました</span>` : ''; }
  /** 残数の印（1分ごとに読み直す・変わった商品は「更新」の文字を少しの間付ける） */
  function capHint(productId, remaining) {
    const changed = (remain.changed.get(String(productId)) || 0) > Date.now();
    return remaining == null ? '' : `<small class="cap-hint ${changed ? 'is-changed' : ''}" data-remain="${esc(productId)}">あと ${esc(remaining)} ケース注文できます${changed ? '<b class="remain-changed">更新</b>' : ''}</small>`;
  }
  function legendLine() { return OB ? `<p class="status-legend">${esc(OB.LEGEND)}</p>` : ''; }

  // ---- BY・倉庫: 注文の合計と在庫数の幅（PO 2026-10-29「表に在庫情報が見えない。店舗の合計数との幅が読めない」）
  //   どちらの表でも、商品の行のすぐ横（左に固定＝横に動かしても見える所）に「注文の合計（月）・在庫数・残り」。色だけにせず、言葉も付ける
  const LOW_STOCK_RATE = 0.1; // 物差し: 残りが在庫数の1割以下＝少ない（黄）
  const STOCK_RULE = '赤＝残りが 0 以下（「不足 n」＝注文が在庫数より n 多い）・黄＝残りが在庫数の1割以下（「少ない」）・「未入力」＝在庫数が空（店は注文できません）';
  const showsStock = (data) => ['BY', 'WAREHOUSE'].includes(data?.principal?.role);
  /** 商品の、月の全店の注文の合計・在庫数（打っている途中の数も）・残り（在庫数 − 注文）・物差しの段（missing／short／low／ok） */
  function stockFigures(pid, data) {
    pid = String(pid); const total = Number(data?.allTotals?.[pid]) || 0;
    const pend = state.capPending.get(pid); const raw = pend && !pend.invalid ? pend.quantity : data?.caps?.[pid];
    const cap = raw == null || raw === '' ? null : Number(raw); const rest = cap == null ? null : cap - total;
    const level = cap == null ? 'missing' : rest <= 0 ? 'short' : rest <= cap * LOW_STOCK_RATE ? 'low' : 'ok';
    return { total, cap, rest, level };
  }
  function restText(f, unit) {
    if (f.level === 'missing') return '—';
    if (f.rest < 0) return `不足 ${-f.rest}${unit ? ' ケース' : ''}`;
    if (f.rest === 0) return '0（残りなし）';
    return f.level === 'low' ? `${f.rest}（少ない）` : String(f.rest);
  }
  /** 週ごとの表の商品の欄（左に固定）の1行「月 注文 7 ／ 在庫 40 ／ 残り 33」。月間合計の表では、狭い画面だけ（広い画面は左に固定の列）
   *   0.2.7（PO 2026-11-01）: 頭に「月」＝その月の数（右の端の「合計」は、その行の日の合計。在庫は月の数なので、右の端に並べずこの1行のまま） */
  function stockStrip(pid, data) {
    const f = stockFigures(pid, data);
    // 言葉と数は離さない（折り返しは「／」の所だけ）
    const tail = f.level === 'missing' ? '<span>在庫 <b>未入力</b></span><span>（店は注文できません）</span>' : `<span>在庫 <b>${esc(f.cap)}</b></span> ／ <span>${f.rest < 0 ? `<b>不足 ${esc(-f.rest)}</b>` : `残り <b>${esc(restText(f))}</b>`}</span>`;
    return `<span class="stock-strip is-${f.level}" data-stock-strip="${esc(pid)}"><span><span class="stock-strip-month">月</span> 注文 <b>${esc(f.total)}</b></span> ／ ${tail}</span>`;
  }
  function stockRuleLine(where) { return `<p class="stock-rule">${esc(where)}${esc(STOCK_RULE)}</p>`; }
  /** 在庫数を打っている間・保存の後: 「注文 ／ 在庫 ／ 残り」・月間合計の「残り」・上の表の「残り」「不足」を、その場で直す（表は作り直さない） */
  function refreshStockFigures(pid) {
    const data = state.data; if (!data || !showsStock(data)) return; const sel = CSS.escape(String(pid)); const f = stockFigures(pid, data);
    document.querySelectorAll(`[data-stock-strip="${sel}"]`).forEach((n) => { n.outerHTML = stockStrip(pid, data); });
    document.querySelectorAll(`[data-stock-rest="${sel}"]`).forEach((td) => { td.className = `col-rest rest-cell is-${f.level}`; td.textContent = restText(f, true); });
    document.querySelectorAll(`[data-card-rest="${sel}"]`).forEach((td) => { td.className = `stock-rest is-${f.level}`; td.textContent = f.cap == null ? '—' : String(Math.max(0, f.rest)); });
    document.querySelectorAll(`[data-card-short="${sel}"]`).forEach((td) => { const s = f.rest != null && f.rest < 0 ? -f.rest : 0; td.className = `stock-short ${s ? 'cap-short' : ''}`; td.textContent = s ? `不足 ${s}` : '—'; });
  }

  /**
   * BY・倉庫の表（と、全部の役割の印刷）: 縦に日付×商品・横に店。
   *   opts.bands: 日ごとに、表の幅いっぱいの日付の帯（土は青・日は赤の文字・今日の印）・日の間に太い線・日ごとに交互の薄い地。帯は縦に動かしても見出しの下に残る（日ごとの tbody の中で止まる）
   *   opts.readOnly: 入力の箱を出さない（印刷）。保存済みの数だけ
   */
  function renderWeek(week, data, products, config, opts = {}) {
    const stores = data.stores || []; const ownStoreId = data.principal?.storeId;
    const productIds = new Set(products.map((p) => String(p.id)));
    const byId = new Map((data.products || []).map((p) => [String(p.id), p]));
    const rows = (week.rows || []).filter((row) => productIds.has(String(row.productId)));
    const today = todayKey(); const ncols = stores.length + 4; const stock = showsStock(data);
    const rowHtml = (row) => {
      const product = byId.get(String(row.productId)) || {};
      const soldOut = Boolean(row.soldOut);
      let total = 0;
      const cells = stores.map((st) => {
        const own = String(st.id) === String(ownStoreId);
        const pend = opts.readOnly ? null : state.pending.get(pkey(row.date, String(row.productId), String(st.id)));
        const saved = row.quantities?.[st.id];
        const value = pend ? (pend.quantity == null ? '' : pend.quantity) : (saved == null || saved === '' ? '' : saved);
        total += Number(value) || 0;
        const cls = `store-cell ${own ? 'is-own' : ''} ${value === '' ? 'is-empty' : 'has-qty'}`;
        // 書ける欄だけ入力の箱にする。見るだけの欄は数だけ（注文の無い欄は灰色）
        if (opts.readOnly || !cellEditable(row, st.id)) return `<td class="${cls}"><span class="qty-view" aria-label="${esc(st.name)}のケース数">${value === '' ? '' : esc(value)}</span></td>`;
        const k = pkey(row.date, String(row.productId), String(st.id));
        return `<td class="${cls} ${cellClass(k)}"><input aria-label="${esc(row.dateLabel)} ${esc(product.name)} ${esc(st.name)}のケース数" type="number" inputmode="numeric" min="0" step="1" value="${esc(value)}" data-order-input data-date="${esc(row.date)}" data-product="${esc(row.productId)}" data-store="${esc(st.id)}">${cellStateMarkup(k)}</td>`;
      }).join('');
      const st = OB && row.inMonth !== false ? OB.rowStatus(row, product, opts.nowMs) : null; const rs = st ? st.code : '';
      const agg = OB && OB.isAggregate(product); const noLead = OB && OB.leadDaysOf(product.leadDays) === null;
      // BY・倉庫は「注文 ／ 在庫 ／ 残り」の1行（在庫数が空・不足もそこに出す）。店は、今までどおり「あと n ケース」
      const strip = stock && row.inMonth !== false ? stockStrip(row.productId, data) : '';
      const note = noLead ? '<small class="nolead-note">締切が未設定（店は入れられません）</small>' : stock ? '' : row.inMonth !== false && row.stockMissing ? '<small class="nostock-note">在庫数が未入力（店は入れられません）</small>' : (!soldOut && row.inMonth !== false ? capHint(row.productId, row.remaining) : '');
      return `<tr class="${soldOut ? 'soldout-row' : ''} ${row.inMonth === false ? 'outside-month-row' : ''} ${rs ? 'status-' + rs : ''} ${agg ? 'is-aggregate' : ''}" ${agg ? `data-agg-row="${esc(row.date + '|' + row.productId)}"` : ''}><td class="col-date">${esc(row.dateLabel || row.date)}${soldOut ? '<br><span class="sold-out">SOLD OUT</span>' : ''}${statusMark(st)}</td><td class="col-maker">${esc(product.manufacturer || '')}</td><td class="col-product product-cell"><small class="maker-inline">${esc(product.manufacturer || '')}</small>${agg ? '<span class="agg-badge">集約</span>' : ''}<strong>${esc(product.name || '')}</strong><small>${esc(product.specification || '')}　${esc(product.jan || '')}</small>${strip}${productDetailsMarkup(product)}${aggControl(row, product, st, opts)}${note}</td>${cells}<td class="total-cell">${total || '—'}</td></tr>`;
    };
    let body;
    if (opts.bands) {
      const dates = [...new Set(rows.map((r) => r.date))];
      body = dates.map((date, i) => {
        const dayRows = rows.filter((r) => r.date === date); const outside = dayRows.some((r) => r.inMonth === false);
        const label = `${md(date)}（${WEEKDAY.charAt(weekdayOf(date))}）${date === today ? '　今日' : ''}${outside ? '　対象月の外' : ''}`;
        return `<tbody class="day-group ${i % 2 ? 'is-alt' : ''} ${outside ? 'is-outside' : ''}"><tr class="day-band"><th colspan="${ncols}" class="${dayClass(date)} ${date === today ? 'is-today' : ''}"><span class="day-band-label">${esc(label)}</span></th></tr>${dayRows.map(rowHtml).join('')}</tbody>`;
      }).join('');
    } else body = `<tbody>${rows.map(rowHtml).join('')}</tbody>`;
    if (!rows.length) body = `<tbody><tr><td colspan="${ncols}">該当する商品がありません。</td></tr></tbody>`;
    const columns = `<th class="col-date">日付</th><th class="col-maker">メーカー</th><th class="col-product">商品・規格・JAN</th>${storeHeads(stores, ownStoreId)}<th>合計</th>`;
    const rule = stock ? stockRuleLine('商品名の下の「月 注文 ／ 在庫 ／ 残り」＝その月の全店の注文の合計・在庫数・残り（在庫数 − 注文）。右の端の「合計」は、その日の行の合計です。在庫数は上の「在庫数と注文の合計（月）」か「月間合計」で入れます。') : '';
    return `<section class="week-card"><div class="week-heading"><h3>${esc(week.label || '週')}</h3><span>${esc(week.startLabel || '')}${week.endLabel ? ` ～ ${esc(week.endLabel)}` : ''}　<b class="unit-note">数はケース</b></span></div>${rule}<div class="table-scroll"><table class="order-table ${stores.length === 1 ? 'is-single' : ''} ${opts.bands ? 'has-day-bands' : ''}"><thead><tr>${columns}</tr></thead>${body}</table></div>${legendLine()}</section>`;
  }

  /** 月間合計。BY と倉庫は、商品のすぐ右に 注文の合計（月）・在庫数（いつでも直せる・自動保存・空欄は未入力＝店は注文できない・直した人と時刻）・残り（不足は赤）。店は残数だけ（在庫数・ほかの店の内訳は出さない） */
  function renderMonthSummary(data, products, config) {
    const stores = data.stores || []; const totals = data.monthTotals || {}; const ownStoreId = data.principal?.storeId;
    if (!products.length) return emptyState('月間合計はありません。', '対象月と商品が決まると、商品・店舗ごとの合計が出ます。');
    const role = data.principal?.role; const canEdit = role === 'BY' || role === 'WAREHOUSE'; const info = data.capsInfo || {};
    const restOf = (pid) => { for (const w of data.weeks || []) for (const r of w.rows || []) if (String(r.productId) === String(pid) && r.inMonth !== false && r.remaining != null) return r.remaining; return null; };
    const rows = products.map((p) => {
      const total = stores.reduce((sum, s) => sum + (Number(totals[p.id]?.[s.id]) || 0), 0);
      const agg = OB && OB.isAggregate(p);
      const storeCells = stores.map((s) => { const v = Number(totals[p.id]?.[s.id]) || 0; return `<td class="total-cell store-cell ${String(s.id) === String(ownStoreId) ? 'is-own' : ''} ${v ? '' : 'is-empty'}">${v || '—'}</td>`; }).join('');
      const head = `<td class="col-maker">${esc(p.manufacturer || '')}</td><td class="col-product product-cell"><small class="maker-inline">${esc(p.manufacturer || '')}</small>${agg ? '<span class="agg-badge">集約</span>' : ''}<strong>${esc(p.name)}</strong><small>${esc(p.specification || '')}　${esc(p.jan || '')}</small>${canEdit ? stockStrip(p.id, data) : ''}${productDetailsMarkup(p)}</td>`;
      if (canEdit) {
        // 商品のすぐ右に「注文の合計（月）・在庫数・残り」（広い画面では左に固定＝店の列を横に動かしても見える。狭い画面は商品の欄の1行）
        const cap = data.caps?.[p.id]; const pend = state.capPending.get(String(p.id));
        const value = pend ? (pend.quantity == null ? '' : pend.quantity) : (cap == null ? '' : cap);
        const by = info[p.id] && info[p.id].who ? `${info[p.id].who} ${info[p.id].at}` : '';
        const f = stockFigures(p.id, data);
        const group = `<td class="col-sum total-cell">${total || '—'}</td><td class="col-cap cap-cell ${cap == null ? 'is-missing' : ''} ${capCellClass(String(p.id))}"><input class="cap-input" data-cap-input data-product="${esc(p.id)}" type="number" inputmode="numeric" min="0" step="1" placeholder="未入力" value="${esc(value)}" aria-label="${esc(p.name)}の在庫数"><small class="cap-who">${cap == null ? '<b class="stock-missing-note">未入力（店は注文できません）</b>' : esc(by)}</small>${capStateMarkup(String(p.id))}</td><td class="col-rest rest-cell is-${f.level}" data-stock-rest="${esc(p.id)}">${esc(restText(f, true))}</td>`;
        return `<tr class="${agg ? 'is-aggregate' : ''}">${head}${group}${storeCells}</tr>`;
      }
      const r = restOf(p.id); const missing = (data.weeks || []).some((w) => (w.rows || []).some((x) => String(x.productId) === String(p.id) && x.inMonth !== false && x.stockMissing));
      return `<tr class="${agg ? 'is-aggregate' : ''}">${head}${storeCells}<td class="total-cell">${total || '—'}</td><td>${missing ? '在庫数の入力待ち' : r == null ? '—' : (r <= 0 ? '0（SOLD OUT）' : esc(r))}</td></tr>`;
    }).join('');
    const heads = canEdit
      ? `<th class="col-maker">メーカー</th><th class="col-product">商品・規格・JAN</th><th class="col-sum">注文の合計（月）</th><th class="col-cap">在庫数</th><th class="col-rest">残り</th>${storeHeads(stores, ownStoreId)}`
      : `<th class="col-maker">メーカー</th><th class="col-product">商品・規格・JAN</th>${storeHeads(stores, ownStoreId)}<th>月計</th><th>残数</th>`;
    const rule = canEdit ? stockRuleLine('商品のすぐ右の「注文の合計（月）・在庫数・残り」は、店の列を横に動かしても見えます（残り＝在庫数 − 注文）。') : '';
    return `<section class="week-card"><div class="week-heading"><h3>${esc(config.label || '月間合計')}</h3><span>${canEdit ? '在庫数は、入れると自動で保存されます（BY と倉庫がいつでも直せる・空欄は未入力＝店は注文できません）' : '商品ごとの月の合計と残数'}　<b class="unit-note">数はケース</b></span></div>${rule}<div class="table-scroll"><table class="order-table month-table ${canEdit ? 'has-stock' : ''} ${stores.length === 1 ? 'is-single' : ''}"><thead><tr>${heads}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }

  /** 店の画面は、横に長い表でも「自店」の列が最初から見えるように、横の位置を合わせる */
  function scrollToOwnColumn(host) {
    if (state.data?.principal?.role !== 'STORE') return;
    host.querySelectorAll('.table-scroll').forEach((box) => {
      const own = box.querySelector('th.is-own'); if (!own) return;
      const sticky = [...box.querySelectorAll('thead th.col-date, thead th.col-maker, thead th.col-product')].filter((th) => getComputedStyle(th).position === 'sticky' && getComputedStyle(th).display !== 'none').reduce((w, th) => w + th.offsetWidth, 0);
      const target = own.offsetLeft - sticky - 12;
      if (target > 0 && own.offsetLeft + own.offsetWidth > box.clientWidth) box.scrollLeft = target;
    });
  }

  function productDetailsMarkup(product) {
    const has = (v) => v !== '' && v != null;
    const margin = Number(product.marginRate);
    const marginLabel = Number.isFinite(margin) ? `${Math.round((Math.abs(margin) <= 1 ? margin * 100 : margin) * 10) / 10}%` : '';
    const details = [
      ['入数', has(product.packSize) ? `${product.packSize}個／ケース` : ''],
      ['原価', has(product.costNet) ? `${product.costNet}円（本体）` : ''],
      ['原価税込', has(product.costGross) ? `${product.costGross}円` : ''],
      ['売価', has(product.priceNet) ? `${product.priceNet}円（本体）` : ''],
      ['売価税込', has(product.priceGross) ? `${product.priceGross}円` : ''],
      ['値入率', has(product.marginRate) ? marginLabel : ''],
      ['締切:', OB && OB.leadDaysOf(product.leadDays) !== null ? `${OB.leadDaysOf(product.leadDays)}日前 12:00` : '未設定'],
      ['発注区分:', OB && OB.isAggregate(product) ? '集約発注（BY が確定）' : '通常発注']
    ].filter((entry) => entry[1]);
    if (!details.length) return '';
    return `<details class="product-details"><summary>商品情報</summary><span>${details.map(([label, value]) => `${esc(label)} ${esc(value)}`).join('　')}</span></details>`;
  }

  /** BY: 商品の無い月「前の月の商品をこの月にも入れる」（押す所を表の場所に出す）。月を「用意する」操作は無い（0.2.5・月は13か月ぶん、いつも選べる） */
  function renderSetupCard(host, config) {
    host.innerHTML = '';
    const card = document.createElement('div'); card.className = 'setup-card';
    const title = document.createElement('strong'); const p = document.createElement('p'); const actions = document.createElement('div'); actions.className = 'setup-actions';
    title.textContent = `${config.label || config.month}の商品は、まだありません`;
    p.textContent = '前の月と同じ商品を入れるときは「前の月の商品をこの月にも入れる」を押します（在庫数は写りません。入れた後に「在庫数」を入れると、店が注文できます）。選んで入れるときは「商品マスター」で「この月に追加」を押します。';
    const copy = makeButton('前の月の商品をこの月にも入れる', () => copyPreviousMonth(copy), 'button button-primary setup-copy');
    actions.append(copy, makeButton('商品マスター', () => openProductManager(), 'button button-secondary'));
    card.append(title, p, actions); host.append(card);
  }
  function emptyState(title, description) { return `<div class="empty-state"><div><strong>${esc(title)}</strong><p>${esc(description)}</p></div></div>`; }
  /**
   * 空のカード（0.2.12）: 点線の箱の中に、止まったハチ（48px・動かない）・ひとこと・次の一手の釦。本物の空と、ハチの見本（bee-demo.js）で同じ物を使う。
   *   kind: none＝この月の注文書がまだ無い（読み込み直す）／search＝探した商品が無い（打った字は字のまま・探す字を消す）／notLoaded＝注文をまだ読めていない（読み込む）
   *   demo（見本だけ）: { style: 絵の案, onAction: 釦を押したとき（本物の操作の代わり）, sample: { q, month }（字に出す見本の値・いまの探す字・月は読まない） }
   *   部品が読めない端末は、前と同じ字に次の一手の釦を添える
   */
  function fillEmpty(host, kind, demo) {
    const s = demo && demo.sample;
    const month = s ? (s.month || '') : (state.data?.month?.label || '');
    let o;
    if (kind === 'search') {
      const q = s ? (s.q || '') : String($('#product-search')?.value || '').trim();
      o = { title: '探した商品は見つかりませんでした', text: (q ? `「${q}」で探しています。` : '') + 'ひらがな・カタカナ・ローマ字・JANの一部でも探せます。空白で区切ると、どの語も含む商品だけが出ます。', actionLabel: '探す字を消す', onAction: clearSearch };
    } else if (kind === 'notLoaded') {
      o = { title: '注文を、まだ読めていません', text: '通信が戻ったら「読み込む」を押してください。入れた数は、この端末に残っています。', actionLabel: '読み込む', onAction: () => reloadMonth('注文を読み込んでいます…') };
    } else {
      o = { title: (month ? month + 'の' : 'この月の') + '注文書は、まだありません', text: '畜産BYがこの月の商品を入れると、週ごとの表が出ます。入ったあとは「読み込み直す」を押してください。', actionLabel: '読み込み直す', onAction: () => reloadMonth((month ? month + 'を' : '注文を') + '読み込んでいます…') };
    }
    if (demo && demo.onAction) o.onAction = demo.onAction; // 見本: 本物の操作（読み込み・探す字を消す）をしない
    host.replaceChildren(); host.dataset.week = '';
    const box = document.createElement('div'); box.className = 'empty-state is-bee'; box.dataset.empty = kind; host.append(box);
    const MB = mb();
    if (MB) { MB.empty(box, { title: o.title, text: o.text, actionLabel: o.actionLabel, onAction: o.onAction, size: 's48', style: demo ? demo.style : undefined }); return box; }
    const inner = document.createElement('div'); const t = document.createElement('strong'); t.textContent = o.title; const p = document.createElement('p'); p.textContent = o.text;
    const b = makeButton(o.actionLabel, () => { if (b.disabled) return; b.disabled = true; o.onAction(); }, 'button button-secondary empty-action'); inner.append(t, p, b); box.append(inner);
    return box;
  }
  /** 探す字を消して、その月の商品を全部出す（空のカードの次の一手） */
  function clearSearch() {
    const input = $('#product-search'); if (input) input.value = '';
    window.clearTimeout(state.searchTimer); state.search = ''; state.matches = null;
    const sug = $('#search-suggestions'); if (sug) sug.hidden = true; if (input) input.setAttribute('aria-expanded', 'false');
    renderOrders(); if (input) input.focus();
  }
  function makeButton(label, handler, classes) { const button = document.createElement('button'); button.type = 'button'; button.className = classes; button.textContent = label; button.addEventListener('click', handler); return button; }
  function requestId() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`; }

  // ------------------------------------------------------------ 入力と自動保存（手が止まったら自動で保存・全 GAS アプリの標準＝原則5）
  //   保存のボタンは作らない。手が止まって 0.7 秒・欄を離れたらすぐ、saveOrderBatch で送る（その間に入れた分は1回にまとめる）。
  //   送るのは1つずつ（保存の列）。送る中身（日付×商品×店）は、入れたときに決める（送っている間に週を切り替えても、正しい欄に書く）。
  //   断られた欄は ⚠ と理由を出し、入れた数は消さない（直せば自動でもう一度送る）。通信の失敗は、入力を続けるか5秒後に、もう一度送る。
  //   打っている間は表を作り直さない（欄の印だけを、その欄で直す）。
  //   state.pending: 保存できていない欄 key → { date, productId, storeId, quantity, status: 'dirty'|'saving'|'error', reason, network, invalid, rid }
  const SAVE_DELAY_MS = 700;
  const RETRY_MS = 5000;
  const BAD_NUMBER = '数字だけで入れてください（保存した数のまま）'; // 0.2.13（F-1）: 数でない字を打った欄の下に出す
  const pkey = (date, productId, storeId) => [date, productId, storeId].join('\u001f');
  const auto = { timer: 0, retry: 0, soft: 0, queue: Promise.resolve(), inflight: 0, lastSavedAt: null, savedMarks: new Map(), capSaved: new Map(), needRemain: false, sending: new Map() };
  // sending: いま送っている欄（key → 回数・在庫数は 'cap:' + 商品）。送っている間に、保存してある数へ戻した欄も、送り終わった後にもう一度送る（送った数が残らないように）
  const sendingAdd = (k, d) => { const n = (auto.sending.get(k) || 0) + d; if (n > 0) auto.sending.set(k, n); else auto.sending.delete(k); };
  // 0.2.6（直し1）: 送っている間（inflight）は、新しい送信を作らない。入れた欄は「保存中」のまま持ち、前の送信が終わったら、たまった欄を1回で送る（送るのは今も1つずつ＝原則5 の保存の列）。
  //   needRemain: 返事に残数が無かった送信（在庫数・同じ操作番号の再送）があったら、列が空いたときに残数を読み直す（注文の保存の返事には残数が入っている＝読み直さない）
  function pendingCount() { return state.pending.size + state.capPending.size; } // 保存できていない欄（注文と在庫数）
  function pendingChanges() {
    if (!state.pending.size || !state.data) return null;
    const list = [...state.pending.values()].filter((c) => !c.invalid); if (!list.length) return null; // 0.2.13: 送らない欄（数でない字・SOLD OUT など）は、ログインし直した後・下書きにも持ち越さない
    return { month: state.data.month?.month, changes: list.map((c) => ({ date: c.date, productId: c.productId, storeId: c.storeId, quantity: c.quantity })) };
  }
  function productOf(id) { return (state.data?.products || []).find((p) => String(p.id) === String(id)) || null; }
  function findRow(date, productId) {
    for (const w of state.data?.weeks || []) for (const r of w.rows || []) if (r.date === String(date) && String(r.productId) === String(productId)) return r;
    return null;
  }
  /** その欄に書けるか（画面の表と同じ決まり。書けるかの最後の判断は GAS） */
  function cellEditable(row, storeId) {
    const data = state.data; if (!data || !row || row.inMonth === false) return false;
    const role = data.principal?.role;
    if (role === 'BY' || role === 'WAREHOUSE') return (data.stores || []).some((st) => String(st.id) === String(storeId)); // BY と倉庫は、確定の後も直せる（PO 2026-10-28）
    if (role === 'STORE') { if (String(storeId) !== String(data.principal.storeId) || !OB) return false; return !OB.rowStatus(row, productOf(row.productId)).locked; } // 締切・在庫数の入力待ち・SOLD OUT・BY の確定待ち
    return false;
  }
  /** 保存できていない入力を戻す（ログインし直した後・下書き）。書けない欄は戻さない。戻したら自動で送る */
  function applyChanges(changes) {
    let n = 0;
    (changes || []).forEach((c) => {
      const row = findRow(c.date, c.productId); if (!cellEditable(row, c.storeId)) return;
      state.pending.set(pkey(String(c.date), String(c.productId), String(c.storeId)), { date: String(c.date), productId: String(c.productId), storeId: String(c.storeId), quantity: c.quantity == null ? null : Number(c.quantity), status: 'dirty' }); n++;
    });
    if (n) { renderOrders(); scheduleFlush(SAVE_DELAY_MS); }
    renderIndicator(); return n;
  }
  function clearPendingMarks() { window.clearTimeout(auto.timer); window.clearTimeout(auto.retry); state.pending.clear(); state.capPending.clear(); auto.savedMarks.clear(); auto.capSaved.clear(); renderIndicator(); }
  function saveDraft() { const draft = pendingChanges(); if (!draft) return; try { store('session')?.setItem(DRAFT_KEY, JSON.stringify(Object.assign(draft, { at: Date.now() }))); } catch {} }
  function readDraft() { try { const d = JSON.parse(store('session')?.getItem(DRAFT_KEY) || 'null'); return d && Date.now() - d.at < 30 * 60000 ? d : null; } catch { return null; } }
  function restoreDraft() {
    const d = readDraft(); try { store('session')?.removeItem(DRAFT_KEY); } catch {}
    if (!d || !state.data || d.month !== state.data.month?.month) return;
    const n = applyChanges(d.changes); if (n) toast(`保存できていなかった入力を ${n} 件戻しました。自動で保存します。`);
  }

  // ---- 欄ごとの印（保存中／✓／⚠ と理由）。表は作り直さず、その欄だけを直す
  function cellClass(key) {
    const c = state.pending.get(key);
    if (c) return c.status === 'error' ? 'is-error' : 'is-saving';
    return auto.savedMarks.has(key) ? 'is-saved' : '';
  }
  function cellStateMarkup(key) {
    const c = state.pending.get(key);
    if (c && c.status === 'error') return `<span class="cell-state">⚠</span><span class="cell-reason">${esc(c.reason || '保存できませんでした')}</span>`;
    if (c) return '<span class="cell-state">保存中</span>';
    return auto.savedMarks.has(key) ? '<span class="cell-state">✓</span>' : '';
  }
  function markCell(key) {
    const [date, productId, storeId] = key.split('\u001f');
    const input = document.querySelector(`[data-order-input][data-date="${CSS.escape(date)}"][data-product="${CSS.escape(productId)}"][data-store="${CSS.escape(storeId)}"]`);
    if (!input) return; // ほかの週の欄（タブを開いたときに印を付けて描く）
    const td = input.closest('td'); const c = state.pending.get(key);
    td.classList.remove('is-saving', 'is-saved', 'is-error'); const cls = cellClass(key); if (cls) td.classList.add(cls);
    td.querySelectorAll('.cell-state,.cell-reason').forEach((n) => n.remove());
    td.insertAdjacentHTML('beforeend', cellStateMarkup(key));
    input.setAttribute('aria-invalid', String(Boolean(c && c.status === 'error'))); input.title = c && c.status === 'error' ? (c.reason || '') : '';
  }
  function flashSaved(key) {
    window.clearTimeout(auto.savedMarks.get(key));
    auto.savedMarks.set(key, window.setTimeout(() => { auto.savedMarks.delete(key); markCell(key); }, 4000));
    markCell(key);
  }

  // ---- 保存の印（画面の右上）: 保存中… → ✓ 自動保存 HH:MM → ⚠ 失敗
  function renderIndicator() {
    markWeekTabs();
    const node = $('#save-indicator'); if (!node) return;
    const all = [...state.pending.values(), ...state.capPending.values()]; const errors = all.filter((c) => c.status === 'error'); const busy = all.length - errors.length + auto.inflight;
    let cls = 'is-idle', msg = '入れると自動で保存されます';
    if (errors.length) { cls = 'is-error'; msg = errors.some((c) => c.network) ? '⚠ 保存に失敗（入力を続けると、自動でもう一度保存します）' : `⚠ 保存できない欄が ${errors.length} か所（理由は欄の下）`; }
    else if (busy) { cls = 'is-saving'; msg = '保存中…'; }
    else if (auto.lastSavedAt) { cls = 'is-saved'; msg = `✓ 自動保存 ${p2(auto.lastSavedAt.getHours())}:${p2(auto.lastSavedAt.getMinutes())}`; }
    node.className = 'save-indicator ' + cls; node.textContent = msg;
  }

  // ---- 打つ・離れる
  function onOrderType(event) {
    const input = event.currentTarget; const { date, product, store: storeId } = input.dataset; const key = pkey(date, product, storeId);
    if (input.validity && input.validity.badInput) { // 0.2.13（F-1）: 数でない字（e・-・. だけなど）は欄の値が空になる。空欄にしたのと分け、送らない・保存してある数は変えない（理由はこの欄のすぐ下）
      const row = findRow(date, product); const saved = Number(row?.quantities?.[storeId]) || null;
      state.pending.set(key, { date, productId: product, storeId, quantity: saved, status: 'error', reason: BAD_NUMBER, invalid: true });
      markCell(key); renderIndicator(); updateWeekTotal(input); return;
    }
    const value = input.value === '' ? null : Number(input.value);
    updateWeekTotal(input);
    if (state.data?.principal?.role === 'STORE') { const row0 = findRow(date, product); const st0 = OB && row0 ? OB.rowStatus(row0, productOf(product)) : null; if (st0 && (st0.code === 'soldout' || st0.code === 'aggsold' || st0.code === 'nostock')) { state.pending.set(key, { date, productId: product, storeId, quantity: value, status: 'error', reason: st0.code === 'nostock' ? '在庫数の入力待ちになりました（入れられません）' : 'SOLD OUT になりました（在庫がありません）', invalid: true }); markCell(key); renderIndicator(); return; } } // 開いている間に SOLD OUT・在庫数の入力待ちになった欄
    if (value !== null && (!Number.isInteger(value) || value < 0 || value > 99999)) { // 送らない・数は消さない
      state.pending.set(key, { date, productId: product, storeId, quantity: value, status: 'error', reason: '0以上の整数で入れてください', invalid: true });
      markCell(key); renderIndicator(); return;
    }
    const row = findRow(date, product); const saved = Number(row?.quantities?.[storeId]) || null;
    const was = state.pending.get(key);
    if ((value || null) === saved && !(was && was.status === 'saving') && !auto.sending.has(key)) { state.pending.delete(key); markCell(key); renderIndicator(); scheduleFlush(SAVE_DELAY_MS); return; } // 保存してある数に戻した（送っている途中の欄は、戻した数をもう一度送る）
    state.pending.set(key, { date, productId: product, storeId, quantity: value, status: 'dirty', t0: was && was.t0 ? was.t0 : performance.now() }); // t0: 打ち始め（✓ までの時間＝save:cell・メモリだけ）
    markCell(key); renderIndicator();
    scheduleFlush(SAVE_DELAY_MS);
  }
  function scheduleFlush(ms) { window.clearTimeout(auto.timer); auto.timer = window.setTimeout(flushNow, ms); }

  /** いま保存できていない欄を、1回にまとめて保存の列へ（通信で失敗した欄も一緒に）。中身はここで決める。
   *   送っている途中なら、新しい送信は作らない（欄は「保存中」のまま）。前の送信が終わったら afterSend が、たまった欄を1回で送る */
  function flushNow() {
    if (remain.redraw && !typing()) { remain.redraw = false; window.setTimeout(() => { if (!typing()) renderOrders(); else remain.redraw = true; }, 0); }
    window.clearTimeout(auto.timer); auto.timer = 0; window.clearTimeout(auto.retry); auto.retry = 0;
    const month = state.data?.month?.month; if (!month) return;
    if (!state.session) { renderIndicator(); return; } // ログインし直すまで送らない（入れた数は残し、ログインの後に戻して送る）
    if (auto.inflight) { renderIndicator(); return; } // 送っている途中: ためておく（終わったら1回で送る）
    flushCaps(month);
    const batch = [...state.pending.entries()].filter(([, c]) => c.status === 'dirty' || (c.status === 'error' && c.network));
    if (!batch.length) { renderIndicator(); return; }
    // 通信で失敗した1回ぶんを、そのまま送り直すときは、同じ操作番号（GAS は2回目を前の結果で返す＝二重にならない）
    const rids = new Set(batch.map(([, c]) => c.rid || '')); const reuse = rids.size === 1 && [...rids][0] && batch.every(([, c]) => c.status === 'error' && c.network && c.batchSize === batch.length);
    const rid = reuse ? [...rids][0] : requestId(); if (reuse) perfCount.resend++;
    const changes = batch.map(([key, c]) => { Object.assign(c, { status: 'saving', network: false, reason: '', rid, batchSize: batch.length }); markCell(key); return { key, date: c.date, productId: c.productId, storeId: c.storeId, quantity: c.quantity }; });
    enqueue({ month, changes, requestId: rid });
  }
  function enqueue(job) { job.changes.forEach((c) => sendingAdd(c.key, 1)); return queueJob(() => sendJob(job).finally(() => job.changes.forEach((c) => sendingAdd(c.key, -1)))); }
  /** 保存の列に1つ入れる（注文・在庫数とも）。終わったら afterSend */
  function queueJob(run) {
    auto.inflight++; renderIndicator();
    auto.queue = auto.queue.then(run).catch(() => {}).then(() => { auto.inflight--; renderIndicator(); if (!auto.inflight) afterSend(); });
    return auto.queue;
  }
  /** 列が空いたとき: 送っている間に入れた欄があれば、1回で送る（打っている途中＝0.7 秒の待ちの間なら、その合図で送る）。無ければ、要るときだけ残数を読み直す */
  function afterSend() {
    if (!state.session) return; // ログインの期限が切れた: ログインし直すまで送らない
    const all = [...state.pending.values(), ...state.capPending.values()];
    if (all.some((c) => c.status === 'dirty')) { if (!auto.timer) flushNow(); return; } // 通信で失敗した欄も、この1回に入る
    if (all.some((c) => c.status === 'error' && c.network) && !auto.retry) auto.retry = window.setTimeout(flushNow, RETRY_MS); // 送り直しは 5 秒後（送っている間に来た送り直しの合図の分）
    if (auto.needRemain) { auto.needRemain = false; scheduleSoftRefresh(); }
  }
  /** 断られた理由を、その欄で分かる言葉に */
  function reasonOf(error) {
    const m = String(error && error.message || '');
    if (/在庫数の入力待ち|締切が未設定|SOLD OUT|で締め切りました/.test(m)) return m.replace(/。$/, ''); // GAS の言葉のまま（日・時刻・商品が入っている）
    if (/締切後|締切を過ぎ|確定/.test(m)) return '締切を過ぎたので直せません（直すときは畜産BYへ）';
    const cap = /あと注文できる数は (\d+) ケース/.exec(m); if (cap) return `在庫を超えます。残りは ${cap[1]} ケースです`;
    if (/日付・商品・店舗/.test(m)) return 'この欄には入れられません（画面を読み込み直してください）';
    if (/0以上の整数/.test(m)) return '0以上の整数で入れてください';
    return m || '保存できませんでした';
  }
  async function sendJob(job) {
    const settle = (c, fn) => { const now = state.pending.get(c.key); if (now && now.status === 'saving' && now.rid === job.requestId && now.quantity === c.quantity) fn(now); };
    const live = (c) => { const now = state.pending.get(c.key); return now && now.status === 'saving' && now.rid === job.requestId ? now : null; };
    const resend = async (list) => { const rest = list.filter(live); if (!rest.length) return; const rid = requestId(); rest.forEach((c) => { const now = live(c); now.rid = rid; now.batchSize = rest.length; }); await sendJob({ month: job.month, changes: rest, requestId: rid }); };
    try {
      const res = await api('saveOrderBatch', { month: job.month, changes: job.changes.map((c) => ({ date: c.date, productId: c.productId, storeId: c.storeId, quantity: c.quantity })), requestId: job.requestId });
      auto.lastSavedAt = new Date();
      job.changes.forEach((c) => {
        const row = findRow(c.date, c.productId); // 画面の手元の値も、保存した数にする（あとの比べ・週の合計のため）
        if (row) { row.quantities = row.quantities || {}; if (c.quantity) row.quantities[c.storeId] = c.quantity; else delete row.quantities[c.storeId]; }
        settle(c, (now) => { if (now.t0) perfNote('save:cell', now.t0); state.pending.delete(c.key); flashSaved(c.key); });
      });
      if (res && res.remaining) applyRemaining(res.remaining); else auto.needRemain = true; // 0.2.6（直し2）: 保存の返事の残数を当てる（もう1往復しない）。再送で入っていなければ、列が空いてから読み直す
    } catch (error) {
      if (error.code === 'SESSION') { job.changes.forEach((c) => settle(c, (now) => { now.status = 'dirty'; })); saveDraft(); showLoginPanel(error.message, 'info'); return; }
      if (error.code === 'NETWORK' || error.code === 'BUSY') {
        perfCount[error.code === 'BUSY' ? 'busy' : 'network']++;
        job.changes.forEach((c) => settle(c, (now) => { Object.assign(now, { status: 'error', network: true, reason: '通信できませんでした（入力を続けると、自動でもう一度送ります）' }); markCell(c.key); }));
        window.clearTimeout(auto.retry); auto.retry = window.setTimeout(flushNow, RETRY_MS); return;
      }
      auto.needRemain = true; // 断られた（残数が変わっていたかもしれない）: 列が空いたら読み直す
      const fail = (c) => settle(c, (now) => { Object.assign(now, { status: 'error', network: false, reason: reasonOf(error) }); markCell(c.key); });
      if (job.changes.length > 1) {
        const cell = error.cell || null;
        // GAS が断った欄を返したとき（締切・在庫数の入力待ち・SOLD OUT・欄の誤り）: その欄だけ ⚠ にして、残りを1回で送り直す
        const bad = cell && cell.date ? job.changes.find((c) => c.date === String(cell.date) && String(c.productId) === String(cell.productId) && (!cell.storeId || String(c.storeId) === String(cell.storeId))) : null;
        if (bad) { fail(bad); await resend(job.changes.filter((c) => c !== bad)); return; }
        // 商品で断ったとき（在庫数を超える）: ほかの商品の欄を1回で送り、その商品の欄だけ1つずつ送り直して、どの欄かを分ける
        if (cell && cell.productId && !cell.date) {
          const same = job.changes.filter((c) => String(c.productId) === String(cell.productId));
          if (same.length < job.changes.length) await resend(job.changes.filter((c) => String(c.productId) !== String(cell.productId)));
          if (same.length === 1) { fail(same[0]); return; }
          for (const c of same) { const now = live(c); if (!now) continue; const rid = requestId(); now.rid = rid; now.batchSize = 1; await sendJob({ month: job.month, changes: [c], requestId: rid }); }
          return;
        }
        // どの欄か分からないとき: 1つずつ送り直して、どの欄かを分ける（ほかの欄は保存される）
        for (const c of job.changes) {
          const now = live(c); if (!now) continue;
          const rid = requestId(); now.rid = rid; now.batchSize = 1;
          await sendJob({ month: job.month, changes: [c], requestId: rid });
        }
        return;
      }
      job.changes.forEach(fail);
    }
  }
  /** 保存の列が空いて、だれも打っていないときだけ、画面の数（残数・SOLD OUT・合計）を読み直す（打っている途中に表を作り直さない）。
   *   0.2.6: 注文の保存の後は呼ばない（返事に残数が入っている）。在庫数の保存・再送・断られた後だけ */
  function scheduleSoftRefresh() { window.clearTimeout(auto.soft); auto.soft = window.setTimeout(() => { if (!auto.inflight) pollRemaining(); }, 800); }

  // ------------------------------------------------------------ 残数を新しくする（PO 2026-10-28「店舗側もリアルに見れる」）
  //   開いている間（ページが見えているときだけ）1分ごと・画面に戻ってきたとき・自分の保存の後に、軽い問い合わせ getRemaining で読む。
  //   打っている欄は作り直さない（原則5）: 打っていないときだけ表を描き直す（打っている間は、離れた後に）
  //   「更新」のボタン: 保存中の欄は終わってから、注文の数まで全部を読み直す（getWorkspace）。週のタブ・縦横の位置・探す欄の文字・⚠ の欄は残す
  const REMAIN_MS = Number(window.__REMAIN_MS) || 60000; // 試験の見本の画面だけ短くする
  const remain = { timer: 0, busy: false, refreshing: false, at: '', last: 0, changed: new Map(), redraw: false, appliedAt: '' }; // appliedAt: 当てた残数を数えた時刻（サーバー）
  const typing = () => Boolean(document.activeElement?.matches?.('[data-order-input],[data-cap-input]'));
  function startRemainPolling() { if (!remain.timer) remain.timer = window.setInterval(() => { if (document.visibilityState === 'visible') pollRemaining(); }, REMAIN_MS); }
  function stopRemainPolling() { window.clearInterval(remain.timer); remain.timer = 0; }
  function nowLabel() { return OB ? OB.jstLabel(Date.now()).split(' ')[1] : new Date().toTimeString().slice(0, 5); }
  function setRemainAt(label) { remain.at = label; const node = $('#remain-at b'); if (node) node.textContent = `${label} 時点`; }
  async function pollRemaining() {
    if (remain.busy || remain.refreshing || !state.session || !state.data?.month?.month || document.visibilityState !== 'visible') return;
    remain.busy = true; remain.last = Date.now(); $('#remain-at')?.classList.add('is-loading'); const t0 = performance.now();
    try { applyRemaining(await api('getRemaining', { month: state.data.month.month })); perfNote('remaining', t0); }
    catch (error) { if (error.code === 'SESSION') { stopRemainPolling(); showLoginPanel(error.message, 'info'); } } // ほかの失敗は、次の回に読む
    finally { remain.busy = false; $('#remain-at')?.classList.remove('is-loading'); }
  }
  function applyRemaining(r) {
    const data = state.data; if (!data || !r || r.month !== data.month?.month) return;
    if (r.computedAt && remain.appliedAt && String(r.computedAt) < remain.appliedAt) return; // 当てた数より前に数えた残数（遅れて届いた問い合わせ）は当てない
    if (r.computedAt) remain.appliedAt = String(r.computedAt);
    let changed = false;
    Object.keys(r.products || {}).forEach((pid) => {
      const x = r.products[pid];
      const missing = x.cap !== undefined ? x.cap == null : Boolean(x.stockMissing); // 在庫数が未入力（店は注文できない）
      (data.weeks || []).forEach((w) => (w.rows || []).forEach((row) => {
        if (String(row.productId) !== pid || row.inMonth === false) return;
        const so = Boolean(x.soldOutFrom && row.date >= x.soldOutFrom);
        if (row.remaining !== x.remaining || Boolean(row.soldOut) !== so || Boolean(row.stockMissing) !== missing) { if (row.remaining !== x.remaining) remain.changed.set(pid, Date.now() + 8000); row.remaining = x.remaining; row.soldOut = so; row.stockMissing = missing; changed = true; }
      }));
      if (x.cap !== undefined) { data.caps = data.caps || {}; const before = data.caps[pid] == null ? null : Number(data.caps[pid]); if (before !== x.cap) { if (x.cap == null) delete data.caps[pid]; else data.caps[pid] = x.cap; changed = true; } }
      if (x.total !== undefined && data.allTotals) { if ((Number(data.allTotals[pid]) || 0) !== x.total) { data.allTotals[pid] = x.total; changed = true; } }
    });
    if (r.capsInfo) { if (JSON.stringify(r.capsInfo) !== JSON.stringify(data.capsInfo || {})) changed = true; data.capsInfo = r.capsInfo; }
    if (r.agg) { // 集約発注の BY の確定（ほかの人が押した分も、1分ごとに見える）
      (data.weeks || []).forEach((w) => (w.rows || []).forEach((row) => {
        if (!row.agg) return; const now = r.agg[row.date + '|' + row.productId] || { confirmed: false };
        if (Boolean(row.agg.confirmed) !== Boolean(now.confirmed) || (now.at && row.agg.at !== now.at)) { row.agg = now; changed = true; }
      }));
    }
    setRemainAt(r.computedLabel ? r.computedLabel.split(' ')[1] : nowLabel());
    if (changed) { renderLeadWarning(data); if (typing()) remain.redraw = true; else renderOrders(); } // 打っている間は表を作り直さない（上の知らせは入力の欄を持たないので、すぐ直す）
  }
  /** 「更新」: 注文の数まで全部を読み直す。保存中の欄は終わってから。⚠（保存できない欄）は、入れた数のまま残る */
  function refreshAll() {
    runOnOverlay({ button: $('#refresh-button'), text: '新しい数を読み込んでいます…', settle: true, failed: '新しい数を読み込めませんでした', closeLabel: '閉じる（いまの表のまま）', perf: 'refresh',
      run: async () => { remain.refreshing = true; try { await refreshWorkspace(state.data?.month?.month, { overlay: true }); } finally { remain.refreshing = false; } },
      done: () => { const at = nowLabel(); setRemainAt(at); toast(`いまの数に更新しました（${at} 時点）。`); } });
  }
  const savesBusy = () => Boolean(auto.inflight) || [...state.pending.values(), ...state.capPending.values()].some((c) => c.status !== 'error');
  /** 保存の列が終わるのを待つ（Excel・印刷・月の切り替えの前）。返す値: 保存できていない欄の数 */
  async function settleSaves() {
    flushNow();
    for (let i = 0; i < 20 && savesBusy(); i++) { await auto.queue; if ([...state.pending.values(), ...state.capPending.values()].some((c) => c.status === 'dirty')) flushNow(); }
    return pendingCount();
  }
  /** 上を、幕を出して待つ（0.2.16）。終わったら、幕の字を次にすること（next）へ替える */
  async function settleOnVeil(next) { showProgress(savesBusy() ? '入れた数を保存しています…' : next); const n = await settleSaves(); showProgress(next); return n; }

  // ---- 在庫数の自動保存（注文と同じ型＝原則5: 0.7秒・離れたらすぐ・保存の列で1つずつ・欄に 保存中／✓／⚠）
  //   後に直した方が残る（last-write-wins）。保存の後、だれも打っていないときに読み直す（相手の直しが見える）
  function capCellClass(pid) { const c = state.capPending.get(pid); if (c) return c.status === 'error' ? 'is-error' : 'is-saving'; return auto.capSaved.has(pid) ? 'is-saved' : ''; }
  function capStateMarkup(pid) {
    const c = state.capPending.get(pid);
    if (c && c.status === 'error') return `<span class="cell-state">⚠</span><span class="cell-reason">${esc(c.reason || '保存できませんでした')}</span>`;
    if (c) return '<span class="cell-state">保存中</span>';
    return auto.capSaved.has(pid) ? '<span class="cell-state">✓</span>' : '';
  }
  function markCapCell(pid) {
    refreshStockFigures(pid); // 打った数で「残り」もすぐ変わる（保存を待たない）
    const input = document.querySelector(`[data-cap-input][data-product="${CSS.escape(pid)}"]`); if (!input) return;
    const td = input.closest('td'); td.classList.remove('is-saving', 'is-saved', 'is-error'); const cls = capCellClass(pid); if (cls) td.classList.add(cls);
    td.querySelectorAll('.cell-state,.cell-reason').forEach((n) => n.remove()); td.insertAdjacentHTML('beforeend', capStateMarkup(pid));
  }
  function onCapType(event) {
    const input = event.currentTarget; const pid = String(input.dataset.product);
    if (input.validity && input.validity.badInput) { const saved = state.data?.caps?.[pid]; state.capPending.set(pid, { productId: pid, quantity: saved == null || saved === '' ? null : Number(saved), status: 'error', reason: BAD_NUMBER, invalid: true }); markCapCell(pid); renderIndicator(); return; } // 0.2.13（F-1）: 数でない字は送らない（空欄＝在庫数の未入力にしない）
    const value = input.value === '' ? null : Number(input.value);
    if (value !== null &&(!Number.isInteger(value) || value < 0 || value > 999999)) { state.capPending.set(pid, { productId: pid, quantity: value, status: 'error', reason: '0以上の整数で入れてください（空欄は未入力＝店は注文できません）', invalid: true }); markCapCell(pid); renderIndicator(); return; }
    const saved = state.data?.caps?.[pid]; const was = state.capPending.get(pid);
    if ((value == null ? null : value) === (saved == null ? null : Number(saved)) && !(was && was.status === 'saving') && !auto.sending.has('cap:' + pid)) { state.capPending.delete(pid); markCapCell(pid); renderIndicator(); return; }
    state.capPending.set(pid, { productId: pid, quantity: value, status: 'dirty', t0: was && was.t0 ? was.t0 : performance.now() }); markCapCell(pid); renderIndicator(); scheduleFlush(SAVE_DELAY_MS);
  }
  function flushCaps(month) {
    [...state.capPending.entries()].filter(([, c]) => c.status === 'dirty' || (c.status === 'error' && c.network)).forEach(([pid, c]) => {
      const rid = c.network && c.rid ? c.rid : requestId(); Object.assign(c, { status: 'saving', network: false, reason: '', rid }); markCapCell(pid);
      const job = { month, productId: pid, quantity: c.quantity, requestId: rid };
      sendingAdd('cap:' + pid, 1); queueJob(() => sendCapJob(job).finally(() => sendingAdd('cap:' + pid, -1)));
    });
  }
  async function sendCapJob(job) {
    const now = () => { const c = state.capPending.get(job.productId); return c && c.status === 'saving' && c.rid === job.requestId && c.quantity === job.quantity ? c : null; };
    try {
      await api('setProductCap', { month: job.month, productId: job.productId, cap: job.quantity, requestId: job.requestId });
      auto.lastSavedAt = new Date(); auto.needRemain = true; // 在庫数の返事には残数が無い: 列が空いたら読み直す（相手の直しも見える）
      if (state.data) { state.data.caps = state.data.caps || {}; if (job.quantity == null) delete state.data.caps[job.productId]; else state.data.caps[job.productId] = job.quantity; }
      if (now()) { if (now().t0) perfNote('save:cap', now().t0); state.capPending.delete(job.productId); window.clearTimeout(auto.capSaved.get(job.productId)); auto.capSaved.set(job.productId, window.setTimeout(() => { auto.capSaved.delete(job.productId); markCapCell(job.productId); }, 4000)); markCapCell(job.productId); }
    } catch (error) {
      const c = now(); if (!c) return;
      if (error.code === 'SESSION') { c.status = 'dirty'; showLoginPanel(error.message, 'info'); return; }
      if (error.code === 'NETWORK' || error.code === 'BUSY') { perfCount[error.code === 'BUSY' ? 'busy' : 'network']++; Object.assign(c, { status: 'error', network: true, reason: '通信できませんでした（入力を続けると、自動でもう一度送ります）' }); markCapCell(job.productId); window.clearTimeout(auto.retry); auto.retry = window.setTimeout(flushNow, RETRY_MS); return; }
      Object.assign(c, { status: 'error', network: false, reason: error.message || '保存できませんでした' }); markCapCell(job.productId);
    }
  }

  // ------------------------------------------------------------ 印刷の上の1行（印刷した日時・だれが。確定は行ごとの印）
  function fillPrintHead() {
    const node = $('#print-head'); const data = state.data; if (!node || !data) return;
    const config = data.month || {}; const who = data.principal || {};
    node.textContent = `テンチャク【畜産】 発注書　${config.label || ''}　印刷: ${OB ? OB.stamp(new Date()) : new Date().toLocaleString('ja-JP')}　${who.shortLabel || who.label || ''}（${who.roleLabel || ''}）　確定は行ごと（集約発注は BY の確定）${pendingCount() ? '　（保存できていない欄は、印刷に入っていません）' : ''}`;
  }

  // ------------------------------------------------------------ Excel でダウンロード（倉庫と BY・押せる人は GAS も確かめる）
  //   中身は GAS が返す保存済みの値だけ。GAS が「だれが・いつ・どの月」を記録できたときだけ作る（記録に失敗したら作らない）。
  function exportExcel() {
    if (!OB) { toast('Excel を作る部品を読み込めませんでした。画面を読み込み直してください。', true); return; }
    runOnOverlay({ button: $('#excel-button'), text: '注文を集めています…', settle: 'ダウンロードしてください', failed: 'Excel を作れませんでした', perf: 'excel',
      run: async (rid) => {
        const data = await api('exportOrders', { month: state.data?.month?.month || '', requestId: rid });
        showProgress('ファイルを作っています…'); await new Promise((r) => window.setTimeout(r, 30)); // 文字を先に出す
        const p = data.principal || {};
        const book = OB.build(data, { exportedAt: new Date(data.exportedAt), who: `${p.label || p.email || ''}（${p.roleLabel || p.role || ''}）` });
        const url = URL.createObjectURL(new Blob([book.bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
        const a = document.createElement('a'); a.href = url; a.download = book.fileName; document.body.append(a); a.click(); a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60000);
        return book;
      },
      done: (book) => toast(`「${book.fileName}」をダウンロードしました（週ごと ${book.sheetNames.length - 1} 枚＋月間合計）。`) });
  }

  // ------------------------------------------------------------ BY の画面
  /**
   * 集約発注の「確定する」「確定を取り消す」（BY だけ・GAS も役割を確かめる）。商品×着く日ごと（PO 決定 2026-10-29）。
   *   先に保存の列を空にしてから送る（振り分けた数を保存してから確定）。同じ操作番号で1回だけ（押し直し・再送で二重にならない）。
   *   取り消しは確かめの画面を出す（倉庫の画面の「BY 確定」が消えるため）
   */
  function setAggConfirm(button, key, confirm) {
    if (!button || button.disabled || veilUp() || !state.data) return;
    const month = state.data.month.month; const [date, productId] = String(key).split('|'); const product = productOf(productId) || {};
    if (!confirm && !window.confirm(`${md(date)} 着「${product.name || ''}」の確定を取り消します。倉庫の画面は「BY の確定待ち」に戻ります。よろしいですか？`)) return;
    runOnOverlay({ button, text: confirm ? '確定しています…' : '確定を取り消しています…', settle: confirm ? '確定してください' : '取り消してください', failed: confirm ? '確定できませんでした' : '取り消せませんでした', unsure: confirm ? '確定できたか分かりません' : '取り消せたか分かりません', perf: confirm ? 'aggConfirm' : 'aggUndo',
      run: async (rid) => {
        const res = await api('confirmAggregate', { month, date, productId, confirm, requestId: rid });
        const row = findRow(date, productId); if (row) row.agg = res.confirmed ? { confirmed: true, at: res.at || '', who: '畜産BY' } : { confirmed: false };
        renderLeadWarning(state.data); renderOrders(); return res;
      },
      done: (res) => toast(res?.message || (confirm ? '確定しました。' : '確定を取り消しました。')) });
  }

  /** 「前の月の商品をこの月にも入れる」（BY・1回押すだけ）。すでに入っている商品はそのまま・在庫数は写さない（GAS が決める） */
  function copyPreviousMonth(button, after) {
    const month = state.data?.month?.month; if (!month) return;
    runOnOverlay({ button, text: '前の月の商品を入れています…', failed: '前の月の商品を入れられませんでした', unsure: '入れられたか分かりません',
      run: async (rid) => { const res = await api('copyMonthProducts', { month, requestId: rid }); await useWorkspace(res, month); return res; },
      done: (res) => { if (after) after(); toast(res?.message || '入れました。'); } });
  }
  /** 「この月に追加」「この月から外す」（BY・商品マスターの窓） */
  function setMonthProduct(button, product, included) {
    const month = state.data?.month?.month;
    runOnOverlay({ button, text: included ? 'この月に入れています…' : 'この月から外しています…', failed: included ? 'この月に入れられませんでした' : 'この月から外せませんでした', unsure: included ? '入れられたか分かりません' : '外せたか分かりません',
      run: async (rid) => { const res = await api('setMonthProduct', { month, productId: product.id, included, requestId: rid }); await useWorkspace(res, month); return res; },
      done: (res) => { openProductManager(); toast(res?.message || '直しました。'); } });
  }

  function openProductManager() {
    const root = $('#modal-root');
    sheetFiles = []; // 登録用紙の積み上げは、商品マスターを開き直すたびに空にする
    root.innerHTML = `<div class="modal-backdrop"><section class="modal-card product-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><h2 id="modal-title">商品マスター・${esc(state.data?.month?.label || '対象月')}の商品</h2><button type="button" class="modal-close" aria-label="閉じる">×</button></div><div class="product-manager"><div class="product-manager-actions"><input class="product-manager-search" type="search" placeholder="商品名・読み・メーカー・JAN（ひらがな・ローマ字でも）" aria-label="商品マスターを探す"><button type="button" class="button button-primary product-add">商品を追加</button><button type="button" class="button button-secondary product-copy-month">前の月の商品をこの月にも入れる</button></div><div class="product-sheet-actions"><span>まとめて登録するとき <a class="help-icon" href="guide.html#upload" title="登録用紙の使い方" aria-label="登録用紙の使い方を開く">?</a></span><a class="button button-secondary product-template-link" href="product-template.xlsx?v=${APP_VERSION}" download="商品マスターの登録用紙.xlsx">登録用紙をダウンロード</a><button type="button" class="button button-secondary product-upload">登録用紙をアップロード</button><input class="product-upload-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple hidden></div><div class="product-manager-list"></div></div></section></div>`;
    const close = () => root.replaceChildren();
    root.querySelector('.modal-close').addEventListener('click', close);
    root.querySelector('.modal-backdrop').addEventListener('click', (e) => { if (e.target.classList.contains('modal-backdrop')) close(); });
    bindSheetUpload(root);
    const search = root.querySelector('.product-manager-search'); const list = root.querySelector('.product-manager-list');
    const all = masterProducts();
    const gaps = productGaps();
    if (gaps.noLead.length) { const note = document.createElement('p'); note.className = 'lead-missing'; note.textContent = `締切が未設定の商品 ${gaps.noLead.length} 件（店で注文できません）。「締切が未設定」の印の商品を押して、「締切（何日前）」を入れてください。`; root.querySelector('.product-manager').insertBefore(note, list); }
    if (gaps.unfilled.length) { const note = document.createElement('p'); note.className = 'fill-missing'; note.textContent = `埋めていない項目がある商品 ${gaps.unfilled.length} 件（注文はできます）。「空:」の印の商品を押して、あとで埋めてください。`; root.querySelector('.product-manager').insertBefore(note, list); }
    const keys = new Map(all.map((p) => [String(p.id), productKey(p)]));
    const draw = () => {
      const terms = search.value.trim() ? makeTerms(search.value) : null;
      const products = all.filter((p) => !terms || hitKey(keys.get(String(p.id)), terms));
      const included = new Set((state.data?.monthProductIds || []).map(String));
      list.replaceChildren();
      products.slice(0, 150).forEach((product) => {
        const row = document.createElement('div'); row.className = 'product-manager-row';
        const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'product-manager-item';
        const name = document.createElement('strong'); name.textContent = product.name || '';
        const meta = document.createElement('small'); meta.textContent = [product.manufacturer, product.specification, product.jan].filter(Boolean).join('　');
        if (OB && OB.isAggregate(product)) { const badge = document.createElement('span'); badge.className = 'agg-badge'; badge.textContent = '集約'; edit.append(badge); row.classList.add('is-aggregate'); }
        edit.append(name, meta);
        if (OB && OB.leadDaysOf(product.leadDays) === null) { const mark = document.createElement('span'); mark.className = 'nolead-mark'; mark.textContent = '締切が未設定'; edit.append(mark); }
        const gap = PS ? PS.missingFields(product) : [];
        if (gap.length) { const mark = document.createElement('span'); mark.className = 'fill-mark'; mark.textContent = '空: ' + PS.missingLabel(gap); edit.append(mark); }
        edit.addEventListener('click', () => openProductEditor(product));
        const isIn = included.has(String(product.id));
        const toggle = makeButton(isIn ? 'この月から外す' : 'この月に追加', () => setMonthProduct(toggle, product, !isIn), `button ${isIn ? 'button-secondary' : 'button-primary'} product-month-toggle`);
        row.append(edit, toggle); list.append(row);
      });
      if (!products.length) { const empty = document.createElement('p'); empty.className = all.length ? 'guide-footnote' : 'product-manager-empty'; empty.textContent = PS ? PS.managerEmptyText(all.length, Boolean(terms)) : (all.length ? '当たる商品はありません。' : 'まだ商品がありません。'); list.append(empty); }
    };
    root.querySelector('.product-add').addEventListener('click', () => openProductEditor());
    root.querySelector('.product-copy-month')?.addEventListener('click', (event) => copyPreviousMonth(event.currentTarget, openProductManager));
    let timer = 0; search.addEventListener('input', () => { window.clearTimeout(timer); timer = window.setTimeout(draw, 150); }); draw();
  }

  // ------------------------------------------------------------ 登録用紙（まとめて登録・BY だけ）
  //   画面は、読んで確かめの表を出すだけ。登録してよいか・どの商品を直すか・番号は、GAS が同じ決まりで決め直す。
  let sheetFiles = []; // 積み上げた用紙 [{ name, size, items, fileErrors }]。同じ名前の用紙は、新しく選んだ方に入れ替える
  const SHEET_STATUS = { new: '新規', update: '更新', same: '変わらない', error: 'エラー' };
  function masterProducts() { return state.data?.productMaster || state.data?.products || []; }

  function bindSheetUpload(root) {
    const input = root.querySelector('.product-upload-input'); const button = root.querySelector('.product-upload');
    if (!input || !button) return;
    button.addEventListener('click', () => input.click());
    input.addEventListener('change', () => { const files = Array.from(input.files || []); input.value = ''; if (files.length) addSheetFiles(files); });
  }

  async function addSheetFiles(files) {
    if (!PS) { toast('登録用紙を読む部品を読み込めませんでした。画面を読み込み直してください。', true); return; }
    const notes = [];
    showProgress('登録用紙を読んでいます…');
    try {
      for (const file of files) {
        const entry = { name: file.name, size: file.size, items: [], fileErrors: [] };
        if (!/\.xlsx$/i.test(file.name)) entry.fileErrors.push('「' + file.name + '」は .xlsx の用紙ではありません。ダウンロードした登録用紙（.xlsx）を選んでください。');
        else {
          try {
            const parsed = PS.parseSheet(await PS.readXlsx(await file.arrayBuffer()));
            entry.items = parsed.items; entry.fileErrors = parsed.fileErrors; entry.fileNotes = parsed.fileNotes || [];
            if (!parsed.items.length && !parsed.fileErrors.length) entry.fileErrors.push('「入力」のシートに、商品の行がありません（見出しの下の2行目から書きます）。');
          } catch (error) { entry.fileErrors.push(error.userMessage || '用紙を読めませんでした。ダウンロードした登録用紙に書いて、もう一度選んでください。'); }
        }
        const at = sheetFiles.findIndex((f) => f.name === file.name);
        if (at >= 0) { sheetFiles[at] = entry; notes.push('「' + file.name + '」は、新しく選んだ方に入れ替えました。'); } else sheetFiles.push(entry);
      }
    } finally { hideProgress(); }
    renderSheetView(notes);
  }

  function sheetValue(key, value) {
    if (key === 'aliases') return Array.isArray(value) && value.length ? value.join('、') : '（空）';
    if (key === 'orderType') return PS.ORDER_TYPE_LABEL[PS.orderTypeKey(value) || 'normal'] || String(value); // 空は通常発注
    if (value === '' || value == null) return '（空）';
    if (key === 'marginRate') { const n = Number(value); return `${value}（${Math.round((Math.abs(n) <= 1 ? n * 100 : n) * 10) / 10}%）`; }
    if (typeof value === 'number' && key !== 'jan') return value.toLocaleString('ja-JP', { maximumFractionDigits: 4 });
    return String(value);
  }

  function sheetLineRow(line) {
    const it = line.record || line.item || {};
    const meta = [it.manufacturer, it.specification, it.jan ? `JAN ${it.jan}` : ''].filter(Boolean).join('　');
    let detail = '—';
    if (line.status === 'error') detail = `<ul class="sheet-reasons">${line.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
    else if (line.status === 'update') detail = `<ul class="sheet-changes">${line.changes.map((ch) => `<li><b>${esc(ch.label)}</b> ${esc(sheetValue(ch.key, ch.before))} → <strong>${esc(sheetValue(ch.key, ch.after))}</strong>${ch.computed ? '<small>（計算）</small>' : ''}</li>`).join('')}</ul>`;
    else if (line.status === 'new') {
      const parts = ['packSize', 'costNet', 'costGross', 'priceNet', 'priceGross', 'marginRate', 'aliases', 'leadDays', 'orderType'].filter((k) => (k === 'aliases' ? (it.aliases || []).length : it[k] !== '' && it[k] != null))
        .map((k) => `<li><b>${esc(PS.LABEL[k])}</b> ${esc(sheetValue(k, it[k]))}${line.computed.includes(k) ? '<small>（計算）</small>' : ''}</li>`);
      detail = parts.length ? `<ul class="sheet-changes">${parts.join('')}</ul>` : '商品名だけ';
    }
    const gap = line.missing && line.missing.length ? `<p class="sheet-missing">空の項目あり（${esc(PS.missingLabel(line.missing))}）。登録はできます。あとで埋めてください</p>` : '';
    const notes = (line.notes || []).map((n) => `<p class="sheet-missing">${esc(n)}</p>`).join(''); // 黄色の注意（発注区分が空→通常発注 など）
    const agg = PS.orderTypeKey(it.orderType) === 'aggregate';
    return `<tr class="sheet-line is-${line.status}${gap || notes ? ' has-missing' : ''}"><td class="sheet-at">${esc(line.at)}</td><td><span class="sheet-badge is-${line.status}">${SHEET_STATUS[line.status]}</span></td><td class="sheet-product">${agg ? '<span class="agg-badge">集約</span>' : ''}<strong>${esc(it.name || '（商品名なし）')}</strong>${meta ? `<small>${esc(meta)}</small>` : ''}</td><td class="sheet-detail">${detail}${gap}${notes}</td></tr>`;
  }

  function renderSheetView(notes = []) {
    const root = $('#modal-root');
    const result = PS.plan(sheetFiles, masterProducts());
    const c = result.counts; const month = state.data?.month?.month || ''; const monthLabel = state.data?.month?.label || month;
    let rid = requestId(); // この表の操作番号。何回押しても、登録は1回（表を作り直したら、新しい番号）
    const order = { error: 0, new: 1, update: 2 };
    const main = result.lines.filter((l) => l.status !== 'same').sort((a, b) => order[a.status] - order[b.status]);
    const same = result.lines.filter((l) => l.status === 'same');
    const head = '<thead><tr><th>行</th><th>状態</th><th>商品</th><th>変わる所・理由</th></tr></thead>';
    const blocked = result.fileErrors.length || c.error;
    const message = blocked ? 'エラーがあるので、登録できません。用紙を直して「もう一度アップロード」してください（同じ名前の用紙は、新しい方に入れ替わります）。'
      : (!result.canSave ? '変わる行がありません（どの行も、商品マスターと同じです）。' : '内容を確かめて「登録する」を押してください。すでにある商品の行で空の欄は、いまの値のままです。' + (result.incomplete ? `空の項目がある行が ${result.incomplete} 行あります（黄色の注意）。登録はできます。あとで埋めてください。` : ''));
    const files = sheetFiles.map((f, i) => `<li><span><strong>${esc(f.name)}</strong><small>${f.items.length} 行</small></span><button type="button" class="button button-quiet sheet-file-remove" data-file-index="${i}">外す</button></li>`).join('');
    root.innerHTML = `<div class="modal-backdrop"><section class="modal-card upload-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><h2 id="modal-title">登録用紙の確かめ</h2><button type="button" class="modal-close" aria-label="閉じる">×</button></div><div class="sheet-view">
      <div class="sheet-files"><ul>${files}</ul><button type="button" class="button button-secondary product-upload">もう一度アップロード</button><input class="product-upload-input" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" multiple hidden></div>
      ${notes.map((n) => `<p class="form-note">${esc(n)}</p>`).join('')}
      ${(result.fileNotes || []).map((n) => `<p class="form-note sheet-file-note">${esc(n)}</p>`).join('')}
      ${result.fileErrors.length ? `<div class="sheet-file-errors" role="alert"><strong>用紙を確かめてください</strong><ul>${result.fileErrors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      <div class="sheet-counts">${['new', 'update', 'same', 'error'].map((k) => `<div class="sheet-count is-${k}"><span>${SHEET_STATUS[k]}</span><b>${c[k]}</b></div>`).join('')}</div>
      <p class="sheet-message ${blocked ? 'is-error' : ''}">${esc(message)}</p>
      ${main.length ? `<div class="sheet-table-wrap"><table class="sheet-table">${head}<tbody>${main.map(sheetLineRow).join('')}</tbody></table></div>` : ''}
      ${same.length ? `<details class="sheet-same"><summary>変わらない ${same.length} 行を見る</summary><div class="sheet-table-wrap"><table class="sheet-table">${head}<tbody>${same.map(sheetLineRow).join('')}</tbody></table></div></details>` : ''}
      ${c.new && month && !blocked ? `<label class="check-line sheet-add-month"><input type="checkbox" checked> 新しい商品 ${c.new} 件を、${esc(monthLabel)}の注文書にも入れる</label>` : ''}
      <div class="sheet-actions"><button type="button" class="button button-secondary sheet-back">商品マスターへ戻る</button><button type="button" class="button button-primary sheet-save" ${result.canSave ? '' : 'disabled'}>登録する（新規 ${c.new}・更新 ${c.update}）</button></div>
    </div></section></div>`;
    root.querySelector('.modal-close').addEventListener('click', () => { sheetFiles = []; root.replaceChildren(); });
    root.querySelector('.modal-backdrop').addEventListener('click', (e) => { if (e.target.classList.contains('modal-backdrop')) { sheetFiles = []; root.replaceChildren(); } });
    root.querySelector('.sheet-back').addEventListener('click', () => openProductManager());
    root.querySelectorAll('.sheet-file-remove').forEach((b) => b.addEventListener('click', () => { sheetFiles.splice(Number(b.dataset.fileIndex), 1); if (sheetFiles.length) renderSheetView(); else openProductManager(); }));
    bindSheetUpload(root);
    const addBox = root.querySelector('.sheet-add-month input');
    addBox?.addEventListener('change', () => { rid = requestId(); });
    const save = root.querySelector('.sheet-save');
    save.addEventListener('click', () => {
      if (!result.canSave) return;
      const body = { month, addToMonth: Boolean(addBox && addBox.checked), rows: PS.payload(result), requestId: rid };
      if (JSON.stringify(body).length > 190000) { toast('用紙が大きすぎて、1回で送れません。行を2つの用紙に分けて、1つずつ登録してください。', true); return; }
      runOnOverlay({ button: save, rid, text: '登録用紙の商品を登録しています…', failed: '登録できませんでした', unsure: '登録できたか分かりません', lost: '登録用紙は、まだ登録できていません。ログインしてから、もう一度選んでください。',
        run: async () => { const res = await api('saveProductsBatch', body); await useWorkspace(res, month || undefined); return res; }, // 押し直しても、同じ操作番号（この表の rid）なので登録は1回
        done: (res) => { sheetFiles = []; openProductManager(); toast(res?.message || '登録しました。'); } });
    });
  }

  function openAuditLog(button) { runOnOverlay({ button, text: '操作履歴を読み込んでいます…', failed: '操作履歴を読めませんでした', run: () => api('getAuditLog', { limit: 30 }), done: drawAuditLog }); }
  function drawAuditLog(result) {
    const root = $('#modal-root');
    root.innerHTML = '<div class="modal-backdrop"><section class="modal-card audit-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><h2 id="modal-title">操作履歴</h2><button type="button" class="modal-close" aria-label="閉じる">×</button></div><div class="audit-list" aria-live="polite"></div></section></div>';
    const close = () => root.replaceChildren();
    root.querySelector('.modal-close').addEventListener('click', close);
    root.querySelector('.modal-backdrop').addEventListener('click', (event) => { if (event.target.classList.contains('modal-backdrop')) close(); });
    const list = root.querySelector('.audit-list'); const entries = result.entries || [];
    const actionNames = { startSession: 'ログイン', getWorkspace: '発注一覧を表示', getGuide: '利用ガイドを表示', saveOrderBatch: '注文を保存（自動）', setProductCap: '在庫数を保存', saveProduct: '商品を保存', saveProductsBatch: '登録用紙で商品を登録', exportOrders: 'Excel でダウンロード', setMonthProduct: 'この月の商品を変更', copyMonthProducts: '前の月の商品を写す', confirmAggregate: '集約発注を確定', unconfirmAggregate: '集約発注の確定を取り消し', saveMonthConfig: '月度設定を保存（0.2.4 まで）', confirmMonth: '締切後に確定（0.2.4 まで）', endSession: 'ログアウト', getAuditLog: '操作履歴を表示', unknown: '一覧に無い操作' };
    const roleNames = { BY: '畜産BY', STORE: '店舗', WAREHOUSE: '倉庫', SYSTEM: '自動処理' };
    list.innerHTML = entries.length ? entries.map((entry) => {
      const time = entry.at ? new Date(entry.at).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' }) : '';
      const denied = String(entry.result || '').indexOf('DENY') === 0;
      return `<article class="audit-item"><div class="audit-line"><strong>${esc(actionNames[entry.action] || entry.action || '操作')}</strong><time>${esc(time)}</time><span class="audit-result ${denied ? 'is-denied' : ''}">${esc(denied ? '断った' : (entry.result === 'ALLOW' ? '完了' : entry.result || '記録'))}</span></div><p>${esc(entry.email || '')}　·　${esc(roleNames[entry.role] || entry.role || '')}　·　${esc(entry.target || '—')}</p><details><summary>変更の前と後・結果</summary><div class="audit-diff"><div><b>変更前</b><code>${esc(entry.beforeJson || '記録なし')}</code></div><div><b>変更後・結果</b><code>${esc(entry.afterJson || '記録なし')}</code></div></div></details></article>`;
    }).join('') : '<p class="guide-footnote">操作履歴はまだありません。</p>';
  }

  // 入れる欄（確かめて送る欄）。税込（総額）・値入率は入れる欄ではない（0.2.8〜 PO 2026-11-02: 本体から自動・入れられない・送らない・GAS も計算し直す）
  const EDITOR_KEYS = ['manufacturer', 'name', 'specification', 'jan', 'packSize', 'costNet', 'priceNet', 'leadDays', 'orderType'];
  const AUTO_FIELDS = [['costGross', '原価（税込・総額）', '原価（本体）を入れると出ます'], ['priceGross', '売価（税込・総額）', '売価（本体）を入れると出ます'], ['marginRate', '値入率', '原価と売価（本体）を入れると出ます']];
  function openProductEditor(existing = {}) {
    const aliases = Array.isArray(existing.aliases) ? existing.aliases.join('、') : '';
    const v = (x) => esc(x === undefined || x === null ? '' : x);
    const isNew = !existing.id;
    const must = '<span class="must-tag">※必須</span>';
    const note = (key) => `<small class="field-note" data-note-for="${key}" aria-live="polite"></small>`;
    const field = (label, key, attrs, tag = '') => `<label><span class="field-label">${label}${tag}</span><input name="${key}" ${attrs} value="${v(existing[key])}"></label>${note(key)}`;
    // 自動の欄: 入れられない（readonly）・Tab で止まらない（tabindex -1）・灰色の地と「自動」の印。値は bindAutoCalc が本体から入れる（開いたときの保存の値は使わない）
    const auto = ([key, label, hint]) => `<label><span class="field-label">${label}<span class="auto-tag">自動</span></span><input name="${key}" class="auto-field" type="text" readonly tabindex="-1" aria-readonly="true" placeholder="${hint}" value=""></label><small class="field-note auto-note" data-auto-note="${key}" aria-live="polite"></small>`;
    const autoOf = (key) => auto(AUTO_FIELDS.find((x) => x[0] === key));
    const fields = `<input name="productId" type="hidden" value="${v(existing.id)}">`
      + `<p class="form-note editor-rule">「※必須」の2つ（商品名・締切（何日前））は、空では保存できません。ほかの欄も書いてください（空でも保存はできます。黄色の印の欄は、あとで埋めてください）。</p>`
      + field('メーカー', 'manufacturer', 'maxlength="120"')
      + field('商品名', 'name', 'maxlength="120" autocomplete="off"', must)
      + (isNew ? '<div class="similar-products" aria-live="polite" hidden></div>' : '')
      + field('規格', 'specification', 'maxlength="120"')
      + field('JAN（数字だけ 8〜13けた）', 'jan', 'inputmode="numeric" maxlength="32" autocomplete="off"')
      + field('入数（1以上の整数）', 'packSize', 'type="number" min="1" step="1"')
      + `<label>検索用の読み・別名<input name="aliases" placeholder="例：ぶたばら、豚三枚肉" value="${esc(aliases)}"></label>`
      + `<div class="form-grid"><div>${field('原価（本体）', 'costNet', 'type="number" min="0" step="0.01"')}</div><div>${autoOf('costGross')}</div><div>${field('売価（本体）', 'priceNet', 'type="number" min="0" step="0.01"')}</div><div>${autoOf('priceGross')}</div><div>${autoOf('marginRate')}</div></div>`
      + field('締切（何日前）', 'leadDays', 'type="number" min="0" max="30" step="1" inputmode="numeric" placeholder="例 2"', must)
      + `<p class="form-note">着く日の何日前の 12:00 で、店の注文を締め切るか（0〜30）。例 2 なら、11/1 着は 10/30 12:00 まで店が直せます。</p>`
      + `<label><span class="field-label">発注区分${must}</span><select name="orderType"><option value="normal"${OB && OB.isAggregate(existing) ? '' : ' selected'}>通常発注</option><option value="aggregate"${OB && OB.isAggregate(existing) ? ' selected' : ''}>集約発注</option></select></label>${note('orderType')}`
      + `<p class="form-note">集約発注＝BY が集めて振り分ける商品。締切の後、BY が「確定する」を押すまで確定しません（画面では薄い紫の地と「集約」の印）。</p><p class="form-note calc-note">灰色の「自動」の欄（税込・総額と値入率）は、本体から自動で計算します（税込＝本体×1.08 の端数切り捨て・値入率＝（売価−原価）÷売価）。手では入れられません。保存のときも、本体から計算し直します。</p>`;
    let first = null; // 新しい商品で、いちばん初めに送った { key, product, rid }。返事が届かないまま「保存」を押し直しても、商品を2つ作らない（0.2.16）
    showModal(isNew ? '商品を追加' : '商品を直す', fields, (form, button, close) => {
      const bad = checkEditor(form, true);
      if (bad) { bad.focus(); toast('赤い字の欄を直してください（理由は欄の下）。', true); return; }
      const product = Object.fromEntries(EDITOR_KEYS.map((key) => [key, form.elements[key].value]));
      if (form.elements.productId.value) product.productId = form.elements.productId.value;
      product.aliases = form.elements.aliases.value.split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
      const month = state.data.month?.month; const key = JSON.stringify(product); const post = (p, rid) => api('saveProduct', { product: p, month, requestId: rid });
      if (isNew && !first) first = { key, product, rid: requestId() };
      const byPerson = (error) => !retryable(error) && error.code !== 'SESSION'; // 窓口が断った＝書いていない
      runOnOverlay({ button, rid: isNew && first.key === key ? first.rid : undefined, text: '商品を保存しています…', failed: '商品を保存できませんでした', unsure: '保存できたか分かりません', lost: 'この商品は、まだ保存できていません。ログインしてから、もう一度入れてください。',
        run: async (rid) => {
          let send = product, res;
          if (isNew && first.key !== key) { // 前の返事が届かないまま、中身を直した: 前の分の番号を受け取って（同じ操作番号＝2回は書かない）、その商品を直す
            try { send = { ...product, productId: (await post(first.product, first.rid)).productId }; } catch (error) { if (!byPerson(error)) throw error; first = { key, product, rid }; }
          }
          try { res = await post(send, rid); } catch (error) { if (isNew && first.key === key && byPerson(error)) first = null; throw error; }
          await useWorkspace(res, month); return res;
        },
        done: (res) => { close(); toast(res?.message || '商品を保存しました。'); } });
    });
    const form = $('#modal-root form');
    form.noValidate = true; // 理由は欄の下に出す（ブラウザの吹き出しに任せない）
    bindAutoCalc(form, isNew ? null : existing);
    bindEditorNotes(form, !isNew);
    if (isNew) bindSimilar(form);
  }

  /** 欄の下の理由。赤＝直さないと保存できない（商品名・締切が空・形が違う）。黄色＝空です（あとで埋めてください・保存はできる）。決まりは ProductSheet.fieldProblem（GAS と同じ） */
  function editorNote(form, key, show) {
    const el = form.elements[key]; const box = form.querySelector(`[data-note-for="${key}"]`); if (!el || !box || !PS) return '';
    const value = el.value;
    const problem = el.validity && el.validity.badInput ? `${PS.LABEL[key]}は数で入れてください。` : PS.fieldProblem(key, value);
    const empty = !problem && PS.FILL_LATER.includes(key) && String(value).trim() === '';
    const visibleProblem = problem && (show || String(value).trim() !== '');
    box.textContent = visibleProblem ? problem : (empty && show ? '空です（あとで埋めてください）' : '');
    box.className = 'field-note' + (visibleProblem ? ' is-error' : (empty && show ? ' is-missing' : ''));
    el.classList.toggle('is-error', Boolean(visibleProblem)); el.classList.toggle('is-missing', Boolean(!visibleProblem && empty && show));
    el.setAttribute('aria-invalid', visibleProblem ? 'true' : 'false');
    return problem;
  }
  /** 全部の欄を確かめる（show＝空の欄にも印）。直す欄があれば、最初の欄を返す */
  function checkEditor(form, show) {
    let first = null;
    EDITOR_KEYS.forEach((key) => { if (editorNote(form, key, show) && !first) first = form.elements[key]; });
    return first;
  }
  function bindEditorNotes(form, showNow) {
    if (!form || !PS) return;
    const touched = new Set();
    EDITOR_KEYS.forEach((key) => {
      const el = form.elements[key]; if (!el) return;
      el.addEventListener('input', () => editorNote(form, key, showNow || touched.has(key)));
      el.addEventListener('blur', () => { touched.add(key); editorNote(form, key, true); });
    });
    if (showNow) checkEditor(form, true); // いまの商品を開いたときは、空の欄に初めから印（BY の知らせから来たとき、どこを埋めるか分かる）
  }

  /**
   * 税込（総額）・値入率の自動の欄（0.2.8〜 PO 2026-11-02「入力はできないようにしたほうが間違いが起こりません」）。
   *   開いたとき・本体を打つたびに、本体から計算して出す（保存の値は使わない。GAS が保存のときに同じ計算をし直す）。値入率は「29.29%」の形。
   *   計算できないときは、欄の中に理由（本体が空・原価が売価より高い）。直すとき（existing）は、保存の値が計算と違えば欄の下に「前に保存した値」（本体を打つと消す）
   */
  function bindAutoCalc(form, existing) {
    if (!PS || !form) return;
    const el = (n) => form.elements[n];
    const num = (n) => (el(n).value === '' || (el(n).validity && el(n).validity.badInput) ? '' : Number(el(n).value));
    const shown = (key, v) => (v === '' || v == null ? '' : key === 'marginRate' ? PS.marginPercent(v) : String(v));
    const hint = Object.fromEntries(AUTO_FIELDS.map(([k, , h]) => [k, h]));
    const noteOf = (k) => form.querySelector(`[data-auto-note="${k}"]`);
    const recalc = () => {
      const c = num('costNet'), p = num('priceNet');
      const rec = { costGross: PS.grossOf(c), priceGross: PS.grossOf(p), marginRate: PS.marginOf(c, p) };
      AUTO_FIELDS.forEach(([k]) => { el(k).value = shown(k, rec[k]); });
      el('marginRate').placeholder = c !== '' && p !== '' && rec.marginRate === '' ? (Number(p) > 0 && Number(c) > Number(p) ? '原価が売価より高いので出ません' : '売価（本体）を確かめてください') : hint.marginRate;
      return rec;
    };
    const first = recalc();
    if (existing) AUTO_FIELDS.forEach(([k]) => { // 0.2.8 より前に手で入れた値（計算と違う）。保存すると計算の値になることを、先に見せる
      const was = existing[k]; const box = noteOf(k); if (!box || was === '' || was == null) return;
      if (first[k] !== '' && Number(was) === Number(first[k])) return;
      box.textContent = `前に保存した値は ${shown(k, was)}。「保存」を押すと、自動の値（${first[k] === '' ? '空' : shown(k, first[k])}）になります。`;
    });
    ['costNet', 'priceNet'].forEach((n) => el(n).addEventListener('input', () => { AUTO_FIELDS.forEach(([k]) => { const box = noteOf(k); if (box) box.textContent = ''; }); recalc(); }));
  }

  /** 「商品を追加」で商品名・JAN を打つと、マスターにある似た商品（上から5件）を出す。押すと、その商品を直す画面へ（同じ商品を2つ作らない） */
  function bindSimilar(form) {
    const box = form && form.querySelector('.similar-products'); const master = masterProducts();
    if (!box || !PS || !master.length) return;
    const keys = new Map();
    const keyOf = (p) => { const id = String(p.id); if (!keys.has(id)) keys.set(id, productKey(p)); return keys.get(id); };
    let timer = 0;
    const draw = () => {
      const hits = PS.similar(form.elements.name.value, form.elements.jan.value, master, SN, keyOf);
      box.replaceChildren();
      if (!hits.length) { box.hidden = true; return; }
      const head = document.createElement('p'); head.className = 'similar-head'; head.textContent = '商品マスターに似た商品があります。同じ商品なら、押して、その商品を直してください。';
      box.append(head);
      hits.forEach(({ product, why }) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'similar-item';
        const s = document.createElement('strong'); s.textContent = product.name || '';
        const m = document.createElement('small'); m.textContent = [why === 'jan' ? 'JANが同じ' : (why === 'same' ? '商品名が同じ' : ''), product.manufacturer, product.specification, product.jan].filter(Boolean).join('　');
        b.append(s, m); b.addEventListener('click', () => openProductEditor(product)); box.append(b);
      });
      box.hidden = false;
    };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(draw, 150); };
    form.elements.name.addEventListener('input', later); form.elements.jan.addEventListener('input', later);
  }

  function showModal(title, fields, onSave) {
    const root = $('#modal-root');
    root.innerHTML = `<div class="modal-backdrop"><section class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><h2 id="modal-title">${esc(title)}</h2><button type="button" class="modal-close" aria-label="閉じる">×</button></div><form class="modal-form">${fields}<div class="modal-actions"><button type="button" class="button button-secondary modal-cancel">キャンセル</button><button type="submit" class="button button-primary">保存</button></div></form></section></div>`;
    const close = () => root.replaceChildren();
    root.querySelector('.modal-close').addEventListener('click', close); root.querySelector('.modal-cancel').addEventListener('click', close);
    root.querySelector('.modal-backdrop').addEventListener('click', (e) => { if (e.target.classList.contains('modal-backdrop')) close(); });
    root.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); onSave(event.currentTarget, event.currentTarget.querySelector('[type="submit"]'), close); });
  }

  // ------------------------------------------------------------ 探す（共通の部品 SearchNorm。書き方のゆれを吸収する）
  function productKey(p) { const t = [p.name, p.manufacturer, p.specification, p.jan, ...(Array.isArray(p.aliases) ? p.aliases : [])].filter(Boolean).join(' '); return SN ? SN.key(t) : simpleFold(t); }
  function makeTerms(q) { return SN ? SN.terms(q) : simpleFold(q).split(/\s+/).filter(Boolean); }
  function hitKey(key, terms) { if (!key) return false; return SN ? SN.hit(key, terms) : terms.every((t) => key.includes(t)); }
  function simpleFold(v) { return String(v || '').normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)); }
  function buildSearchKeys() { state.keys = new Map((state.data?.products || []).map((p) => [String(p.id), productKey(p)])); if (state.search) runSearch(false); }
  function runSearch(render = true) {
    state.terms = state.search ? makeTerms(state.search) : null;
    state.matches = state.terms ? new Set((state.data?.products || []).filter((p) => hitKey(state.keys.get(String(p.id)), state.terms)).map((p) => String(p.id))) : null;
    if (render) { renderOrders(); renderSearchSuggestions(); }
  }
  function filteredProducts(products) { return state.matches ? products.filter((p) => state.matches.has(String(p.id))) : products; }

  function renderSearchSuggestions() {
    const host = $('#search-suggestions'); const input = $('#product-search'); host.replaceChildren();
    if (!state.search || !state.data || !state.matches || !state.matches.size) { host.hidden = true; input.setAttribute('aria-expanded', 'false'); return; }
    const matches = (state.data.products || []).filter((p) => state.matches.has(String(p.id))).slice(0, 8);
    matches.forEach((product) => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'suggestion-item';
      const title = document.createElement('strong'); title.textContent = product.name || '';
      const sub = document.createElement('small'); sub.textContent = [product.manufacturer, product.specification, product.jan].filter(Boolean).join('　');
      button.append(title, sub);
      button.addEventListener('click', () => { input.value = product.name || ''; state.search = input.value; state.matches = new Set([String(product.id)]); renderOrders(); host.hidden = true; input.setAttribute('aria-expanded', 'false'); });
      host.append(button);
    });
    host.hidden = matches.length === 0; input.setAttribute('aria-expanded', String(matches.length > 0));
  }

  // ------------------------------------------------------------ はじめ
  $('#login-button').addEventListener('click', beginLogin);
  $('#signout-button').addEventListener('click', signOut);
  $('#month-select').addEventListener('change', async () => {
    const sel = $('#month-select'), next = sel.value, label = sel.selectedOptions[0]?.textContent || '', now = state.data?.month?.label || '', words = `${label}を読み込んでいます…`;
    const back = () => { sel.value = state.data?.month?.month || ''; };
    if (veilUp()) { back(); return; } // 読み込みの間にキーで替えても、2つ重ねて読まない
    if (await settleOnVeil(words)) { hideProgress(); if (!state.session || !window.confirm('保存できていない欄（⚠）があります。月を切り替えると消えます。切り替えますか？')) { back(); return; } } // 札の期限なら、ログインの画面が知らせている
    clearPendingMarks(); state.weekKey = '';
    const t0 = performance.now();
    // 0.2.12: 幕のハチ（0.3 秒を超えたら）・やり直せば直る失敗は同じ幕に「もう一度」（閉じると、いまの月の表のまま）
    loadOnOverlay({ text: words, skeleton: words, title: `${label}を開けませんでした`, closeLabel: now ? `閉じる（${now}のまま）` : '閉じる', run: () => refreshWorkspace(next, { overlay: true }), perf: ['month', t0] });
  });
  // 表の入力と週のタブ（表の入れ物で受ける。表を描き直しても付け直さない）
  (() => {
    const host = $('#order-content'); if (!host) return;
    const isInput = (t) => t && t.matches && t.matches('[data-order-input],[data-cap-input]');
    // 受けるのは「捕まえる段」（true）: 泡立たない合図（blur など）も、ここで受けられる
    host.addEventListener('input', (e) => { const t = e.target; if (!isInput(t)) return; if (t.matches('[data-order-input]')) onOrderType({ currentTarget: t }); else onCapType({ currentTarget: t }); }, true);
    host.addEventListener('change', (e) => { if (isInput(e.target)) flushNow(); }, true);
    host.addEventListener('blur', (e) => { if (isInput(e.target)) flushNow(); }, true);
    host.addEventListener('click', (e) => {
      const t = e.target.closest ? e.target : null; if (!t) return;
      const b = t.closest('.week-tab'); if (b && host.contains(b)) { switchWeek(b); return; }
      const ok = t.closest('[data-agg-confirm]'); if (ok && host.contains(ok)) { setAggConfirm(ok, ok.dataset.aggConfirm, true); return; }
      const undo = t.closest('[data-agg-undo]'); if (undo && host.contains(undo)) setAggConfirm(undo, undo.dataset.aggUndo, false);
    });
  })();
  /** 週のタブを押したとき: 週の表（.week-card）だけを描き直す（在庫数の表と週のタブはそのまま＝画面を全部作り直さない）。形が合わないときは全部を描く */
  function renderWeekOnly() {
    const t0 = performance.now();
    try {
      const data = state.data; const host = $('#order-content'); const old = host && host.querySelector(':scope > .week-card');
      const weeks = Array.isArray(data?.weeks) ? data.weeks : []; const products = filteredProducts(data?.products || []);
      if (!old || state.view === 'month' || !weeks.length || !products.length) { renderOrdersNow(); return; }
      const week = weeks[currentWeekIndex(weeks)]; const isStore = data.principal?.role === 'STORE';
      state.weekKey = weekKeyOf(week); host.dataset.week = state.weekKey;
      const tpl = document.createElement('template');
      tpl.innerHTML = isStore ? renderStoreWeek(week, data, products, data.month || {}) : renderWeek(week, data, products, data.month || {}, { bands: true });
      old.replaceWith(tpl.content);
      host.querySelectorAll('.week-tab.is-loading').forEach((x) => x.classList.remove('is-loading'));
      const card = host.querySelector(':scope > .week-card'); setTheadHeights(card); markWeekTabs();
      const box = card.querySelector('.table-scroll'); if (isStore && box) scrollToFirstOpenDay(box);
    } finally { perfNote('render:orders', t0); }
  }
  /** 週のタブ: 押したタブをすぐ選んだ形にして（印つき）、次の描画で表を描く（押した反応を先に返す） */
  function switchWeek(b) {
    if (b.classList.contains('is-active')) return;
    notePlace(placeNow()); // 0.2.12: 「← ひとつ前に戻る」で、いまの週へ戻れる
    const t0 = performance.now(); const key = b.dataset.week; state.weekKey = key;
    document.querySelectorAll('#order-content .week-tab').forEach((x) => { const on = x === b; x.classList.toggle('is-active', on); x.setAttribute('aria-selected', String(on)); });
    b.classList.add('is-loading');
    let ran = false;
    const go = () => { if (ran) return; ran = true; renderWeekOnly(); perfNote('week', t0); const again = document.querySelector(`.week-tab[data-week="${CSS.escape(key)}"]`); if (again) again.focus(); };
    window.requestAnimationFrame(() => window.setTimeout(go, 0)); window.setTimeout(go, 60); // 見えていない画面では描画の合図が来ないので、時間でも描く
  }
  $('#print-button').addEventListener('click', () => runOnOverlay({ button: $('#print-button'), text: '印刷の準備をしています…', settle: '印刷してください', run: async () => {}, done: () => window.print() })); // 入れた数の保存を待ってから（幕を消してから印刷の窓）
  $('#excel-button').addEventListener('click', () => exportExcel());
  window.addEventListener('beforeprint', () => { fillPrintHead(); fillPrintAll(); }); // 画面は1週ずつ（タブ）・印刷は全部の週
  window.addEventListener('afterprint', clearPrintAll);
  $('#product-search').addEventListener('input', (event) => {
    state.search = event.target.value.trim(); window.clearTimeout(state.searchTimer);
    state.searchTimer = window.setTimeout(() => runSearch(true), 150);
  });
  document.addEventListener('click', (event) => { if (!event.target.closest('.search-area')) { $('#search-suggestions').hidden = true; $('#product-search').setAttribute('aria-expanded', 'false'); } });
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
    if (state.view !== button.dataset.view) notePlace(placeNow()); // 0.2.12: 「← ひとつ前に戻る」で、いまの表（週・月間合計）へ戻れる
    state.view = button.dataset.view;
    document.querySelectorAll('[data-view]').forEach((b) => { b.classList.toggle('is-active', b === button); b.setAttribute('aria-selected', String(b === button)); });
    if (state.data) renderOrders();
  }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - remain.last > 5000) pollRemaining(); }); // 画面に戻ってきたとき
  window.addEventListener('focus', () => { if (Date.now() - remain.last > 5000) pollRemaining(); });
  window.addEventListener('beforeunload', (event) => { if (!state.leaving && (pendingCount() || auto.inflight)) { flushNow(); event.preventDefault(); event.returnValue = ''; } }); // 送っている途中・失敗が残っているときは、閉じる前に止める


  // ------------------------------------------------------------ 待ち時間の記録（0.2.6・診断 6-2）: 画面の下の版の行を長押し（または5回続けて押す）
  //   操作ごとの「最後・中央値・いちばん遅い」と、サーバーの中の時間（返事の ms）・返事の大きさ。中身（数・名前・メール）は持たない。メモリだけ（閉じると消える）
  //   0.2.7（PO 2026-11-01「サーバーの中の時間がどこで使われているか」）: 内訳 auth・open・wait・hold・read・write・audit を列に（操作ごとの中央値・「文字で写す」にも）
  const PERF_LABELS = { open: '開く（前回のログインで）', login: 'ログインして開く', 'save:cell': '欄を打ち始めてから ✓ まで', 'save:cap': '在庫数を打ち始めてから ✓ まで', remaining: '残数の読み直し（1分ごと）', refresh: '「更新」', month: '月の切り替え', week: '週のタブ', excel: 'Excel でダウンロード', aggConfirm: '集約発注の確定', aggUndo: '確定の取り消し',
    'api:getWorkspace': '通信: 読み込み', 'api:saveOrderBatch': '通信: 注文の保存（1回の送信）', 'api:getRemaining': '通信: 残数', 'api:setProductCap': '通信: 在庫数の保存', 'api:startSession': '通信: ログイン', 'api:bootstrap': '通信: ログインの準備', 'api:exportOrders': '通信: Excel の中身', 'api:saveProduct': '通信: 商品の保存', 'api:saveProductsBatch': '通信: 登録用紙', 'api:setMonthProduct': '通信: この月の商品', 'api:copyMonthProducts': '通信: 前の月を写す', 'api:confirmAggregate': '通信: 集約発注の確定', 'api:getAuditLog': '通信: 操作履歴', 'render:workspace': '画面を描く（全部）', 'render:orders': '画面を描く（表）', 'render:reply-workspace': '画面を描く（返事の表）' };
  const PERF_ORDER = ['open', 'login', 'save:cell', 'save:cap', 'api:saveOrderBatch', 'api:getWorkspace', 'refresh', 'month', 'week', 'remaining', 'excel'];
  function median(list) { const a = list.slice().sort((x, y) => x - y); const n = a.length; return n ? (n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2) : 0; }
  function perfSummary() {
    const groups = new Map();
    perfLog.forEach((r) => { if (!groups.has(r.what)) groups.set(r.what, []); groups.get(r.what).push(r); });
    const keys = [...groups.keys()].sort((a, b) => { const ia = PERF_ORDER.indexOf(a), ib = PERF_ORDER.indexOf(b); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b); });
    return keys.map((k) => { const rows = groups.get(k); const ms = rows.map((r) => r.ms); const srvRows = rows.filter((r) => Number.isFinite(r.server)); const last = rows[rows.length - 1];
      const parts = {}; SERVER_PARTS.forEach(([p]) => { const v = srvRows.map((r) => r.parts && r.parts[p]).filter((x) => Number.isFinite(x)); parts[p] = v.length ? median(v) : null; }); // 0.2.7 内訳も操作ごとの中央値
      return { what: k, label: PERF_LABELS[k] || k, n: rows.length, last: last.ms, median: median(ms), max: Math.max(...ms), server: srvRows.length ? median(srvRows.map((r) => r.server)) : null, parts, kb: Number.isFinite(last.kb) ? last.kb : null, errors: rows.filter((r) => r.note).length }; });
  }
  // 単位は見出しに（欄は数だけ・ui_design_principles 原則3）。秒は小数2けた（10 秒から1けた）
  const secNum = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(ms < 10000 ? 2 : 1));
  const PERF_HEAD = ['操作', '回数', '最後', '中央値', 'いちばん遅い', '全体'].concat(SERVER_PARTS.map(([, label]) => label), ['返事']);
  const perfCells = (x) => [x.label + (x.errors ? `（断り・失敗 ${x.errors}）` : ''), String(x.n), secNum(x.last), secNum(x.median), secNum(x.max), secNum(x.server)].concat(SERVER_PARTS.map(([p]) => secNum(x.parts[p])), [x.kb == null ? '—' : String(x.kb)]);
  function perfText() {
    const head = ['操作', '回数', '最後（秒）', '中央値（秒）', 'いちばん遅い（秒）', 'サーバーの中・全体（秒・中央値）'].concat(SERVER_PARTS.map(([, label]) => 'うち ' + label + '（秒・中央値）'), ['返事（KB）']).join('\t');
    const lines = perfSummary().map((x) => perfCells(x).join('\t'));
    return [`テンチャク【畜産】 待ち時間の記録（${SCREEN_VERSION}・${new Date().toLocaleString('ja-JP')}）`, head].concat(lines, ['（サーバーの中の内訳は重なる所があり、足しても全体になりません。ロックの中は、読む・書く・記録の一部を含みます）', `BUSY ${perfCount.busy} 回・通信の失敗 ${perfCount.network} 回・同じ操作番号の送り直し ${perfCount.resend} 回`]).join('\n');
  }
  function showPerfPanel() {
    const root = $('#modal-root'); if (!root) return;
    root.replaceChildren();
    const back = document.createElement('div'); back.className = 'modal-backdrop';
    const card = document.createElement('section'); card.className = 'modal-card perf-modal'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-modal', 'true'); card.setAttribute('aria-labelledby', 'perf-title');
    const head = document.createElement('div'); head.className = 'modal-heading';
    const h = document.createElement('h2'); h.id = 'perf-title'; h.textContent = '待ち時間の記録';
    const x = makeButton('×', () => root.replaceChildren(), 'modal-close'); x.setAttribute('aria-label', '閉じる');
    head.append(h, x); card.append(head);
    const body = document.createElement('div'); body.className = 'perf-body'; card.append(body);
    const note = document.createElement('p'); note.className = 'perf-note'; note.textContent = 'この画面を開いてからの操作ごとの時間です（新しい 200 件）。この端末のメモリだけにあり、閉じると消えます（数や名前は持っていません）。'; body.append(note);
    const rows = perfSummary();
    if (!rows.length) { const p = document.createElement('p'); p.className = 'guide-footnote'; p.textContent = 'まだ記録がありません。'; body.append(p); }
    else {
      // 0.2.7: サーバーの中の内訳（返事の ms）を列に。見出しは2段（画面で測った時間／サーバーの中）・単位は見出しに・左の操作の列は横に動かしても残る
      const howto = document.createElement('p'); howto.className = 'perf-howto';
      howto.textContent = '読み方: 「サーバーの中」は GAS が受け取ってから返すまで（通信の行だけ）。内訳は重なる所があり、足しても「全体」になりません（「ロックの中」は、読む・書く・記録の一部を含みます）。画面で測った時間 −「全体」＝ 通信と GAS の立ち上がり。'; body.append(howto);
      const wrap = document.createElement('div'); wrap.className = 'perf-table-wrap';
      const table = document.createElement('table'); table.className = 'perf-table';
      const thead = document.createElement('thead'); const tr0 = document.createElement('tr'); const tr1 = document.createElement('tr');
      const addTh = (tr, t, cls, span) => { const th = document.createElement('th'); th.textContent = t; th.scope = 'col'; if (cls) th.className = cls; Object.keys(span || {}).forEach((k) => th.setAttribute(k, String(span[k]))); tr.append(th); };
      addTh(tr0, '操作', 'perf-op', { rowspan: 2 }); addTh(tr0, '回数', 'num', { rowspan: 2 }); addTh(tr0, '画面で測った時間（秒）', 'perf-group', { colspan: 3 }); addTh(tr0, 'サーバーの中（秒・中央値）', 'perf-group is-server', { colspan: 1 + SERVER_PARTS.length }); addTh(tr0, '返事（KB）', 'num', { rowspan: 2 });
      PERF_HEAD.slice(2, -1).forEach((t, i) => addTh(tr1, t, 'num' + (i === 3 ? ' is-server-first' : i > 3 ? ' is-part' : '')));
      thead.append(tr0, tr1); table.append(thead);
      const tbody = document.createElement('tbody');
      rows.forEach((r) => {
        const tr = document.createElement('tr'); if (/^save:|^api:saveOrderBatch$/.test(r.what)) tr.className = 'is-key';
        perfCells(r).forEach((t, i) => { const td = document.createElement(i ? 'td' : 'th'); td.textContent = t; if (i) td.className = 'num' + (i === 5 ? ' is-server-first' : i > 5 && i < 13 ? ' is-part' : ''); else { td.scope = 'row'; td.className = 'perf-op'; } tr.append(td); });
        tbody.append(tr);
      });
      table.append(tbody); wrap.append(table); body.append(wrap);
    }
    const counts = document.createElement('p'); counts.className = 'perf-counts'; counts.textContent = `ほかの保存と重なった（BUSY） ${perfCount.busy} 回・通信の失敗 ${perfCount.network} 回・同じ操作番号で送り直した ${perfCount.resend} 回`; body.append(counts);
    const actions = document.createElement('div'); actions.className = 'modal-actions';
    const copy = makeButton('文字で写す', () => { try { navigator.clipboard.writeText(perfText()).then(() => toast('待ち時間の記録を写しました（貼り付けて送れます）。'), () => toast('写せませんでした。', true)); } catch { toast('写せませんでした。', true); } }, 'button button-secondary');
    actions.append(copy, makeButton('閉じる', () => root.replaceChildren(), 'button button-primary')); card.append(actions);
    back.append(card); root.append(back);
    back.addEventListener('click', (e) => { if (e.target === back) root.replaceChildren(); });
  }
  window.__livestockPerfTable = () => perfSummary(); // 試験の画面と、公開の後の計測で読む（中身は操作の名前とミリ秒だけ）
  window.__livestockPerfText = () => perfText(); // 「文字で写す」と同じ文（試験の画面で読む・クリップボードは使わない）
  document.querySelectorAll('.app-version').forEach((node) => { // 版の表示は2か所（PC＝左サイドの下・スマホ＝ページの最後）。どちらも同じ動き
    node.tabIndex = 0; node.setAttribute('role', 'button'); node.title = '長押し（または5回続けて押す）で、待ち時間の記録';
    let timer = 0, clicks = 0, clickTimer = 0;
    const stop = () => { window.clearTimeout(timer); timer = 0; };
    node.addEventListener('pointerdown', () => { stop(); timer = window.setTimeout(() => { timer = 0; showPerfPanel(); }, 700); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => node.addEventListener(ev, stop));
    node.addEventListener('contextmenu', (e) => e.preventDefault()); // スマホの長押しのメニューを出さない
    node.addEventListener('click', () => { clicks++; window.clearTimeout(clickTimer); clickTimer = window.setTimeout(() => { clicks = 0; }, 1500); if (clicks >= 5) { clicks = 0; showPerfPanel(); } });
    node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showPerfPanel(); } });
  });

  // ------------------------------------------------------------ ← ひとつ前に戻る・↑ TOP（0.2.12・上の帯の左＝帯と一緒にいつも見える・ui_design_principles 原則0）
  //   ひとつ前＝ひとつ前に見ていた表（週ごと／月間合計・週のタブ）。手元で描き直すだけ（窓口を呼ばない）。月を替えたら前の月の表へは戻さない（月は「対象月」で選ぶ）。
  //   前が無い・ログインの画面では薄くして押せない（消さない）。TOP＝本文（main）と表の枠を、いちばん上へ（横の位置は変えない＝店の今日の列のまま）
  const nav = { stack: [], busy: false, month: '' };
  const placeNow = () => ({ view: state.view, week: $('#order-content')?.dataset.week || state.weekKey || '' });
  function notePlace(prev) { if (nav.busy || !prev || !state.data) return; const last = nav.stack[nav.stack.length - 1]; if (!last || last.view !== prev.view || last.week !== prev.week) nav.stack.push(prev); if (nav.stack.length > 30) nav.stack.shift(); paintNav(); }
  function paintNav() { const b = $('#nav-back'); if (!b) return; const off = !nav.stack.length || $('#workspace').hidden; b.disabled = off; b.title = off ? 'この画面より前はありません（月は「対象月」で選びます）' : 'ひとつ前に見ていた表（' + (nav.stack[nav.stack.length - 1].view === 'month' ? '月間合計' : '週ごと') + '）へ戻ります'; }
  function goBack() {
    const p = nav.stack.pop(); paintNav(); if (!p || !state.data) return;
    nav.busy = true;
    try {
      state.view = p.view;
      document.querySelectorAll('[data-view]').forEach((b) => { const on = b.dataset.view === p.view; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', String(on)); });
      state.weekKey = p.week; renderOrders();
    } finally { nav.busy = false; paintNav(); }
  }
  function goTop() {
    const main = $('#main'); if (main) main.scrollTop = 0; window.scrollTo(0, 0);
    document.querySelectorAll('#order-content .table-scroll').forEach((b) => { b.scrollTop = 0; });
  }
  $('#nav-back')?.addEventListener('click', goBack);
  $('#nav-top')?.addEventListener('click', goTop);

  // ------------------------------------------------------------ 右上のアカウントのメニュー（▾・0.2.12）: ログイン中のアカウント・待つ間のハチの絵（もふ／むぎわら）・ハチの見本の入口（bee-demo.js が足す）
  function toggleAcctMenu(force) {
    const m = $('#acct-menu'), b = $('#acct-btn'); if (!m || !b) return;
    const open = force === undefined ? m.hidden : Boolean(force);
    m.hidden = !open; b.setAttribute('aria-expanded', String(open));
    if (!open) return;
    const pick = $('#bee-pick'), MB = mb();
    if (pick && MB && !pick.dataset.built) {
      pick.dataset.built = '1';
      const t = document.createElement('p'); t.className = 'bee-pick-title'; t.textContent = '待つ間・つながらないときのハチの絵'; pick.append(t);
      MB.picker(pick, { label: 'ハチの絵を選ぶ' });
      loadBeeDemo().then(() => { if (window.CHIKUSAN_BEE_DEMO_ENTRY) window.CHIKUSAN_BEE_DEMO_ENTRY(pick); }); // 見本の入口（見本の台本はメニューを開いたときに読む）
    }
    m.style.right = '0px'; const r = m.getBoundingClientRect(); if (r.left < 8) m.style.right = (r.left - 8) + 'px'; // 狭い幅で画面の外へ出ない
  }
  function closeAcctMenu() { const m = $('#acct-menu'); if (m && !m.hidden) toggleAcctMenu(false); }
  // ハチの見本の台本（bee-demo.js・約 17KB）は、使うとき（メニューを開いた・利用ガイドから見本へ来た）に読む＝開く速さに足さない（店の PC 相当で、開くのに 0.1 秒ほど効いた・実測）
  let demoJob = null;
  function loadBeeDemo() {
    if (window.CHIKUSAN_BEE_DEMO) return Promise.resolve(true);
    if (!demoJob) demoJob = new Promise((resolve) => { const s = document.createElement('script'); s.src = 'bee-demo.js?v=' + SCREEN_VERSION; s.onload = () => resolve(Boolean(window.CHIKUSAN_BEE_DEMO)); s.onerror = () => { demoJob = null; s.remove(); resolve(false); }; document.head.append(s); });
    return demoJob;
  }
  $('#acct-btn')?.addEventListener('click', () => toggleAcctMenu());
  document.addEventListener('click', (e) => { const w = $('#acct-wrap'); if (w && !w.contains(e.target)) closeAcctMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAcctMenu(); });

  // ------------------------------------------------------------ 新しい版の自動の読み直し（0.2.12・ver.js と比べる・古い版が端末に残らないように）
  //   GitHub Pages は index.html を端末に最大 10 分覚えさせる＝公開しても前の画面が出ることがある。ver.js（版の字だけ）を毎回ちがうアドレスで読み、画面の版と比べる。
  //   開いた直後でまだ何も押していない → その場で1回だけ読み直す／使っている途中（タブに戻った・20 分ごと）・Google から戻った直後 → 上に知らせだけ（見ている所・入れた数を消さない）。
  //   読み直してもまだ前の版（公開が行き渡る前）なら、知らせだけ（くり返さない＝sessionStorage に覚える。覚えられない端末も知らせだけ）。ver.js が無い（前の公開）・読めない＝何もしない
  const VER_KEY = 'chikusan_ver_reloaded';
  const ver = { touched: false, at: Date.now(), why: 'open' };
  ['pointerdown', 'keydown'].forEach((ev) => window.addEventListener(ev, () => { ver.touched = true; }, { capture: true, passive: true }));
  window.__chikusanVer = (v) => {
    v = String(v || ''); if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(v)) return; // 版の字の形だけ受ける
    const mine = shortVersion(SCREEN_VERSION);
    if (v === mine) { try { window.sessionStorage.removeItem(VER_KEY); } catch {} return; }
    let tried = ''; try { tried = window.sessionStorage.getItem(VER_KEY) || ''; } catch { tried = v; }
    const busy = pendingCount() > 0 || auto.inflight || state.loggingIn || state.leaving || Boolean($('#progress')?.classList.contains('is-error'));
    if (ver.why === 'open' && !ver.touched && Date.now() - ver.at < 20000 && !busy && tried !== v) { try { window.sessionStorage.setItem(VER_KEY, v); } catch {} location.reload(); return; }
    const note = $('#ver-note'); if (!note) return;
    text($('#ver-note-text'), `新しい版があります（いま ${mine} → 新 ${v}）。読み直すと新しい画面になります。`); note.hidden = false;
  };
  function verCheck(why) {
    ver.why = why || 'later';
    const s = document.createElement('script'); s.src = 'ver.js?t=' + Date.now(); s.async = true; // 毎回ちがうアドレス＝端末の覚えを通らない（同じ所の台本＝外から読む物は足さない）
    s.onload = s.onerror = () => s.remove(); document.head.append(s);
  }
  $('#ver-note-reload')?.addEventListener('click', () => { if (pendingCount() && !window.confirm('保存できていない欄（保存中・⚠）があります。読み直すと消えます。読み直しますか？')) return; location.reload(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') verCheck('later'); });
  window.setInterval(() => { if (document.visibilityState === 'visible') verCheck('later'); }, 20 * 60 * 1000);

  // ?beedemo=1（利用ガイドの節「待つ間のハチの絵」の「ハチの見本を見る」・0.2.12）: 開いたあとに1回だけハチの見本を開く（見本の「← 利用ガイドに戻る」でガイドへ戻る）
  const DEMO_FLAG_KEY = 'chikusan_open_beedemo';
  function takeDemoFlag() {
    let on = false;
    try { const u = new URL(location.href); if (u.searchParams.get('beedemo') === '1') { u.searchParams.delete('beedemo'); history.replaceState(null, '', u.pathname + u.search + u.hash); window.sessionStorage.setItem(DEMO_FLAG_KEY, '1'); } } catch {}
    try { on = window.sessionStorage.getItem(DEMO_FLAG_KEY) === '1'; window.sessionStorage.removeItem(DEMO_FLAG_KEY); } catch {}
    return on;
  }
  // ハチの見本（bee-demo.js）が呼ぶ本物の関数（幕・カード・空・お知らせ。データ・札・窓口には触らない）
  window.CHIKUSAN_BEE = Object.freeze({ showProgress, hideProgress, showRetry, fillEmpty, toast, NET_MSG, WRITE_AFTER, closeAcctMenu });

  async function start() {
    noteServerVersion('');
    try { window.sessionStorage.removeItem('livestock-order-session-v1'); } catch {}
    const redirect = L ? L.consumeRedirect(window.__oauthRedirectHash, store('local') || { getItem: () => null, setItem() {}, removeItem() {} }, Date.now()) : null;
    window.__oauthRedirectHash = null;
    renderInAppWarning();
    const demo = takeDemoFlag();
    verCheck(redirect ? 'login' : 'open'); // 窓口の読み込みと並べて読む＝待ちを足さない。Google から戻った直後は自動で読み直さない（知らせだけ）
    const openDemo = () => { if (demo && mb()) loadBeeDemo().then((ok) => { if (ok) window.CHIKUSAN_BEE_DEMO.start({ fromGuide: true }); }); };
    if (!GAS_URL_OK) { setStatus('接続先の設定待ち', false); setLoginButton(false, 'ログインの準備中'); setLoginHelp('GASの導入の設定が終わると、ログインできます。'); return; }
    setStatus('接続を確かめています', false);
    const t0 = performance.now();
    // 0.2.6: bootstrap（ログインの準備）は、ログインの画面を出すときだけ呼ぶ。Google から戻ったとき・前回の札があるときは呼ばない（待たない）
    if (redirect && redirect.accessToken) { await finishLogin(redirect.accessToken); return; } // ログインして戻った: すぐ startSession（失敗したら、ログインの画面で準備する）
    state.session = readSession();
    if (state.session) { // 前回のログインの札がある: 注文の読み込みだけ（札が切れていたら、ログインの画面を出すときに準備する）
      $('#login-panel').hidden = true; $('#workspace').hidden = false; text($('#account-label'), 'ログイン中…');
      // 0.2.12: 幕のハチ（0.3 秒を超えたら）・やり直せば直る失敗は同じ幕に「もう一度」（閉じると「注文を、まだ読めていません［読み込む］」）
      await loadOnOverlay({ text: '前回のログインで開いています…', skeleton: '注文を読み込んでいます…', title: '注文を読み込めませんでした', run: () => refreshWorkspace(undefined, { overlay: true }), perf: ['open', t0] });
      openDemo();
      return;
    }
    const veil = !($('#inapp-warning') && !$('#inapp-warning').hidden); // LINE などの中で開いたときは「ブラウザで開く」を使う＝幕で隠さない
    if (veil) showProgress('ログインの準備をしています…');
    const ready = await ensureBootstrap(); if (veil) hideProgress();
    openDemo();
    if (!ready) return;
    preloadGisIfPopup(false);
    if (redirect && redirect.error) showLoginHelpKind(redirect.error);
  }
  start().catch(() => {});
})();
