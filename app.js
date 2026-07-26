// ============================================================
// CoreConvert — app.js  (v2 — UMD FFmpeg, fixed video engine)
// ============================================================

// ===== CONSTANTS =====
const FREE_LIMIT = 30;
const SK = {
  settings: 'cc_settings_v1',
  theme:    'cc_theme',
  usage:    () => `cc_usage_${new Date().toISOString().slice(0, 7)}` // "YYYY-MM"
};

const IMAGE_IN  = ['heic','heif','jpg','jpeg','png','webp','gif','bmp','tiff','tif'];
const VIDEO_IN  = ['mov','m4v','mp4','3gp','avi','mkv'];
const IMAGE_OUT = ['jpg','png','webp'];
const VIDEO_OUT = ['mp4','webm','avi'];

const VIDEO_QUALITY_MAP = {
  low:      ['-crf','28','-preset','veryfast'],
  medium:   ['-crf','23','-preset','fast'],
  high:     ['-crf','18','-preset','medium'],
  lossless: ['-crf','0', '-preset','slow', '-qp','0']
};

const DEFAULT_SETTINGS = {
  imgFormat:  'jpg',
  imgQuality: 90,
  vidFormat:  'mp4',
  vidQuality: 'high',
  parallel:   'auto',
  suffix:     '',
  theme:      'dark'
};

// ===== STATE =====
let queue         = [];
let itemId        = 0;
let ffmpeg        = null;
let ffmpegLoaded  = false;
let ffmpegLoading = false;
let converting    = false;
let settings      = { ...DEFAULT_SETTINGS };

// ===== SETTINGS =====
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SK.settings) || '{}');
    settings = { ...DEFAULT_SETTINGS, ...saved };
  } catch(e) {
    settings = { ...DEFAULT_SETTINGS };
  }
}

function saveSettings() {
  localStorage.setItem(SK.settings, JSON.stringify(settings));
}

// ===== USAGE TRACKING =====
function getUsage() {
  try {
    const d = JSON.parse(localStorage.getItem(SK.usage()) || '{"count":0}');
    return d.count || 0;
  } catch(e) { return 0; }
}

function incUsage(n = 1) {
  const cur = getUsage();
  localStorage.setItem(SK.usage(), JSON.stringify({ count: cur + n }));
  updateUsageUI();
}

function updateUsageUI() {
  const used = getUsage();
  const dot  = document.getElementById('usage-dot');
  const txt  = document.getElementById('usage-text');
  if (txt) txt.textContent = `${used}/${FREE_LIMIT} free`;
  if (dot) {
    dot.className = 'usage-dot' +
      (used >= FREE_LIMIT ? ' limit' : used >= 20 ? ' warn' : '');
  }
  const fill  = document.getElementById('s-tier-fill');
  const label = document.getElementById('s-usage-text');
  if (fill)  fill.style.width = Math.min(100, (used / FREE_LIMIT) * 100) + '%';
  if (label) label.textContent = `${used} / ${FREE_LIMIT} conversions used this month`;
}

function checkFreeLimit() {
  if (getUsage() >= FREE_LIMIT) {
    openProModal();
    showToast('Monthly free limit reached. Upgrade to Pro for unlimited conversions.', 'error');
    return false;
  }
  return true;
}

