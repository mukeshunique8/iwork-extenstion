import { BASE, PATHS, MIN_TASKS, SiteError, page, loggedToday, siteToday, isoToday } from './lib/site.js';

// Page scripts and injected code never get to read the saved password.
chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

const fail = (code, message) => { throw new SiteError(code, message); };

/* ---------- tabs ---------- */
function nextLoad(tabId, ms = 30000) {
  return new Promise((ok, no) => {
    let started = false;
    const end = (fn, v) => { clearTimeout(t); chrome.tabs.onUpdated.removeListener(upd); chrome.tabs.onRemoved.removeListener(gone); fn(v); };
    const upd = (id, info) => {
      if (id !== tabId) return;
      if (info.status === 'loading') started = true;
      if (info.status === 'complete' && started) end(ok);
    };
    const gone = (id) => id === tabId && end(no, new SiteError('TAB', 'The iWork tab was closed.'));
    const t = setTimeout(() => end(no, new SiteError('TIMEOUT', 'iWork did not finish loading in time.')), ms);
    chrome.tabs.onUpdated.addListener(upd);
    chrome.tabs.onRemoved.addListener(gone);
  });
}

async function go(tabId, path) {
  const loaded = nextLoad(tabId);
  loaded.catch(() => {});
  await chrome.tabs.update(tabId, { url: BASE + path });
  await loaded;
}

// tab.url is only visible for iWork tabs, which is all we need.
const onPath = (tab, path) => !!tab.url && new URL(tab.url).pathname.replace(/\/$/, '') === `/${path}`;

async function findTab(windowId) {
  const scope = windowId ? { windowId } : { lastFocusedWindow: true };
  const [active] = await chrome.tabs.query({ active: true, ...scope });
  if (active?.url?.startsWith(BASE)) return active;
  return (await chrome.tabs.query({ url: `${BASE}*`, ...scope }))[0] || null;
}

async function openTab(path, windowId) {
  let tab = await findTab(windowId);
  if (!tab) {
    tab = await chrome.tabs.create({ url: 'about:blank', ...(windowId ? { windowId } : {}) });
    await go(tab.id, path);
  } else {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.status !== 'complete') await nextLoad(tab.id, 10000).catch(() => {});
    if (!onPath(await chrome.tabs.get(tab.id), path)) await go(tab.id, path);
  }
  return tab.id;
}

const exec = async (tabId, func, args = []) => (await chrome.scripting.executeScript({ target: { tabId }, func, args }))[0]?.result;
async function inject(tabId, method, args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/inpage.js'] });
  const res = await exec(tabId, (m, a) => window.__mate[m](...a), [method, args]);
  if (method !== 'status' && !res?.ok) fail('FILL', res?.message || 'The page changed while it was being filled.');
}

/* ---------- jobs ---------- */
let busy = false;
async function exclusive(fn) {
  if (busy) fail('BUSY', 'Still working on the last request.');
  busy = true;
  try { return await fn(); } finally { busy = false; }
}

const runAdd = ({ top, tasks, submit, force, windowId }) => exclusive(async () => {
  if (tasks.length < MIN_TASKS) fail('MIN', `Add at least ${MIN_TASKS} tasks.`);
  const before = await loggedToday(); // signs in again if the session has expired
  if (submit && before.length && !force) return { already: before.length };

  const tabId = await openTab(PATHS.add, windowId);
  // Left open overnight, the page still belongs to yesterday.
  if (!(await exec(tabId, (d) => document.body.innerText.includes(d), [siteToday()]))) await go(tabId, PATHS.add);

  await inject(tabId, 'add', [{ top, tasks, submit }]);
  if (!submit) return { filled: tasks.length };
  await nextLoad(tabId).catch((e) => fail(e.code, 'iWork did not accept the form. Check the page for a message before trying again.'));

  const after = await loggedToday();
  const added = after.filter((id) => !before.includes(id)).length;
  const confirmed = added >= tasks.length;
  await inject(tabId, 'status', [confirmed ? `${added} tasks added for today` : 'Submitted, but not confirmed. Check your time sheet.', 1, confirmed ? 'ok' : 'bad']).catch(() => {});
  return { added, confirmed, logged: after };
});

