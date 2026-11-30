(() => {
  if (!window.CSS || !CSS.highlights || typeof Highlight === "undefined") return;

  const DEFAULTS = {
    power: true, // расширение включено целиком
    enabled: true, // подсветка ё
    autofix: true, // автозамена при вводе (после пробела и т. п.)
    linkCom: true, // ссылки: .com -> .ru
    linkHttps: true, // ссылки: убрать https://
    linkDot: true, // знак препинания после ссылки в конце абзаца
    color: "yellow",
    level: 1,
    urlPattern: "helpdesk",
    customSafe: "",
    customHint: "",
  };
  let cfg = { ...DEFAULTS };
  let patterns = [];
  let siteOk = false; // адрес страницы подходит под шаблон
  let running = false; // подсветка запущена
  let dead = false; // остановлено после ошибок или обновления расширения
  let errorCount = 0;

  const MAX_NODE_CHARS = 300000; // огромные куски текста (логи и т. п.) пропускаем
  const MAX_FIELD_CHARS = 100000;
  // В редакторах кода автозамену не трогаем.
  const NO_FIX_SELECTOR = "pre, code, .monaco-editor, .cm-editor, .CodeMirror, [data-language]";

  const alive = () => !!(window.chrome && chrome.runtime && chrome.runtime.id);

  // Ошибка внутри расширения не должна ломать страницу: ловим её, а если ошибки
  // повторяются или расширение обновили, тихо останавливаемся на этой странице.
  function guard(fn) {
    return function (...args) {
      if (dead) return undefined;
      if (!alive()) {
        shutdown();
        return undefined;
      }
      try {
        return fn.apply(this, args);
      } catch (err) {
        if (++errorCount > 25) shutdown();
        return undefined;
      }
    };
  }

  function shutdown() {
    if (dead) return;
    dead = true;
    try {
      if (running) stop();
      setListeners(false);
      applyTone(false);
    } catch (err) {
      /* уже останавливаемся */
    }
  }

  const SKIP_SELECTOR = "script, style, noscript, textarea, input, code, pre";
  const TEXT_TYPES = new Set(["text", "search"]);
  const WORD = /[а-яё]+/gi;
  const CYR = /[а-яё]/i;

  const linksOn = () => cfg.linkCom || cfg.linkHttps || cfg.linkDot;

  /* ---------- Словарь (собирается только на подходящих сайтах) ---------- */

  const dict = new Map(); // однозначные: подсветка + автозамена
  const hintDict = new Map(); // неоднозначные: только подсветка
  let dictReady = false;

  function loadWords(text, into, other) {
    for (const w of String(text || "").split(/[\s,;]+/)) {
      const lower = w.toLowerCase();
      if (!lower.includes("ё") || !/^[а-яё]+$/.test(lower)) continue;
      const key = lower.replaceAll("ё", "е");
      into.set(key, lower);
      other.delete(key);
    }
  }

  function buildDict() {
    dict.clear();
    hintDict.clear();
    loadWords(YO_SAFE, dict, hintDict);
    loadWords(YO_HIGHLIGHT_ONLY, hintDict, dict);
    // Свои слова главнее встроенных.
    loadWords(cfg.customSafe, dict, hintDict);
    loadWords(cfg.customHint, hintDict, dict);
    dictReady = true;
  }

  const needsYo = (word) => dict.has(word) || hintDict.has(word);

  /* ---------- Адрес сайта и цвет ---------- */

  function setPatterns(value) {
    patterns = String(value || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  }

  // Пустой список = работает на всех сайтах.
  function siteMatch() {
    if (!patterns.length) return true;
    const origins = Array.from(location.ancestorOrigins || []);
    const haystack = [location.href, ...origins].join(" ").toLowerCase();
    return patterns.some((p) => haystack.includes(p));
  }

  function applyTone(on) {
    const root = document.documentElement;
    if (on) root.dataset.yoTone = cfg.color + "-" + cfg.level;
    else delete root.dataset.yoTone;
  }

  /* ---------- Правила для ссылок ---------- */

  const TLD = "com|ru|net|org|su|io|me|info|biz|app|dev|ai|co|tv|team|online|site|cc|by|kz|ua|pro|cloud|tech|xyz";
  // Ссылка со схемой (любой домен) или без схемы (только известные домены).
  // Не срабатывает внутри слов и адресов электронной почты.
  const URL_RE = new RegExp(
    "(?<![\\p{L}\\p{N}_@./-])" +
      "(?:https?:\\/\\/(?:[a-z0-9-]+\\.)+[a-z]{2,}|(?:[a-z0-9-]+\\.)+(?:" + TLD + ")(?![a-z0-9-]))" +
      "(?::\\d+)?(?:[/?#][^\\s<>\"«»]*)?",
    "giu"
  );
  const LINK_QUICK = new RegExp("https?:\\/\\/|\\.(?:" + TLD + ")(?![a-z0-9-])", "i");
  const PUNCT = ".,;:!?…)]}»\"'";
  const PUNCT_RUN = /^[.,;:!?…)\]}»"']+/;
  const BLOCK = new Set([
    "P", "DIV", "LI", "UL", "OL", "TD", "TH", "TR", "TABLE", "BLOCKQUOTE", "PRE", "H1", "H2", "H3",
    "H4", "H5", "H6", "SECTION", "ARTICLE", "HEADER", "FOOTER", "MAIN", "ASIDE", "FORM", "DD", "DT",
    "FIGURE", "DETAILS", "BODY",
  ]);

  // Конец абзаца в DOM: после узла нет текста до разрыва строки или границы блока.
  function domParagraphEnd(node) {
    for (let n = node; n && n !== document.body; n = n.parentNode) {
      for (let s = n.nextSibling; s; s = s.nextSibling) {
        if (s.nodeType === Node.TEXT_NODE) {
          if (/\S/.test(s.nodeValue)) return false;
        } else if (s.nodeType === Node.ELEMENT_NODE) {
          if (s.tagName === "BR" || BLOCK.has(s.tagName)) return true;
          if (/\S/.test(s.textContent)) return false;
        }
      }
      const p = n.parentNode;
      if (p && p.nodeType === Node.ELEMENT_NODE && BLOCK.has(p.tagName)) return true;
    }
    return true;
  }

  // Длина ссылки без знаков препинания на конце. Закрывающая скобка остаётся частью
  // ссылки, если в ней есть открывающая (например, адреса из Википедии).
  function urlLength(full) {
    let end = full.length;
    while (end > 0 && PUNCT.includes(full[end - 1])) {
      if (full[end - 1] === ")") {
        const head = full.slice(0, end);
        if (head.split("(").length >= head.split(")").length) break;
      }
      end--;
    }
    return end;
  }

  // Возвращает участки [начало, конец], которые нужно подчеркнуть красным.
  // endOfNode() вызывается, когда после точки текст в узле заканчивается.
  function findLinkIssues(text, endOfNode) {
    const spans = [];
    for (const m of text.matchAll(URL_RE)) {
      const full = m[0];
      const urlLen = urlLength(full);
      const url = full.slice(0, urlLen);
      // Знаки после ссылки: и те, что попали в совпадение, и стоящие сразу за ним (кавычки, скобки).
      const extra = PUNCT_RUN.exec(text.slice(m.index + full.length));
      const tail = full.slice(urlLen) + (extra ? extra[0] : "");
      const scheme = /^https?:\/\//i.exec(url);
      if (cfg.linkHttps && scheme) spans.push([m.index, m.index + scheme[0].length]);
      if (cfg.linkCom) {
        const rest = scheme ? url.slice(scheme[0].length) : url;
        const host = rest.split(/[/:?#]/, 1)[0];
        if (/\.com$/i.test(host)) {
          const s = m.index + (scheme ? scheme[0].length : 0) + host.length - 4;
          spans.push([s, s + 4]);
        }
      }
      if (cfg.linkDot && tail) {
        const at = m.index + urlLen;
        const after = /^[ \t\u00a0]*(\n|$)/.exec(text.slice(at + tail.length));
        if (after && (after[1] === "\n" || endOfNode())) spans.push([at, at + tail.length]);
      }
    }
    return spans;
  }

  /* ---------- Подсветка текста страницы (инкрементально) ---------- */

  const yoHighlight = new Highlight();
  const linkHighlight = new Highlight();
  let nodeRanges = new WeakMap(); // текстовый узел -> { yo: Range[], link: Range[] }
  const pending = new Set(); // текстовые узлы, ждущие проверки
  let sliceTimer = 0;

  function clearNode(node) {
    const rec = nodeRanges.get(node);
    if (!rec) return;
    if (rec.yo) for (const r of rec.yo) yoHighlight.delete(r);
    if (rec.link) for (const r of rec.link) linkHighlight.delete(r);
    nodeRanges.delete(node);
  }

  // StaticRange не отслеживается браузером при каждом изменении страницы,
  // в отличие от обычного Range, поэтому тысячи подсветок не замедляют сайт.
  // Устаревшие участки мы и так пересчитываем сами (см. MutationObserver).
  function makeRange(node, start, end) {
    return new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end });
  }

  function scanText(node) {
    clearNode(node);
    const parent = node.parentElement;
    if (!parent || !visible.has(parent) || parent.closest(SKIP_SELECTOR)) return;
    const text = node.nodeValue;
    if (!text || text.length > MAX_NODE_CHARS) return;

    let yo = null;
    let link = null;

    if (cfg.enabled && /[еЕ]/.test(text)) {
      for (const m of text.matchAll(WORD)) {
        const word = m[0].toLowerCase();
        if (word.includes("ё") || !needsYo(word)) continue;
        const range = makeRange(node, m.index, m.index + m[0].length);
        yoHighlight.add(range);
        (yo ||= []).push(range);
      }
    }

    if (linksOn()) {
      let spans = LINK_QUICK.test(text) ? findLinkIssues(text, () => domParagraphEnd(node)) : null;
      // Ссылка лежит в <a>, а знак препинания идёт отдельным текстовым узлом сразу после неё.
      if (cfg.linkDot && PUNCT.includes(text[0])) {
        const prev = node.previousSibling;
        const lead = PUNCT_RUN.exec(text);
        const after = lead && /^[ \t\u00a0]*(\n|$)/.exec(text.slice(lead[0].length));
        if (after && prev && prev.nodeType === Node.ELEMENT_NODE && prev.tagName === "A" &&
            (after[1] === "\n" || domParagraphEnd(node))) {
          (spans ||= []).push([0, lead[0].length]);
        }
      }
      if (spans) {
        for (const [s, e] of spans) {
          const range = makeRange(node, s, e);
          linkHighlight.add(range);
          (link ||= []).push(range);
        }
      }
    }

    if (yo || link) nodeRanges.set(node, { yo, link });
  }

  function walk(root, fn) {
    if (root.nodeType === Node.TEXT_NODE) return fn(root);
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) fn(n);
  }

  // Подсвечиваем только то, что на экране и немного вокруг него: тысячи подсветок
  // на огромной странице заметно замедляют браузер. Остальное проверится при прокрутке.
  let visible = new WeakSet(); // элементы рядом с экраном
  let watched = new WeakSet(); // элементы, за которыми уже следим
  const io = new IntersectionObserver(guard(onIntersect), { rootMargin: "700px 0px" });

  function onIntersect(entries) {
    for (const e of entries) {
      const el = e.target;
      if (e.isIntersecting) {
        if (visible.has(el)) continue;
        visible.add(el);
        for (const c of el.childNodes) if (c.nodeType === Node.TEXT_NODE) pending.add(c);
      } else if (visible.has(el)) {
        visible.delete(el);
        for (const c of el.childNodes) if (c.nodeType === Node.TEXT_NODE) clearNode(c);
      }
    }
    kick();
  }

  function queueNode(n) {
    const p = n.parentElement;
    if (!p || p.nodeName === "SCRIPT" || p.nodeName === "STYLE") return;
    if (visible.has(p)) {
      pending.add(n);
    } else if (!watched.has(p)) {
      watched.add(p);
      io.observe(p);
    }
  }

  function enqueue(root) {
    walk(root, queueNode);
    kick();
  }

  // Работаем только в свободное время страницы: если сайт занят (анимации, поток
  // сообщений), расширение уступает ему и не отнимает кадры.
  const hasIdle = typeof window.requestIdleCallback === "function";
  const scheduleSlice = hasIdle
    ? (fn) => requestIdleCallback(fn, { timeout: 500 })
    : (fn) => setTimeout(fn, 40);
  const cancelSlice = hasIdle ? (id) => cancelIdleCallback(id) : (id) => clearTimeout(id);

  function kick() {
    if (!sliceTimer && pending.size) sliceTimer = scheduleSlice(safeSlice);
  }

  // Порции не длиннее ~8 мс, чтобы страница не подвисала даже при очень большом тексте.
  function runSlice(deadline) {
    sliceTimer = 0;
    const t0 = performance.now();
    for (const node of pending) {
      pending.delete(node);
      if (node.isConnected) scanText(node);
      else clearNode(node);
      if (performance.now() - t0 > 8) break;
      if (deadline && !deadline.didTimeout && deadline.timeRemaining() < 1) break;
    }
    if (pending.size) kick();
  }
  const safeSlice = guard(runSlice);

  // Если страница меняет десятки тысяч узлов в секунду (анимации, бегущие таблицы),
  // наблюдение само по себе отнимает время. Тогда на пару секунд отключаемся,
  // а потом одной проверкой видимой части догоняем изменения.
  const OBSERVE_OPTS = { childList: true, subtree: true, characterData: true };
  let stormCount = 0;
  let stormStart = 0;
  let stormTimer = 0;

  function pauseObserver() {
    observer.disconnect();
    // Подсветка на постоянно меняющемся тексте бессмысленна и сама тормозит отрисовку.
    pending.clear();
    yoHighlight.clear();
    linkHighlight.clear();
    nodeRanges = new WeakMap();
    clearTimeout(stormTimer);
    stormTimer = setTimeout(guard(() => {
      stormTimer = 0;
      if (!running) return;
      stormCount = 0;
      stormStart = performance.now();
      observer.observe(document.body, OBSERVE_OPTS);
      enqueue(document.body);
    }), 2500);
  }

  function onMutations(records) {
    const now = performance.now();
    if (now - stormStart > 1000) {
      stormStart = now;
      stormCount = 0;
    }
    stormCount += records.length;
    if (stormCount > 20000) {
      pauseObserver();
      return;
    }
    for (const rec of records) {
      if (rec.type === "characterData") {
        const parent = rec.target.parentElement;
        if (parent && visible.has(parent)) pending.add(rec.target);
        continue;
      }
      const host = rec.target;
      if (!host || !host.closest || host.closest(SKIP_SELECTOR)) continue;
      for (const n of rec.removedNodes) walk(n, clearNode);
      for (const n of rec.addedNodes) {
        enqueue(n);
        if (n.nodeType === Node.ELEMENT_NODE) scanFieldsIn(n);
      }
    }
    if (fields.size) updateFields(false);
    kick();
  }

  const observer = new MutationObserver(guard(onMutations));

  function start() {
    running = true;
    CSS.highlights.set("yo-missing", yoHighlight);
    CSS.highlights.set("yo-link", linkHighlight);
    stormCount = 0;
    stormStart = performance.now();
    observer.observe(document.body, OBSERVE_OPTS);
    enqueue(document.body);
    scanFieldsIn(document.body);
  }

  function stop() {
    running = false;
    observer.disconnect();
    cancelSlice(sliceTimer);
    sliceTimer = 0;
    clearTimeout(stormTimer);
    stormTimer = 0;
    io.disconnect();
    visible = new WeakSet();
    watched = new WeakSet();
    pending.clear();
    fieldQueue.clear();
    yoHighlight.clear();
    linkHighlight.clear();
    nodeRanges = new WeakMap();
    CSS.highlights.delete("yo-missing");
    CSS.highlights.delete("yo-link");
    removeFields();
  }

  /* ---------- Поля ввода: textarea и input (прозрачная копия поверх поля) ---------- */

  const fields = new Map(); // поле -> его копия-оверлей
  const COPY = [
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontVariant",
    "letterSpacing", "wordSpacing", "textTransform", "textIndent", "textAlign",
    "direction", "tabSize", "paddingTop", "paddingLeft", "paddingBottom",
    "borderTopWidth", "borderLeftWidth", "borderBottomWidth", "borderRightWidth",
  ];

  function isField(el) {
    if (!(el instanceof HTMLElement)) return false;
    if (el.tagName === "TEXTAREA") return true;
    return el.tagName === "INPUT" && TEXT_TYPES.has(el.type);
  }

  // Участки текста поля, которые нужно подсветить: [начало, конец, вид], вид 0 = ё, 1 = ссылка.
  function fieldSpans(text) {
    const spans = [];
    if (cfg.enabled && /[еЕ]/.test(text)) {
      for (const m of text.matchAll(WORD)) {
        const word = m[0].toLowerCase();
        if (!word.includes("ё") && needsYo(word)) spans.push([m.index, m.index + m[0].length, 0]);
      }
    }
    if (linksOn() && LINK_QUICK.test(text)) {
      for (const [s, e] of findLinkIssues(text, () => true)) spans.push([s, e, 1]);
    }
    return spans.sort((a, b) => a[0] - b[0]);
  }

  function renderOverlay(overlay, text, spans) {
    overlay.textContent = "";
    let last = 0;
    for (const [s, e, kind] of spans) {
      if (s < last) continue;
      if (s > last) overlay.append(text.slice(last, s));
      const mark = document.createElement("span");
      mark.className = kind ? "yo-link-mark" : "yo-mark";
      mark.textContent = text.slice(s, e);
      overlay.append(mark);
      last = e;
    }
    overlay.append(text.slice(last) + "\u200b");
  }

  // full = true: копируем стили поля (при создании и изменении размера).
  // full = false: только позиция и прокрутка (при скролле страницы).
  function placeOverlay(el, overlay, full) {
    const rect = el.getBoundingClientRect();
    const s = overlay.style;
    if (!el.isConnected || !rect.width || !rect.height) {
      s.display = "none";
      return;
    }
    if (full || s.display === "none") {
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") {
        s.display = "none";
        return;
      }
      for (const prop of COPY) s[prop] = cs[prop];
      const bars = el.offsetWidth - el.clientWidth -
        parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth);
      s.paddingRight = parseFloat(cs.paddingRight) + Math.max(0, bars) + "px";
      if (el.tagName === "TEXTAREA") {
        s.whiteSpace = "pre-wrap";
        s.overflowWrap = "break-word";
        s.lineHeight = cs.lineHeight;
      } else {
        s.whiteSpace = "pre";
        s.overflowWrap = "normal";
        // Однострочное поле центрирует текст по вертикали.
        s.lineHeight = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) + "px";
      }
    }
    s.display = "block";
    s.visibility = isCovered(el, rect) ? "hidden" : "visible";
    s.left = rect.left + "px";
    s.top = rect.top + "px";
    s.width = rect.width + "px";
    s.height = rect.height + "px";
    overlay.scrollTop = el.scrollTop;
    overlay.scrollLeft = el.scrollLeft;
  }

  // Если поле закрыто другим окном или вне экрана, подсветку над ним не показываем.
  function isCovered(el, rect) {
    if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) return true;
    const x = Math.min(Math.max(rect.left + Math.min(rect.width / 2, 24), 0), innerWidth - 1);
    const y = Math.min(Math.max(rect.top + rect.height / 2, 0), innerHeight - 1);
    const top = document.elementFromPoint(x, y);
    return !!top && top !== el && !el.contains(top) && !top.contains(el);
  }

  // Окна могут появиться без прокрутки страницы, поэтому изредка проверяем перекрытие.
  let coverTimer = 0;
  function startCoverTimer() {
    if (coverTimer) return;
    coverTimer = setInterval(guard(() => {
      if (!fields.size) {
        clearInterval(coverTimer);
        coverTimer = 0;
      } else if (!document.hidden) {
        updateFields(false);
      }
    }), 600);
  }

  const resizeObserver = new ResizeObserver(guard(() => updateFields(true)));

  function dropField(el) {
    const overlay = fields.get(el);
    if (!overlay) return;
    overlay.remove();
    fields.delete(el);
    resizeObserver.unobserve(el);
  }

  // Оверлей нужен только полю с найденными участками или тому, где сейчас курсор.
  function ensureField(el) {
    const text = el.value;
    if (text.length > MAX_FIELD_CHARS) {
      dropField(el);
      return;
    }
    const spans = fieldSpans(text);
    let overlay = fields.get(el);
    if (!spans.length && document.activeElement !== el) {
      if (overlay) dropField(el);
      return;
    }
    const isNew = !overlay;
    if (isNew) {
      overlay = document.createElement("div");
      overlay.className = "yo-overlay";
      overlay.style.cssText =
        "position:fixed;margin:0;box-sizing:border-box;overflow:hidden;pointer-events:none;" +
        "user-select:none;color:transparent;background:transparent;border-style:solid;" +
        "border-color:transparent;z-index:2147483646;";
      document.documentElement.appendChild(overlay);
      fields.set(el, overlay);
      resizeObserver.observe(el);
      startCoverTimer();
    }
    renderOverlay(overlay, text, spans);
    placeOverlay(el, overlay, isNew);
  }

  // Перерисовываем поля не чаще одного раза за кадр.
  const fieldQueue = new Set();
  let fieldRaf = 0;
  function scheduleField(el) {
    fieldQueue.add(el);
    if (fieldRaf) return;
    fieldRaf = requestAnimationFrame(guard(() => {
      fieldRaf = 0;
      const list = [...fieldQueue];
      fieldQueue.clear();
      if (running) for (const el of list) ensureField(el);
    }));
  }

  function removeFields() {
    for (const [el, overlay] of fields) {
      overlay.remove();
      resizeObserver.unobserve(el);
    }
    fields.clear();
    clearInterval(coverTimer);
    coverTimer = 0;
  }

  let raf = 0;
  let rafFull = false;
  function updateFields(full) {
    if (!fields.size) return;
    rafFull = rafFull || full === true;
    if (raf) return;
    raf = requestAnimationFrame(guard(() => {
      raf = 0;
      const doFull = rafFull;
      rafFull = false;
      for (const [el, overlay] of fields) {
        if (!el.isConnected) dropField(el);
        else placeOverlay(el, overlay, doFull);
      }
    }));
  }

  function scanFieldsIn(root) {
    const list = root.matches("textarea, input") ? [root] : [];
    for (const el of root.querySelectorAll("textarea, input")) list.push(el);
    for (const el of list) {
      if (isField(el) && el.value) ensureField(el);
    }
  }

  /* ---------- Автозамена е → ё при вводе ---------- */

  let fixing = false;
  const DELIM = /[^\p{L}\p{N}_]/u;

  // Регистр букв сохраняется: Еще -> Ещё, ЕЩЕ -> ЕЩЁ.
  function fixedWord(word, target) {
    let out = "";
    for (let i = 0; i < word.length; i++) {
      out += target[i] === "ё" ? (word[i] === "Е" ? "Ё" : "ё") : word[i];
    }
    return out;
  }

  // Слово стоит перед только что введённым разделителем text[p - 1].
  // Возвращает { start, repl }: заменить text[start, p) на repl.
  function findFix(text, p) {
    const delim = text[p - 1];
    let start = p - 1;
    while (start > 0 && CYR.test(text[start - 1])) start--;
    const word = text.slice(start, p - 1);
    if (!word) return null;
    const lower = word.toLowerCase();
    if (lower.includes("ё") || !dict.has(lower)) return null;
    return { start, repl: fixedWord(word, dict.get(lower)) + delim };
  }

  // execCommand проходит через обычный механизм редактирования:
  // работает отмена (Ctrl+Z) и сайты замечают изменение текста.
  function insert(str) {
    fixing = true;
    try {
      return document.execCommand("insertText", false, str);
    } finally {
      fixing = false;
    }
  }

  // Единый вид для поля ввода и для contenteditable.
  function getCtx(t) {
    if (isField(t)) {
      if (t.selectionStart !== t.selectionEnd) return null;
      return {
        key: t,
        text: t.value,
        p: t.selectionStart,
        replace(start, end, str, caret) {
          t.setSelectionRange(start, end);
          if (!insert(str)) {
            t.setRangeText(str, start, end, "end");
            t.dispatchEvent(new Event("input", { bubbles: true }));
          }
          t.setSelectionRange(caret, caret);
        },
      };
    }
    if (t instanceof HTMLElement && t.isContentEditable) {
      const sel = getSelection();
      if (!sel || !sel.isCollapsed || !sel.anchorNode || sel.anchorNode.nodeType !== Node.TEXT_NODE) {
        return null;
      }
      const node = sel.anchorNode;
      return {
        key: node,
        text: node.nodeValue,
        p: sel.anchorOffset,
        replace(start, end, str, caret) {
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          sel.removeAllRanges();
          sel.addRange(range);
          insert(str);
          for (let i = start + str.length; i < caret; i++) sel.modify("move", "forward", "character");
        },
      };
    }
    return null;
  }

  function delimiterFix(ctx) {
    const fix = findFix(ctx.text, ctx.p);
    if (fix) ctx.replace(fix.start, ctx.p, fix.repl, ctx.p);
  }

  function handleTyped(t, ch) {
    if (!DELIM.test(ch)) return;
    const ctx = getCtx(t);
    if (ctx) delimiterFix(ctx);
  }

  /* ---------- Обработчики событий (подключаются только на подходящих сайтах) ---------- */

  function onInput(e) {
    const t = e.target;
    if (!fixing && cfg.autofix && !e.isComposing && !(t.closest && t.closest(NO_FIX_SELECTOR))) {
      if (e.inputType === "insertText" && e.data && e.data.length === 1) {
        handleTyped(t, e.data);
      } else if (e.inputType === "insertLineBreak" && t.tagName === "TEXTAREA") {
        const ctx = getCtx(t);
        if (ctx) delimiterFix(ctx);
      }
    }
    if (running && isField(t)) scheduleField(t);
  }
  const onFocusIn = (e) => {
    if (running && isField(e.target)) scheduleField(e.target);
  };
  const onFocusOut = (e) => {
    if (running && isField(e.target)) setTimeout(() => scheduleField(e.target), 0);
  };
  const onScroll = () => updateFields(false);
  const onResize = () => updateFields(true);
  const hInput = guard(onInput);
  const hFocusIn = guard(onFocusIn);
  const hFocusOut = guard(onFocusOut);
  const hScroll = guard(onScroll);
  const hResize = guard(onResize);

  let listening = false;
  function setListeners(on) {
    if (on === listening) return;
    listening = on;
    const act = on ? "addEventListener" : "removeEventListener";
    document[act]("input", hInput, true);
    document[act]("focusin", hFocusIn, true);
    document[act]("focusout", hFocusOut, true);
    window[act]("scroll", hScroll, true);
    window[act]("resize", hResize);
  }

  /* ---------- Состояние: настройки, адрес, запуск и остановка ---------- */

  function refresh(rescan = false) {
    siteOk = cfg.power && siteMatch();
    setListeners(siteOk);
    if (siteOk && !dictReady) buildDict();

    const wantRun = siteOk && (cfg.enabled || linksOn());
    applyTone(wantRun);
    if (running && (!wantRun || rescan)) stop();
    if (wantRun && !running) start();
  }

  // Настройки, от которых зависит, что именно подчёркивается.
  const RESCAN_KEYS = new Set(["enabled", "linkCom", "linkHttps", "linkDot", "customSafe", "customHint"]);

  chrome.storage.local.get(DEFAULTS, guard((res) => {
    cfg = { ...DEFAULTS, ...res };
    setPatterns(cfg.urlPattern);
    refresh();
  }));

  chrome.storage.onChanged.addListener(guard((changes, area) => {
    if (area !== "local") return;
    let rescan = false;
    for (const [key, change] of Object.entries(changes)) {
      if (!(key in DEFAULTS)) continue;
      cfg[key] = change.newValue ?? DEFAULTS[key];
      if (RESCAN_KEYS.has(key)) rescan = true;
      if (key === "customSafe" || key === "customHint") dictReady = false;
    }
    if (changes.urlPattern) setPatterns(cfg.urlPattern);
    refresh(rescan);
  }));

  // Адрес может поменяться без перезагрузки страницы (одностраничные сайты).
  const onNavigate = guard(() => refresh());
  window.addEventListener("popstate", onNavigate);
  window.addEventListener("hashchange", onNavigate);
  if (window.navigation) window.navigation.addEventListener("navigatesuccess", onNavigate);
})();
