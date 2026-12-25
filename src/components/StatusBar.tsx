import { useEffect, useState } from 'react';
import { Circle, Cpu, Sparkles, Trophy } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { dbMeta } from '../../shared/types';
import {
  ACHIEVEMENTS,
  onAchievement,
  unlockedAchievements
} from '../lib/achievements';

export default function StatusBar() {
  const session = useAppStore((s) => s.session);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const tables = useAppStore((s) => s.tables);
  const tablesTotal = useAppStore((s) => s.tablesTotal);
  const connecting = useAppStore((s) => s.connecting);
  const settings = useAppStore((s) => s.settings);
  const [unlocked, setUnlocked] = useState<string[]>(() => unlockedAchievements());
  const [open, setOpen] = useState(false);

  useEffect(() => onAchievement(() => setUnlocked(unlockedAchievements())), []);

  return (
    <footer className="statusbar">
      <div className="status-left">
        <span className={`status-dot${session ? ' online' : ''}${connecting ? ' busy' : ''}`}>
          <Circle size={8} fill="currentColor" />
        </span>
        {connecting ? (
          <span>正在连接…</span>
        ) : session ? (
          <>
            <span className="status-conn">{session.name}</span>
            <span className="status-sep">|</span>
            <span>{dbMeta(session.type).label}</span>
            <span className="status-sep">|</span>
            <span className="status-dim">{session.serverVersion}</span>
            {session.readOnly && (
              <>
                <span className="status-sep">|</span>
                <span className="status-readonly">只读</span>
              </>
            )}
          </>
        ) : (
          <span>未连接 · 本地运行</span>
        )}
      </div>
      <div className="status-right">
        {session && (
          <>
            <span>{activeSchema || 'main'}</span>
            <span className="status-sep">·</span>
            <span>
              {tables.length < tablesTotal
                ? `${tables.length.toLocaleString('zh-CN')} / ${tablesTotal.toLocaleString('zh-CN')} 个对象`
                : `${tables.length} 个对象`}
            </span>
          </>
        )}
        <span className="status-sep">|</span>
        <div className="achievement-wrap">
          <button className="status-achievement" onClick={() => setOpen((value) => !value)} title="查看成就">
            <Trophy size={11} /> {unlocked.length}/{ACHIEVEMENTS.length}
          </button>
          {open && (
            <div className="achievement-pop" onMouseLeave={() => setOpen(false)}>
              <div className="achievement-pop-head">探索成就</div>
              {ACHIEVEMENTS.map((achievement) => {
                const done = unlocked.includes(achievement.id);
                return (
                  <div className={`achievement-row${done ? ' done' : ''}`} key={achievement.id}>
                    <Trophy size={12} />
                    <span className="achievement-main">
                      <span className="achievement-title">{achievement.title}</span>
                      <span className="achievement-desc">{achievement.description}</span>
                    </span>
                    <span className="achievement-state">{done ? '已解锁' : '未解锁'}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <span className="status-ai">
          <Sparkles size={11} />
          {settings?.ai.hasApiKey ? settings.ai.model : 'AI 未配置'}
        </span>
        <span className="status-sep">|</span>
        <span className="status-local">
          <Cpu size={11} /> 本机
        </span>
      </div>
    </footer>
  );
}
