import * as config from '../firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { connectAuthEmulator, deleteUser, getAuth, GoogleAuthProvider, onAuthStateChanged, reauthenticateWithPopup, signInWithPopup, signOut }
  from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { connectFirestoreEmulator, getFirestore } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore-lite.js';
import { now, nowDate, syncClock } from './clock.js?v=2.1.0';
import { createStore, MAX_LENGTH } from './data.js?v=2.1.0';
import { DAY, addDays, dayKey, daysBetween, daysInMonth, fmt, fmtKey, isDayKey, parseDay, partOfDay, unlockFrom } from './dates.js?v=2.1.0';
import { PROMPTS, dailyPromptIndex } from './prompts.js?v=2.1.0';
import { computeStats, monthSeries } from './stats.js?v=2.1.0';
import { monthChart, yearBars } from './charts.js?v=2.1.0';

const $ = id => document.getElementById(id);
const root = document.documentElement;
const SVG_NS = 'http://www.w3.org/2000/svg';

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : String(child));
  }
  return el;
}

function icon(id, cls = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', id === 'envelope' ? '0 0 240 160' : '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', cls);
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

// ───────── 상태 ─────────

const VIEWS = ['today', 'archive', 'stats', 'settings'];
const TITLES = { today: '오늘', archive: '보관함', stats: '통계', settings: '설정' };

const state = {
  user: null,
  entries: [], // 최신 날짜가 앞
  loaded: false,
  loading: false,
  loadError: null,
  saving: false,
  view: null,
  prompt: { index: 0, skip: false, day: null },
  archive: null,
  statsYear: null,
  letters: [],
  letterIndex: 0,
};
const timers = { unlock: 0, midnight: 0, retries: 0 };
let auth = null;
let store = null;

const today = () => dayKey(nowDate());
const todayEntry = () => state.entries.find(e => e.date === today());
const sealedEntries = () => state.entries.filter(e => !e.open).sort((a, b) => a.unlockAt - b.unlockAt);
const openEntries = () => state.entries.filter(e => e.open);
const motionOn = () => root.dataset.motion !== 'off';
const isPhone = () => matchMedia('(max-width: 639px)').matches;

function defaultArchive() {
  const t = today();
  return { mode: 'calendar', month: t.slice(0, 7), selected: t, year: 'all', status: 'all', date: '', sort: 'desc', q: '' };
}
state.archive = defaultArchive();

function whenText(date) {
  return `${fmt.longWeek(date)} ${fmt.time(date)}`;
}

function untilText(unlockAt) {
  if (unlockAt.getTime() <= now()) return '열렸어요';
  const days = daysBetween(today(), dayKey(unlockAt));
  if (days <= 0) return `오늘 ${fmt.time(unlockAt)}`;
  if (days === 1) return `내일 ${fmt.time(unlockAt)}`;
  return `${days}일 남음`;
}

// ───────── 이 기기에만 두는 값 ─────────

const SETTINGS_KEY = 'oyd:settings';
const mqDark = matchMedia('(prefers-color-scheme: dark)');
const mqReduce = matchMedia('(prefers-reduced-motion: reduce)');

function readSettings() {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {}; } catch { return {}; }
}

function writeSettings(patch) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...readSettings(), ...patch })); } catch { /* 저장 공간이 막혀 있으면 이번 방문에만 적용 */ }
  applySettings(patch);
}

function applySettings(patch = {}) {
  const s = { ...readSettings(), ...patch };
  const theme = s.theme === 'dark' || (s.theme !== 'light' && mqDark.matches) ? 'dark' : 'light';
  root.dataset.theme = theme;
  root.dataset.font = ['s', 'm', 'l', 'xl'].includes(s.font) ? s.font : 'm';
  root.dataset.motion = s.motion === 'off' || (s.motion !== 'on' && mqReduce.matches) ? 'off' : 'on';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#1b1915' : '#f5f0e6');
  for (const r of document.querySelectorAll('input[name="theme"]')) r.checked = r.value === (s.theme || 'system');
  for (const r of document.querySelectorAll('input[name="font"]')) r.checked = r.value === root.dataset.font;
  $('motionToggle').checked = motionOn();
  if (state.view === 'stats') renderStats();
  else autoGrow();
}

const readKey = () => `oyd:read:${state.user?.uid}`;
function readSet() {
  try { return new Set(JSON.parse(localStorage.getItem(readKey()) || '[]')); } catch { return new Set(); }
}
function markRead(date) {
  const set = readSet();
  if (set.has(date)) return;
  set.add(date);
  try { localStorage.setItem(readKey(), JSON.stringify([...set].slice(-500))); } catch { /* 표시만 못 남김 */ }
}
const isNew = e => e.open && now() - e.unlockAt.getTime() < 7 * DAY && !readSet().has(e.date);

const draftKey = () => `oyd:draft:${state.user?.uid}`;
function saveDraft() {
  if (!state.user) return;
  const text = $('sentence').value;
  try {
    if (text) sessionStorage.setItem(draftKey(), JSON.stringify({ day: today(), text, index: state.prompt.index, skip: state.prompt.skip }));
    else sessionStorage.removeItem(draftKey());
  } catch { /* 쓰던 글을 못 남기면 화면에만 둠 */ }
}
function restoreDraft() {
  try {
    const d = JSON.parse(sessionStorage.getItem(draftKey()) || 'null');
    if (!d || d.day !== today() || typeof d.text !== 'string') return;
    $('sentence').value = d.text.slice(0, MAX_LENGTH);
    if (Number.isInteger(d.index) && d.index >= 0 && d.index < PROMPTS.length) state.prompt.index = d.index;
    state.prompt.skip = Boolean(d.skip);
  } catch { /* 무시 */ }
}
function clearDraft() {
  try { sessionStorage.removeItem(draftKey()); } catch { /* 무시 */ }
}
const hasDraft = () => Boolean(state.user) && $('sentence').value.trim().length > 0 && !todayEntry();

// ───────── 알림, 확인 창 ─────────

let toastTimer = 0;
function toast(text) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3400);
}

function showMsg(id, text, action) {
  const el = $(id);
  el.textContent = text;
  if (action) el.append(' ', h('button', { type: 'button', class: 'link-btn', text: action.label, onclick: action.run }));
  el.hidden = false;
}
const hideMsg = id => { $(id).hidden = true; };

function ask(title, text, yes = '확인') {
  const dlg = $('askDlg');
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askYes').textContent = yes;
  dlg.showModal();
  return new Promise(resolve => {
    const done = answer => {
      $('askYes').onclick = null;
      $('askNo').onclick = null;
      dlg.onclose = null;
      if (dlg.open) dlg.close();
      resolve(answer);
    };
    $('askYes').onclick = () => done(true);
    $('askNo').onclick = () => done(false);
    dlg.onclose = () => done(false);
  });
}

// 대화 상자 바깥(배경)을 누르면 닫기
for (const dlg of document.querySelectorAll('dialog')) {
  dlg.addEventListener('click', event => {
    if (event.target !== dlg || (dlg.id === 'confirmDlg' && state.saving)) return;
    const box = dlg.querySelector('.dlg-box, .letter');
    const r = box?.getBoundingClientRect();
    if (r && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)) dlg.close();
  });
}

// ───────── 화면 이동 ─────────

