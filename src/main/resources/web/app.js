// Hycon panel. Every value from the server is put on the page with textContent (never innerHTML),
// so player names and log lines can't inject markup. Every POST carries the session's CSRF token.
'use strict';

const S = { csrf: null, me: null, tab: 'players', panels: [], timer: null, logAfter: -1 };
const RANK = { VIEWER: 1, MODERATOR: 2, ADMIN: 3, OWNER: 4 };
const $ = (id) => document.getElementById(id);

function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
    else if (k === 'class') e.className = v;
    else if (v !== undefined && v !== null && v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) e.append(c instanceof Node ? c : String(c));
  return e;
}

async function api(method, path, body) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (method === 'POST') {
    opt.headers['Content-Type'] = 'application/json';
    opt.headers['X-CSRF-Token'] = S.csrf || '';
    opt.body = JSON.stringify(body || {});
  }
  const res = await fetch(path, opt);
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty body */ }
  if (res.status === 401 && path !== '/api/login') { await boot(); throw new Error(data.error || 'Not logged in'); }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

function toast(msg, bad) {
  const t = $('toast');
  t.textContent = msg;
  t.className = bad ? 'bad' : '';
  t.hidden = false;
  clearTimeout(toast.h);
  toast.h = setTimeout(() => { t.hidden = true; }, 3500);
}

const can = (level) => S.me && RANK[S.me.level] >= RANK[level];
const fmtTime = (ms) => new Date(ms).toLocaleString();

async function boot() {
  const s = await (await fetch('/api/session', { credentials: 'same-origin' })).json();
  S.csrf = s.csrf;
  S.me = s.loggedIn ? s : null;
  S.setup = s.setupName ? [s.setupName, s.setupPassword] : null;
  if (!S.me) return showLogin();
  if (S.me.mustChange) return showPassword(true);
  try { S.panels = (await api('GET', '/api/panels')).panels; } catch (e) { S.panels = []; }
  if (can('MODERATOR')) { try { S.openReports = (await api('GET', '/api/reports?count=1')).open; } catch (e) { S.openReports = 0; } }
  if (can('MODERATOR')) { try { S.openBugs = (await api('GET', '/api/bugs?count=1')).open; } catch (e) { S.openBugs = 0; } }
  const start = decodeURIComponent(location.hash.slice(1));
  if (start) S.tab = start; // a reload or a shared link opens the same page
  watchAttention();
  history.replaceState({ tab: S.tab, back: S.back }, '', '#' + S.tab);
  render();
}

// Every page has its own address (#players, #bans, #profile:<uuid>...), so the browser's Back and
// Forward buttons move between pages and a reload stays on the same one.
function go(tab) {
  if (tab === S.tab) return render();
  S.tab = tab;
  history.pushState({ tab, back: S.back }, '', '#' + tab);
  render();
}

window.addEventListener('popstate', (e) => {
  if (!S.me) return;
  const tab = (e.state && e.state.tab) || decodeURIComponent(location.hash.slice(1)) || 'players';
  if (e.state && e.state.back) S.back = e.state.back;
  S.tab = tab;
  render();
});

function stop() { S.run = null; clearTimeout(S.timer); S.timer = null; }

function showLogin() {
  stop();
  $('tabs').replaceChildren();
  if ($('menubtn')) $('menubtn').hidden = true;
  $('me').replaceChildren();
  const name = el('input', { autocomplete: 'username', required: true });
  const pw = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  const msg = el('p', { class: 'bad' });
  const remember = el('input', { type: 'checkbox', checked: true });
  const code = el('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '123456' });
  const codeRow = el('div', { hidden: true }, el('label', {}, 'Code from your authenticator app'), code);
  const form = el('form', { class: 'card narrow', on: { submit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    try {
      const r = await api('POST', '/api/login', { name: name.value.trim(), password: pw.value, remember: remember.checked ? '1' : '',
        code: codeRow.hidden ? undefined : code.value });
      if (r.need2fa) { codeRow.hidden = false; code.focus(); return; } // password right: now the code
      S.csrf = r.csrf;
      await boot();
    } catch (err) {
      msg.textContent = err.message;
      if (codeRow.hidden) pw.value = ''; else { code.value = ''; code.focus(); }
    }
  } } }, el('img', { src: 'emblem.svg', class: 'login-logo', alt: '' }),
    el('div', { class: 'login-word' }, el('span', { class: 'brand' }, el('span', { class: 'word' }, 'Hycon'))),
    S.setup ? el('p', { class: 'secret' }, 'First start: log in as ', el('b', {}, S.setup[0]), ' with password ', el('b', { class: 'mono' }, S.setup[1]),
      ' from the server machine, then choose your own password.') : null,
    el('label', {}, 'Account'), name, el('label', {}, 'Password'), pw, codeRow,
    el('label', { class: 'remember' }, remember, ' Remember me on this browser (30 days; only on your own computer)'),
    el('p', {}, el('button', { class: 'primary', type: 'submit' }, 'Log in')), msg);
  $('view').replaceChildren(form);
  name.focus();
}

function showPassword(forced) {
  stop();
  if (forced) { $('tabs').replaceChildren(); if ($('menubtn')) $('menubtn').hidden = true; }
  const form = passwordForm(forced);
  renderMe();
  $('view').replaceChildren(form);
  form.querySelector('input').focus();
}

function passwordForm(forced) {
  const cur = el('input', { type: 'password', autocomplete: 'current-password' });
  const n1 = el('input', { type: 'password', autocomplete: 'new-password', minlength: 10 });
  const n2 = el('input', { type: 'password', autocomplete: 'new-password' });
  const msg = el('p', { class: 'bad' });
  const form = el('form', { class: 'card narrow', on: { submit: async (e) => {
    e.preventDefault();
    if (n1.value !== n2.value) { msg.textContent = 'The new passwords differ'; return; }
    try {
      const r = await api('POST', '/api/password', { current: cur.value, password: n1.value });
      S.csrf = r.csrf;
      toast('Password changed');
      await boot();
    } catch (err) { msg.textContent = err.message; }
  } } },
    el('h2', {}, forced ? 'Choose your own password' : 'Change password'),
    forced ? el('p', { class: 'muted' }, 'This account still has a password Hycon made up. Pick a new one (at least 10 characters) to continue.') : null,
    el('label', {}, 'Current password'), cur, el('label', {}, 'New password'), n1, el('label', {}, 'New password again'), n2,
    el('p', {}, el('button', { class: 'primary', type: 'submit' }, 'Save')), msg);
  return form;
}

function renderMe() {
  $('me').replaceChildren(
    el('a', { href: '#me', class: 'who', title: 'My account', on: { click: (e) => { e.preventDefault(); if (!S.me.mustChange) go('me'); } } }, S.me.name),
    el('span', { class: 'lvl' }, S.me.level),
    el('button', { on: { click: async () => { await api('POST', '/api/logout'); await boot(); } } }, 'Log out'));
}

// Sidebar groups, in order. Hycon's own dashboards sit under Server; tabs from other plugins under Plugins.
const GROUPS = ['Moderation', 'Server', 'Plugins', 'Admin'];
const SERVER_PANELS = new Set(['analytics', 'performance']);

// Each tab: [id, title, lowest level, group, count badge, plugin icon].
function tabs() {
  const list = [['players', 'Players', 'VIEWER', 'Moderation'], ['bans', 'Bans', 'VIEWER', 'Moderation'],
    ['reports', 'Reports', 'MODERATOR', 'Moderation', S.openReports], ['bugs', 'Bugs', 'MODERATOR', 'Moderation', S.openBugs],
    ['chat', 'Chat', 'MODERATOR', 'Moderation']];
  for (const p of S.panels) list.push(['panel:' + p.id, p.title, 'VIEWER', SERVER_PANELS.has(p.id) ? 'Server' : 'Plugins', 0, p.icon]);
  list.push(['console', 'Console', 'MODERATOR', 'Server'], ['schedule', 'Schedule', 'ADMIN', 'Server'],
    ['security', 'Security', 'OWNER', 'Admin', S.securityIssues], ['presets', 'Presets', 'OWNER', 'Admin'], ['audit', 'Audit log', 'ADMIN', 'Admin'], ['sharing', 'Ban sharing', 'OWNER', 'Admin'], ['accounts', 'Accounts', 'OWNER', 'Admin']);
  // A stable sort: tabs keep their order inside each group.
  return list.filter((t) => can(t[2])).sort((a, b) => GROUPS.indexOf(a[3]) - GROUPS.indexOf(b[3]));
}

// The tab list with a heading above each group and a gold count on Reports and Bugs.
function drawNav(list) {
  const kids = [];
  let group = null;
  for (const [id, title, , g, count, icon] of list) {
    if (g !== group) { group = g; kids.push(el('div', { class: 'navgroup' }, g)); }
    kids.push(el('button', { class: id === S.tab ? 'active' : '', on: { click: () => go(id) } },
      tabIcon(id, icon), el('span', { class: 'navlabel' }, title), count ? el('span', { class: 'navcount' }, String(count)) : null));
  }
  $('tabs').replaceChildren(...kids);
}

// Line icons for the tabs (24x24 paths, drawn with the text colour). Other plugins' tabs share one.
const TAB_ICONS = {
  players: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  bans: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M4.9 4.9l14.2 14.2',
  reports: 'M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1zM4 22v-7',
  bugs: 'M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 0 1 6 0v1.1M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6 13H2M22 13h-4M3 21l3-3M21 21l-3-3',
  chat: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  console: 'M4 17l6-6-6-6M12 19h8',
  audit: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8',
  sharing: 'M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M8.6 13.5l6.8 4M15.4 6.5l-6.8 4',
  accounts: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10',
  presets: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  schedule: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 6v6l4 2',
  security: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10M12 8v4M12 16h.01',
  panel: 'M3 3v18h18M7 16l4-4 4 4 6-6',
  'panel:analytics': 'M18 20V10M12 20V4M6 20v-6',
  'panel:performance': 'M12 14l4-4M3.3 19a10 10 0 1 1 17.4 0',
};

// Icons a plugin's tab can pick (HyconPanel.icon(), the same names as HyconApi.ICONS).
const PLUGIN_ICONS = {
  chart: TAB_ICONS.panel,
  swords: 'M14.5 17.5L3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2M9.5 6.5L13 3h3v3l-3.5 3.5M5 14l4 4M7 17l-3 3M3 19l2 2',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10M9 12l2 2 4-4',
  coins: 'M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10M16 21a5 5 0 1 0 0-10 5 5 0 0 0 0 10',
  key: 'M7.5 21a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11M11.5 11.5L21 2M16 7l3 3M18.5 4.5l2 2',
  pickaxe: 'M3 21l9-9M5 6c4-3 10-3 13 0s3 9 0 13M12 12l3-3',
  gift: 'M20 12v10H4V12M2 7h20v5H2zM12 22V7M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7zM12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6',
  users: TAB_ICONS.players,
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M2 12h20M12 2a15 15 0 0 1 0 20 15 15 0 0 1 0-20',
  star: 'M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z',
  crown: 'M2 18h20M3 7l5 4 4-7 4 7 5-4-2 11H5z',
  box: 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  map: 'M1 6v16l7-4 8 4 7-4V2l-7 4-8-4zM8 2v16M16 6v16',
  heart: 'M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z',
  bolt: 'M13 2L3 14h9l-1 8 10-12h-9z',
  flag: TAB_ICONS.reports,
};

function tabIcon(id, icon) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'tabicon');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PLUGIN_ICONS[icon] || TAB_ICONS[id] || TAB_ICONS.panel);
  svg.append(path);
  return svg;
}

// ---------- Motion ----------
// Only a freshly opened tab animates: dashboard refreshes inside it stay still.
const INTRO_MS = 1800;
const COUNT_MS = 700;
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let introTimer = null;

function playIntro(view) {
  clearTimeout(introTimer);
  view.classList.remove('intro');
  if (calm()) return;
  void view.offsetWidth; // restart the CSS animations
  view.classList.add('intro');
  introTimer = setTimeout(() => view.classList.remove('intro'), INTRO_MS);
}

// The gold pill glides from the last tab to the new one. The tab is measured on the next frame, after
// i18n.js has swapped in its translated (often wider) name.
let tabMarkAt = null;
const measure = (b) => ({ offsetLeft: b.offsetLeft, offsetTop: b.offsetTop, offsetWidth: b.offsetWidth, offsetHeight: b.offsetHeight });
const placeMark = (mark, b) => { mark.style.left = b.offsetLeft + 'px'; mark.style.top = b.offsetTop + 'px';
  mark.style.width = b.offsetWidth + 'px'; mark.style.height = b.offsetHeight + 'px'; };
// On a phone the tab bar is hidden behind one button that names the open tab; tapping it shows
// every tab as a grid (style.css). Picking a tab, or tapping the button again, closes it.
function phoneMenu(list) {
  const header = document.querySelector('header');
  let btn = $('menubtn');
  if (!btn) {
    btn = el('button', { id: 'menubtn', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'tabs',
      on: { click: () => setMenu(!header.classList.contains('menuopen')) } });
    header.querySelector('.brand').after(btn);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  }
  const cur = list.find((t) => t[0] === S.tab);
  const title = cur ? cur[1] : S.tab.startsWith('profile:') ? 'Profile' : '';
  btn.replaceChildren(el('span', { class: 'bars' }, el('i'), el('i'), el('i')), el('span', { class: 'cur' }, title));
  btn.hidden = !list.length;
  setMenu(false);
}

function setMenu(open) {
  document.querySelector('header').classList.toggle('menuopen', open);
  const btn = $('menubtn');
  if (btn) btn.setAttribute('aria-expanded', String(open));
}

function slideTabMark() {
  const nav = $('tabs'), on = nav.querySelector('button.active');
  if (!on) { tabMarkAt = null; return; }
  const mark = el('span', { class: 'tabmark' });
  nav.prepend(mark);
  const from = tabMarkAt && !calm() ? tabMarkAt : null;
  if (from) placeMark(mark, from);
  requestAnimationFrame(() => {
    const to = measure(on);
    if (!from) placeMark(mark, to);
    else requestAnimationFrame(() => { mark.classList.add('glide'); placeMark(mark, to); });
    tabMarkAt = to;
  });
}

// A new language changes every tab's width: put the pill back on the active tab.
addEventListener('hycon-lang', () => requestAnimationFrame(() => {
  const on = $('tabs').querySelector('button.active'), mark = $('tabs').querySelector('.tabmark');
  if (!on || !mark) return;
  mark.classList.remove('glide');
  tabMarkAt = measure(on);
  placeMark(mark, tabMarkAt);
}));

// Big numbers count up when they first show, and tick to the new value (with a gold flash) when it changes.
const shownValues = new Map();
function countUp(v) {
  const label = v.parentElement?.querySelector('.h, .l')?.textContent;
  const text = v.firstChild?.nodeType === 3 ? v.firstChild : null;
  if (!label || !text) return;
  const key = S.tab + '|' + label, now = text.textContent, before = shownValues.get(key);
  shownValues.set(key, now);
  const m = /^(\D*?)(-?\d[\d,]*\.?\d*)(.*)$/.exec(now);
  // Only numbers count ("141B", "$5", "99%"): a name with a number in it ("test13, 99%") stays put.
  if (!m || m[1].length > 2 || /[a-z]{2}/i.test(m[3]) || before === now || calm()) return;
  const end = parseFloat(m[2].replace(/,/g, '')), dec = (m[2].split('.')[1] || '').length, comma = m[2].includes(',');
  const pb = before && /^(\D*?)(-?\d[\d,]*\.?\d*)(.*)$/.exec(before);
  const start = pb && pb[1] === m[1] && pb[3] === m[3] ? parseFloat(pb[2].replace(/,/g, '')) : 0;
  if (before !== undefined) { v.classList.remove('flash'); void v.offsetWidth; v.classList.add('flash'); }
  const fmt = (n) => comma ? n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec }) : n.toFixed(dec);
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / COUNT_MS), e = 1 - Math.pow(1 - k, 3);
    text.textContent = k < 1 ? m[1] + fmt(start + (end - start) * e) + m[3] : now;
    if (k < 1 && text.isConnected) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

