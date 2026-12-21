"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { isThemeValue, type ThemeValue } from "@/lib/theme";

function systemPrefersDark() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyTheme(theme: ThemeValue) {
  const dark = theme === "dark" || (theme === "system" && systemPrefersDark());
  document.documentElement.classList.toggle("dark", dark);
}

export function ThemeToggle({
  defaultTheme = "system",
  className,
}: {
  defaultTheme?: ThemeValue;
  className?: string;
}) {
  const [theme, setTheme] = useState<ThemeValue>(defaultTheme);

  useEffect(() => {
    if (theme !== "system") return;
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => applyTheme("system");
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, [theme]);

  function selectTheme(next: ThemeValue) {
    setTheme(next);
    // Update <html> now rather than waiting on the request round trip.
    applyTheme(next);

    fetch("/api/theme", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme: next }),
    }).catch(() => {
      // Best-effort persistence: this tab already reflects the choice; a
      // failed write only means it won't survive a fresh page load.
    });
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className={["size-11", className].filter(Boolean).join(" ")} aria-label="Theme" />}>
        {theme === "light" ? <Sun /> : theme === "dark" ? <Moon /> : <Monitor />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36 rounded-md">
        <DropdownMenuRadioGroup value={theme} onValueChange={(value) => { if (isThemeValue(value)) selectTheme(value); }}>
          <DropdownMenuRadioItem value="light">Light</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">Dark</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">System</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
