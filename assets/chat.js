/* Alumnx AI Labs - WhatsApp-style chat client.
   No framework: one page, one state object, small render functions. */
(() => {
  const state = {
    conversationId: null,
    messages: [],
    conversations: [],
    sending: false,
    filter: '',
    gatewaySafeMode: false
  };

  const el = (id) => document.getElementById(id);
  const messagesEl = el('messages');
  const listEl = el('chat-list');
  const inputEl = el('input');
  const sendBtn = el('send');
  const typingEl = el('typing');
  const toastEl = el('toast');

  const CDN = {
    pdf: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
    pdfWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
    mammoth: 'https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js'
  };

  // The browser keeps its own copy of the conversation. The server store is the
  // real record, but a serverless instance can be cold, so this is what makes a
  // reload show the same chat even before the store answers.
  const CACHE_KEY = 'alumnx_chat_cache';
  function saveCache() {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ id: state.conversationId, messages: state.messages.slice(-60) })
      );
    } catch (err) {
      /* quota or private mode: not important */
    }
  }
  function readCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
    } catch (err) {
      return null;
    }
  }

  const scriptCache = {};
  function loadScript(src) {
    if (scriptCache[src]) return scriptCache[src];
    scriptCache[src] = new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = src;
      tag.onload = resolve;
      tag.onerror = () => reject(new Error(`could not load ${src}`));
      document.head.appendChild(tag);
    });
    return scriptCache[src];
  }

  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => toastEl.classList.add('hidden'), 3600);
  }

  function timeOf(iso) {
    const d = iso ? new Date(iso) : new Date();
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function dayOf(iso) {
    const d = iso ? new Date(iso) : new Date();
    const today = new Date();
    const same = d.toDateString() === today.toDateString();
    return same ? 'Today' : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function money(usd) {
    if (!usd) return '$0';
    return usd < 0.01 ? `$${usd.toFixed(5)}` : `$${usd.toFixed(3)}`;
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'content-type': 'application/json' },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.message || 'Request failed');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ---------------- rendering ---------------- */

  function tickSvg() {
    return `<svg viewBox="0 0 18 12" aria-hidden="true"><path class="read" d="M1 6.5l3.2 3.2L11 3" fill="none" stroke-width="1.7" stroke-linecap="round"/><path class="read" d="M6.4 6.5l3.2 3.2L16.4 3" fill="none" stroke-width="1.7" stroke-linecap="round"/></svg>`;
  }

  function feedbackRow(m) {
    const chosen = m.feedback;
    if (chosen) {
      return `<div class="feedback" data-msg="${m.id}"><span>Feedback</span><div class="done">Thanks, recorded as ${chosen}.</div></div>`;
    }
    return `<div class="feedback" data-msg="${m.id}">
      <span>Was this helpful?</span>
      <button class="fb-btn" data-value="happy" title="Happy" aria-label="Happy">🙂</button>
      <button class="fb-btn" data-value="neutral" title="Neutral" aria-label="Neutral">😐</button>
      <button class="fb-btn" data-value="unhappy" title="Not happy" aria-label="Not happy">🙁</button>
    </div>`;
  }

  function jobCards(jobs) {
    if (!jobs || !jobs.length) return '';
    return `<div class="jobs">${jobs
      .map(
        (j) => `<a class="job" href="${j.url || '#'}" ${j.url ? 'target="_blank" rel="noopener"' : ''}>
          <div class="jt"><strong>${escapeHtml(j.title || 'Role')}</strong><span class="fit">${j.matchPercent || ''}% fit</span></div>
          <div class="jc">${escapeHtml([j.company, j.location].filter(Boolean).join(' · '))}</div>
          <div class="jr">${escapeHtml((j.reasons || []).join(' · '))}</div>
          ${j.url ? '<span class="go">View role →</span>' : ''}
        </a>`
      )
      .join('')}</div>`;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function messageHtml(m) {
    const out = m.role === 'user';
    const usage = m.usage && m.usage.totalTokens ? `${m.usage.inputTokens + m.usage.outputTokens} tokens · ${money(m.usage.costUsd)}` : '';
    const sources = m.sources && m.sources.length ? `<div class="sources"><b>Sources:</b> ${escapeHtml(m.sources.join(', '))}</div>` : '';
    const meta = out ? '' : `<div class="meta-line">${[m.category ? `category: ${m.category}` : '', usage].filter(Boolean).join(' · ')}</div>`;
    return `<div class="msg ${out ? 'out' : 'in'}">
      <div class="bubble"><span class="text">${escapeHtml(m.text).replace(/\n/g, '<br />')}</span>
        ${sources}
        ${out ? '' : jobCards(m.jobs)}
        ${out ? '' : feedbackRow(m)}
        ${meta}
        <span class="stamp">${timeOf(m.ts)}${out ? tickSvg() : ''}</span>
      </div>
    </div>`;
  }

  function welcomeHtml() {
    if (state.gatewaySafeMode) {
      return `<div class="welcome">
        <div class="pill">Alumnx AI Labs · Gateway evaluation preview</div>
        <h1>Safe sample questions only</h1>
        <p>Resume matching and free-text questions are disabled in this preview.</p>
        <p>The gateway logs requests and replies, so please do not send personal or confidential information.</p>
        <p>Choose one of the public sample questions below.</p>
      </div>`;
    }
    return `<div class="welcome">
      <div class="pill">Alumnx AI Labs · FDE Talent Hunt submission</div>
      <h1>Ask about the programs, or drop a resume</h1>
      <p>I answer only from Alumnx's own knowledge base: the FDE Accelerator, mentorship, cohorts, fees, placements and the Talent Hunt.</p>
      <p>Attach a resume with the paperclip and I'll match it against roles on the Alumnx jobs board.</p>
    </div>`;
  }

  function render() {
    if (!state.messages.length) {
      messagesEl.innerHTML = welcomeHtml();
      return;
    }
    let html = '';
    let lastDay = '';
    for (const m of state.messages) {
      const day = dayOf(m.ts);
      if (day !== lastDay) {
        html += `<div class="day">${day}</div>`;
        lastDay = day;
      }
      html += messageHtml(m);
    }
    messagesEl.innerHTML = html;
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function renderConversations() {
    const items = state.conversations.filter((c) => !state.filter || (c.title || '').toLowerCase().includes(state.filter));
    if (!items.length) {
      listEl.innerHTML = `<div style="padding:18px 16px;color:#667781;font-size:13px">${state.filter ? 'No chats match that search.' : 'No chats yet. Send a message to start one.'}</div>`;
      return;
    }
    listEl.innerHTML = items
      .map(
        (c) => `<button class="chat-row ${c.id === state.conversationId ? 'active' : ''}" data-id="${c.id}">
          <span class="title">${escapeHtml(c.title || 'New chat')}</span>
          <span class="meta">${timeOf(c.updatedAt)}</span>
          <span class="sub">${c.turns ? `${c.turns} exchange${c.turns === 1 ? '' : 's'}` : 'No messages yet'}</span>
        </button>`
      )
      .join('');
  }

  /* ---------------- actions ---------------- */

  async function loadConversations() {
    try {
      const data = await api('/api/conversations');
      state.conversations = data.conversations || [];
      renderConversations();
    } catch (err) {
      console.warn(err);
    }
  }

  async function openConversation(id) {
    try {
      const data = await api(`/api/conversation?id=${encodeURIComponent(id)}`);
      state.conversationId = id;
      state.messages = data.messages || [];
      localStorage.setItem('alumnx_last_chat', id);
      saveCache();
      render();
      renderConversations();
      closeSidebar();
    } catch (err) {
      const cached = readCache();
      if (cached && cached.id === id && cached.messages) {
        state.conversationId = id;
        state.messages = cached.messages;
        render();
        renderConversations();
        closeSidebar();
      } else {
        toast('Could not open that chat.');
      }
    }
  }

  function newChat() {
    state.conversationId = null;
    state.messages = [];
    localStorage.removeItem('alumnx_last_chat');
    render();
    renderConversations();
    closeSidebar();
    inputEl.focus();
  }

  function setSending(on) {
    state.sending = on;
    sendBtn.disabled = on;
    typingEl.classList.toggle('hidden', !on);
    if (on) messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  async function send(text, resume) {
    if (state.sending) return;
    if (!text && !resume) return;

    const userMessage = {
      id: `local_${Date.now()}`,
      role: 'user',
      text: text || `Here is my resume: ${resume.filename}`,
      ts: new Date().toISOString(),
      attachment: resume ? { filename: resume.filename } : null
    };
    state.messages.push(userMessage);
    render();
    setSending(true);

    try {
      const payload = {
        text,
        conversationId: state.conversationId,
        history: state.messages
          .slice(0, -1)
          .slice(-8)
          .map((m) => ({ role: m.role, text: m.text }))
      };
      if (resume) payload.resume = resume;
      const data = await api('/api/chat', { method: 'POST', body: JSON.stringify(payload) });
      state.conversationId = data.conversationId;
      localStorage.setItem('alumnx_last_chat', data.conversationId);
      state.messages[state.messages.length - 1] = data.userMessage;
      state.messages.push(data.message);
      render();
      saveCache();
      loadConversations();
    } catch (err) {
      state.messages.pop();
      render();
      toast(err.status === 429 ? err.message : 'That did not go through. Please try again.');
    } finally {
      setSending(false);
    }
  }

  async function submitFeedback(button) {
    const row = button.closest('.feedback');
    const messageId = row.dataset.msg;
    const value = button.dataset.value;
    try {
      await api('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({ conversationId: state.conversationId, messageId, value })
      });
      const message = state.messages.find((m) => m.id === messageId);
      if (message) message.feedback = value;
      render();
      toast('Feedback saved.');
    } catch (err) {
      toast('Could not save that feedback.');
    }
  }

  /* ---------------- resume extraction (in the browser) ---------------- */

  async function extractResume(file) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.txt')) return await file.text();

    if (name.endsWith('.pdf')) {
      await loadScript(CDN.pdf);
      const pdfjsLib = window.pdfjsLib;
      if (!pdfjsLib) throw new Error('PDF reader unavailable');
      pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfWorker;
      const buffer = await file.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
      let text = '';
      const pages = Math.min(pdf.numPages, 10);
      for (let i = 1; i <= pages; i += 1) {
        const page = await pdf.getPage(i);
        const content = await page.getTextContent();
        text += content.items.map((item) => item.str).join(' ') + '\n';
      }
      return text;
    }

    if (name.endsWith('.docx') || name.endsWith('.doc')) {
      await loadScript(CDN.mammoth);
      const mammoth = window.mammoth;
      if (!mammoth) throw new Error('Word reader unavailable');
      const buffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer: buffer });
      return result.value;
    }

    throw new Error('Unsupported file type');
  }

  async function handleFile(file) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast('That file is over 5 MB. Try a smaller one.');
      return;
    }
    toast('Reading your resume…');
    try {
      const text = await extractResume(file);
      if (!text || text.trim().length < 80) {
        toast('I could not read text from that file. If it is a scan, try a text PDF.');
        return;
      }
      await send('Find jobs on the Alumnx board that fit my resume.', { filename: file.name, text });
    } catch (err) {
      toast('Could not read that file. PDF and DOCX work best.');
    }
  }

  /* ---------------- wiring ---------------- */

  function autoGrow() {
    inputEl.style.height = 'auto';
    inputEl.style.height = `${Math.min(inputEl.scrollHeight, 140)}px`;
  }

  function closeSidebar() {
    el('sidebar').classList.remove('open');
  }

  el('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    const text = inputEl.value.trim();
    if (!text) return;
    inputEl.value = '';
    autoGrow();
    send(text, null);
  });

  inputEl.addEventListener('input', autoGrow);
  inputEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      el('composer').requestSubmit();
    }
  });

  el('attach').addEventListener('click', () => el('file').click());
  el('file').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    handleFile(file);
  });

  el('new-chat').addEventListener('click', newChat);
  el('search').addEventListener('input', (event) => {
    state.filter = event.target.value.trim().toLowerCase();
    renderConversations();
  });

  listEl.addEventListener('click', (event) => {
    const row = event.target.closest('.chat-row');
    if (row) openConversation(row.dataset.id);
  });

  messagesEl.addEventListener('click', (event) => {
    const fb = event.target.closest('.fb-btn');
    if (fb) submitFeedback(fb);
    const chip = event.target.closest('.chips button');
    if (chip) send(chip.textContent, null);
  });

  el('chips').addEventListener('click', (event) => {
    const chip = event.target.closest('button');
    if (chip) send(chip.textContent, null);
  });

  el('menu').addEventListener('click', () => el('sidebar').classList.toggle('open'));

  // Boot
  render();
  loadConversations().then(() => {
    const last = localStorage.getItem('alumnx_last_chat');
    const cached = readCache();
    if (last && state.conversations.some((c) => c.id === last)) openConversation(last);
    else if (cached && cached.id && cached.messages && cached.messages.length) {
      state.conversationId = cached.id;
      state.messages = cached.messages;
      render();
    }
  });

  fetch('/api/health')
    .then((r) => r.json())
    .then((data) => {
      el('storage-note').textContent = data.store === 'redis' ? 'History saved · Redis' : 'History in memory';
      state.gatewaySafeMode = data.gatewaySafeMode === true;
      // Keep the composer hidden until health confirms the regular production mode.
      // This avoids briefly exposing text and resume controls on the gateway preview.
      el('composer').hidden = state.gatewaySafeMode;
      if (state.gatewaySafeMode) render();
      if (!data.gemini) el('presence').textContent = 'offline · model key missing';
      else if (state.gatewaySafeMode) el('presence').textContent = 'online · safe evaluation preview';
      else if (!data.mcp) el('presence').textContent = 'online · jobs board not configured';
    })
    .catch(() => {});
})();