new MutationObserver((muts) => {
  for (const mu of muts) for (const n of mu.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.matches('.kpi .v, .tile .v, .chip-stat .v')) countUp(n);
    n.querySelectorAll('.kpi .v, .tile .v, .chip-stat .v').forEach(countUp);
  }
}).observe(document.getElementById('view'), { childList: true, subtree: true });

function render() {
  stop();
  document.body.classList.remove('riskpage'); // only a profile tints the page
  renderMe();
  const list = tabs();
  if (!S.tab.startsWith('profile:') && S.tab !== 'me' && !list.some((t) => t[0] === S.tab)) S.tab = 'players';
  drawNav(list);
  phoneMenu(list);
  slideTabMark();
  const view = $('view');
  view.replaceChildren();
  disposeReplays(); // after the clear: only cards that left the page are freed
  playIntro(view);
  const tab = S.tab;
  const strip = attention();
  if (strip) view.append(strip);
  const head = PAGES[tab];
  if (head) view.append(el('div', { class: 'pagehead' }, el('h1', {}, head[0]), el('p', {}, head[1])));
  if (tab === 'players') players(view);
  else if (tab === 'bans') bans(view);
  else if (tab === 'chat') chatView(view);
  else if (tab === 'console') consoleView(view);
  else if (tab === 'audit') audit(view);
  else if (tab === 'accounts') accounts(view);
  else if (tab === 'presets') presetsView(view);
  else if (tab === 'me') myAccount(view);
  else if (tab === 'security') securityView(view);
  else if (tab === 'schedule') scheduleView(view);
  else if (tab === 'sharing') sharing(view);
  else if (tab === 'reports') reportsView(view);
  else if (tab === 'bugs') bugsView(view);
  else if (tab.startsWith('panel:')) dashboard(view, tab.slice(6));
  else if (tab.startsWith('profile:')) profile(view, tab.slice(8));
}

// Title and one line for each built-in tab (plugin tabs and profiles bring their own).
const PAGES = {
  players: ['Players', 'Who is online now, and everyone who has ever played here.'],
  bans: ['Bans', 'Every ban and mute still in effect, and a quick way to punish a player.'],
  reports: ['Reports', 'What players reported with /report, newest first.'],
  bugs: ['Bugs', 'Bugs players sent with /bug, with the server log from that moment.'],
  chat: ['Chat', 'Everything players said in chat, newest first. Kept as long as ping history.'],
  console: ['Console', 'The live server log, server health and console commands.'],
  audit: ['Audit log', 'Everything staff did in this panel, and every login.'],
  sharing: ['Ban sharing', 'Share your ban list with other Hycon servers and import theirs.'],
  accounts: ['Accounts', 'Who can log in to this panel, and what each person may do.'],
  schedule: ['Schedule', 'Daily restarts with a countdown in chat, and announcements that repeat on their own.'],
  security: ['Security', 'How safely this panel is set up, worst first, with what to change.'],
  me: ['My account', 'Your password and two-factor login.'],
  presets: ['Presets', 'Ready-made punishments that get harsher for repeat offenders.'],
};

// Runs fn now and again ms after each run ends, so a slow answer never overlaps the next call (two
// console polls at once showed every line twice). A hidden tab waits unless whenHidden is set; it
// runs again at once when shown. stop() ends it, also in the middle of a run.
function every(ms, fn, whenHidden) {
  const run = S.run = { busy: false };
  run.tick = async () => {
    if (S.run !== run || run.busy) return;
    clearTimeout(S.timer);
    if (whenHidden || !document.hidden) {
      run.busy = true;
      try { await fn(); } catch (e) { /* the next round tries again */ }
      run.busy = false;
    }
    if (S.run === run) S.timer = setTimeout(run.tick, ms);
  };
  run.tick();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (S.run) S.run.tick();
  refreshAttention();
});

// ---------- Needs attention ----------
// One line above every page with what needs staff now: open reports and bugs, and the server when it
// struggles. It refreshes on its own every 30 seconds, apart from the page's own timer.
const ATTENTION_MS = 30000;
let attentionTimer = null;
let attentionBusy = false;

function attention() {
  if (!can('MODERATOR')) return null;
  const has = (id) => tabs().some((t) => t[0] === id);
  const items = [];
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  if (S.openReports) items.push(['reports', plural(S.openReports, 'open report', 'open reports')]);
  if (S.openBugs) items.push(['bugs', plural(S.openBugs, 'open bug', 'open bugs')]);
  if (S.securityIssues) items.push(['security', plural(S.securityIssues, 'security problem', 'security problems'), true]);
  const st = S.status;
  if (st && st.tps >= 0 && st.targetTps && st.tps < st.targetTps * 0.9) items.push(['console', 'Server lagging: TPS ' + st.tps + ' / ' + st.targetTps, true]);
  if (st && st.memoryMaxMb && st.memoryMb / st.memoryMaxMb > 0.9) {
    items.push([has('panel:performance') ? 'panel:performance' : 'console', 'Memory ' + Math.round(st.memoryMb * 100 / st.memoryMaxMb) + '% full', true]);
  }
  return el('div', { id: 'attention', class: 'attention' + (items.length ? '' : ' calm') },
    el('span', { class: 'attn-h' }, el('i'), items.length ? 'Needs attention' : 'All clear'),
    items.map(([tab, text, bad]) => el('button', { class: 'attn' + (bad ? ' bad' : ''), on: { click: () => go(tab) } }, text)),
    st ? el('span', { class: 'attn-meta' }, st.online + ' online \u00b7 TPS ' + st.tps) : null);
}

async function refreshAttention() {
  // Not in a hidden tab, and never two at once when the server answers slowly.
  if (!S.me || !can('MODERATOR') || attentionBusy || document.hidden) return;
  attentionBusy = true;
  const paths = ['/api/reports?count=1', '/api/bugs?count=1', '/api/status', can('OWNER') ? '/api/security' : null];
  const [reports, bugs, status, security] = await Promise.all(paths.map((path) => path ? api('GET', path).catch(() => null) : null));
  attentionBusy = false;
  const counts = [S.openReports, S.openBugs, S.securityIssues].join();
  if (reports) S.openReports = reports.open;
  if (bugs) S.openBugs = bugs.open;
  if (status) S.status = status;
  if (security) S.securityIssues = security.checks.filter((c) => c.level === 'bad').length;
  if ([S.openReports, S.openBugs, S.securityIssues].join() !== counts) { drawNav(tabs()); slideTabMark(); }
  const old = $('attention'), fresh = attention();
  if (old && fresh) old.replaceWith(fresh);
}

function watchAttention() {
  clearInterval(attentionTimer);
  refreshAttention();
  attentionTimer = setInterval(refreshAttention, ATTENTION_MS);
}

// A new Hycon version (the server was updated): reload the page so nobody runs the old one.
// Waits while someone is typing, so a half-filled form isn't lost.
(function watchVersion() {
  let first = null;
  const check = async () => {
    try {
      const text = await (await fetch('app.js', { cache: 'no-store' })).text();
      if (first === null) { first = text; return; }
      const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
      if (text !== first && !typing) location.reload();
    } catch (e) { /* server restarting: try again next time */ }
  };
  check();
  setInterval(check, 60000);
})();

// ---------- Players / kick / ban ----------

// How long something has lasted: "12 min", "3h 05m", "31h 20m", "4 days".
function span(ms) {
  if (!(ms >= 0)) return '\u2014';
  const m = Math.floor(ms / 60000);
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  return h < 100 ? h + 'h ' + String(m % 60).padStart(2, '0') + 'm' : Math.round(h / 24) + ' days';
}

// Total playtime in hours, so a column of them compares at a glance: "35 min", "6 h", "141 h".
function played(ms) {
  if (!(ms >= 0)) return '—';
  return ms < 3600000 ? Math.floor(ms / 60000) + ' min' : Math.floor(ms / 3600000) + ' h';
}

// How long ago: "5 min ago", "3 h ago", "41 days ago". The full date goes in the cell's tooltip.
function ago(ms) {
  if (!ms) return 'unknown';
  const m = Math.round((Date.now() - ms) / 60000);
  return m < 60 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
}

// Risk as a small coloured word (Low green to Very high red), with the score in its tooltip.
const RISK_CLASS = { Low: 'low', Medium: 'mid', High: 'high', 'Very high': 'vhigh' };
function riskPill(score, level) {
  if (score === undefined) return el('span', { class: 'muted' }, '\u2014');
  return el('span', { class: 'riskpill ' + (RISK_CLASS[level] || 'low'), title: 'Risk ' + score + ' / 100' }, level);
}

function copyUuid(uuid) {
  navigator.clipboard.writeText(uuid).then(() => toast('UUID copied'), () => prompt('UUID', uuid));
}

// A player's row buttons. On a mouse screen they show when the row is pointed at, so the table stays calm.
function rowActions(p, online, banned, muted) {
  if (!can('MODERATOR')) return el('td', { class: 'actions' });
  return el('td', { class: 'actions' },
    el('button', { class: 'ghost', on: { click: () => copyUuid(p.uuid) } }, 'Copy UUID'),
    muted ? el('button', { on: { click: () => lift('unmute', p) } }, 'Unmute') : null,
    banned ? el('button', { on: { click: () => lift('unban', p) } }, 'Unban') : null,
    el('button', { class: 'danger', on: { click: () => modDialog('punish', p.uuid, p.name, online) } }, 'Punish'));
}

function players(view) {
  const body = el('tbody');
  const count = el('span', { class: 'muted' });
  view.append(el('div', { class: 'card' }, el('div', { class: 'row' }, el('h2', {}, 'Online players '), count),
    el('table', { class: 'playertable' }, el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'World'), el('th', { class: 'num' }, 'Session'),
      el('th', { class: 'num' }, 'Playtime'), el('th', { class: 'num' }, 'Ping'), el('th', {}, 'Risk'), el('th', {}))), body)));
  view.append(directory());
  every(5000, async () => {
    try {
      const d = await api('GET', '/api/players');
      count.textContent = '(' + d.players.length + ')';
      body.replaceChildren(...d.players.map((p) => {
        const name = nameLink(p.name, p.uuid);
        name.title = p.uuid;
        return el('tr', {}, el('td', {}, name, p.muted ? el('span', { class: 'badge mutebadge' }, 'Muted') : null), el('td', {}, p.world),
          el('td', { class: 'num', title: p.since ? 'Joined ' + fmtTime(p.since) : '' }, p.since ? span(Date.now() - p.since) : '\u2014'),
          el('td', { class: 'num' }, played(p.playtimeMs)),
          el('td', { class: 'num ' + pingClass(p.ping === undefined ? -1 : p.ping) }, p.ping === undefined ? '\u2014' : p.ping + ' ms'),
          el('td', {}, riskPill(p.risk, p.riskLevel)),
          rowActions(p, true, false, p.muted));
      }));
      if (!d.players.length) body.replaceChildren(el('tr', {}, el('td', { colspan: 7, class: 'muted' }, 'Nobody online.')));
    } catch (e) { count.textContent = e.message; }
  });
}

// Everyone who has been on the server, online or offline, searchable by name or UUID.
function directory() {
  const q = el('input', { placeholder: 'Search by name or UUID', autocomplete: 'off' });
  const body = el('tbody');
  const info = el('span', { class: 'muted' });
  let t = null;
  async function load() {
    try {
      const d = await api('GET', '/api/directory?q=' + encodeURIComponent(q.value.trim()));
      info.textContent = '(' + d.total + ' known' + (d.players.length < d.total ? ', showing ' + d.players.length : '') + ')';
      body.replaceChildren(...d.players.map((p) => {
        const name = nameLink(p.name, p.uuid);
        name.title = p.uuid;
        return el('tr', {}, el('td', {}, name),
          el('td', { class: p.banned ? 'bad' : p.online ? 'good' : 'muted', title: p.last ? fmtTime(p.last) : '' },
            p.banned ? 'Banned' + (p.banEnds ? ' · ' + left(p.banEnds) + ' left' : ' · permanent')
              : p.muted ? 'Muted' + (p.muteEnds ? ' · ' + left(p.muteEnds) + ' left' : ' · permanent')
                : p.online ? 'Online' : ['Last seen', ' ', ago(p.last)]), // two pieces, so each translates
          el('td', { class: 'num' }, played(p.playtimeMs)),
          el('td', { class: 'muted', title: p.first ? fmtTime(p.first) : '' }, p.first ? ago(p.first) : ''),
          rowActions(p, p.online, p.banned, p.muted));
      }));
      if (!d.players.length) body.replaceChildren(el('tr', {}, el('td', { colspan: 5, class: 'muted' }, 'No player matches.')));
    } catch (e) { info.textContent = e.message; }
  }
  q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
  load();
  return el('div', { class: 'card' }, el('div', { class: 'row' }, el('h2', {}, 'All players '), info), q,
    el('table', { class: 'playertable' }, el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'Status'), el('th', { class: 'num' }, 'Playtime'),
      el('th', {}, 'First seen'), el('th', {}))), body),
    el('p', { class: 'muted' }, 'Everyone who has joined, including players saved by the server before Hycon was installed. Point at a name to see its UUID, the permanent ID of the account. It stays the same if the player changes their name.'));
}

// Durations the dialog offers for mutes and bans (presets may use any, e.g. 2w).
const DURATIONS = [['10m', '10 minutes'], ['30m', '30 minutes'], ['1h', '1 hour'], ['12h', '12 hours'], ['1d', '1 day'],
  ['3d', '3 days'], ['7d', '7 days'], ['30d', '30 days'], ['permanent', 'Permanent']];
const ACTION_NAMES = { punish: 'Preset', warn: 'Warn', mute: 'Mute', kick: 'Kick', ban: 'Ban' };

// "30m" in words: "30 minutes".
function durationText(code) {
  const listed = DURATIONS.find((d) => d[0] === code);
  if (listed) return listed[1];
  const m = /^(\d+)([mhdw])$/.exec(code || '');
  if (!m) return code || '';
  return m[1] + ' ' + { m: 'minute', h: 'hour', d: 'day', w: 'week' }[m[2]] + (m[1] === '1' ? '' : 's');
}

// A preset step in words, as separate pieces so each one translates: "Mute", "30 minutes".
function stepText(s) {
  const name = { warn: 'Warning', kick: 'Kick', mute: 'Mute', ban: 'Ban' }[s.action] || s.action;
  return s.duration ? [name, ' ', durationText(s.duration)] : [name];
}

/**
 * One dialog for every punishment: a preset (the player's next step for that offence) or a plain
 * warn, mute, kick or ban. {@code online === false} leaves out Kick.
 */