// ===== FFMPEG LOADER (UMD — no dynamic import) =====
async function loadFFmpeg() {
  if (ffmpegLoaded) return true;
  if (ffmpegLoading) {
    return new Promise(resolve => {
      const t = setInterval(() => {
        if (ffmpegLoaded)             { clearInterval(t); resolve(true);  }
        if (!ffmpegLoading && !ffmpegLoaded) { clearInterval(t); resolve(false); }
      }, 300);
    });
  }

  ffmpegLoading = true;
  showFFmpegNotice(true, 'Loading video engine — one-time download, cached after first use…');

  try {
    if (typeof FFmpeg === 'undefined') {
      throw new Error('FFmpeg script not loaded. Check your internet connection and refresh.');
    }

    const { createFFmpeg } = FFmpeg;
    ffmpeg = createFFmpeg({
      log: false,
      corePath: 'https://unpkg.com/@ffmpeg/core@0.11.0/dist/ffmpeg-core.js',
      progress: ({ ratio }) => {
        const item = queue.find(i => i.status === 'converting' && i.type === 'video');
        if (!item) return;
        item.progress = Math.min(99, Math.round(ratio * 100));
        item.elapsed  = (Date.now() - item.startTime) / 1000;
        item.eta      = (item.progress > 3 && item.elapsed > 0)
          ? Math.round((item.elapsed / item.progress) * (100 - item.progress))
          : null;
        renderItemProgress(item);
      }
    });

    await ffmpeg.load();

    ffmpegLoaded  = true;
    ffmpegLoading = false;
    showFFmpegNotice(false);
    showToast('Video engine ready ✓', 'success');
    return true;

  } catch(err) {
    ffmpegLoading = false;
    showFFmpegNotice(false);
    console.error('[CoreConvert] FFmpeg load error:', err);
    showToast(`Video engine failed: ${err.message}`, 'error');
    return false;
  }
}

function showFFmpegNotice(show, msg) {
  const el = document.getElementById('ffmpeg-notice');
  if (!el) return;
  el.classList.toggle('visible', show);
  if (msg) {
    const txt = document.getElementById('ffmpeg-notice-text');
    if (txt) txt.textContent = msg;
  }
}

// ===== FILE HELPERS =====
function getExt(name) {
  return (name.split('.').pop() || '').toLowerCase();
}

function getFileType(name) {
  const ext = getExt(name);
  if (IMAGE_IN.includes(ext)) return 'image';
  if (VIDEO_IN.includes(ext)) return 'video';
  return null;
}

