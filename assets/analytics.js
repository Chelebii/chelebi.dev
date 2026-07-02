(function (root, factory) {
  const analytics = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = analytics;
    return;
  }

  root.ChelebiAnalytics = analytics;
  analytics.start(root, root.document);
}(typeof self !== "undefined" ? self : this, function () {
  const SELF_EXCLUSION_KEY = "chelebi.analytics.exclude.v1";
  const SESSION_STORAGE_KEY = "chelebi.analytics.session.v1";
  const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
  const IDLE_TIMEOUT_MS = 60 * 1000;
  const TICK_INTERVAL_MS = 5000;
  const HEARTBEAT_INTERVAL_MS = 15000;
  const NAVIGATION_WINDOW_MS = 10000;
  const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const SEARCH_HOST_PATTERN = /(^|\.)(google\.|bing\.com$|duckduckgo\.com$|search\.yahoo\.com$)/i;

  function readStorage(storage, key) {
    try {
      return storage ? storage.getItem(key) : null;
    } catch (error) {
      return null;
    }
  }

  function writeStorage(storage, key, value) {
    try {
      if (storage) {
        storage.setItem(key, value);
      }
      return true;
    } catch (error) {
      return false;
    }
  }

  function shouldSkipAnalytics(win) {
    const navigatorObject = win.navigator || {};
    const doNotTrack = navigatorObject.doNotTrack || win.doNotTrack || navigatorObject.msDoNotTrack;
    return navigatorObject.globalPrivacyControl === true
      || doNotTrack === "1"
      || doNotTrack === "yes"
      || readStorage(win.localStorage, SELF_EXCLUSION_KEY) === "1";
  }

  function normalizePath(path) {
    let value = String(path || "/").trim();

    if (!value || value === "/") {
      return "/";
    }

    value = value.replace(/\\/g, "/").split("#")[0].split("?")[0].replace(/\/{2,}/g, "/");

    if (!value.startsWith("/")) {
      value = "/" + value;
    }

    if (value.slice(-11) === "/index.html") {
      value = value.slice(0, -11) || "/";
    }

    if (value.length > 1 && value.endsWith("/")) {
      value = value.slice(0, -1);
    }

    return value || "/";
  }

  function clampNumber(value, min, max) {
    const numeric = Math.round(Number(value) || 0);
    return Math.max(min, Math.min(max, numeric));
  }

  function normalizeLabel(value, maxLength) {
    return String(value || "")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLength);
  }

  function createUuid(win) {
    const cryptoObject = win.crypto;

    if (!cryptoObject) {
      return "";
    }

    if (typeof cryptoObject.randomUUID === "function") {
      return cryptoObject.randomUUID();
    }

    if (typeof cryptoObject.getRandomValues !== "function") {
      return "";
    }

    const bytes = new Uint8Array(16);
    cryptoObject.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0"));
    return [
      hex.slice(0, 4).join(""),
      hex.slice(4, 6).join(""),
      hex.slice(6, 8).join(""),
      hex.slice(8, 10).join(""),
      hex.slice(10, 16).join("")
    ].join("-");
  }

  function getOrCreateSession(win, now) {
    const currentTime = Number(now) || Date.now();
    const rawValue = readStorage(win.sessionStorage, SESSION_STORAGE_KEY);

    if (rawValue) {
      try {
        const stored = JSON.parse(rawValue);
        const lastSeenAt = Number(stored.lastSeenAt || 0);

        if (UUID_PATTERN.test(String(stored.id || ""))
          && currentTime >= lastSeenAt
          && currentTime - lastSeenAt <= SESSION_TIMEOUT_MS) {
          const existing = { id: stored.id, startedAt: Number(stored.startedAt || currentTime), lastSeenAt: currentTime };
          writeStorage(win.sessionStorage, SESSION_STORAGE_KEY, JSON.stringify(existing));
          return existing;
        }
      } catch (error) {
      }
    }

    const id = createUuid(win);

    if (!id) {
      return null;
    }

    const session = { id, startedAt: currentTime, lastSeenAt: currentTime };
    writeStorage(win.sessionStorage, SESSION_STORAGE_KEY, JSON.stringify(session));
    return session;
  }

  function classifySource(referrer, currentOrigin) {
    const value = String(referrer || "").trim();

    if (!value) {
      return { sourceType: "direct", sourceHost: "" };
    }

    try {
      const url = new URL(value, currentOrigin);

      if (url.origin === currentOrigin) {
        return { sourceType: "internal", sourceHost: "" };
      }

      const sourceHost = url.hostname.toLowerCase();
      return {
        sourceType: SEARCH_HOST_PATTERN.test(sourceHost) ? "search" : "referral",
        sourceHost
      };
    } catch (error) {
      return { sourceType: "direct", sourceHost: "" };
    }
  }

  function currentScrollPercent(win, doc) {
    const docElement = doc.documentElement;
    const body = doc.body;
    const content = doc.querySelector("article, .content-table-wrapper") || docElement;
    const viewportHeight = win.innerHeight || docElement.clientHeight || 0;
    const scrollTop = win.scrollY || docElement.scrollTop || body.scrollTop || 0;
    const contentRect = typeof content.getBoundingClientRect === "function"
      ? content.getBoundingClientRect()
      : { top: 0, height: 0 };
    const contentTop = scrollTop + Number(contentRect.top || 0);
    const contentHeight = Math.max(
      Number(content.scrollHeight || 0),
      Number(content.offsetHeight || 0),
      Number(contentRect.height || 0),
      1
    );
    const visibleBottom = scrollTop + viewportHeight;
    return clampNumber(((visibleBottom - contentTop) / contentHeight) * 100, 0, 100);
  }

  function getClosestLink(target, doc) {
    let node = target;

    while (node && node !== doc.body) {
      if (node.nodeType === 1 && node.tagName === "A" && node.hasAttribute("href")) {
        return node;
      }
      node = node.parentNode;
    }

    return null;
  }

  function describeClickTarget(link, currentLocation) {
    const href = String(link.getAttribute("href") || "").trim();

    if (!href || href.charAt(0) === "#") {
      return null;
    }

    if (/^mailto:/i.test(href)) {
      return { targetType: "mailto", targetValue: "mailto" };
    }

    if (/^(javascript:|data:|blob:|tel:)/i.test(href)) {
      return null;
    }

    try {
      const url = new URL(link.href || href, currentLocation.href);

      if (url.origin === currentLocation.origin) {
        return { targetType: "internal", targetValue: normalizePath(url.pathname) };
      }

      if (!url.hostname) {
        return null;
      }

      return { targetType: "external", targetValue: url.hostname.toLowerCase() };
    } catch (error) {
      return null;
    }
  }

  function getLinkLabel(link) {
    return normalizeLabel(
      link.getAttribute("data-analytics-label")
        || link.getAttribute("aria-label")
        || link.textContent,
      100
    );
  }

  function isSameContextNavigation(event, link) {
    const target = String(link.getAttribute("target") || "").toLowerCase();
    return target !== "_blank"
      && !event.metaKey
      && !event.ctrlKey
      && !event.shiftKey
      && !event.altKey
      && (event.button === undefined || event.button === 0);
  }

  function start(win, doc) {
    const config = win.CHELEBI_ANALYTICS || {};
    const endpoint = String(config.endpoint || "").trim().replace(/\/+$/, "");

    if (!endpoint || !doc || shouldSkipAnalytics(win)) {
      return null;
    }

    const session = getOrCreateSession(win, Date.now());
    const pageViewId = createUuid(win);

    if (!session || !pageViewId) {
      return null;
    }

    const eventsUrl = endpoint + "/api/events";
    const pagePath = normalizePath(win.location.pathname || "/");
    const pageTitle = normalizeLabel(doc.title || pagePath, 140) || pagePath;
    const source = classifySource(doc.referrer, win.location.origin);
    let engagedMs = 0;
    let maxScrollPercent = 0;
    let lastTickAt = Date.now();
    let lastInteractionAt = lastTickAt;
    let lastHeartbeatAt = 0;
    let lastNavigation = null;
    let didFlush = false;

    function touchSession(now) {
      session.lastSeenAt = now;
      writeStorage(win.sessionStorage, SESSION_STORAGE_KEY, JSON.stringify(session));
    }

    function send(payload, useBeacon) {
      const body = JSON.stringify(payload);

      if (useBeacon && win.navigator && typeof win.navigator.sendBeacon === "function") {
        try {
          const blob = new win.Blob([body], { type: "text/plain;charset=UTF-8" });
          if (win.navigator.sendBeacon(eventsUrl, blob)) {
            return;
          }
        } catch (error) {
        }
      }

      if (typeof win.fetch === "function") {
        win.fetch(eventsUrl, {
          method: "POST",
          mode: "cors",
          credentials: "omit",
          keepalive: true,
          headers: { "Content-Type": "text/plain;charset=UTF-8" },
          body
        }).catch(function () {
          return undefined;
        });
      }
    }

    function updateScrollDepth() {
      maxScrollPercent = Math.max(maxScrollPercent, currentScrollPercent(win, doc));
    }

    function markInteraction() {
      const now = Date.now();
      lastInteractionAt = now;
      touchSession(now);
      updateScrollDepth();
    }

    function tick(allowHeartbeat = true) {
      const now = Date.now();
      const elapsed = Math.max(0, Math.min(now - lastTickAt, TICK_INTERVAL_MS * 2));

      if (doc.visibilityState === "visible" && now - lastInteractionAt <= IDLE_TIMEOUT_MS) {
        engagedMs += elapsed;
      }

      lastTickAt = now;
      updateScrollDepth();

      if (allowHeartbeat && now - lastHeartbeatAt >= HEARTBEAT_INTERVAL_MS && engagedMs > 0) {
        lastHeartbeatAt = now;
        touchSession(now);
        send({
          type: "heartbeat",
          sessionId: session.id,
          pageViewId,
          path: pagePath,
          engagedMs,
          scrollPercent: maxScrollPercent
        }, false);
      }
    }

    function flushEngagement() {
      if (didFlush) {
        return;
      }

      didFlush = true;
      tick(false);
      const now = Date.now();
      const knownNavigation = lastNavigation && now - lastNavigation.at <= NAVIGATION_WINDOW_MS
        ? lastNavigation
        : { type: "unknown", value: "" };
      touchSession(now);
      send({
        type: "engagement",
        sessionId: session.id,
        pageViewId,
        path: pagePath,
        engagedMs,
        scrollPercent: maxScrollPercent,
        exited: true,
        exitType: knownNavigation.type,
        exitTargetValue: knownNavigation.value
      }, true);
      win.clearInterval(timerId);
    }

    function handleVisibilityChange() {
      tick();
      lastTickAt = Date.now();
    }

    function handleClick(event) {
      const link = getClosestLink(event.target, doc);

      if (!link) {
        return;
      }

      const target = describeClickTarget(link, win.location);

      if (!target) {
        return;
      }

      markInteraction();
      send({
        type: "click",
        clickId: createUuid(win),
        sessionId: session.id,
        pageViewId,
        path: pagePath,
        pageTitle,
        targetType: target.targetType,
        targetValue: target.targetValue,
        linkLabel: getLinkLabel(link)
      }, true);

      if (isSameContextNavigation(event, link)) {
        lastNavigation = { type: target.targetType, value: target.targetValue, at: Date.now() };
      }
    }

    doc.addEventListener("visibilitychange", handleVisibilityChange);
    doc.addEventListener("pointerdown", markInteraction, { passive: true });
    doc.addEventListener("keydown", markInteraction);
    doc.addEventListener("touchstart", markInteraction, { passive: true });
    doc.addEventListener("click", handleClick);
    win.addEventListener("scroll", markInteraction, { passive: true });
    win.addEventListener("pagehide", flushEngagement);
    win.addEventListener("beforeunload", flushEngagement);

    updateScrollDepth();
    touchSession(Date.now());
    send({
      type: "pageview",
      sessionId: session.id,
      pageViewId,
      path: pagePath,
      pageTitle,
      sourceType: source.sourceType,
      sourceHost: source.sourceHost
    }, false);

    const timerId = win.setInterval(tick, TICK_INTERVAL_MS);

    return {
      flush: flushEngagement,
      pageViewId,
      sessionId: session.id,
      stop() {
        win.clearInterval(timerId);
      }
    };
  }

  return {
    HEARTBEAT_INTERVAL_MS,
    SELF_EXCLUSION_KEY,
    SESSION_STORAGE_KEY,
    SESSION_TIMEOUT_MS,
    classifySource,
    createUuid,
    describeClickTarget,
    getOrCreateSession,
    normalizePath,
    shouldSkipAnalytics,
    start
  };
}));
