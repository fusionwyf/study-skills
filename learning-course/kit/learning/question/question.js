(function (root) {
  "use strict";

  var kit = root.CourseKit = root.CourseKit || {};
  root.kit = root.kit || kit;
  var LearnKit = root.LearnKit || kit.store;

  var EVIDENCE = (kit.records && kit.records.EVIDENCE) || {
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

  var KIND_LABEL = {
    choice: "单选",
    multi: "多选",
    numeric: "数值",
    fill: "填空",
    open: "开放",
    dialogue: "对话"
  };

  var STATE_LABEL = {
    idle: "未作答",
    correct: "回答正确",
    incorrect: "再想想",
    saved: "已保存"
  };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function norm(v, cs) {
    var t = String(v || "").normalize("NFKC").trim();
    return cs ? t : t.toLocaleLowerCase();
  }

  function renderMath(node) {
    if (root.renderMathInElement && node) {
      try {
        root.renderMathInElement(node, {
          delimiters: [
            { left: "\\(", right: "\\)", display: false },
            { left: "\\[", right: "\\]", display: true }
          ],
          throwOnError: false
        });
      } catch (e) {}
    }
  }

  var questionsList = [];

  function updateSummary() {
    var summaries = document.querySelectorAll(".q-summary, [data-question-summary]");
    if (!summaries.length) return;
    var total = questionsList.length;
    var done = questionsList.filter(function (q) {
      return q.verdict === "correct" || q.verdict === "saved" || (q.verdict === "incorrect" && q.revealed);
    }).length;
    var ok = questionsList.filter(function (q) { return q.verdict === "correct"; }).length;
    var hintCount = questionsList.filter(function (q) { return q.hints > 0; }).length;

    summaries.forEach(function (box) {
      var sDone = box.querySelector("#s-done, [data-summary-done]");
      var sTotal = box.querySelector("#s-total, [data-summary-total]");
      var sBar = box.querySelector("#s-bar, progress");
      var sOk = box.querySelector("#s-ok, [data-summary-ok]");
      var sHint = box.querySelector("#s-hint, [data-summary-hint]");

      if (sDone) sDone.textContent = String(done);
      if (sTotal) sTotal.textContent = String(total);
      if (sBar) { sBar.max = total || 1; sBar.value = done; }
      if (sOk) sOk.textContent = String(ok);
      if (sHint) sHint.textContent = String(hintCount);
    });
  }

  /* ---- Question Kind Adapters Registry (Architecture §7.4 & P6) ---- */

  var kindAdapters = {};

  function registerKind(kind, adapter) {
    if (!kind || !adapter) return;
    kindAdapters[kind] = adapter;
    if (adapter.label && !KIND_LABEL[kind]) {
      KIND_LABEL[kind] = adapter.label;
    }
  }

  function getKind(kind) {
    return kindAdapters[kind];
  }

  /* 1. Choice Adapter */
  registerKind("choice", {
    label: "单选",
    mount: function (ctx) {
      var optsSrc = ctx.optsSrc;
      if (!optsSrc) return;
      var ol = el("ol", "q-options");
      var inputs = [];
      Array.prototype.forEach.call(optsSrc.children, function (li, i) {
        var whyNode = li.querySelector("[data-why]");
        var why = whyNode ? whyNode.textContent : "";
        if (whyNode) whyNode.remove();

        var item = el("li", "q-option");
        if (li.hasAttribute("data-correct")) item.dataset.correct = "true";
        var lab = el("label");
        var inp = el("input");
        inp.type = "radio";
        inp.name = ctx.id;

        var mark = el("span", "q-mark", String.fromCharCode(65 + i));
        var text = el("span", "q-text");
        text.innerHTML = li.innerHTML;
        var w = el("p", "q-why", why);
        text.appendChild(w);

        lab.appendChild(inp);
        lab.appendChild(mark);
        lab.appendChild(text);
        item.appendChild(lab);
        ol.appendChild(item);

        inputs.push({ input: inp, item: item, text: li.textContent.trim() });
        inp.addEventListener("change", function () {
          var checkedItems = inputs.filter(function (x) { return x.input.checked; });
          ctx.q.raw = checkedItems.map(function (x) { return x.text; }).join("；");
          if (ctx.persist) ctx.persist(false);
        });
      });
      optsSrc.remove();
      ctx.body.appendChild(ol);
      ctx.controls.inputs = inputs;
    },
    getRawAnswer: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      var checkedItems = inputs.filter(function (x) { return x.input.checked; });
      return checkedItems.map(function (x) { return x.text; }).join("；");
    },
    judge: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      var picked = inputs.filter(function (x) { return x.input.checked; });
      if (!picked.length) {
        ctx.feedback.textContent = "先选择答案，再检查。";
        ctx.feedback.dataset.tone = "info";
        return null;
      }
      ctx.q.raw = picked.map(function (x) { return x.text; }).join("；");
      return picked.length === 1 && picked[0].item.dataset.correct === "true";
    },
    reveal: function (ctx, isReveal) {
      var inputs = ctx.controls.inputs || [];
      inputs.forEach(function (x) {
        var isRight = x.item.dataset.correct === "true";
        var picked = x.input.checked;
        if (picked && isRight) x.item.dataset.result = "right";
        else if (picked && !isRight) x.item.dataset.result = "wrong";
        else if (!picked && isRight && isReveal) x.item.dataset.result = "missed";
        else delete x.item.dataset.result;
      });
    },
    lock: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      inputs.forEach(function (x) { x.input.disabled = true; });
    }
  });

  /* 2. Multi-Choice Adapter */
  registerKind("multi", {
    label: "多选",
    mount: function (ctx) {
      var optsSrc = ctx.optsSrc;
      if (!optsSrc) return;
      var ol = el("ol", "q-options");
      var inputs = [];
      Array.prototype.forEach.call(optsSrc.children, function (li, i) {
        var whyNode = li.querySelector("[data-why]");
        var why = whyNode ? whyNode.textContent : "";
        if (whyNode) whyNode.remove();

        var item = el("li", "q-option");
        if (li.hasAttribute("data-correct")) item.dataset.correct = "true";
        var lab = el("label");
        var inp = el("input");
        inp.type = "checkbox";
        inp.name = ctx.id;

        var mark = el("span", "q-mark", String.fromCharCode(65 + i));
        var text = el("span", "q-text");
        text.innerHTML = li.innerHTML;
        var w = el("p", "q-why", why);
        text.appendChild(w);

        lab.appendChild(inp);
        lab.appendChild(mark);
        lab.appendChild(text);
        item.appendChild(lab);
        ol.appendChild(item);

        inputs.push({ input: inp, item: item, text: li.textContent.trim() });
        inp.addEventListener("change", function () {
          var checkedItems = inputs.filter(function (x) { return x.input.checked; });
          ctx.q.raw = checkedItems.map(function (x) { return x.text; }).join("；");
          if (ctx.persist) ctx.persist(false);
        });
      });
      optsSrc.remove();
      ctx.body.appendChild(ol);
      ctx.controls.inputs = inputs;
    },
    getRawAnswer: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      var checkedItems = inputs.filter(function (x) { return x.input.checked; });
      return checkedItems.map(function (x) { return x.text; }).join("；");
    },
    judge: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      var picked = inputs.filter(function (x) { return x.input.checked; });
      if (!picked.length) {
        ctx.feedback.textContent = "先选择答案，再检查。";
        ctx.feedback.dataset.tone = "info";
        return null;
      }
      ctx.q.raw = picked.map(function (x) { return x.text; }).join("；");
      var right = inputs.filter(function (x) { return x.item.dataset.correct === "true"; });
      return picked.length === right.length && picked.every(function (x) { return x.item.dataset.correct === "true"; });
    },
    reveal: function (ctx, isReveal) {
      var inputs = ctx.controls.inputs || [];
      inputs.forEach(function (x) {
        var isRight = x.item.dataset.correct === "true";
        var picked = x.input.checked;
        if (picked && isRight) x.item.dataset.result = "right";
        else if (picked && !isRight) x.item.dataset.result = "wrong";
        else if (!picked && isRight && isReveal) x.item.dataset.result = "missed";
        else delete x.item.dataset.result;
      });
    },
    lock: function (ctx) {
      var inputs = ctx.controls.inputs || [];
      inputs.forEach(function (x) { x.input.disabled = true; });
    }
  });

  /* ---- Safe Math Expression Parser, Symbolic Equivalence & Keypad ---- */

  var MATH_FUNCS = {
    arcsin: Math.asin,
    arccos: Math.acos,
    arctan: Math.atan,
    sqrt: Math.sqrt,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    sec: function (x) { return 1 / Math.cos(x); },
    csc: function (x) { return 1 / Math.sin(x); },
    cot: function (x) { return 1 / Math.tan(x); },
    exp: Math.exp,
    abs: Math.abs,
    log: Math.log10,
    lg: Math.log10,
    ln: Math.log
  };

  var MATH_FUNC_NAMES = Object.keys(MATH_FUNCS).sort(function (a, b) {
    return b.length - a.length;
  });

  var GREEK_TEX = {
    alpha: "\\alpha", beta: "\\beta", gamma: "\\gamma", delta: "\\delta",
    epsilon: "\\epsilon", theta: "\\theta", lambda: "\\lambda", mu: "\\mu",
    rho: "\\rho", sigma: "\\sigma", phi: "\\phi", omega: "\\omega",
    Alpha: "A", Beta: "B", Gamma: "\\Gamma", Delta: "\\Delta",
    Theta: "\\Theta", Lambda: "\\Lambda", Sigma: "\\Sigma", Phi: "\\Phi", Omega: "\\Omega"
  };

  function readTexGroup(s, idx) {
    while (idx < s.length && /\s/.test(s[idx])) idx++;
    if (idx >= s.length) return null;
    if (s[idx] === "{") {
      var depth = 0;
      var i = idx;
      while (i < s.length) {
        if (s[i] === "{") depth++;
        else if (s[i] === "}") {
          depth--;
          if (depth === 0) return { content: s.slice(idx + 1, i), next: i + 1 };
        }
        i++;
      }
      return null;
    }
    var m = s.slice(idx).match(/^(\\[a-zA-Z]+|[A-Za-z0-9])/);
    if (m) return { content: m[1], next: idx + m[1].length };
    return null;
  }

  function expandTexMacros(src) {
    var s = String(src || "");
    var guard = 0;
    while (guard++ < 32) {
      var changed = false;
      var fracIdx = s.search(/\\(?:d|t)?frac(?![a-zA-Z])/);
      if (fracIdx !== -1) {
        var mFrac = s.slice(fracIdx).match(/^\\(?:d|t)?frac/);
        var g1 = readTexGroup(s, fracIdx + mFrac[0].length);
        var g2 = g1 ? readTexGroup(s, g1.next) : null;
        if (g1 && g2) {
          s = s.slice(0, fracIdx) + "((" + g1.content + ")/(" + g2.content + "))" + s.slice(g2.next);
          changed = true;
          continue;
        }
      }
      var sqrtIdx = s.search(/\\sqrt(?![a-zA-Z])/);
      if (sqrtIdx !== -1) {
        var pos = sqrtIdx + 5;
        while (pos < s.length && /\s/.test(s[pos])) pos++;
        var rootPow = null;
        if (s[pos] === "[") {
          var endBr = s.indexOf("]", pos + 1);
          if (endBr !== -1) {
            rootPow = s.slice(pos + 1, endBr);
            pos = endBr + 1;
          }
        }
        var g = readTexGroup(s, pos);
        if (g) {
          var rep = rootPow ? "((" + g.content + ")^(1/(" + rootPow + ")))" : "sqrt(" + g.content + ")";
          s = s.slice(0, sqrtIdx) + rep + s.slice(g.next);
          changed = true;
        }
      }
      if (!changed) break;
    }
    return s;
  }

  function normalizeMathInput(raw) {
    var s = String(raw || "");
    var supMap = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9" };
    s = s.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, function (m) {
      var digits = m.split("").map(function (c) { return supMap[c]; }).join("");
      return digits.length === 1 ? "^" + digits : "^(" + digits + ")";
    });
    s = s.replace(/½/g, "(1/2)").replace(/⅓/g, "(1/3)").replace(/⅔/g, "(2/3)")
         .replace(/¼/g, "(1/4)").replace(/¾/g, "(3/4)");
    s = s.normalize("NFKC");
    s = s.replace(/[×·⋅∗]/g, "*").replace(/÷/g, "/").replace(/[−–—]/g, "-")
         .replace(/√/g, "sqrt").replace(/π/g, " pi ");
    s = expandTexMacros(s);
    s = s.replace(/\\left\s*\(/g, "(").replace(/\\right\s*\)/g, ")")
         .replace(/\\left\s*\[/g, "(").replace(/\\right\s*\]/g, ")")
         .replace(/\\(?:cdot|times)/g, "*").replace(/\\div/g, "/")
         .replace(/\\pi(?![a-zA-Z])/g, " pi ")
         .replace(/\\(?:displaystyle|quad|qquad|,|;|:|!|\s)/g, " ")
         .replace(/\\(arcsin|arccos|arctan|asin|acos|atan|sinh|cosh|tanh|sin|cos|tan|sec|csc|cot|exp|abs|ln|log|lg)(?![a-zA-Z])/g, " $1 ")
         .replace(/_\{\s*([A-Za-z0-9]+)\s*\}/g, "$1")
         .replace(/_([A-Za-z0-9]+)/g, "$1")
         .replace(/[{}]/g, function (c) { return c === "{" ? "(" : ")"; })
         .replace(/\[/g, "(").replace(/\]/g, ")");
    return s.trim();
  }

  function tokenizeMath(raw, allowedVars) {
    var s = normalizeMathInput(raw);
    if (!s) return { error: "empty", tokens: [] };
    var varList = (allowedVars || []).slice().sort(function (a, b) { return b.length - a.length; });
    var allowEAsVar = varList.indexOf("e") !== -1;
    var rawTokens = [];
    var i = 0;

    while (i < s.length) {
      var ch = s[i];
      if (/\s/.test(ch)) { i++; continue; }
      if ("+-*/^()".indexOf(ch) !== -1) {
        rawTokens.push({ type: ch === "(" || ch === ")" ? ch : "op", value: ch });
        i++;
        continue;
      }
      var numMatch = s.slice(i).match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        rawTokens.push({ type: "num", value: Number(numMatch[0]), raw: numMatch[0] });
        i += numMatch[0].length;
        continue;
      }
      if (/[A-Za-z_α-ωΑ-Ω]/.test(ch)) {
        var idMatch = s.slice(i).match(/^[A-Za-z_α-ωΑ-Ω][A-Za-z0-9_α-ωΑ-Ω]*/);
        var word = idMatch[0];
        i += word.length;
        var pos = 0;
        while (pos < word.length) {
          var rest = word.slice(pos);
          var matchedVar = null;
          for (var vi = 0; vi < varList.length; vi++) {
            if (rest.indexOf(varList[vi]) === 0) { matchedVar = varList[vi]; break; }
          }
          if (matchedVar) {
            rawTokens.push({ type: "var", value: matchedVar });
            pos += matchedVar.length;
            continue;
          }
          var matchedFn = null;
          for (var fi = 0; fi < MATH_FUNC_NAMES.length; fi++) {
            if (rest.indexOf(MATH_FUNC_NAMES[fi]) === 0) { matchedFn = MATH_FUNC_NAMES[fi]; break; }
          }
          if (matchedFn) {
            rawTokens.push({ type: "fn", value: matchedFn });
            pos += matchedFn.length;
            continue;
          }
          if (rest.indexOf("pi") === 0) {
            rawTokens.push({ type: "const", value: "pi" });
            pos += 2;
            continue;
          }
          if (rest[0] === "e" && !allowEAsVar) {
            rawTokens.push({ type: "const", value: "e" });
            pos += 1;
            continue;
          }
          var digitPart = rest.match(/^\d+(?:\.\d*)?/);
          if (digitPart) {
            rawTokens.push({ type: "num", value: Number(digitPart[0]), raw: digitPart[0] });
            pos += digitPart[0].length;
            continue;
          }
          var subVar = rest.match(/^[A-Za-zα-ωΑ-Ω]\d*/);
          var sym = subVar ? subVar[0] : rest[0];
          rawTokens.push({ type: "var", value: sym });
          pos += sym.length;
        }
        continue;
      }
      return { error: "unexpected_char", ch: ch };
    }

    var tokens = [];
    for (var ti = 0; ti < rawTokens.length; ti++) {
      var tok = rawTokens[ti];
      if (tokens.length) {
        var prev = tokens[tokens.length - 1];
        var prevEnds = prev.type === "num" || prev.type === "const" || prev.type === "var" || prev.type === ")";
        var curStarts = tok.type === "num" || tok.type === "const" || tok.type === "var" || tok.type === "fn" || tok.type === "(";
        if (prevEnds && curStarts) {
          tokens.push({ type: "op", value: "*", implicit: true });
        }
      }
      tokens.push(tok);
    }
    return { tokens: tokens };
  }

  function parseMathExpr(raw, allowedVars) {
    var lex = tokenizeMath(raw, allowedVars);
    if (lex.error) return { error: lex.error, ch: lex.ch };
    var tokens = lex.tokens;
    var pos = 0;

    function peek() { return tokens[pos] || null; }
    function consume() { return tokens[pos++]; }

    function parseExpr() {
      var node = parseTerm();
      while (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        var op = consume().value;
        node = { kind: "bin", op: op, left: node, right: parseTerm() };
      }
      return node;
    }

    function parseTerm() {
      var node = parseUnary();
      while (peek() && peek().type === "op" && (peek().value === "*" || peek().value === "/")) {
        var op = consume().value;
        node = { kind: "bin", op: op, left: node, right: parseUnary() };
      }
      return node;
    }

    function parseUnary() {
      if (peek() && peek().type === "op" && (peek().value === "+" || peek().value === "-")) {
        var op = consume().value;
        var inner = parseUnary();
        return op === "+" ? inner : { kind: "neg", arg: inner };
      }
      return parsePower();
    }

    function parsePower() {
      var base = parsePrimary();
      if (peek() && peek().type === "op" && peek().value === "^") {
        consume();
        return { kind: "bin", op: "^", left: base, right: parseUnary() };
      }
      return base;
    }

    function parsePrimary() {
      var t = peek();
      if (!t) throw new Error("unexpected_eof");
      if (t.type === "num") { consume(); return { kind: "num", value: t.value, raw: t.raw }; }
      if (t.type === "const") { consume(); return { kind: "const", value: t.value }; }
      if (t.type === "var") { consume(); return { kind: "var", value: t.value }; }
      if (t.type === "(") {
        consume();
        var inner = parseExpr();
        if (!peek() || peek().type !== ")") throw new Error("unmatched_paren");
        consume();
        return inner;
      }
      if (t.type === "fn") {
        consume();
        var fnExp = null;
        if (peek() && peek().type === "op" && peek().value === "^") {
          consume();
          fnExp = parseUnary();
        }
        var arg;
        if (peek() && peek().type === "(") {
          consume();
          arg = parseExpr();
          if (!peek() || peek().type !== ")") throw new Error("unmatched_paren");
          consume();
        } else {
          arg = parsePower();
        }
        var callNode = { kind: "call", fn: t.value, arg: arg };
        return fnExp ? { kind: "bin", op: "^", left: callNode, right: fnExp } : callNode;
      }
      throw new Error("unexpected_token");
    }

    try {
      var ast = parseExpr();
      if (pos !== tokens.length) return { error: "trailing_tokens" };
      return { ast: ast };
    } catch (e) {
      return { error: e.message || "syntax" };
    }
  }

  function collectMathVars(node, out) {
    out = out || {};
    if (!node) return out;
    if (node.kind === "var") out[node.value] = true;
    else if (node.kind === "neg" || node.kind === "call") collectMathVars(node.arg, out);
    else if (node.kind === "bin") {
      collectMathVars(node.left, out);
      collectMathVars(node.right, out);
    }
    return out;
  }

  function evalMathAst(node, env) {
    if (!node) return NaN;
    if (node.kind === "num") return node.value;
    if (node.kind === "const") return node.value === "pi" ? Math.PI : Math.E;
    if (node.kind === "var") return env && Object.prototype.hasOwnProperty.call(env, node.value) ? env[node.value] : NaN;
    if (node.kind === "neg") return -evalMathAst(node.arg, env);
    if (node.kind === "call") {
      var fn = MATH_FUNCS[node.fn];
      return fn ? fn(evalMathAst(node.arg, env)) : NaN;
    }
    if (node.kind === "bin") {
      var a = evalMathAst(node.left, env);
      var b = evalMathAst(node.right, env);
      if (node.op === "+") return a + b;
      if (node.op === "-") return a - b;
      if (node.op === "*") return a * b;
      if (node.op === "/") return b === 0 ? NaN : a / b;
      if (node.op === "^") return Math.pow(a, b);
    }
    return NaN;
  }

  function varToTex(name) {
    if (GREEK_TEX[name]) return GREEK_TEX[name];
    var m = name.match(/^([A-Za-zα-ωΑ-Ω])(\d+)$/);
    if (m) return (GREEK_TEX[m[1]] || m[1]) + "_{" + m[2] + "}";
    return name;
  }

  function astToTex(node, parentPrec) {
    parentPrec = parentPrec || 0;
    if (!node) return "";
    if (node.kind === "num") return node.raw || String(node.value);
    if (node.kind === "const") return node.value === "pi" ? "\\pi" : "e";
    if (node.kind === "var") return varToTex(node.value);
    if (node.kind === "neg") {
      var inner = astToTex(node.arg, 3);
      var outNeg = "-" + inner;
      return parentPrec > 3 ? "(" + outNeg + ")" : outNeg;
    }
    if (node.kind === "call") {
      var argTex = astToTex(node.arg, 0);
      if (node.fn === "sqrt") return "\\sqrt{" + argTex + "}";
      if (node.fn === "abs") return "\\left|" + argTex + "\\right|";
      var fnName = { asin: "arcsin", acos: "arccos", atan: "arctan", lg: "log" }[node.fn] || node.fn;
      return "\\" + fnName + "\\left(" + argTex + "\\right)";
    }
    if (node.kind === "bin") {
      var prec = node.op === "+" || node.op === "-" ? 1 : (node.op === "*" || node.op === "/" ? 2 : 4);
      var out = "";
      if (node.op === "/") {
        out = "\\frac{" + astToTex(node.left, 0) + "}{" + astToTex(node.right, 0) + "}";
        return out;
      } else if (node.op === "^") {
        var needBaseParen = node.left.kind === "bin" || node.left.kind === "neg" || node.left.kind === "call";
        var baseTex = needBaseParen ? "\\left(" + astToTex(node.left, 0) + "\\right)" : astToTex(node.left, 4);
        out = "{" + baseTex + "}^{" + astToTex(node.right, 0) + "}";
      } else if (node.op === "*") {
        var lTex = astToTex(node.left, 2);
        var rTex = astToTex(node.right, 2);
        var needDot = node.right.kind === "num" || (node.right.kind === "bin" && node.right.op === "^" && node.right.left.kind === "num") || node.right.kind === "neg";
        out = lTex + (needDot ? " \\cdot " : " ") + rTex;
      } else {
        out = astToTex(node.left, 1) + (node.op === "+" ? " + " : " - ") + astToTex(node.right, node.op === "-" ? 2 : 1);
      }
      return prec < parentPrec ? "(" + out + ")" : out;
    }
    return "";
  }

  function parseListAttr(val) {
    return String(val || "").split(/[,;\s]+/).map(function (x) { return x.trim(); }).filter(Boolean);
  }

  function collectAcceptedVars(acc) {
    var vars = {};
    (acc || []).forEach(function (expr) {
      var parsed = parseMathExpr(expr, []);
      if (parsed && parsed.ast) collectMathVars(parsed.ast, vars);
    });
    return Object.keys(vars);
  }

  var PROBE_POOLS = [
    [1.37, 2.19, 3.41, 1.73, 2.83, 4.13, 1.61, 3.07],
    [0.43, 0.71, 0.89, 0.31, 0.59, 0.67, 0.53, 0.83],
    [2.63, 1.29, 3.89, 2.11, 1.47, 3.17, 2.39, 1.81],
    [0.27, 0.49, 0.77, 0.61, 0.35, 0.91, 0.41, 0.69],
    [-1.41, 2.33, -2.71, 1.87, 3.53, -1.67, 2.93, 1.19]
  ];

  function symbolicEquivalent(userAst, acceptedList, allowedVars) {
    var parsedTargets = (acceptedList || []).map(function (s) {
      return parseMathExpr(s, allowedVars);
    }).filter(function (p) { return p && p.ast; });

    for (var ti = 0; ti < parsedTargets.length; ti++) {
      var targetAst = parsedTargets[ti].ast;
      var matchedPoints = 0;
      var failed = false;

      for (var trial = 0; trial < 28 && matchedPoints < 6; trial++) {
        var env = {};
        var pool = PROBE_POOLS[trial % PROBE_POOLS.length];
        for (var vi = 0; vi < allowedVars.length; vi++) {
          var vName = allowedVars[vi];
          var idx = (vi * 3 + Math.floor(trial / PROBE_POOLS.length) + trial) % pool.length;
          var val = pool[idx] + vi * 0.037 + trial * 0.011;
          env[vName] = val;
        }
        var expVal = evalMathAst(targetAst, env);
        if (!Number.isFinite(expVal)) continue;
        var usrVal = evalMathAst(userAst, env);
        if (!Number.isFinite(usrVal)) { failed = true; break; }
        var scale = Math.max(1, Math.abs(expVal));
        if (Math.abs(usrVal - expVal) > 1e-6 * scale) { failed = true; break; }
        matchedPoints++;
      }
      if (!failed && matchedPoints >= 4) return true;
    }
    return false;
  }

  function validateUnknownVars(ast, allowedVars, isSymbolic) {
    var used = Object.keys(collectMathVars(ast));
    if (!used.length) return null;
    if (!isSymbolic) {
      return "请填写数值或常数表达式（不能包含未知变量 " + used.join(", ") + "；可用 pi、sqrt()、ln() 等）。";
    }
    var lowerMap = {};
    allowedVars.forEach(function (v) { lowerMap[v.toLowerCase()] = v; });
    for (var i = 0; i < used.length; i++) {
      var u = used[i];
      if (allowedVars.indexOf(u) === -1) {
        if (lowerMap[u.toLowerCase()]) {
          return "请注意变量大小写：本题请使用 " + lowerMap[u.toLowerCase()] + "（不要写成 " + u + "）。";
        }
        return "包含未识别符号 " + u + "（本题可用变量：" + (allowedVars.length ? allowedVars.join(", ") : "无") + "）。";
      }
    }
    return null;
  }

  function insertAtCursor(inp, token, cursorBack) {
    var start = typeof inp.selectionStart === "number" ? inp.selectionStart : inp.value.length;
    var end = typeof inp.selectionEnd === "number" ? inp.selectionEnd : inp.value.length;
    var val = inp.value;
    var sel = val.slice(start, end);
    var insertText = token;
    var caretPos = start + insertText.length - (cursorBack || 0);

    if (sel && token === "()/()") {
      insertText = "(" + sel + ")/()";
      caretPos = start + sel.length + 4;
    } else if (sel && token.slice(-2) === "()") {
      insertText = token.slice(0, -1) + sel + ")";
      caretPos = start + insertText.length;
    } else if (sel && token === "^()") {
      insertText = "(" + sel + ")^()";
      caretPos = start + insertText.length - 1;
    }

    inp.value = val.slice(0, start) + insertText + val.slice(end);
    try { inp.focus(); inp.setSelectionRange(caretPos, caretPos); } catch (e) {}
    inp.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function mountMathControls(ctx, field, inp, allowedVars, isSymbolic) {
    var ds = ctx.rootEl.dataset;
    var keypadMode = ds.keypad;
    if (keypadMode === "false" || keypadMode === "off") return;
    if (!isSymbolic && ctx.kind === "fill" && !ds.math && !keypadMode && !ds.symbols) return;

    inp.classList.add("q-input-math");
    inp.inputMode = "text";

    var preview = el("div", "q-math-preview");
    preview.hidden = true;
    var previewLabel = el("span", "q-math-preview-label", "识别为：");
    var previewExpr = el("span", "q-math-preview-expr");
    preview.appendChild(previewLabel);
    preview.appendChild(previewExpr);
    field.appendChild(preview);

    function renderTexInto(tex) {
      previewExpr.classList.remove("is-error");
      if (root.katex && root.katex.render) {
        try {
          root.katex.render(tex, previewExpr, { throwOnError: false, displayMode: false });
          return;
        } catch (e) {}
      }
      previewExpr.textContent = "\\(" + tex + "\\)";
      ctx.renderMath(previewExpr);
      if (kit.need) {
        kit.need("katex").then(function () {
          if (root.katex && root.katex.render && !previewExpr.classList.contains("is-error")) {
            try { root.katex.render(tex, previewExpr, { throwOnError: false, displayMode: false }); } catch (e) {}
          }
        }).catch(function () {});
      }
    }

    function updatePreview() {
      var raw = inp.value;
      if (!raw.trim()) {
        preview.hidden = true;
        return;
      }
      preview.hidden = false;
      var parsed = parseMathExpr(raw, allowedVars);
      if (parsed.error) {
        previewExpr.classList.add("is-error");
        previewExpr.textContent = "式子待补全或括号不匹配";
        return;
      }
      var varErr = validateUnknownVars(parsed.ast, allowedVars, isSymbolic);
      if (varErr) {
        previewExpr.classList.add("is-error");
        previewExpr.textContent = varErr;
        return;
      }
      renderTexInto(astToTex(parsed.ast, 0));
    }

    inp.addEventListener("input", updatePreview);

    var wrap = el("div", "q-keypad-wrap");
    var barHead = el("div", "q-keypad-head");
    var toggleBtn = el("button", "q-keypad-toggle", "收起符号键盘");
    toggleBtn.type = "button";
    var hintTip = el("span", "q-keypad-tip", isSymbolic ? "支持符号式直接验算（如 M*a^2/2 或 \\frac{4R}{3π}）" : "支持分数/符号表达式（如 32/9、sqrt(2)/4、2π/3）");
    barHead.appendChild(hintTip);
    barHead.appendChild(toggleBtn);
    wrap.appendChild(barHead);

    var keypad = el("div", "q-keypad");
    ctx.controls.keypadButtons = [];

    function makeKeyBtn(label, title, cls, onClick) {
      var b = el("button", "q-keypad-btn" + (cls ? " " + cls : ""), label);
      b.type = "button";
      if (title) b.title = title;
      b.addEventListener("mousedown", function (e) { e.preventDefault(); });
      b.addEventListener("click", onClick);
      ctx.controls.keypadButtons.push(b);
      return b;
    }

    var customSyms = parseListAttr(ds.symbols);
    var varChips = customSyms.length ? customSyms : allowedVars;
    if (varChips.length) {
      var varRow = el("div", "q-keypad-row q-keypad-vars");
      varRow.appendChild(el("span", "q-keypad-tag", "本题符号"));
      varChips.forEach(function (sym) {
        var display = { pi: "π", rho: "ρ", theta: "θ", alpha: "α", phi: "φ", delta: "δ" }[sym] || sym;
        varRow.appendChild(makeKeyBtn(display, "插入 " + sym, "is-var", function () {
          insertAtCursor(inp, sym, 0);
        }));
      });
      keypad.appendChild(varRow);
    }

    var opsRow = el("div", "q-keypad-row");
    var commonKeys = [
      { label: "a/b", ins: "()/()", back: 4, title: "插入分式 (分子)/(分母)" },
      { label: "/", ins: "/", back: 0, title: "除号" },
      { label: "( )", ins: "()", back: 1, title: "括号" },
      { label: "x²", ins: "^2", back: 0, title: "平方" },
      { label: "xⁿ", ins: "^()", back: 1, title: "任意次幂" },
      { label: "√□", ins: "sqrt()", back: 1, title: "平方根" },
      { label: "π", ins: "π", back: 0, title: "圆周率 π" },
      { label: "ln", ins: "ln()", back: 1, title: "自然对数 ln()" },
      { label: "e", ins: "e", back: 0, title: "自然常数 e" },
      { label: "sin", ins: "sin()", back: 1, title: "正弦 sin()" },
      { label: "cos", ins: "cos()", back: 1, title: "余弦 cos()" },
      { label: "tan", ins: "tan()", back: 1, title: "正切 tan()" }
    ];
    commonKeys.forEach(function (k) {
      opsRow.appendChild(makeKeyBtn(k.label, k.title, "", function () {
        insertAtCursor(inp, k.ins, k.back);
      }));
    });
    opsRow.appendChild(makeKeyBtn("⌫", "退格", "is-util", function () {
      var start = typeof inp.selectionStart === "number" ? inp.selectionStart : inp.value.length;
      var end = typeof inp.selectionEnd === "number" ? inp.selectionEnd : inp.value.length;
      if (start !== end) {
        inp.value = inp.value.slice(0, start) + inp.value.slice(end);
        try { inp.focus(); inp.setSelectionRange(start, start); } catch (e) {}
      } else if (start > 0) {
        inp.value = inp.value.slice(0, start - 1) + inp.value.slice(end);
        try { inp.focus(); inp.setSelectionRange(start - 1, start - 1); } catch (e) {}
      }
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    }));
    opsRow.appendChild(makeKeyBtn("清空", "清空输入", "is-util", function () {
      inp.value = "";
      try { inp.focus(); } catch (e) {}
      inp.dispatchEvent(new Event("input", { bubbles: true }));
    }));

    keypad.appendChild(opsRow);
    wrap.appendChild(keypad);

    if (keypadMode === "collapsed") {
      keypad.hidden = true;
      toggleBtn.textContent = "展开符号键盘";
    }
    toggleBtn.addEventListener("click", function () {
      keypad.hidden = !keypad.hidden;
      toggleBtn.textContent = keypad.hidden ? "展开符号键盘" : "收起符号键盘";
    });

    field.appendChild(wrap);
  }

  /* 3. Numeric Adapter */
  registerKind("numeric", {
    label: "数值",
    mount: function (ctx) {
      var field = el("div", "q-field");
      var lab2 = el("label", "q-label", "你的答案");
      lab2.setAttribute("for", ctx.id + "-in");
      var inp2 = el("input", "q-input");
      inp2.id = ctx.id + "-in";
      inp2.autocomplete = "off";
      inp2.inputMode = "text";

      field.appendChild(lab2);
      field.appendChild(inp2);
      if (ctx.rootEl.dataset.unit) field.appendChild(el("span", "q-unit", ctx.rootEl.dataset.unit));
      field.appendChild(el("p", "q-note", "可直接输入分数或符号常数（如 32/9、sqrt(2)/4、2π/3），允许误差 ±" + (ctx.rootEl.dataset.tolerance || 0) +
        (ctx.rootEl.dataset.unit ? " " + ctx.rootEl.dataset.unit : "") + "。"));
      mountMathControls(ctx, field, inp2, [], false);
      ctx.body.appendChild(field);
      ctx.controls.input = inp2;
      inp2.addEventListener("input", function () { ctx.q.raw = inp2.value; if (ctx.persist) ctx.persist(false); });
      inp2.addEventListener("keydown", function (e) { if (e.key === "Enter") ctx.bCheck.click(); });
    },
    getRawAnswer: function (ctx) {
      return ctx.controls.input ? ctx.controls.input.value : "";
    },
    judge: function (ctx) {
      var raw = ctx.controls.input ? ctx.controls.input.value : "";
      if (!raw.trim()) {
        ctx.feedback.textContent = "先填写答案。";
        ctx.feedback.dataset.tone = "info";
        return null;
      }
      ctx.q.raw = raw;
      var v = Number(raw.trim());
      if (!Number.isFinite(v)) {
        var parsed = parseMathExpr(raw, []);
        if (parsed.error) {
          ctx.feedback.textContent = "表达式语法待检查（例如括号不匹配或符号未完整），修正后再点检查。";
          ctx.feedback.dataset.tone = "info";
          return null;
        }
        var varErr = validateUnknownVars(parsed.ast, [], false);
        if (varErr) {
          ctx.feedback.textContent = varErr;
          ctx.feedback.dataset.tone = "info";
          return null;
        }
        v = evalMathAst(parsed.ast, {});
      }
      var expected = Number(ctx.rootEl.dataset.expected);
      var tol = Number(ctx.rootEl.dataset.tolerance || 0);
      var res = Number.isFinite(v) && Number.isFinite(expected) && Number.isFinite(tol) && tol >= 0 && Math.abs(v - expected) <= tol;
      ctx.controls.lastJudge = res;
      return res;
    },
    reveal: function (ctx, ok) {
      if (!ok || ctx.controls.lastJudge === true) return;
      if (ctx.controls.input) {
        ctx.controls.input.value = ctx.rootEl.dataset.expectedLabel || ctx.rootEl.dataset.expected || "";
        ctx.controls.input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    },
    lock: function (ctx) {
      if (ctx.controls.input) ctx.controls.input.readOnly = true;
      if (ctx.controls.keypadButtons) ctx.controls.keypadButtons.forEach(function (b) { b.disabled = true; });
    }
  });

  /* 4. Fill Adapter */
  registerKind("fill", {
    label: "填空",
    mount: function (ctx) {
      var field = el("div", "q-field");
      var lab2 = el("label", "q-label", "填写答案");
      lab2.setAttribute("for", ctx.id + "-in");
      var inp2 = el("input", "q-input");
      inp2.id = ctx.id + "-in";
      inp2.autocomplete = "off";

      field.appendChild(lab2);
      field.appendChild(inp2);
      if (ctx.rootEl.dataset.unit) field.appendChild(el("span", "q-unit", ctx.rootEl.dataset.unit));

      var mathMode = ctx.rootEl.dataset.math;
      if (mathMode) {
        var acc = [];
        try { acc = JSON.parse(ctx.rootEl.dataset.accepted || "[]"); } catch (e) { acc = []; }
        var explicitVars = parseListAttr(ctx.rootEl.dataset.vars);
        var allowedVars = explicitVars.length ? explicitVars : collectAcceptedVars(acc);
        ctx.controls.allowedVars = allowedVars;
        ctx.controls.isSymbolic = true;
        mountMathControls(ctx, field, inp2, allowedVars, true);
      } else if (ctx.rootEl.dataset.keypad) {
        mountMathControls(ctx, field, inp2, parseListAttr(ctx.rootEl.dataset.vars), true);
      }

      ctx.body.appendChild(field);
      ctx.controls.input = inp2;
      inp2.addEventListener("input", function () { ctx.q.raw = inp2.value; if (ctx.persist) ctx.persist(false); });
      inp2.addEventListener("keydown", function (e) { if (e.key === "Enter") ctx.bCheck.click(); });
    },
    getRawAnswer: function (ctx) {
      return ctx.controls.input ? ctx.controls.input.value : "";
    },
    judge: function (ctx) {
      var raw = ctx.controls.input ? ctx.controls.input.value : "";
      if (!raw.trim()) {
        ctx.feedback.textContent = "先填写答案。";
        ctx.feedback.dataset.tone = "info";
        return null;
      }
      ctx.q.raw = raw;
      var acc = [];
      try { acc = JSON.parse(ctx.rootEl.dataset.accepted || "[]"); } catch (e) { acc = []; }
      if (ctx.rootEl.dataset.math) {
        var allowedVars = ctx.controls.allowedVars || collectAcceptedVars(acc);
        var parsed = parseMathExpr(raw, allowedVars);
        if (parsed.error) {
          ctx.feedback.textContent = "表达式语法待检查（例如括号不匹配或符号未完整），修正后再点检查。";
          ctx.feedback.dataset.tone = "info";
          return null;
        }
        var varErr = validateUnknownVars(parsed.ast, allowedVars, true);
        if (varErr) {
          ctx.feedback.textContent = varErr;
          ctx.feedback.dataset.tone = "info";
          return null;
        }
        var okSym = Array.isArray(acc) && symbolicEquivalent(parsed.ast, acc, allowedVars);
        ctx.controls.lastJudge = okSym;
        return okSym;
      }
      var cs = ctx.rootEl.dataset.caseSensitive === "true";
      var okFill = Array.isArray(acc) && acc.some(function (a) { return norm(a, cs) === norm(raw, cs); });
      ctx.controls.lastJudge = okFill;
      return okFill;
    },
    reveal: function (ctx, ok) {
      if (!ok || ctx.controls.lastJudge === true) return;
      try {
        var acc = JSON.parse(ctx.rootEl.dataset.accepted || "[]");
        if (ctx.controls.input && acc.length) {
          ctx.controls.input.value = acc[0];
          ctx.controls.input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      } catch (e) {}
    },
    lock: function (ctx) {
      if (ctx.controls.input) ctx.controls.input.readOnly = true;
      if (ctx.controls.keypadButtons) ctx.controls.keypadButtons.forEach(function (b) { b.disabled = true; });
    }
  });

  /* 5. Open Question Adapter */
  registerKind("open", {
    label: "开放",
    checkButtonText: "保存并查看对照要点",
    mount: function (ctx) {
      var field3 = el("div", "q-field");
      var lab3 = el("label", "q-label", "写下你的纠正、条件与反例");
      lab3.setAttribute("for", ctx.id + "-in");
      var ta = el("textarea", "q-textarea");
      ta.id = ctx.id + "-in";
      var cnt = el("span", "q-count", "0 字");
      ta.addEventListener("input", function () {
        cnt.textContent = ta.value.length + " 字";
        ctx.q.raw = ta.value;
        if (ctx.persist) ctx.persist(false);
      });
      field3.appendChild(lab3);
      field3.appendChild(ta);
      field3.appendChild(cnt);
      ctx.body.appendChild(field3);
      ctx.controls.input = ta;
      ctx.controls.countEl = cnt;
      if (ctx.keySrc) ctx.keySrc.remove();
    },
    getRawAnswer: function (ctx) {
      return ctx.controls.input ? ctx.controls.input.value : "";
    },
    submit: function (ctx) {
      var rawText = ctx.controls.input ? ctx.controls.input.value : "";
      if (!rawText.trim()) {
        if (ctx.controls.input) ctx.controls.input.focus();
        ctx.feedback.textContent = "先写下自己的回答。";
        ctx.feedback.dataset.tone = "info";
        return;
      }
      ctx.q.raw = rawText;
      ctx.q.attempts = 1;
      ctx.q.committed = true;
      ctx.q.answerViewed = true;
      // 先 dispatch RAW_ANSWER 再 KEY_VIEWED：store 同步 reduce，顺序决定这次查看是自查还是辅助。
      ctx.dispatch({ type: EVIDENCE.RAW_ANSWER, id: ctx.id, value: rawText });
      ctx.dispatch({ type: EVIDENCE.KEY_VIEWED, id: ctx.id });
      ctx.key.hidden = false;
      renderMath(ctx.key);
      ctx.lock();
      ctx.setState("saved", "info", "回答已保存并锁定，请对照要点自查差距。");
      if (ctx.persist) ctx.persist(true);
    },
    lock: function (ctx) {
      if (ctx.controls.input) ctx.controls.input.readOnly = true;
    }
  });

  /* 6. Dialogue Adapter */
  registerKind("dialogue", {
    label: "对话",
    checkButtonText: "保存本轮并继续",
    mount: function (ctx) {
      var wrap = el("div", "q-turns");
      var turns = [];
      if (ctx.turnsSrc) {
        Array.prototype.forEach.call(ctx.turnsSrc.children, function (li, i) {
          var t = el("div", "q-turn");
          t.hidden = i > 0;
          // records.js 按 [data-dialogue-turn] / [data-dialogue-prompt] 收集轮次
          // 原文与追问类型（learning.records 契约），这里同时挂两套属性。
          t.dataset.dialogueTurn = String(i + 1);
          t.dataset.guidance = li.dataset.guidance || "question";
          var promptText = li.dataset.prompt || li.textContent.trim();
          var p = el("label", "q-turn-prompt", promptText);
          p.setAttribute("for", ctx.id + "-t" + i);
          p.setAttribute("data-dialogue-prompt", "");
          var ta2 = el("textarea", "q-textarea");
          ta2.id = ctx.id + "-t" + i;
          ta2.addEventListener("input", function () { if (ctx.persist) ctx.persist(false); });
          t.appendChild(p);
          t.appendChild(ta2);
          wrap.appendChild(t);
          turns.push({ node: t, ta: ta2, guidance: li.dataset.guidance });
        });
        ctx.turnsSrc.remove();
      }
      ctx.body.appendChild(wrap);
      ctx.controls.turns = turns;
      ctx.controls.cur = 0;
    },
    getRawAnswer: function (ctx) {
      var turns = ctx.controls.turns || [];
      var cur = turns[ctx.controls.cur];
      return cur ? cur.ta.value : "";
    },
    submit: function (ctx) {
      var cur = ctx.controls.turns[ctx.controls.cur];
      if (!cur) return;
      var val = cur.ta.value;
      if (!val.trim()) {
        cur.ta.focus();
        ctx.feedback.textContent = "先留下自己的回答，再继续。";
        ctx.feedback.dataset.tone = "info";
        return;
      }
      cur.ta.readOnly = true;
      cur.node.dataset.done = "";
      ctx.q.attempts = ctx.controls.cur + 1;
      var turnId = String(ctx.controls.cur + 1);
      ctx.dispatch({ type: EVIDENCE.TURN_RAW, id: ctx.id, turn: turnId, value: val });
      ctx.dispatch({ type: EVIDENCE.TURN_SUBMITTED, id: ctx.id, turn: turnId });

      if (ctx.controls.cur + 1 < ctx.controls.turns.length) {
        ctx.controls.cur++;
        var nextTurn = ctx.controls.turns[ctx.controls.cur];
        nextTurn.node.hidden = false;
        if (nextTurn.guidance) ctx.setAssistance(nextTurn.guidance);
        nextTurn.ta.focus();
        if (ctx.controls.cur + 1 === ctx.controls.turns.length) ctx.bCheck.textContent = "保存最后一轮";
        ctx.setState("idle", "info", "上一轮已保留。请回答新的追问。");
      } else {
        ctx.bCheck.disabled = true;
        ctx.setState("saved", "info", "各轮回答已保留，点击“复制并提交学习记录”交给老师评估。");
      }
      ctx.meta.textContent = "已完成 " + ctx.q.attempts + "/" + ctx.controls.turns.length + " 轮" + (ctx.q.hints ? " · 提示 " + ctx.q.hints : "");
      if (ctx.persist) ctx.persist(true);
    },
    lock: function (ctx) {
      if (ctx.controls.turns) {
        ctx.controls.turns.forEach(function (t) { t.ta.readOnly = true; });
      }
    }
  });

  /* ---- Modern Question Enhancer (Architecture §7.4) ---- */

  function enhanceModernQuestion(rootEl, index, store) {
    if (rootEl.dataset.kitEnhanced === "true") return;
    rootEl.dataset.kitEnhanced = "true";

    var kind = rootEl.dataset.kind || "choice";
    var id = rootEl.dataset.questionId || ("q" + (index + 1));
    var maxAttempts = Number(rootEl.dataset.maxAttempts || 2);
    var lesson = rootEl.closest(".lesson") || document.querySelector(".lesson") || document.body;
    var isRestoring = false;

    var q = {
      root: rootEl,
      id: id,
      kind: kind,
      attempts: 0,
      hints: 0,
      verdict: "",
      firstTryCorrect: null,
      observedAssistance: null,
      revealed: false,
      locked: false,
      committed: false,
      answerViewed: false,
      viewedBeforeCommit: false,
      raw: null
    };
    questionsList.push(q);

    var stem = rootEl.querySelector("[data-stem]");
    var optsSrc = rootEl.querySelector("[data-options]");
    var hintsSrc = rootEl.querySelector("[data-hints]");
    var explainSrc = rootEl.querySelector("[data-explain]");
    var keySrc = rootEl.querySelector("[data-key]");
    var turnsSrc = rootEl.querySelector("[data-turns]");

    var hintNodes = hintsSrc ? Array.prototype.slice.call(hintsSrc.children) : [];
    var explainHtml = explainSrc ? explainSrc.innerHTML : "";
    var keyHtml = keySrc ? keySrc.innerHTML : "";

    rootEl.classList.add("question");
    rootEl.dataset.state = "idle";
    rootEl.setAttribute("data-role", "evidence");
    if (!rootEl.id) rootEl.id = id;
    if (stem && !stem.id) stem.id = id + "-stem";
    rootEl.setAttribute("aria-labelledby", stem ? stem.id : id);

    var head = el("div", "q-head");
    head.appendChild(el("span", "q-no", "Q" + (index + 1)));
    head.appendChild(el("span", "q-type", KIND_LABEL[kind] || kind));
    var stateChip = el("span", "q-state", STATE_LABEL.idle);
    head.appendChild(stateChip);
    var meta = el("span", "q-meta", "");
    head.appendChild(meta);

    if (stem) stem.classList.add("q-stem");

    var body = el("div", "q-body");
    var controls = {};
    var feedback = el("p", "q-feedback");
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");

    var hintBox = el("div", "q-hints");
    hintBox.setAttribute("aria-live", "polite");

    var explain = el("div", "q-explain");
    explain.hidden = true;
    explain.innerHTML = "<b>解析</b>" + explainHtml;

    var key = el("div", "q-key");
    key.hidden = true;
    key.innerHTML = "<b>对照要点</b>" + keyHtml;

    var adapter = getKind(kind) || getKind("choice");

    var actions = el("div", "q-actions");
    var bHint = el("button", "btn ghost", "需要提示");
    bHint.type = "button";
    var defaultCheckText = adapter && adapter.checkButtonText ? adapter.checkButtonText : "检查答案";
    var bCheck = el("button", "btn primary", defaultCheckText);
    bCheck.type = "button";
    var bReveal = el("button", "btn", "查看答案");
    bReveal.type = "button";
    bReveal.hidden = true;

    if (hintNodes.length) actions.appendChild(bHint);
    actions.appendChild(bCheck);
    actions.appendChild(bReveal);

    function dispatch(action) {
      if (store && store.dispatch) store.dispatch(action);
    }

    function setAssistance(level) {
      if (q.observedAssistance === "ai_guided") return;
      if (level === "ai_guided" || (q.observedAssistance !== "with_hints" && level === "with_hints")) {
        q.observedAssistance = level;
      }
      rootEl.dataset.observedAssistance = q.observedAssistance;
      dispatch({ type: EVIDENCE.OBSERVED_ASSISTANCE, id: id, value: q.observedAssistance });
    }

    function setState(s, tone, msg) {
      q.verdict = s;
      rootEl.dataset.state = s;
      rootEl.dataset.attempts = String(q.attempts);
      rootEl.dataset.hintUsed = q.hints > 0 ? "true" : "false";
      if (q.observedAssistance) {
        rootEl.dataset.observedAssistance = q.observedAssistance;
      }

      stateChip.textContent = STATE_LABEL[s] || s;
      feedback.textContent = msg || "";
      feedback.dataset.tone = tone || "";
      feedback.dataset.state = s;

      var parts = [];
      if (q.attempts) parts.push("第 " + q.attempts + " 次作答");
      if (q.hints) parts.push("提示 " + q.hints + "/" + hintNodes.length);
      if (s === "correct" || s === "saved") {
        parts.push(q.hints > 0 ? (q.observedAssistance === "ai_guided" ? "AI引导" : "用过提示") : "未用提示");
      }
      meta.textContent = parts.join(" · ");
      updateSummary();
    }

    function lock() {
      q.locked = true;
      rootEl.dataset.locked = "";
      actions.querySelectorAll("button").forEach(function (b) {
        if (b !== bReveal) b.disabled = true;
      });
      if (adapter && adapter.lock) {
        adapter.lock(ctx);
      }
      bReveal.hidden = true;
    }

    function snapshotQuestion() {
      var snap = {
        kind: kind,
        raw: adapter && adapter.getRawAnswer ? adapter.getRawAnswer(ctx) : (q.raw || ""),
        attempts: q.attempts,
        hints: q.hints,
        hintUsed: q.hints > 0,
        verdict: q.verdict,
        firstTryCorrect: q.firstTryCorrect,
        observedAssistance: q.observedAssistance,
        revealed: q.revealed,
        locked: q.locked,
        committed: q.committed,
        answerViewed: q.answerViewed,
        viewedBeforeCommit: q.viewedBeforeCommit
      };
      if (controls.inputs && (kind === "choice" || kind === "multi")) {
        var indices = [];
        controls.inputs.forEach(function (x, idx) { if (x.input.checked) indices.push(idx); });
        snap.checkedIndices = indices;
      }
      if (controls.turns && kind === "dialogue") {
        var turnsSnap = {};
        controls.turns.forEach(function (t, idx) {
          turnsSnap[String(idx + 1)] = {
            raw: t.ta.value,
            submitted: t.node.hasAttribute("data-done")
          };
        });
        snap.turns = turnsSnap;
        snap.curTurn = controls.cur || 0;
      }
      return snap;
    }

    function persist(immediate) {
      if (isRestoring) return;
      if (kit.records && kit.records.saveQuestion) {
        kit.records.saveQuestion(lesson, id, snapshotQuestion(), immediate);
      }
    }

    function restoreFromSaved(saved) {
      if (!saved || typeof saved !== "object") return;
      isRestoring = true;
      try {
        q.attempts = Number(saved.attempts || 0);
        q.verdict = saved.verdict || "";
        q.firstTryCorrect = saved.firstTryCorrect !== undefined ? saved.firstTryCorrect : null;
        q.observedAssistance = saved.observedAssistance || null;
        q.revealed = !!saved.revealed;
        q.locked = !!saved.locked;
        q.committed = !!(saved.committed || saved.locked || saved.attempts > 0 || saved.verdict === "saved");
        q.answerViewed = !!(saved.answerViewed || saved.revealed || saved.verdict === "saved");
        q.viewedBeforeCommit = !!saved.viewedBeforeCommit;
        q.raw = saved.raw != null ? saved.raw : (saved.rawAnswer || "");

        /* 恢复选项或输入值 */
        if (controls.inputs && (kind === "choice" || kind === "multi")) {
          var indices = Array.isArray(saved.checkedIndices) ? saved.checkedIndices : null;
          if (indices) {
            controls.inputs.forEach(function (x, idx) {
              x.input.checked = indices.indexOf(idx) !== -1;
            });
          } else if (q.raw) {
            var parts = String(q.raw).split("；").map(function (s) { return s.trim(); });
            controls.inputs.forEach(function (x) {
              var t = x.text.trim();
              x.input.checked = parts.indexOf(t) !== -1;
            });
          }
        } else if (controls.input) {
          controls.input.value = q.raw || "";
          if (controls.countEl) controls.countEl.textContent = controls.input.value.length + " 字";
          if (kind === "numeric" || kind === "fill") {
            controls.input.dispatchEvent(new Event("input", { bubbles: true }));
          }
        } else if (controls.turns && kind === "dialogue" && saved.turns) {
          var nextCur = 0;
          controls.turns.forEach(function (t, idx) {
            var td = saved.turns[String(idx + 1)];
            if (td) {
              t.ta.value = td.raw || "";
              t.node.hidden = false;
              if (td.submitted) {
                t.ta.readOnly = true;
                t.node.dataset.done = "";
                nextCur = idx + 1;
              }
            }
          });
          if (nextCur < controls.turns.length) {
            controls.cur = nextCur;
            controls.turns[nextCur].node.hidden = false;
            if (nextCur + 1 === controls.turns.length) bCheck.textContent = "保存最后一轮";
          } else if (controls.turns.length > 0) {
            controls.cur = controls.turns.length - 1;
            bCheck.disabled = true;
            q.locked = true;
          }
        }

        /* 恢复已展开的提示 */
        var targetHints = Math.min(Number(saved.hints || (saved.hintUsed ? 1 : 0)), hintNodes.length);
        hintBox.innerHTML = "";
        q.hints = 0;
        for (var hi = 0; hi < targetHints; hi++) {
          var hn = hintNodes[hi];
          var hp = el("p", "q-hint");
          hp.innerHTML = "<b>提示 " + (hi + 1) + "</b>" + hn.innerHTML;
          hintBox.appendChild(hp);
          renderMath(hp);
          q.hints++;
        }
        if (hintNodes.length) {
          if (q.hints >= hintNodes.length) {
            bHint.disabled = true;
            bHint.textContent = "提示已用完";
          } else if (q.hints > 0) {
            bHint.textContent = "再来一个提示 (" + q.hints + "/" + hintNodes.length + ")";
          }
        }

        /* 同步恢复 evidenceStore 以便重新导出完整记录 */
        if (kit.records && kit.records.hydrateQuestionInStore) {
          kit.records.hydrateQuestionInStore(store, id, saved);
        }

        /* 恢复判定、解析、对照要点与锁定状态 */
        if (q.verdict === "correct") {
          controls.lastJudge = true;
          if (adapter && adapter.reveal) adapter.reveal(ctx, true);
          explain.hidden = false;
          renderMath(explain);
          lock();
          setState("correct", "correct", "已恢复上次作答：回答正确。");
        } else if (q.verdict === "saved") {
          if (kind === "open") {
            key.hidden = false;
            renderMath(key);
          }
          lock();
          setState("saved", "info", "已恢复上次保存的回答（已锁定）。");
        } else if (q.verdict === "incorrect") {
          if (q.revealed) {
            if (adapter && adapter.reveal) adapter.reveal(ctx, true);
            explain.hidden = false;
            renderMath(explain);
            lock();
            setState("incorrect", "incorrect", "已恢复上次作答（已查看答案与解析）。");
          } else {
            if (adapter && adapter.reveal) adapter.reveal(ctx, false);
            var left = maxAttempts - q.attempts;
            if (left <= 0) bReveal.hidden = false;
            bCheck.textContent = "再检查一次";
            setState("incorrect", "incorrect", left > 0
              ? "已恢复上次作答：还不对，还可以再试 " + left + " 次。"
              : "已恢复上次作答：可以继续尝试，或查看答案与解析。");
          }
        } else if (q.hints > 0 || (q.raw && String(q.raw).trim())) {
          setState("idle", "info", "已恢复上次未提交的草稿。");
        }
      } finally {
        isRestoring = false;
      }
    }

    var ctx = {
      rootEl: rootEl,
      id: id,
      kind: kind,
      body: body,
      stem: stem,
      optsSrc: optsSrc,
      keySrc: keySrc,
      turnsSrc: turnsSrc,
      explain: explain,
      key: key,
      q: q,
      dispatch: dispatch,
      renderMath: renderMath,
      bCheck: bCheck,
      bReveal: bReveal,
      feedback: feedback,
      meta: meta,
      setState: setState,
      setAssistance: setAssistance,
      lock: lock,
      persist: persist,
      controls: controls
    };

    if (adapter && adapter.mount) {
      adapter.mount(ctx);
    }

    if (hintsSrc) hintsSrc.remove();
    if (explainSrc) explainSrc.remove();

    rootEl.innerHTML = "";
    rootEl.appendChild(head);
    if (stem) rootEl.appendChild(stem);
    rootEl.appendChild(body);
    rootEl.appendChild(hintBox);
    rootEl.appendChild(actions);
    rootEl.appendChild(feedback);
    rootEl.appendChild(explain);
    rootEl.appendChild(key);

    bHint.addEventListener("click", function () {
      if (q.hints >= hintNodes.length) return;
      var hintNode = hintNodes[q.hints];
      var p = el("p", "q-hint");
      p.innerHTML = "<b>提示 " + (q.hints + 1) + "</b>" + hintNode.innerHTML;
      hintBox.appendChild(p);
      renderMath(p);

      var guidance = hintNode.dataset.guidance === "ai_guided" ? "ai_guided" : "with_hints";
      setAssistance(guidance);
      q.hints++;

      dispatch({ type: EVIDENCE.HINT, id: id });

      if (q.hints >= hintNodes.length) {
        bHint.disabled = true;
        bHint.textContent = "提示已用完";
      } else {
        bHint.textContent = "再来一个提示 (" + q.hints + "/" + hintNodes.length + ")";
      }
      setState(q.verdict || "idle", feedback.dataset.tone, feedback.textContent);
      persist(true);
    });

    bCheck.addEventListener("click", function () {
      if (adapter && adapter.submit) {
        adapter.submit(ctx);
        return;
      }

      if (!adapter || !adapter.judge) return;
      var ok = adapter.judge(ctx);
      if (ok === null) return;
      q.attempts++;
      q.committed = true;
      if (q.firstTryCorrect === null) q.firstTryCorrect = !!ok;

      var rawAns = adapter.getRawAnswer ? adapter.getRawAnswer(ctx) : q.raw;
      q.raw = rawAns;
      dispatch({ type: EVIDENCE.RAW_ANSWER, id: id, value: rawAns });
      dispatch({ type: EVIDENCE.ATTEMPT, id: id });
      dispatch({ type: EVIDENCE.VERDICT, id: id, value: ok ? "correct" : "incorrect" });

      if (ok) {
        if (adapter.reveal) adapter.reveal(ctx, true);
        explain.hidden = false;
        renderMath(explain);
        lock();
        setState("correct", "correct", "回答正确。请用一句话说明判断依据。");
      } else {
        if (adapter.reveal) adapter.reveal(ctx, false);
        var left = maxAttempts - q.attempts;
        if (left <= 0) bReveal.hidden = false;
        bCheck.textContent = "再检查一次";
        setState("incorrect", "incorrect", left > 0 ?
          "还不对，再检查题干条件。还可以再试 " + left + " 次。" :
          "还不对。可以继续尝试，或查看答案与解析。");
      }
      persist(true);
    });

    bReveal.addEventListener("click", function () {
      if (adapter && adapter.reveal) adapter.reveal(ctx, true);
      explain.hidden = false;
      renderMath(explain);
      lock();
      q.answerViewed = true;
      if (!q.committed) q.viewedBeforeCommit = true;
      q.revealed = true;
      dispatch({ type: EVIDENCE.KEY_VIEWED, id: id });
      setState("incorrect", "incorrect", "已显示答案。回头想想：当时哪一步判断偏了？");
      persist(true);
    });

    setState("idle", "", "");
    meta.textContent = "";

    var existing = kit.records && kit.records.getSavedQuestion ? kit.records.getSavedQuestion(lesson, id) : null;
    if (existing) {
      restoreFromSaved(existing);
    }
    if (kit.records && kit.records.onHydrate) {
      kit.records.onHydrate(function (hydratedLesson, draft) {
        if (hydratedLesson === lesson && draft && draft.questions && draft.questions[id]) {
          restoreFromSaved(draft.questions[id]);
        }
      });
    }
  }

  /* ---- Main Init ---- */

  var questionsInitialized = false;

  function initQuestions() {
    if (questionsInitialized) return;
    questionsInitialized = true;
    if (typeof document === "undefined") return;
    var lesson = document.querySelector(".lesson") || document.body;
    var store = lesson.__evidenceStore;

    if (!store && LearnKit && LearnKit.createStore && kit.records && kit.records.evidenceModel) {
      store = LearnKit.createStore(kit.records.evidenceModel());
      lesson.__evidenceStore = store;
    }

    // Process modern questions
    var modernSelector = "section.question, .question[data-kind], section[data-question-id][data-kind], section[data-question-id]:has([data-stem])";
    var modernEls = Array.prototype.slice.call(document.querySelectorAll(modernSelector));
    modernEls.forEach(function (qEl, i) {
      enhanceModernQuestion(qEl, i, store);
    });

    // Support legacy answer elements ([data-answer-input] + [data-answer-check])
    var legacySelector = "[data-question-id]:has([data-answer-input]), section[data-question-id][data-answer-kind]";
    var legacyEls = Array.prototype.slice.call(document.querySelectorAll(legacySelector));
    legacyEls.forEach(function (task) {
      if (task.dataset.kitEnhanced === "true") return;
      task.dataset.kitEnhanced = "true";
      var id = task.dataset.questionId;
      var input = task.querySelector("[data-answer-input]");
      var button = task.querySelector("[data-answer-check]");
      var feedback = task.querySelector("[data-role~=answer-feedback]") || task.querySelector("[data-role=answer-feedback]");
      function normalize(value) {
        var text = String(value).normalize("NFKC").trim();
        return task.dataset.caseSensitive === "true" ? text : text.toLocaleLowerCase();
      }
      if (input) {
        input.addEventListener("input", function () {
          var curStore = (lesson && lesson.__evidenceStore) || store;
          if (curStore && curStore.dispatch) {
            curStore.dispatch({ type: EVIDENCE.RAW_ANSWER, id: id, value: input.value });
          }
        });
      }
      if (button && input) {
        button.addEventListener("click", function () {
          var raw = input.value;
          if (!raw.trim()) {
            if (feedback) feedback.textContent = "先填写答案。";
            return;
          }
          var correct = false;
          if (task.dataset.answerKind === "numeric") {
            var value = Number(raw), expected = Number(task.dataset.expected);
            var tolerance = Number(task.dataset.tolerance || 0);
            correct = Number.isFinite(value) && Number.isFinite(expected) && Number.isFinite(tolerance) && tolerance >= 0 && Math.abs(value - expected) <= tolerance;
          } else {
            var accepted = [];
            try { accepted = JSON.parse(task.dataset.accepted || "[]"); } catch (e) { accepted = []; }
            correct = Array.isArray(accepted) && accepted.some(function (answer) {
              return typeof answer === "string" && normalize(answer) === normalize(raw);
            });
          }
          var curStore = (lesson && lesson.__evidenceStore) || store;
          if (curStore && curStore.dispatch) {
            curStore.dispatch({ type: EVIDENCE.RAW_ANSWER, id: id, value: raw });
            curStore.dispatch({ type: EVIDENCE.ATTEMPT, id: id });
            curStore.dispatch({ type: EVIDENCE.VERDICT, id: id, value: correct ? "correct" : "incorrect" });
          }
          if (feedback) {
            feedback.textContent = correct ? (task.dataset.correctText || "本题正确。请解释依据。") : (task.dataset.incorrectText || "再检查条件与方法。");
            feedback.dataset.state = correct ? "correct" : "incorrect";
          }
        });
      }
    });

    updateSummary();

    if (kit.ready && kit.ready.markReady) {
      kit.ready.markReady("learning.question");
    }
  }

  kit.question = {
    registerKind: registerKind,
    getKind: getKind,
    adapters: kindAdapters,
    enhance: enhanceModernQuestion,
    updateSummary: updateSummary,
    init: initQuestions,
    _math: {
      normalize: normalizeMathInput,
      parse: parseMathExpr,
      evalAst: evalMathAst,
      symbolicEquivalent: symbolicEquivalent,
      astToTex: astToTex,
      collectVars: collectMathVars,
      validateVars: validateUnknownVars
    }
  };

  if (kit.registerModule) {
    kit.registerModule("learning.question", kit.question);
  }

  // Standalone fallback: only listen to DOMContentLoaded if not managed by kit registry
  if (!kit.registerModule && typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initQuestions);
    else initQuestions();
  }
})(typeof window !== "undefined" ? window : globalThis);