function formatBytes(bytes) {
  if (bytes < 1024)             return bytes + ' B';
  if (bytes < 1024 * 1024)      return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function formatETA(secs) {
  if (!secs || secs < 1) return '';
  if (secs < 60) return `~${Math.ceil(secs)}s left`;
  return `~${Math.ceil(secs / 60)}m left`;
}

function statusLabel(s) {
  const map = {
    pending:    'Pending',
    converting: 'Converting…',
    done:       'Done ✓',
    error:      'Error',
    skipped:    'Skipped'
  };
  return map[s] || s;
}

// ===== THUMBNAIL GENERATION =====
async function generateThumb(file) {
  const ext = getExt(file.name);
  // Standard web image formats can be previewed directly
  if (['jpg','jpeg','png','webp','gif','bmp'].includes(ext)) {
    return URL.createObjectURL(file);
  }
  return null; // HEIC and video get emoji icons
}

// ===== ADD FILES TO QUEUE =====
async function addFiles(fileList) {
  const files = Array.from(fileList);
  let added = 0;

  for (const file of files) {
    const type = getFileType(file.name);
    if (!type) continue; // Skip unsupported formats

    // Prevent duplicates
    const dup = queue.find(i => i.name === file.name && i.size === file.size);
    if (dup) continue;

    const thumb = await generateThumb(file);
    const defaultOut = type === 'image' ? settings.imgFormat : settings.vidFormat;

    const item = {
      id:           ++itemId,
      file,
      name:         file.name,
      size:         file.size,
      type,
      ext:          getExt(file.name),
      outputFormat: defaultOut,
      quality:      type === 'image' ? settings.imgQuality : settings.vidQuality,
      status:       'pending',
      progress:     0,
      eta:          null,
      elapsed:      0,
      startTime:    null,
      error:        null,
      outputBlob:   null,
      thumb
    };

    queue.push(item);
    added++;
  }

  if (added > 0) {
    renderQueue();
    updateControls();
    // Show mid ad once files are added
    const adMid = document.getElementById('ad-mid-section');
    if (adMid) adMid.style.display = '';
    showToast(`${added} file${added !== 1 ? 's' : ''} added`, 'success');
  }
  return added;
}

// ===== RENDER QUEUE =====
function renderQueue() {
  const el = document.getElementById('queue');
  if (!el) return;
  // Only add new items (don't re-render existing ones)
  queue.forEach(item => {
    if (!document.getElementById(`item-${item.id}`)) {
      el.appendChild(createItemEl(item));
    }
  });
}

function createItemEl(item) {
  const div = document.createElement('div');
  div.className = `queue-item ${item.status}`;
  div.id = `item-${item.id}`;

  const isImg    = item.type === 'image';
  const outFmts  = isImg ? IMAGE_OUT : VIDEO_OUT;
  const fmtOpts  = outFmts.map(f =>
    `<option value="${f}" ${f === item.outputFormat ? 'selected' : ''}>${f.toUpperCase()}</option>`
  ).join('');

  const qualCtrl = isImg
    ? `<div class="quality-wrap">
        Q:
        <input type="range" min="10" max="100" step="5" value="${item.quality}"
          onchange="updateItemQuality(${item.id},+this.value)"
          oninput="this.nextElementSibling.textContent=this.value">
        <span class="q-val">${item.quality}</span>
       </div>`
    : `<select class="fmt-sel vid-q-sel"
         onchange="updateItemQuality(${item.id},this.value)"
         style="font-size:11px;padding:4px 6px">
         ${['low','medium','high','lossless'].map(q =>
           `<option value="${q}" ${q === item.quality ? 'selected':''}>${q.charAt(0).toUpperCase()+q.slice(1)}</option>`
         ).join('')}
       </select>`;

  const thumbHTML = item.thumb
    ? `<img src="${item.thumb}" alt="preview">`
    : `<span>${isImg ? '🖼️' : '🎬'}</span>`;

  div.innerHTML = `
    <div class="queue-item-top">
      <div class="file-thumb">${thumbHTML}</div>
      <div class="file-info">
        <div class="file-name" title="${escHtml(item.name)}">${escHtml(item.name)}</div>
        <div class="file-meta">${formatBytes(item.size)} &nbsp;·&nbsp; ${item.ext.toUpperCase()}</div>
      </div>
      <div class="file-controls">
        <span class="arrow">→</span>
        <select class="fmt-sel" onchange="updateItemFormat(${item.id},this.value)">${fmtOpts}</select>
        ${qualCtrl}
        <span class="status-badge s-${item.status}" id="badge-${item.id}">${statusLabel(item.status)}</span>
      </div>
      <div class="item-btns">
        <button class="btn-sm" title="Convert this file"
          onclick="convertSingle(${item.id})" id="btn-conv-${item.id}">▶</button>
        <button class="btn-sm dl" title="Download converted file"
          onclick="downloadItem(${item.id})" id="btn-dl-${item.id}"
          ${item.status !== 'done' ? 'disabled' : ''}>⬇</button>
        <button class="btn-sm rm" title="Remove from queue"
          onclick="removeItem(${item.id})">✕</button>
      </div>
    </div>
    <div class="progress-row" id="prog-row-${item.id}"
      style="${item.status === 'pending' ? 'display:none' : ''}">
      <div class="progress-track">
        <div class="progress-fill ${item.status === 'converting' && isImg ? 'indeterminate' : ''}"
          id="prog-${item.id}" style="width:${item.progress}%"></div>
      </div>
      <div class="progress-meta" id="prog-meta-${item.id}"></div>
    </div>
    <div class="error-msg" id="err-${item.id}"
      style="${item.error ? '' : 'display:none'}">
      ⚠ ${escHtml(item.error || '')}
    </div>
  `;
  return div;
}

function escHtml(str) {
  return (str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ===== ITEM UPDATES =====
function updateItemFormat(id, fmt) {
  const item = queue.find(i => i.id === id);
  if (item) item.outputFormat = fmt;
}

function updateItemQuality(id, val) {
  const item = queue.find(i => i.id === id);
  if (item) item.quality = item.type === 'image' ? Number(val) : val;
}

function removeItem(id) {
  const idx = queue.findIndex(i => i.id === id);
  if (idx === -1) return;
  const item = queue[idx];
  if (item.thumb && item.thumb.startsWith('blob:')) URL.revokeObjectURL(item.thumb);
  if (item.outputBlob) item.outputBlob = null;
  queue.splice(idx, 1);
  document.getElementById(`item-${id}`)?.remove();
  updateControls();
}

function renderItemProgress(item) {
  const bar  = document.getElementById(`prog-${item.id}`);
  const meta = document.getElementById(`prog-meta-${item.id}`);
  const row  = document.getElementById(`prog-row-${item.id}`);
  if (row)  row.style.display = '';
  if (bar)  bar.style.width   = item.progress + '%';
  if (meta) {
    if (item.status === 'converting') {
      meta.textContent = item.progress > 0
        ? `${item.progress}%  ${formatETA(item.eta)}`
        : 'Starting…';
    } else if (item.status === 'done') {
      meta.textContent = '✓ Done';
    } else if (item.status === 'error') {
      meta.textContent = '✕ Failed';
    }
  }
}

function updateItemStatus(item) {
  const el = document.getElementById(`item-${item.id}`);
  if (el) {
    el.className = `queue-item ${item.status}`;

    const badge = document.getElementById(`badge-${item.id}`);
    if (badge) {
      badge.className   = `status-badge s-${item.status}`;
      badge.textContent = statusLabel(item.status);
    }

    const btnDl = document.getElementById(`btn-dl-${item.id}`);
    if (btnDl) btnDl.disabled = item.status !== 'done';

    const errEl = document.getElementById(`err-${item.id}`);
    if (errEl) {
      errEl.style.display = item.error ? '' : 'none';
      errEl.textContent   = item.error ? `⚠ ${item.error}` : '';
    }

    // Update progress bar indeterminate class for images
    const bar = document.getElementById(`prog-${item.id}`);
    if (bar) {
      if (item.status === 'converting' && item.type === 'image') {
        bar.classList.add('indeterminate');
      } else {
        bar.classList.remove('indeterminate');
      }
    }
  }
  renderItemProgress(item);
}

function updateControls() {
  const ctrl   = document.getElementById('queue-controls');
  const count  = document.getElementById('q-count');
  const label  = document.getElementById('q-label');
  const btnDl  = document.getElementById('btn-download-all');
  const btnCv  = document.getElementById('btn-convert-all');

  if (queue.length === 0) {
    ctrl.classList.remove('visible');
    return;
  }
  ctrl.classList.add('visible');

  const done    = queue.filter(i => i.status === 'done').length;
  const pending = queue.filter(i => i.status === 'pending').length;
  const errors  = queue.filter(i => i.status === 'error').length;

  count.textContent = queue.length;
  label.textContent = `files · ${done} done · ${pending} pending${errors ? ` · ${errors} failed` : ''}`;

  if (btnDl) btnDl.disabled = done === 0;
  if (btnCv) btnCv.disabled = converting || pending === 0;
}

// ===== CONVERSION ORCHESTRATION =====
async function convertSingle(id) {
  const item = queue.find(i => i.id === id);
  if (!item) return;
  if (item.status === 'converting' || item.status === 'done') return;
  if (!checkFreeLimit()) return;

  if (item.type === 'video') {
    const ok = await loadFFmpeg();
    if (!ok) return;
  }

  await runConversion(item);
  incUsage(1);
  updateControls();
}

async function convertAll() {
  if (converting) return;
  converting = true;
  document.getElementById('btn-convert-all').disabled = true;

  const pending = queue.filter(i => i.status === 'pending');
  if (pending.length === 0) { converting = false; return; }

  const available = FREE_LIMIT - getUsage();
  if (available <= 0) {
    openProModal();
    converting = false;
    updateControls();
    return;
  }

  const toConvert = pending.slice(0, available);
  if (toConvert.length < pending.length) {
    showToast(
      `Free tier: converting ${toConvert.length} of ${pending.length} files. Upgrade to Pro for the rest.`,
      'info'
    );
  }

  const images = toConvert.filter(i => i.type === 'image');
  const videos = toConvert.filter(i => i.type === 'video');

  // Convert images in parallel
  if (images.length > 0) {
    const maxP = getMaxParallel();
    await runParallel(images, maxP, async item => {
      await runConversion(item);
      incUsage(1);
      updateControls();
    });
  }

  // Convert videos sequentially (single FFmpeg instance)
  if (videos.length > 0) {
    const ok = await loadFFmpeg();
    if (!ok) {
      showToast('Video engine failed to load — images were converted.', 'error');
    } else {
      for (const item of videos) {
        await runConversion(item);
        incUsage(1);
        updateControls();
      }
    }
  }

  converting = false;
  updateControls();

  const doneCount = queue.filter(i => i.status === 'done').length;
  const failCount = queue.filter(i => i.status === 'error').length;
  if (doneCount > 0) showToast(`${doneCount} file${doneCount !== 1 ? 's' : ''} converted!`, 'success');
  if (failCount > 0) showToast(`${failCount} file${failCount !== 1 ? 's' : ''} failed — check individual errors.`, 'error');
}

function getMaxParallel() {
  const s = settings.parallel;
  if (s === 'auto') {
    return Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2));
  }
  return Math.max(1, parseInt(s) || 2);
}

async function runParallel(items, maxP, fn) {
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const item = items[idx++];
      await fn(item);
    }
  }
  const workers = [];
  const count = Math.min(maxP, items.length);
  for (let w = 0; w < count; w++) workers.push(worker());
  await Promise.all(workers);
}

