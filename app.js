const state = {
  parsedData: null,
  analysis: null,
  useCorrectedUnits: true,
  activeFilter: 'all',
  searchQuery: '',
  showAllFilings: false,
};

const SAMPLE_PATH = './data/filings.json';

function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatINRFromLakhs(lakhs) {
  if (lakhs === null || lakhs === undefined || Number.isNaN(lakhs)) return '—';
  const sign = lakhs < 0 ? '-' : '';
  const abs = Math.abs(lakhs);
  return abs >= 100
    ? `${sign}₹${(abs / 100).toFixed(2)} Cr`
    : `${sign}₹${abs.toFixed(2)} L`;
}

function formatINR(rupees) {
  return rupees === null || rupees === undefined || Number.isNaN(rupees)
    ? '—'
    : formatINRFromLakhs(rupees / 100000);
}

function parseFlexibleDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') {
    return { iso: null, valid: false, nonStandard: false };
  }
  const text = dateStr.trim();
  let iso = null;
  let nonStandard = false;

  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    iso = text;
  } else {
    const match = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (match) {
      iso = `${match[3]}-${match[2]}-${match[1]}`;
      nonStandard = true;
    } else {
      const fallback = new Date(text);
      if (!Number.isNaN(fallback.getTime())) {
        iso = fallback.toISOString().slice(0, 10);
        nonStandard = true;
      }
    }
  }

  if (!iso) return { iso: null, valid: false, nonStandard };
  const parts = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!parts) return { iso: null, valid: false, nonStandard };
  const [, year, month, day] = parts;
  const date = new Date(`${iso}T00:00:00Z`);
  const valid =
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() === Number(year) &&
    date.getUTCMonth() + 1 === Number(month) &&
    date.getUTCDate() === Number(day);
  return { iso: valid ? iso : null, valid, nonStandard };
}

function toLakhs(value, unit) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  const normalized = (unit || 'lakhs').toLowerCase().trim();
  if (['rupees', 'inr', 'rs'].includes(normalized)) return value / 100000;
  if (['crores', 'crore', 'cr'].includes(normalized)) return value * 100;
  return value;
}

function fyStartYear(fy) {
  const match = typeof fy === 'string' ? fy.match(/^(\d{4})-/) : null;
  return match ? Number(match[1]) : null;
}

