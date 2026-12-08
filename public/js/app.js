(() => {
  const $ = (id) => document.getElementById(id);
  const IG_URL = /^https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/[A-Za-z0-9_-]+/i;
  const HISTORY_KEY = 'snapinsta:history';
  const root = document.documentElement;
  const input = $('urlInput'), submitBtn = $('submitBtn');

  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };

  // Tema (ikon sun/moon diatur lewat CSS, sama seperti SnapTiktok)
  const savedTheme = store.get('snapinsta:theme');
  const isDark = savedTheme ? savedTheme === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
  root.classList.toggle('dark', isDark);
  $('themeToggle').addEventListener('click', () => {
    store.set('snapinsta:theme', root.classList.toggle('dark') ? 'dark' : 'light');
  });

  // Tahun footer
  if ($('year')) $('year').textContent = new Date().getFullYear();

  // FAQ accordion
  document.querySelectorAll('.faq-item').forEach((item) => {
    item.querySelector('.faq-question').addEventListener('click', () => {
      const open = item.classList.contains('open');
      document.querySelectorAll('.faq-item.open').forEach((el) => el.classList.remove('open'));
      if (!open) item.classList.add('open');
    });
  });

  // Menu mobile
  $('menuBtn').addEventListener('click', () => $('mobileMenu').classList.toggle('hidden'));
  document.querySelectorAll('#mobileMenu a').forEach((a) => a.addEventListener('click', () => $('mobileMenu').classList.add('hidden')));

  const escapeHtml = (s = '') => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function toast(msg, type = 'info') {
    const icons = { success: 'fa-circle-check', error: 'fa-circle-exclamation', info: 'fa-circle-info' };
    const el = document.createElement('div');
    el.className = `toast ${type || 'info'}`;
    el.innerHTML = `<i class="fa-solid ${icons[type] || icons.info} mt-0.5"></i><span class="flex-1">${escapeHtml(msg)}</span><button class="toast-close opacity-70 hover:opacity-100"><i class="fa-solid fa-xmark"></i></button>`;
    $('toasts').appendChild(el);
    const remove = () => { el.classList.add('hide'); setTimeout(() => el.remove(), 300); };
    el.querySelector('.toast-close').addEventListener('click', remove);
    setTimeout(remove, 4500);
  }

  // Riwayat
  const getHistory = () => { try { const l = JSON.parse(store.get(HISTORY_KEY) || '[]'); return Array.isArray(l) ? l.filter((i) => i && i.url) : []; } catch { return []; } };
  function renderHistory() {
    const list = getHistory();
    $('historyWrap').classList.toggle('hidden', list.length === 0);
    const ul = $('history');
    ul.innerHTML = '';
    list.forEach((item) => {
      const card = document.createElement('div');
      card.className = 'history-card';
      card.innerHTML = '<div class="min-w-0 flex-1"><p class="text-sm font-medium line-clamp-2"></p>'
        + '<button class="reopen-btn inline-flex items-center gap-1 mt-1.5 text-[10px] font-bold px-2 py-0.5 rounded-full bg-brand/10 text-brand"><i class="fa-solid fa-rotate-right"></i> Buka lagi</button></div>';
      card.querySelector('p').textContent = item.title || item.url;
      card.querySelector('.reopen-btn').addEventListener('click', () => { input.value = item.url; window.scrollTo({ top: 0, behavior: 'smooth' }); submit(); });
      ul.appendChild(card);
    });
  }
  function addHistory(url, title) {
    const list = getHistory().filter((i) => i.url !== url);
    list.unshift({ url, title: title || '' });
    store.set(HISTORY_KEY, JSON.stringify(list.slice(0, 5)));
    renderHistory();
  }
  $('clearHistory').addEventListener('click', () => { store.set(HISTORY_KEY, '[]'); renderHistory(); });

  // Tempel
  $('pasteBtn').addEventListener('click', async () => {
    try { input.value = (await navigator.clipboard.readText()).trim(); input.focus(); }
    catch { toast('Tidak bisa mengakses clipboard. Tempel manual.', 'error'); }
  });

  function setLink(el, href, direct = false) {
    if (href) {
      el.href = href; el.classList.remove('is-disabled');
      if (direct) { el.target = '_blank'; el.rel = 'noopener noreferrer'; } else { el.removeAttribute('target'); }
    } else { el.href = '#'; el.classList.add('is-disabled'); }
  }
  const TIMEOUT_MS = 90000; // server mencoba beberapa sumber secara berurutan
  const SLOW_MS = 12000;
  let current = null; // request yang sedang aktif: { url, controller }

  const setState = (state) => { $('previewPhone').dataset.state = state; };

  function resetResult() {
    setLink($('dlVideo'), null); setLink($('dlAudio'), null);
    setState('idle');
  }
  function setLoading(on) {
    submitBtn.disabled = on;
    submitBtn.innerHTML = on ? '<span class="spinner"></span> <span>Memproses...</span>'
      : '<i class="fa-solid fa-magnifying-glass"></i> <span>Proses Link</span>';
    $('loaderNote').textContent = '';
    if (on) setState('loading');
    else if ($('previewPhone').dataset.state === 'loading') setState('idle');
  }

  async function requestVideo(url, signal) {
    let r;
    try {
      r = await fetch('/api/instagram', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }), signal,
      });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error('Koneksi bermasalah. Periksa internet lalu coba lagi.');
    }
    const d = await r.json().catch((e) => { if (e.name === 'AbortError') throw e; return null; });
    if (!r.ok) throw new Error((d && d.error) || `Server gagal merespons (${r.status}). Coba lagi.`);
    if (!d || !d.videoLink) throw new Error('Respons server kosong. Coba lagi.');
    return d;
  }

  // Tunggu thumbnail siap agar preview tidak sempat kosong (maksimal 8 detik).
  function loadCover(src) {
    if (!src) return Promise.resolve(false);
    return new Promise((resolve) => {
      const img = new Image();
      const done = (ok) => { clearTimeout(t); resolve(ok); };
      const t = setTimeout(() => done(true), 8000);
      img.onload = () => done(true);
      img.onerror = () => done(false);
      img.src = src;
    });
  }

  async function submit() {
    const url = input.value.trim();
    if (!IG_URL.test(url)) return toast('Masukkan link post atau Reels Instagram yang valid.', 'error');
    if (current && current.url === url) return; // cegah request ganda
    if (current) current.controller.abort();     // link baru menggantikan yang lama

    const job = current = { url, controller: new AbortController() };
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; job.controller.abort(); }, TIMEOUT_MS);
    resetResult(); setLoading(true);
    const slow = setTimeout(() => { if (current === job) $('loaderNote').textContent = 'Prosesnya agak lama, mohon tunggu...'; }, SLOW_MS);
    try {
      const d = await requestVideo(url, job.controller.signal);
      clearTimeout(timeout);
      const hasCover = await loadCover(d.cover);
      if (current !== job) return; // hasil lama diabaikan
      showResult(d, hasCover); addHistory(url, d.title);
      toast('Berhasil! Pilih format unduhan.', 'success');
    } catch (e) {
      if (current !== job) return;
      resetResult();
      toast(timedOut ? 'Waktu permintaan habis. Coba lagi.' : e.message || 'Gagal memproses link.', 'error');
    } finally {
      clearTimeout(timeout); clearTimeout(slow);
      if (current === job) { current = null; setLoading(false); }
    }
  }

  function showResult(d, hasCover) {
    setLink($('dlVideo'), d.videoLink, d.direct);
    setLink($('dlAudio'), d.audioLink, d.direct && !d.audioConverted);
    $('preview').classList.toggle('no-cover', !hasCover);
    if (hasCover) $('previewImg').src = d.cover; else $('previewImg').removeAttribute('src');
    $('previewTitle').textContent = d.title || 'Instagram';
    const m = d.duration ? `${Math.floor(d.duration / 60)}:${String(Math.floor(d.duration % 60)).padStart(2, '0')}` : '';
    $('previewMeta').textContent = [d.author ? '@' + d.author : '', m].filter(Boolean).join(' · ');
    setState('result');
    if (!d.audioLink) toast('Provider tidak menyediakan audio MP3 untuk link ini.');
  }

  submitBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  renderHistory();
})();