function modDialog(action, player, shownAs, online) {
  const modes = ['punish', 'warn', 'mute', online === false ? null : 'kick', 'ban'].filter(Boolean);
  let mode = modes.includes(action) ? action : 'warn';
  let presets = [];
  let drawnMode = null;
  const dlg = el('dialog', { class: 'moddlg' });
  const seg = el('div', { class: 'seg' });
  const body = el('div');
  const reason = el('input', { maxlength: 200 });
  const dur = el('select');
  const pick = el('select', { on: { change: () => draw() } });
  const steps = el('div', { class: 'presetsteps' });
  const msg = el('p', { class: 'bad' });
  const go = el('button', { class: 'primary' });
  const chosen = () => presets.find((p) => p.name === pick.value);

  function drawSteps() {
    const p = chosen();
    if (!p) { steps.replaceChildren(); return; }
    steps.replaceChildren(
      el('div', { class: 'stepchips' }, p.steps.map((s, i) =>
        el('span', { class: 'stepchip' + (i === p.next ? ' next' : i < p.next ? ' past' : '') }, stepText(s)))),
      el('p', { class: 'muted small' }, p.done ? ['Offence', ' ', String(p.done + 1), ' · '] : ['First offence', ' · '],
        'Next step:', ' ', el('b', {}, stepText(p.steps[p.next]))));
  }

  function draw() {
    seg.replaceChildren(...modes.map((m) => el('button', { type: 'button', class: m === mode ? 'on' : '',
      on: { click: () => { mode = m; draw(); } } }, ACTION_NAMES[m])));
    const timed = mode === 'mute' || mode === 'ban';
    if (mode !== drawnMode) { // each tab starts at its own default: an hour's mute, a permanent ban
      dur.replaceChildren(...DURATIONS.map(([v, t]) => el('option', { value: v }, t)));
      dur.value = mode === 'mute' ? '1h' : 'permanent';
      drawnMode = mode;
    }
    reason.placeholder = mode === 'punish' ? 'Optional, added after the preset name'
      : mode === 'warn' ? 'Shown to the player on screen and saved in their profile' : 'Shown to the player and saved in the audit log';
    body.replaceChildren(...[
      mode === 'punish' ? [el('label', {}, 'Offence'),
        presets.length ? pick : el('p', { class: 'muted' }, 'No presets yet. An owner can add them on the Presets tab.'), steps] : [],
      el('label', {}, mode === 'punish' ? 'Note' : 'Reason'), reason,
      timed ? [el('label', {}, 'How long'), dur] : []].flat());
    const next = mode === 'punish' && chosen() ? chosen().steps[chosen().next] : null;
    go.className = 'primary' + (mode === 'ban' || (next && next.action === 'ban') ? ' danger' : '');
    go.textContent = mode === 'punish' ? 'Apply' : ACTION_NAMES[mode];
    go.disabled = mode === 'punish' && !presets.length;
    if (mode === 'punish') drawSteps();
  }

  go.addEventListener('click', async () => {
    go.disabled = true;
    try {
      const r = mode === 'punish'
        ? await api('POST', '/api/punish', { player, preset: pick.value, reason: reason.value })
        : await api('POST', '/api/' + mode, { player, reason: reason.value, duration: dur.value });
      toast(r.message);
      dlg.close();
      render();
    } catch (e) { msg.textContent = e.message; go.disabled = false; }
  });
  dlg.append(el('h2', {}, 'Punish', ' ', shownAs || player), seg, body,
    el('p', { class: 'row' }, go, el('button', { on: { click: () => dlg.close() } }, 'Cancel')), msg);
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  draw();
  dlg.showModal();
  reason.focus();
  api('GET', '/api/presets?player=' + encodeURIComponent(player)).then((d) => {
    presets = d.presets;
    pick.replaceChildren(...presets.map((p) => el('option', { value: p.name }, p.name)));
    if (mode === 'punish' && !presets.length) mode = 'warn';
    draw();
  }).catch(() => {});
}

// Lifts a mute or a ban after asking; then redraws the page.
async function lift(kind, p) {
  if (!confirm((kind === 'unban' ? 'Unban ' : 'Unmute ') + p.name + '?')) return;
  try { toast((await api('POST', '/api/' + kind, { player: p.uuid })).message); render(); } catch (e) { toast(e.message, true); }
}

// Time left until a ban ends, e.g. "2d 4h", "35 min".
function left(ms) {
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
  if (m < 60) return m + ' min';
  const h = Math.floor(m / 60);
  return h < 48 ? h + 'h ' + (m % 60) + 'm' : Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

function bans(view) {
  let filter = 'all';
  const body = el('tbody');
  const seg = el('div', { class: 'seg' });
  const counts = el('span', { class: 'muted' });
  let data = [];
  const draw = () => {
    seg.replaceChildren(...[['all', 'All'], ['temp', 'Temporary'], ['perm', 'Permanent']].map(([k, t]) =>
      el('button', { class: k === filter ? 'on' : '', on: { click: () => { filter = k; draw(); } } }, t)));
    const temp = data.filter((b) => b.expires).length;
    counts.textContent = data.length + ' active · ' + temp + ' temporary · ' + (data.length - temp) + ' permanent';
    const rows = data.filter((b) => filter === 'all' || (filter === 'temp') === !!b.expires);
    body.replaceChildren(...rows.map((b) => el('tr', {},
      el('td', {}, nameLink(b.name || b.uuid, b.uuid)),
      el('td', {}, el('span', { class: b.expires ? 'badge' : 'badge red' }, b.expires ? 'Temporary' : 'Permanent')),
      el('td', { class: 'mono', title: b.expires ? fmtTime(b.expires) : '' }, b.expires ? left(b.expires) : '—'),
      el('td', {}, b.reason || ''), el('td', {}, b.by), el('td', {}, fmtTime(b.since)),
      el('td', { class: 'actions' }, can('MODERATOR') ? el('button', { on: { click: async () => {
        if (!confirm('Unban ' + (b.name || b.uuid) + '?')) return;
        try { toast((await api('POST', '/api/unban', { player: b.uuid })).message); render(); } catch (e) { toast(e.message, true); }
      } } }, 'Unban') : null))));
    if (!rows.length) body.replaceChildren(el('tr', {}, el('td', { colspan: 7, class: 'muted' }, 'No bans here.')));
  };
  const who = el('input', { placeholder: 'Exact name or UUID (online or offline)' });
  const muteBody = el('tbody');
  const drawMutes = (list) => {
    muteBody.replaceChildren(...list.map((m) => el('tr', {},
      el('td', {}, nameLink(m.name || m.player, m.player)),
      el('td', { class: 'mono', title: m.until ? fmtTime(m.until) : '' }, m.until ? left(m.until) : 'Permanent'),
      el('td', {}, m.reason || ''), el('td', {}, m.by), el('td', {}, fmtTime(m.since)),
      el('td', { class: 'actions' }, can('MODERATOR') ? el('button', { on: { click: () => lift('unmute', { name: m.name, uuid: m.player }) } }, 'Unmute') : null))));
    if (!list.length) muteBody.replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'muted' }, 'Nobody is muted.')));
  };
  view.append(
    can('MODERATOR') ? el('div', { class: 'card' }, el('h3', {}, 'Punish a player'),
      el('div', { class: 'row' }, who, el('button', { class: 'danger', on: { click: () => who.value.trim() && modDialog('punish', who.value.trim()) } }, 'Punish…'))) : null,
    el('div', { class: 'card' }, el('div', { class: 'spread' }, el('div', {}, el('h2', {}, 'Bans'), counts), seg),
      el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Player'), el('th', {}, 'Type'), el('th', {}, 'Time left'),
        el('th', {}, 'Reason'), el('th', {}, 'By'), el('th', {}, 'Since'), el('th', {}))), body))),
    el('div', { class: 'card' }, el('h2', {}, 'Mutes'),
      el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Player'), el('th', {}, 'Time left'),
        el('th', {}, 'Reason'), el('th', {}, 'By'), el('th', {}, 'Since'), el('th', {}))), muteBody))));
  // Refreshing every 30 s keeps "time left" counting down and drops bans and mutes that just ended.
  every(30000, async () => {
    try {
      const [b, m] = await Promise.all([api('GET', '/api/bans'), api('GET', '/api/mutes')]);
      data = b.bans;
      draw();
      drawMutes(m.mutes);
    } catch (e) { toast(e.message, true); }
  });
}

// ---------- Player profile ("dossier") ----------

function nameLink(name, uuid) {
  return el('a', { href: '#', class: 'who', on: { click: (e) => { e.preventDefault(); openProfile(uuid); } } },
    avatar(name, uuid, 22), name);
}

// A profile's back link returns to the tab it was opened from (a profile opened from another
// profile keeps the first one's way back).
function openProfile(uuid) {
  if (!S.tab.startsWith('profile:')) S.back = S.tab;
  go('profile:' + uuid);
}

// A player's emblem: their initial in a gold-rimmed diamond, coloured from their UUID, so each
// player always gets the same look. (Hytale has no public image of a player's character.)
function avatar(name, uuid, size) {
  const NS = 'http://www.w3.org/2000/svg';
  let h = 0;
  for (const c of uuid || name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 40'); svg.setAttribute('width', size); svg.setAttribute('height', size); svg.setAttribute('class', 'avatar');
  const mk = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text) e.textContent = text; svg.append(e); return e; };
  mk('path', { d: 'M20 1 L39 20 L20 39 L1 20 Z', fill: '#e2b54b' });
  mk('path', { d: 'M20 4 L36 20 L20 36 L4 20 Z', fill: `hsl(${h % 360} 45% 28%)` });
  mk('path', { d: 'M20 4 L36 20 L20 20 Z', fill: 'rgba(255,255,255,.08)' });
  mk('text', { x: 20, y: 25.5, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: '#f3e6c4', 'font-family': 'Georgia, serif' },
    (name || '?').replace(/[^A-Za-z0-9]/g, '').charAt(0).toUpperCase() || '?');
  return svg;
}

const count = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const heroStat = (label, value) => el('div', { class: 'herostat' }, el('div', { class: 'l' }, label), el('div', { class: 't' }, value));

function profile(view, uuid) {
  const out = el('div');
  const back = tabs().find((t) => t[0] === S.back) || tabs()[0];
  view.append(el('p', {}, el('a', { href: '#', on: { click: (e) => { e.preventDefault(); go(back[0]); } } }, '\u2190 ' + back[1])), out);
  const TYPE = { WARN: 'Warning', KICK: 'Kick', BAN: 'Ban', UNBAN: 'Unban', NOTE: 'Note', CLEAR: 'Risk cleared', MUTE: 'Mute', UNMUTE: 'Unmute' };
  (async () => {
    const p = await api('GET', '/api/profile?player=' + encodeURIComponent(uuid));
    const note = el('input', { maxlength: 500, placeholder: 'Staff note (never shown to the player)' });
    // The whole page glows in the risk colour (green at 0 to red), fading off down the page,
    // so the risk shows the moment a profile opens.
    const risk = p.risk || { score: 0, level: 'Low', reasons: [] };
    const sc = Math.min(100, Math.max(0, risk.score));
    document.body.style.setProperty('--risk', 'hsl(' + Math.round(130 - sc * 1.3) + ' 75% 50%)');
    document.body.style.setProperty('--risk-a', (8 + sc * 0.37).toFixed(0) + '%');
    document.body.classList.add('riskpage');
    const fill = el('div'); fill.style.width = Math.max(2, sc) + '%';
    // For false flags or a player in good standing: older records stop counting, the history keeps them.
    async function clearRisk() {
      const reason = prompt('Why clear ' + p.name + "'s risk? (shown in their history)", '');
      if (!reason || !reason.trim()) return;
      try { await api('POST', '/api/clear-risk', { player: p.uuid, reason: reason.trim() }); toast('Risk cleared'); render(); } catch (err) { toast(err.message, true); }
    }
    const riskCard = el('div', { class: 'card riskcard' },
      el('div', { class: 'risklabel' }, 'Risk'),
      el('div', { class: 'riskscore' }, String(risk.score), el('span', {}, ' / 100')),
      el('div', { class: 'risklevel' }, risk.level),
      el('div', { class: 'riskbar' }, fill),
      el('ul', { class: 'riskwhy' }, risk.reasons.length
        ? risk.reasons.slice(0, 6).map((x) => el('li', {}, el('b', {}, '+' + x.points), ' ' + x.what,
          x.detail ? el('span', { class: 'muted' }, ' \u2013 ' + x.detail) : null))
        : el('li', { class: 'muted' }, 'Nothing stands out.')),
      el('div', { class: 'spread riskfoot' }, el('span', { class: 'muted small' }, 'A pointer for staff, not proof.'),
        can('MODERATOR') && risk.score > 0 ? el('button', { class: 'small', on: { click: clearRisk } }, 'Clear risk') : null));
    out.replaceChildren(
      el('div', { class: 'profiletop' }, el('div', { class: 'card profilehero' },
        el('div', { class: 'herotop' }, el('div', { class: 'heroav' + (p.online ? ' on' : '') }, avatar(p.name, p.uuid, 72)),
          el('div', { class: 'heroname' }, el('h2', { class: 'big' }, p.name),
            el('div', { class: 'row' }, el('span', { class: 'pill ' + (p.online ? 'good' : 'dim') }, p.online ? 'Online' + (p.world ? ' in ' + p.world : '') : 'Offline'),
              p.edition ? editionBadge(p.edition) : null,
              ...(p.labels || []).map((label) => el('span', { class: 'pill dim', title: 'On their Hytale account' }, label)),
              p.ban ? el('span', { class: 'badge red' }, 'Banned') : null,
              p.mute ? el('span', { class: 'badge mutebadge' }, 'Muted') : null),
            el('div', { class: 'mono muted small' }, p.uuid))),
        el('div', { class: 'herostats' },
          heroStat('First seen', p.first ? el('span', { title: fmtTime(p.first) }, ago(p.first)) : 'unknown'),
          heroStat('Last seen', p.online ? 'now' : p.last ? el('span', { title: fmtTime(p.last) }, ago(p.last)) : 'unknown'),
          heroStat('Last world', p.world || '—'),
          // Separate pieces, so each one translates on its own.
          heroStat('Record', el('span', {}, count(p.warnings, 'warning', 'warnings'), ' · ', count(p.mutes || 0, 'mute', 'mutes'), ' · ', count(p.kicks, 'kick', 'kicks'), ' · ', count(p.bans, 'ban', 'bans')))),
        p.ban ? el('p', { class: 'secret bad' }, 'Banned ' + (p.ban.expires ? 'until ' + fmtTime(p.ban.expires) : 'permanently')
          + ' by ' + p.ban.by + ': ' + (p.ban.reason || '')) : null,
        p.mute ? el('p', { class: 'secret bad' }, 'Muted ' + (p.mute.expires ? 'until ' + fmtTime(p.mute.expires) : 'permanently')
          + ' by ' + p.mute.by + ': ' + (p.mute.reason || '')) : null,
        can('MODERATOR') ? el('p', { class: 'row' },
          el('button', { class: 'primary', on: { click: () => modDialog('punish', p.uuid, p.name, p.online) } }, 'Punish'),
          el('button', { on: { click: () => modDialog('warn', p.uuid, p.name, p.online) } }, 'Warn'),
          p.mute ? el('button', { on: { click: () => lift('unmute', p) } }, 'Unmute')
            : el('button', { on: { click: () => modDialog('mute', p.uuid, p.name, p.online) } }, 'Mute'),
          p.online ? el('button', { on: { click: () => modDialog('kick', p.uuid, p.name, p.online) } }, 'Kick') : null,
          p.ban ? el('button', { on: { click: () => lift('unban', p) } }, 'Unban')
            : el('button', { class: 'danger', on: { click: () => modDialog('ban', p.uuid, p.name, p.online) } }, 'Ban')) : null), riskCard),
      profileSections(p.uuid, [
        ['Ping', () => pingCard(p.uuid)],
        can('MODERATOR') ? ['Chat', () => chatCard(p.uuid)] : null,
        can('MODERATOR') ? ['Location', () => locationCard(p.uuid)] : null,
        can('MODERATOR') ? ['Connections', () => connectionMap(p.uuid)] : null,
        ['History', () => el('div', { class: 'card' }, el('h2', {}, 'History'),
        can('MODERATOR') ? el('form', { class: 'row', on: { submit: async (e) => {
          e.preventDefault();
          try { await api('POST', '/api/note', { player: p.uuid, text: note.value }); toast('Note saved'); render(); } catch (err) { toast(err.message, true); }
        } } }, note, el('button', { type: 'submit' }, 'Add note')) : null,
        el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'When'), el('th', {}, 'What'), el('th', {}, 'By'), el('th', {}, 'Reason'))),
          el('tbody', {}, p.history.length ? p.history.map((h) => el('tr', {}, el('td', {}, fmtTime(h.time)),
            el('td', { class: h.type === 'BAN' || h.type === 'WARN' || h.type === 'MUTE' ? 'bad' : '' }, TYPE[h.type] + (h.detail ? ' (' + h.detail + ')' : '')),
            el('td', {}, h.by), el('td', {}, h.reason)))
            : el('tr', {}, el('td', { colspan: 4, class: 'muted' }, 'Clean record.')))))],
      ].filter(Boolean)));
  })().catch((e) => out.replaceChildren(el('p', { class: 'bad' }, e.message)));
}