function route(byUser = false) {
  if (!state.user) return;
  const hash = location.hash;
  if (hash && !hash.startsWith('#/')) return;
  const name = hash.slice(2).split(/[/?]/)[0];
  show(VIEWS.includes(name) ? name : 'today', byUser);
}

function show(name, byUser = false) {
  const prev = state.view;
  state.view = name;
  for (const section of document.querySelectorAll('[data-view]')) {
    const on = section.dataset.view === name;
    section.hidden = !on;
    if (on && prev !== name && prev !== null && motionOn()) {
      section.classList.remove('view-in');
      void section.offsetWidth;
      section.classList.add('view-in');
    }
  }
  for (const link of document.querySelectorAll('[data-nav]')) {
    if (link.dataset.nav === name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = TITLES[name] ? `${TITLES[name]} · 한 해 뒤의 나에게` : '한 해 뒤의 나에게';
  if (name === 'today') renderToday();
  if (name === 'archive') renderArchive();
  if (name === 'stats') renderStats();
  if (name === 'settings') renderSettings();
  if (prev && prev !== name) {
    window.scrollTo({ top: 0 });
    if (byUser) document.querySelector(`[data-view="${name}"] h1`)?.focus({ preventScroll: true });
  }
  observeReveal();
}

window.addEventListener('hashchange', () => route(true));

function goArchive(patch) {
  Object.assign(state.archive, patch);
  if (location.hash === '#/archive') renderArchive();
  else location.hash = '#/archive';
}

// ───────── 계정 ─────────

const ready = Boolean(config.firebaseConfig?.apiKey && config.firebaseConfig?.projectId
  && config.firebaseConfig?.appId && !String(config.firebaseConfig.apiKey).startsWith('YOUR_'));

const inAppBrowser = /KAKAOTALK|Instagram|NAVER\(inapp|FBAN|FBAV|Line\/|DaumApps|everytimeApp|SamsungBrowser\/.*CrossApp/i.test(navigator.userAgent);

async function login() {
  if (!auth) return;
  hideMsg('loginMsg');
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (error) {
    const code = error?.code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
    console.error(error);
    if (code === 'auth/popup-blocked') showMsg('loginMsg', '로그인 창이 막혔어요. 브라우저에서 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.');
    else if (code === 'auth/network-request-failed') showMsg('loginMsg', '인터넷 연결을 확인한 뒤 다시 눌러 주세요.');
    else if (code === 'auth/unauthorized-domain') showMsg('loginMsg', '이 주소에서는 로그인할 수 없어요. eunyool10.github.io/one-year-diary 에서 열어 주세요.');
    else showMsg('loginMsg', '로그인하지 못했어요. 잠시 뒤 다시 눌러 주세요.');
  }
}

async function logout() {
  closeMenu();
  if (hasDraft() && !(await ask('로그아웃할까요?', '쓰던 편지는 봉인되지 않고 사라져요.', '로그아웃'))) return;
  clearDraft();
  $('sentence').value = '';
  try {
    await signOut(auth);
  } catch (error) {
    console.error(error);
    toast('로그아웃하지 못했어요. 다시 시도해 주세요.');
  }
}

// ───────── 회원 탈퇴 ─────────

let leaving = false;

function openLeave() {
  if (!state.user || leaving) return;
  hideMsg('leaveMsg');
  $('leaveCheck').checked = false;
  $('leaveYes').disabled = true;
  $('leaveYes').textContent = '모두 지우고 탈퇴';
  $('leaveNo').disabled = false;
  $('leaveDlg').showModal();
}

async function leave() {
  const user = auth?.currentUser;
  if (!user || leaving || !$('leaveCheck').checked) return;
  leaving = true;
  hideMsg('leaveMsg');
  $('leaveYes').disabled = true;
  $('leaveNo').disabled = true;
  $('leaveYes').textContent = '본인 확인 중';
  try {
    const provider = new GoogleAuthProvider();
    if (user.email) provider.setCustomParameters({ login_hint: user.email });
    await reauthenticateWithPopup(user, provider);
    await user.getIdToken(true);
    $('leaveYes').textContent = '지우는 중';
    await store.removeAll(user.uid);
    clearDraft();
    try { localStorage.removeItem(`oyd:read:${user.uid}`); } catch { /* 저장 공간이 막혀 있음 */ }
    await deleteUser(user);
    $('leaveDlg').close();
    toast('편지와 계정을 모두 지웠어요.');
  } catch (error) {
    const code = error?.code || '';
    if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') {
      console.error(error);
      showMsg('leaveMsg', code === 'auth/popup-blocked' ? '로그인 창이 막혔어요. 브라우저에서 이 사이트의 팝업을 허용한 뒤 다시 눌러 주세요.'
        : code === 'auth/user-mismatch' ? '지금 로그인한 계정과 같은 Google 계정을 골라 주세요.'
          : '다 지우지 못했어요. 다시 누르면 남은 것부터 이어서 지워요.');
      if (auth.currentUser) load();
    }
  } finally {
    leaving = false;
    $('leaveYes').textContent = '모두 지우고 탈퇴';
    $('leaveYes').disabled = !$('leaveCheck').checked;
    $('leaveNo').disabled = false;
  }
}

$('leaveOpen').addEventListener('click', openLeave);
$('leaveNo').addEventListener('click', () => $('leaveDlg').close());
$('leaveCheck').addEventListener('change', event => { $('leaveYes').disabled = !event.target.checked; });
$('leaveYes').addEventListener('click', leave);
$('leaveDlg').addEventListener('cancel', event => { if (leaving) event.preventDefault(); });

function avatarInto(el, user) {
  el.textContent = '';
  const fallback = () => {
    el.textContent = (user.displayName || user.email || '나').trim().charAt(0).toUpperCase();
  };
  if (typeof user.photoURL === 'string' && user.photoURL.startsWith('https://')) {
    const img = h('img', { src: user.photoURL, alt: '', referrerpolicy: 'no-referrer', loading: 'lazy' });
    img.addEventListener('error', fallback, { once: true });
    el.append(img);
  } else fallback();
}

function renderAccount() {
  const user = state.user;
  if (!user) return;
  avatarInto($('avatar'), user);
  avatarInto($('avatarLg'), user);
  $('menuName').textContent = user.displayName || '이름 없음';
  $('menuEmail').textContent = user.email || '';
  $('setName').textContent = user.displayName || '이름 없음';
  $('setEmail').textContent = user.email || '';
  const status = state.loadError ? '연결 문제로 불러오지 못했어요' : state.loading || !state.loaded ? '편지함을 불러오는 중' : 'Google 계정으로 로그인됨 · 동기화됨';
  $('menuStatus').textContent = status;
  $('accountMenu').classList.toggle('has-problem', Boolean(state.loadError));
}

function openMenu() {
  $('accountMenu').hidden = false;
  $('accountBtn').setAttribute('aria-expanded', 'true');
}
function closeMenu() {
  $('accountMenu').hidden = true;
  $('accountBtn').setAttribute('aria-expanded', 'false');
}
$('accountBtn').addEventListener('click', event => {
  event.stopPropagation();
  if ($('accountMenu').hidden) openMenu();
  else closeMenu();
});
document.addEventListener('click', event => {
  if (!$('accountMenu').hidden && !event.target.closest('.account')) closeMenu();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('accountMenu').hidden) {
    closeMenu();
    $('accountBtn').focus();
  }
});
for (const el of document.querySelectorAll('[data-close-menu]')) el.addEventListener('click', closeMenu);
for (const el of document.querySelectorAll('[data-action="login"]')) el.addEventListener('click', login);
for (const el of document.querySelectorAll('[data-action="logout"]')) el.addEventListener('click', logout);
document.querySelector('[data-action="copy-link"]').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    toast('주소를 복사했어요.');
  } catch {
    toast(location.href);
  }
});

