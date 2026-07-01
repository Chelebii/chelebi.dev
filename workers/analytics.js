const DEFAULT_ALLOWED_ORIGIN = "https://chelebi.dev";
const GITHUB_API_BASE = "https://api.github.com";
const MAX_BODY_BYTES = 4096;
const MAX_PATH_LENGTH = 160;
const MAX_TARGET_LENGTH = 160;
const MAX_PAGE_TITLE_LENGTH = 140;
const MAX_LINK_LABEL_LENGTH = 100;
const MAX_ENGAGED_MS = 30 * 60 * 1000;
const MAX_REPORT_DAYS = 365;
const REPORT_LIMIT = 25;
const RECENT_VISIT_LIMIT = 50;
const RAW_VISIT_RETENTION_DAYS = 30;
const CLICK_TYPES = new Set(["internal", "external", "mailto"]);
const SOURCE_TYPES = new Set(["direct", "internal", "referral", "search"]);
const EXIT_TYPES = new Set(["unknown", "internal", "external", "mailto"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function buildCorsHeaders(origin, allowedOrigin) {
  const safeOrigin = origin === allowedOrigin ? origin : allowedOrigin;
  return {
    "Access-Control-Allow-Origin": safeOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Vary": "Origin"
  };
}

function jsonResponse(body, status, origin, allowedOrigin, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...buildCorsHeaders(origin, allowedOrigin),
      ...extraHeaders
    }
  });
}

function getAllowedOrigin(env) {
  const value = String(env.ALLOWED_ORIGIN || DEFAULT_ALLOWED_ORIGIN).trim();
  return value || DEFAULT_ALLOWED_ORIGIN;
}

function getAllowedGithubUsername(env) {
  return String(env.ALLOWED_GITHUB_USERNAME || "").trim().toLowerCase();
}

function readBearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function githubRequest(token, path, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("Accept", "application/vnd.github+json");
  headers.set("User-Agent", "chelebi-anonymous-analytics");

  return fetch(`${GITHUB_API_BASE}${path}`, {
    ...init,
    headers
  });
}

async function requireAuthorizedGithubUser(request, env, origin, allowedOrigin) {
  const token = readBearerToken(request);
  const allowedUsername = getAllowedGithubUsername(env);

  if (!token) {
    return {
      response: jsonResponse({ error: "Missing GitHub bearer token" }, 401, origin, allowedOrigin, {
        "Cache-Control": "no-store"
      })
    };
  }

  if (!allowedUsername) {
    return {
      response: jsonResponse({ error: "ALLOWED_GITHUB_USERNAME is not configured" }, 500, origin, allowedOrigin, {
        "Cache-Control": "no-store"
      })
    };
  }

  let response;
  let payload;

  try {
    response = await githubRequest(token, "/user");
    payload = await response.json();
  } catch (error) {
    return {
      response: jsonResponse({ error: "GitHub user verification failed" }, 502, origin, allowedOrigin, {
        "Cache-Control": "no-store"
      })
    };
  }

  const actualUsername = String(payload?.login || "").trim().toLowerCase();

  if (!response.ok || !actualUsername) {
    return {
      response: jsonResponse({ error: "GitHub user verification failed" }, 502, origin, allowedOrigin, {
        "Cache-Control": "no-store"
      })
    };
  }

  if (actualUsername !== allowedUsername) {
    return {
      response: jsonResponse({ error: "Unauthorized user" }, 403, origin, allowedOrigin, {
        "Cache-Control": "no-store"
      })
    };
  }

  return {
    username: payload.login
  };
}

function normalizePath(input) {
  let value = String(input || "").trim();

  if (!value || value === "/") {
    return "/";
  }

  if (value.includes("://")) {
    value = new URL(value).pathname;
  }

  value = value
    .replace(/\\/g, "/")
    .split("#")[0]
    .split("?")[0]
    .replace(/\/{2,}/g, "/");

  if (!value.startsWith("/")) {
    throw new Error('Path must start with "/"');
  }

  if (value.endsWith("/index.html")) {
    value = value.slice(0, -11) || "/";
  }

  if (value.length > 1 && value.endsWith("/")) {
    value = value.slice(0, -1);
  }

  if (value.length > MAX_PATH_LENGTH) {
    throw new Error("Path is too long");
  }

  if (!/^\/[a-zA-Z0-9\-._~/%/]*$/.test(value)) {
    throw new Error("Path contains unsupported characters");
  }

  return value || "/";
}