async function runConversion(item) {
  item.status    = 'converting';
  item.progress  = 0;
  item.error     = null;
  item.startTime = Date.now();
  updateItemStatus(item);

  try {
    if (item.type === 'image') {
      item.outputBlob = await convertImage(item);
    } else {
      item.outputBlob = await convertVideo(item);
    }
    item.status   = 'done';
    item.progress = 100;
  } catch(err) {
    item.status = 'error';
    item.error  = err.message || 'Conversion failed';
    console.error('[CoreConvert] Conversion error:', err);
  }
  updateItemStatus(item);
}

// ===== IMAGE CONVERSION =====
async function convertImage(item) {
  const ext        = getExt(item.name);
  const mimeMap    = { jpg:'image/jpeg', png:'image/png', webp:'image/webp' };
  const targetMime = mimeMap[item.outputFormat] || 'image/jpeg';
  const quality    = Number(item.quality || settings.imgQuality) / 100;

  // HEIC / HEIF — use heic2any
  if (['heic','heif'].includes(ext)) {
    if (typeof heic2any === 'undefined') throw new Error('heic2any library not loaded');
    const result = await heic2any({ blob: item.file, toType: targetMime, quality });
    return Array.isArray(result) ? result[0] : result;
  }

  // All other image formats — use Canvas API
  return new Promise((resolve, reject) => {
    const img  = new Image();
    const burl = URL.createObjectURL(item.file);

    img.onload = () => {
      URL.revokeObjectURL(burl);
      const canvas = document.createElement('canvas');
      canvas.width  = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      // Fill white background for JPG (avoids black on transparent PNG→JPG)
      if (targetMime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas export failed'));
      }, targetMime, quality);
    };
    img.onerror = () => {
      URL.revokeObjectURL(burl);
      reject(new Error('Could not read image file'));
    };
    img.src = burl;
  });
}

