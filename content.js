// ============================================================================
// YT Data Exporter — content script
// Selectors are extracted into SELECTORS for easy maintenance when YouTube
// changes its DOM. To update a single selector, edit only the SELECTORS block.
// ============================================================================

const SELECTORS = {
  // Top-level video containers across all page types
  videoContainers: [
    'ytm-shorts-lockup-view-model',
    'ytd-rich-item-renderer',
    'ytd-grid-video-renderer',
    'ytd-reel-item-renderer',
    'ytd-video-renderer',
    'ytd-playlist-video-renderer',
    'ytd-compact-video-renderer',
  ].join(', '),

  // Channel/page header info
  channelName: [
    'ytd-channel-name yt-formatted-string',
    '#channel-name yt-formatted-string',
    '#inner-header-container #channel-name',
    'h1.ytd-channel-name',
    '#page-header h1',
    'yt-dynamic-sizing-formatted-string',
  ],
  channelDescription: [
    'meta[name="description"]',
    '#description-container',
    '#description yt-attributed-string',
  ],
  playlistTitle: [
    'ytd-playlist-header-renderer h1',
    '#page-header h1 yt-dynamic-text-view-model',
    'yt-page-header-view-model h1',
  ],

  // Per-card extraction (Strategy B – standard videos)
  videoLink: [
    'a#video-title-link',
    'a#thumbnail',
    'ytd-thumbnail a',
    'a[href*="watch?v="]',
  ],
  videoTitle: [
    '#video-title',
    'yt-formatted-string#video-title',
    'a#video-title-link',
    '[id*="video-title"]',
    'h3 a',
  ],
  ariaLabelHost: [
    'a#thumbnail[aria-label]',
    'a#video-title-link[aria-label]',
    '[aria-label*="view"]',
    '[aria-label*="ago"]',
  ],
  newMetadataRow: '.ytContentMetadataViewModelMetadataText',
  legacyMetadata: [
    '#metadata-line span',
    '.inline-metadata-item',
    '[class*="metadata-line"] span',
    'ytd-video-meta-block span',
  ],
  durationOverlay: [
    '.ytBadgeShapeText',
    'ytd-thumbnail-overlay-time-status-renderer span#text',
    'ytd-thumbnail-overlay-time-status-renderer span',
    '[class*="time-status"] span',
  ],

  // Shorts cards
  shortsTitle: [
    '[class*="title"] span[role="text"]',
    '[class*="Title"] span',
    'span[role="text"]',
  ],
  shortsLink: ['a[href*="/shorts/"]', 'a'],
  shortsViews: [
    '[class*="Subhead"] span[role="text"]',
    '[class*="subhead"] span',
    '[class*="metadata"] span',
  ],
};

// ============================================================================
// Cancel flag + active port — popup connects via chrome.tabs.connect so we can
// stream progress back over a long-lived channel (more reliable than the
// fire-and-forget chrome.runtime.sendMessage broadcast).
// ============================================================================
let cancelRequested = false;
let activePort = null;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'yt-exporter-scrape') return;
  activePort = port;

  port.onMessage.addListener(async (request) => {
    if (request.action === 'cancelScrape') {
      cancelRequested = true;
      return;
    }
    if (request.action === 'scrapeData') {
      cancelRequested = false;
      try {
        const result = await scrapeData(request.options);
        safePostMessage(port, { type: 'result', ...result });
      } catch (err) {
        safePostMessage(port, { type: 'result', error: err.message || String(err) });
      }
    }
  });

  port.onDisconnect.addListener(() => {
    if (activePort === port) activePort = null;
    cancelRequested = true; // popup closed mid-scrape — abort
  });
});

function safePostMessage(port, msg) {
  try { port.postMessage(msg); } catch (e) { /* port closed */ }
}

