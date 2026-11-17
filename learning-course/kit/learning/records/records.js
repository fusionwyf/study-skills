(function (root) {
  "use strict";

  var kit = root.CourseKit = root.CourseKit || {};
  root.kit = root.kit || kit;
  var LearnKit = root.LearnKit || (kit.store);

  var EVIDENCE = {
    ATTEMPT: "ATTEMPT",
    HINT: "HINT",
    RAW_ANSWER: "RAW_ANSWER",
    VERDICT: "VERDICT",
    KEY_VIEWED: "KEY_VIEWED",
    TURN_RAW: "TURN_RAW",
    TURN_SUBMITTED: "TURN_SUBMITTED",
    INDEPENDENCE: "INDEPENDENCE",
    OBSERVED_ASSISTANCE: "OBSERVED_ASSISTANCE"
  };

  function emptyQuestion() {
    return {
      attempts: 0,
      hintUsed: false,
      committed: false,
      answerViewed: false,
      viewedBeforeCommit: false,
      observedAssistance: null,
      independence: "",
      rawAnswer: "",
      verdict: "",
      firstTryCorrect: null,
      turns: {}
    };
  }

  function withQuestion(state, id, mutate) {
    var base = state.questions[id] ? state : LearnKit.setPath(state, "questions." + id, emptyQuestion());
    return mutate(base, "questions." + id);
  }

  function strongerAssistance(current, incoming) {
    if (current === "ai_guided") return current;
    return incoming || current;
  }

  function evidenceModel() {
    return {
      initialState: function () { return { questions: {} }; },
      reduce: function (state, action) {
        var id = action.id;
        if (!id) return state;
        switch (action.type) {
          case EVIDENCE.ATTEMPT:
            return withQuestion(state, id, function (s, prefix) {
              s = LearnKit.setPath(s, prefix + ".attempts",
                Number(LearnKit.getPath(s, prefix + ".attempts") || 0) + 1);
              return LearnKit.setPath(s, prefix + ".committed", true);
            });
          case EVIDENCE.HINT:
            return withQuestion(state, id, function (s, prefix) {
              return LearnKit.setPath(s, prefix + ".hintUsed", true);
            });
          case EVIDENCE.RAW_ANSWER:
            return withQuestion(state, id, function (s, prefix) {
              s = LearnKit.setPath(s, prefix + ".rawAnswer", action.value);
              return LearnKit.setPath(s, prefix + ".committed", true);
            });
          case EVIDENCE.VERDICT:
            return withQuestion(state, id, function (s, prefix) {
              var cur = LearnKit.getPath(s, prefix + ".firstTryCorrect");
              var isFirst = cur === null || cur === undefined;
              s = LearnKit.setPath(s, prefix + ".verdict", action.value);
              if (isFirst && (action.value === "correct" || action.value === "incorrect")) {
                s = LearnKit.setPath(s, prefix + ".firstTryCorrect", action.value === "correct");
              }
              return s;
            });
          case EVIDENCE.KEY_VIEWED:
            return withQuestion(state, id, function (s, prefix) {
              s = LearnKit.setPath(s, prefix + ".answerViewed", true);
              // 顺序只降级不升级：一旦在提交前看过答案，后续提交不能把它洗成自查。
              if (!LearnKit.getPath(s, prefix + ".committed")) {
                s = LearnKit.setPath(s, prefix + ".viewedBeforeCommit", true);
              }
              return s;
            });
          case EVIDENCE.TURN_RAW:
            return withQuestion(state, id, function (s, prefix) {
              return LearnKit.setPath(s, prefix + ".turns." + action.turn + ".raw", action.value);
            });
          case EVIDENCE.TURN_SUBMITTED:
            return withQuestion(state, id, function (s, prefix) {
              return LearnKit.setPath(s, prefix + ".turns." + action.turn + ".submitted", true);
            });
          case EVIDENCE.INDEPENDENCE:
            return withQuestion(state, id, function (s, prefix) {
              return LearnKit.setPath(s, prefix + ".independence", action.value);
            });
          case EVIDENCE.OBSERVED_ASSISTANCE:
            return withQuestion(state, id, function (s, prefix) {
              return LearnKit.setPath(s, prefix + ".observedAssistance",
                strongerAssistance(LearnKit.getPath(s, prefix + ".observedAssistance") || null, action.value));
            });
          default:
            return state;
        }
      },
      derive: function (state) {
        var ids = Object.keys(state.questions);
        var answered = ids.filter(function (id) {
          var q = state.questions[id];
          return !!String(q.rawAnswer || "").trim() || Object.keys(q.turns).length > 0;
        });
        return {
          summary: ids.length ? answered.length + "/" + ids.length + " 题已有作答" : "",
          questions: state.questions,
          hasContent: answered.length > 0
        };
      }
    };
  }

  function multiline(value) {
    return String(value || "未填写").replace(/\r?\n/g, "\n  ");
  }

  function selectedLabels(node) {
    return Array.prototype.slice.call(
      node.querySelectorAll('input[type="radio"]:checked, input[type="checkbox"]:checked')
    ).map(function (input) {
      var label = input.closest("label");
      return label ? label.textContent.trim() : input.value;
    });
  }

  function fieldAnswer(node) {
    var selected = selectedLabels(node);
    if (selected.length) return selected.join("；");
    var field = node.querySelector("textarea, input:not([type=radio]):not([type=checkbox])");
    return field ? field.value : "";
  }

  function buildLearningRecord(lesson, state) {
    var questions = (state && state.questions) || {};
    var lines = [
      "# 学习记录",
      "",
      "- course_id: " + (lesson.dataset.courseId || "unknown"),
      "- lesson: " + (lesson.dataset.lessonId || "unknown"),
      "- objective_id: " + (lesson.dataset.objective || "unknown"),
      "",
      "## 练习记录"
    ];
    var ids = Object.keys(questions);
    var hasContent = false;
    if (!ids.length) lines.push("", "未设置结构化练习。");
    ids.forEach(function (id) {
      var q = questions[id];
      var node = lesson.querySelector('[data-question-id="' + id + '"]');
      var answer = q.rawAnswer || (node ? fieldAnswer(node) : "");
      if (String(answer || "").trim()) hasContent = true;
      if (Object.keys(q.turns || {}).length) hasContent = true;
      var result = node && (node.dataset.answerKind === "open" || node.dataset.kind === "open" || node.dataset.kind === "dialogue")
        ? "not-applicable"
        : (q.verdict || "not-checked");

      var independence = q.independence;
      var learnerStatement = independence ? independence : "未填写/待确认 (页内未设置自述输入)";

      var observed = q.observedAssistance;
      if (!observed) {
        if (q.hintUsed) observed = "with_hints (使用了页面提示)";
        else if (q.answerViewed && q.viewedBeforeCommit) observed = "answer_revealed (提交前查看答案)";
        else if (q.answerViewed) observed = "self_check_after_commit (提交后自查对照要点，不构成辅助)";
        else if (q.attempts > 0 || q.committed) observed = "none (未在页内使用提示；外部辅助不可观测)";
        else observed = "not_attempted (未作答)";
      }

      var firstTry = q.firstTryCorrect;
      var firstTryLabel;
      if (firstTry === true) firstTryLabel = "是";
      else if (firstTry === false) firstTryLabel = "否（错题）";
      else firstTryLabel = result === "not-applicable" ? "不适用" : "未判定";

      lines.push(
        "",
        "### " + id,
        "",
        "- 原始答案: " + multiline(answer),
        "- 检查次数: " + q.attempts,
        "- 使用提示: " + (q.hintUsed ? "是" : "否"),
        "- 辅助情况（学习者自述）: " + learnerStatement,
        "- 页面观察到的帮助: " + observed,
        "- 已查看对照要点: " + (q.answerViewed
          ? (q.viewedBeforeCommit ? "是（提交前查看，构成辅助）" : "是（提交后自查，不构成辅助）")
          : "否"),
        "- 即时判定: " + result,
        "- 一次做对: " + firstTryLabel
      );
      Object.keys(q.turns || {}).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (turnId) {
        var turn = q.turns[turnId];
        var turnNode = node ? node.querySelector('[data-dialogue-turn="' + turnId + '"]') : null;
        var field = turnNode ? turnNode.querySelector("textarea") : null;
        var raw = turn.raw || (field ? field.value : "");
        if (String(raw || "").trim()) hasContent = true;
        var promptText = turnNode ? (turnNode.querySelector("[data-dialogue-prompt]") || turnNode) : null;
        lines.push("", "#### 轮次 " + turnId,
          "- 追问: " + multiline(promptText ? kit.util.plainText(promptText) : ""),
          "- 原始回答: " + multiline(raw),
          "- 已提交: " + (turn.submitted ? "是" : "否"),
          "- 已展示: " + (turnNode && turnNode.hidden ? "否" : "是"),
          "- 追问类型: " + (turnNode ? (turnNode.dataset.guidance || "question") : "question"));
      });
    });

    var visualizations = lesson.querySelectorAll("[data-visualization]");
    if (visualizations.length) {
      lines.push("", "## 可视化观察（当前状态；不代表完成练习）");
      visualizations.forEach(function (node) {
        lines.push("", "### " + (node.id || node.dataset.visualization),
          "- 渲染状态: " + (node.dataset.vizReady || "not-loaded"),
          "- 当前参数/步骤: " + (node.dataset.visualState || "unknown"));
      });
    }

    lesson.querySelectorAll("[data-media]").forEach(function (node) {
      lines.push("", "### 媒体观察 " + (node.id || "media"),
        "- 初始化状态: " + (node.dataset.mediaReady || "not-loaded"),
        "- 热点选择: " + (node.dataset.mediaState || "unknown"));
    });

    var runtimes = lesson.querySelectorAll("[data-learnkit]");
    if (runtimes.length) {
      lines.push("", "## LearnKit 运行时观察（当前状态；不代表完成练习）");
      runtimes.forEach(function (node) {
        lines.push("", "### " + (node.id || node.dataset.learnkit),
          "- 初始化状态: " + (node.dataset.lkReady || "not-loaded"),
          "- 当前状态: " + (node.dataset.visualState || "unknown"));
      });
    }

    var params = lesson.querySelectorAll("[data-param]");
    if (params.length) {
      lines.push("", "## 参数探索（当前状态；代表探索足迹）");
      params.forEach(function (node) {
        if (node.dataset.kitParamBound !== "true") return;
        lines.push("", "### " + (node.dataset.param || node.id || "param"),
          "- 当前值: " + (node.dataset.paramValue || "unknown"));
      });
    }

    var islands = lesson.querySelectorAll("kit-island, [data-island]");
    if (islands.length) {
      lines.push("", "## 仿真孤岛观察（当前状态；不代表完成练习）");
      islands.forEach(function (node) {
        lines.push("", "### " + (node.id || "island"),
          "- 初始化状态: " + (node.dataset.islandReady || "not-loaded"),
          "- 当前状态: " + (node.dataset.visualState || "unknown"),
          "- 预测记录: " + (node.dataset.predictState || "none"));
      });
    }

    lines.push("", "## 学习者反馈");
    var reflections = [];
    lesson.querySelectorAll(".reflection label").forEach(function (label) {
      var field = document.getElementById(label.htmlFor);
      if (field && field.value.trim()) {
        hasContent = true;
        reflections.push("", "### " + label.textContent.trim(), "", field.value.trim());
      }
    });
    if (reflections.length) lines = lines.concat(reflections);
    else lines.push("", "未填写额外反思。");
    return { text: lines.join("\n"), hasContent: hasContent };
  }

  function initPrintState() {
    if (typeof window === "undefined") return;
    var params = new URLSearchParams(window.location.search);
    var exportMode = params.get("export");
    if (exportMode === "student" || exportMode === "review") {
      document.documentElement.dataset.exportMode = exportMode;
    }
    window.addEventListener("beforeprint", function () { document.documentElement.classList.add("is-printing"); });
    window.addEventListener("afterprint", function () { document.documentElement.classList.remove("is-printing"); });
  }

  var recordsInitialized = false;

  var IDB_NAME = "coursekit_records_v1";
  var IDB_STORE = "queue";

  function getDeviceId() {
    try {
      var k = "kit_device_id";
      var id = localStorage.getItem(k);
      if (!id) {
        id = "dev-" + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(k, id);
      }
      return id;
    } catch (e) {
      return "dev-anon";
    }
  }

  function getServeToken() {
    try {
      var params = new URLSearchParams(window.location.search);
      var t = params.get("t");
      if (t) {
        sessionStorage.setItem("kit_serve_token", t);
        return t;
      }
      return sessionStorage.getItem("kit_serve_token") || "";
    } catch (e) {
      return "";
    }
  }

  function openQueueDB(cb) {
    if (typeof indexedDB === "undefined") { cb(null); return; }
    try {
      var req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: "key" });
        }
      };
      req.onsuccess = function (e) { cb(e.target.result); };
      req.onerror = function () { cb(null); };
    } catch (e) {
      cb(null);
    }
  }

  function saveToQueue(entry, done) {
    openQueueDB(function (db) {
      if (!db) {
        try {
          localStorage.setItem("kit_q_" + entry.key, JSON.stringify(entry));
        } catch (e) {}
        if (done) done();
        return;
      }
      try {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).put(entry);
        tx.oncomplete = function () { if (done) done(); };
        tx.onerror = function () { if (done) done(); };
      } catch (e) {
        if (done) done();
      }
    });
  }

  function buildPayload(lesson, state) {
    var rec = buildLearningRecord(lesson, state);
    var courseId = lesson.dataset.courseId || "unknown";
    var lessonId = lesson.dataset.lessonId || "unknown";
    var deviceId = getDeviceId();
    return {
      key: courseId + "::" + lessonId + "::" + deviceId,
      course_id: courseId,
      lesson: lessonId,
      objective_id: lesson.dataset.objective || "unknown",
      device_id: deviceId,
      user_agent: (typeof navigator !== "undefined" && navigator.userAgent) || "",
      updated_at: new Date().toISOString(),
      has_content: rec.hasContent,
      state: state || {},
      markdown: rec.text
    };
  }

  function removeQueued(key) {
    openQueueDB(function (db) {
      if (!db) {
        try { localStorage.removeItem("kit_q_" + key); } catch (e) {}
        return;
      }
      try {
        var tx = db.transaction(IDB_STORE, "readwrite");
        tx.objectStore(IDB_STORE).delete(key);
      } catch (e) {}
    });
  }

  /* 断网补偿：页面以 http(s) 打开时，把此前 file:// 离线作答暂存在
     IndexedDB / localStorage 里的 payload 逐条补传给 serve，成功即清除。 */
  function flushQueue() {
    if (typeof window === "undefined") return;
    var isHttp = window.location.protocol === "http:" || window.location.protocol === "https:";
    if (!isHttp || typeof fetch === "undefined") return;
    openQueueDB(function (db) {
      var entries = [];
      var finish = function () {
        entries.forEach(function (entry) {
          if (!entry || !entry.key) return;
          var headers = { "Content-Type": "application/json" };
          var tok = getServeToken();
          if (tok) headers["X-Kit-Token"] = tok;
          fetch("/api/records", { method: "POST", headers: headers, body: JSON.stringify(entry) })
            .then(function (r) { if (r.ok) removeQueued(entry.key); })
            .catch(function () {});
        });
      };
      if (!db) {
        try {
          Object.keys(localStorage).forEach(function (k) {
            if (k.indexOf("kit_q_") === 0) {
              try { entries.push(JSON.parse(localStorage.getItem(k))); } catch (e) {}
            }
          });
        } catch (e) {}
        finish();
        return;
      }
      try {
        var tx = db.transaction(IDB_STORE, "readonly");
        var req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = function () { entries = (req.result || []).slice(); finish(); };
        req.onerror = function () { finish(); };
      } catch (e) { finish(); }
    });
  }

  /*
   * 提交按钮（二合一）：点击才提交，不作后台自动同步。
   * 每次点击同时做两件事：
   *   1. 提交 —— http(s) 下 POST /api/records（kit.py serve 实时落盘 records/），
   *      失败或离线时 payload 留在 IndexedDB，下次在线打开页面自动补传（flushQueue）；
   *   2. 复制 —— 把同样的 Markdown 复制到剪贴板，供 file:// 离线粘贴给 Agent。
   */
  function setupSubmitButton(lesson, store) {
    if (typeof document === "undefined") return;
    Array.prototype.slice.call(document.querySelectorAll("[data-submit-feedback]")).forEach(function (button) {
      if (button.dataset.kitBound === "true") return;
      button.dataset.kitBound = "true";

      button.addEventListener("click", function () {
        var status = lesson.querySelector("[data-submit-feedback-status]");
        var setStatus = function (text) { if (status) status.textContent = text; };
        var record = buildLearningRecord(lesson, store ? store.getState() : {});
        if (!record.hasContent) {
          setStatus("请先完成练习或填写反馈");
          return;
        }

        var payload = buildPayload(lesson, store.getState());
        var submitted = false;
        var copied = false;
        var clearTimer = null;
        var report = function () {
          var text;
          if (submitted && copied) text = "✓ 已提交到 records/，并已复制到剪贴板";
          else if (submitted) text = "✓ 已提交到 records/（复制未成功，可再次点击）";
          else if (copied) text = "● 已复制到剪贴板（未检测到本地服务；下次在线打开课件时自动补传）";
          else text = "● 已暂存浏览器（未检测到本地服务，且复制未成功）";
          setStatus(text);
          if (clearTimer) clearTimeout(clearTimer);
          clearTimer = setTimeout(function () { setStatus(""); }, 6000);
        };

        // 先复制（保持用户手势上下文，剪贴板 API 在异步回调里可能被拒）
        kit.util.copyText(record.text, function () { copied = true; report(); }, function () { report(); });

        saveToQueue(payload, function () {
          var isHttp = window.location.protocol === "http:" || window.location.protocol === "https:";
          if (!isHttp || typeof fetch === "undefined") { report(); return; }
          var headers = { "Content-Type": "application/json" };
          var tok = getServeToken();
          if (tok) headers["X-Kit-Token"] = tok;
          fetch("/api/records", {
            method: "POST",
            headers: headers,
            body: JSON.stringify(payload)
          }).then(function (r) {
            if (r.ok) { submitted = true; removeQueued(payload.key); }
            report();
          }).catch(function () {
            report();
          });
        });
      });
    });
  }

  function initRecords() {
    if (recordsInitialized) return;
    recordsInitialized = true;
    if (typeof document === "undefined") return;
    var lesson = document.querySelector(".lesson");
    if (!lesson) {
      if (kit.ready && kit.ready.markReady) kit.ready.markReady("learning.records");
      return;
    }

    var store = lesson.__evidenceStore;
    if (!store && LearnKit && LearnKit.createStore) {
      store = LearnKit.createStore(evidenceModel());
      lesson.__evidenceStore = store;
    }

    getServeToken();
    flushQueue();
    setupSubmitButton(lesson, store);

    initPrintState();
    if (kit.ready && kit.ready.markReady) kit.ready.markReady("learning.records");
  }

  kit.records = {
    EVIDENCE: EVIDENCE,
    evidenceModel: evidenceModel,
    buildLearningRecord: buildLearningRecord,
    initPrintState: initPrintState,
    init: initRecords
  };

  if (kit.registerModule) {
    kit.registerModule("learning.records", kit.records);
  }

  // Standalone fallback: only listen to DOMContentLoaded if not managed by kit registry
  if (!kit.registerModule && typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initRecords);
    else initRecords();
  }
})(typeof window !== "undefined" ? window : globalThis);