// ===== VIDEO CONVERSION =====
async function convertVideo(item) {
  if (!ffmpegLoaded) throw new Error('Video engine not loaded');

  const { fetchFile } = FFmpeg; // v0.11 global

  const inputName  = `in_${item.id}.${item.ext}`;
  const outputName = `out_${item.id}.${item.outputFormat}`;
  const qualArgs   = VIDEO_QUALITY_MAP[item.quality] || VIDEO_QUALITY_MAP.high;

  if (item.size > 100 * 1024 * 1024) {
    showToast(`⏳ Large file (${formatBytes(item.size)}) — may take several minutes.`, 'info');
  }

  try {
    // Write input to FFmpeg virtual filesystem
    ffmpeg.FS('writeFile', inputName, await fetchFile(item.file));

    // Run conversion
    await ffmpeg.run(
      '-i', inputName,
      ...qualArgs,
      '-movflags', '+faststart',
      outputName
    );

    // Read output
    const data    = ffmpeg.FS('readFile', outputName);
    const mimeMap = { mp4:'video/mp4', webm:'video/webm', avi:'video/x-msvideo' };
    const blob    = new Blob([data.buffer], { type: mimeMap[item.outputFormat] || 'video/mp4' });

    // Cleanup virtual FS
    try { ffmpeg.FS('unlink', inputName);  } catch(e) {}
    try { ffmpeg.FS('unlink', outputName); } catch(e) {}

    return blob;

  } catch(err) {
    try { ffmpeg.FS('unlink', inputName);  } catch(e) {}
    try { ffmpeg.FS('unlink', outputName); } catch(e) {}
    throw new Error('Video conversion failed: ' + err.message);
  }
}

