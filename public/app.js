const state = {
  user: null,
  categories: [],
  documents: [],
  total: 0,
  page: 1,
  totalPages: 1,
  selectedCategory: '',
  selectedType: '',
  searchQuery: '',
  authMode: 'login',
  sourceType: 'file',
  adminTab: 'pending'
};

const docCache = new Map();
const adminCache = new Map();
let docAbort = null;
let adminAbort = null;

function invalidateCaches() {
  docCache.clear();
  adminCache.clear();
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatBytes(bytes) {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function api(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Có lỗi xảy ra, vui lòng thử lại.');
  }
  return data;
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
  if (id === 'previewModal') {
    document.getElementById('previewBody').innerHTML = '';
  }
}

// --- Theme ---
function initTheme() {
  const saved = localStorage.getItem('theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('themeToggleBtn').textContent = saved === 'dark' ? '☀️' : '🌙';
}

document.getElementById('themeToggleBtn').addEventListener('click', () => {
  const current = document.documentElement.getAttribute('data-theme');
  const next = current === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('theme', next);
  document.getElementById('themeToggleBtn').textContent = next === 'dark' ? '☀️' : '🌙';
});

// Close modals on backdrop or X button or Escape
document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => closeModal(btn.dataset.close));
});
document.querySelectorAll('.modal').forEach((modal) => {
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal').forEach((m) => m.classList.add('hidden'));
  }
});

// --- Auth ---
async function loadMe() {
  const data = await api('/api/auth/me');
  state.user = data.user;
  renderAuthArea();
}

function renderAuthArea() {
  const area = document.getElementById('authArea');
  if (!state.user) {
    area.innerHTML = `<button class="btn btn-ghost" id="openLoginBtn">Đăng nhập</button>`;
    document.getElementById('openLoginBtn').addEventListener('click', () => {
      setAuthMode('login');
      openModal('authModal');
    });
    return;
  }

  const adminBtn =
    state.user.role === 'admin'
      ? `<button class="btn btn-ghost btn-sm" id="openAdminBtn">Quản trị</button>`
      : '';

  area.innerHTML = `
    <button class="btn btn-ghost btn-sm" id="openMyDocsBtn">Bài của tôi</button>
    ${adminBtn}
    <button class="btn btn-ghost btn-sm" id="openPasswordBtn">Đổi MK</button>
    <span class="muted">@${escapeHtml(state.user.username)}</span>
    <button class="btn btn-ghost btn-sm" id="logoutBtn">Thoát</button>
  `;

  document.getElementById('openMyDocsBtn').addEventListener('click', openMyDocs);
  document.getElementById('openPasswordBtn').addEventListener('click', () => {
    document.getElementById('passwordError').classList.add('hidden');
    document.getElementById('passwordSuccess').classList.add('hidden');
    document.getElementById('passwordForm').reset();
    openModal('passwordModal');
  });
  if (state.user.role === 'admin') {
    document.getElementById('openAdminBtn').addEventListener('click', openAdminPanel);
  }
  document.getElementById('logoutBtn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    renderAuthArea();
  });
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.getElementById('authModalTitle').textContent = mode === 'login' ? 'Đăng nhập' : 'Đăng ký tài khoản';
  document.getElementById('authSubmitBtn').textContent = mode === 'login' ? 'Đăng nhập' : 'Tạo tài khoản';
  document.getElementById('tabLogin').classList.toggle('active', mode === 'login');
  document.getElementById('tabRegister').classList.toggle('active', mode === 'register');
  document.getElementById('authError').classList.add('hidden');
}

document.getElementById('tabLogin').addEventListener('click', () => setAuthMode('login'));
document.getElementById('tabRegister').addEventListener('click', () => setAuthMode('register'));

document.getElementById('authForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorEl = document.getElementById('authError');
  errorEl.classList.add('hidden');

  const username = document.getElementById('authUsername').value.trim();
  const password = document.getElementById('authPassword').value;
  const endpoint = state.authMode === 'login' ? '/api/auth/login' : '/api/auth/register';

  try {
    const data = await api(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    state.user = data.user;
    renderAuthArea();
    closeModal('authModal');
    e.target.reset();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.classList.remove('hidden');
  }
});