// ---------- Chat ----------

// A searchable chat list with an "Older" button. One player's lines on a profile (no name column),
// everyone's on the Chat tab (names open the profile).
function chatList(player) {
  const body = el('tbody'), more = el('button', {}, 'Older');
  const search = el('input', { placeholder: 'Find a word or name', maxlength: 64 });
  let oldest = null;
  const cols = player ? 2 : 3;
  const load = async (fresh) => {
    if (fresh) { oldest = null; body.replaceChildren(el('tr', {}, el('td', { colspan: cols, class: 'muted' }, 'Loading chat…'))); }
    const qs = new URLSearchParams();
    if (player) qs.set('player', player);
    if (search.value.trim()) qs.set('q', search.value.trim());
    if (oldest !== null) qs.set('before', oldest);
    try {
      const d = await api('GET', '/api/chat?' + qs);
      if (fresh) body.replaceChildren();
      for (const l of d.lines) {
        body.append(el('tr', {}, el('td', { class: 'muted nowrap' }, fmtTime(l.time)),
          player ? null : el('td', {}, el('a', { href: '#', on: { click: (e) => { e.preventDefault(); go('profile:' + l.uuid); } } }, l.name)),
          el('td', { class: 'chattext' }, l.text)));
        oldest = l.time;
      }
      if (!body.children.length) body.append(el('tr', {}, el('td', { colspan: cols, class: 'muted' }, search.value.trim() ? 'No chat matches that.' : 'No chat recorded yet.')));
      more.hidden = !d.more;
    } catch (e) { toast(e.message, true); }
  };
  let wait = null;
  search.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => load(true), 300); });
  more.addEventListener('click', () => load(false));
  load(true);
  return el('div', {}, el('p', { class: 'row' }, search),
    el('div', { class: 'chatscroll' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'When'), player ? null : el('th', {}, 'Player'), el('th', {}, 'Said'))), body)),
    el('p', { class: 'row' }, more));
}

function chatView(view) {
  view.append(el('div', { class: 'card' }, chatList(null)));
}

function chatCard(uuid) {
  return el('div', { class: 'card' }, el('h2', {}, 'Chat history'), chatList(uuid));
}

// ---------- Ping (profile) ----------

// Server-measured ping for one player: summary chips, a STEADY/UNSTABLE badge, the chart with
// red bands on spikes, and a plain-language summary. Filled in once the numbers arrive.
function pingCard(uuid) {
  const body = el('div', {}, el('p', { class: 'muted' }, 'Loading ping…'));
  const badge = el('span');
  const card = el('div', { class: 'card' }, el('div', { class: 'spread' },
    el('h2', {}, 'Ping', el('span', { class: 'sub' }, '  server-measured, every minute while online')), badge), body);
  (async () => {
    const d = await api('GET', '/api/ping?player=' + encodeURIComponent(uuid));
    if (!d.samples) {
      body.replaceChildren(el('p', { class: 'muted' }, 'No ping recorded yet. Hycon measures it every minute while the player is online.'));
      return;
    }
    badge.className = d.steady ? 'pill good' : 'pill warn';
    badge.textContent = d.steady ? 'Steady' : 'Unstable';
    const chip = (v, unit, label, warn) => el('div', { class: 'chip-stat' + (warn ? ' warn' : '') },
      el('div', { class: 'v' }, String(v), unit ? el('span', {}, unit) : null), el('div', { class: 'l' }, label));
    const spikes = [];
    for (let i = 0; i < d.points.length; i++) {
      const [t, ms] = d.points[i];
      const calm = (k) => k < 0 || k >= d.points.length || d.points[k][1] < 150;
      if (ms >= 250 && calm(i - 1) && calm(i + 1)) spikes.push([t - 30000, t + 30000]);
    }
    const near = (t) => { let best = d.points[0]; for (const pt of d.points) if (Math.abs(pt[0] - t) < Math.abs(best[0] - t)) best = pt; return best[1]; };
    const byTime = new Map(d.kills.map((k) => [k.time, k]));
    const series = { title: 'Ping', unit: 'ms', area: true, lines: ['Ping'], gaps: spikes, zoomable: true, thresholds: [[150, 'warn'], [250, 'bad']], points: d.points.map(([t, ms]) => [0, t, ms]),
      marks: d.kills.map((k) => [k.time, k.kill && k.ping >= 0 ? k.ping : near(k.time), k.kill ? (k.ping >= 150 ? 'killhigh' : 'kill') : 'death']),
      markText: (t) => { const k = byTime.get(t); return (k.kill ? 'Killed ' : 'Killed by ') + k.other + (k.kill && k.ping >= 0 ? ' at ' + k.ping + ' ms' : ''); } };
    const verdict = d.killCount === 0 ? null
      : el('div', { class: 'verdict ' + (d.lagSuspect ? 'warn' : 'ok') }, d.lagSuspect
        ? d.highPingKills + ' of ' + d.killCount + ' kills came during high ping (over 150 ms), ' + d.spikeKills + ' on a spike. Worth an eye.'
        : 'Only ' + d.highPingKills + ' of ' + d.killCount + ' kills came during high ping - no sign of kills riding the lag.');
    const extra = el('div', { class: 'chips-stat', hidden: true },
      chip(d.average, 'ms', 'Average'), chip(d.best, 'ms', 'Best'), chip(d.jitter, 'ms', 'Jitter', d.jitter >= 30),
      chip(d.over150, '%', '≥ 150 ms', d.over150 > 5), chip(d.over250, '%', '≥ 250 ms', d.over250 > 1), chip(d.samples, '', 'Samples'));
    const more = el('button', { class: 'chip-more', on: { click: () => { extra.hidden = !extra.hidden; more.textContent = extra.hidden ? 'More' : 'Less'; } } }, 'More');
    body.replaceChildren(
      el('div', { class: 'chips-stat' },
        chip(d.median, 'ms', 'Median'), chip(d.p95, 'ms', '95% under', d.p95 >= 150),
        chip(d.worst, 'ms', 'Worst', d.worst >= 250), chip(d.spikes, '', 'Spikes', d.spikes > 0), more),
      extra,
      el('p', { class: 'muted' }, 'Last ' + d.days + ' days. Each point is a one-minute average; red bands are spikes (a short lag burst of 250 ms or more). '
        + 'Click the chart, then scroll to zoom; drag to pan.'),
      chart(series),
      el('div', { class: 'legend-row' }, el('span', {}, el('i', { class: 'lg kill' }), 'Kill'), el('span', {}, el('i', { class: 'lg killhigh' }), 'Kill at high ping'),
        el('span', {}, el('i', { class: 'lg death' }), 'Death'), el('span', {}, el('i', { class: 'lg spike' }), 'Ping spike')),
      verdict,
      el('p', { class: 'muted' }, el('b', { class: d.spikes ? 'bad' : '' }, d.spikes + (d.spikes === 1 ? ' spike' : ' spikes')),
        ' over 250 ms · worst ', el('b', {}, d.worst + ' ms'), ' at ' + fmtTime(d.worstAt) + '. A spike is a brief lag burst; '
        + 'steady means 95% of minutes under 150 ms and little jitter.'));
  })().catch((e) => body.replaceChildren(el('p', { class: 'bad' }, e.message)));
  return card;
}

// ---------- Live console ----------

// A console line with its leading [tags] coloured: the time dim, the level by severity, the logger blue.
function logLine(text, cls) {
  const line = el('div', { class: cls });
  let rest = text;
  // Hytale starts a line with a bare "17:45:18" before its [LEVEL] [Source] tags.
  const time = /^\s*\d{1,2}:\d{2}:\d{2}(\.\d+)?/.exec(rest);
  if (time) { line.append(el('span', { class: 'lt' }, time[0])); rest = rest.slice(time[0].length); }
  for (let m; (m = /^\s*\[[^\]]*\]/.exec(rest));) {
    const tag = m[0], inner = tag.trim().slice(1, -1).trim();
    const kind = /^\d{2,4}[/:-]/.test(inner) ? 'lt' : /^(INFO|FINE|CONFIG)$/i.test(inner) ? 'li'
      : /^WARN/i.test(inner) ? 'lw' : /^(SEVERE|ERROR)$/i.test(inner) ? 'le' : 'lg';
    line.append(el('span', { class: kind }, tag));
    rest = rest.slice(tag.length);
  }
  line.append(rest);
  return line;
}

function consoleView(view) {
  const box = el('div', { id: 'console', class: 'mono' });
  const input = el('input', { class: 'mono', placeholder: 'Command, e.g. who  (runs with full console rights)', autocomplete: 'off' });
  // Tab completion: the server answers with full replacements for the last word.
  const picks = el('div', { class: 'complete-list', hidden: true });
  let cycle = null;   // { base, options, i } while pressing Tab repeatedly
  const lastWordStart = (v) => v.lastIndexOf(' ') + 1;
  const apply = (base, word) => { input.value = base + word; };
  async function tabComplete() {
    if (cycle) {            // Tab again: next choice
      cycle.i = (cycle.i + 1) % cycle.options.length;
      apply(cycle.base, cycle.options[cycle.i]);
      [...picks.children].forEach((c, k) => c.classList.toggle('on', k === cycle.i));
      return;
    }
    const v = input.value;
    let d;
    try { d = await api('GET', '/api/complete?line=' + encodeURIComponent(v)); } catch (e) { toast(e.message, true); return; }
    const base = v.slice(0, lastWordStart(v));
    const kinds = new Map(d.options.map((o) => [o.text, o.kind]));
    d.options = d.options.map((o) => o.text);
    if (!d.options.length) { toast('Nothing to complete'); return; }
    if (d.options.length === 1) { apply(base, d.options[0] + ' '); return; }
    cycle = { base, options: d.options, i: 0 };
    apply(base, d.options[0]);
    picks.replaceChildren(...d.options.map((o, k) => el('div', { class: (k === 0 ? 'on ' : '') + 'k-' + kinds.get(o), title: { online: 'Online', offline: 'Offline' }[kinds.get(o)] || '', on: { mousedown: (ev) => {
      ev.preventDefault(); apply(base, o + ' '); cycle = null; picks.hidden = true; input.focus();
    } } }, o)));
    picks.hidden = false;
  }
  input.addEventListener('blur', () => { picks.hidden = true; cycle = null; });
  const history = []; let hi = 0;
  S.logAfter = -1;

  // Status bar: TPS, players, memory, uptime (and Stop for admins).
  const stat = (label) => { const v = el('b', {}, '–'); return [el('span', { class: 'cs-item' }, el('span', { class: 'muted' }, label + ' '), v), v]; };
  const [tpsI, tpsV] = stat('TPS'), [onI, onV] = stat('Players'), [memI, memV] = stat('Memory'), [upI, upV] = stat('Uptime');
  const hm = (ms) => { const m = Math.floor(ms / 60000); return m >= 1440 ? Math.floor(m / 1440) + 'd ' + Math.floor(m % 1440 / 60) + 'h' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm'; };
  async function loadStatus() {
    try {
      const d = await api('GET', '/api/status');
      tpsV.textContent = d.tps < 0 ? '–' : d.tps + ' / ' + d.targetTps;
      tpsV.className = d.tps >= 0 && d.tps < d.targetTps * 0.8 ? 'bad' : '';
      onV.textContent = d.online;
      memV.textContent = d.memoryMb + ' / ' + d.memoryMaxMb + ' MB';
      memV.className = d.memoryMb > d.memoryMaxMb * 0.9 ? 'bad' : '';
      upV.textContent = hm(d.uptimeMs);
      if (restartBtn) restartBtn.hidden = !d.amp;
    } catch (e) { /* next poll */ }
  }
  // Start can't live here: while the server is stopped, so is this panel (start it in AMP).
  const power = (word, path, question) => can('ADMIN') ? el('button', { class: 'danger', on: { click: async () => {
    if (!confirm(question)) return;
    if ((prompt('Type ' + word + ' to confirm') || '').trim().toUpperCase() !== word) { toast('Cancelled'); return; }
    try { const r = await api('POST', path, {}); toast(r.message); } catch (e) { toast(e.message, true); }
  } } }, word.charAt(0) + word.slice(1).toLowerCase() + ' server') : null;
  const restartBtn = power('RESTART', '/api/server/restart', 'Restart the server for everyone? It saves first and is back in a minute or two.');
  const stopBtn = power('STOP', '/api/server/stop', 'Stop the server for everyone? It saves first. Start it again in AMP (this panel is offline while it is stopped).');
  if (restartBtn) restartBtn.hidden = true; // shown once /api/status says AMP is set up
  const statusBar = el('div', { class: 'console-status' }, tpsI, onI, memI, upI, el('span', { style: 'flex:1' }), restartBtn, stopBtn);

  // Tools: log downloads and alerts.
  let alerts = false;
  try { alerts = localStorage.getItem('hycon.alerts') === '1'; } catch (e) { /* no storage */ }
  const alertBox = el('input', { type: 'checkbox', checked: alerts, on: { change: async () => {
    alerts = alertBox.checked;
    try { localStorage.setItem('hycon.alerts', alerts ? '1' : '0'); } catch (e) { /* no storage */ }
    if (alerts && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
  } } });
  let audio = null;
  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(audio.destination);
      o.start(); o.stop(audio.currentTime + 0.18);
    } catch (e) { /* no sound */ }
  }
  let lastAlert = 0;
  function alertFor(text) {
    const kind = /\[(SEVERE|ERROR)\]|Exception|crash/i.test(text) ? 'Error' : /\bbann?ed\b/i.test(text) ? 'Ban' : null;
    if (!alerts || !kind || Date.now() - lastAlert < 10000) return;
    lastAlert = Date.now();
    beep();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification('Hycon: ' + kind, { body: text.slice(0, 180) });
  }
  const tools = el('div', { class: 'row console-tools' },
    can('OWNER') ? el('a', { class: 'button', href: '/api/log/download?range=hour' }, 'Download last hour') : null,
    can('OWNER') ? el('a', { class: 'button', href: '/api/log/download?range=today' }, "Download today's log") : null,
    el('label', { class: 'muted', title: 'A sound (and a notification while this tab is hidden) on errors, crashes and bans' }, alertBox, ' Alert me on errors and bans'));

  // Broadcast: an announcement in every player's chat.
  const bcText = el('input', { placeholder: 'Announcement to every player, e.g. Restart in 5 minutes!', maxlength: 300 });
  const bcColor = el('input', { type: 'color', value: '#ffaa00', title: 'Colour of [Announcement]' });
  const broadcast = el('form', { class: 'row', on: { submit: async (e) => {
    e.preventDefault();
    const message = bcText.value.trim();
    if (!message) return;
    try { const r = await api('POST', '/api/broadcast', { message, color: bcColor.value }); toast(r.message); bcText.value = ''; } catch (err) { toast(err.message, true); }
  } } }, bcText, bcColor, el('button', { class: 'primary', type: 'submit' }, 'Announce'));

  view.append(statusBar, el('div', { class: 'card' }, el('h2', {}, 'Console'), tools, box,
    can('ADMIN') ? el('form', { class: 'row', on: { submit: async (e) => {
      e.preventDefault();
      const cmd = input.value.trim();
      if (!cmd) return;
      history.push(cmd); hi = history.length;
      input.value = '';
      try {
        const r = await api('POST', '/api/command', { command: cmd });
        if (r.error) toast(r.error, true);
        if (!r.finished) toast('Still running; later output appears in the log');
      } catch (err) { toast(err.message, true); }
    } } }, el('div', { class: 'complete-box' }, input, picks), el('button', { class: 'primary', type: 'submit' }, 'Run'))
      : el('p', { class: 'muted' }, 'Running commands needs the ADMIN level.')),
    can('ADMIN') ? el('p', { class: 'muted' }, 'Tab completes commands and player names; press it again to go through the choices.') : null,
    el('div', { class: 'card' }, el('h2', {}, 'Announcement'), broadcast));
  let firstPoll = true, polls = 0;
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') { e.preventDefault(); tabComplete(); return; }
    if (e.key !== 'Shift') { cycle = null; picks.hidden = true; }
    if (e.key === 'Escape') return;
    if (e.key === 'ArrowUp' && hi > 0) { input.value = history[--hi]; e.preventDefault(); }
    if (e.key === 'ArrowDown') { hi = Math.min(history.length, hi + 1); input.value = history[hi] || ''; e.preventDefault(); }
  });
  every(1500, async () => {
    if (polls++ % 4 === 0) loadStatus(); // the status bar every ~6 s
    try {
      const d = await api('GET', '/api/log?after=' + S.logAfter);
      if (!d.lines.length) { firstPoll = false; return; }
      const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
      for (const [seq, text] of d.lines) {
        S.logAfter = seq;
        const cls = text.startsWith('[Hycon]') ? 'mine' : /\[(SEVERE|ERROR)\]/.test(text) ? 'err' : /\[WARN/.test(text) ? 'warn' : '';
        box.append(logLine(text, cls));
        if (!firstPoll) alertFor(text);
      }
      while (box.childElementCount > 2000) box.firstChild.remove();
      if (stick) box.scrollTop = box.scrollHeight;
      firstPoll = false;
    } catch (e) { /* shown by the next successful poll */ }
  }, true); // also while hidden: the error and ban alerts are for a tab in the background
  if (can('ADMIN')) input.focus();
}

