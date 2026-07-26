// ============================================================
// CoreConvert — app.js
// ============================================================

// ===== CONSTANTS =====
const FREE_LIMIT = 30;
const SK = {
  settings: 'cc_settings_v1',
  theme: 'cc_theme',
  usage: () => `cc_usage_${new Date().toISOString().slice(0,7)}` // "YYYY-MM"
};

const IMAGE_IN  = ['heic','heif','jpg','jpeg','png','webp','gif','bmp','tiff','tif'];
const VIDEO_IN  = ['mov','m4v','mp4','3gp','avi','mkv'];
const IMAGE_OUT = ['jpg','png','webp'];
const VIDEO_OUT = ['mp4','webm','avi'];

const VIDEO_QUALITY_MAP = {
  low:      ['-crf','28','-preset','veryfast'],
  medium:   ['-crf','23','-preset','fast'],
  high:     ['-crf','18','-preset','medium'],
  lossless: ['-crf','0', '-preset','slow']
};

const DEFAULT_SETTINGS = {
  imgFormat: 'jpg',
  imgQuality: 90,
  vidFormat: 'mp4',
  vidQuality: 'high',
  parallel: 'auto',
  suffix: '',
  theme: 'dark'
};

// ===== STATE =====
let queue   = [];        // array of item objects
let itemId  = 0;
let ffmpeg  = null;
let ffmpegLoaded  = false;
let ffmpegLoading = false;
let converting = false;

// ===== SETTINGS =====
let settings = { ...DEFAULT_SETTINGS };

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SK.settings) || '{}');
    settings = { ...DEFAULT_SETTINGS, ...saved };
  } catch(e) { settings = { ...DEFAULT_SETTINGS }; }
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
  const key = SK.usage();
  const cur = getUsage();
  localStorage.setItem(key, JSON.stringify({ count: cur + n }));
  updateUsageUI();
}

