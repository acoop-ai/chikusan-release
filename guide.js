'use strict';
// 利用ガイド（画面の版 livestock-order-api-0.2.14）。本文と図は、ログインの後に GAS から受け取る（公開の画面に本文を置かない）。
//   形（全システム共通の型）: 上に役割のタブ（畜産BY・店舗・倉庫）・全体の流れの図1枚・左に目次（本文と連動）・右に本文。
//   図は GAS が返す「箱と番号の丸」の構造のデータを、ここで DOM に描く。文字は全部 textContent（GAS の文字を HTML として入れない）。
//   0.2.12（画面の側だけ＝窓口 getGuide_ は変えない・貼り直さない）: 待つ間は本文の場所の真ん中にハチ（共通の部品 mitsubachi.js の写し）・30 秒／つながらないは困り顔と「もう一度読み込む」・
//   どのタブも、いちばん下にハチの節・上の帯に「← ひとつ前に戻る」「↑ TOP」・新しい版の自動の読み直し（ver.js）
//   0.2.14（窓口と一緒）: ハチの節の言葉も窓口の getGuide_ から受け取る（返事の bee）。ここに置くのは絵の形と動きだけ
const GUIDE_VER = '0.2.14'; // 画面の版（ver.js と比べる・app.js の SCREEN_VERSION と同じ）

const GUIDE_SESSION_KEY = 'livestock-order-session-v2';
const GUIDE_GAS_URL = String((window.APP_CONFIG && window.APP_CONFIG.gasUrl) || '');
const guide = { data: null, tab: '', pinned: '', spyTimer: 0 };

function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; }
const safeId = (v) => String(v || '').replace(/[^A-Za-z0-9_-]/g, '');
const scroller = () => document.querySelector('.guide-main');

// ------------------------------------------------------------ 図（全体の流れ・画面の略図）
/** 流れの1本（箱と矢印）。あなたの役割の箱に「あなた」 */
function flowChain(steps, role) {
  const list = el('ol', 'guide-flow-list');
  steps.forEach((step, i) => {
    const you = step.role === role;
    const li = el('li', 'guide-flow-step' + (you ? ' is-you' : ''));
    if (you) li.append(el('span', 'guide-flow-you', 'あなた'));
    li.append(el('strong', '', step.who), el('span', 'guide-flow-what', step.what), el('small', '', 'いつ: ' + (step.when || '')), el('small', '', '画面: ' + (step.where || '')));
    list.append(li);
    if (i < steps.length - 1) { const arrow = el('li', 'guide-flow-arrow', '→'); arrow.setAttribute('aria-hidden', 'true'); list.append(arrow); }
  });
  return list;
}
/**
 * 発注の流れ。0.2.7（PO 2026-11-01）: 2段（flow.rows＝ふだんの発注／集約発注の商品だけ）。集約の段は表と同じ紫の地と「集約」の札・段の頭に1行の説明。
 *   前の GAS（0.2.6 まで）の1本（flow.steps）も描く＝GAS を貼るのと画面を押し出すのと、どちらが先でもよい
 */
function drawFlow(flow, role) {
  const box = document.getElementById('guide-flow'); box.replaceChildren();
  const okRow = (r) => r && Array.isArray(r.steps) && r.steps.length;
  const rows = !flow ? [] : Array.isArray(flow.rows) ? flow.rows.filter(okRow) : okRow(flow) ? [{ steps: flow.steps }] : [];
  if (!rows.length) { box.hidden = true; return; }
  box.append(el('h2', 'guide-flow-title', flow.title || '流れ'));
  rows.forEach((row) => {
    const part = el('div', 'guide-flow-row' + (row.kind ? ' is-' + safeId(row.kind) : ''));
    if (row.label) {
      part.setAttribute('role', 'group'); part.setAttribute('aria-label', row.label);
      const head = el('p', 'guide-flow-row-head');
      if (row.badge) head.append(el('span', 'agg-badge', row.badge));
      head.append(el('strong', 'guide-flow-row-label', row.label));
      if (row.note) head.append(el('span', 'guide-flow-note', row.note));
      part.append(head);
    }
    part.append(flowChain(row.steps, role));
    box.append(part);
  });
  box.hidden = false;
}

