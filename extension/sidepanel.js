import { PATHS, MIN_TASKS, login, page, loggedToday, parseAddForm, parsePending, resolve } from './lib/site.js';

/* ---------- small helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter((k) => k != null && k !== false));
  return el;
}
const ICONS = {
  gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5', refresh: 'M20 11a8 8 0 1 0-2 6M20 5v6h-6', plus: 'M12 5v14M5 12h14',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', down: 'M6 9l6 6 6-6', check: 'M4 12.5l5.5 5.5L20 6.5', alert: 'M12 7v6M12 17v.01M12 2.5l10 18H2z',
};
function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}
let toastTimer;
function toast(msg, bad) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = bad ? 'on bad' : 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, bad ? 6500 : 3000);
}

/* ---------- state ---------- */
const S = {
  view: 'add', logged: null, form: null, top: {}, tasks: [], pending: null, edits: {},
  defaults: null, upd: null, auto: { mode: 'off', time: '10:00', days: [1, 2, 3, 4, 5] },
  empId: '', busy: null, error: null, loading: true,
};
let windowId;
let uid = 0;
const call = async (type, data = {}) => {
  const res = await chrome.runtime.sendMessage({ type, windowId, ...data });
  if (!res?.ok) throw Object.assign(new Error(res?.message || 'The extension did not respond. Try again.'), { code: res?.code });
  return res;
};

/* ---------- drafts ---------- */
const blankTask = () => ({ uid: ++uid, open: true, vals: Object.fromEntries(S.form.fields.map((f) => [f.key, f.def || null])) });
// Turn a saved value into today's equivalent, remembering what disappeared from iWork.
function hydrate(field, saved) {
  if (!saved) return field.def || null;
  if (!field.options) return { v: saved.t, t: saved.t };
  return resolve(field.options, saved) || { gone: saved.t };
}
const pickVals = (fields, saved) => Object.fromEntries(fields.map((f) => [f.key, hydrate(f, saved.find((x) => x.key === f.key)?.val)]));
function loadDraft() {
  const d = S.defaults;
  S.top = pickVals(S.form.top, d?.top || []);
  S.tasks = (d?.tasks || []).map((t) => ({ uid: ++uid, open: false, vals: pickVals(S.form.fields, t) }));
  while (S.tasks.length < MIN_TASKS) S.tasks.push(blankTask());
  S.tasks.forEach((t) => { t.open = missing(S.form.fields, t.vals).length > 0; });
}
const filled = (v) => !!v && !v.gone && !!String(v.t).trim();
const topFields = () => S.form.top.filter((f) => f.key !== 'work_time' || (S.top.permission && S.top.permission.v !== '0'));
const missing = (fields, vals) => fields.filter((f) => !filled(vals[f.key]));
const pack = (fields, vals) => fields.map((f) => ({ key: f.key, label: f.label, type: f.type, val: { v: vals[f.key].v, t: String(vals[f.key].t).trim() } }));
const payload = () => ({ top: pack(topFields(), S.top), tasks: S.tasks.map((t) => pack(S.form.fields, t.vals)) });

const statusDefault = (p) => {
  const u = S.upd || {};
  const st = resolve(p.status, u.status) || p.status.find((o) => o.v === '1') || null;
  return { on: true, status: st, dep: resolve(p.dep, u.dep), time: resolve(p.time, u.time), remarks: u.remarks || '' };
};

/* ---------- loading ---------- */
async function load() {
  S.loading = true; S.error = null; render();
  try {
    const [addHtml, pendHtml, logged] = await Promise.all([page(PATHS.add), page(PATHS.pending), loggedToday()]);
    const first = !S.form;
    S.form = parseAddForm(addHtml);
    if (first) loadDraft();
    else { // keep what was typed, re-check it against the fresh options
      const again = (fields, vals) => fields.forEach((f) => { const v = vals[f.key]; vals[f.key] = v?.gone ? v : hydrate(f, v); });
      again(S.form.top, S.top);
      S.tasks.forEach((t) => again(S.form.fields, t.vals));
    }
    setPending(parsePending(pendHtml));
    S.logged = logged;
  } catch (e) {
    if (['NO_CREDS', 'BAD_CREDS'].includes(e.code)) return welcome(e.code === 'BAD_CREDS' ? e.message : '');
    S.error = e.message;
  }
  S.loading = false; render();
}
function setPending(list) {
  S.pending = list;
  S.edits = Object.fromEntries(list.map((p) => [p.id, S.edits[p.id] || statusDefault(p)]));
}

