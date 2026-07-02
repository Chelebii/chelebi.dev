import test from "node:test";
import assert from "node:assert/strict";
import Analytics from "./analytics.js";

const UUIDS = [
  "018f61c2-0b58-7c6a-9f3c-1b9f6e302621",
  "018f61c2-2509-7b48-8e84-16df420e8e51",
  "018f61c2-3395-7860-89fd-eebba06d9db1"
];

function createStorage() {
  const values = new Map();
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    }
  };
}

function createBrowserHarness({ excluded = false, referrer = "https://www.google.com/search?q=private" } = {}) {
  const requests = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const localStorage = createStorage();
  const sessionStorage = createStorage();
  let uuidIndex = 0;

  if (excluded) {
    localStorage.setItem(Analytics.SELF_EXCLUSION_KEY, "1");
  }

  const content = {
    offsetHeight: 1200,
    scrollHeight: 1200,
    getBoundingClientRect() {
      return { top: 120, height: 1200 };
    }
  };
  const body = { scrollTop: 0 };
  const documentElement = { clientHeight: 800, scrollHeight: 1400, scrollTop: 0 };
  const doc = {
    body,
    documentElement,
    referrer,
    title: "New Post · chelebi.dev",
    visibilityState: "visible",
    addEventListener(type, handler) {
      documentListeners.set(type, handler);
    },
    querySelector() {
      return content;
    }
  };
  const win = {
    Blob,
    CHELEBI_ANALYTICS: { endpoint: "https://analytics.example" },
    clearInterval() {},
    crypto: {
      randomUUID() {
        const value = UUIDS[uuidIndex];
        uuidIndex += 1;
        return value;
      }
    },
    document: doc,
    fetch(_url, init) {
      requests.push(JSON.parse(init.body));
      return Promise.resolve(new Response(null, { status: 202 }));
    },
    innerHeight: 800,
    localStorage,
    location: {
      href: "https://chelebi.dev/2026/03/17/new-post.html",
      origin: "https://chelebi.dev",
      pathname: "/2026/03/17/new-post.html"
    },
    navigator: {
      doNotTrack: "0",
      globalPrivacyControl: false,
      sendBeacon() {
        return false;
      }
    },
    scrollY: 0,
    sessionStorage,
    setInterval() {
      return 1;
    },
    addEventListener(type, handler) {
      windowListeners.set(type, handler);
    }
  };

  return { doc, documentListeners, localStorage, requests, sessionStorage, win, windowListeners };
}

function createLink({ href, target = "", label = "" }) {
  const attributes = new Map([
    ["href", href],
    ["target", target],
    ["aria-label", label]
  ]);
  return {
    href,
    nodeType: 1,
    tagName: "A",
    textContent: label,
    getAttribute(name) {
      return attributes.get(name) || "";
    },
    hasAttribute(name) {
      return attributes.has(name);
    }
  };
}

test("normalizePath produces stable page keys", () => {
  assert.equal(Analytics.normalizePath("notes/index.html?draft=1#top"), "/notes");
  assert.equal(Analytics.normalizePath("/"), "/");
});

test("classifySource keeps only the arrival category and host", () => {
  assert.deepEqual(Analytics.classifySource("", "https://chelebi.dev"), {
    sourceType: "direct",
    sourceHost: ""
  });
  assert.deepEqual(Analytics.classifySource("https://chelebi.dev/posts", "https://chelebi.dev"), {
    sourceType: "internal",
    sourceHost: ""
  });
  assert.deepEqual(Analytics.classifySource("https://www.google.com/search?q=secret", "https://chelebi.dev"), {
    sourceType: "search",
    sourceHost: "www.google.com"
  });
  assert.deepEqual(Analytics.classifySource("https://x.com/Chelebi__", "https://chelebi.dev"), {
    sourceType: "referral",
    sourceHost: "x.com"
  });
});

test("getOrCreateSession reuses a recent tab session and rotates expired sessions", () => {
  const harness = createBrowserHarness();
  const first = Analytics.getOrCreateSession(harness.win, 1000);
  const reused = Analytics.getOrCreateSession(harness.win, 2000);
  const rotated = Analytics.getOrCreateSession(harness.win, 2000 + Analytics.SESSION_TIMEOUT_MS + 1);

  assert.equal(first.id, UUIDS[0]);
  assert.equal(reused.id, first.id);
  assert.notEqual(rotated.id, first.id);
});

test("describeClickTarget never stores external paths or query strings", () => {
  const link = createLink({ href: "https://github.com/Chelebii/private?token=secret", label: "GitHub" });
  assert.deepEqual(Analytics.describeClickTarget(link, {
    href: "https://chelebi.dev/",
    origin: "https://chelebi.dev"
  }), {
    targetType: "external",
    targetValue: "github.com"
  });
});

test("self-excluded browsers do not start analytics", () => {
  const harness = createBrowserHarness({ excluded: true });
  assert.equal(Analytics.start(harness.win, harness.doc), null);
  assert.equal(harness.requests.length, 0);
});

test("tracker links pageviews, clicks and known same-tab exits to one visit", () => {
  const harness = createBrowserHarness();
  const tracker = Analytics.start(harness.win, harness.doc);
  const link = createLink({ href: "https://github.com/Chelebii", label: "My GitHub profile" });

  harness.documentListeners.get("click")({
    altKey: false,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    target: link
  });
  harness.windowListeners.get("pagehide")();

  const clickEvent = harness.requests.find(item => item.type === "click");
  const engagementEvent = harness.requests.find(item => item.type === "engagement");

  assert.equal(harness.requests[0].type, "pageview");
  assert.equal(harness.requests[0].sourceType, "search");
  assert.equal(harness.requests[0].sourceHost, "www.google.com");
  assert.equal(clickEvent.sessionId, tracker.sessionId);
  assert.equal(clickEvent.targetValue, "github.com");
  assert.equal(engagementEvent.exitType, "external");
  assert.equal(engagementEvent.exitTargetValue, "github.com");
});

test("new-tab outbound clicks are recorded without claiming they caused the exit", () => {
  const harness = createBrowserHarness();
  Analytics.start(harness.win, harness.doc);
  const link = createLink({ href: "https://github.com/Chelebii", target: "_blank", label: "GitHub" });

  harness.documentListeners.get("click")({
    altKey: false,
    button: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    target: link
  });
  harness.windowListeners.get("pagehide")();

  const clickEvent = harness.requests.find(item => item.type === "click");
  const engagementEvent = harness.requests.find(item => item.type === "engagement");

  assert.equal(clickEvent.targetValue, "github.com");
  assert.equal(engagementEvent.exitType, "unknown");
});