// ===== DOWNLOAD =====
function downloadItem(id) {
  const item = queue.find(i => i.id === id);
  if (!item || !item.outputBlob) return;
  const base     = item.name.replace(/\.[^.]+$/, '') + (settings.suffix || '');
  const filename = `${base}.${item.outputFormat}`;
  triggerDownload(item.outputBlob, filename);
}

async function downloadAll() {
  const done = queue.filter(i => i.status === 'done' && i.outputBlob);
  if (done.length === 0) return;
  if (done.length === 1) { downloadItem(done[0].id); return; }

  showToast('Building ZIP…', 'info');
  try {
    const zip = new JSZip();
    done.forEach(item => {
      const base = item.name.replace(/\.[^.]+$/, '') + (settings.suffix || '');
      zip.file(`${base}.${item.outputFormat}`, item.outputBlob);
    });
    const blob = await zip.generateAsync({ type:'blob', compression:'STORE' });
    const date = new Date().toISOString().slice(0, 10);
    triggerDownload(blob, `CoreConvert_${date}.zip`);
  } catch(err) {
    showToast('ZIP creation failed: ' + err.message, 'error');
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a   = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ===== THEME =====
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
  const tog = document.getElementById('s-dark-toggle');
  if (tog) tog.classList.toggle('on', theme === 'dark');
  localStorage.setItem(SK.theme, theme);
}

function toggleTheme() {
  const cur  = document.documentElement.getAttribute('data-theme') || 'dark';
  const next = cur === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  settings.theme = next;
  saveSettings();
}

// ===== SETTINGS MODAL =====
function openSettings() {
  loadSettingsUI();
  document.getElementById('settings-modal').classList.add('open');
}

function closeSettings() {
  readSettingsUI();
  saveSettings();
  document.getElementById('settings-modal').classList.remove('open');
}

function loadSettingsUI() {
  document.getElementById('s-img-format').value         = settings.imgFormat;
  document.getElementById('s-img-quality').value        = settings.imgQuality;
  document.getElementById('s-img-quality-val').textContent = settings.imgQuality;
  document.getElementById('s-vid-format').value         = settings.vidFormat;
  document.getElementById('s-vid-quality').value        = settings.vidQuality;
  document.getElementById('s-parallel').value           = settings.parallel;
  document.getElementById('s-suffix').value             = settings.suffix;
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  document.getElementById('s-dark-toggle').classList.toggle('on', isDark);
  updateUsageUI();
}

function readSettingsUI() {
  settings.imgFormat  = document.getElementById('s-img-format').value;
  settings.imgQuality = parseInt(document.getElementById('s-img-quality').value);
  settings.vidFormat  = document.getElementById('s-vid-format').value;
  settings.vidQuality = document.getElementById('s-vid-quality').value;
  settings.parallel   = document.getElementById('s-parallel').value;
  settings.suffix     = document.getElementById('s-suffix').value;
}

// ===== PRO MODAL =====
function openProModal()  { document.getElementById('pro-modal').classList.add('open'); }
function closeProModal() { document.getElementById('pro-modal').classList.remove('open'); }

// ===== TOAST NOTIFICATIONS =====
function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const t    = document.createElement('div');
  t.className = `toast ${type}`;
  const icons = { success:'✅', error:'❌', info:'💡' };
  t.innerHTML = `<span>${icons[type] || '💡'}</span><span>${msg}</span>`;
  container.appendChild(t);
  setTimeout(() => {
    t.style.opacity    = '0';
    t.style.transition = 'opacity 0.35s ease';
    setTimeout(() => t.remove(), 400);
  }, 4500);
}