// ============================================================================
// Main entry
// ============================================================================
async function scrapeData(options) {
  reportProgress(3, 'Reading page…');
  await sleep(150);

  const initialCount = document.querySelectorAll(SELECTORS.videoContainers).length;
  reportProgress(5, `Found ${initialCount} items on screen — starting scroll`);

  if (options.scrollAll) {
    const ok = await autoScroll(options);
    if (!ok || cancelRequested) return { cancelled: true };
  }

  const loadedCount = document.querySelectorAll(SELECTORS.videoContainers).length;

  if (options.rehydrate) {
    reportProgress(70, `Hydrating metadata for ${loadedCount} items…`);
    await reScrollForMetadata();
    if (cancelRequested) return { cancelled: true };
  }

  reportProgress(85, `Extracting data from ${loadedCount} cards…`);
  await sleep(800);

  const meta = extractPageMeta(options.pageType);
  const elements = document.querySelectorAll(SELECTORS.videoContainers);
  if (elements.length === 0) {
    return { error: 'No videos found. Refresh the page and ensure it has loaded.' };
  }

  let videos = [];
  let seenUrls = new Set();
  let failedElements = [];

  elements.forEach((el) => {
    const item = extractVideo(el);
    if (item && item.url && !seenUrls.has(item.url)) {
      if (item.title === 'N/A' || (item.viewsText === '0 views' && item.timeUploaded === 'N/A')) {
        // Mark for retry later
        failedElements.push(el);
      } else {
        seenUrls.add(item.url);
        videos.push(item);
      }
    }
  });

  reportProgress(90, `Parsed ${videos.length} items — ${failedElements.length} need retry`);

  // Retry pass: scroll failed elements into view and re-extract
  if (failedElements.length > 0 && !cancelRequested) {
    for (let i = 0; i < failedElements.length; i++) {
      if (cancelRequested) break;
      const el = failedElements[i];
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      await sleep(150);
      const item = extractVideo(el);
      if (item && item.url && !seenUrls.has(item.url)) {
        seenUrls.add(item.url);
        videos.push(item);
      }
      if (i % 5 === 0) {
        reportProgress(90 + ((i / failedElements.length) * 6), `Retrying ${i + 1}/${failedElements.length}…`);
      }
    }
    window.scrollTo(0, 0);
  }

  // Apply filters
  reportProgress(97, 'Applying filters…');
  videos = applyFilters(videos, options.filters || {});

  // Apply max-items cap
  if (options.maxItems && options.maxItems > 0) {
    videos = videos.slice(0, options.maxItems);
  }

  // Compute statistics
  reportProgress(99, 'Computing stats…');
  const stats = computeStats(videos);

  reportProgress(100, `Done — ${videos.length} items ready`);

  return {
    data: {
      pageType: options.pageType,
      meta,
      videos,
      stats,
    },
  };
}

// ============================================================================
// Page metadata
// ============================================================================
function extractPageMeta(pageType) {
  const channelName = cleanChannelName(getFirstText(SELECTORS.channelName) || titleFallback());
  const description = getDescription();

  let pageTitle = '';
  if (pageType === 'playlist') pageTitle = getFirstText(SELECTORS.playlistTitle) || '';
  else if (pageType === 'search') {
    const u = new URL(location.href);
    pageTitle = `Search: ${u.searchParams.get('search_query') || ''}`;
  }

  return {
    channelName,
    description,
    pageTitle,
    pageUrl: location.href,
    scrapedAt: new Date().toISOString(),
  };
}

function getFirstText(selectors) {
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el && el.innerText && el.innerText.trim()) return el.innerText.trim();
  }
  return null;
}

function titleFallback() {
  if (document.title.includes(' - YouTube')) return document.title.split(' - YouTube')[0];
  return 'YouTube';
}

function cleanChannelName(name) {
  return (name || '').replace(/^\(\d+\)\s*/, '').trim();
}

function getDescription() {
  const meta = document.querySelector('meta[name="description"]');
  if (meta && meta.content) return meta.content;
  for (const sel of ['#description-container', '#description yt-attributed-string']) {
    const el = document.querySelector(sel);
    if (el) return (el.innerText || el.textContent || '').trim();
  }
  return '';
}

