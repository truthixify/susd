try {
  const saved = localStorage.getItem("susd-theme");
  if (saved === "light" || saved === "dark") {
    document.documentElement.dataset.theme = saved;
  }
} catch {}