/* ---------- fields ---------- */
function field(f, vals, { wide, onset } = {}) {
  const cur = vals[f.key];
  const box = h(f.options ? 'div' : 'label', { class: `f${wide ? ' wide' : ''}`, 'data-key': f.key }, h('span', {}, f.label));
  const set = (v) => { vals[f.key] = v; const next = field(f, vals, { wide, onset }); box.replaceWith(next); onset?.(); return next; };
  if (!f.options) {
    const type = f.type === 'date' || f.type === 'number' ? f.type : 'text';
    box.append(h('input', { class: 'text', type, value: cur?.t || '', placeholder: 'Type here', oninput: (e) => { vals[f.key] = { v: e.target.value, t: e.target.value }; box.classList.remove('miss'); onset?.(true); } }));
  } else if (f.options.length <= 4) {
    box.append(h('div', { class: 'chips', role: 'radiogroup', 'aria-label': f.label }, f.options.map((o) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(cur?.v === o.v && !cur?.gone), onclick: () => $('[aria-checked=true]', set(o))?.focus(),
    }, o.t))));
  } else {
    box.append(h('button', { type: 'button', class: `pick${filled(cur) ? '' : ' empty'}`, 'aria-haspopup': 'listbox', 'aria-label': `${f.label}: ${cur?.t || 'not set'}`, onclick: async () => {
      const o = await picker(f.label, f.options, cur);
      if (o) $('.pick', set(o)).focus(); else $('.pick', box)?.focus();
    } }, h('b', {}, filled(cur) ? cur.t : 'Choose'), icon('down')));
  }
  if (cur?.gone) box.append(h('small', { class: 'gone' }, `"${cur.gone}" is no longer in iWork. Pick again.`));
  return box;
}

