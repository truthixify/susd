import { useState } from "react";
import { Moon, Sun } from "lucide-react";
export function ThemeToggle() {
  const [dark, set] = useState(
    document.documentElement.dataset.theme === "dark",
  );
  return (
    <button
      className="theme"
      aria-label={"Switch to " + (dark ? "light" : "dark") + " theme"}
      onClick={() => {
        const value = dark ? "light" : "dark";
        document.documentElement.dataset.theme = value;
        try {
          localStorage.setItem("susd-theme", value);
        } catch {}
        set(!dark);
      }}
    >
      {dark ? <Sun /> : <Moon />}
    </button>
  );
}