// ---------- Audit + accounts ----------

function audit(view) {
  const body = el('tbody');
  view.append(el('div', { class: 'card' }, el('h2', {}, 'Audit log'), el('p', { class: 'muted' }, 'Newest 200 entries. The full history is in audit.log in the Hycon folder.'),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Time'), el('th', {}, 'Account'), el('th', {}, 'Address'), el('th', {}, 'Action'), el('th', {}, 'Target'), el('th', {}, 'Detail'))), body)));
  (async () => {
    const d = await api('GET', '/api/audit');
    body.replaceChildren(...d.entries.map((e) => el('tr', {}, el('td', {}, fmtTime(e.time)), el('td', {}, e.admin), el('td', { class: 'mono' }, e.ip),
      el('td', { class: e.ok ? '' : 'bad' }, e.action + (e.ok ? '' : ' ✗')), el('td', {}, e.target || ''), el('td', {}, e.detail || ''))));
  })().catch((e) => toast(e.message, true));
}

// ---------- Schedule: restarts and repeating announcements ----------

function scheduleView(view) {
  const times = el('input', { placeholder: 'e.g. 04:00, 16:00 (empty = no daily restart)' });
  const warns = el('input', { placeholder: 'e.g. 15, 5, 1' });
  const next = el('p', { class: 'muted' });
  const how = el('p', { class: 'muted small' });
  const soon = el('input', { type: 'number', min: 1, max: 1440, value: 10 });
  const oneOff = el('div');
  const annBody = el('div', { class: 'annlist' });
  const annRow = (a = { text: '', everyMinutes: 30 }) => {
    const text = el('input', { maxlength: 300, placeholder: 'Announcement text', value: a.text });
    const every = el('input', { type: 'number', min: 1, max: 1440, value: a.everyMinutes, class: 'every' });
    const row = el('div', { class: 'row annrow' }, text, el('span', { class: 'muted' }, 'every'), every, el('span', { class: 'muted' }, 'min'),
      el('button', { type: 'button', class: 'ghost', on: { click: () => row.remove() } }, 'Remove'));
    row.read = () => ({ text: text.value.trim(), everyMinutes: Number(every.value) });
    return row;
  };
  const list = (input) => input.value.split(/[,\s]+/).map((v) => v.trim()).filter(Boolean);
  const save = async () => {
    try {
      const r = await api('POST', '/api/schedule/save', { restartTimes: list(times), warnMinutes: list(warns).map(Number),
        announcements: [...annBody.children].map((row) => row.read()).filter((a) => a.text) });
      toast(r.message);
      load();
    } catch (e) { toast(e.message, true); }
  };
  const restartSoon = async () => {
    try { toast((await api('POST', '/api/schedule/restart-in', { minutes: Number(soon.value) })).message); load(); } catch (e) { toast(e.message, true); }
  };
  async function load() {
    const d = await api('GET', '/api/schedule');
    times.value = d.restartTimes.join(', ');
    warns.value = d.warnMinutes.join(', ');
    next.replaceChildren(...(d.next > 0 ? ['Next restart:', ' ', el('b', {}, fmtTime(d.next)), ' (' + span(d.next - Date.now()) + ')'] : ['No restart planned.']));
    how.textContent = (d.amp ? 'Restarts go through AMP, which starts the server again.'
      : 'AMP isn\'t set up, so a restart stops the server: your host must start it again by itself.') + ' Times are in ' + d.zone + '.';
    oneOff.replaceChildren(d.oneOff > Date.now()
      ? el('p', { class: 'row' }, el('span', {}, 'Restart planned for ', el('b', {}, fmtTime(d.oneOff))),
        el('button', { on: { click: async () => { try { toast((await api('POST', '/api/schedule/cancel')).message); load(); } catch (e) { toast(e.message, true); } } } }, 'Cancel'))
      : el('p', { class: 'row' }, el('span', {}, 'Restart in'), soon, el('span', { class: 'muted' }, 'minutes'),
        el('button', { class: 'danger', disabled: d.blocked, on: { click: restartSoon } }, 'Schedule restart')));
    annBody.replaceChildren(...d.announcements.map(annRow));
  }
  view.append(
    el('div', { class: 'card' }, el('h2', {}, 'Daily restarts'),
      el('label', {}, 'Restart at (24-hour times)'), times,
      el('label', {}, 'Warn players this many minutes before'), warns,
      el('p', { class: 'muted small' }, 'Players also get a last warning 30 and 10 seconds before.'), next, how),
    el('div', { class: 'card' }, el('h2', {}, 'Restart soon'), oneOff),
    el('div', { class: 'card' }, el('h2', {}, 'Announcements'),
      el('p', { class: 'muted' }, 'Each one is sent to every player\'s chat on its own timer.'), annBody,
      el('p', {}, el('button', { type: 'button', on: { click: () => annBody.append(annRow()) } }, 'Add announcement'))),
    el('p', {}, el('button', { class: 'primary', on: { click: save } }, 'Save schedule')));
  load().catch((e) => toast(e.message, true));
}

// ---------- Security checklist (owners) ----------

const CHECK_MARK = { bad: '!', warn: '!', info: 'i', ok: '\u2713' };

function securityView(view) {
  const list = el('div', { class: 'checks' }, el('p', { class: 'muted' }, 'Checking…'));
  const summary = el('div', { class: 'checksum' });
  view.append(el('div', { class: 'card' }, el('div', { class: 'spread' }, el('h2', {}, 'Security checklist'), summary), list));
  api('GET', '/api/security').then((d) => {
    const bad = d.checks.filter((c) => c.level === 'bad').length, warn = d.checks.filter((c) => c.level === 'warn').length;
    S.securityIssues = bad;
    summary.replaceChildren(el('span', { class: 'pill ' + (bad ? 'bad' : warn ? 'warn' : 'good') },
      bad ? count(bad, 'problem', 'problems') : warn ? count(warn, 'suggestion', 'suggestions') : 'All good'));
    list.replaceChildren(...d.checks.map((c) => el('div', { class: 'check ' + c.level },
      el('span', { class: 'mark' }, CHECK_MARK[c.level] || ''),
      el('div', {}, el('div', { class: 'ctitle' }, c.title), el('div', { class: 'muted' }, c.detail)))));
  }).catch((e) => list.replaceChildren(el('p', { class: 'bad' }, e.message)));
}

// ---------- My account: password and two-factor login ----------

function myAccount(view) {
  const pw = passwordForm(false);
  pw.classList.remove('narrow');
  view.append(pw, twoFactorCard());
}

// Two-factor: off shows a Turn on button that walks through the app setup; on shows how to turn it off.
function twoFactorCard() {
  const card = el('div', { class: 'card' });
  const on = S.me.twoFactor;
  const head = el('div', { class: 'spread' }, el('h2', {}, 'Two-factor login'), el('span', { class: 'pill ' + (on ? 'good' : 'dim') }, on ? 'On' : 'Off'));
  const why = el('p', { class: 'muted' }, 'With two-factor on, logging in also needs the 6-digit code from an authenticator app on your phone '
    + '(Google Authenticator, Microsoft Authenticator, Authy, 1Password and others). A stolen password alone is then not enough.');
  const password = el('input', { type: 'password', autocomplete: 'current-password' });
  const code = el('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '123456' });
  const msg = el('p', { class: 'bad' });
  const send = (path) => async (e) => {
    e.preventDefault();
    try {
      const r = await api('POST', path, { password: password.value, code: code.value });
      if (r.csrf) S.csrf = r.csrf;
      toast(r.message);
      await boot();
    } catch (err) { msg.textContent = err.message; code.value = ''; }
  };
  if (on) {
    card.append(head, why, el('form', { on: { submit: send('/api/2fa/disable') } },
      el('label', {}, 'Your password'), password, el('label', {}, 'Code from your app'), code,
      el('p', {}, el('button', { class: 'danger', type: 'submit' }, 'Turn off')), msg));
    return card;
  }
  const start = el('button', { class: 'primary', on: { click: async () => {
    try {
      const d = await api('POST', '/api/2fa/start');
      const grouped = d.secret.match(/.{1,4}/g).join(' ');
      // The server draws the QR code, so the key never goes to an outside QR service.
      start.replaceWith(el('form', { class: 'twofa', on: { submit: send('/api/2fa/enable') } },
        el('p', {}, el('b', {}, '1.'), ' ', 'Scan this QR code with your authenticator app. In Google Authenticator: tap +, then Scan a QR code.'),
        el('img', { class: 'qr', src: d.qr, alt: 'QR code for your authenticator app' }),
        el('p', { class: 'muted' }, "Can't scan it? Type this setup key instead, or open the link on your phone:"),
        el('div', { class: 'setupkey mono' }, grouped),
        el('p', { class: 'row' }, el('button', { type: 'button', on: { click: () => navigator.clipboard.writeText(d.secret).then(() => toast('Key copied')) } }, 'Copy key'),
          el('a', { class: 'button', href: d.uri }, 'Open in authenticator app')),
        el('p', {}, el('b', {}, '2.'), ' ', 'Type the 6-digit code the app shows, and your password:'),
        el('label', {}, 'Code from your app'), code, el('label', {}, 'Your password'), password,
        el('p', {}, el('button', { class: 'primary', type: 'submit' }, 'Turn on')), msg));
      code.focus({ preventScroll: true }); // the QR code above must stay in view
    } catch (err) { toast(err.message, true); }
  } } }, 'Turn on two-factor');
  card.append(head, why, el('p', {}, start));
  return card;
}

// Owners write the presets as text, one offence per line; the server checks every step before saving.
function presetsView(view) {
  const text = el('textarea', { rows: 10, spellcheck: 'false', class: 'mono presettext' });
  const save = async () => {
    try { toast((await api('POST', '/api/presets/save', { text: text.value })).message); } catch (e) { toast(e.message, true); }
  };
  view.append(el('div', { class: 'card' }, el('h2', {}, 'Punishment presets'),
    el('p', { class: 'muted' }, 'One offence per line: its name, a colon, then its steps from the first offence to the last. '
      + 'Steps are warn, kick, mute <time> or ban <time>, with times like 30m, 12h, 7d, 2w or permanent. '
      + 'Past the last step, a player gets the last step again.'),
    el('p', { class: 'mono small muted' }, 'Spam: warn, mute 30m, mute 1d, ban 1d'),
    text, el('p', { class: 'row' }, el('button', { class: 'primary', on: { click: save } }, 'Save presets'))));
  api('GET', '/api/presets').then((d) => { text.value = d.text; }).catch((e) => toast(e.message, true));
}

function accounts(view) {
  const body = el('tbody');
  const secret = el('div');
  const name = el('input', { placeholder: 'New account name' });
  const lvl = el('select', {}, ...Object.keys(RANK).map((l) => el('option', { value: l }, l)));
  const showSecret = (who, pw) => secret.replaceChildren(el('div', { class: 'secret' }, 'Temporary password for ', el('b', {}, who), ': ',
    el('span', { class: 'mono' }, pw), el('div', { class: 'muted' }, 'Shown once. They must change it at first login.')));
  const levelSelect = (a) => {
    const s = el('select', { on: { change: async () => {
      try { await api('POST', '/api/accounts/level', { name: a.name, level: s.value }); toast('Level changed'); } catch (e) { toast(e.message, true); render(); }
    } } }, ...Object.keys(RANK).map((l) => el('option', { value: l, selected: l === a.level }, l)));
    return s;
  };
  view.append(el('div', { class: 'card' }, el('h2', {}, 'Panel accounts'),
    el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Name'), el('th', {}, 'Level'), el('th', {}, 'Two-factor'), el('th', {}, 'Status'), el('th', {}))), body),
    el('h3', {}, 'Add account'),
    el('div', { class: 'row' }, name, lvl, el('button', { class: 'primary', on: { click: async () => {
      try { const r = await api('POST', '/api/accounts/create', { name: name.value.trim(), level: lvl.value }); showSecret(name.value.trim(), r.password); name.value = ''; load(); } catch (e) { toast(e.message, true); }
    } } }, 'Create')), secret,
    el('p', { class: 'muted' }, "VIEWER sees players, bans and dashboards. MODERATOR also kicks, bans and reads the console. ADMIN also runs console commands and reads the audit log. OWNER also manages accounts. A locked account keeps its level but can't log in. A plugin can keep these in step with in-game staff (PrisonCore: an account named after the player) once you add it to AccountPlugins in hycon.json.")));
  async function load() {
    const d = await api('GET', '/api/accounts');
    body.replaceChildren(...d.accounts.map((a) => el('tr', {}, el('td', {}, a.name), el('td', {}, levelSelect(a)),
      el('td', {}, el('span', { class: 'pill ' + (a.twoFactor ? 'good' : 'dim') }, a.twoFactor ? 'On' : 'Off')),
      el('td', { class: 'muted' }, a.locked ? el('span', { class: 'pill bad' }, 'Locked') : a.mustChange ? 'must change password' : ''),
      el('td', { class: 'actions' },
        a.twoFactor ? el('button', { on: { click: async () => {
          if (!confirm('Remove two-factor from ' + a.name + "? Use this when they lost their phone. They are logged out.")) return;
          try { toast((await api('POST', '/api/accounts/2fa-reset', { name: a.name })).message); load(); } catch (e) { toast(e.message, true); }
        } } }, 'Remove two-factor') : null,
        el('button', { on: { click: async () => {
          if (!a.locked && !confirm('Lock ' + a.name + "? They are logged out and can't log in until it is unlocked.")) return;
          try { await api('POST', '/api/accounts/lock', { name: a.name, locked: a.locked ? '0' : '1' }); toast(a.locked ? 'Unlocked' : 'Locked'); load(); } catch (e) { toast(e.message, true); }
        } } }, a.locked ? 'Unlock' : 'Lock'),
        el('button', { on: { click: async () => {
          if (!confirm('Give ' + a.name + ' a new temporary password? They are logged out.')) return;
          try { showSecret(a.name, (await api('POST', '/api/accounts/reset', { name: a.name })).password); load(); } catch (e) { toast(e.message, true); }
        } } }, 'Reset password'),
        el('button', { class: 'danger', on: { click: async () => {
          if (!confirm('Remove account ' + a.name + '?')) return;
          try { await api('POST', '/api/accounts/delete', { name: a.name }); load(); } catch (e) { toast(e.message, true); }
        } } }, 'Remove')))));
  }
  load().catch((e) => toast(e.message, true));
}

// ---------- Reports ----------

function reportsView(view) {
  let status = 'open';
  const body = el('tbody');
  const seg = el('div', { class: 'seg' });
  const drawSeg = () => seg.replaceChildren(...[['open', 'Open'], ['handled', 'Handled'], ['dismissed', 'Dismissed'], ['all', 'All']]
    .map(([k, t]) => el('button', { class: k === status ? 'on' : '', on: { click: () => { status = k; drawSeg(); load(); } } }, t)));
  drawSeg();
  view.append(el('div', { class: 'card' }, el('div', { class: 'spread' },
    el('div', {}, el('h2', {}, 'Reports'), el('span', { class: 'muted' }, 'Players report with /report <player> <reason>. Staff with hycon.reports.notify see new ones in chat.')), seg),
    el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'When'), el('th', {}, 'Reported'), el('th', {}, 'By'),
      el('th', {}, 'Reason'), el('th', {}, 'Status'), el('th', {}))), body))));
  async function close(r, st) {
    const note = st === 'handled' ? prompt('What was done? (optional, saved in their history)', '') : '';
    if (note === null) return;
    try { toast((await api('POST', '/api/reports/close', { id: r.id, status: st, note })).message); S.openReports = Math.max(0, (S.openReports || 1) - 1); render(); }
    catch (e) { toast(e.message, true); }
  }
  async function load() {
    try {
      const d = await api('GET', '/api/reports?status=' + status);
      S.openReports = d.open;
      body.replaceChildren(...d.reports.map((r) => el('tr', {},
        el('td', {}, fmtTime(r.time)),
        el('td', {}, nameLink(r.targetName, r.target), r.againstTotal > 1 ? el('span', { class: 'badge red', title: 'reports against this player' }, ' ' + r.againstTotal + '×') : null),
        el('td', {}, nameLink(r.reporterName, r.reporter)),
        el('td', {}, r.reason),
        el('td', {}, el('span', { class: r.status === 'OPEN' ? 'badge' : 'badge dim' }, r.status.toLowerCase()), r.closedBy ? el('div', { class: 'muted' }, r.closedBy + (r.note ? ': ' + r.note : '')) : null),
        el('td', { class: 'actions' }, r.status === 'OPEN' ? [
          el('button', { on: { click: () => modDialog('warn', r.target, r.targetName) } }, 'Warn'),
          el('button', { class: 'danger', on: { click: () => modDialog('ban', r.target, r.targetName) } }, 'Ban'),
          el('button', { on: { click: () => close(r, 'handled') } }, 'Handled'),
          el('button', { on: { click: () => close(r, 'dismissed') } }, 'Dismiss')] : null))));
      if (!d.reports.length) body.replaceChildren(el('tr', {}, el('td', { colspan: 6, class: 'muted' }, status === 'open' ? 'No open reports.' : 'Nothing here.')));
    } catch (e) { toast(e.message, true); }
  }
  load();
}

