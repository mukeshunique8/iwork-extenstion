// Everything that knows how to talk to iWork. Shared by the side panel and the service worker.
export const BASE = 'https://iwork.inetcsc.com/';
export const PATHS = {
  home: 'admin/emp_dashboard',
  add: 'admin/task_data',
  pending: 'admin/pending_task_details',
  sheet: 'admin/daily_time_sheet',
};
export const MIN_TASKS = 2;

export class SiteError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const pad = (n) => String(n).padStart(2, '0');
export const isoToday = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const siteToday = (d = new Date()) => `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`;

// The root page shows the login form even with a live session, so only /admin pages are used to judge it.
const isLoginPage = (html) => html.includes('admin/verify_login');

async function raw(path, init = {}) {
  let res;
  try {
    res = await fetch(BASE + path, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(30000), ...init });
  } catch {
    throw new SiteError('OFFLINE', 'Could not reach iWork. Check your connection and try again.');
  }
  if (!res.ok) throw new SiteError('HTTP', `iWork answered with error ${res.status}. Try again in a moment.`);
  return res.text();
}

export async function login({ id, password }) {
  await raw('admin/verify_login', { method: 'POST', body: new URLSearchParams({ username: id, yourpassword: password }) });
  if (isLoginPage(await raw(PATHS.home))) {
    throw new SiteError('BAD_CREDS', 'iWork did not accept that Employee ID and password.');
  }
}

let pendingLogin = null;
function loginOnce() {
  pendingLogin ??= (async () => {
    const { creds, credsBad } = await chrome.storage.local.get(['creds', 'credsBad']);
    if (!creds) throw new SiteError('NO_CREDS', 'Add your iWork sign-in first.');
    // Never keep retrying a rejected password: that could lock the account.
    if (credsBad) throw new SiteError('BAD_CREDS', 'Your saved password was rejected. Enter it again.');
    try {
      await login(creds);
    } catch (e) {
      if (e.code === 'BAD_CREDS') await chrome.storage.local.set({ credsBad: true });
      throw e;
    }
  })().finally(() => { pendingLogin = null; });
  return pendingLogin;
}

export async function page(path, init) {
  let html = await raw(path, init);
  if (!isLoginPage(html)) return html;
  await loginOnce();
  html = await raw(path, init);
  if (isLoginPage(html)) throw new SiteError('SESSION', 'iWork ended the session. Try again.');
  return html;
}

// Task IDs logged today, according to the Daily Time Sheet (a read-only date filter).
export async function loggedToday() {
  const html = await page(PATHS.sheet, { method: 'POST', body: new URLSearchParams({ selected_date: isoToday() }) });
  return [...new Set(html.match(/TASK\d+/g) || [])];
}

/* ---------- parsing (needs a DOM, so side panel only) ---------- */
const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
const label = (s) => clean(s).replace(/[*:]/g, '').trim();
const isPlaceholder = (o, i) => i === 0 && ['', '0', 'all'].includes(o.value);

const optionsOf = (sel) => [...sel.options]
  .filter((o, i) => !isPlaceholder(o, i))
  .map((o) => ({ v: o.value, t: clean(o.text), g: o.parentElement.label || '' }));

function toField(el, text) {
  const key = el.name.replace(/\[.*$/, '');
  const base = { key, label: text || key };
  if (el.tagName !== 'SELECT') return { ...base, type: el.tagName === 'TEXTAREA' ? 'text' : (el.type || 'text') };
  const options = optionsOf(el);
  const sel = el.options[el.selectedIndex];
  return { ...base, type: 'select', options, def: options.find((o) => sel && o.v === sel.value) || null };
}

export function parseAddForm(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const form = doc.getElementById('AddTask');
  const table = doc.getElementById('tab_logic');
  const row = table?.querySelector('tbody tr');
  if (!form || !row) throw new SiteError('LAYOUT', 'The Add Task page looks different from what this extension expects.');

  const heads = [...table.querySelectorAll('thead th')].map((th) => label(th.textContent));
  const fields = [...row.cells].flatMap((td, i) => {
    const el = td.querySelector('select, textarea, input:not([type=hidden])');
    return el?.name ? [toField(el, heads[i])] : [];
  });

  const top = [];
  for (const el of form.elements) {
    if (!el.name || el.closest('#tab_logic') || ['hidden', 'submit', 'reset', 'button'].includes(el.type)) continue;
    const text = label(el.closest('.row')?.querySelector('.col-form-label')?.textContent);
    if (el.type !== 'radio') {
      top.push(toField(el, el.name === 'work_time' ? 'Permission time' : text));
      continue;
    }
    let f = top.find((x) => x.key === el.name);
    if (!f) top.push(f = { key: el.name, label: text, type: 'radio', options: [], def: null });
    const opt = { v: el.value, t: clean(el.parentElement.textContent), g: '' };
    f.options.push(opt);
    if (el.defaultChecked) f.def = opt;
  }
  return { top, fields };
}

export function parsePending(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const table = doc.getElementById('table_id');
  if (!table) throw new SiteError('LAYOUT', 'The Pending Task page looks different from what this extension expects.');
  const heads = [...table.querySelectorAll('thead th')].map((th) => clean(th.textContent).toUpperCase());
  return [...table.querySelectorAll('tbody tr')].flatMap((tr) => {
    const badge = tr.querySelector('.edit[id]');
    if (!badge) return [];
    const id = badge.id.split('~')[0];
    const cell = (h) => clean(tr.cells[heads.indexOf(h)]?.textContent);
    const opts = (el) => (el ? optionsOf(el) : []);
    return [{
      id,
      taskId: cell('TASK ID'), name: cell('TASK NAME'), activity: cell('ACTIVITY'), project: cell('PROJECT NAME'),
      priority: cell('PRIORITY'), desc: cell('DESCRIPTION'), date: cell('DATE'),
      status: opts(doc.querySelector(`.stats_${CSS.escape(id)}`)),
      dep: opts(doc.getElementById(`inputPreDependency_${id}`)),
      time: opts(doc.getElementById(`inputEstTime_${id}`)),
    }];
  });
}

// Match a saved choice against today's options: iWork may rename or re-number them.
export function resolve(options, val) {
  if (!val) return null;
  return options.find((o) => o.v === val.v && o.t === val.t)
    || options.find((o) => o.t === val.t)
    || options.find((o) => o.v === val.v)
    || null;
}
