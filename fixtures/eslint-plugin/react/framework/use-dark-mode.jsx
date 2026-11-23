import { useEffect, useState } from "react";

export function useDarkMode() {
  const [dark, setDark] = useState(() => localStorage.getItem("dark-mode") === "on");
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("dark-mode", dark ? "on" : "off");
  }, [dark]);
  return [dark, setDark];
}