// ============================================================================
// Per-video extraction
// ============================================================================
function extractVideo(el) {
  const isShorts = el.tagName.toLowerCase() === 'ytm-shorts-lockup-view-model'
                || el.tagName.toLowerCase() === 'ytd-reel-item-renderer';

  let title = 'N/A';
  let url = 'N/A';
  let viewsText = '0 views';
  let timeUploaded = 'N/A';
  let duration = 'N/A';

  try {
    if (isShorts) {
      const titleEl = querySelectorList(el, SELECTORS.shortsTitle);
      if (titleEl) title = titleEl.innerText.trim();
      const linkEl = querySelectorList(el, SELECTORS.shortsLink);
      if (linkEl) url = linkEl.href;
      const viewsEl = querySelectorList(el, SELECTORS.shortsViews);
      if (viewsEl) viewsText = viewsEl.innerText.trim();
      duration = 'Shorts';
    } else {
      const linkEl = querySelectorList(el, SELECTORS.videoLink);
      if (linkEl) url = linkEl.href;

      const titleEl = querySelectorList(el, SELECTORS.videoTitle);
      if (titleEl) title = (titleEl.title || titleEl.innerText || '').trim();

      // Aria-label parsing — most reliable source
      const ariaEl = querySelectorList(el, SELECTORS.ariaLabelHost);
      const ariaLabel = ariaEl ? (ariaEl.getAttribute('aria-label') || '') : '';

      if (ariaLabel) {
        const viewMatch = ariaLabel.match(/([\d,.]+(?:\s*(?:million|billion|thousand))?)\s+views?/i);
        if (viewMatch) viewsText = viewMatch[0].trim();

        const timeMatch = ariaLabel.match(/\d+\s+(?:second|minute|hour|day|week|month|year)s?\s+ago/i);
        if (timeMatch) timeUploaded = timeMatch[0].trim();

        const durMatch = ariaLabel.match(/(?:(\d+)\s+hours?\s+)?(\d+)\s+minutes?(?:\s+(\d+)\s+seconds?)?\s*$/i);
        if (durMatch) {
          const h = durMatch[1] ? durMatch[1] + 'h ' : '';
          const m = durMatch[2] ? durMatch[2] + 'm' : '';
          const s = durMatch[3] ? ' ' + durMatch[3] + 's' : '';
          duration = (h + m + s).trim();
        }
      }

      // Fallback 1: new metadata row
      if (viewsText === '0 views' || timeUploaded === 'N/A') {
        const spans = Array.from(el.querySelectorAll(SELECTORS.newMetadataRow))
          .map(s => s.innerText.trim()).filter(Boolean);
        if (spans.length >= 1 && viewsText === '0 views') viewsText = spans[0];
        if (spans.length >= 2 && timeUploaded === 'N/A')   timeUploaded = spans[1];
      }

      // Fallback 2: legacy metadata
      if (viewsText === '0 views' || timeUploaded === 'N/A') {
        const items = el.querySelectorAll(SELECTORS.legacyMetadata.join(', '));
        const arr = Array.from(items).map(s => s.innerText.trim()).filter(Boolean);
        for (const m of arr) {
          if (/view/i.test(m) && viewsText === '0 views') viewsText = m;
          if (/ago|yesterday|today/i.test(m) && timeUploaded === 'N/A') timeUploaded = m;
        }
      }

      // Duration fallback
      if (duration === 'N/A') {
        const lengthEl = querySelectorList(el, SELECTORS.durationOverlay);
        if (lengthEl) duration = lengthEl.innerText.trim();
      }
    }
  } catch (err) {
    console.error('[YT Exporter] extractVideo error:', err);
  }

  // Normalize URL — strip tracking params
  if (url && url.includes('&')) url = url.split('&')[0];

  if (!title || title === 'N/A' || !url || url === 'N/A') return null;

  return {
    title,
    url,
    viewsText,
    viewsCount: parseViews(viewsText),
    timeUploaded,
    duration,
    durationSeconds: parseDuration(duration),
    isShort: isShorts,
  };
}