function normalizeHost(input) {
  const value = String(input || "").trim().toLowerCase();
  let hostname = value;

  if (!hostname) {
    throw new Error("Target host is required");
  }

  if (hostname.includes("://")) {
    hostname = new URL(hostname).hostname.toLowerCase();
  }

  if (hostname.length > MAX_TARGET_LENGTH) {
    throw new Error("Target host is too long");
  }

  if (!/^[a-z0-9.-]+$/.test(hostname)) {
    throw new Error("Target host contains unsupported characters");
  }

  return hostname;
}

function normalizeClickTarget(type, value) {
  if (!CLICK_TYPES.has(type)) {
    throw new Error("Unsupported click target type");
  }

  if (type === "mailto") {
    return "mailto";
  }

  if (type === "internal") {
    return normalizePath(value);
  }

  return normalizeHost(value);
}

function normalizeIdentifier(input, label) {
  const value = String(input || "").trim().toLowerCase();

  if (!UUID_PATTERN.test(value)) {
    throw new Error(`${label} is invalid`);
  }

  return value;
}

function normalizeText(input, maxLength, fallback = "") {
  const value = String(input || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return (value || fallback).slice(0, maxLength);
}

function normalizeSourceType(input) {
  const value = String(input || "direct").trim().toLowerCase();

  if (!SOURCE_TYPES.has(value)) {
    throw new Error("Unsupported visit source type");
  }

  return value;
}

function normalizeSourceHost(type, input) {
  if (type === "direct" || type === "internal") {
    return "";
  }

  return normalizeHost(input);
}

function normalizeExitType(input) {
  const value = String(input || "unknown").trim().toLowerCase();

  if (!EXIT_TYPES.has(value)) {
    throw new Error("Unsupported exit type");
  }

  return value;
}

function parseVisitContext(payload, required = false) {
  const hasSessionId = Boolean(payload?.sessionId);
  const hasPageViewId = Boolean(payload?.pageViewId);

  if (!hasSessionId && !hasPageViewId && !required) {
    return {};
  }

  if (!hasSessionId || !hasPageViewId) {
    throw new Error("Visit session and page view identifiers are required together");
  }

  return {
    sessionId: normalizeIdentifier(payload.sessionId, "Session identifier"),
    pageViewId: normalizeIdentifier(payload.pageViewId, "Page view identifier")
  };
}

function clampInteger(value, min, max) {
  const numeric = Math.round(Number(value) || 0);
  return Math.max(min, Math.min(max, numeric));
}

function parsePayload(rawText) {
  const text = String(rawText || "");

  if (!text.trim()) {
    throw new Error("Missing request body");
  }

  if (text.length > MAX_BODY_BYTES) {
    throw new Error("Request body is too large");
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error("Invalid JSON body");
  }
}

function parseEventPayload(rawText) {
  const payload = parsePayload(rawText);
  const type = String(payload?.type || "").trim().toLowerCase();
  const path = normalizePath(payload?.path || "/");

  if (type === "pageview") {
    const context = parseVisitContext(payload);
    const sourceType = normalizeSourceType(payload?.sourceType);
    return {
      type,
      path,
      pageTitle: normalizeText(payload?.pageTitle, MAX_PAGE_TITLE_LENGTH, path === "/" ? "Home" : path),
      sourceType,
      sourceHost: normalizeSourceHost(sourceType, payload?.sourceHost),
      ...context
    };
  }

  if (type === "heartbeat") {
    return {
      type,
      path,
      engagedMs: clampInteger(payload?.engagedMs, 0, MAX_ENGAGED_MS),
      scrollPercent: clampInteger(payload?.scrollPercent, 0, 100),
      ...parseVisitContext(payload, true)
    };
  }

  if (type === "engagement") {
    const exitType = normalizeExitType(payload?.exitType);
    const exitTargetType = exitType === "unknown" ? "" : exitType;
    return {
      type,
      path,
      engagedMs: clampInteger(payload?.engagedMs, 0, MAX_ENGAGED_MS),
      scrollPercent: clampInteger(payload?.scrollPercent, 0, 100),
      exited: payload?.exited ? 1 : 0,
      exitType,
      exitTargetType,
      exitTargetValue: exitTargetType
        ? normalizeClickTarget(exitTargetType, payload?.exitTargetValue || "")
        : "",
      ...parseVisitContext(payload)
    };
  }

  if (type === "click") {
    const targetType = String(payload?.targetType || "").trim().toLowerCase();
    const context = parseVisitContext(payload);

    if (context.sessionId && !payload?.clickId) {
      throw new Error("Click identifier is required for visit-linked clicks");
    }

    return {
      type,
      path,
      targetType,
      targetValue: normalizeClickTarget(targetType, payload?.targetValue || ""),
      linkLabel: normalizeText(payload?.linkLabel, MAX_LINK_LABEL_LENGTH),
      clickId: payload?.clickId ? normalizeIdentifier(payload.clickId, "Click identifier") : "",
      pageTitle: normalizeText(payload?.pageTitle, MAX_PAGE_TITLE_LENGTH, path === "/" ? "Home" : path),
      ...context
    };
  }

  throw new Error("Unsupported analytics event type");
}

function parseReportDays(url) {
  const rawValue = url.searchParams.get("days");
  return clampInteger(rawValue || 30, 1, MAX_REPORT_DAYS);
}

function getStatDate() {
  return new Date().toISOString().slice(0, 10);
}

function getSinceDate(days) {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - days + 1);
  return date.toISOString().slice(0, 10);
}