// ───────── 불러오기와 편지 열기 ─────────

async function load() {
  const uid = state.user?.uid;
  if (!uid) return;
  state.loading = true;
  state.loadError = null;
  renderAll();
  try {
    const entries = await store.loadDays(uid);
    if (state.user?.uid !== uid) return;
    state.entries = entries;
    state.loaded = true;
    state.loading = false;
    renderAll();
    await openDue(false);
  } catch (error) {
    if (state.user?.uid !== uid) return;
    console.error(error);
    state.loadError = error;
  } finally {
    if (state.user?.uid === uid) {
      state.loading = false;
      renderAll();
      schedule();
    }
  }
}

async function openDue(announce) {
  const uid = state.user?.uid;
  if (!uid || !state.loaded) return [];
  try {
    const opened = await store.openDue(uid, state.entries);
    if (state.user?.uid !== uid) return [];
    if (opened.length) {
      renderAll();
      if (announce) toast(opened.length > 1 ? `1년 전의 편지 ${opened.length}통이 도착했어요.` : '1년 전의 편지가 도착했어요.');
    }
    return opened;
  } catch (error) {
    console.warn(error);
    return [];
  }
}

function schedule() {
  clearTimeout(timers.unlock);
  clearTimeout(timers.midnight);
  if (!state.user) return;
  const t = now();
  const pending = state.entries.filter(e => !e.open);
  const refused = pending.some(e => e.unlockAt.getTime() <= t);
  const next = pending.filter(e => e.unlockAt.getTime() > t).sort((a, b) => a.unlockAt - b.unlockAt)[0];
  let delay = null;
  // 기기 시계로는 지났지만 서버가 아직이라고 하면 1분 뒤 다시 물어봅니다.
  if (refused && timers.retries < 30) {
    timers.retries += 1;
    delay = 60_000;
  }
  if (next) {
    const until = next.unlockAt.getTime() - t + 2000;
    delay = delay == null ? until : Math.min(delay, until);
  }
  if (delay != null && delay < 2 ** 31 - 1) {
    timers.unlock = setTimeout(async () => {
      await openDue(true);
      schedule();
    }, delay);
  }
  const n = nowDate();
  const midnight = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1, 0, 0, 2);
  timers.midnight = setTimeout(() => {
    onNewDay();
    schedule();
  }, midnight - n);
}

function onNewDay() {
  const t = today();
  if (state.prompt.day !== t) {
    if (!$('sentence').value.trim()) state.prompt = { index: dailyPromptIndex(t), skip: false, day: t };
    else state.prompt.day = t;
  }
  renderAll();
}

document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !state.user) return;
  if (state.prompt.day !== today()) onNewDay();
  await openDue(true);
  schedule();
});

setInterval(() => {
  if (!state.user || document.visibilityState !== 'visible') return;
  if (state.prompt.day !== today()) onNewDay();
  else if (state.view === 'today') {
    renderCapsule();
    renderSheetNote();
  }
}, 30_000);

// ───────── 그리기 ─────────

function renderAll() {
  $('topDate').textContent = fmt.monthDayWeek(nowDate());
  $('topDate').setAttribute('datetime', today());
  renderAccount();
  if (!state.user) return;
  renderToday();
  if (state.view === 'archive') renderArchive();
  if (state.view === 'stats') renderStats();
  if (state.view === 'settings') renderSettings();
}

function greeting(date, done) {
  if (done) return '오늘의 마음은 잘 넣어 두었어요.';
  const hour = date.getHours();
  if (hour >= 5 && hour < 11) return '좋은 아침이에요. 오늘은 어떤 하루가 될까요?';
  if (hour >= 11 && hour < 17) return '오늘의 당신은 어떤 하루를 보내고 있나요?';
  return '오늘의 당신은 어떤 하루를 보냈나요?';
}

function renderToday() {
  const date = nowDate();
  const key = dayKey(date);
  const done = todayEntry();
  $('greetDate').textContent = `${fmt.longWeek(date)} · ${partOfDay(date)}`;
  $('greetTitle').textContent = greeting(date, Boolean(done));

  let sub = '';
  if (state.loaded) {
    const s = computeStats(state.entries.map(e => e.date), key);
    if (!s.total) sub = '첫 편지를 써 볼까요? 오늘 쓴 편지는 1년 뒤 오늘 열려요.';
    else if (done && s.current > 1) sub = `${s.current}일째 이어서 쓰고 있어요.`;
    else if (!done && s.current > 0) sub = `어제까지 ${s.current}일 이어서 썼어요. 오늘도 이어 볼까요?`;
    else sub = `지금까지 ${s.total}통을 봉인했어요.`;
  }
  $('greetSub').textContent = sub;

  if (state.loadError) showMsg('loadMsg', '편지함을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.', { label: '다시 시도', run: load });
  else hideMsg('loadMsg');

  const sealing = $('letterForm').classList.contains('is-sealing');
  $('letterForm').hidden = Boolean(done) && !sealing;
  $('sheetActions').hidden = Boolean(done) && !sealing;
  $('doneBox').hidden = !done;
  if (done) $('doneOpen').textContent = `${whenText(done.unlockAt)}에 열려요.`;

  $('sheetDate').textContent = fmt.dots(date);
  $('sheetDate').setAttribute('datetime', key);
  $('sign').textContent = `${fmt.long(date)}의 나`;
  renderPrompt();
  updateCount();
  renderSheetNote();
  renderArrivals();
  renderCapsule();
}

function renderPrompt() {
  const skip = state.prompt.skip;
  $('promptBox').classList.toggle('is-skipped', skip);
  $('promptText').textContent = skip ? '주제 없이 자유롭게 써요.' : PROMPTS[state.prompt.index];
  $('promptNext').hidden = skip;
  $('promptSkip').textContent = skip ? '주제 보기' : '주제 없이 쓰기';
}

function canSeal() {
  return state.loaded && !state.saving && !todayEntry() && $('sentence').value.trim().length > 0;
}

function updateCount() {
  const n = $('sentence').value.length;
  $('count').textContent = `${n} / ${MAX_LENGTH}`;
  $('meter').style.width = `${Math.min(100, (n / MAX_LENGTH) * 100)}%`;
  $('letterForm').classList.toggle('has-text', n > 0);
  $('letterForm').classList.toggle('is-near', n >= MAX_LENGTH - 20);
  $('sealBtn').disabled = !canSeal();
}

function renderSheetNote() {
  const note = $('sheetNote');
  note.classList.remove('is-warn');
  if (state.loadError) note.textContent = '편지함을 불러온 뒤에 봉인할 수 있어요.';
  else if (!state.loaded) note.textContent = '편지함을 확인하는 중이에요.';
  else note.textContent = `봉인하면 ${fmt.long(unlockFrom(now()))} ${fmt.time(unlockFrom(now()))}쯤 열려요.`;
}

function autoGrow() {
  const field = $('sentence');
  if (field.offsetParent === null) return;
  field.style.height = 'auto';
  const line = parseFloat(getComputedStyle(field).lineHeight) || 36;
  const lines = Math.max(4, Math.ceil((field.scrollHeight - 2) / line));
  field.style.height = `${lines * line}px`;
}