document.getElementById('passwordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('passwordError');
  const okEl = document.getElementById('passwordSuccess');
  errEl.classList.add('hidden');
  okEl.classList.add('hidden');

  const currentPassword = document.getElementById('currentPassword').value;
  const newPassword = document.getElementById('newPassword').value;

  try {
    const data = await api('/api/auth/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currentPassword, newPassword })
    });
    okEl.textContent = data.message;
    okEl.classList.remove('hidden');
    e.target.reset();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// --- Categories & Documents ---
async function loadCategories() {
  const data = await api('/api/categories');
  state.categories = data.categories;
  renderCategoryFilters();
  renderCategorySelect();
}

function renderCategoryFilters() {
  const wrap = document.getElementById('categoryFilters');
  const buttons = [
    `<button class="filter-btn ${state.selectedCategory === '' ? 'active' : ''}" data-cat="">Tất cả môn học</button>`,
    ...state.categories.map(
      (c) =>
        `<button class="filter-btn ${state.selectedCategory === c.slug ? 'active' : ''}" data-cat="${escapeHtml(c.slug)}">${escapeHtml(c.name)}</button>`
    )
  ];
  wrap.innerHTML = buttons.join('');
  wrap.querySelectorAll('.filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCategory = btn.dataset.cat;
      state.page = 1;
      renderCategoryFilters();
      loadDocuments();
    });
  });
}

function renderCategorySelect() {
  const select = document.getElementById('docCategory');
  select.innerHTML = state.categories
    .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
    .join('');
}

document.querySelectorAll('#typeFilters .filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.selectedType = btn.dataset.type;
    state.page = 1;
    document.querySelectorAll('#typeFilters .filter-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    loadDocuments();
  });
});

let searchTimer = null;
document.getElementById('searchInput').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.searchQuery = e.target.value.trim();
    state.page = 1;
    loadDocuments();
  }, 250);
});

function applyDocumentsData(data) {
  state.documents = data.documents;
  state.total = data.total ?? data.documents.length;
  state.page = data.page ?? 1;
  state.totalPages = data.totalPages ?? 1;
  renderDocuments();
  renderPagination();
}

async function loadDocuments() {
  const params = new URLSearchParams();
  params.set('page', String(state.page));
  params.set('limit', '12');
  if (state.searchQuery) params.set('q', state.searchQuery);
  if (state.selectedCategory) params.set('category', state.selectedCategory);
  if (state.selectedType) params.set('type', state.selectedType);

  const key = params.toString();
  if (docCache.has(key)) {
    applyDocumentsData(docCache.get(key));
  }

  if (docAbort) docAbort.abort();
  docAbort = new AbortController();

  try {
    const data = await api(`/api/documents?${key}`, { signal: docAbort.signal });
    docCache.set(key, data);
    applyDocumentsData(data);
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  }
}

function renderPagination() {
  const wrap = document.getElementById('pagination');
  if (state.totalPages <= 1) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  wrap.innerHTML = `
    <button class="btn btn-ghost btn-sm" id="prevPageBtn" ${state.page <= 1 ? 'disabled' : ''}>← Trước</button>
    <span class="muted">Trang ${state.page} / ${state.totalPages}</span>
    <button class="btn btn-ghost btn-sm" id="nextPageBtn" ${state.page >= state.totalPages ? 'disabled' : ''}>Sau →</button>
  `;
  document.getElementById('prevPageBtn').addEventListener('click', () => {
    if (state.page > 1) {
      state.page -= 1;
      loadDocuments();
    }
  });
  document.getElementById('nextPageBtn').addEventListener('click', () => {
    if (state.page < state.totalPages) {
      state.page += 1;
      loadDocuments();
    }
  });
}

