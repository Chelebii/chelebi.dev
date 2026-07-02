import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  buildSummaryReport,
  cleanupExpiredVisits,
  normalizePath,
  parseEventPayload,
  parseReportDays
} from "./analytics.js";

const SESSION_ID = "018f61c2-0b58-7c6a-9f3c-1b9f6e302621";
const PAGE_VIEW_ID = "018f61c2-2509-7b48-8e84-16df420e8e51";
const CLICK_ID = "018f61c2-3395-7860-89fd-eebba06d9db1";

function createEventsDbMock() {
  const calls = [];

  return {
    calls,
    prepare(sql) {
      return {
        sql,
        bind(...params) {
          return { sql, params };
        }
      };
    },
    async batch(statements) {
      calls.push(...statements);
      return statements.map(() => ({ success: true }));
    }
  };
}

function createReportingDbMock() {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          return {
            async first() {
              if (sql.includes("COUNT(*) AS visits")) {
                return {
                  visits: 2,
                  tracking_started_at: "2026-07-01T09:11:00.000Z"
                };
              }

              if (sql.includes("COUNT(*) AS pageviews")) {
                return {
                  pageviews: 3,
                  total_active_ms: 250000
                };
              }

              if (sql.includes("COUNT(*) AS clicks")) {
                return { clicks: 2 };
              }

              throw new Error(`Unexpected first() SQL: ${sql}`);
            },
            async all() {
              if (sql.includes("FROM visit_sessions") && sql.includes("ORDER BY started_at DESC")) {
                return {
                  results: [
                    {
                      session_id: "session-a",
                      started_at: "2026-07-01T14:32:00.000Z",
                      last_seen_at: "2026-07-01T14:33:42.000Z",
                      source_type: "search",
                      source_host: "google.com",
                      landing_path: "/2026/03/17/new-post.html",
                      landing_title: "New Post"
                    },
                    {
                      session_id: "session-b",
                      started_at: "2026-07-01T09:11:00.000Z",
                      last_seen_at: "2026-07-01T09:14:05.000Z",
                      source_type: "direct",
                      source_host: "",
                      landing_path: "/",
                      landing_title: "Home"
                    }
                  ]
                };
              }

              if (sql.includes("FROM visit_pageviews") && sql.includes("ORDER BY entered_at DESC")) {
                return {
                  results: [
                    {
                      session_id: "session-b",
                      page_path: "/",
                      page_title: "Home",
                      entered_at: "2026-07-01T09:11:00.000Z",
                      last_seen_at: "2026-07-01T09:13:17.000Z",
                      active_ms: 137000,
                      max_scroll_percent: 100,
                      exit_type: "internal",
                      exit_target_type: "internal",
                      exit_target_value: "/2026/03/10/starting-this-journey.html"
                    },
                    {
                      session_id: "session-b",
                      page_path: "/2026/03/10/starting-this-journey.html",
                      page_title: "Starting This Journey",
                      entered_at: "2026-07-01T09:13:18.000Z",
                      last_seen_at: "2026-07-01T09:14:05.000Z",
                      active_ms: 47000,
                      max_scroll_percent: 82,
                      exit_type: "unknown",
                      exit_target_type: "",
                      exit_target_value: ""
                    },
                    {
                      session_id: "session-a",
                      page_path: "/2026/03/17/new-post.html",
                      page_title: "New Post",
                      entered_at: "2026-07-01T14:32:00.000Z",
                      last_seen_at: "2026-07-01T14:33:42.000Z",
                      active_ms: 66000,
                      max_scroll_percent: 91,
                      exit_type: "external",
                      exit_target_type: "external",
                      exit_target_value: "github.com"
                    }
                  ]
                };
              }

              if (sql.includes("FROM visit_clicks") && sql.includes("ORDER BY clicked_at DESC")) {
                return {
                  results: [
                    {
                      session_id: "session-a",
                      source_path: "/2026/03/17/new-post.html",
                      source_title: "New Post",
                      target_type: "external",
                      target_value: "github.com",
                      link_label: "My GitHub profile",
                      clicked_at: "2026-07-01T14:33:40.000Z"
                    }
                  ]
                };
              }

              if (sql.includes("GROUP BY source_type, source_host")) {
                return {
                  results: [
                    { source_type: "direct", source_host: "", visits: 1 },
                    { source_type: "search", source_host: "google.com", visits: 1 }
                  ]
                };
              }

              if (sql.includes("GROUP BY page_path, page_title")) {
                return {
                  results: [
                    {
                      page_path: "/2026/03/17/new-post.html",
                      page_title: "New Post",
                      views: 1,
                      total_active_ms: 66000
                    }
                  ]
                };
              }

              if (sql.includes("GROUP BY target_type, target_value")) {
                return {
                  results: [
                    {
                      target_type: "external",
                      target_value: "github.com",
                      link_label: "My GitHub profile",
                      source_path: "/2026/03/17/new-post.html",
                      source_title: "New Post",
                      clicks: 1
                    }
                  ]
                };
              }

              throw new Error(`Unexpected all() SQL: ${sql} with params ${JSON.stringify(params)}`);
            }
          };
        }
      };
    }
  };
}

