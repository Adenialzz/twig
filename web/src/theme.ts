import {useEffect, useState} from 'react';

export type Theme = 'system'|'light'|'dark';
const KEY = 'sspace.theme';
const stored = (): Theme => {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
};
const apply = (theme: Theme) => {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
};
export const applyStoredTheme = () => apply(stored());
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(stored);
  useEffect(() => {
    apply(theme);
    if (theme === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, theme);
  }, [theme]);
  return [theme, setTheme] as const;
}
