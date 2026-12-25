import { useEffect, useState } from 'react';
import { Boxes, HeartPulse, GitFork, Loader2, Save, SquareTerminal, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import type { WorkspaceTabState } from '../../shared/types';

type TemplateKey = 'inspect' | 'dev' | 'browse';

const TEMPLATES: {
  key: TemplateKey;
  label: string;
  description: string;
  icon: typeof Boxes;
  build: (schema: string) => WorkspaceTabState[];
}[] = [
  {
    key: 'inspect',
    label: '数据巡检',
    description: '健康概览 + ER 图',
    icon: HeartPulse,
    build: (schema) => [
      { kind: 'health', title: `${schema} · 健康概览`, schema },
      { kind: 'er', title: `${schema} · ER 图`, schema }
    ]
  },
  {
    key: 'dev',
    label: '开发调试',
    description: 'SQL 工作台 + ER 图',
    icon: SquareTerminal,
    build: (schema) => [
      { kind: 'query', title: 'SQL 工作台', schema },
      { kind: 'er', title: `${schema} · ER 图`, schema }
    ]
  },
  {
    key: 'browse',
    label: '快速浏览',
    description: 'ER 图',
    icon: GitFork,
    build: (schema) => [{ kind: 'er', title: `${schema} · ER 图`, schema }]
  }
];

export default function WorkspaceDialog() {
  const session = useAppStore((s) => s.session);
  const tabs = useAppStore((s) => s.tabs);
  const activeSchema = useAppStore((s) => s.activeSchema);
  const setDialog = useAppStore((s) => s.setDialog);
  const saveWorkspace = useAppStore((s) => s.saveWorkspace);
  const [name, setName] = useState(
    session ? `${session.name} · ${new Date().toLocaleDateString('zh-CN')}` : '我的工作区'
  );
  const [template, setTemplate] = useState<TemplateKey | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setDialog(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setDialog]);

  const save = async () => {
    setSaving(true);
    const schema = activeSchema || '';
    const override = template
      ? TEMPLATES.find((item) => item.key === template)?.build(schema)
      : undefined;
    await saveWorkspace(name.trim(), override);
    setSaving(false);
    setDialog(null);
  };

  return (
    <div className="overlay" onMouseDown={() => setDialog(null)}>
      <div className="dialog small-dialog" data-testid="workspace-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <header className="dialog-head">
          <div>
            <h3>保存工作区</h3>
            <p>保存当前连接、打开的标签和 ER 节点位置</p>
          </div>
          <button className="icon-btn" onClick={() => setDialog(null)}>
            <X size={16} />
          </button>
        </header>
        <div className="dialog-body">
          <div className="field">
            <label>工作区名称</label>
            <input value={name} onChange={(event) => setName(event.target.value)} autoFocus />
          </div>
          <div className="workspace-templates">
            <div className="workspace-templates-label">从模板创建</div>
            <div className="workspace-template-row">
              {TEMPLATES.map((item) => {
                const Icon = item.icon;
                const active = template === item.key;
                return (
                  <button
                    key={item.key}
                    className={`workspace-template${active ? ' active' : ''}`}
                    onClick={() => {
                      setTemplate(active ? null : item.key);
                      if (!active) setName(`${item.label} · ${new Date().toLocaleDateString('zh-CN')}`);
                    }}
                  >
                    <Icon size={14} />
                    <span className="workspace-template-title">{item.label}</span>
                    <span className="workspace-template-desc">{item.description}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="workspace-preview">
            <Boxes size={14} />
            <span>
              {session?.name || '未连接'} ·{' '}
              {template
                ? `模板 ${TEMPLATES.find((item) => item.key === template)?.label} · ${
                    TEMPLATES.find((item) => item.key === template)?.build(activeSchema || '').length || 0
                  } 个标签`
                : `${tabs.length} 个标签`}
            </span>
          </div>
        </div>
        <footer className="dialog-foot">
          <div className="spacer" />
          <button className="btn" onClick={() => setDialog(null)}>
            取消
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving || !name.trim()} data-testid="workspace-save">
            {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            保存
          </button>
        </footer>
      </div>
    </div>
  );
}