// ===== DRAG & DROP =====
function initDragDrop() {
  const zone = document.getElementById('drop-zone');
  if (!zone) return;

  ['dragenter','dragover'].forEach(ev => {
    document.addEventListener(ev, e => e.preventDefault());
    zone.addEventListener(ev, e => {
      e.preventDefault();
      zone.classList.add('drag-over');
    });
  });

  ['dragleave','dragend'].forEach(ev => {
    zone.addEventListener(ev, () => zone.classList.remove('drag-over'));
  });

  zone.addEventListener('drop', async e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    const files = [];

    if (e.dataTransfer.items) {
      for (const item of e.dataTransfer.items) {
        if (item.kind !== 'file') continue;
        const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
        if (entry && entry.isDirectory) {
          await traverseDirectory(entry, files);
        } else {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
    } else {
      files.push(...Array.from(e.dataTransfer.files));
    }
    await addFiles(files);
  });
}

// Recursively read dropped folders
async function traverseDirectory(entry, files) {
  if (entry.isFile) {
    const file = await new Promise(r => entry.file(r));
    files.push(file);
  } else if (entry.isDirectory) {
    const reader   = entry.createReader();
    const entries  = await new Promise(r => reader.readEntries(r));
    for (const e of entries) await traverseDirectory(e, files);
  }
}

// ===== INIT =====
function init() {
  loadSettings();

  // Apply saved theme
  const savedTheme = localStorage.getItem(SK.theme) || settings.theme || 'dark';
  applyTheme(savedTheme);

  updateUsageUI();
  initDragDrop();

  // File/folder pickers
  const fileInput   = document.getElementById('file-input');
  const folderInput = document.getElementById('folder-input');
  document.getElementById('pick-files').addEventListener('click',  () => fileInput.click());
  document.getElementById('pick-folder').addEventListener('click', () => folderInput.click());
  fileInput.addEventListener('change',   e => { addFiles(e.target.files); fileInput.value = ''; });
  folderInput.addEventListener('change', e => { addFiles(e.target.files); folderInput.value = ''; });

  // Queue actions
  document.getElementById('btn-convert-all').addEventListener('click',  convertAll);
  document.getElementById('btn-download-all').addEventListener('click', downloadAll);
  document.getElementById('btn-clear').addEventListener('click', () => {
    queue.forEach(i => { if (i.thumb?.startsWith('blob:')) URL.revokeObjectURL(i.thumb); });
    queue = [];
    document.getElementById('queue').innerHTML = '';
    const adMid = document.getElementById('ad-mid-section');
    if (adMid) adMid.style.display = 'none';
    updateControls();
  });

  // Header buttons
  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('settings-btn').addEventListener('click', openSettings);

  // Settings quality slider — live value display
  document.getElementById('s-img-quality').addEventListener('input', function() {
    document.getElementById('s-img-quality-val').textContent = this.value;
  });

  // Settings dark toggle
  document.getElementById('s-dark-toggle').addEventListener('click', function() {
    this.classList.toggle('on');
    const isDark = this.classList.contains('on');
    applyTheme(isDark ? 'dark' : 'light');
    settings.theme = isDark ? 'dark' : 'light';
    saveSettings();
  });

  // Close modals on backdrop click
  document.getElementById('settings-modal').addEventListener('click', e => {
    if (e.target.id === 'settings-modal') closeSettings();
  });
  document.getElementById('pro-modal').addEventListener('click', e => {
    if (e.target.id === 'pro-modal') closeProModal();
  });

  // Preload FFmpeg in background after page settles (only if video files likely)
  setTimeout(() => {
    if (!ffmpegLoaded && !ffmpegLoading) {
      loadFFmpeg().catch(() => {}); // silent background preload
    }
  }, 2000);
}

document.addEventListener('DOMContentLoaded', init);