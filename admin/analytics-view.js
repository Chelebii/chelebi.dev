(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AnalyticsView = factory();
  }
}(typeof self !== "undefined" ? self : this, function () {
  const DISPLAY_TIME_ZONE = "Europe/London";

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toNumber(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : 0;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 }).format(toNumber(value));
  }

  function formatDuration(seconds) {
    const safeSeconds = Math.max(0, Math.round(toNumber(seconds)));
    const hours = Math.floor(safeSeconds / 3600);
    const minutes = Math.floor((safeSeconds % 3600) / 60);
    const remainingSeconds = safeSeconds % 60;

    if (hours) {
      return `${hours}h ${minutes}m`;
    }

    if (minutes) {
      return `${minutes}m ${remainingSeconds}s`;
    }

    return `${remainingSeconds}s`;
  }

  function dateParts(value) {
    const date = value instanceof Date ? value : new Date(value);

    if (Number.isNaN(date.getTime())) {
      return null;
    }

    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: DISPLAY_TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
    return {
      day: values.day,
      month: values.month,
      year: values.year,
      hour: values.hour,
      minute: values.minute,
      ordinal: Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day))
    };
  }

  function formatVisitTime(value, referenceValue) {
    const visit = dateParts(value);
    const reference = dateParts(referenceValue || new Date());

    if (!visit || !reference) {
      return { dayLabel: "Unknown", timeLabel: "" };
    }

    const differenceDays = Math.round((reference.ordinal - visit.ordinal) / 86400000);
    let dayLabel = `${visit.day}/${visit.month}/${visit.year}`;

    if (differenceDays === 0) {
      dayLabel = "Today";
    } else if (differenceDays === 1) {
      dayLabel = "Yesterday";
    }

    return {
      dayLabel,
      timeLabel: `${visit.hour}:${visit.minute}`
    };
  }

  function icon(name) {
    const paths = {
      visits: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12Z"></path><circle cx="12" cy="12" r="2.8"></circle>',
      pages: '<path d="M7 3.5h7l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V5A1.5 1.5 0 0 1 7.5 3.5Z"></path><path d="M14 3.5V8h4M9 12h6M9 16h6"></path>',
      time: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>',
      clicks: '<path d="M9.5 14.5 14.5 9M7.2 16.8l-1 1a3.4 3.4 0 0 0 4.8 4.8l3-3a3.4 3.4 0 0 0 0-4.8M16.8 7.2l1-1A3.4 3.4 0 0 0 13 1.4l-3 3a3.4 3.4 0 0 0 0 4.8"></path>',
      chevron: '<path d="m9 6 6 6-6 6"></path>',
      arrow: '<path d="M5 12h14M14 7l5 5-5 5"></path>',
      info: '<circle cx="12" cy="12" r="9"></circle><path d="M12 11v5M12 8h.01"></path>'
    };
    return `<svg class="analytics-icon analytics-icon-${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
  }

  function sourceDetails(sourceType, sourceHost) {
    const type = String(sourceType || "direct").toLowerCase();
    const host = String(sourceHost || "").toLowerCase();

    if (type === "direct") {
      return { label: "Direct", meta: "Direct visit", marker: "D" };
    }

    if (type === "internal") {
      return { label: "Internal", meta: "Site navigation", marker: "I" };
    }

    if (type === "search") {
      return { label: host || "Search", meta: "Search", marker: "G" };
    }

    return { label: host || "Referral", meta: "Referral", marker: (host.charAt(0) || "R").toUpperCase() };
  }

  function clickDetails(click) {
    if (!click) {
      return { label: "No link click", meta: "" };
    }

    if (click.targetType === "mailto") {
      return { label: click.linkLabel || "Email", meta: "Clicked" };
    }

    return {
      label: click.linkLabel || click.targetValue || "Link",
      meta: click.targetType === "internal" ? "Internal click" : "Clicked"
    };
  }

  function exitDetails(visit, generatedAt) {
    const exit = visit.exit || {};
    const lastSeen = new Date(visit.lastSeenAt || 0).getTime();
    const generated = new Date(generatedAt || 0).getTime();
    const recentlyActive = exit.type === "unknown"
      && Number.isFinite(lastSeen)
      && Number.isFinite(generated)
      && generated >= lastSeen
      && generated - lastSeen <= 120000;

    if (recentlyActive) {
      return { label: "Active recently", tone: "active" };
    }

    if (exit.type === "external") {
      return { label: `Exited to ${exit.targetValue || "external link"}`, tone: "known" };
    }

    if (exit.type === "mailto") {
      return { label: "Exited via email", tone: "known" };
    }

    if (exit.type === "internal") {
      return { label: "Continued inside site", tone: "internal" };
    }

    return { label: "Exit unknown", tone: "unknown" };
  }

  function renderMetric(label, value, meta, iconName) {
    return `
      <article class="visit-metric">
        <div class="visit-metric-icon">${icon(iconName)}</div>
        <div>
          <div class="visit-metric-label">${escapeHtml(label)}</div>
          <div class="visit-metric-value">${escapeHtml(value)}</div>
          <div class="visit-metric-meta">${escapeHtml(meta)}</div>
        </div>
      </article>
    `;
  }

  function renderSummary(summary) {
    return [
      renderMetric("Visits", formatNumber(summary.visits), "Anonymous browser sessions", "visits"),
      renderMetric("Page views", formatNumber(summary.pageviews), "Pages loaded", "pages"),
      renderMetric("Active time", formatDuration(summary.totalActiveSeconds), "Visible, recently active time", "time"),
      renderMetric("Link clicks", formatNumber(summary.clicks), "Internal and outbound clicks", "clicks")
    ].join("");
  }

  function renderPageRoute(pages) {
    if (!pages.length) {
      return '<span class="visit-muted">No page route recorded</span>';
    }

    return pages.map((page, index) => `
      ${index ? `<span class="route-arrow">${icon("arrow")}</span>` : ""}
      <span class="route-page">
        <strong>${escapeHtml(page.pageTitle)}</strong>
        <code>${escapeHtml(page.pagePath)}</code>
      </span>
    `).join("");
  }

  function renderVisit(visit, generatedAt) {
    const time = formatVisitTime(visit.startedAt, generatedAt);
    const source = sourceDetails(visit.sourceType, visit.sourceHost);
    const primaryClick = Array.isArray(visit.clicks) && visit.clicks.length ? visit.clicks[visit.clicks.length - 1] : null;
    const click = clickDetails(primaryClick);
    const exit = exitDetails(visit, generatedAt);
    const pages = Array.isArray(visit.pages) ? visit.pages : [];
    const landingTitle = visit.landingTitle || visit.landingPath || "Unknown page";

    return `
      <details class="visit-row" data-visit-id="${escapeHtml(visit.visitId)}">
        <summary class="visit-row-summary">
          <span class="visit-chevron">${icon("chevron")}</span>
          <span class="visit-time"><strong>${escapeHtml(time.dayLabel)}</strong><span>${escapeHtml(time.timeLabel)}</span></span>
          <span class="visit-source"><span class="source-marker source-${escapeHtml(visit.sourceType)}">${escapeHtml(source.marker)}</span><span><strong>${escapeHtml(source.label)}</strong><small>${escapeHtml(source.meta)}</small></span></span>
          <span class="visit-landing"><strong>${escapeHtml(landingTitle)}</strong><code>${escapeHtml(visit.landingPath)}</code></span>
          <span class="visit-route-summary">${pages.length > 1 ? `${formatNumber(pages.length)} pages` : "1 page"}</span>
          <span class="visit-active-time">${escapeHtml(formatDuration(visit.totalActiveSeconds))}</span>
          <span class="visit-click"><strong>${escapeHtml(click.label)}</strong><small>${escapeHtml(click.meta)}</small></span>
          <span class="visit-exit visit-exit-${escapeHtml(exit.tone)}">${escapeHtml(exit.label)}</span>
        </summary>
        <div class="visit-row-detail">
          <div>
            <div class="visit-detail-label">Journey</div>
            <div class="visit-route">${renderPageRoute(pages)}</div>
          </div>
          <div>
            <div class="visit-detail-label">Clicks</div>
            <div class="visit-click-list">
              ${visit.clicks && visit.clicks.length
                ? visit.clicks.map(item => {
                    const itemDetails = clickDetails(item);
                    return `<span><strong>${escapeHtml(itemDetails.label)}</strong><small>${escapeHtml(item.sourceTitle)} · ${escapeHtml(item.targetValue)}</small></span>`;
                  }).join("")
                : '<span class="visit-muted">No link clicks recorded</span>'}
            </div>
          </div>
        </div>
      </details>
    `;
  }

  function renderRecentVisits(visits, generatedAt) {
    if (!visits.length) {
      return '<div class="analytics-empty-state"><strong>No detailed visits yet.</strong><span>New visits will appear here after the updated tracker is deployed.</span></div>';
    }

    return visits.map(visit => renderVisit(visit, generatedAt)).join("");
  }

  function renderSources(sources) {
    if (!sources.length) {
      return '<div class="analytics-empty-state compact"><span>No arrival sources recorded.</span></div>';
    }

    return sources.map(source => {
      const details = sourceDetails(source.sourceType, source.sourceHost);
      return `
        <div class="analytics-list-row">
          <span class="visit-source"><span class="source-marker source-${escapeHtml(source.sourceType)}">${escapeHtml(details.marker)}</span><span><strong>${escapeHtml(details.label)}</strong><small>${escapeHtml(details.meta)}</small></span></span>
          <strong class="analytics-list-value">${escapeHtml(formatNumber(source.visits))}</strong>
        </div>
      `;
    }).join("");
  }

  function renderTopPages(pages) {
    if (!pages.length) {
      return '<div class="analytics-empty-state compact"><span>No page visits recorded.</span></div>';
    }

    return pages.map(page => `
      <div class="analytics-list-row analytics-list-row-page">
        <span><strong>${escapeHtml(page.pageTitle)}</strong><code>${escapeHtml(page.pagePath)}</code></span>
        <span class="page-list-stats"><span><strong>${escapeHtml(formatNumber(page.views))}</strong><small>views</small></span><span><strong>${escapeHtml(formatDuration(page.totalActiveSeconds))}</strong><small>active</small></span></span>
      </div>
    `).join("");
  }

  function renderTopClicks(clicks) {
    if (!clicks.length) {
      return '<div class="analytics-empty-state compact"><span>No link clicks recorded.</span></div>';
    }

    return clicks.map(click => {
      const details = clickDetails(click);
      return `
        <div class="analytics-list-row analytics-list-row-click">
          <span><strong>${escapeHtml(details.label)}</strong><code>${escapeHtml(click.targetValue)}</code><small>From ${escapeHtml(click.sourceTitle)}</small></span>
          <strong class="analytics-list-value">${escapeHtml(formatNumber(click.clicks))}</strong>
        </div>
      `;
    }).join("");
  }

  function renderReport(report) {
    const safeReport = report || {};
    return {
      summaryHtml: renderSummary(safeReport.summary || {}),
      recentVisitsHtml: renderRecentVisits(Array.isArray(safeReport.recentVisits) ? safeReport.recentVisits : [], safeReport.generatedAt),
      sourcesHtml: renderSources(Array.isArray(safeReport.sources) ? safeReport.sources : []),
      topPagesHtml: renderTopPages(Array.isArray(safeReport.topPages) ? safeReport.topPages : []),
      topClicksHtml: renderTopClicks(Array.isArray(safeReport.topClicks) ? safeReport.topClicks : []),
      rangeLabel: `Last ${formatNumber(safeReport.days || 30)} days`,
      retentionLabel: `${formatNumber(safeReport.rawRetentionDays || 30)}-day retention`
    };
  }

  function mount(doc, report) {
    const rendered = renderReport(report);
    doc.getElementById("analytics-summary").innerHTML = rendered.summaryHtml;
    doc.getElementById("analytics-recent-visits").innerHTML = rendered.recentVisitsHtml;
    doc.getElementById("analytics-sources").innerHTML = rendered.sourcesHtml;
    doc.getElementById("analytics-pages").innerHTML = rendered.topPagesHtml;
    doc.getElementById("analytics-clicks").innerHTML = rendered.topClicksHtml;
    doc.getElementById("analytics-range-meta").textContent = rendered.rangeLabel;
    doc.getElementById("analytics-retention-meta").textContent = rendered.retentionLabel;
    return rendered;
  }

  return {
    DISPLAY_TIME_ZONE,
    escapeHtml,
    exitDetails,
    formatDuration,
    formatVisitTime,
    mount,
    renderReport,
    sourceDetails
  };
}));
