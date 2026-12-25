import { useEffect, useState } from 'react';
import { Check, Info, KeyRound, Loader2, Save, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { className } from '../lib/format';
import type { AppSettings } from '../../shared/types';

const ACCENTS = [
  { key: 'violet', label: '星云紫', color: '#7c6cff' },
  { key: 'cyan', label: '深海青', color: '#2fc8e0' },
  { key: 'emerald', label: '翡翠绿', color: '#3ecf8e' },
  { key: 'amber', label: '琥珀橙', color: '#f0a44c' },
  { key: 'rose', label: '玫瑰红', color: '#f06a8b' },
  { key: 'blue', label: '极光蓝', color: '#4f8cff' }
];

export default function SettingsDialog() {
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const setDialog = useAppStore((s) => s.setDialog);
  const setAuditOpen = useAppStore((s) => s.setAuditOpen);
  const notify = useAppStore((s) => s.notify);

  const [baseUrl, setBaseUrl] = useState(settings?.ai.baseUrl || 'https://api.deepseek.com/v1');
  const [model, setModel] = useState(settings?.ai.model || 'deepseek-chat');
  const [temperature, setTemperature] = useState(settings?.ai.temperature ?? 0.2);
  const [apiKey, setApiKey] = useState('');
  const [hasKey, setHasKey] = useState(Boolean(settings?.ai.hasApiKey));
  const [pageSize, setPageSize] = useState(settings?.general.pageSize || 100);
  const [accent, setAccent] = useState(settings?.general.accent || 'violet');
  const [theme, setTheme] = useState<'dark' | 'light'>(settings?.general.theme || 'dark');
  const [confirmWrites, setConfirmWrites] = useState(settings?.general.confirmWrites ?? true);
  const [compact, setCompact] = useState(settings?.general.compact ?? false);
  const [motion, setMotion] = useState(settings?.general.motion ?? true);
  const [autoRestore, setAutoRestore] = useState(settings?.general.autoRestore ?? true);
  const [saving, setSaving] = useState(false);
  const [info, setInfo] = useState<{ version: string; electron: string; node: string } | null>(null);

  useEffect(() => {
    void window.dbx.appInfo().then((data) => setInfo(data)).catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        document.documentElement.dataset.accent = settings?.general.accent || 'violet';
        document.documentElement.dataset.theme = settings?.general.theme || 'dark';
        setDialog(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setDialog, settings?.general.accent, settings?.general.theme]);

  const close = () => {
    document.documentElement.dataset.accent = settings?.general.accent || 'violet';
    document.documentElement.dataset.theme = settings?.general.theme || 'dark';
    setDialog(null);
  };

  const save = async () => {
    if (!baseUrl.trim() || !model.trim()) {
      notify('error', '请填写 AI 接口地址和模型名称');
      return;
    }
    setSaving(true);
    try {
      const payload: AppSettings = {
        ai: {
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          temperature,
          apiKey: apiKey || undefined
        },
        general: {
          pageSize,
          accent,
          theme,
          confirmWrites,
          compact,
          motion,
          autoRestore
        }
      };
      const saved = await window.dbx.saveSettings(payload);
      setSettings(saved);
      notify('success', '设置已保存');
      setDialog(null);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={close}>
      <div className="dialog settings-dialog" data-testid="settings-dialog" onMouseDown={(event) => event.stopPropagation()}>
        <header className="dialog-head">
          <div>
            <h3>设置</h3>
            <p>AI 模型接入与界面偏好</p>
          </div>
          <button className="icon-btn" onClick={close}>
            <X size={16} />
          </button>
        </header>

        <div className="dialog-body">
          <section className="settings-section">
            <div className="settings-title">
              <Sparkles size={14} /> AI 数据库助手
            </div>
            <div className="form-grid">
              <div className="field span-2">
                <label>接口地址（兼容 OpenAI 协议）</label>
                <input
                  value={baseUrl}
                  placeholder="https://api.deepseek.com/v1"
                  onChange={(event) => setBaseUrl(event.target.value)}
                  spellCheck={false}
                />
                <span className="field-hint">支持 DeepSeek、OpenAI、通义、Moonshot 等兼容接口</span>
              </div>
              <div className="field">
                <label>模型</label>
                <input
                  value={model}
                  placeholder="deepseek-chat"
                  onChange={(event) => setModel(event.target.value)}
                  spellCheck={false}
                />
              </div>
              <div className="field">
                <label>温度 {temperature.toFixed(1)}</label>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.1}
                  value={temperature}
                  onChange={(event) => setTemperature(Number(event.target.value))}
                />
              </div>
              <div className="field span-2">
                <label>API Key</label>
                <div className="key-row">
                  <div className={className('key-input', hasKey && 'has-key')}>
                    <KeyRound size={13} />
                    <input
                      type="password"
                      value={apiKey}
                      placeholder={hasKey ? '已保存（留空保持不变）' : 'sk-…'}
                      onChange={(event) => setApiKey(event.target.value)}
                      spellCheck={false}
                    />
                  </div>
                  {hasKey && (
                    <button
                      className="btn small"
                      onClick={() => {
                        setApiKey('__CLEAR__');
                        setHasKey(false);
                        notify('info', '保存后将清除已存储的 Key');
                      }}
                    >
                      清除
                    </button>
                  )}
                </div>
                <span className="field-hint">密钥使用系统加密（safeStorage）保存在本机，不会上传</span>
              </div>
            </div>
          </section>

          <section className="settings-section">
            <div className="settings-title">
              <SlidersHorizontal size={14} /> 通用
            </div>
            <div className="form-grid">
              <div className="field">
                <label>默认每页行数</label>
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                  {[50, 100, 200, 500].map((size) => (
                    <option key={size} value={size}>
                      {size} 行
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>强调色</label>
                <div className="accent-row">
                  {ACCENTS.map((item) => (
                    <button
                      key={item.key}
                      className={className('accent-dot', accent === item.key && 'active')}
                      style={{ background: item.color }}
                      title={item.label}
                      onClick={() => {
                        setAccent(item.key);
                        document.documentElement.dataset.accent = item.key;
                      }}
                    >
                      {accent === item.key && <Check size={12} />}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>界面主题</label>
                <div className="theme-row">
                  <button
                    className={className('theme-option', theme === 'dark' && 'active')}
                    onClick={() => {
                      setTheme('dark');
                      document.documentElement.dataset.theme = 'dark';
                    }}
                  >
                    深色
                  </button>
                  <button
                    className={className('theme-option', theme === 'light' && 'active')}
                    onClick={() => {
                      setTheme('light');
                      document.documentElement.dataset.theme = 'light';
                    }}
                  >
                    浅色
                  </button>
                </div>
              </div>
              <label className="check-row span-2">
                <input
                  type="checkbox"
                  checked={confirmWrites}
                  onChange={(event) => setConfirmWrites(event.target.checked)}
                />
                执行写操作（UPDATE / DELETE / DROP）前提示确认
              </label>
              <label className="check-row span-2">
                <input
                  type="checkbox"
                  checked={compact}
                  onChange={(event) => {
                    setCompact(event.target.checked);
                    document.documentElement.dataset.compact = String(event.target.checked);
                  }}
                />
                紧凑模式（减小卡片与表格留白，一屏显示更多信息）
              </label>
              <label className="check-row span-2">
                <input
                  type="checkbox"
                  checked={motion}
                  onChange={(event) => {
                    setMotion(event.target.checked);
                    document.documentElement.dataset.motion = String(event.target.checked);
                  }}
                />
                界面动效（关闭后减少过渡与动画）
              </label>
              <label className="check-row span-2">
                <input
                  type="checkbox"
                  checked={autoRestore}
                  onChange={(event) => setAutoRestore(event.target.checked)}
                />
                启动后自动恢复上次连接与标签
              </label>
              <button
                type="button"
                className="link-btn span-2"
                onClick={() => {
                  setDialog(null);
                  setAuditOpen(true);
                }}
              >
                查看写操作审计日志
              </button>
            </div>
          </section>

          <section className="settings-section about">
            <div className="settings-title">
              <Info size={14} /> 关于
            </div>
            <div className="about-grid">
              <span>DB Atlas</span>
              <span>v{info?.version || '1.0.0'}</span>
              <span>Electron</span>
              <span>{info?.electron || '—'}</span>
              <span>Node.js</span>
              <span>{info?.node || '—'}</span>
            </div>
          </section>
        </div>

        <footer className="dialog-foot">
          <div className="spacer" />
          <button className="btn" onClick={close}>
            取消
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            保存设置
          </button>
        </footer>
      </div>
    </div>
  );
}
