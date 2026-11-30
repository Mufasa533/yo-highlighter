const DEFAULTS = {
  power: true, enabled: true, autofix: true,
  linkCom: true, linkHttps: true, linkDot: true,
  color: "yellow", level: 1, urlPattern: "helpdesk", theme: "",
};

const toggles = document.querySelectorAll("input[data-key]");
const darkToggle = document.getElementById("dark");
const urlInput = document.getElementById("url");
const colorButtons = document.querySelectorAll("#colors button");
const levelButtons = document.querySelectorAll("#levels button");

function showChoice(color, level) {
  for (const b of colorButtons) b.classList.toggle("on", b.dataset.color === color);
  for (const b of levelButtons) b.classList.toggle("on", Number(b.dataset.level) === level);
}

// Главный выключатель: при выключении остальное окно блёкнет и не нажимается.
function showPower(on) {
  document.body.classList.toggle("off", !on);
  document.getElementById("powerText").textContent = on ? "Расширение включено" : "Расширение выключено";
}

chrome.storage.local.get(DEFAULTS, (s) => {
  for (const t of toggles) t.checked = s[t.dataset.key];
  showPower(s.power);
  urlInput.value = s.urlPattern;
  showChoice(s.color, s.level);
  // Пока тема не выбрана вручную, следуем системной.
  darkToggle.checked = s.theme
    ? s.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
});

for (const t of toggles) {
  t.addEventListener("change", () => {
    chrome.storage.local.set({ [t.dataset.key]: t.checked });
    if (t.dataset.key === "power") showPower(t.checked);
  });
}
darkToggle.addEventListener("change", () => {
  chrome.storage.local.set({ theme: darkToggle.checked ? "dark" : "light" });
});

urlInput.addEventListener("input", () => chrome.storage.local.set({ urlPattern: urlInput.value }));

for (const b of colorButtons) {
  b.addEventListener("click", () => {
    chrome.storage.local.set({ color: b.dataset.color });
    for (const x of colorButtons) x.classList.toggle("on", x === b);
  });
}
for (const b of levelButtons) {
  b.addEventListener("click", () => {
    chrome.storage.local.set({ level: Number(b.dataset.level) });
    for (const x of levelButtons) x.classList.toggle("on", x === b);
  });
}

document.getElementById("words").addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

// Версия в углу окна: берётся из manifest.json, чтобы не расходиться с реальной.
document.getElementById("ver").textContent = "v" + chrome.runtime.getManifest().version;
