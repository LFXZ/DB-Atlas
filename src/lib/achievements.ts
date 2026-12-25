export interface Achievement {
  id: string;
  title: string;
  description: string;
}

export const ACHIEVEMENTS: Achievement[] = [
  { id: 'first-query', title: '初次启程', description: '完成第一次 SQL 查询' },
  { id: 'query-20', title: '查询老手', description: '累计执行 20 次查询' },
  { id: 'first-export', title: '数据搬运工', description: '第一次导出查询结果' },
  { id: 'snapshot-keeper', title: '结构守门人', description: '保存第一份结构快照' },
  { id: 'schema-compare', title: '找不同', description: '完成一次 Schema 对比' },
  { id: 'dictionary', title: '词典收藏家', description: '导入离线数据字典' },
  { id: 'er-export', title: '关系绘图师', description: '导出 ER 关系图' }
];

const STORAGE_KEY = 'dbatlas:achievements';
const EVENT = 'dbatlas:achievement';

export function unlockedAchievements(): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as string[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function unlockAchievement(id: string): Achievement | null {
  const achievement = ACHIEVEMENTS.find((item) => item.id === id);
  if (!achievement) return null;
  const current = unlockedAchievements();
  if (current.includes(id)) return null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...current, id]));
  } catch {
    return null;
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: achievement }));
  return achievement;
}

export function onAchievement(callback: (achievement: Achievement) => void): () => void {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<Achievement>).detail;
    if (detail) callback(detail);
  };
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