function querySelectorList(root, selectors) {
  for (const sel of selectors) {
    const el = root.querySelector(sel);
    if (el) return el;
  }
  return null;
}

// ============================================================================
// Parsing helpers
// ============================================================================
function parseViews(viewString) {
  if (!viewString) return 0;
  let clean = viewString.toLowerCase().replace(/,/g, '').trim();
  const wordMatch = clean.match(/([\d.]+)\s*(thousand|million|billion)\s*views?/);
  if (wordMatch) {
    const n = parseFloat(wordMatch[1]);
    if (wordMatch[2] === 'thousand') return Math.floor(n * 1e3);
    if (wordMatch[2] === 'million')  return Math.floor(n * 1e6);
    if (wordMatch[2] === 'billion')  return Math.floor(n * 1e9);
  }
  clean = clean.replace(/\s*views?/, '').trim();
  if (clean.endsWith('k')) return Math.floor(parseFloat(clean) * 1e3);
  if (clean.endsWith('m')) return Math.floor(parseFloat(clean) * 1e6);
  if (clean.endsWith('b')) return Math.floor(parseFloat(clean) * 1e9);
  const num = parseFloat(clean);
  return isNaN(num) ? 0 : Math.floor(num);
}

// Parse duration string into seconds. Handles:
//   "22:16", "1:22:16", "18m 32s", "1h 2m", "Shorts"
function parseDuration(durStr) {
  if (!durStr || durStr === 'N/A') return 0;
  if (durStr.toLowerCase() === 'shorts') return 30; // approx
  // HH:MM:SS or MM:SS
  if (/^\d+:\d{1,2}(:\d{1,2})?$/.test(durStr)) {
    const parts = durStr.split(':').map(Number);
    if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
    if (parts.length === 2) return parts[0] * 60 + parts[1];
  }
  // Word format: "1h 2m 30s" / "18m 32s"
  let total = 0;
  const h = durStr.match(/(\d+)\s*h/i);
  const m = durStr.match(/(\d+)\s*m(?!s)/i); // m but not "ms"
  const s = durStr.match(/(\d+)\s*s/i);
  if (h) total += parseInt(h[1], 10) * 3600;
  if (m) total += parseInt(m[1], 10) * 60;
  if (s) total += parseInt(s[1], 10);
  return total;
}

// Convert "3 weeks ago" / "5 days ago" into days, for filtering.
function timeAgoDays(timeStr) {
  if (!timeStr || timeStr === 'N/A') return Infinity;
  const m = timeStr.toLowerCase().match(/(\d+)\s+(second|minute|hour|day|week|month|year)/);
  if (!m) return Infinity;
  const n = parseInt(m[1], 10);
  const unit = m[2];
  if (unit === 'second') return n / 86400;
  if (unit === 'minute') return n / 1440;
  if (unit === 'hour')   return n / 24;
  if (unit === 'day')    return n;
  if (unit === 'week')   return n * 7;
  if (unit === 'month')  return n * 30;
  if (unit === 'year')   return n * 365;
  return Infinity;
}

// ============================================================================
// Filters
// ============================================================================
function applyFilters(videos, f) {
  return videos.filter(v => {
    if (!f.includeVideos && !v.isShort) return false;
    if (!f.includeShorts && v.isShort) return false;

    if (f.minViews !== null && f.minViews !== undefined && v.viewsCount < f.minViews) return false;
    if (f.maxViews !== null && f.maxViews !== undefined && f.maxViews > 0 && v.viewsCount > f.maxViews) return false;

    if (f.title && f.title.trim()) {
      if (!v.title.toLowerCase().includes(f.title.toLowerCase())) return false;
    }

    if (f.age) {
      const days = timeAgoDays(v.timeUploaded);
      if (f.age === 'day' && days > 1) return false;
      if (f.age === 'week' && days > 7) return false;
      if (f.age === 'month' && days > 30) return false;
      if (f.age === 'year' && days > 365) return false;
    }

    if (f.duration) {
      const sec = v.durationSeconds || 0;
      if (f.duration === 'short'  && sec >= 240) return false;
      if (f.duration === 'medium' && (sec < 240 || sec > 1200)) return false;
      if (f.duration === 'long'   && sec <= 1200) return false;
    }

    return true;
  });
}