function getSinceTimestamp(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString();
}

async function hashIdentifier(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function toNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function rowList(result) {
  return Array.isArray(result?.results) ? result.results : [];
}

async function getVisitKeys(event) {
  if (!event.sessionId || !event.pageViewId) {
    return null;
  }

  const [sessionId, pageViewId, clickId] = await Promise.all([
    hashIdentifier(event.sessionId),
    hashIdentifier(event.pageViewId),
    event.clickId ? hashIdentifier(event.clickId) : Promise.resolve("")
  ]);

  return { sessionId, pageViewId, clickId };
}

function createDailyPageviewStatement(db, event) {
  return db.prepare(`
    INSERT INTO daily_page_stats (
      stat_date,
      page_path,
      pageviews,
      engagement_visits,
      total_engaged_ms,
      total_scroll_percent,
      exit_count
    ) VALUES (?, ?, 1, 0, 0, 0, 0)
    ON CONFLICT(stat_date, page_path) DO UPDATE SET
      pageviews = pageviews + 1
  `).bind(getStatDate(), event.path);
}

function createDailyEngagementStatement(db, event) {
  return db.prepare(`
    INSERT INTO daily_page_stats (
      stat_date,
      page_path,
      pageviews,
      engagement_visits,
      total_engaged_ms,
      total_scroll_percent,
      exit_count
    ) VALUES (?, ?, 0, 1, ?, ?, ?)
    ON CONFLICT(stat_date, page_path) DO UPDATE SET
      engagement_visits = engagement_visits + 1,
      total_engaged_ms = total_engaged_ms + excluded.total_engaged_ms,
      total_scroll_percent = total_scroll_percent + excluded.total_scroll_percent,
      exit_count = exit_count + excluded.exit_count
  `).bind(getStatDate(), event.path, event.engagedMs, event.scrollPercent, event.exited);
}

function createDailyClickStatement(db, event) {
  return db.prepare(`
    INSERT INTO daily_click_stats (
      stat_date,
      source_path,
      target_type,
      target_value,
      clicks
    ) VALUES (?, ?, ?, ?, 1)
    ON CONFLICT(stat_date, source_path, target_type, target_value) DO UPDATE SET
      clicks = clicks + 1
  `).bind(getStatDate(), event.path, event.targetType, event.targetValue);
}

async function recordPageview(db, event) {
  const receivedAt = new Date().toISOString();
  const keys = await getVisitKeys(event);
  const statements = [createDailyPageviewStatement(db, event)];

  if (keys) {
    statements.push(
      db.prepare(`
        INSERT INTO visit_sessions (
          session_id,
          started_at,
          last_seen_at,
          source_type,
          source_host,
          landing_path,
          landing_title
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          last_seen_at = MAX(last_seen_at, excluded.last_seen_at)
      `).bind(
        keys.sessionId,
        receivedAt,
        receivedAt,
        event.sourceType,
        event.sourceHost,
        event.path,
        event.pageTitle
      ),
      db.prepare(`
        INSERT INTO visit_pageviews (
          page_view_id,
          session_id,
          page_path,
          page_title,
          entered_at,
          last_seen_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(page_view_id) DO UPDATE SET
          last_seen_at = MAX(last_seen_at, excluded.last_seen_at)
      `).bind(
        keys.pageViewId,
        keys.sessionId,
        event.path,
        event.pageTitle,
        receivedAt,
        receivedAt
      )
    );
  }

  await db.batch(statements);
}

async function recordHeartbeat(db, event) {
  const receivedAt = new Date().toISOString();
  const keys = await getVisitKeys(event);

  await db.batch([
    db.prepare(`
      UPDATE visit_sessions
      SET last_seen_at = MAX(last_seen_at, ?)
      WHERE session_id = ?
    `).bind(receivedAt, keys.sessionId),
    db.prepare(`
      UPDATE visit_pageviews
      SET
        last_seen_at = MAX(last_seen_at, ?),
        active_ms = MAX(active_ms, ?),
        max_scroll_percent = MAX(max_scroll_percent, ?)
      WHERE page_view_id = ? AND session_id = ?
    `).bind(receivedAt, event.engagedMs, event.scrollPercent, keys.pageViewId, keys.sessionId)
  ]);
}

async function recordEngagement(db, event) {
  const receivedAt = new Date().toISOString();
  const keys = await getVisitKeys(event);
  const statements = [createDailyEngagementStatement(db, event)];

  if (keys) {
    statements.push(
      db.prepare(`
        UPDATE visit_sessions
        SET last_seen_at = MAX(last_seen_at, ?)
        WHERE session_id = ?
      `).bind(receivedAt, keys.sessionId),
      db.prepare(`
        UPDATE visit_pageviews
        SET
          last_seen_at = MAX(last_seen_at, ?),
          active_ms = MAX(active_ms, ?),
          max_scroll_percent = MAX(max_scroll_percent, ?),
          exit_type = ?,
          exit_target_type = ?,
          exit_target_value = ?
        WHERE page_view_id = ? AND session_id = ?
      `).bind(
        receivedAt,
        event.engagedMs,
        event.scrollPercent,
        event.exitType,
        event.exitTargetType,
        event.exitTargetValue,
        keys.pageViewId,
        keys.sessionId
      )
    );
  }

  await db.batch(statements);
}

async function recordClick(db, event) {
  const receivedAt = new Date().toISOString();
  const keys = await getVisitKeys(event);
  const statements = [createDailyClickStatement(db, event)];

  if (keys && keys.clickId) {
    statements.push(
      db.prepare(`
        INSERT OR IGNORE INTO visit_clicks (
          click_id,
          session_id,
          page_view_id,
          source_path,
          source_title,
          target_type,
          target_value,
          link_label,
          clicked_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        keys.clickId,
        keys.sessionId,
        keys.pageViewId,
        event.path,
        event.pageTitle,
        event.targetType,
        event.targetValue,
        event.linkLabel,
        receivedAt
      ),
      db.prepare(`
        UPDATE visit_sessions
        SET last_seen_at = MAX(last_seen_at, ?)
        WHERE session_id = ?
      `).bind(receivedAt, keys.sessionId)
    );
  }

  await db.batch(statements);
}

function mapVisitPage(row) {
  return {
    pagePath: String(row.page_path || "/"),
    pageTitle: String(row.page_title || row.page_path || "/"),
    enteredAt: String(row.entered_at || ""),
    lastSeenAt: String(row.last_seen_at || ""),
    activeSeconds: Math.round(toNumber(row.active_ms) / 1000),
    maxScrollPercent: toNumber(row.max_scroll_percent),
    exitType: String(row.exit_type || "unknown"),
    exitTargetType: String(row.exit_target_type || ""),
    exitTargetValue: String(row.exit_target_value || "")
  };
}

function mapVisitClick(row) {
  return {
    sourcePath: String(row.source_path || "/"),
    sourceTitle: String(row.source_title || row.source_path || "/"),
    targetType: String(row.target_type || ""),
    targetValue: String(row.target_value || ""),
    linkLabel: String(row.link_label || ""),
    clickedAt: String(row.clicked_at || "")
  };
}

function buildRecentVisits(sessionRows, pageRows, clickRows) {
  const pagesBySession = new Map();
  const clicksBySession = new Map();

  pageRows.forEach(row => {
    const sessionId = String(row.session_id || "");
    const pages = pagesBySession.get(sessionId) || [];
    pages.push(mapVisitPage(row));
    pagesBySession.set(sessionId, pages);
  });

  pagesBySession.forEach(pages => {
    pages.sort((left, right) => left.enteredAt.localeCompare(right.enteredAt));
  });

  clickRows.forEach(row => {
    const sessionId = String(row.session_id || "");
    const clicks = clicksBySession.get(sessionId) || [];
    clicks.push(mapVisitClick(row));
    clicksBySession.set(sessionId, clicks);
  });

  clicksBySession.forEach(clicks => {
    clicks.sort((left, right) => left.clickedAt.localeCompare(right.clickedAt));
  });

  return sessionRows.map(row => {
    const sessionId = String(row.session_id || "");
    const pages = pagesBySession.get(sessionId) || [];
    const clicks = clicksBySession.get(sessionId) || [];
    const lastPage = pages[pages.length - 1] || null;

    return {
      visitId: sessionId.slice(0, 12),
      startedAt: String(row.started_at || ""),
      lastSeenAt: String(row.last_seen_at || ""),
      sourceType: String(row.source_type || "direct"),
      sourceHost: String(row.source_host || ""),
      landingPath: String(row.landing_path || "/"),
      landingTitle: String(row.landing_title || row.landing_path || "/"),
      totalActiveSeconds: pages.reduce((total, page) => total + page.activeSeconds, 0),
      pages,
      clicks,
      exit: lastPage
        ? {
            type: lastPage.exitType,
            targetType: lastPage.exitTargetType,
            targetValue: lastPage.exitTargetValue
          }
        : { type: "unknown", targetType: "", targetValue: "" }
    };
  });
}

async function buildSummaryReport(db, days) {
  const effectiveDays = Math.min(days, RAW_VISIT_RETENTION_DAYS);
  const sinceTimestamp = getSinceTimestamp(effectiveDays);

  const [
    sessionSummary,
    pageSummary,
    clickSummary,
    recentSessionsResult,
    recentPagesResult,
    recentClicksResult,
    sourcesResult,
    topPagesResult,
    topClicksResult
  ] = await Promise.all([
    db.prepare(`
      SELECT COUNT(*) AS visits, MIN(started_at) AS tracking_started_at
      FROM visit_sessions
      WHERE started_at >= ?
    `).bind(sinceTimestamp).first(),
    db.prepare(`
      SELECT COUNT(*) AS pageviews, COALESCE(SUM(active_ms), 0) AS total_active_ms
      FROM visit_pageviews
      WHERE entered_at >= ?
    `).bind(sinceTimestamp).first(),
    db.prepare(`
      SELECT COUNT(*) AS clicks
      FROM visit_clicks
      WHERE clicked_at >= ?
    `).bind(sinceTimestamp).first(),
    db.prepare(`
      SELECT
        session_id,
        started_at,
        last_seen_at,
        source_type,
        source_host,
        landing_path,
        landing_title
      FROM visit_sessions
      WHERE started_at >= ?
      ORDER BY started_at DESC
      LIMIT ?
    `).bind(sinceTimestamp, RECENT_VISIT_LIMIT).all(),
    db.prepare(`
      SELECT
        session_id,
        page_path,
        page_title,
        entered_at,
        last_seen_at,
        active_ms,
        max_scroll_percent,
        exit_type,
        exit_target_type,
        exit_target_value
      FROM visit_pageviews
      WHERE entered_at >= ?
      ORDER BY entered_at DESC
      LIMIT ?
    `).bind(sinceTimestamp, RECENT_VISIT_LIMIT * 10).all(),
    db.prepare(`
      SELECT
        session_id,
        source_path,
        source_title,
        target_type,
        target_value,
        link_label,
        clicked_at
      FROM visit_clicks
      WHERE clicked_at >= ?
      ORDER BY clicked_at DESC
      LIMIT ?
    `).bind(sinceTimestamp, RECENT_VISIT_LIMIT * 10).all(),
    db.prepare(`
      SELECT source_type, source_host, COUNT(*) AS visits
      FROM visit_sessions
      WHERE started_at >= ?
      GROUP BY source_type, source_host
      ORDER BY visits DESC, source_host ASC
      LIMIT ?
    `).bind(sinceTimestamp, REPORT_LIMIT).all(),
    db.prepare(`
      SELECT
        page_path,
        page_title,
        COUNT(*) AS views,
        COALESCE(SUM(active_ms), 0) AS total_active_ms
      FROM visit_pageviews
      WHERE entered_at >= ?
      GROUP BY page_path, page_title
      ORDER BY views DESC, total_active_ms DESC, page_path ASC
      LIMIT ?
    `).bind(sinceTimestamp, REPORT_LIMIT).all(),
    db.prepare(`
      SELECT
        target_type,
        target_value,
        link_label,
        source_path,
        source_title,
        COUNT(*) AS clicks
      FROM visit_clicks
      WHERE clicked_at >= ?
      GROUP BY target_type, target_value, link_label, source_path, source_title
      ORDER BY clicks DESC, target_value ASC
      LIMIT ?
    `).bind(sinceTimestamp, REPORT_LIMIT).all()
  ]);

  const recentSessionRows = rowList(recentSessionsResult);
  const recentSessionIds = new Set(recentSessionRows.map(row => String(row.session_id || "")));
  const recentPageRows = rowList(recentPagesResult).filter(row => recentSessionIds.has(String(row.session_id || "")));
  const recentClickRows = rowList(recentClicksResult).filter(row => recentSessionIds.has(String(row.session_id || "")));

  return {
    days: effectiveDays,
    rawRetentionDays: RAW_VISIT_RETENTION_DAYS,
    sinceTimestamp,
    generatedAt: new Date().toISOString(),
    trackingStartedAt: String(sessionSummary?.tracking_started_at || ""),
    summary: {
      visits: toNumber(sessionSummary?.visits),
      pageviews: toNumber(pageSummary?.pageviews),
      totalActiveSeconds: Math.round(toNumber(pageSummary?.total_active_ms) / 1000),
      clicks: toNumber(clickSummary?.clicks)
    },
    recentVisits: buildRecentVisits(recentSessionRows, recentPageRows, recentClickRows),
    sources: rowList(sourcesResult).map(row => ({
      sourceType: String(row.source_type || "direct"),
      sourceHost: String(row.source_host || ""),
      visits: toNumber(row.visits)
    })),
    topPages: rowList(topPagesResult).map(row => ({
      pagePath: String(row.page_path || "/"),
      pageTitle: String(row.page_title || row.page_path || "/"),
      views: toNumber(row.views),
      totalActiveSeconds: Math.round(toNumber(row.total_active_ms) / 1000)
    })),
    topClicks: rowList(topClicksResult).map(row => ({
      targetType: String(row.target_type || ""),
      targetValue: String(row.target_value || ""),
      linkLabel: String(row.link_label || ""),
      sourcePath: String(row.source_path || "/"),
      sourceTitle: String(row.source_title || row.source_path || "/"),
      clicks: toNumber(row.clicks)
    }))
  };
}

async function cleanupExpiredVisits(db) {
  const cutoff = getSinceTimestamp(RAW_VISIT_RETENTION_DAYS);

  return db.batch([
    db.prepare("DELETE FROM visit_clicks WHERE clicked_at < ?").bind(cutoff),
    db.prepare("DELETE FROM visit_pageviews WHERE entered_at < ?").bind(cutoff),
    db.prepare("DELETE FROM visit_sessions WHERE last_seen_at < ?").bind(cutoff)
  ]);
}

async function handleReportSummary(request, env, origin, allowedOrigin) {
  const authorization = await requireAuthorizedGithubUser(request, env, origin, allowedOrigin);

  if (authorization.response) {
    return authorization.response;
  }

  const report = await buildSummaryReport(env.ANALYTICS_DB, parseReportDays(new URL(request.url)));

  return jsonResponse({
    ok: true,
    actor: authorization.username,
    ...report
  }, 200, origin, allowedOrigin, {
    "Cache-Control": "no-store"
  });
}

export {
  buildRecentVisits,
  buildSummaryReport,
  cleanupExpiredVisits,
  getAllowedOrigin,
  hashIdentifier,
  normalizePath,
  normalizeClickTarget,
  parseEventPayload,
  parseReportDays
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowedOrigin = getAllowedOrigin(env);
    const origin = request.headers.get("Origin") || "";

    if (request.method === "OPTIONS") {
      if (origin !== allowedOrigin) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, {
        headers: buildCorsHeaders(origin, allowedOrigin)
      });
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return jsonResponse({ ok: true }, 200, origin, allowedOrigin);
    }

    if (origin && origin !== allowedOrigin) {
      return jsonResponse({ error: "Origin not allowed" }, 403, origin, allowedOrigin);
    }

    if (!env.ANALYTICS_DB) {
      return jsonResponse({ error: "Analytics database binding is not configured" }, 500, origin, allowedOrigin);
    }

    if (url.pathname === "/api/reports/summary" && request.method === "GET") {
      try {
        return await handleReportSummary(request, env, origin, allowedOrigin);
      } catch (error) {
        return jsonResponse({ error: "Analytics report could not be loaded" }, 502, origin, allowedOrigin, {
          "Cache-Control": "no-store"
        });
      }
    }

    if (url.pathname !== "/api/events" || request.method !== "POST") {
      return new Response("Not Found", { status: 404 });
    }

    if (origin !== allowedOrigin) {
      return jsonResponse({ error: "Origin not allowed" }, 403, origin, allowedOrigin);
    }

    let event;

    try {
      event = parseEventPayload(await request.text());
    } catch (error) {
      return jsonResponse({ error: error.message || "Invalid analytics payload" }, 400, origin, allowedOrigin);
    }

    try {
      if (event.type === "pageview") {
        await recordPageview(env.ANALYTICS_DB, event);
      } else if (event.type === "heartbeat") {
        await recordHeartbeat(env.ANALYTICS_DB, event);
      } else if (event.type === "engagement") {
        await recordEngagement(env.ANALYTICS_DB, event);
      } else if (event.type === "click") {
        await recordClick(env.ANALYTICS_DB, event);
      }
    } catch (error) {
      console.error(JSON.stringify({
        message: "analytics event write failed",
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error)
      }));
      return jsonResponse({ error: "Analytics event could not be recorded" }, 502, origin, allowedOrigin);
    }

    return jsonResponse({ ok: true }, 202, origin, allowedOrigin);
  },

  async scheduled(_controller, env) {
    if (!env.ANALYTICS_DB) {
      throw new Error("Analytics database binding is not configured");
    }

    try {
      await cleanupExpiredVisits(env.ANALYTICS_DB);
    } catch (error) {
      console.error(JSON.stringify({
        message: "analytics retention cleanup failed",
        error: error instanceof Error ? error.message : String(error)
      }));
      throw error;
    }
  }
};
