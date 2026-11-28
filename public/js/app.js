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

  // Tema
  const themeIcon = () => { $('themeToggle').innerHTML = root.classList.contains('dark')
    ? '<i class="fa-solid fa-sun text-yellow-400"></i>' : '<i class="fa-solid fa-moon"></i>'; };
  if (store.get('snapinsta:theme') === 'light') root.classList.remove('dark');
  themeIcon();
  $('themeToggle').addEventListener('click', () => {
    root.classList.toggle('dark');
    store.set('snapinsta:theme', root.classList.contains('dark') ? 'dark' : 'light');
    themeIcon();
  });

  // Menu mobile
  $('menuBtn').addEventListener('click', () => $('mobileMenu').classList.toggle('hidden'));
  document.querySelectorAll('#mobileMenu a').forEach((a) => a.addEventListener('click', () => $('mobileMenu').classList.add('hidden')));

  function toast(msg, type = '') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('toasts').appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  // Riwayat
  const getHistory = () => { try { const l = JSON.parse(store.get(HISTORY_KEY) || '[]'); return Array.isArray(l) ? l.filter((i) => i && i.url) : []; } catch { return []; } };
  function renderHistory() {
    const list = getHistory();
    $('historyWrap').classList.toggle('hidden', list.length === 0);
    const ul = $('history');
    ul.innerHTML = '';
    list.forEach((item) => {
      const li = document.createElement('li');
      li.className = 'flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-sm border border-slate-200 dark:border-white/10';
      const span = document.createElement('span');
      span.className = 'truncate min-w-0 flex-1';
      span.textContent = item.title || item.url;
      const btn = document.createElement('button');
      btn.className = 'text-brand shrink-0';
      btn.textContent = 'Buka lagi';
      btn.addEventListener('click', () => { input.value = item.url; window.scrollTo({ top: 0, behavior: 'smooth' }); submit(); });
      li.append(span, btn);
      ul.appendChild(li);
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
  function resetResult() {
    setLink($('dlVideo'), null); setLink($('dlAudio'), null);
    $('preview').classList.add('hidden'); $('placeholder').classList.remove('hidden');
  }
  function setLoading(on) {
    submitBtn.disabled = on;
    submitBtn.innerHTML = on ? '<span class="spinner"></span> <span>Memproses...</span>'
      : '<i class="fa-solid fa-magnifying-glass"></i> <span>Proses Link</span>';
  }

  async function submit() {
    const url = input.value.trim();
    if (!IG_URL.test(url)) return toast('Masukkan link post atau Reels Instagram yang valid.', 'error');
    resetResult(); setLoading(true);
    try {
      const r = await fetch('/api/instagram', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || 'Terjadi kesalahan.');
      showResult(d); addHistory(url, d.title);
      toast('Berhasil! Pilih format unduhan.', 'success');
    } catch (e) {
      toast(e.message || 'Gagal memproses link.', 'error');
    } finally { setLoading(false); }
  }

  function showResult(d) {
    setLink($('dlVideo'), d.videoLink, d.direct);
    setLink($('dlAudio'), d.audioLink, d.direct);
    if (d.cover) {
      $('previewImg').src = d.cover;
      $('previewTitle').textContent = d.title;
      const m = d.duration ? `${Math.floor(d.duration / 60)}:${String(Math.round(d.duration % 60)).padStart(2, '0')}` : '';
      $('previewMeta').textContent = [d.author ? '@' + d.author : '', m].filter(Boolean).join(' · ');
      $('placeholder').classList.add('hidden'); $('preview').classList.remove('hidden');
    }
    if (!d.audio) toast('Provider tidak menyediakan audio MP3 untuk link ini.');
  }

  submitBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  renderHistory();
})();