function drawSketch(sketch) {
  const fig = el('figure', 'sketch');
  fig.setAttribute('role', 'img');
  const marks = [];
  (sketch.rows || []).forEach((row) => {
    const r = el('div', 'sk-row' + (row.kind ? ' is-' + safeId(row.kind) : ''));
    (row.cells || []).forEach((cell) => {
      const c = el('div', 'sk-cell');
      ['grow', 'tall', 'plain', 'primary', 'check', 'note', 'auto'].forEach((k) => { if (cell[k]) c.classList.add('is-' + k); }); // auto＝自動の欄（0.2.8・商品の窓の灰色の欄と同じ見た目）
      if (cell.text) c.append(el('span', 'sk-text', cell.text));
      if (cell.mark) { c.classList.add('is-marked'); c.append(el('span', 'sk-mark', cell.mark)); marks.push(cell.mark + '＝' + (cell.text || '')); }
      r.append(c);
    });
    fig.append(r);
  });
  fig.setAttribute('aria-label', (sketch.caption || '画面の略図') + (marks.length ? '。番号: ' + marks.join('、') : ''));
  fig.append(el('figcaption', '', sketch.caption || ''));
  return fig;
}

// ------------------------------------------------------------ タブ・目次・本文
function sectionNode(item) {
  const sec = el('section', 'guide-section-card'); sec.id = safeId(item.id);
  sec.append(el('h3', 'guide-h', item.title));
  const body = el('div', 'guide-body');
  if ((item.steps || []).length) { const ol = el('ol', 'guide-steps'); item.steps.forEach((s) => ol.append(el('li', '', s))); body.append(ol); }
  if ((item.sketches || []).length) { const pics = el('div', 'guide-sketches'); item.sketches.forEach((s) => pics.append(drawSketch(s))); body.append(pics); }
  if (item.success) { const ok = el('p', 'guide-success'); ok.append(el('b', '', 'うまくいった印'), el('span', '', item.success)); body.append(ok); }
  if ((item.tips || []).length) { const ul = el('ul', 'guide-tips'); item.tips.forEach((t) => ul.append(el('li', '', t))); body.append(ul); }
  sec.append(body);
  return sec;
}

// ハチの節（0.2.12）: 出る3つの場面（止まった絵に番号の丸）・選ぶ所（もふ／むぎわら）・見本の入口（発注画面のハチの見本が開く）。
//   0.2.14: 言葉は窓口の getGuide_ の bee から受け取る（公開の画面に置かない）。ここは場面ごとの絵の形と、選ぶ所・見本の入口の動きだけ。返事に bee が無ければ節ごと出さない
const BEE_PICS = [['F', ''], ['F', 'sad'], ['3F', '']]; // 場面ごとのハチの絵（形・顔）。窓口の scenes と同じ順
const textOf = (v) => (typeof v === 'string' ? v : '');
/** 窓口の bee を、描ける形にそろえる（形の違う物は捨てる・見出しが無ければ節を出さない） */
function beeData(b) {
  if (!b || typeof b !== 'object' || !textOf(b.title)) return null;
  const scenes = (Array.isArray(b.scenes) ? b.scenes : []).filter((x) => x && textOf(x.h)).slice(0, BEE_PICS.length);
  const notes = (Array.isArray(b.notes) ? b.notes : []).filter((x) => textOf(x));
  return { title: b.title, scenes, pick: textOf(b.pick), demo: textOf(b.demo), demoNote: textOf(b.demoNote), notes };
}
function beeSection(b) {
  const M = window.Mitsubachi;
  const sec = el('section', 'guide-section-card gbee'); sec.id = 'g-bee';
  sec.append(el('h3', 'guide-h', b.title));
  const body = el('div', 'guide-body');
  if (b.scenes.length) {
    const cards = el('ol', 'gbee-scenes');
    b.scenes.forEach((x, i) => {
      const li = el('li', 'gbee-scene'); li.append(el('span', 'gbee-n', String(i + 1)));
      const bee = M.bee({ view: BEE_PICS[i][0], mood: BEE_PICS[i][1], size: 's56' }); bee.setAttribute('aria-hidden', 'true');
      li.append(bee, el('strong', '', x.h), el('span', 'gbee-t', textOf(x.t)));
      cards.append(li);
    });
    body.append(cards);
  }
  const pick = el('div', 'gbee-pick');
  if (b.pick) pick.append(el('p', 'gbee-pick-title', b.pick));
  M.picker(pick, { label: 'ハチの絵を選ぶ' });
  if (b.demo) { const demo = el('a', 'gbee-demo', b.demo); demo.href = 'index.html?beedemo=1'; pick.append(demo); }
  if (b.demoNote) pick.append(el('span', 'gbee-demo-t', b.demoNote));
  body.append(pick);
  if (b.notes.length) { const ul = el('ul', 'gbee-notes'); b.notes.forEach((t) => ul.append(el('li', '', t))); body.append(ul); }
  sec.append(body);
  return sec;
}