function renderDocuments() {
  const grid = document.getElementById('docGrid');
  const activeCat = state.categories.find((c) => c.slug === state.selectedCategory);
  document.getElementById('feedTitle').textContent = activeCat ? activeCat.name : 'Tất cả tài liệu';
  document.getElementById('feedCount').textContent = `${state.total} tài liệu`;

  if (state.documents.length === 0) {
    grid.innerHTML = `<div class="empty-state">Chưa có tài liệu nào phù hợp bộ lọc hiện tại.</div>`;
    return;
  }

  grid.innerHTML = state.documents
    .map((doc) => {
      const sourceBadge = doc.source_type === 'file' ? `📄 File ${formatBytes(doc.file_size)}` : '🔗 Link ngoài';
      const actionLabel = doc.source_type === 'file' ? 'Tải về' : 'Mở link';

      return `
        <article class="doc-card">
          <div class="doc-badges">
            <span class="badge badge-primary">${escapeHtml(doc.category_name)}</span>
            <span class="badge">${escapeHtml(doc.doc_type)}</span>
            <span class="badge">${escapeHtml(sourceBadge)}</span>
          </div>
          <h2 class="doc-title">${escapeHtml(doc.title)}</h2>
          <p class="doc-desc">${escapeHtml(doc.description || 'Không có mô tả.')}</p>
          <div class="doc-meta">
            <span>@${escapeHtml(doc.author_name)}</span>
            <span>👁️ ${doc.views} &nbsp; ⬇️ ${doc.downloads}</span>
          </div>
          <div class="doc-actions">
            <button class="btn btn-ghost btn-sm" data-preview="${doc.id}">Xem trước</button>
            <a class="btn btn-primary btn-sm" href="/api/documents/${doc.id}/download" target="_blank" rel="noopener noreferrer">${actionLabel}</a>
          </div>
        </article>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-preview]').forEach((btn) => {
    btn.addEventListener('click', () => openPreview(btn.dataset.preview));
  });
}

// --- Preview Modal ---
function getEmbedUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

    if (url.hostname === 'drive.google.com') {
      const m = url.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      if (m) return `https://drive.google.com/file/d/${m[1]}/preview`;
    }

    if (url.hostname === 'docs.google.com') {
      const m = url.pathname.match(/\/(document|spreadsheets|presentation)\/d\/([a-zA-Z0-9_-]+)/);
      if (m) return `https://docs.google.com/${m[1]}/d/${m[2]}/preview`;
    }

    if (url.hostname === 'youtu.be' || url.hostname === 'www.youtube.com' || url.hostname === 'youtube.com') {
      let videoId = null;
      if (url.hostname === 'youtu.be') {
        videoId = url.pathname.slice(1).split('/')[0];
      } else if (url.pathname === '/watch') {
        videoId = url.searchParams.get('v');
      } else if (url.pathname.startsWith('/embed/') || url.pathname.startsWith('/shorts/')) {
        videoId = url.pathname.split('/')[2];
      }
      if (videoId && /^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
        return `https://www.youtube.com/embed/${videoId}`;
      }
    }

    if (url.pathname.toLowerCase().endsWith('.pdf')) {
      return rawUrl;
    }

    return null;
  } catch {
    return null;
  }
}

async function openPreview(docId) {
  try {
    const { document: doc } = await api(`/api/documents/${docId}`);
    document.getElementById('previewTitle').textContent = doc.title;
    document.getElementById('previewMeta').textContent =
      `${doc.category_name} • ${doc.doc_type} • Đăng bởi @${doc.author_name}`;
    document.getElementById('previewDesc').textContent = doc.description || '';
    document.getElementById('previewStats').textContent = `Lượt xem: ${doc.views} • Lượt tải/mở: ${doc.downloads}`;

    const dlBtn = document.getElementById('previewDownloadBtn');
    dlBtn.href = `/api/documents/${doc.id}/download`;
    dlBtn.textContent = doc.source_type === 'file' ? 'Tải file về' : 'Mở liên kết gốc';

    const body = document.getElementById('previewBody');
    if (doc.source_type === 'file') {
      const ext = (doc.file_name || '').split('.').pop().toLowerCase();
      if (ext === 'pdf') {
        body.innerHTML = `<iframe src="/api/documents/${doc.id}/preview" title="Xem trước PDF"></iframe>`;
      } else if (['png', 'jpg', 'jpeg'].includes(ext)) {
        body.innerHTML = `<img src="/api/documents/${doc.id}/preview" alt="${escapeHtml(doc.title)}" />`;
      } else if (ext === 'txt' || ext === 'md') {
        body.innerHTML = '<div class="preview-placeholder">Đang tải nội dung...</div>';
        const res = await fetch(`/api/documents/${doc.id}/preview`);
        const text = await res.text();
        const pre = document.createElement('pre');
        pre.className = 'preview-text';
        pre.textContent = text.length > 200000 ? `${text.slice(0, 200000)}\n\n... (File quá dài, vui lòng tải về để xem đầy đủ)` : text;
        body.innerHTML = '';
        body.appendChild(pre);
      } else {
        body.innerHTML = `
          <div class="preview-placeholder">
            File <strong>${escapeHtml(doc.file_name)}</strong> (${formatBytes(doc.file_size)}) không hỗ trợ xem trực tiếp trên trình duyệt.<br/>
            Vui lòng nhấn nút <strong>Tải file về</strong> bên dưới.
          </div>
        `;
      }
    } else {
      const embedUrl = getEmbedUrl(doc.external_url);
      if (embedUrl) {
        const isVideo = embedUrl.includes('youtube.com/embed/');
        body.innerHTML = `<iframe class="${isVideo ? 'preview-video' : ''}" src="${escapeHtml(embedUrl)}" title="Xem trước tài liệu" allow="autoplay; encrypted-media" allowfullscreen></iframe>`;
      } else {
        body.innerHTML = `
          <div class="preview-placeholder">
            Trang web này không hỗ trợ nhúng xem trước trực tiếp:<br/>
            <strong>${escapeHtml(doc.external_url)}</strong>
          </div>
        `;
      }
    }

    openModal('previewModal');
    loadDocuments();
  } catch (err) {
    alert(err.message);
  }
}

