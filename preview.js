// =============================================================
// Preview page — render scraped data and handle exports.
// =============================================================

let state = {
  data: null,
  options: null,
  visible: [],
  sortKey: 'viewsCount',
  sortDir: 'desc',
  searchTerm: '',
};

// =============================================================
// Formatting helpers
// =============================================================
function formatNumber(n) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  return n.toLocaleString();
}
function formatCompact(n) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
  return String(n);
}
function formatDuration(seconds) {
  if (!seconds) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}
function formatTotalDuration(seconds) {
  if (!seconds) return '—';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `${d}d ${h % 24}h`;
  }
  return `${h}h ${m}m`;
}
function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])
  );
}

// =============================================================
// Render: meta + stats
// =============================================================
function renderMeta() {
  const m = state.data.meta;
  const pageType = state.data.pageType;
  const pageLabel = ({
    videos: 'Channel Videos',
    shorts: 'Channel Shorts',
    streams: 'Channel Live Streams',
    playlist: 'Playlist',
    search: 'Search Results',
  })[pageType] || pageType;

  const heading = m.pageTitle || m.channelName || 'YouTube Data';
  const sub = [pageLabel, m.channelName && pageLabel !== 'Channel Videos' ? null : null, new Date(m.scrapedAt).toLocaleString()]
    .filter(Boolean).join(' · ');

  document.getElementById('metaCard').innerHTML = `
    <h2>${escapeHtml(heading)}</h2>
    <div class="meta-sub">${escapeHtml(sub)}</div>
    ${m.description ? `<div class="meta-desc">${escapeHtml(m.description)}</div>` : ''}
  `;
}

function renderStats() {
  const s = state.data.stats;
  const cards = [
    { label: 'Total items',     value: formatNumber(s.count),                 sub: `${s.videosCount} videos · ${s.shortsCount} shorts` },
    { label: 'Total views',     value: formatCompact(s.totalViews),           sub: formatNumber(s.totalViews) },
    { label: 'Average views',   value: formatCompact(s.avgViews),             sub: 'per video' },
    { label: 'Median views',    value: formatCompact(s.medianViews),          sub: '50th percentile' },
    { label: 'Highest views',   value: formatCompact(s.maxViews),             sub: 'top performing' },
    { label: 'Total runtime',   value: formatTotalDuration(s.totalDurationSeconds), sub: 'all videos combined' },
  ];
  document.getElementById('statsGrid').innerHTML = cards.map(c => `
    <div class="stat">
      <div class="stat-label">${c.label}</div>
      <div class="stat-value">${c.value}</div>
      <div class="stat-sub">${c.sub}</div>
    </div>
  `).join('');
}

function renderTop10() {
  const top = state.data.stats.top10 || [];
  document.getElementById('topList').innerHTML = top.map(v => `
    <li>
      <a href="${escapeHtml(v.url)}" target="_blank" rel="noopener">${escapeHtml(v.title)}</a>
      <span class="views">${formatCompact(v.views)} views</span>
    </li>
  `).join('') || '<li style="list-style:none;padding-left:0">No data</li>';
}

// =============================================================
// Render: table
// =============================================================
function applySearchAndSort() {
  let rows = state.data.videos;
  if (state.searchTerm) {
    const term = state.searchTerm.toLowerCase();
    rows = rows.filter(v => v.title.toLowerCase().includes(term));
  }
  rows = [...rows];
  rows.sort((a, b) => {
    let av, bv;
    if (state.sortKey === 'index') return 0;
    if (state.sortKey === 'title') { av = a.title.toLowerCase(); bv = b.title.toLowerCase(); }
    else if (state.sortKey === 'timeUploaded') { av = a.timeUploaded; bv = b.timeUploaded; }
    else if (state.sortKey === 'isShort') { av = a.isShort ? 1 : 0; bv = b.isShort ? 1 : 0; }
    else { av = a[state.sortKey] ?? 0; bv = b[state.sortKey] ?? 0; }
    if (av < bv) return state.sortDir === 'asc' ? -1 : 1;
    if (av > bv) return state.sortDir === 'asc' ?  1 : -1;
    return 0;
  });
  state.visible = rows;
}