// ============================================================================
// Statistics
// ============================================================================
function computeStats(videos) {
  if (videos.length === 0) {
    return { count: 0, totalViews: 0, avgViews: 0, medianViews: 0, totalDurationSeconds: 0 };
  }
  const sortedViews = [...videos].map(v => v.viewsCount).sort((a, b) => a - b);
  const totalViews = sortedViews.reduce((s, n) => s + n, 0);
  const totalDur   = videos.reduce((s, v) => s + (v.durationSeconds || 0), 0);
  const median = sortedViews.length % 2 === 0
    ? (sortedViews[sortedViews.length / 2 - 1] + sortedViews[sortedViews.length / 2]) / 2
    : sortedViews[Math.floor(sortedViews.length / 2)];

  const top10 = [...videos].sort((a, b) => b.viewsCount - a.viewsCount).slice(0, 10)
    .map(v => ({ title: v.title, views: v.viewsCount, url: v.url }));

  return {
    count: videos.length,
    totalViews,
    avgViews: Math.floor(totalViews / videos.length),
    medianViews: Math.floor(median),
    minViews: sortedViews[0],
    maxViews: sortedViews[sortedViews.length - 1],
    totalDurationSeconds: totalDur,
    shortsCount: videos.filter(v => v.isShort).length,
    videosCount: videos.filter(v => !v.isShort).length,
    top10,
  };
}

// ============================================================================
// Progress reporting — streams over the active port so the popup updates live
// ============================================================================
function reportProgress(percent, text) {
  if (!activePort) return;
  try {
    activePort.postMessage({ type: 'progress', percent: Math.round(percent), text });
  } catch (e) { /* port closed */ }
}

// ============================================================================
// Scrolling
// ============================================================================
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function autoScroll(options) {
  let lastCount = 0;
  let retries = 0;
  const maxRetries = 10;
  const maxItems = options.maxItems || Infinity;

  while (retries < maxRetries) {
    if (cancelRequested) return false;

    window.scrollTo(0, document.documentElement.scrollHeight);
    await sleep(300);
    window.scrollBy(0, -150);
    await sleep(1200);

    const count = document.querySelectorAll(SELECTORS.videoContainers).length;
    if (count > lastCount) {
      lastCount = count;
      retries = 0;
      const pct = Math.min(60, 5 + (count / Math.max(20, count + 20)) * 55);
      reportProgress(pct, `Scrolling — ${count} items loaded`);
      if (count >= maxItems) {
        return true; // reached cap
      }
    } else {
      retries++;
      reportProgress(Math.min(65, 5 + (lastCount / Math.max(20, lastCount + 20)) * 55),
        `Waiting for more items (${retries}/${maxRetries})…`);
    }
  }
  reportProgress(68, `Scroll complete — ${lastCount} items`);
  return true;
}

async function reScrollForMetadata() {
  const totalHeight = document.documentElement.scrollHeight;
  const step = Math.floor(window.innerHeight * 0.8);
  const totalSteps = Math.ceil(totalHeight / step) || 1;
  let pos = totalHeight;
  let stepIndex = 0;
  while (pos > 0) {
    if (cancelRequested) return;
    pos = Math.max(0, pos - step);
    window.scrollTo(0, pos);
    stepIndex++;
    const pct = 70 + Math.min(13, (stepIndex / totalSteps) * 13);
    reportProgress(pct, `Hydrating metadata (${stepIndex}/${totalSteps})…`);
    await sleep(350);
  }
  window.scrollTo(0, 0);
  await sleep(700);
}
