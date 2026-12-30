/* Centralized XSS escaping, safe URL validation, and resilient storage helpers (MFIndex v1). */
(function (global) {
  "use strict";

  var HTML_ESCAPE_MAP = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  };

  function escapeHtml(value) {
    if (value === null || value === undefined) return "";
    return String(value).replace(/[&<>"']/g, function (ch) {
      return HTML_ESCAPE_MAP[ch];
    });
  }

  function safeHttpUrl(raw) {
    if (!raw || typeof raw !== "string") return "";
    var trimmed = raw.trim();
    if (!trimmed) return "";
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.href;
      }
      return "";
    } catch (_) {
      return "";
    }
  }

  function sanitizeLabel(raw, maxLen) {
    var limit = maxLen || 60;
    if (raw === null || raw === undefined) return "";
    return String(raw)
      .replace(/[\u0000-\u001F\u007F]/g, "")
      .trim()
      .slice(0, limit);
  }

  function csvCell(val) {
    if (val === null || val === undefined) return "";
    if (typeof val === "number") {
      return isFinite(val) ? String(val) : "";
    }
    var s = String(val);
    // Neutralize spreadsheet formula prefixes in text cells (genuine numeric negatives handled above)
    if (/^[=+\-@\t\r]/.test(s)) {
      s = "'" + s;
    }
    if (/[",\r\n]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  /**
   * Legacy ?p= decoder preserved strictly for backwards compatibility on old shared links.
   * Validates structure & codes without slicing or dropping silently (returns unresolved codes list).
   */
  function parseLegacySharedPortfolios(encoded, validCodeSet) {
    if (!encoded || typeof encoded !== "string" || encoded.length > 4096) return null;
    try {
      var parsed = JSON.parse(encoded);
      if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 20) return null;
      var out = [];
      var unresolved = [];
      for (var i = 0; i < parsed.length; i++) {
        var p = parsed[i];
        if (!p || typeof p !== "object" || !Array.isArray(p.h) || p.h.length === 0 || p.h.length > 15) {
          return null;
        }
        var holdings = [];
        for (var j = 0; j < p.h.length; j++) {
          var item = p.h[j];
          if (!item || typeof item !== "object") return null;
          var code = String(item.c || "").trim();
          var weight = Number(item.w);
          if (!/^\d{3,10}$/.test(code) || !isFinite(weight) || weight < 0 || weight > 100) return null;
          if (validCodeSet && !validCodeSet.has(code)) {
            unresolved.push(code);
          }
          holdings.push({ code: code, weightBps: Math.round(weight * 100) });
        }
        var name = sanitizeLabel(p.n || ("Imported " + (i + 1)), 48) || ("Imported " + (i + 1));
        out.push({ name: name, holdings: holdings });
      }
      return out.length ? { portfolios: out, unresolved: unresolved } : null;
    } catch (_) {
      return null;
    }
  }

  function makeStorage(prefix) {
    var mem = Object.create(null);
    var failed = false;
    return {
      isHealthy: function () { return !failed; },
      get: function (key, fallback) {
        try {
          var raw = global.localStorage.getItem(prefix + key);
          if (raw === null) return fallback;
          return JSON.parse(raw);
        } catch (_) {
          failed = true;
          return Object.prototype.hasOwnProperty.call(mem, key) ? mem[key] : fallback;
        }
      },
      set: function (key, value) {
        mem[key] = value;
        try {
          global.localStorage.setItem(prefix + key, JSON.stringify(value));
          return true;
        } catch (_) {
          failed = true;
          return false;
        }
      },
      remove: function (key) {
        delete mem[key];
        try {
          global.localStorage.removeItem(prefix + key);
          return true;
        } catch (_) {
          failed = true;
          return false;
        }
      }
    };
  }

  var safeStorage = makeStorage("mfindex.v1.");
  var legacyStorage = makeStorage("mf_compass_v1_");

  global.MF_SECURITY = {
    escapeHtml: escapeHtml,
    safeHttpUrl: safeHttpUrl,
    sanitizeLabel: sanitizeLabel,
    csvCell: csvCell,
    parseLegacySharedPortfolios: parseLegacySharedPortfolios,
    safeStorage: safeStorage,
    legacyStorage: legacyStorage
  };
})(typeof window !== "undefined" ? window : globalThis);