function createEventRequest(payload, includeOrigin = true) {
  const headers = {
    "Content-Type": "text/plain;charset=UTF-8"
  };

  if (includeOrigin) {
    headers.Origin = "https://chelebi.dev";
  }

  return new Request("https://worker.example/api/events", {
    method: "POST",
    headers,
    body: JSON.stringify(payload)
  });
}

test("normalizePath trims trailing slashes and index pages", () => {
  assert.equal(normalizePath("/"), "/");
  assert.equal(normalizePath("/notes/"), "/notes");
  assert.equal(normalizePath("/privacy/index.html"), "/privacy");
});

test("parseReportDays clamps to a safe range", () => {
  const url = new URL("https://worker.example/api/reports/summary?days=9999");
  assert.equal(parseReportDays(url), 365);
});

test("visit payloads normalize source and session context", () => {
  const event = parseEventPayload(JSON.stringify({
    type: "pageview",
    path: "/notes/",
    pageTitle: "  Notes\nArchive  ",
    sourceType: "search",
    sourceHost: "HTTPS://Google.com/search?q=private",
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  }));

  assert.equal(event.path, "/notes");
  assert.equal(event.pageTitle, "Notes Archive");
  assert.equal(event.sourceType, "search");
  assert.equal(event.sourceHost, "google.com");
  assert.equal(event.sessionId, SESSION_ID);
});

test("visit-linked clicks require an idempotency identifier", () => {
  assert.throws(() => parseEventPayload(JSON.stringify({
    type: "click",
    path: "/",
    targetType: "external",
    targetValue: "github.com",
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  })), /Click identifier is required/);
});

test("pageview events write aggregate and hashed visit records", async () => {
  const db = createEventsDbMock();
  const response = await worker.fetch(createEventRequest({
    type: "pageview",
    path: "/notes/",
    pageTitle: "Notes",
    sourceType: "search",
    sourceHost: "google.com",
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  }), {
    ALLOWED_ORIGIN: "https://chelebi.dev",
    ANALYTICS_DB: db
  });

  assert.equal(response.status, 202);
  assert.equal(db.calls.length, 3);
  assert.match(db.calls[0].sql, /daily_page_stats/);
  assert.match(db.calls[1].sql, /visit_sessions/);
  assert.match(db.calls[2].sql, /visit_pageviews/);
  assert.match(db.calls[1].params[0], /^[0-9a-f]{64}$/);
  assert.notEqual(db.calls[1].params[0], SESSION_ID);
});

test("heartbeat updates cumulative active time without aggregate inflation", async () => {
  const db = createEventsDbMock();
  const response = await worker.fetch(createEventRequest({
    type: "heartbeat",
    path: "/notes",
    engagedMs: 15000,
    scrollPercent: 62,
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  }), {
    ALLOWED_ORIGIN: "https://chelebi.dev",
    ANALYTICS_DB: db
  });

  assert.equal(response.status, 202);
  assert.equal(db.calls.length, 2);
  assert.match(db.calls[1].sql, /active_ms = MAX/);
  assert.equal(db.calls[1].params[1], 15000);
  assert.equal(db.calls[1].params[2], 62);
});

