(() => {
  const el = (id) => document.getElementById(id);

  const money = (usd) => {
    if (usd == null) return '—';
    if (usd === 0) return '$0';
    return usd < 0.01 ? `$${usd.toFixed(5)}` : `$${usd.toFixed(3)}`;
  };
  const num = (n) => (n == null ? '—' : Number(n).toLocaleString());
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function kpis(t) {
    const cards = [
      { label: 'Conversations', value: num(t.conversations), sub: `${num(t.messages)} customer messages` },
      { label: 'Model calls', value: num(t.modelCalls), sub: 'route · answer · sentiment' },
      { label: 'Tokens', value: num(t.totalTokens), sub: `${num(t.inputTokens)} in · ${num(t.outputTokens)} out` },
      { label: 'Estimated cost', value: money(t.costUsd), sub: `₹${Number(t.costInr || 0).toFixed(2)} · ${money(t.avgCostPerMessageUsd)} per message` },
      { label: 'History store', value: t.storage === 'redis' ? 'Redis' : 'Memory', sub: t.storage === 'redis' ? 'persistent across sessions' : 'ephemeral (no Redis configured)' }
    ];
    el('kpis').innerHTML = cards
      .map((c) => `<div class="kpi"><div class="label">${esc(c.label)}</div><div class="value">${esc(c.value)}</div><div class="sub">${esc(c.sub)}</div></div>`)
      .join('');
  }

  function bars(containerId, rows, labelKey, valueKey, formatter) {
    const target = el(containerId);
    if (!rows.length) {
      target.innerHTML = '<div class="empty">Nothing here yet. Send a few messages in the chat.</div>';
      return;
    }
    const max = Math.max(...rows.map((r) => r[valueKey] || 0), 1);
    target.innerHTML = rows
      .map(
        (r) => `<div class="bar-row">
          <span>${esc(r[labelKey])}</span>
          <span class="bar-track"><span class="bar-fill" style="width:${Math.max(3, ((r[valueKey] || 0) / max) * 100)}%"></span></span>
          <span class="bar-value">${esc(formatter ? formatter(r[valueKey]) : num(r[valueKey]))}</span>
        </div>`
      )
      .join('');
  }

  function sentimentBlock(s) {
    const row = (label, value, cls) => `<div class="sent-row"><span><i class="dot ${cls}"></i>${label}</span><strong>${num(value)}</strong></div>`;
    el('sentiment').innerHTML = `
      <div class="sent-col">
        <h3>Human provided</h3>
        ${row('Happy', s.human.happy, 'pos')}
        ${row('Neutral', s.human.neutral, 'neu')}
        ${row('Not happy', s.human.unhappy, 'neg')}
        <div class="sent-total">${num(s.human.total)} feedback taps</div>
      </div>
      <div class="sent-col">
        <h3>AI evaluated</h3>
        ${row('Positive', s.ai.positive, 'pos')}
        ${row('Neutral', s.ai.neutral, 'neu')}
        ${row('Negative', s.ai.negative, 'neg')}
        <div class="sent-total">${num(s.ai.total)} turns labelled by the agent</div>
      </div>`;
  }

  function stages(rows) {
    if (!rows.length) {
      el('stages').innerHTML = '<div class="empty">No model calls logged yet.</div>';
      return;
    }
    el('stages').innerHTML = `<table>
      <thead><tr><th>Stage</th><th class="num">Calls</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cost</th></tr></thead>
      <tbody>${rows
        .map(
          (r) => `<tr><td>${esc(r.stage)}</td><td class="num">${num(r.calls)}</td><td class="num">${num(r.inputTokens)}</td><td class="num">${num(r.outputTokens)}</td><td class="num">${money(r.costUsd)}</td></tr>`
        )
        .join('')}</tbody></table>`;
  }

  function conversations(rows) {
    const table = el('conversations');
    if (!rows.length) {
      table.innerHTML = '<tbody><tr><td class="empty">No conversations yet.</td></tr></tbody>';
      return;
    }
    table.innerHTML = `<thead><tr><th>Conversation</th><th class="num">Exchanges</th><th class="num">Tokens</th><th class="num">Cost</th><th>AI sentiment</th><th>Human feedback</th><th>Last activity</th></tr></thead>
      <tbody>${rows
        .map(
          (c) => `<tr>
            <td>${esc(c.title)}</td>
            <td class="num">${num(c.turns)}</td>
            <td class="num">${num(c.tokens)}</td>
            <td class="num">${money(c.costUsd)}</td>
            <td><span class="pill ${esc(c.sentiment || 'none')}">${esc(c.sentiment || 'not evaluated')}</span></td>
            <td>${c.feedback ? `<span class="pill ${esc(c.feedback)}">${esc(c.feedback)}</span>` : '<span class="pill none">none</span>'}</td>
            <td>${c.updatedAt ? esc(new Date(c.updatedAt).toLocaleString()) : '—'}</td>
          </tr>`
        )
        .join('')}</tbody>`;
  }

  function questions(rows) {
    if (!rows.length) {
      el('questions').innerHTML = '<li class="empty">No questions yet.</li>';
      return;
    }
    el('questions').innerHTML = rows
      .map(
        (q) => `<li><span class="cat">${esc(q.category)}</span><span class="q">${esc(q.text)}</span><span class="when">${q.ts ? esc(new Date(q.ts).toLocaleString()) : ''}</span></li>`
      )
      .join('');
  }

  async function load() {
    try {
      const res = await fetch('/api/analytics');
      const data = await res.json();
      el('generated').textContent = `updated ${new Date(data.generatedAt).toLocaleTimeString()}`;
      kpis(data.totals);
      bars('categories', data.categories, 'name', 'count');
      sentimentBlock(data.sentiment);
      stages(data.stages);
      bars('days', data.days, 'day', 'totalTokens');
      conversations(data.conversations);
      questions(data.recentQuestions);
    } catch (err) {
      el('generated').textContent = 'could not load analytics';
    }
  }

  load();
  setInterval(load, 20000);
})();