function troubleNode(tab) {
  const sec = el('section', 'guide-section-card is-trouble'); sec.id = safeId(tab.id + '-trouble');
  sec.append(el('h3', 'guide-h', '困ったとき'));
  const dl = el('dl', 'guide-trouble');
  (tab.trouble || []).forEach((t) => { dl.append(el('dt', '', t.q), el('dd', '', t.a)); });
  sec.append(dl);
  return sec;
}

function drawTabs() {
  const bar = document.getElementById('guide-tabs'); bar.replaceChildren();
  guide.data.tabs.forEach((tab) => {
    const b = el('button', 'guide-tab'); b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.tab = safeId(tab.id);
    b.setAttribute('aria-selected', String(tab.id === guide.tab));
    b.append(el('strong', '', tab.label), el('span', '', tab.title));
    if (tab.id === guide.data.role) b.append(el('small', 'guide-tab-you', 'あなた'));
    b.addEventListener('click', () => { openTab(tab.id); scroller().scrollTop = 0; history.replaceState(null, '', '#' + safeId(tab.id)); });
    bar.append(b);
  });
}

function openTab(id) {
  const tab = guide.data.tabs.find((t) => t.id === id) || guide.data.tabs[0];
  guide.tab = tab.id;
  drawTabs();
  const toc = document.getElementById('guide-toc'); toc.replaceChildren();
  const content = document.getElementById('guide-content'); content.replaceChildren();
  content.setAttribute('role', 'tabpanel'); content.setAttribute('aria-label', tab.label + '・' + tab.title);
  if (tab.lead) content.append(el('p', 'guide-lead', tab.lead));
  const items = (tab.sections || []).map((s) => ({ id: safeId(s.id), title: s.title })).concat((tab.trouble || []).length ? [{ id: safeId(tab.id + '-trouble'), title: '困ったとき' }] : []);
  (tab.sections || []).forEach((s) => content.append(sectionNode(s)));
  if ((tab.trouble || []).length) content.append(troubleNode(tab));
  const bee = window.Mitsubachi ? beeData(guide.data.bee) : null; // 0.2.12: どのタブも、いちばん下（どなたでも）。0.2.14: 言葉は窓口から（無ければ出さない）
  if (bee) { content.append(beeSection(bee)); items.push({ id: 'g-bee', title: bee.title }); }
  toc.append(el('p', 'guide-toc-title', tab.label + 'の目次'));
  items.forEach((it) => {
    const a = el('a', 'guide-toc-link', it.title); a.href = '#' + it.id; a.dataset.target = it.id;
    a.addEventListener('click', (e) => { e.preventDefault(); jumpTo(it.id); history.replaceState(null, '', '#' + it.id); });
    toc.append(a);
  });
  spy();
}