// --- Submit Document ---
document.getElementById('submitDocBtn').addEventListener('click', () => {
  if (!state.user) {
    setAuthMode('login');
    openModal('authModal');
    return;
  }
  document.getElementById('submitError').classList.add('hidden');
  document.getElementById('submitSuccess').classList.add('hidden');
  openModal('submitModal');
});

function setSourceType(type) {
  state.sourceType = type;
  document.getElementById('sourceTabFile').classList.toggle('active', type === 'file');
  document.getElementById('sourceTabLink').classList.toggle('active', type === 'link');
  document.getElementById('fileInputWrap').classList.toggle('hidden', type !== 'file');
  document.getElementById('linkInputWrap').classList.toggle('hidden', type !== 'link');
}

document.getElementById('sourceTabFile').addEventListener('click', () => setSourceType('file'));
document.getElementById('sourceTabLink').addEventListener('click', () => setSourceType('link'));

document.getElementById('submitForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('submitError');
  const okEl = document.getElementById('submitSuccess');
  errEl.classList.add('hidden');
  okEl.classList.add('hidden');

  const formData = new FormData();
  formData.append('title', document.getElementById('docTitle').value.trim());
  formData.append('category_id', document.getElementById('docCategory').value);
  formData.append('doc_type', document.getElementById('docType').value);
  formData.append('description', document.getElementById('docDesc').value.trim());
  formData.append('source_type', state.sourceType);

  if (state.sourceType === 'file') {
    const file = document.getElementById('docFile').files[0];
    if (!file) {
      errEl.textContent = 'Vui lòng chọn file để tải lên.';
      errEl.classList.remove('hidden');
      return;
    }
    formData.append('file', file);
  } else {
    formData.append('external_url', document.getElementById('docUrl').value.trim());
  }

  try {
    const data = await api('/api/documents', { method: 'POST', body: formData });
    okEl.textContent = data.message;
    okEl.classList.remove('hidden');
    e.target.reset();
    if (data.status === 'approved') {
      loadDocuments();
    }
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// --- My Documents ---
async function openMyDocs() {
  openModal('myDocsModal');
  const list = document.getElementById('myDocsList');
  list.innerHTML = '<p class="muted">Đang tải...</p>';
  try {
    const { documents } = await api('/api/my-documents');
    if (documents.length === 0) {
      list.innerHTML = '<p class="muted">Bạn chưa đóng góp tài liệu nào.</p>';
      return;
    }
    const statusMap = {
      pending: ['Chờ duyệt', 'badge-pending'],
      approved: ['Đã duyệt', 'badge-approved'],
      rejected: ['Từ chối', 'badge-rejected']
    };
    list.innerHTML = documents
      .map((doc) => {
        const [label, cls] = statusMap[doc.status] || ['?', ''];
        const reason = doc.reject_reason ? `<span class="error-text">Lý do: ${escapeHtml(doc.reject_reason)}</span>` : '';
        return `
          <div class="list-item">
            <div class="list-item-info">
              <strong>${escapeHtml(doc.title)}</strong>
              <span class="muted">${escapeHtml(doc.category_name)} • ${escapeHtml(doc.doc_type)}</span>
              ${reason}
            </div>
            <span class="badge ${cls}">${label}</span>
          </div>
        `;
      })
      .join('');
  } catch (err) {
    list.innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
  }
}

// --- Admin Panel ---
async function openAdminPanel() {
  openModal('adminModal');
  loadAdminTab(state.adminTab);
}

document.querySelectorAll('[data-admin-status]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.adminTab = btn.dataset.adminStatus;
    document.querySelectorAll('[data-admin-status]').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    loadAdminTab(state.adminTab);
  });
});