function renderArrivals() {
  const host = $('arrivals');
  host.textContent = '';
  const fresh = openEntries().filter(isNew).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!fresh.length) return;
  const first = fresh[0];
  const title = fresh.length > 1 ? `${fmtKey.long(first.date)}의 편지 외 ${fresh.length - 1}통` : `${fmtKey.long(first.date)}의 내가 보낸 편지`;
  host.append(h('section', { class: 'arrival', 'aria-labelledby': 'arrivalTitle' },
    icon('envelope', 'arrival-env'),
    h('div', { class: 'arrival-copy' },
      h('p', { class: 'arrival-kicker', id: 'arrivalTitle', text: fresh.length > 1 ? `편지 ${fresh.length}통이 도착했어요` : '편지가 도착했어요' }),
      h('p', { class: 'arrival-title serif', text: title })),
    h('button', { type: 'button', class: 'btn btn-seal', text: '편지 열기', onclick: () => readLetter(first, true) })));
}

function renderCapsule() {
  const body = $('capsuleBody');
  body.textContent = '';
  if (!state.loaded) {
    body.append(h('p', { class: 'muted', text: state.loadError ? '편지함을 불러오지 못했어요.' : '편지함을 불러오는 중이에요.' }));
    return;
  }
  const sealed = sealedEntries();
  const opened = openEntries().sort((a, b) => b.unlockAt - a.unlockAt);
  body.append(h('dl', { class: 'figures' },
    h('div', {}, h('dt', { text: '봉인된 편지' }), h('dd', {}, String(sealed.length), h('small', { text: '통' }))),
    h('div', {}, h('dt', { text: '도착한 편지' }), h('dd', {}, String(opened.length), h('small', { text: '통' })))));

  if (sealed.length) {
    const next = sealed[0];
    const start = new Date(next.unlockAt);
    start.setFullYear(start.getFullYear() - 1);
    const progress = Math.min(1, Math.max(0, (now() - start) / (next.unlockAt - start)));
    const bar = h('i');
    bar.style.width = `${(progress * 100).toFixed(1)}%`;
    body.append(h('section', { class: 'next' },
      h('p', { class: 'label' }, icon('i-lock'), '다음에 열리는 편지'),
      h('p', { class: 'next-date serif', text: fmt.longWeek(next.unlockAt) }),
      h('p', { class: 'next-meta', text: `${fmtKey.long(next.date)}에 쓴 편지 · ${untilText(next.unlockAt)}` }),
      h('div', { class: 'track', role: 'img', 'aria-label': `1년 중 ${Math.round(progress * 100)}% 지남` }, bar),
      h('div', { class: 'track-cap' }, h('span', { text: '봉인' }), h('span', { text: '도착' }))));

    const rows = sealed.slice(0, 5).map(e => h('li', {},
      h('span', { class: 'row-main' }, h('span', { text: `${fmtKey.dots(e.date)}에 씀` }), h('small', { text: `${fmt.long(e.unlockAt)} 열림` })),
      h('span', { class: 'row-side', text: untilText(e.unlockAt) })));
    body.append(h('section', { class: 'capsule-list' },
      h('h3', { class: 'label', text: '봉인된 편지' }),
      h('ol', { class: 'rows' }, rows),
      sealed.length > 5 && h('button', { type: 'button', class: 'link-btn', text: `봉인된 편지 ${sealed.length}통 모두 보기`, onclick: () => goArchive({ mode: 'list', status: 'sealed', year: 'all', date: '', q: '' }) })));
  } else {
    body.append(h('p', { class: 'capsule-empty', text: '아직 봉인된 편지가 없어요. 오늘 쓴 편지는 1년 뒤 오늘 이곳에서 열려요.' }));
  }

  if (opened.length) {
    const rows = opened.slice(0, 3).map(e => h('li', {},
      h('span', { class: 'row-main' }, h('span', { text: `${fmtKey.dots(e.date)}의 편지` }), h('small', { text: isNew(e) ? '새 편지' : `${fmt.long(e.unlockAt)} 도착` })),
      h('button', { type: 'button', class: 'link-btn', text: '읽기', onclick: () => readLetter(e) })));
    body.append(h('section', { class: 'capsule-list' },
      h('h3', { class: 'label', text: '도착한 편지' }),
      h('ol', { class: 'rows' }, rows),
      opened.length > 3 && h('button', { type: 'button', class: 'link-btn', text: '도착한 편지 모두 보기', onclick: () => goArchive({ mode: 'list', status: 'open', year: 'all', date: '', q: '' }) })));
  } else if (sealed.length) {
    body.append(h('p', { class: 'capsule-foot', text: `첫 편지는 ${fmt.long(sealed[0].unlockAt)}에 도착해요.` }));
  }
}

// ───────── 쓰기와 봉인 ─────────

const field = $('sentence');
field.addEventListener('input', () => {
  updateCount();
  autoGrow();
  saveDraft();
});
field.addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    requestSeal();
  }
});
field.addEventListener('focus', () => {
  root.classList.add('typing');
  if (isPhone()) setTimeout(() => field.scrollIntoView({ block: 'center', behavior: motionOn() ? 'smooth' : 'auto' }), 280);
});
field.addEventListener('blur', () => root.classList.remove('typing'));
window.visualViewport?.addEventListener('resize', () => {
  root.classList.toggle('kb-open', window.visualViewport.height < window.innerHeight * 0.78);
});

$('promptNext').addEventListener('click', () => {
  state.prompt.index = (state.prompt.index + 1) % PROMPTS.length;
  renderPrompt();
  saveDraft();
});
$('promptSkip').addEventListener('click', () => {
  state.prompt.skip = !state.prompt.skip;
  renderPrompt();
  saveDraft();
});
$('letterForm').addEventListener('submit', event => {
  event.preventDefault();
  requestSeal();
});
$('sealBtn').addEventListener('click', requestSeal);

window.addEventListener('beforeunload', event => {
  if (!hasDraft()) return;
  event.preventDefault();
  event.returnValue = '';
});

function requestSeal() {
  if (!state.loaded || state.saving || todayEntry()) return;
  const text = field.value.trim();
  if (!text) {
    field.focus();
    return;
  }
  if (text.length > MAX_LENGTH) {
    toast(`${MAX_LENGTH}자까지 쓸 수 있어요.`);
    return;
  }
  const unlock = unlockFrom(now());
  const prompt = state.prompt.skip ? null : PROMPTS[state.prompt.index];
  $('confirmPrompt').hidden = !prompt;
  $('confirmPrompt').textContent = prompt ? `오늘의 주제 · ${prompt}` : '';
  $('confirmText').textContent = text;
  $('confirmOpen').textContent = `${whenText(unlock)}쯤`;
  hideMsg('confirmMsg');
  $('confirmDlg').showModal();
}

function setSaving(on) {
  state.saving = on;
  $('confirmSeal').disabled = on;
  $('confirmCancel').disabled = on;
  $('confirmSeal').textContent = on ? '봉인하는 중…' : '봉인하기';
  updateCount();
}

$('confirmCancel').addEventListener('click', () => $('confirmDlg').close());
$('confirmDlg').addEventListener('cancel', event => {
  if (state.saving) event.preventDefault();
});
$('confirmSeal').addEventListener('click', seal);