function renderTable() {
  applySearchAndSort();
  const tbody = document.getElementById('tableBody');

  if (state.visible.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7"><div class="empty-state">No results match your search.</div></td></tr>`;
  } else {
    tbody.innerHTML = state.visible.map((v, i) => `
      <tr>
        <td class="num">${i + 1}</td>
        <td class="title-cell" title="${escapeHtml(v.title)}">${escapeHtml(v.title)}</td>
        <td class="num">${formatNumber(v.viewsCount)}</td>
        <td>${escapeHtml(v.timeUploaded === 'N/A' ? '—' : v.timeUploaded)}</td>
        <td class="num">${v.isShort ? '—' : formatDuration(v.durationSeconds)}</td>
        <td><span class="type-badge ${v.isShort ? 'short' : ''}">${v.isShort ? 'Short' : 'Video'}</span></td>
        <td class="link-cell"><a href="${escapeHtml(v.url)}" target="_blank" rel="noopener">Watch ↗</a></td>
      </tr>
    `).join('');
  }

  document.getElementById('counts').innerHTML = state.searchTerm
    ? `<strong>${state.visible.length}</strong> of <strong>${state.data.videos.length}</strong> shown`
    : `<strong>${state.data.videos.length}</strong> items`;

  // Sort indicators
  document.querySelectorAll('thead th').forEach(th => {
    th.classList.remove('sorted-asc', 'sorted-desc');
    if (th.dataset.sort === state.sortKey) {
      th.classList.add(state.sortDir === 'asc' ? 'sorted-asc' : 'sorted-desc');
    }
  });
}

function setupTableSort() {
  document.querySelectorAll('thead th[data-sort]').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortKey = key;
        state.sortDir = ['title', 'timeUploaded'].includes(key) ? 'asc' : 'desc';
      }
      renderTable();
    });
  });
}

// =============================================================
// Search
// =============================================================
function setupSearch() {
  const input = document.getElementById('searchInput');
  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.searchTerm = input.value.trim();
      renderTable();
    }, 150);
  });
}

// =============================================================
// Exports
// =============================================================
function buildFilenameBase() {
  const m = state.data.meta;
  const safeName = (m.channelName || 'youtube_export').replace(/[^a-z0-9\s]/gi, '').trim() || 'export';
  const date = new Date().toISOString().slice(0, 10);
  return `${safeName}_${state.data.videos.length}_${date}`;
}

function downloadBlob(content, mime, filename) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function exportCSV() {
  const opts = state.options || {};
  const m = state.data.meta;
  const s = state.data.stats;
  let lines = [];

  if (opts.includeName)  lines.push(`Channel Name,"${(m.channelName || '').replace(/"/g, '""')}"`);
  if (opts.includeDesc)  lines.push(`Description,"${(m.description || '').replace(/"/g, '""')}"`);
  if (opts.includeStats) {
    lines.push(`Total Items,${s.count}`);
    lines.push(`Total Views,${s.totalViews}`);
    lines.push(`Average Views,${s.avgViews}`);
    lines.push(`Median Views,${s.medianViews}`);
    lines.push(`Total Runtime (seconds),${s.totalDurationSeconds}`);
  }
  if (lines.length) lines.push('');

  lines.push('#,Video Title,Views,Views (raw),Time Uploaded,Duration,Duration (sec),Type,Video URL');
  state.data.videos.forEach((v, i) => {
    const safeTitle = `"${v.title.replace(/"/g, '""')}"`;
    lines.push([
      i + 1,
      safeTitle,
      `"${v.viewsText}"`,
      v.viewsCount,
      `"${v.timeUploaded}"`,
      `"${v.duration}"`,
      v.durationSeconds || 0,
      v.isShort ? 'Short' : 'Video',
      `"${v.url}"`
    ].join(','));
  });

  downloadBlob(lines.join('\n'), 'text/csv;charset=utf-8;', buildFilenameBase() + '.csv');
}

function exportJSON() {
  const payload = {
    meta: state.data.meta,
    stats: state.data.stats,
    options: state.options,
    videos: state.data.videos,
  };
  downloadBlob(JSON.stringify(payload, null, 2), 'application/json;charset=utf-8;', buildFilenameBase() + '.json');
}