function updateUsageUI() {
  const used = getUsage();
  const dot  = document.getElementById('usage-dot');
  const txt  = document.getElementById('usage-text');
  txt.textContent = `${used}/${FREE_LIMIT} free`;
  dot.className = 'usage-dot' + (used >= FREE_LIMIT ? ' limit' : used >= 20 ? ' warn' : '');

  const fill = document.getElementById('s-tier-fill');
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

// ===== FFMPEG LOADER =====
async function loadFFmpeg() {
  if (ffmpegLoaded) return true;
  if (ffmpegLoading) {
    // Wait for loading to finish
    return new Promise(res => {
      const interval = setInterval(() => {
        if (ffmpegLoaded) { clearInterval(interval); res(true); }
      }, 200);
    });
  }
  ffmpegLoading = true;
  showFFmpegNotice(true);
  try {
    const { FFmpeg } = await import('https://unpkg.com/@ffmpeg/ffmpeg@0.12.10/dist/esm/index.js');
    const { toBlobURL } = await import('https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm/index.js');
    ffmpeg = new FFmpeg();

    ffmpeg.on('log', ({ message }) => { /* optional debug */ });
    ffmpeg.on('progress', ({ progress }) => {
      // Update the currently converting video item
      const item = queue.find(i => i.status === 'converting' && i.type === 'video');
      if (item) {
        item.progress = Math.round(progress * 100);
        item.elapsed = (Date.now() - item.startTime) / 1000;
        item.eta = item.progress > 2 ? Math.round((item.elapsed / item.progress) * (100 - item.progress)) : null;
        renderItemProgress(item);
      }
    });

    const coreURL = await toBlobURL(
      'https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.js',
      'text/javascript'
    );
    const wasmURL = await toBlobURL(
      'https://unpkg.com/@ffmpeg/core@0.12.6/dist/umd/ffmpeg-core.wasm',
      'application/wasm'
    );
    await ffmpeg.load({ coreURL, wasmURL });
    ffmpegLoaded = true;
    showFFmpegNotice(false);
    return true;
  } catch(e) {
    showFFmpegNotice(false);
    showToast('Failed to load video engine. Check internet & try again.', 'error');
    ffmpegLoading = false;
    return false;
  }
}

function showFFmpegNotice(show) {
  document.getElementById('ffmpeg-notice').classList.toggle('visible', show);
}

// ===== FILE HELPERS =====
function getExt(name) { return name.split('.').pop().toLowerCase(); }

function getFileType(name) {
  const ext = getExt(name);
  if (IMAGE_IN.includes(ext)) return 'image';
  if (VIDEO_IN.includes(ext)) return 'video';
  return null;
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function formatETA(secs) {
  if (!secs || secs < 1) return '';
  if (secs < 60) return `~${secs}s left`;
  return `~${Math.ceil(secs / 60)}m left`;
}

// ===== THUMBNAIL =====
async function generateThumb(file) {
  const ext = getExt(file.name);
  if (['jpg','jpeg','png','webp','gif','bmp'].includes(ext)) {
    return URL.createObjectURL(file);
  }
  // For HEIC and video, return null (emoji icon used instead)
  return null;
}

// ===== ADD FILES TO QUEUE =====
async function addFiles(fileList) {
  const files = Array.from(fileList);
  let added = 0;
  for (const file of files) {
    const type = getFileType(file.name);
    if (!type) continue;
    // Prevent duplicates by name+size
    const dup = queue.find(i => i.name === file.name && i.size === file.size);
    if (dup) continue;

    const thumb = await generateThumb(file);
    const defaultOut = type === 'image' ? settings.imgFormat : settings.vidFormat;
    const item = {
      id: ++itemId,
      file,
      name: file.name,
      size: file.size,
      type,
      ext: getExt(file.name),
      outputFormat: defaultOut,
      quality: type === 'image' ? settings.imgQuality : settings.vidQuality,
      status: 'pending',
      progress: 0,
      eta: null,
      elapsed: 0,
      startTime: null,
      error: null,
      outputBlob: null,
      thumb
    };
    queue.push(item);
    added++;
  }
  if (added > 0) {
    renderQueue();
    updateControls();
    if (added > 0) showToast(`${added} file${added > 1 ? 's' : ''} added to queue`, 'success');
  }
  return added;
}

// ===== RENDER QUEUE =====
function renderQueue() {
  const el = document.getElementById('queue');
  if (queue.length === 0) {
    el.innerHTML = '';
    return;
  }
  // Only re-render items that don't exist yet (new items)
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

  const isImg = item.type === 'image';
  const outOpts = isImg ? IMAGE_OUT : VIDEO_OUT;
  const fmtOptions = outOpts.map(f =>
    `<option value="${f}" ${f === item.outputFormat ? 'selected' : ''}>${f.toUpperCase()}</option>`
  ).join('');

  const qualityControl = isImg
    ? `<div class="quality-wrap">
        Q:<input type="range" min="10" max="100" step="5" value="${item.quality}"
          onchange="updateItemQuality(${item.id}, this.value)"
          oninput="this.nextElementSibling.textContent=this.value">
        <span class="q-val">${item.quality}</span>
       </div>`
    : `<select class="fmt-sel" onchange="updateItemQuality(${item.id}, this.value)" style="font-size:11px;padding:4px 6px">
        ${['low','medium','high','lossless'].map(q =>
          `<option value="${q}" ${q === item.quality ? 'selected' : ''}>${q.charAt(0).toUpperCase()+q.slice(1)}</option>`
        ).join('')}
       </select>`;

  const thumbHTML = item.thumb
    ? `<img src="${item.thumb}" alt="preview">`
    : `<span>${isImg ? '🖼️' : '🎬'}</span>`;

  div.innerHTML = `
    <div class="queue-item-top">
      <div class="file-thumb">${thumbHTML}</div>
      <div class="file-info">
        <div class="file-name" title="${item.name}">${item.name}</div>
        <div class="file-meta">${formatBytes(item.size)} · ${item.ext.toUpperCase()}</div>
      </div>
      <div class="file-controls">
        <span class="arrow">→</span>
        <select class="fmt-sel" onchange="updateItemFormat(${item.id}, this.value)">${fmtOptions}</select>
        ${qualityControl}
        <span class="status-badge s-${item.status}" id="badge-${item.id}">
          ${statusLabel(item.status)}
        </span>
      </div>
      <div class="item-btns">
        <button class="btn-sm" title="Convert" onclick="convertSingle(${item.id})" id="btn-conv-${item.id}">▶</button>
        <button class="btn-sm dl" title="Download" onclick="downloadItem(${item.id})" id="btn-dl-${item.id}" ${item.status !== 'done' ? 'disabled' : ''}>⬇</button>
        <button class="btn-sm rm" title="Remove" onclick="removeItem(${item.id})">✕</button>
      </div>
    </div>
    <div class="progress-row" id="prog-row-${item.id}" style="${item.status === 'pending' ? 'display:none' : ''}">
      <div class="progress-track">
        <div class="progress-fill ${item.status === 'converting' && item.type === 'image' ? 'indeterminate' : ''}"
          id="prog-${item.id}" style="width:${item.progress}%"></div>
      </div>
      <div class="progress-meta" id="prog-meta-${item.id}">
        ${item.status === 'converting' ? (item.progress + '% ' + formatETA(item.eta)) : ''}
        ${item.status === 'done' ? '✓ Done' : ''}
        ${item.status === 'error' ? '✕ Failed' : ''}
      </div>
    </div>
    ${item.error ? `<div class="error-msg">⚠ ${item.error}</div>` : ''}
  `;
  return div;
}

function statusLabel(s) {
  const map = { pending:'Pending', converting:'Converting…', done:'Done ✓', error:'Error', skipped:'Skipped' };
  return map[s] || s;
}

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
  queue.splice(idx, 1);
  document.getElementById(`item-${id}`)?.remove();
  updateControls();
}

function renderItemProgress(item) {
  const bar  = document.getElementById(`prog-${item.id}`);
  const meta = document.getElementById(`prog-meta-${item.id}`);
  const row  = document.getElementById(`prog-row-${item.id}`);
  if (row) row.style.display = '';
  if (bar) bar.style.width = item.progress + '%';
  if (meta) meta.textContent = item.status === 'converting'
    ? `${item.progress}% ${formatETA(item.eta)}`
    : item.status === 'done' ? '✓ Done'
    : item.status === 'error' ? '✕ Failed' : '';
}

function updateItemStatus(item) {
  const el = document.getElementById(`item-${item.id}`);
  if (el) {
    el.className = `queue-item ${item.status}`;
    const badge = document.getElementById(`badge-${item.id}`);
    if (badge) { badge.className = `status-badge s-${item.status}`; badge.textContent = statusLabel(item.status); }
    const btnDl = document.getElementById(`btn-dl-${item.id}`);
    if (btnDl) btnDl.disabled = item.status !== 'done';

    // Show/remove error
    const existing = el.querySelector('.error-msg');
    if (existing) existing.remove();
    if (item.error) {
      const err = document.createElement('div');
      err.className = 'error-msg';
      err.textContent = `⚠ ${item.error}`;
      el.appendChild(err);
    }
  }
  renderItemProgress(item);
}

function updateControls() {
  const ctrl = document.getElementById('queue-controls');
  const count = document.getElementById('q-count');
  const label = document.getElementById('q-label');
  const btnDlAll = document.getElementById('btn-download-all');
  const btnConv = document.getElementById('btn-convert-all');

  if (queue.length === 0) {
    ctrl.classList.remove('visible');
    return;
  }
  ctrl.classList.add('visible');
  count.textContent = queue.length;
  const done = queue.filter(i => i.status === 'done').length;
  const pending = queue.filter(i => i.status === 'pending').length;
  label.textContent = `files · ${done} converted · ${pending} pending`;
  btnDlAll.disabled = done === 0;
  btnConv.disabled  = converting || pending === 0;
}

// ===== CONVERSION =====
async function convertSingle(id) {
  const item = queue.find(i => i.id === id);
  if (!item || item.status === 'converting' || item.status === 'done') return;
  if (!checkFreeLimit()) return;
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
  if (available <= 0) { openProModal(); converting = false; return; }

  const toConvert = pending.slice(0, available);
  if (toConvert.length < pending.length) {
    showToast(`Free limit: converting ${toConvert.length} of ${pending.length} files. Upgrade for the rest.`, 'info');
  }

  const images = toConvert.filter(i => i.type === 'image');
  const videos = toConvert.filter(i => i.type === 'video');

  // Images: parallel
  const maxP = getMaxParallel();
  await runParallel(images, maxP, async (item) => {
    await runConversion(item);
    incUsage(1);
    updateControls();
  });

  // Videos: sequential (FFmpeg is single-instance)
  if (videos.length > 0) {
    const ok = await loadFFmpeg();
    if (!ok) { showToast('Video engine failed to load.', 'error'); }
    else {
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
  showToast(`${doneCount} file${doneCount !== 1 ? 's' : ''} converted successfully!`, 'success');
}

function getMaxParallel() {
  const s = settings.parallel;
  if (s === 'auto') return Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 2));
  return parseInt(s) || 2;
}

async function runParallel(items, maxP, fn) {
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  }
  const workers = [];
  for (let w = 0; w < Math.min(maxP, items.length); w++) workers.push(worker());
  await Promise.all(workers);
}