test("engagement events are clamped and store known exits", async () => {
  const db = createEventsDbMock();
  const response = await worker.fetch(createEventRequest({
    type: "engagement",
    path: "/privacy/",
    engagedMs: 999999999,
    scrollPercent: 220,
    exited: true,
    exitType: "external",
    exitTargetValue: "https://github.com/Chelebii",
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  }), {
    ALLOWED_ORIGIN: "https://chelebi.dev",
    ANALYTICS_DB: db
  });

  assert.equal(response.status, 202);
  assert.equal(db.calls.length, 3);
  assert.equal(db.calls[0].params[2], 1800000);
  assert.equal(db.calls[0].params[3], 100);
  assert.equal(db.calls[2].params[3], "external");
  assert.equal(db.calls[2].params[5], "github.com");
});

test("click events store the source, target and safe label", async () => {
  const db = createEventsDbMock();
  const response = await worker.fetch(createEventRequest({
    type: "click",
    path: "/",
    pageTitle: "Home",
    targetType: "external",
    targetValue: "github.com",
    linkLabel: "  My GitHub\nprofile ",
    clickId: CLICK_ID,
    sessionId: SESSION_ID,
    pageViewId: PAGE_VIEW_ID
  }), {
    ALLOWED_ORIGIN: "https://chelebi.dev",
    ANALYTICS_DB: db
  });

  assert.equal(response.status, 202);
  assert.equal(db.calls.length, 3);
  assert.match(db.calls[1].sql, /visit_clicks/);
  assert.equal(db.calls[1].params[7], "My GitHub profile");
});

test("event endpoint rejects requests without the site origin", async () => {
  const db = createEventsDbMock();
  const response = await worker.fetch(createEventRequest({
    type: "pageview",
    path: "/"
  }, false), {
    ALLOWED_ORIGIN: "https://chelebi.dev",
    ANALYTICS_DB: db
  });

  assert.equal(response.status, 403);
  assert.equal(db.calls.length, 0);
});

test("buildSummaryReport returns low-traffic visit sections", async () => {
  const report = await buildSummaryReport(createReportingDbMock(), 30);

  assert.equal(report.days, 30);
  assert.equal(report.rawRetentionDays, 30);
  assert.equal(report.summary.visits, 2);
  assert.equal(report.summary.pageviews, 3);
  assert.equal(report.summary.totalActiveSeconds, 250);
  assert.equal(report.recentVisits[0].landingTitle, "New Post");
  assert.equal(report.recentVisits[1].pages.length, 2);
  assert.equal(report.recentVisits[1].totalActiveSeconds, 184);
  assert.equal(report.recentVisits[1].exit.type, "unknown");
  assert.equal(report.sources.length, 2);
  assert.equal(report.topPages[0].pageTitle, "New Post");
  assert.equal(report.topClicks[0].targetValue, "github.com");
});

test("retention cleanup deletes child records before expired sessions", async () => {
  const db = createEventsDbMock();
  await cleanupExpiredVisits(db);

  assert.equal(db.calls.length, 3);
  assert.match(db.calls[0].sql, /DELETE FROM visit_clicks/);
  assert.match(db.calls[1].sql, /DELETE FROM visit_pageviews/);
  assert.match(db.calls[2].sql, /DELETE FROM visit_sessions/);
  assert.match(db.calls[0].params[0], /^\d{4}-\d{2}-\d{2}T/);
});

test("report endpoint requires an authorized GitHub user", async () => {
  const originalFetch = global.fetch;
  global.fetch = async url => {
    if (String(url) === "https://api.github.com/user") {
      return new Response(JSON.stringify({ login: "Chelebii" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const request = new Request("https://worker.example/api/reports/summary?days=7", {
      method: "GET",
      headers: {
        Origin: "https://chelebi.dev",
        Authorization: "Bearer gh-token"
      }
    });

    const response = await worker.fetch(request, {
      ALLOWED_ORIGIN: "https://chelebi.dev",
      ALLOWED_GITHUB_USERNAME: "Chelebii",
      ANALYTICS_DB: createReportingDbMock()
    });
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.ok, true);
    assert.equal(payload.actor, "Chelebii");
    assert.equal(payload.summary.visits, 2);
    assert.equal(payload.recentVisits.length, 2);
  } finally {
    global.fetch = originalFetch;
  }
});
