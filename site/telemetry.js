(function () {
  "use strict";

  var root = window;
  var config = root.THIENUY_TELEMETRY_CONFIG || {};
  var alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  var maximumQueueLength = 20;
  var allowedTagKeys = {
    method: true,
    httpStatus: true,
    jobName: true,
    studentId: true,
    classId: true,
    invoiceId: true,
  };
  var queue = [];
  var seen = typeof WeakMap === "function" ? new WeakMap() : null;
  var flushPromise = null;
  var databasePromise = null;
  var loadedPromise = null;

  function safeText(value, maximumLength) {
    if (typeof value !== "string") return "";
    var sanitized = value.slice(0, maximumLength);
    var patterns = [
      /postgres(?:ql)?:\/\/[^\s"')]+/gi,
      /bearer\s+[a-z0-9._~+/=-]+/gi,
      /(?:password|otp|authorization|api[_-]?key|token|cookie|csrf)\s*[:=]\s*[^\s,;)&]+/gi,
      /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
      /(?<!\d)(?:\+?84|0)\d{9,10}(?!\d)/g,
    ];
    for (var index = 0; index < patterns.length; index += 1) {
      sanitized = sanitized.replace(patterns[index], "[REDACTED]");
    }
    return sanitized;
  }

  function propertyText(value, property, maximumLength) {
    try {
      return safeText(value && value[property], maximumLength);
    } catch (_error) {
      return "";
    }
  }

  function safeRoute(value) {
    var route = safeText(value, 512);
    if (!route) return undefined;
    route = route.split(/[?#]/, 1)[0];
    return route.charAt(0) === "/" ? route : undefined;
  }

  function safeTags(value) {
    if (!value || typeof value !== "object") return undefined;
    var result = {};
    var keys;
    try {
      keys = Object.keys(value);
    } catch (_error) {
      return undefined;
    }
    for (var index = 0; index < keys.length; index += 1) {
      var key = keys[index];
      if (!allowedTagKeys[key]) continue;
      var tagValue;
      try {
        tagValue = value[key];
      } catch (_error) {
        continue;
      }
      if (typeof tagValue === "string") result[key] = safeText(tagValue, 128);
    }
    return Object.keys(result).length ? result : undefined;
  }

  function configurationIsValid() {
    if (!config || config.enabled !== true) return false;
    if (typeof config.ingestUrl !== "string" || typeof config.projectKey !== "string" || typeof config.release !== "string") return false;
    var endpoint = /^https:\/\/[^\/?#\s]+\/api\/v1\/ingest\/browser$/.test(config.ingestUrl);
    if (endpoint && /[@\s]/.test(config.ingestUrl)) endpoint = false;
    return endpoint &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(config.projectKey) &&
      /^[a-f0-9]{40}$/i.test(config.release);
  }

  function encodeNumber(value, length) {
    var result = "";
    var remaining = Math.max(0, Math.floor(value));
    for (var index = 0; index < length; index += 1) {
      result = alphabet.charAt(remaining % 32) + result;
      remaining = Math.floor(remaining / 32);
    }
    return result;
  }

  function createEventId() {
    var bytes = new Uint8Array(16);
    try {
      var source = root.crypto || (typeof crypto !== "undefined" ? crypto : undefined);
      if (source && typeof source.getRandomValues === "function") source.getRandomValues(bytes);
      else for (var index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    } catch (_error) {
      for (var fallbackIndex = 0; fallbackIndex < bytes.length; fallbackIndex += 1) bytes[fallbackIndex] = Math.floor(Math.random() * 256);
    }
    var random = "";
    for (var randomIndex = 0; randomIndex < bytes.length; randomIndex += 1) random += alphabet.charAt(bytes[randomIndex] % 32);
    return "EVT_" + encodeNumber(Date.now(), 10) + random;
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    if (!root.indexedDB || typeof root.indexedDB.open !== "function") {
      databasePromise = Promise.resolve(null);
      return databasePromise;
    }
    databasePromise = new Promise(function (resolve) {
      try {
        var request = root.indexedDB.open("thienuy-public-telemetry", 1);
        request.onupgradeneeded = function () {
          if (!request.result.objectStoreNames.contains("events")) request.result.createObjectStore("events", { keyPath: "eventId" });
        };
        request.onsuccess = function () { resolve(request.result); };
        request.onerror = function () { resolve(null); };
        request.onblocked = function () { resolve(null); };
      } catch (_error) {
        resolve(null);
      }
    });
    return databasePromise;
  }

  function persist(event) {
    return openDatabase().then(function (database) {
      if (!database) return;
      try {
        var transaction = database.transaction("events", "readwrite");
        transaction.objectStore("events").put(event);
      } catch (_error) {
        // Memory delivery remains the source of truth when IndexedDB is unavailable.
      }
    }).catch(function () { return undefined; });
  }

  function removePersisted(eventId) {
    return openDatabase().then(function (database) {
      if (!database) return;
      try {
        var transaction = database.transaction("events", "readwrite");
        transaction.objectStore("events").delete(eventId);
      } catch (_error) {
        // A delivered event need not be retried if persistence itself failed.
      }
    }).catch(function () { return undefined; });
  }

  function loadPersisted() {
    if (loadedPromise) return loadedPromise;
    loadedPromise = openDatabase().then(function (database) {
      if (!database) return;
      return new Promise(function (resolve) {
        try {
          var transaction = database.transaction("events", "readonly");
          var request = transaction.objectStore("events").getAll();
          request.onsuccess = function () {
            var events = Array.isArray(request.result) ? request.result : [];
            for (var index = 0; index < events.length && queue.length < maximumQueueLength; index += 1) {
              var duplicate = queue.some(function (queued) { return queued.eventId === events[index].eventId; });
              if (!duplicate) queue.push(events[index]);
            }
            resolve();
          };
          request.onerror = function () { resolve(); };
        } catch (_error) {
          resolve();
        }
      });
    }).catch(function () { return undefined; });
    return loadedPromise;
  }

  function deliver(event) {
    var fetchImplementation = root.fetch || (typeof fetch === "function" ? fetch : undefined);
    if (typeof fetchImplementation !== "function") return Promise.reject(new Error("telemetry fetch is unavailable"));
    return Promise.resolve(fetchImplementation.call(root, config.ingestUrl, {
      method: "POST",
      mode: "cors",
      keepalive: true,
      headers: {
        "Content-Type": "application/json",
        "X-Ops-Project-Key": config.projectKey,
      },
      body: JSON.stringify(event),
    })).then(function (response) {
      if (!response || response.status !== 202) throw new Error("telemetry collector rejected the event");
    });
  }

  function flush() {
    if (flushPromise) return flushPromise;
    flushPromise = loadPersisted().then(function () {
      function next() {
        if (!queue.length) return Promise.resolve();
        var event = queue[0];
        return deliver(event).then(function () {
          queue.shift();
          return removePersisted(event.eventId).then(next);
        }).catch(function () {
          return undefined;
        });
      }
      return next();
    }).catch(function () {
      return undefined;
    }).then(function (result) {
      flushPromise = null;
      return result;
    });
    return flushPromise;
  }

  function routeFromWindow() {
    try {
      return safeRoute(root.location && root.location.pathname);
    } catch (_error) {
      return undefined;
    }
  }

  function capture(error, context) {
    if (!configurationIsValid()) return Promise.resolve(undefined);
    var identity = error && (typeof error === "object" || typeof error === "function") ? error : null;
    if (identity && seen) {
      var previous = seen.get(identity);
      if (previous) return Promise.resolve(previous);
    }

    var currentContext = context && typeof context === "object" ? context : {};
    var eventId = createEventId();
    var route;
    var code;
    var level;
    var tags;
    try {
      route = safeRoute(currentContext.route) || routeFromWindow();
      code = safeText(currentContext.code, 128) || "BROWSER_EXCEPTION";
      level = currentContext.level === "fatal" || currentContext.level === "warning" ? currentContext.level : "error";
      tags = safeTags(currentContext.tags);
    } catch (_error) {
      route = routeFromWindow();
      code = "BROWSER_EXCEPTION";
      level = "error";
      tags = undefined;
    }
    var event = {
      schemaVersion: 1,
      eventId: eventId,
      idempotencyKey: eventId,
      capturedAt: new Date().toISOString(),
      source: "browser",
      level: level,
      error: {
        name: propertyText(error, "name", 120) || "Error",
        code: code,
        safeMessage: propertyText(error, "message", 2000) || "Browser error",
      },
      context: {
        release: String(config.release).toLowerCase(),
        service: "thienuy-public",
        environment: "production",
      },
    };
    var stack = propertyText(error, "stack", 24000);
    if (stack) event.error.stack = stack;
    if (route) event.context.route = route;
    if (tags) event.context.tags = tags;
    if (identity && seen) seen.set(identity, eventId);
    if (queue.length >= maximumQueueLength) queue.shift();
    queue.push(event);
    persist(event);
    return flush().then(function () { return eventId; }).catch(function () { return eventId; });
  }

  function defaultContext(code) {
    return { code: code, route: routeFromWindow() };
  }

  root.ThienUyTelemetry = {
    capture: capture,
    flush: flush,
  };

  if (typeof root.addEventListener === "function") {
    root.addEventListener("error", function (event) {
      var reason = event && event.error ? event.error : new Error("Unhandled browser error");
      capture(reason, defaultContext("BROWSER_UNCAUGHT_ERROR"));
    });
    root.addEventListener("unhandledrejection", function (event) {
      var reason = event && event.reason ? event.reason : new Error("Unhandled promise rejection");
      capture(reason, defaultContext("BROWSER_UNHANDLED_REJECTION"));
    });
    root.addEventListener("online", function () { flush(); });
    root.addEventListener("pagehide", function () { flush(); });
    root.addEventListener("visibilitychange", function () {
      try {
        if (root.document && root.document.visibilityState === "hidden") flush();
      } catch (_error) {
        // A broken document object must not affect the page lifecycle.
      }
    });
  }
}());
