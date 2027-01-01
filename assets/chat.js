/* Alumnx AI Labs - WhatsApp-style chat client.
   No framework: one page, one state object, small render functions. */
(() => {
  const state = {
    conversationId: null,
    messages: [],
    conversations: [],
    sending: false,
    filter: '',
    forceScroll: true
  };

  const el = (id) => document.getElementById(id);
  const messagesEl = el('messages');
  const listEl = el('chat-list');
  const inputEl = el('input');
  const sendBtn = el('send');
  const typingEl = el('typing');
  const toastEl = el('toast');

  const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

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

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Job links come from the model and the jobs board, so only http(s) is allowed
  // through, and the href is escaped like any other attribute.
  function safeUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(String(value), window.location.href);
      return url.protocol === 'http:' || url.protocol === 'https:' ? escapeHtml(url.href) : '';
    } catch (err) {
      return '';
    }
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

  function clockSvg() {
    return `<svg class="clock" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.8V8l2.2 1.4" stroke-linecap="round"/></svg>`;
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

  function reactionsRow(m) {
    const list = m.reactions || [];
    if (!list.length) return '';
    return `<div class="reactions">${list
      .map(
        (r) => `<button class="reaction ${r.emoji === m.myReaction ? 'mine' : ''}" data-react="${escapeHtml(r.emoji)}" title="${
          r.emoji === m.myReaction ? 'Remove your reaction' : 'React with ' + escapeHtml(r.emoji)
        }" aria-label="${escapeHtml(r.emoji)} reaction, ${r.count}"><span>${escapeHtml(r.emoji)}</span>${
          r.count > 1 ? `<span class="count">${r.count}</span>` : ''
        }</button>`
      )
      .join('')}</div>`;
  }

  function jobCards(jobs) {
    if (!jobs || !jobs.length) return '';
    return `<div class="jobs">${jobs
      .map((j) => {
        const href = safeUrl(j.url);
        return `<a class="job" href="${href || '#'}" ${href ? 'target="_blank" rel="noopener"' : ''}>
          <div class="jt"><strong>${escapeHtml(j.title || 'Role')}</strong><span class="fit">${escapeHtml(j.matchPercent || '')}% fit</span></div>
          <div class="jc">${escapeHtml([j.company, j.location].filter(Boolean).join(' · '))}</div>
          <div class="jr">${escapeHtml((j.reasons || []).join(' · '))}</div>
          ${href ? '<span class="go">View role →</span>' : ''}
        </a>`;
      })
      .join('')}</div>`;
  }

  function messageHtml(m) {
    const out = m.role === 'user';
    const usage =
      m.usage && (m.usage.inputTokens || m.usage.outputTokens)
        ? `${(m.usage.inputTokens || 0) + (m.usage.outputTokens || 0)} tokens · ${money(m.usage.costUsd)}`
        : '';
    const sources = m.sources && m.sources.length ? `<div class="sources"><b>Sources:</b> ${escapeHtml(m.sources.join(', '))}</div>` : '';
    const meta = out ? '' : `<div class="meta-line">${[m.category ? `category: ${m.category}` : '', usage].filter(Boolean).join(' · ')}</div>`;
    const stamp = m.failed ? '' : out ? (m.pending ? clockSvg() : tickSvg()) : '';
    const failed = m.failed
      ? `<div class="failed-note">Not delivered.<button type="button" data-retry="${m.id}">Tap to retry</button></div>`
      : '';
    return `<div class="msg ${out ? 'out' : 'in'} ${m.failed ? 'failed' : ''}" data-msg="${escapeHtml(m.id)}">
      <div class="bubble"><span class="text">${escapeHtml(m.text).replace(/\n/g, '<br />')}</span>
        ${sources}
        ${out ? '' : jobCards(m.jobs)}
        ${out ? '' : feedbackRow(m)}
        ${reactionsRow(m)}
        ${meta}
        ${failed}
        <span class="stamp">${timeOf(m.ts)}${stamp}</span>
      </div>
    </div>`;
  }

  function welcomeHtml() {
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
      state.forceScroll = true;
      updateJump();
      return;
    }
    const atBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 60;
    const keepTop = messagesEl.scrollTop;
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
    // Only pull the view down when the reader is already at the latest message,
    // or a new turn just arrived. Tapping feedback must not yank the page.
    if (atBottom || state.forceScroll) messagesEl.scrollTop = messagesEl.scrollHeight;
    else messagesEl.scrollTop = keepTop;
    state.forceScroll = false;
    hideActions();
    updateJump();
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

  /* ---------------- message actions: react, copy, jump ---------------- */

  const actions = document.createElement('div');
  actions.className = 'msg-actions hidden';
  actions.setAttribute('role', 'toolbar');
  actions.setAttribute('aria-label', 'Message actions');
  actions.innerHTML =
    REACTIONS.map((emoji) => `<button type="button" data-emoji="${emoji}" aria-label="React with ${emoji}">${emoji}</button>`).join('') +
    `<span class="sep"></span>
     <button type="button" class="copy" data-copy="1" aria-label="Copy message" title="Copy message">
       <svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>
     </button>`;
  el('chat').appendChild(actions);
  let actingId = null;

  const jump = document.createElement('button');
  jump.type = 'button';
  jump.className = 'jump hidden';
  jump.setAttribute('aria-label', 'Jump to latest message');
  jump.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg><span>Latest</span>`;
  el('chat').appendChild(jump);

  function hideActions() {
    actions.classList.add('hidden');
    actions.classList.remove('show');
    actingId = null;
    const acting = messagesEl.querySelector('.msg.acting');
    if (acting) acting.classList.remove('acting');
  }

  function showActions(msgEl) {
    if (!msgEl) return;
    if (actingId === msgEl.dataset.msg) return;
    hideActions();
    actingId = msgEl.dataset.msg;
    msgEl.classList.add('acting');
    actions.classList.remove('hidden');
    actions.classList.add('show');
    const chatRect = el('chat').getBoundingClientRect();
    const bubble = msgEl.querySelector('.bubble').getBoundingClientRect();
    const width = actions.offsetWidth;
    const out = msgEl.classList.contains('out');
    let left = out ? bubble.right - chatRect.left - width : bubble.left - chatRect.left;
    left = Math.max(8, Math.min(left, chatRect.width - width - 8));
    // Above the bubble normally; if the bubble is scrolled to the very top the
    // bar would be clipped, so it sits just inside the bubble instead.
    let top = bubble.top - chatRect.top - actions.offsetHeight - 4;
    if (top < 6) top = bubble.top - chatRect.top + 6;
    actions.style.top = `${Math.round(top)}px`;
    actions.style.left = `${Math.round(left)}px`;
  }

  function updateJump() {
    const gap = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
    const show = gap > 120 && state.messages.length > 0;
    jump.classList.toggle('hidden', !show);
    if (show) {
      const chatRect = el('chat').getBoundingClientRect();
      const listRect = messagesEl.getBoundingClientRect();
      jump.style.bottom = `${Math.round(chatRect.bottom - listRect.bottom + 10)}px`;
    }
  }

  function findMessage(id) {
    return state.messages.find((m) => String(m.id) === String(id));
  }

  // One reaction per person per message, like WhatsApp: picking a second emoji
  // replaces the first, picking the same one removes it.
  async function toggleReaction(message, emoji) {
    const previous = { reactions: message.reactions, myReaction: message.myReaction };
    const mine = message.myReaction;
    const counts = new Map((message.reactions || []).map((r) => [r.emoji, r.count]));
    if (mine) {
      const left = (counts.get(mine) || 1) - 1;
      if (left > 0) counts.set(mine, left);
      else counts.delete(mine);
    }
    if (mine !== emoji) counts.set(emoji, (counts.get(emoji) || 0) + 1);
    message.reactions = [...counts.entries()].map(([e, count]) => ({ emoji: e, count }));
    message.myReaction = mine === emoji ? null : emoji;
    render();
    saveCache();
    hideActions();
    try {
      const data = await api('/api/reaction', {
        method: 'POST',
        body: JSON.stringify({ conversationId: state.conversationId, messageId: message.id, emoji: message.myReaction })
      });
      message.reactions = data.reactions || [];
      message.myReaction = data.myReaction || null;
      render();
      saveCache();
    } catch (err) {
      message.reactions = previous.reactions;
      message.myReaction = previous.myReaction;
      render();
      toast('Could not save that reaction.');
    }
  }

  async function copyMessage(message) {
    const text = message.text || '';
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
      else {
        const area = document.createElement('textarea');
        area.value = text;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
      }
      toast('Copied.');
    } catch (err) {
      toast('Could not copy that.');
    }
    hideActions();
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
      state.forceScroll = true;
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
        state.forceScroll = true;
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
    state.forceScroll = true;
    localStorage.removeItem('alumnx_last_chat');
    try {
      localStorage.removeItem(CACHE_KEY);
    } catch (err) {
      /* ignore */
    }
    render();
    renderConversations();
    closeSidebar();
    inputEl.focus();
  }

  function setSending(on) {
    state.sending = on;
    sendBtn.disabled = on;
    typingEl.classList.toggle('hidden', !on);
    if (on) {
      state.forceScroll = true;
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  async function send(text, resume, retryOf) {
    if (state.sending) return;
    if (!text && !resume) return;

    let userMessage;
    if (retryOf) {
      userMessage = findMessage(retryOf);
      if (!userMessage) return;
      userMessage.failed = false;
      userMessage.pending = true;
      resume = userMessage.resumePayload || null;
      text = userMessage.rawText != null ? userMessage.rawText : text;
    } else {
      userMessage = {
        id: `local_${Date.now()}`,
        role: 'user',
        text: text || `Here is my resume: ${resume.filename}`,
        rawText: text || '',
        ts: new Date().toISOString(),
        pending: true,
        attachment: resume ? { filename: resume.filename } : null,
        resumePayload: resume || null,
        reactions: [],
        myReaction: null
      };
      state.messages.push(userMessage);
    }
    state.forceScroll = true;
    render();
    setSending(true);

    try {
      const payload = {
        text: text || null,
        conversationId: state.conversationId,
        history: state.messages
          .filter((m) => !m.failed && m.role)
          .slice(0, -1)
          .slice(-8)
          .map((m) => ({ role: m.role, text: m.text }))
      };
      if (resume) payload.resume = resume;
      const data = await api('/api/chat', { method: 'POST', body: JSON.stringify(payload) });
      state.conversationId = data.conversationId;
      localStorage.setItem('alumnx_last_chat', data.conversationId);
      const index = state.messages.indexOf(userMessage);
      if (index !== -1) state.messages[index] = data.userMessage;
      state.messages.push(data.message);
      state.forceScroll = true;
      render();
      saveCache();
      loadConversations();
    } catch (err) {
      // Keep what was typed: the bubble stays, marked as not delivered, with a
      // retry on it. Losing the text is worse than showing a failed message.
      userMessage.pending = false;
      userMessage.failed = true;
      render();
      toast(err.status === 429 ? err.message : 'That did not go through. Tap the message to retry.');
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

  const scrim = document.createElement('div');
  scrim.className = 'scrim hidden';
  document.body.appendChild(scrim);

  function openSidebar() {
    el('sidebar').classList.add('open');
    scrim.classList.remove('hidden');
    requestAnimationFrame(() => scrim.classList.add('show'));
  }

  function closeSidebar() {
    const sidebar = el('sidebar');
    if (!sidebar.classList.contains('open')) return;
    sidebar.classList.remove('open');
    scrim.classList.remove('show');
    setTimeout(() => scrim.classList.add('hidden'), 200);
  }

  const coarsePointer = window.matchMedia('(pointer: coarse)').matches;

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
    // Enter sends on a keyboard; on a phone the return key should make a new
    // line, which is what people expect from a chat app.
    if (event.key === 'Enter' && !event.shiftKey && !coarsePointer) {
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
    const react = event.target.closest('[data-react]');
    if (react) {
      const msg = findMessage(react.closest('.msg').dataset.msg);
      if (msg) toggleReaction(msg, react.dataset.react);
      return;
    }
    const retry = event.target.closest('[data-retry]');
    if (retry) {
      const msg = findMessage(retry.dataset.retry);
      if (msg) send(msg.rawText || msg.text, msg.resumePayload || null, msg.id);
      return;
    }
    const fb = event.target.closest('.fb-btn');
    if (fb) {
      submitFeedback(fb);
      return;
    }
    if (!event.target.closest('.msg-actions')) hideActions();
  });

  // Hover shows the reaction bar on a mouse; a long press does it on a phone.
  let pressTimer = null;
  let pressStart = null;
  messagesEl.addEventListener('pointerdown', (event) => {
    const msg = event.target.closest('.msg');
    if (!msg) return;
    if (event.pointerType === 'mouse') return;
    pressStart = { x: event.clientX, y: event.clientY };
    clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      showActions(msg);
      if (navigator.vibrate) navigator.vibrate(8);
    }, 420);
  });
  messagesEl.addEventListener('pointermove', (event) => {
    if (!pressStart) return;
    if (Math.abs(event.clientX - pressStart.x) > 10 || Math.abs(event.clientY - pressStart.y) > 10) {
      clearTimeout(pressTimer);
      pressStart = null;
    }
  });
  ['pointerup', 'pointercancel'].forEach((type) =>
    messagesEl.addEventListener(type, () => {
      clearTimeout(pressTimer);
      pressStart = null;
    })
  );

  messagesEl.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const msg = event.target.closest('.msg');
    if (msg && !msg.classList.contains('acting')) showActions(msg);
  });

  actions.addEventListener('click', (event) => {
    const emoji = event.target.closest('[data-emoji]');
    const msg = findMessage(actingId);
    if (emoji && msg) {
      toggleReaction(msg, emoji.dataset.emoji);
      return;
    }
    if (event.target.closest('[data-copy]') && msg) copyMessage(msg);
  });

  actions.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse' && !actions.matches(':focus-within')) hideActions();
  });

  document.addEventListener('pointerdown', (event) => {
    if (actions.classList.contains('hidden')) return;
    if (event.target.closest('.msg-actions') || event.target.closest('.msg.acting')) return;
    hideActions();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!actions.classList.contains('hidden')) hideActions();
    else closeSidebar();
  });

  jump.addEventListener('click', () => {
    state.forceScroll = true;
    messagesEl.scrollTop = messagesEl.scrollHeight;
    updateJump();
  });

  messagesEl.addEventListener(
    'scroll',
    () => {
      updateJump();
      // A floating bar pinned to a message has to go when the message moves.
      if (!actions.classList.contains('hidden')) hideActions();
    },
    { passive: true }
  );
  window.addEventListener('resize', updateJump);

  el('chips').addEventListener('click', (event) => {
    const chip = event.target.closest('button');
    if (chip) send(chip.textContent, null);
  });

  el('menu').addEventListener('click', () => {
    if (el('sidebar').classList.contains('open')) closeSidebar();
    else openSidebar();
  });
  scrim.addEventListener('click', closeSidebar);

  // Boot
  render();
  loadConversations().then(() => {
    const last = localStorage.getItem('alumnx_last_chat');
    const cached = readCache();
    if (last && state.conversations.some((c) => c.id === last)) openConversation(last);
    else if (cached && cached.id && cached.messages && cached.messages.length) {
      state.conversationId = cached.id;
      state.messages = cached.messages;
      state.forceScroll = true;
      render();
    }
  });

  fetch('/api/health')
    .then((r) => r.json())
    .then((data) => {
      el('storage-note').textContent = data.store === 'redis' ? 'History saved · Redis' : 'History in memory';
      if (!data.gemini) el('presence').textContent = 'offline · model key missing';
      if (!data.mcp) el('presence').textContent = 'online · jobs board not configured';
    })
    .catch(() => {});
})();