// ---------- Bugs ----------

function bugsView(view) {
  let status = 'open';
  const list = el('div');
  const seg = el('div', { class: 'seg' });
  const drawSeg = () => seg.replaceChildren(...[['open', 'Open'], ['fixed', 'Fixed'], ['dismissed', 'Dismissed'], ['all', 'All']]
    .map(([k, t]) => el('button', { class: k === status ? 'on' : '', on: { click: () => { status = k; drawSeg(); load(); } } }, t)));
  drawSeg();
  view.append(el('div', { class: 'card' }, el('div', { class: 'spread' },
    el('div', {}, el('h2', {}, 'Bugs'), el('span', { class: 'muted' }, 'Players report with /bug <what happened> (or the Report window). Each one has where they stood and the server warnings and errors from the 5 minutes before.')), seg)), list);
  async function close(b, st) {
    const note = st === 'fixed' ? prompt('What was fixed? (optional)', '') : '';
    if (note === null) return;
    try { toast((await api('POST', '/api/bugs/close', { id: b.id, status: st, note })).message); S.openBugs = Math.max(0, (S.openBugs || 1) - 1); render(); }
    catch (e) { toast(e.message, true); }
  }
  async function load() {
    try {
      const d = await api('GET', '/api/bugs?status=' + status);
      S.openBugs = d.open;
      list.replaceChildren(...d.bugs.map((b) => el('div', { class: 'card' },
        el('div', { class: 'spread' },
          el('div', {}, el('b', {}, fmtTime(b.time)), ' · ', nameLink(b.reporterName, b.reporter), b.where ? el('span', { class: 'muted' }, ' · ' + b.where) : null,
            ' ', el('span', { class: b.status === 'OPEN' ? 'badge' : 'badge dim' }, b.status.toLowerCase()),
            b.closedBy ? el('span', { class: 'muted' }, ' ' + b.closedBy + (b.note ? ': ' + b.note : '')) : null),
          b.status === 'OPEN' ? el('div', { class: 'actions' },
            el('button', { on: { click: () => close(b, 'fixed') } }, 'Fixed'),
            el('button', { on: { click: () => close(b, 'dismissed') } }, 'Dismiss')) : null),
        el('p', {}, b.text),
        b.serverLog ? el('details', {}, el('summary', {}, 'Server warnings and errors (' + b.serverLog.split('\n').length + ' lines)'),
          el('pre', { class: 'mono', style: 'white-space:pre-wrap;max-height:320px;overflow:auto' }, b.serverLog))
          : el('div', { class: 'muted' }, 'No server warnings or errors in the 5 minutes before.'))));
      if (!d.bugs.length) list.replaceChildren(el('div', { class: 'card muted' }, status === 'open' ? 'No open bug reports.' : 'Nothing here.'));
    } catch (e) { toast(e.message, true); }
  }
  load();
}

// ---------- Ban sharing ----------

function sharing(view) {
  const out = el('div');
  view.append(
    el('p', { class: 'muted' }, 'Share bans with other servers running Hycon. You swap one share code each way; '
      + 'nobody needs your panel address. For a global ban list, every server follows every other (or all follow one main server).'), out);
  const secret = el('div');
  const showCode = (forName, code) => secret.replaceChildren(el('div', { class: 'secret' }, 'Share code for ', el('b', {}, forName), ':',
    el('div', { class: 'mono code' }, code),
    el('p', { class: 'row' }, el('button', { on: { click: () => navigator.clipboard.writeText(code).then(() => toast('Copied')) } }, 'Copy'),
      el('span', { class: 'muted' }, 'Send it privately. They paste it under "Follow a server".'))));
  async function load() {
    const d = await api('GET', '/api/sharing');
    const act = async (path, body, okMsg) => {
      try { const r = await api('POST', path, body); toast(r.message || okMsg); await load(); return r; } catch (e) { toast(e.message, true); return null; }
    };
    const addr = el('input', { value: d.publicAddress || '', placeholder: 'e.g. play.example.com or 203.0.113.7 (same as players use)' });
    const keyName = el('input', { placeholder: 'Which server gets it, e.g. "Server 2"' });
    const subName = el('input', { placeholder: 'Name, e.g. "Server 1"' });
    const subCode = el('input', { placeholder: 'Their share code (hycon1_...)', class: 'mono' });
    out.replaceChildren(
      el('div', { class: 'card' },
        el('h3', {}, 'Follow a server'),
        el('p', { class: 'muted' }, 'Their bans are added here and lifted when they lift them, checked every ' + d.intervalMinutes
          + ' minutes. Bans made on this server are never changed. Unbanning a shared player here keeps them unbanned here.'),
        el('div', { class: 'row' }, subName, subCode, el('button', { class: 'primary', on: { click: async () => {
          if (await act('/api/sharing/sub/add', { name: subName.value.trim(), code: subCode.value.trim() }, 'Following')) { subName.value = subCode.value = ''; }
        } } }, 'Follow')),
        el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Server'), el('th', {}, 'Status'),
          el('th', { class: 'num' }, 'Bans here'), el('th', {}))),
          el('tbody', {}, d.subscriptions.length ? d.subscriptions.map((x) => el('tr', {},
            el('td', {}, x.name),
            el('td', { class: x.error ? 'bad' : x.enabled ? 'good' : 'muted' },
              !x.enabled ? 'Paused' : x.error ? x.error : x.lastSync ? 'Synced ' + fmtTime(x.lastSync) : 'Waiting for first check'),
            el('td', { class: 'num' }, x.imported === undefined ? '' : String(x.imported)),
            el('td', { class: 'actions' },
              el('button', { on: { click: () => act('/api/sharing/sub/enable', { name: x.name, enabled: !x.enabled }, x.enabled ? 'Paused' : 'Resumed') } }, x.enabled ? 'Pause' : 'Resume'),
              el('button', { class: 'danger', on: { click: () => confirm('Stop following ' + x.name + '? Every ban that came from it is lifted here.')
                && act('/api/sharing/sub/remove', { name: x.name }, 'Removed') } }, 'Remove'))))
            : el('tr', {}, el('td', { colspan: 4, class: 'muted' }, 'Not following any server yet.'))))),
        el('p', {}, el('button', { on: { click: () => act('/api/sharing/sync', {}, 'Checking') } }, 'Check now'))),
      el('div', { class: 'card' },
        el('h3', {}, 'Share this server\'s bans'),
        el('label', {}, 'This server\'s address (how other servers reach it)'),
        el('div', { class: 'row' }, addr, el('button', { on: { click: () => act('/api/sharing/address', { address: addr.value }, 'Saved') } }, 'Save')),
        el('p', { class: d.shareError ? 'bad' : 'muted' }, d.shareError ? d.shareError
          : d.shareRunning ? 'Share port ' + d.sharePort + ' is open. Other servers must be able to reach this address on that port (open it in your firewall/router if needed).'
          : 'The share port (' + d.sharePort + ') opens when you create the first code.'),
        el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, el('th', {}, 'Code for'), el('th', {}, 'Created'), el('th', {}))),
          el('tbody', {}, d.keys.length ? d.keys.map((k) => el('tr', {}, el('td', {}, k.name), el('td', {}, fmtTime(k.created)),
            el('td', { class: 'actions' },
              el('button', { on: { click: async () => { const r = await act('/api/sharing/key/code', { name: k.name }); if (r) showCode(k.name, r.code); } } }, 'Show code'),
              el('button', { class: 'danger', on: { click: () => confirm('Revoke the code for ' + k.name + '? They stop receiving your bans.')
                && act('/api/sharing/key/revoke', { name: k.name }, 'Revoked') } }, 'Revoke'))))
            : el('tr', {}, el('td', { colspan: 3, class: 'muted' }, 'No codes yet.'))))),
        el('h3', {}, 'New share code'),
        el('div', { class: 'row' }, keyName, el('button', { class: 'primary', on: { click: async () => {
          const r = await act('/api/sharing/key/create', { name: keyName.value.trim() }, 'Code created');
          if (r) { showCode(keyName.value.trim(), r.code); keyName.value = ''; }
        } } }, 'Create code')), secret));
  }
  load().catch((e) => out.replaceChildren(el('p', { class: 'bad' }, e.message)));
}

// ---------- Dashboards (HyconPanel API) ----------

const RANGES = [['1h', 'Hour'], ['24h', '24 hours'], ['7d', '7 days'], ['30d', '30 days'], ['all', 'All time']];

function dashboard(view, id) {
  let range = S.range || '24h';
  const out = el('div');
  const seg = el('div', { class: 'seg' });
  const drawSeg = () => seg.replaceChildren(...RANGES.map(([r, t]) => el('button', { class: r === range ? 'on' : '',
    on: { click: () => { range = S.range = r; drawSeg(); load(); } } }, t)));
  drawSeg();
  const title = el('h1');
  view.append(el('div', { class: 'spread pagehead' }, title, seg), out);
  // Hycon's own Analytics gets its own layout and the player globe, built once so the refresh doesn't reset it.
  const globeNode = id === 'analytics' && can('MODERATOR') ? globeSection() : null;
  // Chart/table choices and the side bar pick survive the 15 s refresh.
  const modes = {};
  const panel = { id, sel: '', open: {}, reload: () => load(true) };
  async function load(force) {
    // Don't wipe a form someone is filling in.
    if (!force && [...out.querySelectorAll('input')].some((i) => i.value || i === document.activeElement)) return;
    try {
      const d = await api('GET', '/api/panel?id=' + encodeURIComponent(id) + '&range=' + range + '&sel=' + encodeURIComponent(panel.sel));
      title.textContent = d.title;
      out.replaceChildren(...(id === 'analytics' ? analyticsLayout(d.blocks, modes, panel, globeNode) : blocks(d.blocks, modes, panel)));
    } catch (e) { out.replaceChildren(el('p', { class: 'bad' }, e.message)); }
  }
  every(15000, load);
}

// Hycon's Analytics tab: headline numbers grouped into three cards, then numbered sections with
// related charts side by side. Blocks it doesn't know (added later) still show, at the end.
const KPI = [['Players', ['Online now', 'Unique players', 'Peak', 'Average']],
  ['Growth', ['New players', 'Returning', 'Came back']], ['Server', ['Uptime', 'Memory']]];