async function seal() {
  if (state.saving) return;
  const uid = state.user?.uid;
  const text = field.value.trim();
  const day = today();
  if (!uid || !text || text.length > MAX_LENGTH) return;
  if (state.entries.some(e => e.date === day)) {
    $('confirmDlg').close();
    renderToday();
    return;
  }
  if (!navigator.onLine) {
    showMsg('confirmMsg', '인터넷에 연결되어 있지 않아요. 연결한 뒤 다시 눌러 주세요.');
    return;
  }
  hideMsg('confirmMsg');
  setSaving(true);
  const slow = setTimeout(() => showMsg('confirmMsg', '연결이 느려요. 조금만 기다려 주세요.'), 8000);
  try {
    const prompt = state.prompt.skip ? null : PROMPTS[state.prompt.index];
    const entry = await store.seal(uid, day, text, prompt);
    if (state.user?.uid !== uid) return;
    state.entries = [entry, ...state.entries.filter(e => e.date !== day)].sort((a, b) => (a.date < b.date ? 1 : -1));
    clearDraft();
    clearTimeout(slow);
    $('confirmDlg').close();
    await playSeal();
    field.value = '';
    renderAll();
    schedule();
    $('doneBox').focus({ preventScroll: true });
    toast('오늘의 편지를 봉인했어요.');
  } catch (error) {
    console.error(error);
    clearTimeout(slow);
    if (error?.code === 'permission-denied') {
      try {
        const fresh = await store.loadDays(uid);
        if (state.user?.uid === uid) state.entries = fresh;
      } catch { /* 아래 안내로 충분 */ }
      if (todayEntry()) {
        $('confirmDlg').close();
        clearDraft();
        field.value = '';
        renderAll();
        toast('오늘의 편지는 이미 봉인돼 있어요. 다른 기기에서 먼저 봉인했을 수 있어요.');
      } else {
        showMsg('confirmMsg', '봉인하지 못했어요. 기기의 날짜와 시간이 맞는지 확인한 뒤 다시 눌러 주세요.');
      }
    } else if (error?.code === 'unavailable' || error?.code === 'deadline-exceeded') {
      showMsg('confirmMsg', '연결이 끊겨 봉인하지 못했어요. 다시 눌러 주세요.');
    } else {
      showMsg('confirmMsg', '봉인하지 못했어요. 잠시 뒤 다시 눌러 주세요.');
    }
  } finally {
    setSaving(false);
  }
}

function playSeal() {
  if (!motionOn()) return Promise.resolve();
  const form = $('letterForm');
  const actions = $('sheetActions');
  return new Promise(resolve => {
    form.classList.add('is-sealing');
    actions.classList.add('is-sealing');
    setTimeout(() => {
      form.classList.remove('is-sealing');
      actions.classList.remove('is-sealing');
      $('doneBox').classList.add('is-new');
      setTimeout(() => $('doneBox').classList.remove('is-new'), 1600);
      resolve();
    }, 560);
  });
}

// ───────── 편지 읽기 ─────────

function readLetter(entry, withEnvelope = false) {
  const list = openEntries().sort((a, b) => (a.date < b.date ? -1 : 1));
  state.letters = list;
  state.letterIndex = Math.max(0, list.indexOf(entry));
  fillLetter();
  const dlg = $('letterDlg');
  const play = withEnvelope && motionOn();
  $('letterStage').hidden = !play;
  dlg.classList.remove('is-opening');
  $('letterBody').classList.toggle('is-waiting', play);
  if (!dlg.open) dlg.showModal();
  if (play) {
    void dlg.offsetWidth;
    dlg.classList.add('is-opening');
    setTimeout(() => {
      $('letterStage').hidden = true;
      $('letterBody').classList.remove('is-waiting');
      dlg.classList.remove('is-opening');
    }, 1750);
  }
}

function fillLetter() {
  const entry = state.letters[state.letterIndex];
  if (!entry) return;
  const letter = entry.letter;
  $('letterFrom').textContent = `${fmtKey.long(entry.date)}의 내가 보낸 편지`;
  $('letterPrompt').hidden = !letter.prompt;
  $('letterPrompt').textContent = letter.prompt ? `그날의 주제 · ${letter.prompt}` : '';
  $('letterText').textContent = letter.text;
  $('letterSign').textContent = `${fmtKey.long(entry.date)}의 나`;
  $('letterWritten').textContent = letter.createdAt ? `${fmt.dots(letter.createdAt)} ${fmt.time(letter.createdAt)}` : fmtKey.dots(entry.date);
  $('letterOpened').textContent = `${fmt.dots(entry.unlockAt)} ${fmt.time(entry.unlockAt)}`;
  const many = state.letters.length > 1;
  $('letterPrev').hidden = !many;
  $('letterNext').hidden = !many;
  $('letterPos').hidden = !many;
  $('letterPos').textContent = `${state.letterIndex + 1} / ${state.letters.length}`;
  $('letterPrev').disabled = state.letterIndex === 0;
  $('letterNext').disabled = state.letterIndex === state.letters.length - 1;
  markRead(entry.date);
}

$('letterPrev').addEventListener('click', () => {
  if (state.letterIndex > 0) {
    state.letterIndex -= 1;
    fillLetter();
  }
});
$('letterNext').addEventListener('click', () => {
  if (state.letterIndex < state.letters.length - 1) {
    state.letterIndex += 1;
    fillLetter();
  }
});
document.querySelector('#letterDlg [data-close]').addEventListener('click', () => $('letterDlg').close());
$('letterDlg').addEventListener('close', () => {
  $('letterStage').hidden = true;
  $('letterBody').classList.remove('is-waiting');
  $('letterDlg').classList.remove('is-opening');
  renderAll();
  // 편지를 연 버튼이 사라졌으면(도착 알림) 지금 화면의 제목으로 돌아간다
  if (!document.activeElement || document.activeElement === document.body) {
    document.querySelector(`[data-view="${state.view}"] h1`)?.focus({ preventScroll: true });
  }
});

// ───────── 보관함 ─────────

function filtersActive() {
  const a = state.archive;
  return a.year !== 'all' || a.status !== 'all' || Boolean(a.date) || Boolean(a.q.trim());
}

function filtered() {
  const a = state.archive;
  const q = a.q.trim().toLowerCase();
  return state.entries.filter(e => (a.year === 'all' || e.date.startsWith(`${a.year}-`))
    && (a.status === 'all' || (a.status === 'open') === e.open)
    && (!a.date || e.date === a.date)
    && (!q || (e.open && (e.letter.text.toLowerCase().includes(q) || (e.letter.prompt || '').toLowerCase().includes(q)))));
}

