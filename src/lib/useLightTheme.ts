import { useEffect, useState } from 'react';

/** 跟随 document 上的 data-theme 变化，保证切换主题后组件立即响应。 */
export function useLightTheme(): boolean {
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === 'light');
  useEffect(() => {
    const sync = () => setLight(document.documentElement.dataset.theme === 'light');
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return light;
}