// ------------------------------------------------------------ 目次と本文の連動（scroll-spy）・すっと動かして着地を光らせる
function jumpTo(id) {
  const target = document.getElementById(id); const box = scroller(); if (!target || !box) return;
  guide.pinned = id; markToc(id);
  const top = Math.max(0, box.scrollTop + (target.getBoundingClientRect().top - box.getBoundingClientRect().top) - 12);
  const land = () => { box.scrollTop = top; target.classList.add('is-landed'); window.setTimeout(() => target.classList.remove('is-landed'), 1400); };
  if (document.visibilityState === 'hidden' || typeof requestAnimationFrame !== 'function') { land(); return; }
  const from = box.scrollTop; const start = performance.now(); const dur = 260; let done = false;
  const step = (now) => { if (done) return; const t = Math.min(1, (now - start) / dur); box.scrollTop = from + (top - from) * (1 - Math.pow(1 - t, 3)); if (t < 1) requestAnimationFrame(step); else { done = true; land(); } };
  requestAnimationFrame(step);
  window.setTimeout(() => { if (!done) { done = true; land(); } }, dur + 90); // 動かない画面でも、必ず着地させる
}
function markToc(id) { document.querySelectorAll('.guide-toc-link').forEach((a) => { const on = a.dataset.target === id; a.classList.toggle('is-current', on); if (on) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); }); }
function spy() {
  const box = scroller(); if (!box) return;
  if (guide.pinned) { markToc(guide.pinned); return; }
  const cards = [...document.querySelectorAll('#guide-content .guide-section-card')]; if (!cards.length) return;
  const top = box.getBoundingClientRect().top + 90;
  let current = cards[0].id;
  cards.forEach((c) => { if (c.getBoundingClientRect().top <= top) current = c.id; });
  if (box.scrollTop + box.clientHeight >= box.scrollHeight - 4) { const seen = cards.filter((c) => c.getBoundingClientRect().top < box.getBoundingClientRect().bottom); if (seen.length) current = seen[seen.length - 1].id; }
  markToc(current);
}

/** アドレスの # から開く（役割のタブ・節・画面の「?」の行き先） */
function openFromHash() {
  const id = safeId(decodeURIComponent(location.hash.slice(1)));
  if (!guide.data) return;
  const tabs = guide.data.tabs;
  if (!id) { openTab(guide.tab || guide.data.role); return; }
  if (tabs.some((t) => t.id === id)) { openTab(id); return; }
  if (id === 'g-bee') { openTab(guide.tab || guide.data.role); if (document.getElementById('g-bee')) window.setTimeout(() => jumpTo('g-bee'), 30); return; } // 0.2.12: ハチの見本から戻った（どのタブにもある節）
  let target = id;
  const alias = guide.data.aliases && guide.data.aliases[id];
  if (alias) target = safeId(alias[guide.data.role] || alias.store || '');
  const owner = tabs.find((t) => (t.sections || []).some((s) => s.id === target) || t.id + '-trouble' === target);
  if (!owner) { openTab(guide.tab || guide.data.role); return; }
  openTab(owner.id);
  window.setTimeout(() => jumpTo(target), 30);
}

// ------------------------------------------------------------ 古い形（GAS がまだ 0.2.2 のとき）も読めるようにする
function renderOld(sections) {
  const content = document.getElementById('guide-content'); content.replaceChildren();
  (sections || []).forEach((item) => {
    const sec = el('section', 'guide-section-card'); sec.id = safeId(item.id); sec.append(el('h3', 'guide-h', item.title));
    (item.paragraphs || []).forEach((p) => sec.append(el('p', '', p)));
    (item.bullets || []).forEach((b) => { const ul = el('ul', 'guide-tips'); b.forEach((t) => ul.append(el('li', '', t))); sec.append(ul); });
    (item.steps || []).forEach((st) => { const ol = el('ol', 'guide-steps'); st.forEach((t) => ol.append(el('li', '', t))); sec.append(ol); });
    content.append(sec);
  });
}

function renderGuide(data) {
  const status = document.getElementById('guide-status');
  document.getElementById('guide-root').hidden = false;
  if (!data || !Array.isArray(data.tabs)) { renderOld(data && data.sections); status.hidden = true; return; }
  guide.data = data; guide.tab = data.role;
  drawFlow(data.flow, data.role);
  status.hidden = true;
  openFromHash();
}