function syncFilters() {
  const a = state.archive;
  const years = [...new Set(state.entries.map(e => e.date.slice(0, 4)))].sort().reverse();
  const select = $('fYear');
  const wanted = ['all', ...years].join(',');
  if (select.dataset.years !== wanted) {
    select.textContent = '';
    select.append(h('option', { value: 'all', text: '전체' }), ...years.map(y => h('option', { value: y, text: `${y}년` })));
    select.dataset.years = wanted;
  }
  if (a.year !== 'all' && !years.includes(a.year)) a.year = 'all';
  select.value = a.year;
  $('fStatus').value = a.status;
  $('fSort').value = a.sort;
  $('fDate').value = a.date;
  $('fDate').max = today();
  $('fDate').min = state.entries.at(-1)?.date ?? today();
  if (document.activeElement !== $('fQuery')) $('fQuery').value = a.q;
  $('filters').classList.toggle('is-list', a.mode === 'list');
  $('fReset').hidden = !filtersActive();
  $('fNote').hidden = !a.q.trim();
  for (const tab of document.querySelectorAll('[data-mode]')) {
    const on = tab.dataset.mode === a.mode;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
}

function renderArchive() {
  const a = state.archive;
  syncFilters();
  const sealedCount = state.entries.filter(e => !e.open).length;
  $('archiveSub').textContent = !state.loaded
    ? (state.loadError ? '편지함을 불러오지 못했어요.' : '편지함을 불러오는 중이에요.')
    : state.entries.length ? `모두 ${state.entries.length}통 · 봉인 ${sealedCount}통 · 열림 ${state.entries.length - sealedCount}통` : '아직 편지가 없어요.';
  const body = $('archiveBody');
  body.textContent = '';
  if (!state.loaded) return;
  const list = filtered();
  body.append(a.mode === 'calendar' ? renderCalendar(list) : renderTimeline(list));
}

for (const tab of document.querySelectorAll('[data-mode]')) {
  tab.addEventListener('click', () => {
    state.archive.mode = tab.dataset.mode;
    renderArchive();
  });
  tab.addEventListener('keydown', event => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    state.archive.mode = state.archive.mode === 'calendar' ? 'list' : 'calendar';
    renderArchive();
    document.querySelector(`[data-mode="${state.archive.mode}"]`).focus();
  });
}

$('fYear').addEventListener('change', event => {
  const a = state.archive;
  a.year = event.target.value;
  if (a.year !== 'all') {
    const latest = state.entries.find(e => e.date.startsWith(`${a.year}-`));
    if (latest) {
      a.month = latest.date.slice(0, 7);
      a.selected = latest.date;
    }
  }
  renderArchive();
});
$('fStatus').addEventListener('change', event => {
  state.archive.status = event.target.value;
  renderArchive();
});
$('fSort').addEventListener('change', event => {
  state.archive.sort = event.target.value === 'asc' ? 'asc' : 'desc';
  renderArchive();
});
$('fDate').addEventListener('change', event => {
  const a = state.archive;
  a.date = isDayKey(event.target.value) ? event.target.value : '';
  if (a.date) {
    a.month = a.date.slice(0, 7);
    a.selected = a.date;
  }
  renderArchive();
});
let queryTimer = 0;
$('fQuery').addEventListener('input', event => {
  clearTimeout(queryTimer);
  queryTimer = setTimeout(() => {
    state.archive.q = event.target.value.slice(0, 40);
    renderArchive();
  }, 160);
});
$('filters').addEventListener('submit', event => event.preventDefault());
function resetFilters() {
  Object.assign(state.archive, { year: 'all', status: 'all', date: '', q: '' });
  $('fQuery').value = '';
  renderArchive();
}
$('filters').addEventListener('reset', event => {
  event.preventDefault();
  resetFilters();
});

function renderCalendar(list) {
  const a = state.archive;
  const t = today();
  const marks = new Map(list.map(e => [e.date, e]));
  const [year, month] = a.month.split('-').map(Number);
  const startDow = new Date(year, month - 1, 1, 12).getDay();
  const total = daysInMonth(year, month);
  const oldest = state.entries.at(-1)?.date ?? t;
  const minMonth = (oldest < t ? oldest : t).slice(0, 7);
  const maxMonth = t.slice(0, 7);

  const move = step => {
    const d = new Date(year, month - 1 + step, 1, 12);
    a.month = dayKey(d).slice(0, 7);
    renderArchive();
  };
  const head = h('div', { class: 'cal-head' },
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '이전 달', disabled: a.month <= minMonth, onclick: () => move(-1) }, icon('i-left')),
    h('h2', { class: 'cal-title serif', 'aria-live': 'polite', text: `${year}년 ${month}월` }),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': '다음 달', disabled: a.month >= maxMonth, onclick: () => move(1) }, icon('i-right')),
    h('button', { type: 'button', class: 'link-btn cal-today', text: '오늘', onclick: () => {
      a.month = t.slice(0, 7);
      a.selected = t;
      renderArchive();
    } }));

  const select = key => {
    a.selected = key;
    if (key.slice(0, 7) !== a.month && key.slice(0, 7) >= minMonth && key.slice(0, 7) <= maxMonth) a.month = key.slice(0, 7);
    renderArchive();
    document.querySelector(`.cal-day[data-day="${key}"]`)?.focus();
  };

  const rows = [];
  let cells = [];
  for (let i = 0; i < startDow; i += 1) cells.push(h('td', { class: 'cal-empty' }));
  for (let d = 1; d <= total; d += 1) {
    const key = `${a.month}-${String(d).padStart(2, '0')}`;
    const entry = marks.get(key);
    const weekday = fmt.weekdayShort(parseDay(key));
    const label = `${month}월 ${d}일 ${weekday}요일${entry ? (entry.open ? ', 열린 편지' : ', 봉인된 편지') : ''}${key === t ? ', 오늘' : ''}`;
    const classes = ['cal-day'];
    if (key === t) classes.push('is-today');
    if (key === a.selected) classes.push('is-selected');
    if (key > t) classes.push('is-future');
    if (entry) classes.push(entry.open ? 'has-open' : 'has-sealed');
    const focusable = a.selected.slice(0, 7) === a.month ? key === a.selected : d === 1;
    const button = h('button', {
      type: 'button', class: classes.join(' '), 'data-day': key, 'aria-label': label,
      'aria-pressed': String(key === a.selected), tabindex: focusable ? '0' : '-1',
      onclick: () => select(key),
      onkeydown: event => {
        const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        if (!(event.key in steps)) return;
        event.preventDefault();
        const next = addDays(key, steps[event.key]);
        if (next.slice(0, 7) < minMonth || next.slice(0, 7) > maxMonth) return;
        select(next);
      },
    }, h('span', { class: 'num', text: String(d) }), h('i', { class: 'mk', 'aria-hidden': 'true' }));
    cells.push(h('td', {}, button));
    if (cells.length === 7) {
      rows.push(h('tr', {}, cells));
      cells = [];
    }
  }
  if (cells.length) {
    while (cells.length < 7) cells.push(h('td', { class: 'cal-empty' }));
    rows.push(h('tr', {}, cells));
  }

  const grid = h('table', { class: 'cal-grid', 'aria-label': `${year}년 ${month}월 달력` },
    h('thead', {}, h('tr', {}, ['일', '월', '화', '수', '목', '금', '토'].map(w => h('th', { scope: 'col', text: w })))),
    h('tbody', {}, rows));

  const legend = h('p', { class: 'cal-legend' },
    h('span', {}, h('i', { class: 'mk mk-open', 'aria-hidden': 'true' }), '열린 편지'),
    h('span', {}, h('i', { class: 'mk mk-sealed', 'aria-hidden': 'true' }), '봉인된 편지'),
    h('span', {}, h('i', { class: 'mk mk-today', 'aria-hidden': 'true' }), '오늘'));

  return h('div', { class: 'cal-wrap' }, h('div', { class: 'cal' }, head, grid, legend), dayDetail(a.selected));
}

