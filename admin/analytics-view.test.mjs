import test from "node:test";
import assert from "node:assert/strict";
import AnalyticsView from "./analytics-view.js";

function createReport() {
  return {
    days: 30,
    rawRetentionDays: 30,
    generatedAt: "2026-07-01T14:34:00.000Z",
    summary: {
      visits: 2,
      pageviews: 3,
      totalActiveSeconds: 250,
      clicks: 1
    },
    recentVisits: [
      {
        visitId: "session-a",
        startedAt: "2026-07-01T14:32:00.000Z",
        lastSeenAt: "2026-07-01T14:33:42.000Z",
        sourceType: "search",
        sourceHost: "google.com",
        landingPath: "/new-post.html",
        landingTitle: "New Post",
        totalActiveSeconds: 102,
        pages: [
          {
            pagePath: "/new-post.html",
            pageTitle: "New Post",
            enteredAt: "2026-07-01T14:32:00.000Z",
            activeSeconds: 102,
            exitType: "external"
          }
        ],
        clicks: [
          {
            sourcePath: "/new-post.html",
            sourceTitle: "New Post",
            targetType: "external",
            targetValue: "github.com",
            linkLabel: "GitHub",
            clickedAt: "2026-07-01T14:33:40.000Z"
          }
        ],
        exit: {
          type: "external",
          targetType: "external",
          targetValue: "github.com"
        }
      }
    ],
    sources: [
      { sourceType: "search", sourceHost: "google.com", visits: 1 },
      { sourceType: "direct", sourceHost: "", visits: 1 }
    ],
    topPages: [
      { pagePath: "/new-post.html", pageTitle: "New Post", views: 1, totalActiveSeconds: 102 }
    ],
    topClicks: [
      {
        targetType: "external",
        targetValue: "github.com",
        linkLabel: "GitHub",
        sourcePath: "/new-post.html",
        sourceTitle: "New Post",
        clicks: 1
      }
    ]
  };
}

test("formatDuration keeps low-traffic totals readable", () => {
  assert.equal(AnalyticsView.formatDuration(0), "0s");
  assert.equal(AnalyticsView.formatDuration(102), "1m 42s");
  assert.equal(AnalyticsView.formatDuration(3720), "1h 2m");
});

test("formatVisitTime uses the configured London display timezone", () => {
  assert.deepEqual(
    AnalyticsView.formatVisitTime("2026-07-01T13:32:00.000Z", "2026-07-01T15:00:00.000Z"),
    { dayLabel: "Today", timeLabel: "14:32" }
  );
});

test("renderReport prioritizes absolute visit activity", () => {
  const rendered = AnalyticsView.renderReport(createReport());

  assert.match(rendered.summaryHtml, /Visits/);
  assert.match(rendered.summaryHtml, /Active time/);
  assert.match(rendered.recentVisitsHtml, /google\.com/);
  assert.match(rendered.recentVisitsHtml, /New Post/);
  assert.match(rendered.recentVisitsHtml, /1m 42s/);
  assert.match(rendered.recentVisitsHtml, /Exited to github\.com/);
  assert.match(rendered.topClicksHtml, /From New Post/);
});

test("renderReport escapes all report-provided text", () => {
  const report = createReport();
  report.recentVisits[0].landingTitle = '<img src=x onerror="alert(1)">';
  report.topClicks[0].linkLabel = "<script>alert(1)</script>";
  const rendered = AnalyticsView.renderReport(report);

  assert.doesNotMatch(rendered.recentVisitsHtml, /<img/);
  assert.match(rendered.recentVisitsHtml, /&lt;img/);
  assert.doesNotMatch(rendered.topClicksHtml, /<script>/);
  assert.match(rendered.topClicksHtml, /&lt;script&gt;/);
});

test("empty reports explain when detailed tracking begins", () => {
  const rendered = AnalyticsView.renderReport({
    days: 7,
    rawRetentionDays: 30,
    generatedAt: "2026-07-01T15:00:00.000Z",
    summary: {},
    recentVisits: [],
    sources: [],
    topPages: [],
    topClicks: []
  });

  assert.match(rendered.recentVisitsHtml, /No detailed visits yet/);
  assert.match(rendered.recentVisitsHtml, /updated tracker is deployed/);
  assert.equal(rendered.rangeLabel, "Last 7 days");
});
