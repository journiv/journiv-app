// Sets the theme before the first paint. src/app/theme.ts takes over after that.
(() => {
  const saved = localStorage.getItem("journiv.theme");
  const dark =
    saved === "dark" ||
    (!saved && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
})();