const runUpdate = ({ items, windowId }) => exclusive(async () => {
  await page(PATHS.home);
  const tabId = await openTab(PATHS.pending, windowId);
  await go(tabId, PATHS.pending); // always work from a fresh list
  for (const [i, item] of items.entries()) {
    if (i && !onPath(await chrome.tabs.get(tabId), PATHS.pending)) await go(tabId, PATHS.pending);
    await inject(tabId, 'update', [item, i + 1, items.length]);
    await nextLoad(tabId).catch((e) => fail(e.code, `iWork did not save ${item.taskId}. Check the page for a message.`));
  }
  // Completed and called-off tasks should have left the pending list.
  const html = await page(PATHS.pending);
  const stuck = items.filter((x) => x.status.v !== '0' && html.includes(`id="${x.id}~`)).map((x) => x.taskId);
  await inject(tabId, 'status', [stuck.length ? `Still pending: ${stuck.join(', ')}` : `${items.length} updated`, 1, stuck.length ? 'bad' : 'ok']).catch(() => {});
  return { updated: items.length - stuck.length, stuck };
});

async function openHome(windowId) {
  const { creds } = await chrome.storage.local.get('creds');
  if (!creds) { await openTab('', windowId); return {}; }
  await page(PATHS.home);
  const tab = await findTab(windowId);
  // Stay put on a working page; leave the login page behind.
  const atLogin = tab && ['', '/admin', '/admin/index'].includes(new URL(tab.url).pathname.replace(/\/$/, ''));
  if (!tab || atLogin) await openTab(PATHS.home, windowId);
  else await chrome.tabs.update(tab.id, { active: true });
  return {};
}

const jobs = { add: runAdd, update: runUpdate, open: ({ windowId }) => openHome(windowId), schedule: () => schedule() };
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.tab && !sender.url?.startsWith(chrome.runtime.getURL(''))) return; // only our own panel may start jobs
  const job = jobs[msg.type];
  if (!job) return;
  job(msg).then((data) => reply({ ok: true, ...data }), (e) => reply({ ok: false, code: e.code || 'ERROR', message: e.message }));
  return true;
});

chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {}); // must run first, inside the click
  openHome(tab.windowId).catch(() => {}); // the panel shows sign-in problems itself
});

/* ---------- daily schedule ---------- */
const at = (hhmm, d = new Date()) => { const [h, m] = hhmm.split(':').map(Number); return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m); };

async function schedule() {
  const { auto } = await chrome.storage.local.get('auto');
  await chrome.alarms.clear('daily');
  if (!auto || auto.mode === 'off') return {};
  let when = at(auto.time);
  if (when <= new Date()) when = at(auto.time, new Date(Date.now() + 864e5));
  await chrome.alarms.create('daily', { when: +when });
  return {};
}

const notify = (title, message) => chrome.notifications.create('daily', { type: 'basic', iconUrl: 'icons/128.png', title, message });

async function daily() {
  const { auto, defaults, lastAuto } = await chrome.storage.local.get(['auto', 'defaults', 'lastAuto']);
  const now = new Date();
  if (!auto || auto.mode === 'off' || lastAuto === isoToday() || !auto.days.includes(now.getDay()) || now < at(auto.time)) return;
  await chrome.storage.local.set({ lastAuto: isoToday() });
  try {
    if ((await loggedToday()).length) return;
    if (auto.mode === 'remind') return void notify("Today's tasks aren't in iWork yet", 'Click to open iWork and add them.');
    if (!defaults) fail('SETUP', 'Save your default tasks first.');
    const res = await runAdd({ ...defaults, submit: true });
    if (res.already) return;
    notify(res.confirmed ? "Today's tasks are in iWork" : 'Check iWork', res.confirmed ? `${res.added} tasks added from your defaults.` : 'The form was submitted, but the tasks are not on your time sheet.');
  } catch (e) {
    notify("Couldn't add today's tasks", e.message);
  }
}

chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'daily') daily().finally(schedule); });
chrome.runtime.onStartup.addListener(() => { daily().finally(schedule); }); // catches a time missed while the browser was closed
chrome.runtime.onInstalled.addListener(() => { schedule(); });
chrome.notifications.onClicked.addListener(async (id) => {
  chrome.notifications.clear(id);
  const win = await chrome.windows.getLastFocused();
  chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
  openHome(win.id).catch(() => {});
});
