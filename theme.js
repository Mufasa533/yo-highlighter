(() => {
  const root = document.documentElement;
  const apply = (t) => {
    if (t === "dark" || t === "light") root.dataset.theme = t;
    else delete root.dataset.theme; // пусто = как в системе
  };
  chrome.storage.local.get({ theme: "" }, (s) => apply(s.theme));
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === "local" && c.theme) apply(c.theme.newValue);
  });
})();
