// ============== Storage helpers ==============
const DEFAULTS = {
  theme: 'light',
  includeName: true,
  includeDesc: true,
  includeStats: true,
  minViews: '',
  maxViews: '',
  ageFilter: '',
  durationFilter: '',
  titleFilter: '',
  includeVideos: true,
  includeShorts: true,
  settingScrollAll: true,
  settingRehydrate: true,
  settingMaxItems: '',
  settingFormat: 'csv',
};

async function loadSettings() {
  return new Promise(resolve => {
    chrome.storage.local.get(DEFAULTS, items => resolve(items));
  });
}
async function saveSetting(key, value) {
  return new Promise(resolve => chrome.storage.local.set({ [key]: value }, resolve));
}

// ============== Theme ==============
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
}

// ============== Tabs ==============
function setupTabs() {
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.panel');
  tabs.forEach(t => t.addEventListener('click', () => {
    tabs.forEach(x => x.classList.remove('active'));
    panels.forEach(p => p.classList.remove('active'));
    t.classList.add('active');
    document.querySelector(`[data-panel="${t.dataset.tab}"]`).classList.add('active');
  }));
}

// ============== Bind controls to storage ==============
const TEXT_OR_NUM = ['minViews', 'maxViews', 'titleFilter', 'settingMaxItems'];
const SELECTS    = ['ageFilter', 'durationFilter', 'settingFormat'];
const CHECKBOXES = ['includeName', 'includeDesc', 'includeStats',
                    'includeVideos', 'includeShorts',
                    'settingScrollAll', 'settingRehydrate'];

function applySettingsToUI(s) {
  CHECKBOXES.forEach(k => { const el = document.getElementById(k); if (el) el.checked = !!s[k]; });
  TEXT_OR_NUM.forEach(k => { const el = document.getElementById(k); if (el) el.value = s[k] ?? ''; });
  SELECTS.forEach(k => { const el = document.getElementById(k); if (el) el.value = s[k] ?? ''; });
  applyTheme(s.theme || 'light');
}

function bindAutoSave() {
  CHECKBOXES.forEach(k => {
    const el = document.getElementById(k);
    if (el) el.addEventListener('change', () => saveSetting(k, el.checked));
  });
  [...TEXT_OR_NUM, ...SELECTS].forEach(k => {
    const el = document.getElementById(k);
    if (el) el.addEventListener('change', () => saveSetting(k, el.value));
  });
}

// ============== Page detection ==============
function detectPageType(url) {
  if (!url || !url.includes('youtube.com')) return { type: null, label: 'Not on YouTube' };
  if (url.includes('/videos'))  return { type: 'videos',  label: 'Channel Videos detected' };
  if (url.includes('/shorts'))  return { type: 'shorts',  label: 'Channel Shorts detected' };
  if (url.includes('/streams')) return { type: 'streams', label: 'Channel Live streams detected' };
  if (url.includes('/playlist')) return { type: 'playlist', label: 'Playlist detected' };
  if (url.includes('/results')) return { type: 'search',   label: 'Search results detected' };
  if (/youtube\.com\/(@[^/]+|channel\/|c\/|user\/)/.test(url)) return { type: 'channel-home', label: 'Channel home — switch to Videos tab' };
  return { type: null, label: 'Unsupported page' };
}

async function updatePageDetect() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const detect = detectPageType(tab?.url || '');
  const pd = document.getElementById('pageDetect');
  const lbl = document.getElementById('pdLabel');
  lbl.textContent = detect.label;
  pd.classList.remove('ok', 'bad');
  if (detect.type && detect.type !== 'channel-home') pd.classList.add('ok');
  else pd.classList.add('bad');
  return { tab, detect };
}

// ============== Scrape orchestration ==============
let activePort = null;
let scrapeInProgress = false;

function setStatus(msg, kind = '') {
  const s = document.getElementById('status');
  s.textContent = msg;
  s.className = 'status' + (kind ? ' ' + kind : '');
}

function setProgress(percent, text) {
  document.getElementById('progress').hidden = false;
  document.getElementById('progressFill').style.width = `${percent}%`;
  document.getElementById('progressText').textContent = text;
}
function hideProgress() {
  document.getElementById('progress').hidden = true;
}