function sheet(build) {
  return new Promise((done) => {
    const root = $('#sheet-root');
    const close = (v) => { root.replaceChildren(); $('#app').inert = false; removeEventListener('keydown', esc); done(v); };
    const esc = (e) => { if (e.key === 'Escape') close(null); };
    addEventListener('keydown', esc);
    $('#app').inert = true;
    root.replaceChildren(h('div', { class: 'veil', onclick: () => close(null) }), build(close));
    $('[data-focus]', root)?.focus();
  });
}
const picker = (title, options, cur) => sheet((close) => {
  const list = h('div', { class: 'list', role: 'listbox', 'aria-label': title });
  let at = 0; let shown = [];
  const mark = (i) => {
    shown[at]?.el.classList.remove('at');
    at = Math.max(0, Math.min(i, shown.length - 1));
    shown[at]?.el.classList.add('at');
    shown[at]?.el.scrollIntoView({ block: 'nearest' });
  };
  const draw = (q) => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    list.replaceChildren(); shown = []; let g = '';
    for (const o of options) {
      if (!words.every((w) => o.t.toLowerCase().includes(w))) continue;
      if (o.g && o.g !== g) list.append(h('h3', {}, g = o.g));
      const el = h('button', { type: 'button', role: 'option', 'aria-selected': String(o.v === cur?.v), onclick: () => close(o) }, o.t);
      list.append(el); shown.push({ o, el });
    }
    if (!shown.length) list.append(h('p', {}, `Nothing matches "${q}".`));
    at = 0; mark(q ? 0 : Math.max(0, shown.findIndex((x) => x.o.v === cur?.v)));
  };
  const input = h('input', { class: 'text', type: 'search', placeholder: `Search ${options.length} options`, 'aria-label': `Search ${title}`, 'data-focus': true,
    oninput: (e) => draw(e.target.value),
    onkeydown: (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark(at + (e.key === 'ArrowDown' ? 1 : -1)); }
      if (e.key === 'Enter' && shown[at]) { e.preventDefault(); close(shown[at].o); }
    } });
  const el = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h2', {}, title), input, list);
  draw(''); requestAnimationFrame(() => mark(at));
  return el;
});
const confirmSheet = (title, text, yes) => sheet((close) => h('div', { class: 'sheet', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
  h('h2', {}, title), h('p', {}, text),
  h('div', { class: 'row' }, h('button', { class: 'btn', 'data-focus': true, onclick: () => close(false) }, 'Cancel'), h('button', { class: 'btn go', onclick: () => close(true) }, yes))));

/* ---------- views ---------- */
function shell(body, foot) {
  const n = S.logged?.length ?? 0;
  const hour = new Date().getHours();
  const tab = (id, name, count) => h('button', { role: 'tab', 'aria-selected': String(S.view === id), onclick: () => go(id) }, name, count ? h('em', {}, String(count)) : null);
  const ring = h('div', { class: `ring${n >= MIN_TASKS ? ' full' : ''}`, title: `${n} tasks logged today` });
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'); svg.setAttribute('viewBox', '0 0 58 58');
  for (const c of ['t', 'v']) { const o = document.createElementNS(ns, 'circle'); for (const [k, v] of Object.entries({ cx: 29, cy: 29, r: 24, class: c })) o.setAttribute(k, v); svg.append(o); }
  const offset = () => { svg.lastChild.style.strokeDashoffset = 151 * (1 - Math.min(1, n / MIN_TASKS)); };
  requestAnimationFrame(() => requestAnimationFrame(offset));
  ring.append(svg, h('b', {}, S.logged ? String(n) : '·'));
  const old = $('main');
  const keep = old?.dataset.view === S.view && !old.dataset.loading;
  const main = h('main', { 'data-view': S.view, 'data-loading': S.loading, class: keep ? 'still' : '' }, body);
  [...main.children].forEach((c, i) => c.style.setProperty('--i', Math.min(i, 8)));
  const scroll = keep ? old.scrollTop : 0;
  $('#app').replaceChildren(
    h('header', {}, ring,
      h('div', {}, h('h1', {}, hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'),
        h('p', {}, S.logged ? (n ? `${n} task${n > 1 ? 's' : ''} logged today` : 'Nothing logged today yet') : 'Connecting to iWork')),
      h('div', { style: 'display:flex' },
        h('button', { class: `icon${S.loading ? ' spin' : ''}`, title: 'Refresh from iWork', 'aria-label': 'Refresh from iWork', disabled: S.loading || !!S.busy, onclick: load }, icon('refresh')),
        h('button', { class: `icon${S.view === 'settings' ? ' on' : ''}`, title: 'Settings', 'aria-label': 'Settings', onclick: () => go(S.view === 'settings' ? 'add' : 'settings') }, icon('gear')))),
    h('div', { class: 'tabs', role: 'tablist', 'data-at': S.view }, tab('add', 'Add'), tab('update', 'Update', S.pending?.length)),
    main, ...(foot ? [foot] : []));
  main.scrollTop = scroll;
}
function go(view) {
  if (S.busy) return;
  S.view = view; render();
}
function render() {
  if (S.view === 'settings') return shell(settingsView());
  if (S.error) return shell([h('div', { class: 'empty' }, h('div', { class: 'big bad' }, icon('alert')), h('h2', {}, "iWork didn't load"), h('p', {}, S.error), h('button', { class: 'btn go', onclick: load }, 'Try again'))]);
  if (!S.form) return shell([1, 2, 3, 4].map(() => h('div', { class: 'card skel' })));
  return S.view === 'add' ? addView() : updateView();
}
const progressBtn = () => h('button', { class: 'btn wide busy', id: 'progress', disabled: true, style: `--p:${S.busy.pct}` }, h('i'), h('span', {}, S.busy.text));

/* add */
const WIDE = new Set(['inputPriority', 'inputEstimatedhours', 'inputProject', 'inputActivitydescription', 'inputDependency', 'inputRemarks', 'inputDaily']);
function summary(t) {
  const v = (k) => (filled(t.vals[k]) ? t.vals[k].t : '');
  return [v('inputActivitydescription') || v('inputTask') || 'New task', [v('inputProject'), v('inputEstimatedhours')].filter(Boolean).join(', ') || 'Fill in the details'];
}
function taskCard(t, i) {
  const [a, b] = summary(t);
  const strong = h('strong', {}, a); const small = h('small', {}, b);
  const refresh = () => { [strong.textContent, small.textContent] = summary(t); };
  const head = h('button', { class: 'task-head', 'aria-expanded': String(t.open), onclick: () => { t.open = !t.open; card.classList.toggle('open', t.open); head.setAttribute('aria-expanded', String(t.open)); } },
    h('span', { class: 'num' }, String(i + 1)), h('span', { class: 'sum' }, strong, small), h('span', { class: 'chev' }, icon('down')));
  const card = h('section', { class: `card task${t.open ? ' open' : ''}`, 'data-uid': t.uid },
    h('div', { class: 'task-top' }, head,
      h('button', { class: 'icon', title: 'Duplicate task', 'aria-label': `Duplicate task ${i + 1}`, onclick: () => { S.tasks.splice(i + 1, 0, { uid: ++uid, open: true, vals: { ...t.vals } }); render(); $(`[data-uid="${uid}"]`).classList.add('in'); } }, icon('copy')),
      h('button', { class: 'icon', title: S.tasks.length > MIN_TASKS ? 'Remove task' : `iWork needs at least ${MIN_TASKS} tasks`, 'aria-label': `Remove task ${i + 1}`, disabled: S.tasks.length <= MIN_TASKS, onclick: () => {
        card.classList.add('out');
        setTimeout(() => { S.tasks = S.tasks.filter((x) => x !== t); render(); }, calm ? 0 : 260);
      } }, icon('trash'))),
    h('div', { class: 'fold' }, h('div', {}, h('div', { class: 'grid' }, S.form.fields.map((f) => field(f, t.vals, { wide: WIDE.has(f.key), onset: refresh }))))));
  return card;
}
function addView() {
  const body = [];
  if (S.logged?.length) body.push(h('div', { class: 'note' }, icon('check'), `Today already has ${S.logged.length} task${S.logged.length > 1 ? 's' : ''} in iWork.`));
  if (!S.defaults) body.push(h('div', { class: 'note warn' }, icon('alert'), 'First time here? Fill this in once, then save it as your defaults.'));
  body.push(
    h('section', { class: 'card' }, h('div', { class: 'grid' }, topFields().map((f) => field(f, S.top, { wide: true, onset: (typing) => { if (!typing && f.key === 'permission') render(); } })))),
    h('div', { class: 'sect' }, h('h2', {}, "Today's tasks"), h('div', {},
      S.defaults && h('button', { class: 'link', onclick: () => { loadDraft(); render(); toast('Back to your defaults'); } }, 'Reset'),
      h('button', { class: 'link', onclick: saveDefaults }, 'Save as defaults'))),
    ...S.tasks.map(taskCard),
    h('button', { class: 'addrow', onclick: () => { S.tasks.push(blankTask()); render(); const c = $(`[data-uid="${uid}"]`); c.classList.add('in'); c.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, icon('plus'), 'Add another task'));
  shell(body, h('footer', {}, S.busy ? progressBtn() : [
    h('button', { class: 'btn', title: 'Fill the iWork form without submitting it', onclick: () => runAdd(false) }, 'Fill only'),
    h('button', { class: 'btn go', onclick: () => runAdd(true) }, `Add ${S.tasks.length} tasks`)]));
}
function valid() {
  const bad = missing(topFields(), S.top).map((f) => [null, f]);
  S.tasks.forEach((t) => missing(S.form.fields, t.vals).forEach((f) => { t.open = true; bad.push([t.uid, f]); }));
  if (!bad.length) return true;
  render();
  const els = bad.map(([id, f]) => $(`${id ? `[data-uid="${id}"]` : 'main > .card:not(.task)'} [data-key="${f.key}"]`));
  els.forEach((e) => e?.classList.add('miss'));
  els[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  toast(`${bad.length} field${bad.length > 1 ? 's' : ''} still to fill in`, true);
  return false;
}
async function saveDefaults() {
  if (!valid()) return;
  S.defaults = payload();
  await chrome.storage.local.set({ defaults: S.defaults });
  render(); toast('Saved. These load every day.');
}
async function work(text, fn) {
  S.busy = { text, pct: 0 }; render();
  try { await fn(); } catch (e) {
    if (['NO_CREDS', 'BAD_CREDS'].includes(e.code)) { S.busy = null; return welcome(e.message); }
    toast(e.message, true);
  }
  S.busy = null; render();
}
async function runAdd(submit, force = false) {
  if (S.busy || !valid()) return;
  let already = 0;
  await work('Opening iWork', async () => {
    const res = await call('add', { ...payload(), submit, force });
    if (res.already) { already = res.already; return; }
    if (!submit) return toast('Filled in. Check the page, then press Submit there.');
    S.logged = res.logged;
    if (!res.confirmed) throw new Error('Submitted, but the tasks are not on your time sheet yet. Check iWork before adding again.');
    if (!S.defaults) { S.defaults = payload(); await chrome.storage.local.set({ defaults: S.defaults }); }
    confetti(); toast(`${res.added} tasks added for today`);
    setPending(parsePending(await page(PATHS.pending)));
  });
  if (already && await confirmSheet('Add more tasks today?', `iWork already has ${already} task${already > 1 ? 's' : ''} for today. This adds ${S.tasks.length} more.`, `Add ${S.tasks.length} more`)) runAdd(true, true);
}

/* update */
function pendingCard(p) {
  const e = S.edits[p.id];
  const vals = { status: e.status, dep: e.dep, time: e.time, remarks: { t: e.remarks } };
  const sync = (typing) => { Object.assign(e, { status: vals.status, dep: vals.dep, time: vals.time, remarks: vals.remarks?.t || '' }); if (!typing) render(); };
  const f = (key, label, options) => field({ key, label, options, type: options ? 'select' : 'text' }, vals, { wide: true, onset: sync });
  return h('section', { class: `card task${e.on ? ' open' : ''}`, 'data-uid': p.id },
    h('button', { class: 'task-head', style: 'width:100%', role: 'checkbox', 'aria-checked': String(e.on), onclick: () => { e.on = !e.on; render(); } },
      h('span', { class: 'num', style: e.on ? '' : 'background:var(--raise);color:transparent' }, icon('check')),
      h('span', { class: 'sum' }, h('strong', {}, p.desc || p.name), h('small', {}, [p.taskId, p.project, p.date.slice(0, 10)].filter(Boolean).join(', ')))),
    h('div', { class: 'fold' }, h('div', {}, h('div', { class: 'grid' },
      f('status', 'Status', p.status),
      e.status?.v === '1' && f('time', 'Time taken', p.time),
      e.status?.v === '0' && f('dep', 'Waiting on', p.dep),
      f('remarks', 'Remarks (optional)')))));
}
function updateView() {
  if (!S.pending.length) return shell([h('div', { class: 'empty' }, h('div', { class: 'big' }, icon('check')), h('h2', {}, 'All caught up'), h('p', {}, 'No pending tasks in iWork.'))]);
  const n = S.pending.filter((p) => S.edits[p.id].on).length;
  shell([
    h('div', { class: 'sect', style: 'margin-top:4px' }, h('h2', {}, 'Pending tasks'), h('button', { class: 'link', onclick: saveUpdDefaults }, 'Save first as default')),
    ...S.pending.map(pendingCard),
  ], h('footer', {}, S.busy ? progressBtn() : h('button', { class: 'btn go wide', disabled: !n, onclick: runUpdate }, n ? `Update ${n} task${n > 1 ? 's' : ''}` : 'Select a task to update')));
}
async function saveUpdDefaults() {
  const p = S.pending.find((x) => S.edits[x.id].on);
  if (!p) return toast('Select a task first', true);
  const { status, dep, time, remarks } = S.edits[p.id];
  S.upd = { status, dep, time, remarks };
  await chrome.storage.local.set({ upd: S.upd });
  toast('Saved. New pending tasks start with these values.');
}
async function runUpdate() {
  const items = []; const bad = [];
  for (const p of S.pending) {
    const e = S.edits[p.id];
    if (!e.on) continue;
    const need = !e.status ? 'status' : e.status.v === '1' && !e.time ? 'time' : e.status.v === '0' && !e.dep ? 'dep' : null;
    if (need) bad.push($(`[data-uid="${p.id}"] [data-key="${need}"]`));
    items.push({ id: p.id, taskId: p.taskId, status: e.status, time: e.status?.v === '1' ? e.time : null, dep: e.status?.v === '0' ? e.dep : null, remarks: e.remarks.trim() });
  }
  if (bad.length) {
    bad.forEach((b) => b?.classList.add('miss')); bad[0]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return toast(`${bad.length} field${bad.length > 1 ? 's' : ''} still to choose`, true);
  }
  await work('Opening pending tasks', async () => {
    try {
      const res = await call('update', { items });
      if (res.stuck.length) throw new Error(`Still pending in iWork: ${res.stuck.join(', ')}. Check them on the page.`);
      confetti(); toast(`${res.updated} task${res.updated > 1 ? 's' : ''} updated`);
    } finally {
      S.edits = {};
      setPending(parsePending(await page(PATHS.pending)));
    }
  });
}

/* settings */
function settingsView() {
  const a = S.auto;
  const save = async () => {
    // Choosing a time that has already passed starts tomorrow, not right now.
    const [hh, mm] = a.time.split(':').map(Number); const d = new Date();
    const past = d.getHours() * 60 + d.getMinutes() >= hh * 60 + mm;
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await chrome.storage.local.set({ auto: a, lastAuto: past ? today : '' });
    await call('schedule').catch((e) => toast(e.message, true));
  };
  const modes = [['off', 'Off'], ['remind', 'Remind me'], ['auto', 'Add for me']].map(([v, t]) => ({ v, t }));
  const vals = { mode: modes.find((m) => m.v === a.mode) };
  const id = h('input', { class: 'text', value: S.empId, autocomplete: 'off', spellcheck: 'false' });
  const pw = h('input', { class: 'text', type: 'password', placeholder: 'Enter to change', autocomplete: 'off' });
  return [
    h('div', { class: 'sect', style: 'margin-top:4px' }, h('h2', {}, 'Every day')),
    h('section', { class: 'card' }, h('div', { class: 'grid' },
      field({ key: 'mode', label: "If today's tasks aren't logged", type: 'select', options: modes }, vals, { wide: true, onset: () => {
        if (vals.mode.v === 'auto' && !S.defaults) { toast('Save your default tasks on the Add tab first', true); render(); return; }
        a.mode = vals.mode.v; save(); render();
      } }),
      a.mode !== 'off' && h('label', { class: 'f wide' }, h('span', {}, 'Time'), h('input', { class: 'text', type: 'time', value: a.time, onchange: (e) => { if (e.target.value) { a.time = e.target.value; save(); } } })),
      a.mode !== 'off' && h('div', { class: 'f wide' }, h('span', {}, 'Days'), h('div', { class: 'chips' }, ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => h('button', {
        role: 'checkbox', 'aria-checked': String(a.days.includes(i)), 'aria-label': ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i],
        onclick: () => { a.days = a.days.includes(i) ? a.days.filter((x) => x !== i) : [...a.days, i]; save(); render(); } }, d))))),
    a.mode === 'auto' && h('p', { class: 'fine', style: 'margin-top:12px' }, 'Submits your saved defaults while the browser is open. It skips days that already have tasks, but it does not know about leave or holidays.')),
    h('div', { class: 'sect' }, h('h2', {}, 'iWork sign-in')),
    h('form', { class: 'card', onsubmit: async (e) => {
      e.preventDefault();
      if (!pw.value) return toast('Enter the password to save', true);
      const b = $('button', e.target); b.disabled = true;
      try { await signIn(id.value.trim(), pw.value); toast('Sign-in saved'); load(); } catch (x) { toast(x.message, true); }
      b.disabled = false;
    } }, h('div', { class: 'grid' },
      h('label', { class: 'f wide' }, h('span', {}, 'Employee ID'), id), h('label', { class: 'f wide' }, h('span', {}, 'Password'), pw),
      h('button', { class: 'btn wide' }, 'Check and save'))),
    h('button', { class: 'link', style: 'color:var(--rose)', onclick: async () => {
      if (!await confirmSheet('Clear everything?', 'Removes your sign-in, defaults and schedule from this browser. Nothing changes in iWork.', 'Clear')) return;
      await chrome.storage.local.clear(); await call('schedule').catch(() => {}); location.reload();
    } }, 'Clear saved data'),
  ];
}

/* welcome */
async function signIn(id, password) {
  await login({ id, password });
  await chrome.storage.local.set({ creds: { id, password }, credsBad: false });
  S.empId = id;
}
function welcome(problem = '') {
  const id = h('input', { class: 'text', value: S.empId, required: true, autocomplete: 'off', spellcheck: 'false' });
  const pw = h('input', { class: 'text', type: 'password', required: true, autocomplete: 'off' });
  const btn = h('button', { class: 'btn go' }, 'Sign in');
  const err = h('div', { class: 'note bad', role: 'alert', hidden: !problem }, problem);
  err.style.display = problem ? '' : 'none';
  $('#app').replaceChildren(h('main', { style: 'display:grid;padding:0' }, h('form', { class: 'hello', onsubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; btn.textContent = 'Signing in';
    try { await signIn(id.value.trim(), pw.value); S.view = 'add'; call('open').catch(() => {}); await load(); } catch (x) {
      err.textContent = x.message; err.hidden = false; err.style.display = ''; btn.disabled = false; btn.textContent = 'Sign in';
    }
  } }, h('img', { src: 'icons/128.png', alt: '' }), h('h1', {}, 'Your iWork day, done in one click'), h('p', {}, 'Sign in once. Set your usual tasks. After that, adding them takes a single press.'),
  err, h('label', { class: 'f' }, h('span', {}, 'Employee ID'), id), h('label', { class: 'f' }, h('span', {}, 'Password'), pw), btn,
  h('p', { class: 'fine' }, 'Kept unencrypted in this browser profile and sent only to iwork.inetcsc.com. Avoid using this on a shared computer.'))));
  (id.value ? pw : id).focus();
}

function confetti() {
  if (calm) return;
  const c = $('#confetti'); const x = c.getContext('2d');
  c.width = innerWidth; c.height = innerHeight;
  const bits = Array.from({ length: 110 }, () => ({ x: c.width / 2, y: c.height - 70, a: (Math.random() - 0.5) * 11, b: -9 - Math.random() * 13, r: Math.random() * 6, s: 4 + Math.random() * 6, c: ['#ffc233', '#4d94ff', '#3fe0a0', '#f1f4ff'][Math.floor(Math.random() * 4)] }));
  const end = performance.now() + 2400;
  (function tick(now) {
    x.clearRect(0, 0, c.width, c.height);
    if (now > end) return;
    for (const b of bits) { b.x += b.a; b.y += b.b; b.b += 0.42; b.a *= 0.985; b.r += 0.15; x.save(); x.translate(b.x, b.y); x.rotate(b.r); x.fillStyle = b.c; x.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); x.restore(); }
    requestAnimationFrame(tick);
  })(performance.now());
}

/* ---------- start ---------- */
chrome.runtime.onMessage.addListener((m) => {
  if (m.type !== 'progress' || !S.busy) return;
  Object.assign(S.busy, { text: m.text, pct: m.pct });
  const b = $('#progress');
  if (b) { b.style.setProperty('--p', m.pct); $('span', b).textContent = m.text; }
});
const saved = await chrome.storage.local.get(['defaults', 'upd', 'auto', 'creds']);
S.defaults = saved.defaults || null;
S.upd = saved.upd || null;
if (saved.auto) S.auto = saved.auto;
S.empId = saved.creds?.id || '';
windowId = (await chrome.windows.getCurrent()).id;
if (saved.creds) load(); else welcome();