function analyticsLayout(list, modes, panel, globeNode) {
  const used = new Set();
  const take = (test) => { const b = list.find((x) => !used.has(x) && test(x)); if (b) used.add(b); return b; };
  const one = (b) => (b ? blocks([b], modes, panel) : []);
  const stats = new Map(list.filter((b) => b.type === 'stat').map((b) => [b.label, b]));
  const kpis = el('div', { class: 'kpis' }, ...KPI.map(([title, labels]) => el('div', { class: 'kpigroup' },
    el('div', { class: 'kpihead' }, title),
    el('div', { class: 'kpirow' }, ...labels.filter((l) => stats.has(l)).map((l) => {
      const b = stats.get(l); used.add(b);
      return el('div', { class: 'kpi' + (l === 'Online now' ? ' live' : '') }, el('div', { class: 'h' }, b.label), el('div', { class: 'v' }, b.value),
        b.hint ? el('div', { class: 's' }, b.hint) : null);
    })))));
  // Each section is a tab under the headline numbers; the chosen one survives the 15 s refresh.
  const section = (title, ...kids) => {
    kids = kids.flat().filter(Boolean);
    return kids.length ? [title, kids] : null;
  };
  const pair = (cls, ...nodes) => { nodes = nodes.flat().filter(Boolean); return nodes.length ? el('div', { class: cls }, ...nodes) : null; };
  const playersSeries = take((b) => b.type === 'series' && /players/i.test(b.title));
  const memorySeries = take((b) => b.type === 'series' && /memory/i.test(b.title));
  const hours = take((b) => b.type === 'columns');
  const topBars = take((b) => b.type === 'bars');
  const active = take((b) => b.type === 'table' && /most active/i.test(b.title));
  const regulars = take((b) => b.type === 'table' && /stick around/i.test(b.title));
  const heat = list.filter((b) => b.type === 'heatmap' && !used.has(b));
  heat.forEach((b) => used.add(b));
  const tabs = [
    section('Activity', one(playersSeries), pair('acols', one(hours), one(memorySeries))),
    globeNode ? section('Where players are', globeNode) : null,
    section('Players', pair('acols wide-right', one(topBars), one(active)), one(regulars)),
    section('World', blocks(heat, modes, panel)),
    section('More', blocks(list.filter((b) => !used.has(b) && b.type !== 'stat'), modes, panel))].filter(Boolean);
  return [kpis, tabbed(tabs, 'analyticsTab')];
}

// Restarts animations (the globe) that stopped while their tab was hidden.
function resumeIn(node) {
  node.querySelectorAll('[data-resume]').forEach((e) => e.resume());
}

// A row of tabs over [title, nodes] pairs, showing one at a time. The pick is kept in S[key].
function tabbed(tabs, key) {
  if (!tabs.length) return null;
  if (!tabs.some(([t]) => t === S[key])) S[key] = tabs[0][0];
  const bar = el('div', { class: 'seg tabs' }), body = el('section', { class: 'asec' });
  const show = () => {
    bar.replaceChildren(...tabs.map(([t]) => el('button', { class: t === S[key] ? 'on' : '', on: { click: () => { S[key] = t; show(); } } }, t)));
    body.replaceChildren(...tabs.find(([t]) => t === S[key])[1]);
    resumeIn(body);
  };
  show();
  return el('div', { class: 'tabbed' }, bar, body);
}

function blocks(list, modes, panel) {
  const nodes = []; let tiles = null; let grid = null; let notes = null;
  for (const b of list) {
    if (b.type !== 'note') notes = null;
    if (b.type === 'stat') { // a run of numbers: one card, laid out like Analytics' headline cards
      grid = null;
      if (!tiles) { tiles = el('div', { class: 'kpirow wrap' }); nodes.push(el('div', { class: 'kpigroup solo' }, tiles)); }
      tiles.append(el('div', { class: 'kpi' }, el('div', { class: 'h' }, b.label), el('div', { class: 'v' }, b.value), b.hint ? el('div', { class: 's' }, b.hint) : null));
      continue;
    }
    tiles = null;
    if (b.type === 'bars' || b.type === 'columns' || b.type === 'pie') {
      if (!grid) { grid = el('div', { class: 'grid3' }); nodes.push(grid); }
      grid.append(b.type === 'bars' ? barsCard(b) : b.type === 'pie' ? pieCard(b) : columnsCard(b));
      continue;
    }
    grid = null;
    if (b.type === 'note') {
      // Consecutive notes share one boxed panel; a short line without a full stop is its heading.
      const heading = b.text.length <= 40 && !/[.!?:]$/.test(b.text.trim());
      if (!notes || heading) { notes = el('div', { class: 'notebox' }); nodes.push(notes); }
      notes.append(heading ? el('h3', {}, b.text) : el('p', {}, b.text));
      continue;
    }
    else if (b.type === 'series') nodes.push(seriesCard(b, modes));
    else if (b.type === 'heatmap') {
      // Maps of several worlds in a row become one card with a tab per world.
      const last = nodes[nodes.length - 1];
      if (last && last.heatGroup) last.heatGroup.add(b); else nodes.push(heatGroup(b));
    }
    else if (b.type === 'replay') nodes.push(replayCard(b));
    else if (b.type === 'prompt' && panel) {
      nodes.unshift(promptCard(b, panel, false)); // always at the top of the tab
      if (b.popup) promptPopup(b, panel);
    }
    else if (b.type === 'table') nodes.push(el('div', { class: 'card' }, el('h3', {}, b.title), tableBox(b.columns, b.rows, b.form && panel ? b : null, panel, b.badges || [])));
    else if (b.type === 'form' && panel) nodes.push(formCard(b, panel));
    else if (b.type === 'nav' && panel) nodes.unshift(navBar(b, panel));
  }
  // A side bar puts everything else in a column to its right.
  if (nodes[0] && nodes[0].isNav) return [el('div', { class: 'editor' }, nodes[0], el('div', { class: 'editormain' }, ...nodes.slice(1)))];
  return nodes;
}

function navBar(b, panel) {
  const search = el('input', { placeholder: b.search || 'Search', on: { input: () => draw() } });
  const list = el('div');
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...b.sections.map((s) => {
      const items = s.items.filter(([, label, sub]) => !q || (label + ' ' + sub).toLowerCase().includes(q));
      const open = q || panel.open[s.title] !== false;
      const head = el('div', { class: 'navhead', on: { click: () => { panel.open[s.title] = !open; draw(); } } },
        el('span', { class: 'caret' }, open ? '\u25BE' : '\u25B8'), el('span', {}, s.title + ' '), el('span', { class: 'n' }, '(' + s.items.length + ')'),
        s.add ? el('button', { class: 'navadd', title: s.addPrompt, on: { click: async (e) => {
          e.stopPropagation();
          const name = prompt(s.addPrompt || 'Name?', '');
          if (name && name.trim()) await panelAction(panel, s.add, { name: name.trim() });
        } } }, '+') : null);
      return el('div', { class: 'navsec' }, head, open ? items.map(([id, label, sub, badge]) => el('div', {
        class: 'navitem' + (panel.sel === id ? ' on' : ''), on: { click: () => { panel.sel = id; panel.reload(); } } },
        el('div', {}, el('div', {}, label), sub ? el('div', { class: 'sub' }, sub) : null),
        el('div', { class: 'navright' }, badge ? el('span', { class: 'n' }, badge) : null,
          s.remove ? el('button', { class: 'navx', title: 'Remove', on: { click: async (e) => {
            e.stopPropagation();
            if (s.removeConfirm && !confirm(s.removeConfirm.replace('{}', label))) return;
            if (panel.sel === id) panel.sel = '';
            await panelAction(panel, s.remove, { id });
          } } }, '\u00D7') : null))) : null);
    }));
  };
  draw();
  const node = el('div', { class: 'navbar' }, search, list);
  node.isNav = true;
  return node;
}

const cell = (c) => (typeof c === 'string' && /^@\d{9,}$/.test(c) ? fmtTime(+c.slice(1)) : c);

function tableBox(columns, rows, btn, panel, badges = []) {
  const rowButton = (r) => el('td', {}, el('button', { on: { click: async () => {
    if (btn.confirm && !confirm(btn.confirm)) return;
    const values = {}; columns.forEach((c, i) => { values[c] = r[i]; });
    await panelAction(panel, btn.form, values);
  } } }, btn.button));
  const span = columns.length + (btn ? 1 : 0);
  return el('div', { class: 'tablebox' }, el('table', {}, el('thead', {}, el('tr', {}, ...columns.map((c) => el('th', {}, c)), btn ? el('th', {}) : null)),
    el('tbody', {}, rows.length ? rows.map((r) => el('tr', {}, ...r.map((c, i) => el('td', {}, badges.includes(i) && c !== ''
      ? el('span', { class: 'tag ' + (c === 'true' ? 'yes' : c === 'false' ? 'no' : '') }, c) : cell(c))), btn ? rowButton(r) : null))
      : el('tr', {}, el('td', { colspan: span, class: 'muted' }, 'Nothing yet.')))));
}

// Plugin tab actions (API 4): forms and row buttons post here, then the tab reloads.
async function panelAction(panel, form, values) {
  try { toast((await api('POST', '/api/panel/action', { id: panel.id, form, values: { ...values, _selected: panel.sel || '' } })).message); await panel.reload(); }
  catch (err) { toast(err.message, true); }
}

// A plugin's question for staff: a highlighted card pinned at the top, and once as a popup if asked for.
// Each button sends { choice: value } to the plugin's action, like a form.
const PROMPTS_OPEN = new Set();
function promptBody(b, panel, onDone) {
  const paras = b.lines.map((l) => (l.startsWith('- ') ? el('li', {}, l.slice(2)) : el('p', {}, l)));
  const body = [];
  let list = null;
  for (const p of paras) {
    if (p.tagName === 'LI') { if (!list) { list = el('ul'); body.push(list); } list.append(p); } else { list = null; body.push(p); }
  }
  const buttons = b.buttons.map(([label, value, primary]) => el('button', { class: primary ? 'btn primary' : 'btn', on: { click: async () => {
    await panelAction(panel, b.id, { choice: value });
    if (onDone) onDone();
  } } }, label));
  return [...body, el('div', { class: 'prompt-buttons' }, buttons)];
}

function promptCard(b, panel) {
  return el('div', { class: 'card prompt-card' }, el('h3', {}, b.title), ...promptBody(b, panel, null));
}

function promptPopup(b, panel) {
  const key = 'prompt-later:' + panel + ':' + b.id;
  let later = false;
  try { later = sessionStorage.getItem(key) === '1'; } catch (e) { /* storage off: show it */ }
  if (later || PROMPTS_OPEN.has(key)) return;
  PROMPTS_OPEN.add(key);
  const close = () => { overlay.remove(); PROMPTS_OPEN.delete(key); };
  const notNow = el('button', { class: 'btn', on: { click: () => {
    try { sessionStorage.setItem(key, '1'); } catch (e) { /* just close */ }
    close();
  } } }, 'Not now');
  const box = el('div', { class: 'prompt-modal', role: 'dialog', 'aria-modal': 'true' }, el('h2', {}, b.title), ...promptBody(b, panel, () => {
    try { sessionStorage.setItem(key, '1'); } catch (e) { /* closing is enough */ }
    close();
  }));
  box.querySelector('.prompt-buttons').append(notNow);
  const overlay = el('div', { class: 'prompt-overlay', on: { click: (e) => { if (e.target === overlay) notNow.click(); } } }, box);
  document.body.append(overlay);
}

function formCard(b, panel) {
  const inputs = b.fields.map(([name, label, hint, ...options]) => ({ name, label,
    input: options.length ? el('select', {}, ...options.map((o) => el('option', { value: o }, o)))
      : name === 'player' ? playerInput(hint) : el('input', { maxlength: 500, placeholder: hint }) }));
  return el('div', { class: 'card' }, el('h3', {}, b.title), el('form', { class: 'panelform', on: { submit: async (e) => {
    e.preventDefault();
    const values = {}; inputs.forEach((f) => { values[f.name] = f.input.value; });
    await panelAction(panel, b.id, values);
  } } }, ...inputs.map((f) => el('label', {}, el('span', { class: 'muted' }, f.label), f.input)), el('button', { type: 'submit' }, b.submit || 'Save')));
}

// A name box that suggests players (online or not) as you type: names starting with it first, then
// names containing it, then near misses for typos.
let playerListId = 0;
function playerInput(hint) {
  const list = el('datalist', { id: 'players-' + (++playerListId) });
  document.body.append(list);
  const input = el('input', { maxlength: 64, placeholder: hint, autocomplete: 'off', list: list.id });
  const typos = (a, b) => { // edit distance
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  };
  let t = null, seq = 0;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const q = input.value.trim().toLowerCase(), mine = ++seq;
      if (!q) { list.replaceChildren(); return; }
      try {
        let ps = (await api('GET', '/api/directory?q=' + encodeURIComponent(q))).players;
        if (!ps.length) { // no name contains it: closest spellings instead
          ps = (await api('GET', '/api/directory')).players.map((p) => ({ ...p, miss: typos(q, p.name.toLowerCase().slice(0, q.length + 2)) }))
            .filter((p) => p.miss <= Math.max(2, q.length / 3)).sort((a, b) => a.miss - b.miss);
        } else {
          ps.sort((a, b) => (b.name.toLowerCase().startsWith(q) - a.name.toLowerCase().startsWith(q)) || (b.online - a.online));
        }
        if (mine === seq) list.replaceChildren(...ps.slice(0, 10).map((p) => el('option', { value: p.name }, p.online ? 'online' : 'offline')));
      } catch (e) { /* suggestions are a nicety */ }
    }, 150);
  });
  return input;
}

const COLORS = ['#e2b54b', '#4fa3f7', '#e5534b', '#4fbf7a', '#a98bf0', '#f0884f'];
const short = (v) => Math.abs(v) >= 1e9 ? (v / 1e9).toFixed(1) + 'B' : Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M'
  : Math.abs(v) >= 1e4 ? (v / 1e3).toFixed(1) + 'k' : String(Math.round(v * 10) / 10);

function seriesCard(s, modes) {
  const key = s.title;
  const mode = modes[key] || 'chart';
  const body = el('div');
  const seg = el('div', { class: 'seg' });
  const draw = () => {
    seg.replaceChildren(...['chart', 'table'].map((m) => el('button', { class: modes[key] === m || (!modes[key] && m === 'chart') ? 'on' : '',
      on: { click: () => { modes[key] = m; draw(); } } }, m)));
    if ((modes[key] || 'chart') === 'chart') body.replaceChildren(...[legend(s), chart(s)].filter(Boolean));
    else body.replaceChildren(tableBox(['Time', ...(s.lines.length ? s.lines : [s.title])],
      seriesRows(s).reverse().map(([t, vals]) => [fmtTime(t), ...vals.map((v) => (v === undefined ? '' : short(v)))])));
  };
  modes[key] = mode;
  draw();
  return el('div', { class: 'card' }, el('div', { class: 'spread' },
    el('h3', {}, s.title, s.subtitle ? el('span', { class: 'sub' }, '  ' + s.subtitle) : null), seg), body);
}