async function runConversion(item) {
  item.status = 'converting';
  item.progress = 0;
  item.error = null;
  item.startTime = Date.now();
  updateItemStatus(item);

  try {
    if (item.type === 'image') {
      item.outputBlob = await convertImage(item);
    } else {
      if (!ffmpegLoaded) await loadFFmpeg();
      item.outputBlob = await convertVideo(item);
    }
    item.status = 'done';
    item.progress = 100;
  } catch(e) {
    item.status = 'error';
    item.error = e.message || 'Conversion failed';
    console.error('Conversion error:', e);
  }
  updateItemStatus(item);
}

// ===== IMAGE CONVERSION =====
async function convertImage(item) {
  const ext = getExt(item.name);
  const mimeMap = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
  const targetMime = mimeMap[item.outputFormat] || 'image/jpeg';
  const quality = (item.quality || settings.imgQuality) / 100;

  let sourceBlob = item.file;

  // HEIC/HEIF needs heic2any
  if (['heic','heif'].includes(ext)) {
    if (typeof heic2any === 'undefined') throw new Error('heic2any not loaded');
    const result = await heic2any({ blob: item.file, toType: targetMime, quality });
    return Array.isArray(result) ? result[0] : result;
  }

  // Other images: use Canvas
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(sourceBlob);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (targetMime === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0,0,canvas.width,canvas.height); }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob(blob => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas toBlob failed'));
      }, targetMime, quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Image load failed')); };
    img.src = url;
  });
}

