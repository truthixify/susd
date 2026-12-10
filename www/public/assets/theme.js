try {
  document.documentElement.dataset.theme =
    localStorage.getItem("susd-theme") === "dark" ? "dark" : "light";
} catch {
  document.documentElement.dataset.theme = "light";
}