function finishScrape() {
  scrapeInProgress = false;
  activePort = null;
  document.getElementById('exportBtn').disabled = false;
  document.getElementById('cancelBtn').hidden = true;
}

async function startScrape() {
  if (scrapeInProgress) return;

  const { tab, detect } = await updatePageDetect();
  if (!detect.type || detect.type === 'channel-home') {
    setStatus('Navigate to a supported page first.', 'error');
    return;
  }

  const settings = await loadSettings();
  const options = {
    pageType: detect.type,
    includeName: settings.includeName,
    includeDesc: settings.includeDesc,
    includeStats: settings.includeStats,
    filters: {
      minViews: settings.minViews ? parseInt(settings.minViews, 10) : null,
      maxViews: settings.maxViews ? parseInt(settings.maxViews, 10) : null,
      age: settings.ageFilter || null,
      duration: settings.durationFilter || null,
      title: settings.titleFilter || '',
      includeVideos: settings.includeVideos,
      includeShorts: settings.includeShorts,
    },
    scrollAll: settings.settingScrollAll,
    rehydrate: settings.settingRehydrate,
    maxItems: settings.settingMaxItems ? parseInt(settings.settingMaxItems, 10) : null,
    defaultFormat: settings.settingFormat || 'csv',
  };

  scrapeInProgress = true;
  document.getElementById('exportBtn').disabled = true;
  document.getElementById('cancelBtn').hidden = false;
  setStatus('');
  setProgress(2, 'Connecting to page…');

  let port;
  try {
    port = chrome.tabs.connect(tab.id, { name: 'yt-exporter-scrape' });
  } catch (e) {
    hideProgress();
    setStatus('Could not connect. Refresh the YouTube tab and try again.', 'error');
    finishScrape();
    return;
  }
  activePort = port;

  let gotResult = false;

  port.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'progress') {
      setProgress(msg.percent ?? 0, msg.text || '');
      return;
    }
    if (msg.type === 'result') {
      gotResult = true;

      if (msg.error) {
        hideProgress();
        setStatus(msg.error, 'error');
        try { port.disconnect(); } catch (e) {}
        finishScrape();
        return;
      }
      if (msg.cancelled) {
        hideProgress();
        setStatus('Cancelled.', '');
        try { port.disconnect(); } catch (e) {}
        finishScrape();
        return;
      }

      setProgress(100, 'Complete');
      setStatus(`Found ${msg.data.videos.length} items. Opening preview…`, 'success');

      chrome.storage.local.set({ __previewData: msg.data, __previewOptions: options }, () => {
        chrome.tabs.create({ url: chrome.runtime.getURL('preview.html') });
        try { port.disconnect(); } catch (e) {}
        finishScrape();
      });
    }
  });

  port.onDisconnect.addListener(() => {
    if (gotResult) return;
    hideProgress();
    const err = chrome.runtime.lastError;
    setStatus(err ? `Connection lost: ${err.message}` : 'Connection lost. Refresh the page and try again.', 'error');
    finishScrape();
  });

  try {
    port.postMessage({ action: 'scrapeData', options });
  } catch (e) {
    hideProgress();
    setStatus('Failed to start scrape. Refresh the page.', 'error');
    finishScrape();
  }
}

function cancelScrape() {
  if (!scrapeInProgress || !activePort) return;
  try { activePort.postMessage({ action: 'cancelScrape' }); } catch (e) {}
}

// ============== Init ==============
document.addEventListener('DOMContentLoaded', async () => {
  setupTabs();

  const settings = await loadSettings();
  applySettingsToUI(settings);
  bindAutoSave();
  await updatePageDetect();

  document.getElementById('themeToggle').addEventListener('click', async () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    const next = cur === 'light' ? 'dark' : 'light';
    applyTheme(next);
    await saveSetting('theme', next);
  });

  document.getElementById('exportBtn').addEventListener('click', startScrape);
  document.getElementById('cancelBtn').addEventListener('click', cancelScrape);

  document.getElementById('resetFilters').addEventListener('click', async () => {
    const resetFields = {
      minViews: '', maxViews: '', ageFilter: '', durationFilter: '',
      titleFilter: '', includeVideos: true, includeShorts: true
    };
    for (const [k, v] of Object.entries(resetFields)) await saveSetting(k, v);
    applySettingsToUI({ ...settings, ...resetFields });
  });
});