// ===== VIDEO CONVERSION =====
async function convertVideo(item) {
  const { fetchFile } = await import('https://unpkg.com/@ffmpeg/util@0.12.1/dist/esm/index.js');
  const inputName  = `input_${item.id}.${item.ext}`;
  const outputName = `output_${item.id}.${item.outputFormat}`;

  const qualArgs = VIDEO_QUALITY_MAP[item.quality] || VIDEO_QUALITY_MAP.high;

  await ffmpeg.writeFile(inputName, await fetchFile(item.file));

  // Show a timing warning for large files
  if (item.size > 50 * 1024 * 1024) {
    showToast(`⏳ Large file (${formatBytes(item.size)}) — this may take several minutes.`, 'info');
  }

  const args = [
    '-i', inputName,
    ...qualArgs,
    '-movflags', '+faststart',
    outputName
  ];

  await ffmpeg.exec(args);

  const data = await ffmpeg.readFile(outputName);
  const mimeMap = { mp4:'video/mp4', webm:'video/webm', avi:'video/x-msvideo' };
  const blob = new Blob([data.buffer], { type: mimeMap[item.outputFormat] || 'video/mp4' });

  // Cleanup
  await ffmpeg.deleteFile(inputName).catch(()=>{});
  await ffmpeg.deleteFile(outputName).catch(()=>{});

  return blob;
}

// ===== DOWNLOAD =====
function downloadItem(id) {
  const item = queue.find(i => i.id === id);
  if (!item || !item.outputBlob) return;
  const base = item.name.replace(/\.[^.]+$/, '') + settings.suffix;
  const filename = `${base}.${item.outputFormat}`;
  triggerDownload(item.outputBlob, filename);
}