function readSessionToken() {
  try { const o = JSON.parse(localStorage.getItem(GUIDE_SESSION_KEY) || 'null'); return o && typeof o.t === 'string' && Date.now() < Number(o.e) ? o.t : ''; } catch { return ''; }
}

// ------------------------------------------------------------ 読み込み（0.2.12・待つ間はハチ）: 本文の場所の真ん中に、ハチ（動きは部品が出るたびに選ぶ）と「利用ガイドを読み込んでいます…」（0.3 秒たってから）。
//   8 秒で「時間がかかっています」・30 秒で待つのをやめて、困り顔のハチと理由と「もう一度読み込む」（通信の失敗・窓口の混雑も同じ）。
//   札が無い・断られた（ログインし直す＝人がすること）は、前と同じ字（ハチなし）。部品が読めない端末は前と同じ回る印と字
const GUIDE_WAIT_TEXT = '利用ガイドを読み込んでいます…';
const GUIDE_NET = { timeout: '30 秒たっても返事がありません。通信を確かめて、もう一度お試しください。', offline: '通信できませんでした。電波の良い所で、もう一度お試しください。', busy: '窓口が混み合っています。少し待ってから、もう一度お試しください。' };
function guidePlace() { const status = document.getElementById('guide-status'); status.hidden = false; status.classList.remove('is-loading'); status.classList.add('is-wait'); status.replaceChildren(); return status; } // 0.2.13: 真ん中に寄せる箱は部品が作る（ミツバチ 0.4.1）
function guideRetry(text) {
  const status = document.getElementById('guide-status'); const MB = window.Mitsubachi;
  if (!MB) {
    status.classList.remove('is-loading', 'is-wait'); status.textContent = text;
    const again = el('button', 'button button-secondary notice-retry', 'もう一度読み込む'); again.type = 'button'; again.addEventListener('click', () => loadGuide()); status.append(again); return;
  }
  MB.error(guidePlace(), { title: '利用ガイドを開けませんでした', text, retryLabel: 'もう一度読み込む', onRetry: () => loadGuide(), closeLabel: '発注画面へ戻る', onClose: () => { location.href = 'index.html'; }, size: 's64' });
  const b = status.querySelector('button'); if (b) b.focus();
}
async function loadGuide() {
  const status = document.getElementById('guide-status');
  const session = readSessionToken();
  if (!session) return;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(GUIDE_GAS_URL)) { status.textContent = '利用ガイドの接続の準備中です。'; return; }
  const MB = window.Mitsubachi; let wait = null, slow = 0;
  if (MB) wait = MB.wait(guidePlace(), { text: GUIDE_WAIT_TEXT });
  else { // 前と同じ: 印と文字・8 秒で「時間がかかっています」
    const say = (t) => { const s = document.createElement('span'); s.className = 'spinner'; s.setAttribute('aria-hidden', 'true'); status.replaceChildren(s, document.createTextNode(t)); };
    status.hidden = false; status.classList.add('is-loading'); say(GUIDE_WAIT_TEXT);
    slow = window.setTimeout(() => say('時間がかかっています（通信を確かめています）…'), 8000);
  }
  const endWait = () => { if (wait) { wait.end(); wait = null; } window.clearTimeout(slow); };
  const controller = typeof AbortController === 'function' ? new AbortController() : null; let gaveUp = false;
  const giveUp = controller ? window.setTimeout(() => { gaveUp = true; controller.abort(); }, 30000) : 0;
  let kind = '';
  try {
    let response;
    try {
      response = await fetch(GUIDE_GAS_URL, {
        method: 'POST', mode: 'cors', redirect: 'follow', cache: 'no-store',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'getGuide', session: session, data: {} }),
        signal: controller ? controller.signal : undefined
      });
    } catch { kind = gaveUp ? 'timeout' : 'offline'; throw new Error(kind); }
    if (!response.ok) { kind = response.status >= 500 || response.status === 429 ? 'busy' : 'offline'; throw new Error(kind); }
    let result;
    try { result = await response.json(); } catch { kind = gaveUp ? 'timeout' : 'busy'; throw new Error(kind); }
    if (result && result.ok !== true && result.code === 'BUSY') { kind = 'busy'; throw new Error(kind); }
    if (!result || result.ok !== true) throw new Error('guide unavailable');
    endWait(); status.classList.remove('is-loading', 'is-wait');
    renderGuide(result.data || {});
  } catch {
    endWait();
    if (kind) { guideRetry(GUIDE_NET[kind]); return; } // やり直せば直る（通信・30 秒・混雑）: 困り顔のハチと「もう一度読み込む」
    status.classList.remove('is-loading', 'is-wait');
    status.textContent = 'ガイドを読み込めませんでした。発注画面でログインし直してから、もう一度開いてください。'; // 人がすること（ハチなし・前と同じ）
    const again = document.createElement('button'); again.type = 'button'; again.className = 'button button-secondary notice-retry'; again.textContent = 'もう一度';
    again.addEventListener('click', () => loadGuide()); status.append(again);
  } finally { window.clearTimeout(slow); if (giveUp) window.clearTimeout(giveUp); }
}

