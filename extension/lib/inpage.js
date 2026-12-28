// Injected into the iWork tab. Fills the real form, so iWork's own scripts and validation still run.
(() => {
  if (window.__mate) return;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const sleep = (ms) => new Promise((r) => setTimeout(r, calm ? Math.min(ms, 20) : ms));

  const css = document.createElement('style');
  css.textContent = `
    .mate-glow{outline:2px solid #ffc233!important;outline-offset:2px;box-shadow:0 0 0 6px rgba(255,194,51,.22),0 8px 24px rgba(13,110,253,.25)!important;transition:box-shadow .2s,outline-color .2s}
    .mate-done{animation:mate-done .7s ease-out}
    @keyframes mate-done{0%{background-color:#c9f5df}100%{background-color:inherit}}
    #mate-pill{position:fixed;left:50%;bottom:28px;z-index:2147483647;transform:translate(-50%,120px);display:flex;gap:12px;align-items:center;padding:12px 20px 12px 14px;border-radius:999px;background:#0c1530;color:#f3f6ff;font:600 14px/1.3 "Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;box-shadow:0 18px 50px rgba(8,16,44,.45);overflow:hidden;transition:transform .5s cubic-bezier(.2,1.3,.4,1)}
    #mate-pill.on{transform:translate(-50%,0)}
    #mate-pill i{width:18px;height:18px;border-radius:50%;border:3px solid rgba(255,255,255,.2);border-top-color:#ffc233;animation:mate-spin .8s linear infinite}
    #mate-pill b{position:absolute;left:0;bottom:0;height:3px;width:100%;background:#ffc233;transform-origin:left;transform:scaleX(0);transition:transform .3s}
    #mate-pill.ok i{animation:none;border-color:#3fe0a0;background:#3fe0a0}
    #mate-pill.bad i{animation:none;border-color:#ff6b7a;background:#ff6b7a}
    @keyframes mate-spin{to{transform:rotate(1turn)}}
    @media (prefers-reduced-motion:reduce){#mate-pill,#mate-pill *,.mate-done{animation:none!important;transition:none!important}}`;
  document.documentElement.append(css);

  let pill, hideTimer;
  function status(text, pct = 0, state = '') {
    if (!pill) {
      pill = document.createElement('div');
      pill.id = 'mate-pill';
      pill.setAttribute('role', 'status');
      pill.append(document.createElement('i'), document.createElement('span'), document.createElement('b'));
      document.body.append(pill);
      pill.offsetWidth; // flush so the entrance animates
    }
    clearTimeout(hideTimer);
    pill.className = `on ${state}`;
    pill.querySelector('span').textContent = text;
    pill.querySelector('b').style.transform = `scaleX(${pct})`;
    if (state) hideTimer = setTimeout(() => { pill.className = state; }, 4500);
    chrome.runtime.sendMessage({ type: 'progress', text, pct }).catch(() => {});
  }

  const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));
  const text = (o) => o.text.replace(/\s+/g, ' ').trim();

  async function setField(el, val, name) {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: calm ? 'auto' : 'smooth' });
    el.classList.add('mate-glow');
    await sleep(70);
    try {
      if (el.tagName === 'SELECT') {
        const all = [...el.options];
        const hit = all.find((o) => o.value === val.v && text(o) === val.t)
          || all.find((o) => text(o) === val.t)
          || all.find((o) => o.value === val.v);
        if (!hit) throw new Error(`"${val.t}" is no longer an option for ${name}.`);
        el.value = hit.value;
        fire(el, 'input', 'change');
      } else {
        el.focus({ preventScroll: true });
        const s = val.t;
        const step = Math.max(1, Math.ceil(s.length / 14));
        for (let i = step; !calm && i < s.length; i += step) { el.value = s.slice(0, i); await sleep(16); }
        el.value = s;
        fire(el, 'input', 'keyup', 'change');
        el.blur();
      }
      await sleep(60);
    } finally {
      el.classList.remove('mate-glow');
    }
    el.classList.add('mate-done');
  }

  const control = (row, key) => [...row.querySelectorAll('select,input,textarea')].find((e) => e.name.replace(/\[.*$/, '') === key);
  const isBlank = (row) => [...row.querySelectorAll('input,textarea')].every((e) => !e.value.trim()) && !control(row, 'inputProject')?.value;

  async function add({ top, tasks, submit }) {
    const form = document.getElementById('AddTask');
    const body = document.querySelector('#tab_logic tbody');
    if (!form || !body) throw new Error('The Add Task form is not on this page.');
    const total = top.length + tasks.reduce((n, t) => n + t.length, 0);
    let done = 0;

    for (const f of top) {
      status(`Setting ${f.label.toLowerCase()}`, done++ / total);
      if (f.type === 'radio') {
        const radio = [...form.elements].find((e) => e.type === 'radio' && e.name === f.key && e.value === f.val.v);
        if (!radio) throw new Error(`"${f.val.t}" is no longer an option for ${f.label}.`);
        radio.click();
        await sleep(90);
      } else {
        const el = form.elements[f.key];
        if (!el) throw new Error(`${f.label} is missing from the page.`);
        await setField(el, f.val, f.label);
      }
    }

    // Replace rows from an earlier fill, but never overwrite rows the user typed by hand.
    [...body.rows].slice(1).filter((r) => r.dataset.mate).forEach((r) => r.querySelector('.delete-row')?.click());
    const first = body.rows[0];
    let row = first.dataset.mate || isBlank(first) ? first : null;

    for (const [i, task] of tasks.entries()) {
      if (!row) {
        const last = body.rows[body.rows.length - 1];
        const before = body.rows.length;
        last.querySelector('.add-row')?.click();
        await sleep(160);
        if (body.rows.length !== before + 1) throw new Error('iWork did not add a new row. Finish or clear the row above it first.');
        row = body.rows[body.rows.length - 1];
      }
      row.dataset.mate = '1';
      for (const f of task) {
        status(`Task ${i + 1} of ${tasks.length}: ${f.label.toLowerCase()}`, done++ / total);
        const el = control(row, f.key);
        if (!el) throw new Error(`${f.label} is missing from the page.`);
        await setField(el, f.val, f.label);
      }
      row = null;
    }

    if (!submit) { status('Filled in. Check it, then press Submit.', 1, 'ok'); return; }
    if (!form.checkValidity()) { form.reportValidity(); throw new Error('iWork still needs a field filled in. It is highlighted on the page.'); }
    status('Submitting', 1);
    const btn = form.querySelector('button[type=submit]');
    // Submit after this call has returned, because the page navigates away.
    setTimeout(() => btn.click(), 500);
  }

  async function update({ id, taskId, status: st, dep, time, remarks }, n, of) {
    const badge = () => [...document.querySelectorAll('.edit[id]')].find((e) => e.id.split('~')[0] === id);
    status(`Updating ${taskId} (${n} of ${of})`, (n - 1) / of);
    if (!badge()) { // on another page of the table: use the table's own search
      const search = document.querySelector('.dataTables_filter input');
      if (search) { search.value = taskId; fire(search, 'input', 'keyup'); await sleep(350); }
    }
    const btn = document.querySelector(`.proc_${CSS.escape(id)}`);
    if (!badge() || !btn?.form) throw new Error(`${taskId} is no longer in the pending list.`);
    badge().click();
    const modal = document.getElementById(id);
    for (let i = 0; i < 40 && getComputedStyle(modal).display === 'none'; i++) await new Promise((r) => setTimeout(r, 50));
    await sleep(350);
    const el = btn.form.elements;
    await setField(el.inputPrestatus, st, 'Status');
    if (dep) await setField(el.inputPreDependency, dep, 'Dependency');
    if (time) await setField(el.inputEstTime, time, 'Time');
    if (remarks) await setField(el.inputPreRemarks, { t: remarks }, 'Remarks');
    status(`Saving ${taskId}`, n / of);
    setTimeout(() => btn.click(), 400);
  }

  const guard = (fn) => async (...args) => {
    try { await fn(...args); return { ok: true }; }
    catch (e) { status(e.message, 1, 'bad'); return { ok: false, message: e.message }; }
  };
  window.__mate = { add: guard(add), update: guard(update), status };
})();
