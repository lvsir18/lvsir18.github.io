/**
 * 刷新页面里所有 [data-repo] 内的 .star-count。
 *
 * 数据源（两者各自到达、各自渲染；同一轮里 GitHub API 优先）：
 *   1. localStorage 里最近一次成功结果（先渲染，避免闪烁）
 *   2. 同源 data/star-counts.json（GitHub Actions 定时更新，不消耗访客配额）
 *   3. GitHub API（访客 IP 还有配额时，提供最实时的数字）
 *
 * 页面加载时刷新一次，之后每 10 分钟刷新一次（仅在标签页可见时）；
 * 切回前台且距上次刷新超过 5 分钟时也会刷新。
 * 所有请求失败时保留当前显示值。
 */
(function () {
  'use strict';

  var USER = 'lvsir18';
  var API = 'https://api.github.com/users/' + USER;
  var COUNTS_URL = 'data/star-counts.json';
  var CACHE_KEY = 'gh-star-counts:v2:' + USER;
  var REFRESH_MS = 10 * 60 * 1000; // 轮询间隔
  var MIN_GAP_MS = 30 * 1000; // 短时间重复刷新时至少间隔 30 秒
  var API_TIMEOUT_MS = 5000;
  var API_BLOCK_FALLBACK_MS = 15 * 60 * 1000;

  var targets = document.querySelectorAll('[data-repo]');
  if (!targets.length) return;

  var formatter = new Intl.NumberFormat('en-US');
  var counts = {};
  var appliedAt = {};
  var lastFetch = 0;
  var apiBlockedUntil = 0;
  var inFlight = false;

  var canStore = (function () {
    try {
      localStorage.setItem('__star_test__', '1');
      localStorage.removeItem('__star_test__');
      return true;
    } catch (e) {
      return false;
    }
  })();

  function apply(map) {
    Array.prototype.forEach.call(targets, function (el) {
      var repo = el.getAttribute('data-repo');
      if (!repo) return;
      var count = map[repo.toLowerCase()];
      if (typeof count !== 'number') return;
      var out = el.querySelector('.star-count');
      if (out) out.textContent = formatter.format(count);
    });
  }

  function readCache() {
    if (!canStore) return null;
    try {
      var parsed = JSON.parse(localStorage.getItem(CACHE_KEY));
      if (!parsed || typeof parsed.time !== 'number' || !parsed.counts || typeof parsed.counts !== 'object') {
        return null;
      }
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function writeCache(map, time) {
    if (!canStore) return;
    try {
      // appliedAt 记录每个数字的数据时间（API 为抓取时间，JSON 为 updatedAt），
      // 重新加载时不能统一用抓取时间，否则可能把刚部署的 JSON 误判为旧数据。
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({ time: time, counts: map, appliedAt: appliedAt })
      );
    } catch (e) {}
  }

  /* 同源静态数据：GitHub Actions 定时写入，访客无需访问 GitHub API。 */
  function loadJson() {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, API_TIMEOUT_MS);

    return fetch(COUNTS_URL + '?v=' + Date.now(), {
      cache: 'no-store',
      signal: controller.signal
    })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.counts || typeof data.counts !== 'object') return null;
        var out = {};
        Object.keys(data.counts).forEach(function (key) {
          if (typeof data.counts[key] === 'number') out[key.toLowerCase()] = data.counts[key];
        });
        return Object.keys(out).length
          ? { counts: out, updatedAt: Date.parse(data.updatedAt) || 0 }
          : null;
      })
      .catch(function () {
        return null;
      })
      .then(function (result) {
        clearTimeout(timer);
        return result;
      });
  }

  function apiGet(url, signal) {
    return fetch(url, {
      headers: { Accept: 'application/vnd.github+json' },
      cache: 'no-store',
      signal: signal
    }).then(function (res) {
      if (res.status === 403 || res.status === 429) {
        var reset = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000;
        apiBlockedUntil = Math.max(
          Date.now() + 60 * 1000,
          reset || Date.now() + API_BLOCK_FALLBACK_MS
        );
        throw new Error('GitHub API ' + res.status);
      }
      if (!res.ok) throw new Error('GitHub API ' + res.status);
      return res.json();
    });
  }

  function fetchPage(url, page, signal) {
    var joiner = url.indexOf('?') === -1 ? '?' : '&';
    return apiGet(url + joiner + 'page=' + page, signal).then(function (data) {
      if (!Array.isArray(data) || data.length < 100 || page >= 5) return data || [];
      return fetchPage(url, page + 1, signal).then(function (next) {
        return data.concat(next);
      });
    });
  }

  function collect(map, list) {
    if (!Array.isArray(list)) return;
    list.forEach(function (repo) {
      if (!repo || !repo.full_name || typeof repo.stargazers_count !== 'number') return;
      map[repo.full_name.toLowerCase()] = repo.stargazers_count;
    });
  }

  /* GitHub API：访客 IP 有配额时提供最新值；403 时记录解禁时间，避免反复请求。 */
  function loadApi() {
    if (Date.now() < apiBlockedUntil) return Promise.resolve(null);

    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, API_TIMEOUT_MS);

    return Promise.all([
      fetchPage(API + '/starred?per_page=100', 1, controller.signal).catch(function () {
        return null;
      }),
      fetchPage(API + '/repos?per_page=100&sort=updated', 1, controller.signal).catch(function () {
        return null;
      })
    ])
      .then(function (lists) {
        var out = {};
        var received = 0;
        lists.forEach(function (list) {
          if (!list) return;
          received += 1;
          collect(out, list);
        });
        return received ? out : null;
      })
      .catch(function () {
        return null;
      })
      .then(function (result) {
        clearTimeout(timer);
        return result;
      });
  }

  function refresh(force) {
    if (inFlight) return;
    if (!force && Date.now() - lastFetch < MIN_GAP_MS) return;
    inFlight = true;

    var pending = 2;

    function applyMap(map, stamp) {
      var changed = false;
      Object.keys(map).forEach(function (key) {
        if (typeof map[key] !== 'number') return;
        // 只接受比当前值更新的快照，避免限流后的旧 JSON 把数字改小。
        if (stamp && appliedAt[key] && stamp <= appliedAt[key]) return;
        var time = stamp || Date.now();
        if (counts[key] !== map[key]) {
          counts[key] = map[key];
          changed = true;
        }
        appliedAt[key] = Math.max(appliedAt[key] || 0, time);
      });
      return changed;
    }

    function done(result, fromApi) {
      var map = fromApi ? result : result && result.counts;
      var stamp = fromApi ? Date.now() : result && result.updatedAt;

      if (map) {
        var changed = applyMap(map, stamp);
        lastFetch = Date.now();
        if (changed) {
          apply(counts);
          writeCache(counts, lastFetch);
        }
      }
      pending -= 1;
      if (pending === 0) inFlight = false;
    }

    // 两个数据源各自到达、各自渲染：同源 JSON 通常很快，
    // 不必等 GitHub API 超时后才显示。
    loadJson().then(function (result) {
      done(result, false);
    }, function () {
      done(null, false);
    });
    loadApi().then(function (map) {
      done(map, true);
    }, function () {
      done(null, true);
    });
  }

  var cached = readCache();
  if (cached) {
    counts = cached.counts;
    lastFetch = cached.time;
    Object.keys(counts).forEach(function (key) {
      var stamp = cached.appliedAt && cached.appliedAt[key];
      appliedAt[key] = typeof stamp === 'number' ? stamp : cached.time;
    });
    apply(cached.counts);
  }

  // 清理旧版 1 小时缓存，避免沿用过期数字。
  try {
    localStorage.removeItem('gh-star-counts:v1:' + USER);
  } catch (e) {}

  refresh(false);

  setInterval(function () {
    if (!document.hidden) refresh(false);
  }, REFRESH_MS);

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    if (Date.now() - lastFetch > 5 * 60 * 1000) refresh(true);
  });
})();