function dateToFY(iso) {
  if (!iso) return null;
  const [year, month] = iso.split('-').map(Number);
  if (!year || !month) return null;
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

function analyzeFilings(data, useCorrectedUnits = true) {
  const company =
    typeof data.company === 'string' && data.company.trim()
      ? data.company.trim()
      : 'Unnamed Company';
  const note = typeof data.note === 'string' ? data.note : '';
  const allFilings = Array.isArray(data.filings) ? data.filings : [];
  const rawFilings = allFilings.filter((filing) => filing && typeof filing === 'object');
  const anomalies = [];
  const seenIds = new Map();
  const normalizedFilings = rawFilings.map((filing, index) => {
    const date = parseFlexibleDate(filing.filed);
    const item = {
      ...filing,
      _index: index,
      _filedIso: date.iso,
      _dateNonStandard: date.nonStandard,
      _status: 'used',
      _statusReason: '',
    };

    if (date.nonStandard && date.valid) {
      anomalies.push({
        id: `date-${filing.id || index}`,
        severity: 'info',
        title: `Non-standard date format in ${filing.id || 'filing'}`,
        detail: `Filed date was "${filing.filed}" instead of ISO YYYY-MM-DD.`,
        handling: `Normalized to ${date.iso} for chronological sorting.`,
      });
    }

    if (filing.id && seenIds.has(filing.id)) {
      const previous = seenIds.get(filing.id);
      if (previous.form === filing.form && previous.financial_year === filing.financial_year) {
        item._status = 'duplicate';
        item._statusReason = `Duplicate of ${filing.id} (same form & FY)`;
        anomalies.push({
          id: `dup-${filing.id}`,
          severity: 'warning',
          title: `Duplicate filing ${filing.id} (${filing.form || 'Unknown'}, FY ${filing.financial_year || 'N/A'})`,
          detail: `Filing ID ${filing.id} appears more than once.`,
          handling: 'Deduplicated automatically so figures are not double-counted.',
        });
      }
    } else if (filing.id) {
      seenIds.set(filing.id, filing);
    }
    return item;
  });

  const accountsByFY = new Map();
  normalizedFilings.forEach((filing) => {
    if (filing._status === 'duplicate') return;
    if (filing.form === 'Accounts' && filing.financial_year) {
      if (!accountsByFY.has(filing.financial_year)) accountsByFY.set(filing.financial_year, []);
      accountsByFY.get(filing.financial_year).push(filing);
    }
  });

  const activeAccounts = [];
  const missingFYs = [];
  [...accountsByFY.keys()]
    .sort((a, b) => (fyStartYear(a) || 0) - (fyStartYear(b) || 0))
    .forEach((fy) => {
      const list = accountsByFY.get(fy).sort((a, b) =>
        (a._filedIso || '').localeCompare(b._filedIso || '')
      );
      if (list.length > 1) {
        const latest = list[list.length - 1];
        list.slice(0, -1).forEach((item) => {
          item._status = 'superseded';
          item._statusReason = `Superseded by ${latest.id} (${latest.note || 'later filing'})`;
        });
        anomalies.push({
          id: `rev-${fy}`,
          severity: 'info',
          title: `Revised accounts for FY ${fy}`,
          detail: `${list.length} Accounts filings exist: ${list.map((item) => item.id).join(', ')}.`,
          handling: `Used ${latest.id}, the most recently filed record.`,
        });
      }

      const chosen = list[list.length - 1];
      const rawRevenueLakhs = toLakhs(chosen.revenue, chosen.unit);
      const rawProfitLakhs = toLakhs(chosen.profit, chosen.unit);
      activeAccounts.push({
        fy,
        filing: chosen,
        rawRevenueLakhs,
        rawProfitLakhs,
        revenueLakhs: rawRevenueLakhs,
        profitLakhs: rawProfitLakhs,
        unitCorrected: false,
      });
    });

  for (let i = 1; i < activeAccounts.length - 1; i++) {
    const previous = activeAccounts[i - 1];
    const current = activeAccounts[i];
    const next = activeAccounts[i + 1];
    if (
      previous.rawRevenueLakhs > 100 &&
      current.rawRevenueLakhs > 0 &&
      current.rawRevenueLakhs < previous.rawRevenueLakhs * 0.1 &&
      next.rawRevenueLakhs > current.rawRevenueLakhs * 10
    ) {
      current.unitCorrected = true;
      anomalies.push({
        id: `mislabel-${current.fy}`,
        severity: 'critical',
        title: `Probable unit mislabel in FY ${current.fy} (${current.filing.id})`,
        detail: `Reported as ${current.filing.revenue} ${current.filing.unit}, which appears inconsistent with adjacent years.`,
        handling: 'Likely meant crores; toggle Corrected Units to switch views.',
      });
      if (useCorrectedUnits) {
        current.revenueLakhs = current.filing.revenue * 100;
        current.profitLakhs = current.filing.profit * 100;
      }
    }
  }

  for (let i = 0; i < activeAccounts.length - 1; i++) {
    const start = fyStartYear(activeAccounts[i].fy);
    const end = fyStartYear(activeAccounts[i + 1].fy);
    if (start && end) {
      for (let year = start + 1; year < end; year++) {
        const fy = `${year}-${String((year + 1) % 100).padStart(2, '0')}`;
        missingFYs.push(fy);
        anomalies.push({
          id: `missing-fy-${fy}`,
          severity: 'critical',
          title: `Missing filings for FY ${fy}`,
          detail: `No Accounts filing was found between ${activeAccounts[i].fy} and ${activeAccounts[i + 1].fy}.`,
          handling: 'Flagged as a compliance gap.',
        });
      }
    }
  }

  normalizedFilings
    .filter((filing) => filing.form === 'Loan repaid')
    .forEach((repaid) => {
      const registered = normalizedFilings.find(
        (filing) =>
          filing.form === 'Loan registered' &&
          filing.lender === repaid.lender &&
          filing.amount_inr === repaid.amount_inr
      );
      if (
        registered &&
        repaid._filedIso &&
        registered._filedIso &&
        repaid._filedIso < registered._filedIso
      ) {
        repaid._status = 'anomaly';
        repaid._statusReason = `Repaid before registration`;
        anomalies.push({
          id: `loan-${repaid.id}`,
          severity: 'critical',
          title: `Loan repaid before it was registered (${repaid.id})`,
          detail: `${repaid.lender} was repaid on ${repaid.filed} but registered on ${registered.filed}.`,
          handling: 'Flagged as a date-entry anomaly.',
        });
      }
    });

  const timelineMap = new Map();
  const ensureFY = (fy) => {
    if (!timelineMap.has(fy)) timelineMap.set(fy, { fy, events: [], accounts: null, missing: false });
    return timelineMap.get(fy);
  };
  missingFYs.forEach((fy) => {
    ensureFY(fy).missing = true;
  });
  normalizedFilings.forEach((filing) => {
    if (filing._status === 'duplicate') return;
    const fy = filing.financial_year || dateToFY(filing._filedIso) || 'Unknown';
    ensureFY(fy).events.push(filing);
  });
  activeAccounts.forEach((account) => {
    ensureFY(account.fy).accounts = account;
  });
  const timeline = [...timelineMap.values()].sort(
    (a, b) => (fyStartYear(a.fy) || 0) - (fyStartYear(b.fy) || 0)
  );

  const incorporation = normalizedFilings.find((filing) => filing.form === 'Incorporation');
  const latestAccount = activeAccounts.at(-1) || null;
  const firstAccount = activeAccounts[0] || null;
  const totalRaised = normalizedFilings
    .filter((filing) => filing.form === 'Share allotment')
    .reduce((sum, filing) => sum + (filing.raised_inr || 0), 0);
  const directors = new Set(
    incorporation && Array.isArray(incorporation.directors) ? incorporation.directors : []
  );
  [...normalizedFilings]
    .sort((a, b) => (a._filedIso || '').localeCompare(b._filedIso || ''))
    .forEach((filing) => {
      if (filing.form === 'Director joined' && filing.name) directors.add(filing.name);
      if (filing.form === 'Director left' && filing.name) directors.delete(filing.name);
    });
  const annualReturns = normalizedFilings
    .filter(
      (filing) =>
        filing.form === 'Annual return' &&
        typeof filing.shareholders === 'number' &&
        filing._filedIso
    )
    .sort((a, b) => a._filedIso.localeCompare(b._filedIso));
  const latestAnnualReturn = annualReturns.at(-1) || null;

  return {
    company,
    note,
    rawCount: allFilings.length,
    normalizedFilings,
    activeAccounts,
    missingFYs,
    anomalies,
    timeline,
    metrics: {
      incorporated: incorporation?._filedIso || null,
      initialCapital: incorporation?.capital_inr ?? null,
      latestRevenueLakhs: latestAccount?.revenueLakhs ?? null,
      latestProfitLakhs: latestAccount?.profitLakhs ?? null,
      latestFY: latestAccount?.fy || null,
      firstRevenueLakhs: firstAccount?.revenueLakhs ?? null,
      totalRaisedInr: totalRaised,
      directors: [...directors],
      shareholders: latestAnnualReturn?.shareholders ?? null,
    },
  };
}

function renderApp() {
  const app = document.getElementById('app-content');
  if (!app || !state.analysis) return;
  const { company, note, metrics, activeAccounts, anomalies, timeline, normalizedFilings } =
    state.analysis;
  document.getElementById('company-name').textContent = company;
  document.getElementById('company-note').textContent = note || '';
  document.getElementById('company-note').classList.toggle('hidden', !note);

  const growth =
    metrics.firstRevenueLakhs && metrics.latestRevenueLakhs
      ? `${(metrics.latestRevenueLakhs / metrics.firstRevenueLakhs).toFixed(0)}x`
      : '—';
  const margin =
    metrics.latestRevenueLakhs && metrics.latestProfitLakhs
      ? `${((metrics.latestProfitLakhs / metrics.latestRevenueLakhs) * 100).toFixed(1)}%`
      : '—';

  const story = `
    <div class="story-card">
      <div class="story-badge">1-Minute Executive Story</div>
      <p class="story-lead">
        <strong>${escapeHTML(company)}</strong> was incorporated on
        <strong>${escapeHTML(metrics.incorporated || 'N/A')}</strong> with
        <strong>${formatINR(metrics.initialCapital)}</strong> in initial capital.
        Over ${activeAccounts.length} financial years, revenue scaled <strong>${growth}</strong>
        from <strong>${formatINRFromLakhs(metrics.firstRevenueLakhs)}</strong> to
        <strong>${formatINRFromLakhs(metrics.latestRevenueLakhs)}</strong> in FY
        <strong>${escapeHTML(metrics.latestFY || 'N/A')}</strong>, with a
        <strong>${margin}</strong> net margin.
      </p>
      <p class="story-sub">
        The company raised <strong>${formatINR(metrics.totalRaisedInr)}</strong> via share allotment,
        has <strong>${metrics.shareholders || '—'} shareholders</strong>, and is led by
        <strong>${escapeHTML(metrics.directors.join(' & ') || '—')}</strong>.
        The audit found <strong>${anomalies.length} data issues</strong>.
      </p>
    </div>`;

  const metricsHTML = `
    <div class="metrics-grid">
      <div class="metric-card"><div class="metric-label">Latest Revenue</div>
        <div class="metric-value">${formatINRFromLakhs(metrics.latestRevenueLakhs)}</div></div>
      <div class="metric-card"><div class="metric-label">Latest Net Profit</div>
        <div class="metric-value ${metrics.latestProfitLakhs >= 0 ? 'text-pos' : 'text-neg'}">${formatINRFromLakhs(metrics.latestProfitLakhs)}</div></div>
      <div class="metric-card"><div class="metric-label">Active Directors</div>
        <div class="metric-value-sm">${escapeHTML(metrics.directors.join(', ') || '—')}</div></div>
      <div class="metric-card metric-card-alert"><div class="metric-label">Data Health Audit</div>
        <div class="metric-value">${anomalies.length} Issues</div></div>
    </div>`;

  const chart = renderChart(activeAccounts);

  const anomalyHTML = `
    <section class="panel" id="anomalies-section">
      <div class="panel-header">
        <div><h2>Problems Found & How We Handled Them</h2></div>
        <label class="toggle-wrap">
          <input type="checkbox" id="unit-toggle" ${state.useCorrectedUnits ? 'checked' : ''}/>
          <span>Correct FY unit labels</span>
        </label>
      </div>
      <div class="anomalies-grid">
        ${anomalies.map((item) => `
          <div class="anomaly-card severity-${item.severity}">
            <span class="sev-badge sev-${item.severity}">${item.severity.toUpperCase()}</span>
            <h3>${escapeHTML(item.title)}</h3>
            <p>${escapeHTML(item.detail)}</p>
            <p><strong>Handled:</strong> ${escapeHTML(item.handling)}</p>
          </div>`).join('')}
      </div>
    </section>`;

  const timelineHTML = `
    <section class="panel">
      <div class="panel-header"><h2>Year-by-Year Company Story</h2></div>
      <div class="timeline">
        ${timeline.map((item) => {
          if (item.missing) {
            return `<div class="tl-item tl-missing"><div class="tl-year">${escapeHTML(item.fy)}</div><div class="tl-dot dot-critical"></div><div class="tl-body"><div class="tl-title">Missing Financial Year</div></div></div>`;
          }
          const account = item.accounts;
          const events = item.events
            .filter((filing) => filing._status !== 'superseded' && filing._status !== 'duplicate')
            .map((filing) => `<li><span class="ev-date">${escapeHTML(filing._filedIso || filing.filed || '')}</span> ${escapeHTML(filing.form)} (${escapeHTML(filing.id || '—')})</li>`)
            .join('');
          const financial = account
            ? `<span class="fin-pill ${account.profitLakhs >= 0 ? 'pill-pos' : 'pill-neg'}">Rev: ${formatINRFromLakhs(account.revenueLakhs)} · Profit: ${formatINRFromLakhs(account.profitLakhs)}</span>`
            : '';
          return `<div class="tl-item"><div class="tl-year">${escapeHTML(item.fy)}</div><div class="tl-dot"></div><div class="tl-body"><div class="tl-head"><span class="tl-title">FY ${escapeHTML(item.fy)}</span>${financial}</div><ul class="tl-events">${events}</ul></div></div>`;
        }).join('')}
      </div>
    </section>`;

  const filtered = normalizedFilings.filter((filing) => {
    if (state.activeFilter === 'accounts' && filing.form !== 'Accounts') return false;
    if (state.activeFilter === 'anomalies' &&
      filing._status === 'used' &&
      !filing._dateNonStandard) return false;
    if (state.searchQuery &&
      !JSON.stringify(filing).toLowerCase().includes(state.searchQuery.toLowerCase())) return false;
    return true;
  });
  const visible = state.showAllFilings ? filtered : filtered.slice(0, 15);
  const table = `
    <section class="panel" id="raw-section">
      <div class="panel-header">
        <div><h2>Raw Filings Inspector (${filtered.length})</h2></div>
        <div class="table-controls">
          <input type="search" id="filing-search" placeholder="Search ID, form, year..." value="${escapeHTML(state.searchQuery)}"/>
          <select id="filing-filter">
            <option value="all" ${state.activeFilter === 'all' ? 'selected' : ''}>All Filings</option>
            <option value="accounts" ${state.activeFilter === 'accounts' ? 'selected' : ''}>Accounts Only</option>
            <option value="anomalies" ${state.activeFilter === 'anomalies' ? 'selected' : ''}>Flagged / Modified</option>
          </select>
        </div>
      </div>
      <div class="table-wrap"><table><thead><tr><th>ID</th><th>Form</th><th>Filed Date</th><th>FY</th><th>Status</th></tr></thead>
        <tbody>${visible.map((filing) => `
          <tr><td class="mono">${escapeHTML(filing.id || '—')}</td><td>${escapeHTML(filing.form || '—')}</td>
          <td class="mono">${escapeHTML(filing._filedIso || filing.filed || '—')}</td>
          <td class="mono">${escapeHTML(filing.financial_year || '—')}</td>
          <td><span class="tag tag-${filing._status}">${escapeHTML(filing._status)}</span> ${escapeHTML(filing._statusReason || '')}</td></tr>`).join('')}
        </tbody></table></div>
      ${filtered.length > 15 ? `<div class="table-footer"><button class="btn btn-secondary" id="toggle-all-filings">${state.showAllFilings ? 'Show Fewer' : `Show All ${filtered.length}`}</button></div>` : ''}
    </section>`;

  app.innerHTML = story + metricsHTML + chart + anomalyHTML + timelineHTML + table;

  document.getElementById('unit-toggle')?.addEventListener('change', (event) => {
    state.useCorrectedUnits = event.target.checked;
    state.analysis = analyzeFilings(state.parsedData, state.useCorrectedUnits);
    renderApp();
  });
  document.getElementById('filing-search')?.addEventListener('input', (event) => {
    state.searchQuery = event.target.value;
    renderApp();
    const input = document.getElementById('filing-search');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  });
  document.getElementById('filing-filter')?.addEventListener('change', (event) => {
    state.activeFilter = event.target.value;
    renderApp();
  });
  document.getElementById('toggle-all-filings')?.addEventListener('click', () => {
    state.showAllFilings = !state.showAllFilings;
    renderApp();
  });
}

function renderChart(accounts) {
  if (!accounts.length) {
    return '<section class="panel"><p>No Accounts filings found to chart.</p></section>';
  }
  const width = 720;
  const height = 260;
  const left = 56;
  const top = 24;
  const bottom = 42;
  const chartWidth = width - left - 20;
  const chartHeight = height - top - bottom;
  const max = Math.max(...accounts.map((account) => account.revenueLakhs || 0), 10);
  const step = chartWidth / accounts.length;
  const barWidth = Math.min(44, step * 0.56);
  const bars = accounts.map((account, index) => {
    const center = left + step * index + step / 2;
    const barHeight = Math.max(4, ((account.revenueLakhs || 0) / max) * chartHeight);
    const y = top + chartHeight - barHeight;
    const profitColor = account.profitLakhs >= 0 ? '#059669' : '#dc2626';
    return `<g class="chart-bar-group"><title>FY ${escapeHTML(account.fy)}: Revenue ${formatINRFromLakhs(account.revenueLakhs)}, Profit ${formatINRFromLakhs(account.profitLakhs)}</title>
      <rect x="${center - barWidth / 2}" y="${y}" width="${barWidth}" height="${barHeight}" rx="5" fill="${account.unitCorrected && state.useCorrectedUnits ? '#2563eb' : '#1e40af'}"/>
      <text x="${center}" y="${y - 6}" text-anchor="middle" font-size="10">${formatINRFromLakhs(account.revenueLakhs)}</text>
      <circle cx="${center}" cy="${top + chartHeight - Math.max(0, (account.profitLakhs / max) * chartHeight)}" r="4" fill="${profitColor}"/>
      <text x="${center}" y="${height - 14}" text-anchor="middle" font-size="11">${escapeHTML(account.fy)}</text></g>`;
  }).join('');
  return `<section class="panel"><div class="panel-header"><h2>Revenue & Profit Trajectory</h2></div>
    <div class="chart-scroll"><svg viewBox="0 0 ${width} ${height}" class="chart-svg" role="img" aria-label="Revenue and profit chart">
      <line x1="${left}" y1="${top + chartHeight}" x2="${width - 20}" y2="${top + chartHeight}" stroke="#cbd5e1"/>
      ${bars}</svg></div></section>`;
}

function showErrorState(message) {
  document.getElementById('app-content').innerHTML = `
    <div class="empty-state error-state"><h2>Could not read filings JSON</h2>
      <p>${escapeHTML(message)}</p>
      <button class="btn btn-primary" id="btn-load-sample-error">Load Sample Company</button></div>`;
  document.getElementById('btn-load-sample-error')?.addEventListener('click', loadSampleData);
}

function showEmptyState() {
  document.getElementById('app-content').innerHTML = `
    <div class="empty-state"><h2>No filings loaded</h2>
      <p>Paste filings JSON, upload a .json file, or load the sample company.</p>
      <button class="btn btn-primary" id="btn-load-sample-empty">Load Sample Company</button></div>`;
  document.getElementById('btn-load-sample-empty')?.addEventListener('click', loadSampleData);
}

function processRawJSON(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) {
    showEmptyState();
    return;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.filings)) {
      showErrorState('JSON must be an object containing a "filings" array.');
      return;
    }
    if (!parsed.filings.length) {
      showErrorState('The "filings" array is empty.');
      return;
    }
    state.parsedData = parsed;
    state.analysis = analyzeFilings(parsed, state.useCorrectedUnits);
    renderApp();
  } catch (error) {
    showErrorState(`Invalid JSON syntax: ${error.message}`);
  }
}

async function loadSampleData() {
  try {
    const response = await fetch(SAMPLE_PATH);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const text = await response.text();
    const input = document.getElementById('json-input');
    if (input) input.value = text;
    processRawJSON(text);
  } catch (error) {
    showErrorState(`Failed to load sample data: ${error.message}`);
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const modal = document.getElementById('data-modal');
  document.getElementById('btn-open-input')?.addEventListener('click', () =>
    modal?.classList.remove('hidden')
  );
  document.getElementById('btn-close-modal')?.addEventListener('click', () =>
    modal?.classList.add('hidden')
  );
  document.getElementById('btn-apply-json')?.addEventListener('click', () => {
    processRawJSON(document.getElementById('json-input')?.value || '');
    modal?.classList.add('hidden');
  });
  document.getElementById('btn-clear-json')?.addEventListener('click', () => {
    const input = document.getElementById('json-input');
    if (input) input.value = '';
    processRawJSON('');
    modal?.classList.add('hidden');
  });
  document.getElementById('file-upload')?.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result || '');
      const input = document.getElementById('json-input');
      if (input) input.value = content;
      processRawJSON(content);
      modal?.classList.add('hidden');
    };
    reader.readAsText(file);
  });
  loadSampleData();
});