function dayDetail(key) {
  const entry = state.entries.find(e => e.date === key);
  const box = h('section', { class: 'day-detail', 'aria-live': 'polite' }, h('h3', { class: 'serif', text: fmtKey.longWeek(key) }));
  if (entry?.open) {
    box.append(
      h('p', { class: 'status is-open', text: `열린 편지 · ${fmt.long(entry.unlockAt)}에 열림` }),
      entry.letter.prompt && h('p', { class: 'detail-prompt', text: `그날의 주제 · ${entry.letter.prompt}` }),
      h('p', { class: 'detail-text serif', text: entry.letter.text }),
      h('button', { type: 'button', class: 'btn btn-line btn-sm', text: '편지로 읽기', onclick: () => readLetter(entry) }));
  } else if (entry) {
    box.append(
      h('p', { class: 'status is-sealed' }, icon('i-lock'), '봉인된 편지'),
      h('dl', { class: 'detail-facts' },
        h('div', {}, h('dt', { text: '열리는 날' }), h('dd', { text: whenText(entry.unlockAt) })),
        h('div', {}, h('dt', { text: '남은 기간' }), h('dd', { text: untilText(entry.unlockAt) }))),
      h('p', { class: 'muted', text: '열리는 날까지는 나도 읽을 수 없어요.' }));
  } else if (key === today()) {
    box.append(h('p', { text: '오늘은 아직 편지를 쓰지 않았어요.' }), h('a', { class: 'btn btn-seal btn-sm', href: '#/today', text: '오늘의 편지 쓰기' }));
  } else if (key > today()) {
    box.append(h('p', { class: 'muted', text: '아직 오지 않은 날이에요.' }));
  } else {
    box.append(h('p', { class: 'muted', text: '이 날은 편지가 없어요.' }));
  }
  return box;
}

function highlight(text, q) {
  const frag = document.createDocumentFragment();
  const needle = q.trim().toLowerCase();
  if (!needle) {
    frag.append(text);
    return frag;
  }
  const lower = text.toLowerCase();
  let from = 0;
  let at = lower.indexOf(needle);
  while (at !== -1) {
    frag.append(text.slice(from, at), h('mark', { text: text.slice(at, at + needle.length) }));
    from = at + needle.length;
    at = lower.indexOf(needle, from);
  }
  frag.append(text.slice(from));
  return frag;
}

function renderTimeline(list) {
  const a = state.archive;
  if (!list.length) {
    if (!state.entries.length) {
      return h('div', { class: 'empty' },
        h('p', { class: 'serif', text: '아직 편지가 없어요.' }),
        h('p', { text: '오늘 첫 편지를 봉인하면 이곳에 날짜순으로 쌓여요.' }),
        h('a', { class: 'btn btn-seal', href: '#/today', text: '오늘의 편지 쓰기' }));
    }
    return h('div', { class: 'empty' },
      h('p', { class: 'serif', text: '조건에 맞는 편지가 없어요.' }),
      h('button', { type: 'button', class: 'btn btn-line', text: '조건 지우기', onclick: resetFilters }));
  }
  const sorted = [...list].sort((x, y) => (a.sort === 'asc' ? (x.date < y.date ? -1 : 1) : (x.date < y.date ? 1 : -1)));
  const groups = new Map();
  for (const e of sorted) {
    const m = e.date.slice(0, 7);
    if (!groups.has(m)) groups.set(m, []);
    groups.get(m).push(e);
  }
  const wrap = h('div', { class: 'timeline' }, h('p', { class: 'tl-count', text: filtersActive() ? `찾은 편지 ${list.length}통` : `${list.length}통` }));
  for (const [m, items] of groups) {
    wrap.append(h('section', { class: 'tl-group' },
      h('h3', { class: 'tl-month' }, fmt.month(parseDay(`${m}-01`)), h('span', { text: `${items.length}통` })),
      h('ol', { class: 'tl-list' }, items.map(e => {
        const d = parseDay(e.date);
        const main = h('div', { class: 'tl-main' });
        if (e.open) {
          main.append(h('p', { class: 'tl-status', text: `열린 편지 · ${fmt.dots(e.unlockAt)} 도착${isNew(e) ? ' · 새 편지' : ''}` }));
          if (e.letter.prompt) main.append(h('p', { class: 'tl-prompt' }, '그날의 주제 · ', highlight(e.letter.prompt, a.q)));
          main.append(h('p', { class: 'tl-text serif' }, highlight(e.letter.text, a.q)));
        } else {
          main.append(
            h('p', { class: 'tl-status' }, icon('i-lock'), `봉인된 편지 · ${fmt.dots(e.unlockAt)} ${fmt.time(e.unlockAt)} 열림`),
            h('p', { class: 'tl-sealed', text: '열리는 날까지 볼 수 없어요.' }));
        }
        return h('li', { class: `tl-item ${e.open ? 'is-open' : 'is-sealed'}` },
          h('div', { class: 'tl-date' }, h('b', { text: String(d.getDate()) }), h('span', { text: fmt.weekdayShort(d) })),
          main,
          h('div', { class: 'tl-side' }, e.open
            ? h('button', { type: 'button', class: 'btn btn-line btn-sm', text: '읽기', 'aria-label': `${fmtKey.long(e.date)} 편지 읽기`, onclick: () => readLetter(e) })
            : h('span', { class: 'until', text: untilText(e.unlockAt) })));
      }))));
  }
  return wrap;
}

// ───────── 통계 ─────────

let chartTimer = 0;
window.addEventListener('resize', () => {
  if (state.view !== 'stats') return;
  clearTimeout(chartTimer);
  chartTimer = setTimeout(drawMonthChart, 150);
});

function drawMonthChart() {
  const host = $('monthChart');
  if (!host || !state.statsYear) return;
  const keys = state.entries.map(e => e.date);
  monthChart(host, monthSeries(keys, state.statsYear, today()), state.statsYear);
}