async function loadAdminTab(tab) {
  const docsWrap = document.getElementById('adminDocsWrap');
  const catsWrap = document.getElementById('adminCatsWrap');

  if (tab === 'categories') {
    docsWrap.classList.add('hidden');
    catsWrap.classList.remove('hidden');
    renderAdminCategories();
    return;
  }

  catsWrap.classList.add('hidden');
  docsWrap.classList.remove('hidden');
  const list = document.getElementById('adminDocsList');

  if (adminCache.has(tab)) {
    renderAdminDocsList(list, adminCache.get(tab));
  } else {
    list.innerHTML = '<p class="muted">Đang tải...</p>';
  }

  if (adminAbort) adminAbort.abort();
  adminAbort = new AbortController();

  try {
    const { documents } = await api(`/api/admin/documents?status=${encodeURIComponent(tab)}`, {
      signal: adminAbort.signal
    });
    adminCache.set(tab, documents);
    renderAdminDocsList(list, documents);
  } catch (err) {
    if (err.name !== 'AbortError') {
      list.innerHTML = `<p class="error-text">${escapeHtml(err.message)}</p>`;
    }
  }
}

function renderAdminDocsList(list, documents) {
  if (documents.length === 0) {
    list.innerHTML = '<p class="muted">Không có tài liệu nào trong mục này.</p>';
    return;
  }

  list.innerHTML = documents
    .map((doc) => {
      const approveBtn =
        doc.status !== 'approved'
          ? `<button class="btn btn-success btn-sm" data-approve="${doc.id}">Duyệt</button>`
          : '';
      const rejectBtn =
        doc.status !== 'rejected'
          ? `<button class="btn btn-ghost btn-sm" data-reject="${doc.id}">Từ chối</button>`
          : '';

      return `
        <div class="list-item">
          <div class="list-item-info">
            <strong>${escapeHtml(doc.title)}</strong>
            <span class="muted">${escapeHtml(doc.category_name)} • ${escapeHtml(doc.doc_type)} • @${escapeHtml(doc.author_name)}</span>
            <span class="muted">${doc.source_type === 'file' ? escapeHtml(doc.file_name) : escapeHtml(doc.external_url)}</span>
          </div>
          <div class="list-item-actions">
            ${approveBtn}
            ${rejectBtn}
            <button class="btn btn-danger btn-sm" data-delete="${doc.id}">Xóa</button>
          </div>
        </div>
      `;
    })
    .join('');

  list.querySelectorAll('[data-approve]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        await api(`/api/admin/documents/${btn.dataset.approve}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'approved' })
        });
        invalidateCaches();
        loadAdminTab(state.adminTab);
        loadDocuments();
      } catch (err) {
        alert(err.message);
      }
    });
  });

  list.querySelectorAll('[data-reject]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const reason = prompt('Lý do từ chối (có thể bỏ trống):') || '';
      try {
        await api(`/api/admin/documents/${btn.dataset.reject}/status`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'rejected', reject_reason: reason })
        });
        invalidateCaches();
        loadAdminTab(state.adminTab);
        loadDocuments();
      } catch (err) {
        alert(err.message);
      }
    });
  });

  list.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Bạn chắc chắn muốn xóa vĩnh viễn tài liệu này?')) return;
      try {
        await api(`/api/admin/documents/${btn.dataset.delete}`, { method: 'DELETE' });
        invalidateCaches();
        loadAdminTab(state.adminTab);
        loadDocuments();
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

function renderAdminCategories() {
  const list = document.getElementById('adminCatList');
  list.innerHTML = state.categories
    .map(
      (c) => `
      <div class="list-item">
        <div class="list-item-info">
          <strong>${escapeHtml(c.name)}</strong>
          <span class="muted">slug: ${escapeHtml(c.slug)}</span>
        </div>
        <button class="btn btn-danger btn-sm" data-del-cat="${c.id}">Xóa</button>
      </div>
    `
    )
    .join('');

  list.querySelectorAll('[data-del-cat]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const errEl = document.getElementById('catError');
      errEl.classList.add('hidden');
      try {
        await api(`/api/admin/categories/${btn.dataset.delCat}`, { method: 'DELETE' });
        await loadCategories();
        renderAdminCategories();
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
    });
  });
}

document.getElementById('addCategoryForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('catError');
  errEl.classList.add('hidden');
  const name = document.getElementById('newCategoryName').value.trim();
  try {
    await api('/api/admin/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name })
    });
    e.target.reset();
    await loadCategories();
    renderAdminCategories();
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  }
});

// --- Init ---
initTheme();
Promise.all([loadMe(), loadCategories(), loadDocuments()]);