// ------------------------------------------------------------ ← ひとつ前に戻る・↑ TOP（0.2.12・上の帯の左＝送っても見える）。ひとつ前＝同じ所の画面から来たときはその画面へ（履歴で戻る）・ほかは発注画面へ
function wireNav() {
  const back = document.getElementById('nav-back');
  if (back) back.addEventListener('click', (e) => { let same = false; try { same = Boolean(document.referrer) && new URL(document.referrer).origin === location.origin && history.length > 1; } catch { same = false; } if (same) { e.preventDefault(); history.back(); } });
  const top = document.getElementById('nav-top');
  if (top) top.addEventListener('click', () => { const box = scroller(); if (box) box.scrollTop = 0; const toc = document.getElementById('guide-toc'); if (toc) toc.scrollTop = 0; window.scrollTo(0, 0); });
}

// ------------------------------------------------------------ 新しい版の自動の読み直し（0.2.12・発注画面と同じ ver.js と比べる）。開いた直後でまだ何も押していない → 1回だけ読み直す／途中 → 知らせだけ
const GUIDE_VER_KEY = 'chikusan_ver_reloaded_guide';
const guideVer = { touched: false, at: Date.now() };
['pointerdown', 'keydown', 'wheel'].forEach((ev) => window.addEventListener(ev, () => { guideVer.touched = true; }, { capture: true, passive: true }));
window.__chikusanVer = (v) => {
  v = String(v || ''); if (!/^[0-9]+(\.[0-9]+){1,3}$/.test(v)) return; // 版の字の形だけ受ける
  if (v === GUIDE_VER) { try { sessionStorage.removeItem(GUIDE_VER_KEY); } catch {} return; }
  let tried = ''; try { tried = sessionStorage.getItem(GUIDE_VER_KEY) || ''; } catch { tried = v; }
  if (!guideVer.touched && Date.now() - guideVer.at < 20000 && tried !== v) { try { sessionStorage.setItem(GUIDE_VER_KEY, v); } catch {} location.reload(); return; }
  const note = document.getElementById('ver-note'), t = document.getElementById('ver-note-text'); if (!note || !t) return;
  t.textContent = `新しい版があります（いま ${GUIDE_VER} → 新 ${v}）。読み直すと新しい利用ガイドになります。`; note.hidden = false;
};
function guideVerCheck() { const s = document.createElement('script'); s.src = 'ver.js?t=' + Date.now(); s.async = true; s.onload = s.onerror = () => s.remove(); document.head.append(s); }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') guideVerCheck(); });

window.addEventListener('DOMContentLoaded', () => {
  const box = scroller();
  if (box) {
    box.addEventListener('scroll', () => { window.cancelAnimationFrame(guide.spyTimer); guide.spyTimer = window.requestAnimationFrame(spy); }, { passive: true });
    ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((ev) => box.addEventListener(ev, () => { guide.pinned = ''; }, { passive: true }));
  }
  wireNav();
  const reload = document.getElementById('ver-note-reload'); if (reload) reload.addEventListener('click', () => location.reload());
  guideVerCheck();
  loadGuide();
});
window.addEventListener('hashchange', openFromHash);