function exportXLSX() {
  if (typeof XLSX === 'undefined') {
    alert('XLSX library failed to load. Try CSV instead.');
    return;
  }

  const m = state.data.meta;
  const s = state.data.stats;
  const wb = XLSX.utils.book_new();

  // Sheet 1: Videos
  const videoRows = state.data.videos.map((v, i) => ({
    '#': i + 1,
    'Title': v.title,
    'Views': v.viewsCount,
    'Views (display)': v.viewsText,
    'Uploaded': v.timeUploaded,
    'Duration': v.duration,
    'Duration (sec)': v.durationSeconds || 0,
    'Type': v.isShort ? 'Short' : 'Video',
    'URL': v.url,
  }));
  const ws1 = XLSX.utils.json_to_sheet(videoRows);
  ws1['!cols'] = [
    { wch: 5 }, { wch: 60 }, { wch: 12 }, { wch: 14 },
    { wch: 14 }, { wch: 12 }, { wch: 14 }, { wch: 8 }, { wch: 50 }
  ];
  XLSX.utils.book_append_sheet(wb, ws1, 'Videos');

  // Sheet 2: Summary
  const summary = [
    ['Channel Name', m.channelName || ''],
    ['Description', m.description || ''],
    ['Page Type', state.data.pageType],
    ['Page URL', m.pageUrl || ''],
    ['Scraped At', m.scrapedAt || ''],
    [],
    ['Total Items', s.count],
    ['Videos', s.videosCount],
    ['Shorts', s.shortsCount],
    ['Total Views', s.totalViews],
    ['Average Views', s.avgViews],
    ['Median Views', s.medianViews],
    ['Highest Views', s.maxViews],
    ['Lowest Views', s.minViews],
    ['Total Runtime (seconds)', s.totalDurationSeconds],
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(summary);
  ws2['!cols'] = [{ wch: 24 }, { wch: 80 }];
  XLSX.utils.book_append_sheet(wb, ws2, 'Summary');

  // Sheet 3: Top 10
  const topRows = (s.top10 || []).map((v, i) => ({
    Rank: i + 1, Title: v.title, Views: v.views, URL: v.url
  }));
  if (topRows.length > 0) {
    const ws3 = XLSX.utils.json_to_sheet(topRows);
    ws3['!cols'] = [{ wch: 6 }, { wch: 60 }, { wch: 14 }, { wch: 50 }];
    XLSX.utils.book_append_sheet(wb, ws3, 'Top 10');
  }

  XLSX.writeFile(wb, buildFilenameBase() + '.xlsx');
}

function exportMarkdown() {
  const m = state.data.meta;
  const s = state.data.stats;
  let md = '';

  md += `# ${m.channelName || 'YouTube Export'}\n\n`;
  if (m.description) md += `> ${m.description.replace(/\n/g, ' ')}\n\n`;
  md += `**Page**: ${state.data.pageType}  \n`;
  md += `**Source**: ${m.pageUrl}  \n`;
  md += `**Scraped**: ${new Date(m.scrapedAt).toLocaleString()}  \n\n`;

  md += `## Statistics\n\n`;
  md += `| Metric | Value |\n|---|---|\n`;
  md += `| Total items | ${formatNumber(s.count)} (${s.videosCount} videos, ${s.shortsCount} shorts) |\n`;
  md += `| Total views | ${formatNumber(s.totalViews)} |\n`;
  md += `| Average views | ${formatNumber(s.avgViews)} |\n`;
  md += `| Median views | ${formatNumber(s.medianViews)} |\n`;
  md += `| Highest views | ${formatNumber(s.maxViews)} |\n`;
  md += `| Total runtime | ${formatTotalDuration(s.totalDurationSeconds)} |\n\n`;

  if (s.top10 && s.top10.length) {
    md += `## Top 10 by Views\n\n`;
    s.top10.forEach((v, i) => {
      md += `${i + 1}. [${v.title.replace(/[\[\]]/g, '')}](${v.url}) — ${formatNumber(v.views)} views\n`;
    });
    md += `\n`;
  }

  md += `## All Items\n\n`;
  md += `| # | Title | Views | Uploaded | Duration | Type |\n`;
  md += `|---|---|---|---|---|---|\n`;
  state.data.videos.forEach((v, i) => {
    const safeTitle = v.title.replace(/\|/g, '\\|').replace(/[\[\]]/g, '');
    md += `| ${i + 1} | [${safeTitle}](${v.url}) | ${formatNumber(v.viewsCount)} | ${v.timeUploaded === 'N/A' ? '—' : v.timeUploaded} | ${v.isShort ? 'Short' : formatDuration(v.durationSeconds)} | ${v.isShort ? 'Short' : 'Video'} |\n`;
  });

  downloadBlob(md, 'text/markdown;charset=utf-8;', buildFilenameBase() + '.md');
}

function setupExport() {
  const fmt = document.getElementById('formatSelect');
  if (state.options && state.options.defaultFormat) fmt.value = state.options.defaultFormat;

  document.getElementById('downloadBtn').addEventListener('click', () => {
    const f = fmt.value;
    if (f === 'csv')   exportCSV();
    else if (f === 'json') exportJSON();
    else if (f === 'xlsx') exportXLSX();
    else if (f === 'md')   exportMarkdown();
  });
}

// =============================================================
// Init
// =============================================================
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(['__previewData', '__previewOptions'], (result) => {
    if (!result.__previewData) {
      document.body.innerHTML = '<div class="empty-state">No preview data found. Run the scraper from the popup first.</div>';
      return;
    }
    state.data = result.__previewData;
    state.options = result.__previewOptions || {};

    renderMeta();
    renderStats();
    renderTop10();
    setupTableSort();
    setupSearch();
    setupExport();
    renderTable();
  });
});
