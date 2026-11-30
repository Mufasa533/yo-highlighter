const PAIRS = [
  { box: document.getElementById("safe"), info: document.getElementById("safeInfo"), key: "customSafe" },
  { box: document.getElementById("hint"), info: document.getElementById("hintInfo"), key: "customHint" },
];
const status = document.getElementById("status");

function parse(text) {
  const ok = new Set();
  const bad = [];
  for (const w of text.split(/[\s,;]+/)) {
    if (!w) continue;
    const lower = w.toLowerCase();
    if (/^[а-яё]+$/.test(lower) && lower.includes("ё")) ok.add(lower);
    else bad.push(w);
  }
  return { ok, bad };
}

function showInfo(pair) {
  const { ok, bad } = parse(pair.box.value);
  let text = `Принято слов: ${ok.size}.`;
  if (bad.length) text += ` Не подходят: ${bad.slice(0, 10).join(", ")}${bad.length > 10 ? "…" : ""}.`;
  pair.info.textContent = text;
}

chrome.storage.local.get({ customSafe: "", customHint: "" }, (s) => {
  for (const pair of PAIRS) {
    pair.box.value = s[pair.key];
    showInfo(pair);
  }
});

let timer;
for (const pair of PAIRS) {
  pair.box.addEventListener("input", () => {
    showInfo(pair);
    status.textContent = "Сохраняю…";
    clearTimeout(timer);
    timer = setTimeout(() => {
      chrome.storage.local.set({ [pair.key]: pair.box.value }, () => {
        status.textContent = "Сохранено. Изменения уже действуют на открытых страницах.";
      });
    }, 400);
  });
}