/** [time, [value per line]] rows, one per distinct time. */
function seriesRows(s) {
  const map = new Map();
  for (const [li, t, v] of s.points) { if (!map.has(t)) map.set(t, []); map.get(t)[li] = v; }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

function legend(s) {
  if (s.lines.length < 2) return null;
  const last = [];
  for (const [li, , v] of s.points) last[li] = v;
  return el('div', { class: 'chips' }, ...s.lines.map((n, i) => {
    const dot = el('i'); dot.style.background = COLORS[i % COLORS.length];
    return el('span', { class: 'chip' }, dot, n, el('span', {}, last[i] === undefined ? '' : short(last[i])));
  }));
}

// A chart; with s.zoomable it gets + / - / fit buttons, scroll-to-zoom (after a click) and drag-to-pan
// on the time axis, plus the visible range in the corner.
function chart(s) {
  if (!s.zoomable || !s.points.length) return drawChart(s);
  let full = [Infinity, -Infinity];
  for (const [, t] of s.points) { full[0] = Math.min(full[0], t); full[1] = Math.max(full[1], t); }
  if (full[1] - full[0] < 60000) return drawChart(s);
  let win = full.slice(), armed = false;
  const box = el('div', { class: 'zoomchart' });
  const label = el('div', { class: 'zoom-range' });
  const clamp = (a, b) => {
    const span = Math.min(full[1] - full[0], Math.max(10 * 60000, b - a));   // never closer than 10 minutes
    a = Math.max(full[0], Math.min(a, full[1] - span));
    return [a, a + span];
  };
  const zoom = (f, at) => { const c = at ?? (win[0] + win[1]) / 2; win = clamp(c - (c - win[0]) * f, c + (win[1] - c) * f); draw(); };
  const fmt = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const tools = el('div', { class: 'zoom-tools' },
    el('button', { on: { click: () => zoom(0.5) } }, '+'), el('button', { on: { click: () => zoom(2) } }, '−'),
    el('button', { on: { click: () => { win = full.slice(); draw(); } } }, 'fit'));
  let svg;
  function draw() {
    const next = drawChart(s, win);
    if (svg) svg.replaceWith(next); else box.append(next);
    svg = next;
    label.textContent = fmt(win[0]) + ' → ' + fmt(win[1]);
    const toTime = (clientX) => { const r = svg.getBoundingClientRect(); return win[0] + ((clientX - r.left) / r.width * 1000 - 44) / (1000 - 54) * (win[1] - win[0]); };
    svg.addEventListener('mousedown', (e) => {
      armed = true;
      const start = e.clientX, w0 = win.slice(), r = svg.getBoundingClientRect();
      const mv = (m) => { const dt = (m.clientX - start) / r.width * (w0[1] - w0[0]); win = clamp(w0[0] - dt, w0[1] - dt); draw(); };
      const up = () => { removeEventListener('mousemove', mv); removeEventListener('mouseup', up); };
      addEventListener('mousemove', mv); addEventListener('mouseup', up);
    });
    svg.addEventListener('wheel', (e) => { if (!armed) return; e.preventDefault(); zoom(e.deltaY < 0 ? 0.8 : 1.25, toTime(e.clientX)); }, { passive: false });
    svg.addEventListener('mouseleave', () => { armed = false; });
  }
  box.append(tools, label);
  draw();
  return box;
}

function drawChart(s, win) {
  // A zoom window shows only what's inside it.
  if (win) s = { ...s, points: s.points.filter((p) => p[1] >= win[0] && p[1] <= win[1]),
    gaps: (s.gaps || []).filter((g) => g[1] >= win[0] && g[0] <= win[1]) };
  const NS = 'http://www.w3.org/2000/svg';
  const W = 1000, H = 230, L = 44, R = 10, T = 10, B = 24;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'chart');
  const mk = (tag, attrs, text, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (text !== undefined) e.textContent = text; (parent || svg).append(e); return e; };
  if (!s.points.length) { mk('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle' }, 'No data yet - samples are taken every 30 seconds'); return svg; }
  let t0 = Infinity, t1 = -Infinity, v1 = 0;
  for (const [, t, v] of s.points) { t0 = Math.min(t0, t); t1 = Math.max(t1, t); v1 = Math.max(v1, v); }
  for (const [a, b] of s.gaps || []) { t0 = Math.min(t0, a); t1 = Math.max(t1, b); }
  if (win) { t0 = win[0]; t1 = win[1]; }
  if (t1 === t0) t1 = t0 + 1;
  v1 = v1 <= 0 ? 1 : v1 * 1.1;
  // Whole-number data (players, matches) gets whole-number grid lines, never 0.3 of a player.
  if (s.points.every((p) => Number.isInteger(p[2]))) v1 = Math.max(1, Math.ceil(v1 / 4)) * 4;
  // Threshold lines (e.g. 150 / 250 ms) stay in view even when the data is far below them.
  for (const [v] of s.thresholds || []) v1 = Math.max(v1, v * 1.15);
  const x = (t) => L + (t - t0) / (t1 - t0) * (W - L - R);
  const y = (v) => T + (1 - v / v1) * (H - T - B);
  for (let i = 0; i <= 4; i++) {
    const v = v1 * i / 4;
    mk('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'grid' });
    mk('text', { x: L - 6, y: y(v) + 3, 'text-anchor': 'end' }, short(v));
  }
  const span = t1 - t0;
  for (let i = 0; i <= 6; i++) {
    const t = t0 + span * i / 6, d = new Date(t);
    mk('text', { x: x(t), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === 6 ? 'end' : 'middle' },
      span > 2 * 864e5 ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
  }
  for (const [v, kind] of s.thresholds || []) {
    if (kind === 'bad') mk('rect', { x: L, y: T, width: W - L - R, height: Math.max(0, y(v) - T), class: 'zone-bad' });
    mk('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'threshold ' + kind });
    mk('text', { x: L - 6, y: y(v) + 3, 'text-anchor': 'end', class: 'threshold-label ' + kind }, String(v));
  }
  for (const [a, b] of s.gaps || []) mk('rect', { x: x(a), y: T, width: Math.max(2, x(b) - x(a)), height: H - T - B, class: 'gap' });
  const byLine = new Map();
  for (const [li, t, v] of s.points) { if (!byLine.has(li)) byLine.set(li, []); byLine.get(li).push([t, v]); }
  const defs = mk('defs', {});
  for (const [li, pts] of byLine) {
    pts.sort((a, b) => a[0] - b[0]);
    const color = COLORS[li % COLORS.length];
    const path = pts.map(([t, v]) => x(t).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
    if (s.area && li === 0) {
      const gid = 'fill' + Math.random().toString(36).slice(2);
      const g = mk('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 }, undefined, defs);
      mk('stop', { offset: 0, 'stop-color': color, 'stop-opacity': 0.35 }, undefined, g);
      mk('stop', { offset: 1, 'stop-color': color, 'stop-opacity': 0.03 }, undefined, g);
      mk('polygon', { points: x(pts[0][0]).toFixed(1) + ',' + y(0) + ' ' + path + ' ' + x(pts[pts.length - 1][0]).toFixed(1) + ',' + y(0), fill: `url(#${gid})` });
    }
    mk('polyline', { points: path, fill: 'none', stroke: color, 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke', 'stroke-linejoin': 'round' });
  }
  for (const [t, v, kind] of s.marks || []) {
    if (t < t0 || t > t1) continue;
    const dot = mk('circle', { cx: x(t), cy: y(Math.max(0, v)), r: 5, class: 'mark ' + kind });
    dot.addEventListener('mousemove', (e) => { e.stopPropagation(); tip(e, fmtTime(t) + '\n' + (s.markText ? s.markText(t, kind) : kind)); });
  }
  // Hover: a dashed line and the values at that time.
  const rows = seriesRows(s);
  const cursor = mk('line', { y1: T, y2: H - B, class: 'cursor', visibility: 'hidden' });
  svg.addEventListener('mousemove', (e) => {
    const r = svg.getBoundingClientRect();
    const t = t0 + ((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (t1 - t0);
    let best = rows[0];
    for (const row of rows) if (Math.abs(row[0] - t) < Math.abs(best[0] - t)) best = row;
    cursor.setAttribute('x1', x(best[0])); cursor.setAttribute('x2', x(best[0])); cursor.setAttribute('visibility', 'visible');
    const names = s.lines.length ? s.lines : [s.title];
    tip(e, fmtTime(best[0]) + '\n' + best[1].map((v, i) => (v === undefined ? '' : names[i] + ': ' + short(v) + (s.unit ? ' ' + s.unit : ''))).filter(Boolean).join('\n'));
  });
  svg.addEventListener('mouseleave', () => { cursor.setAttribute('visibility', 'hidden'); tip(null); });
  return svg;
}

function tip(e, text) {
  let t = $('tip');
  if (!e) { if (t) t.hidden = true; return; }
  if (!t) { t = el('div', { id: 'tip' }); document.body.append(t); }
  t.hidden = false;
  t.replaceChildren(...text.split('\n').map((l, i) => el('div', { class: i ? '' : 'muted' }, l)));
  t.style.left = Math.min(e.clientX + 14, innerWidth - t.offsetWidth - 8) + 'px';
  t.style.top = (e.clientY + 14) + 'px';
}

function barsCard(b) {
  const max = Math.max(1e-9, ...b.items.map((i) => i[2]));
  return el('div', { class: 'card' }, el('h3', {}, b.title), b.items.length ? b.items.map(([label, note, v, text]) => {
    const fill = el('div', { class: 'fill' }); fill.style.width = Math.max(1, v / max * 100) + '%';
    return el('div', { class: 'bar' }, el('div', { class: 'top' }, el('span', {}, label, note ? el('span', { class: 'n' }, note) : null),
      el('span', { class: 't' }, text)), el('div', { class: 'track' }, fill));
  }) : el('p', { class: 'muted' }, 'Nothing yet.'));
}

// A donut chart with a legend: share and value per slice, largest first.
const PIE_COLORS = ['#e2b54b', '#4fa3f7', '#e5534b', '#4fbf7a', '#a98bf0', '#f0884f', '#5cc8c8', '#d97ab8', '#9aa0a8'];
function pieCard(p) {
  const items = [...p.items].sort((a, b) => b[1] - a[1]);
  const total = items.reduce((t, i) => t + i[1], 0);
  if (!total) return el('div', { class: 'card' }, el('h3', {}, p.title), el('p', { class: 'muted' }, 'Nothing yet.'));
  // Past 8 slices the rest go into "Other", so the chart stays readable.
  const shown = items.length > 9 ? [...items.slice(0, 8), ['Other', items.slice(8).reduce((t, i) => t + i[1], 0)]] : items;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '-60 -60 120 120');
  svg.setAttribute('class', 'pie');
  let a0 = -Math.PI / 2;
  shown.forEach(([label, v], i) => {
    const frac = v / total, a1 = a0 + frac * Math.PI * 2;
    const path = document.createElementNS(NS, 'path');
    const r = 50, ri = 30, big = frac > 0.5 ? 1 : 0;
    const pt = (rad, a) => (rad * Math.cos(a)).toFixed(2) + ' ' + (rad * Math.sin(a)).toFixed(2);
    path.setAttribute('d', frac >= 0.9999
      ? `M 0 -50 A 50 50 0 1 1 -0.01 -50 L -0.01 -30 A 30 30 0 1 0 0 -30 Z`
      : `M ${pt(r, a0)} A ${r} ${r} 0 ${big} 1 ${pt(r, a1)} L ${pt(ri, a1)} A ${ri} ${ri} 0 ${big} 0 ${pt(ri, a0)} Z`);
    path.setAttribute('fill', PIE_COLORS[i % PIE_COLORS.length]);
    path.addEventListener('mousemove', (e) => tip(e, label + '\n' + short(v) + (p.unit ? ' ' + p.unit : '') + ' · ' + Math.round(frac * 100) + '%'));
    path.addEventListener('mouseleave', () => tip(null));
    svg.append(path);
    a0 = a1;
  });
  const center = document.createElementNS(NS, 'text');
  center.setAttribute('text-anchor', 'middle'); center.setAttribute('y', 4); center.setAttribute('class', 'pie-total');
  center.textContent = short(total);
  svg.append(center);
  return el('div', { class: 'card' }, el('h3', {}, p.title), el('div', { class: 'pie-wrap' }, svg,
    el('div', { class: 'pie-legend' }, ...shown.map(([label, v], i) => {
      const dot = el('i'); dot.style.background = PIE_COLORS[i % PIE_COLORS.length];
      return el('div', {}, dot, el('span', { class: 'pl' }, label), el('span', { class: 'pv' }, short(v) + ' · ' + Math.round(v / total * 100) + '%'));
    }))));
}

// The player's game edition as a badge in Hytale's edition colours; unknown editions stay plain.
function editionBadge(edition) {
  const tier = edition.split(' ')[0].toLowerCase();
  const known = ['standard', 'supporter', 'cursebreaker'].includes(tier);
  return el('span', { class: 'edition' + (known ? ' ' + tier : ''), title: 'Hytale edition they own' }, edition);
}

// Everything below the profile's top card, one tab at a time: each plugin section (Hycon's own
// Activity, then any other plugin's), then Hycon's fixed cards. A tab builds only when first opened,
// and the chosen tab is kept when switching players.
function profileSections(uuid, extras) {
  const tabs = el('div', { class: 'seg tabs' }), bar = el('div', { class: 'row' }), out = el('div');
  const built = new Map();
  let sections = [], range = S.range || '30d';
  const seg = el('div', { class: 'seg' });
  const drawSeg = () => seg.replaceChildren(...RANGES.map(([r, t]) => el('button', { class: r === range ? 'on' : '',
    on: { click: () => { range = S.range = r; drawSeg(); load(); } } }, t)));
  drawSeg();
  const titles = () => [...sections.map((s) => s.title), ...extras.map(([t]) => t)];
  function show() {
    const all = titles();
    if (!all.includes(S.profileTab)) S.profileTab = all[0];
    tabs.replaceChildren(...all.map((t) => el('button', { class: t === S.profileTab ? 'on' : '',
      on: { click: () => { S.profileTab = t; show(); } } }, t)));
    const sec = sections.find((s) => s.title === S.profileTab);
    bar.replaceChildren(...(sec ? [el('button', { on: { click: load } }, '↻ Refresh'), seg] : []));
    if (sec) {
      out.replaceChildren(el('div', { class: 'section' },
        sec.error ? el('p', { class: 'bad' }, sec.error) : blocks(sec.blocks, {})));
      return;
    }
    const extra = extras.find(([t]) => t === S.profileTab);
    if (!built.has(extra[0])) built.set(extra[0], extra[1]());
    out.replaceChildren(built.get(extra[0]));
    resumeIn(out);
  }
  async function load() {
    try {
      sections = (await api('GET', '/api/profile-sections?player=' + encodeURIComponent(uuid) + '&range=' + range)).sections;
    } catch (e) { sections = [{ title: 'Player stats', error: e.message }]; }
    show();
  }
  show();
  load();
  // Plugin sections refresh by themselves every 30 s while the profile is open (stops once it's gone).
  const auto = setInterval(() => {
    if (!out.isConnected) { clearInterval(auto); return; }
    if (!document.hidden && sections.some((s) => s.title === S.profileTab)) load();
  }, 30000);
  return el('div', { class: 'profiletabs' }, el('div', { class: 'spread' }, tabs, bar), out);
}

function columnsCard(c) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 400, H = 170, B = 18, n = Math.max(1, c.items.length);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('class', 'cols');
  const max = Math.max(1e-9, ...c.items.map((i) => i[1]));
  const w = W / n;
  c.items.forEach(([label, v], i) => {
    const h = Math.max(v > 0 ? 2 : 1, v / max * (H - B - 6));
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', i * w + w * 0.15); r.setAttribute('width', w * 0.7); r.setAttribute('y', H - B - h); r.setAttribute('height', h);
    r.addEventListener('mousemove', (e) => tip(e, label + '\n' + short(v)));
    r.addEventListener('mouseleave', () => tip(null));
    svg.append(r);
    if (i % Math.ceil(n / 5) === 0 || i === n - 1) {
      const t = document.createElementNS(NS, 'text');
      t.setAttribute('x', i * w + w / 2); t.setAttribute('y', H - 4); t.setAttribute('text-anchor', 'middle'); t.textContent = label;
      svg.append(t);
    }
  });
  return el('div', { class: 'card' }, el('h3', {}, c.title), svg);
}

// Start once every deferred script has run: the globe, map and chart helpers live in the files
// after app.js, and a quick server answer used to reach them before they existed.
addEventListener('DOMContentLoaded', () => boot()
  .catch((e) => { $('view').replaceChildren(el('p', { class: 'bad' }, 'Could not reach the server: ' + e.message)); }));

// On a phone, tables show each row as a small card (see style.css). Each cell gets its column's
// header as data-label, so this also covers plugin tabs and tables that refresh live.
function labelCells(root) {
  for (const t of root.querySelectorAll('table')) {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!heads.length) continue;
    for (const tr of t.querySelectorAll('tbody tr')) {
      [...tr.children].forEach((td, i) => {
        const h = heads[i] || '';
        if (td.dataset.label !== h) td.dataset.label = h;
      });
    }
  }
}
new MutationObserver(() => labelCells(document)).observe(document.body, { childList: true, subtree: true });