async function downloadAll() {
  const done = queue.filter(i => i.status === 'done' && i.outputBlob);
  if (done.length === 0) return;
  if (done.length === 1) { downloadItem(done[0].id); return; }

  showToast('Building ZIP…', 'info');
  const zip = new JSZip();
  done.forEach(item => {
    const base = item.name.replace(/\.[^.]+$/, '') + settings.suffix;
    zip.file(`${base}.${item.outputFormat}`, item.outputBlob);
  });
  const blob = await zip.generateAsync({ type:'blob', compression:'STORE' });
  const date = new Date().toISOString().slice(0,10);
  triggerDownload(blob, `CoreConvert_${date}.zip`);
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ===== THEME =====
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  document.getElementById('theme-toggle').textContent = theme === 'dark' ? '☀️' : '🌙';
  const tog = document.getElementById('s-dark-toggle');
  if (tog) tog.classList.toggle('on', theme === 'dark');
  localStorage.setItem(SK.theme, theme);
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'dark';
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
  document.getElementById('s-img-format').value   = settings.imgFormat;
  document.getElementById('s-img-quality').value  = settings.imgQuality;
  document.getElementById('s-img-quality-val').textContent = settings.imgQuality;
  document.getElementById('s-vid-format').value   = settings.vidFormat;
  document.getElementById('s-vid-quality').value  = settings.vidQuality;
  document.getElementById('s-parallel').value     = settings.parallel;
  document.getElementById('s-suffix').value       = settings.suffix;
  const tog = document.getElementById('s-dark-toggle');
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  tog.classList.toggle('on', isDark);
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

// ===== TOAST =====
function showToast(msg, type = 'info') {
  const container = document.getElementById('toast-container');
  const t = document.createElement('div');
  t.className = `toast ${type}`;
  const icons = { success:'✅', error:'❌', info:'💡' };
  t.innerHTML = `<span>${icons[type]||''}</span><span>${msg}</span>`;
  container.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity 0.3s'; setTimeout(() => t.remove(), 300); }, 4000);
}

// ===== DRAG & DROP =====
function initDragDrop() {
  const zone = document.getElementById('drop-zone');

  ['dragenter','dragover'].forEach(ev => {
    zone.addEventListener(ev, e => { e.preventDefault(); zone.classList.add('drag-over'); });
    document.addEventListener(ev, e => e.preventDefault());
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
        if (item.kind === 'file') {
          const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
          if (entry && entry.isDirectory) {
            await traverseDirectory(entry, files);
          } else {
            const f = item.getAsFile();
            if (f) files.push(f);
          }
        }
      }
    } else {
      files.push(...Array.from(e.dataTransfer.files));
    }
    addFiles(files);
  });
}

async function traverseDirectory(entry, files) {
  if (entry.isFile) {
    const f = await new Promise(r => entry.file(r));
    files.push(f);
  } else if (entry.isDirectory) {
    const reader = entry.createReader();
    const entries = await new Promise(r => reader.readEntries(r));
    for (const e of entries) await traverseDirectory(e, files);
  }
}

// ===== INIT =====
function init() {
  loadSettings();

  // Theme
  const savedTheme = localStorage.getItem(SK.theme) || settings.theme || 'dark';
  applyTheme(savedTheme);

  updateUsageUI();
  initDragDrop();

  // File picker
  document.getElementById('pick-files').addEventListener('click', () => document.getElementById('file-input').click());
  document.getElementById('pick-folder').addEventListener('click', () => document.getElementById('folder-input').click());
  document.getElementById('file-input').addEventListener('change', e => addFiles(e.target.files));
  document.getElementById('folder-input').addEventListener('change', e => addFiles(e.target.files));

  // Controls
  document.getElementById('btn-convert-all').addEventListener('click', convertAll);
  document.getElementById('btn-download-all').addEventListener('click', downloadAll);
  document.getElementById('btn-clear').addEventListener('click', () => {
    queue.forEach(i => { if (i.thumb && i.thumb.startsWith('blob:')) URL.revokeObjectURL(i.thumb); });
    queue = [];
    document.getElementById('queue').innerHTML = '';
    updateControls();
  });

  // Header buttons
  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('settings-btn').addEventListener('click', openSettings);

  // Settings quality slider live update
  document.getElementById('s-img-quality').addEventListener('input', function() {
    document.getElementById('s-img-quality-val').textContent = this.value;
  });

  // Settings dark toggle
  document.getElementById('s-dark-toggle').addEventListener('click', function() {
    this.classList.toggle('on');
    const isDark = this.classList.contains('on');
    applyTheme(isDark ? 'dark' : 'light');
    settings.theme = isDark ? 'dark' : 'light';
  });

  // Close modals on overlay click
  document.getElementById('settings-modal').addEventListener('click', e => {
    if (e.target === document.getElementById('settings-modal')) closeSettings();
  });
  document.getElementById('pro-modal').addEventListener('click', e => {
    if (e.target === document.getElementById('pro-modal')) closeProModal();
  });

  // Preload FFmpeg in background after 3s (for video readiness)
  setTimeout(() => {
    const hasVideo = queue.some(i => i.type === 'video');
    if (!ffmpegLoaded && !hasVideo) loadFFmpeg().catch(()=>{});
  }, 3000);
}

document.addEventListener('DOMContentLoaded', init);