import { useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

export function ThemeToggle() {
  const [theme, setTheme] = useState(
    document.documentElement.dataset.theme ?? "system",
  );
  const Icon = theme === "dark" ? Moon : theme === "light" ? Sun : Monitor;
  return (
    <label className="theme" title={`Color theme (${theme})`}>
      <Icon aria-hidden="true" />
      <select
        aria-label="Color theme"
        value={theme}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (value === "system") {
            delete document.documentElement.dataset.theme;
          } else {
            document.documentElement.dataset.theme = value;
          }
          setTheme(value);
          try {
            if (value === "system") localStorage.removeItem("susd-theme");
            else localStorage.setItem("susd-theme", value);
          } catch {}
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  );
}