function renderStats() {
  const body = $('statsBody');
  body.textContent = '';
  if (!state.loaded) {
    body.append(h('p', { class: 'muted', text: state.loadError ? '편지함을 불러오지 못했어요.' : '편지함을 불러오는 중이에요.' }));
    return;
  }
  const keys = state.entries.map(e => e.date);
  const t = today();
  if (!keys.length) {
    body.append(h('div', { class: 'empty' },
      h('p', { class: 'serif', text: '아직 기록이 없어요.' }),
      h('p', { text: '첫 편지를 봉인하면 이곳에 기록이 쌓여요.' }),
      h('a', { class: 'btn btn-seal', href: '#/today', text: '오늘의 편지 쓰기' })));
    return;
  }
  const s = computeStats(keys, t);
  const fig = (label, value, unit, note) => h('div', { class: 'fig' },
    h('dt', { text: label }),
    h('dd', {}, String(value), h('small', { text: unit })),
    note && h('dd', { class: 'fig-note', text: note }));
  body.append(h('dl', { class: 'stat-figures reveal' },
    fig('전체 기록', s.total, '통'),
    fig('올해', s.thisYear, '통'),
    fig('이번 달', s.thisMonth, '통'),
    fig('연속 작성', s.current, '일', `가장 길게 ${s.longest}일`)));

  const ratePct = Math.round(Math.min(1, s.rate) * 100);
  const rateBar = h('i');
  rateBar.style.width = `${ratePct}%`;
  const [bestY, bestM] = s.bestMonths[0].split('-').map(Number);
  body.append(h('div', { class: 'stat-pair reveal' },
    h('section', { class: 'stat-block' },
      h('h2', { text: '기록 작성률' }),
      h('p', { class: 'stat-big', text: `${ratePct}%` }),
      h('div', { class: 'track', role: 'img', 'aria-label': `작성률 ${ratePct}%` }, rateBar),
      h('p', { class: 'stat-note', text: `첫 편지(${fmtKey.long(s.first)}) 이후 ${s.span}일 중 ${s.total}일` })),
    h('section', { class: 'stat-block' },
      h('h2', { text: '가장 많이 기록한 달' }),
      h('p', { class: 'stat-big', text: `${bestY}년 ${bestM}월` }),
      h('p', { class: 'stat-note', text: `${s.bestCount}일 기록${s.bestMonths.length > 1 ? ` · 같은 수의 달 ${s.bestMonths.length - 1}개 더` : ''}` }))));

  const years = [...new Set([...s.years.map(y => y.year), Number(t.slice(0, 4))])].sort((x, y) => y - x);
  if (!state.statsYear || !years.includes(state.statsYear)) state.statsYear = Number(t.slice(0, 4));
  const yearSelect = h('select', { id: 'statsYear', 'aria-label': '연도' }, years.map(y => h('option', { value: String(y), text: `${y}년` })));
  yearSelect.value = String(state.statsYear);
  yearSelect.addEventListener('change', () => {
    state.statsYear = Number(yearSelect.value);
    renderStats();
  });
  const series = monthSeries(keys, state.statsYear, t);
  const table = h('table', { class: 'data-table' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: '달' }), h('th', { scope: 'col', text: '기록한 날' }), h('th', { scope: 'col', text: '비율' }))),
    h('tbody', {}, series.filter(m => !m.future).map(m => h('tr', {},
      h('th', { scope: 'row', text: `${m.month}월` }),
      h('td', { text: `${m.count}일 / ${m.days}일` }),
      h('td', { text: `${Math.round((m.count / m.days) * 100)}%` })))));
  const monthTotal = series.reduce((sum, m) => sum + m.count, 0);
  body.append(h('section', { class: 'stat-section reveal' },
    h('div', { class: 'stat-head' }, h('h2', { text: '월별 작성 현황' }), yearSelect),
    h('p', { class: 'stat-note', text: `${state.statsYear}년에 ${monthTotal}일 기록했어요. 막대에 마우스를 올리거나 눌러서 자세히 볼 수 있어요.` }),
    h('div', { id: 'monthChart', class: 'chart-host' }),
    h('details', { class: 'table-view' }, h('summary', { text: '표로 보기' }), table)));
  drawMonthChart();

  const yearSection = h('section', { class: 'stat-section reveal' }, h('div', { class: 'stat-head' }, h('h2', { text: '연도별 작성 현황' })));
  if (s.years.length >= 2) {
    const host = h('div');
    yearSection.append(host);
    yearBars(host, s.years);
  } else {
    yearSection.append(h('p', { class: 'stat-note', text: `${s.years[0].year}년에 ${s.years[0].count}일 기록했어요. 다음 해부터 연도별로 나란히 보여요.` }));
  }
  body.append(yearSection);
  observeReveal();
}

// ───────── 설정 ─────────

function renderSettings() {
  renderAccount();
  $('setCount').textContent = state.loaded ? `${state.entries.length}통 (열림 ${openEntries().length}통)` : '불러오는 중';
  applySettingsForm();
}

function applySettingsForm() {
  const s = readSettings();
  for (const r of document.querySelectorAll('input[name="theme"]')) r.checked = r.value === (s.theme || 'system');
  for (const r of document.querySelectorAll('input[name="font"]')) r.checked = r.value === root.dataset.font;
  $('motionToggle').checked = motionOn();
}

for (const r of document.querySelectorAll('input[name="theme"]')) r.addEventListener('change', () => writeSettings({ theme: r.value }));
for (const r of document.querySelectorAll('input[name="font"]')) r.addEventListener('change', () => writeSettings({ font: r.value }));
$('motionToggle').addEventListener('change', event => writeSettings({ motion: event.target.checked ? 'on' : 'off' }));
mqDark.addEventListener('change', () => applySettings());
mqReduce.addEventListener('change', () => applySettings());

// ───────── 스크롤 등장 효과 ─────────

const revealer = 'IntersectionObserver' in window
  ? new IntersectionObserver(items => {
    for (const item of items) {
      if (item.isIntersecting) {
        item.target.classList.add('is-in');
        revealer.unobserve(item.target);
      }
    }
  }, { rootMargin: '0px 0px -6% 0px' })
  : null;

function observeReveal() {
  for (const el of document.querySelectorAll('.reveal:not(.is-in)')) {
    if (revealer && motionOn()) revealer.observe(el);
    else el.classList.add('is-in');
  }
}

// ───────── 시작 ─────────

const bootStarted = performance.now();
function endBoot() {
  const wait = Math.max(0, 380 - (performance.now() - bootStarted));
  setTimeout(() => {
    document.body.classList.remove('is-booting');
    const boot = $('boot');
    if (!boot || boot.classList.contains('is-done')) return;
    boot.classList.add('is-done');
    setTimeout(() => boot.remove(), 500);
  }, wait);
}

function renderLanding() {
  const t = nowDate();
  $('landingDate').textContent = fmt.dots(t);
  $('landingPrompt').textContent = PROMPTS[dailyPromptIndex(dayKey(t))];
  $('landingOpen').textContent = fmt.long(unlockFrom(now()));
  $('inappNote').hidden = !inAppBrowser;
}

function onUser(user) {
  const previous = state.user?.uid;
  state.user = user;
  clearTimeout(timers.unlock);
  clearTimeout(timers.midnight);
  timers.retries = 0;
  closeMenu();
  if (!user) {
    store?.forget();
    state.entries = [];
    state.loaded = false;
    state.loadError = null;
    state.view = null;
    root.dataset.auth = 'out';
    field.value = '';
    renderLanding();
    show('landing');
    renderAll();
    endBoot();
    return;
  }
  root.dataset.auth = 'in';
  if (previous !== user.uid) {
    const t = today();
    state.entries = [];
    state.loaded = false;
    state.prompt = { index: dailyPromptIndex(t), skip: false, day: t };
    state.archive = defaultArchive();
    state.statsYear = null;
    field.value = '';
    restoreDraft();
  }
  renderAccount();
  route(false);
  endBoot();
  load().then(autoGrow);
}

applySettings();
renderLanding();
renderAll();

if (!ready) {
  root.dataset.auth = 'out';
  show('landing');
  for (const el of document.querySelectorAll('[data-action="login"]')) el.disabled = true;
  showMsg('loginMsg', 'Firebase 설정이 비어 있어 로그인을 켤 수 없어요. firebase-config.js를 확인해 주세요.');
  endBoot();
} else {
  const app = initializeApp(config.firebaseConfig);
  auth = getAuth(app);
  const db = getFirestore(app);
  if (config.emulator) {
    connectAuthEmulator(auth, config.emulator.auth, { disableWarnings: true });
    connectFirestoreEmulator(db, config.emulator.firestoreHost, config.emulator.firestorePort);
  }
  store = createStore(db);
  syncClock('./favicon.svg').then(offset => {
    if (!offset) return;
    renderLanding();
    renderAll();
    schedule();
  });
  onAuthStateChanged(auth, onUser);
}
