import { useState } from 'react';
import { Check, X, Loader2, AlertCircle, Eye, EyeOff } from 'lucide-react';

export interface ServerForm {
  type: 'jellyfin' | 'emby';
  name: string;
  baseUrl: string;
  username: string;
  password: string;
}

interface ServerFormProps {
  form: ServerForm;
  onChange: (form: ServerForm) => void;
  onTest: () => void;
  onSave: () => void;
  onCancel: () => void;
  onDetect?: () => void;
  detecting?: boolean;
  testing: boolean;
  saving: boolean;
  formError: string | null;
  isEditing: boolean;
  hasCredential?: boolean;
}

export default function ServerForm({
  form,
  onChange,
  onTest,
  onSave,
  onCancel,
  onDetect,
  detecting,
  testing,
  saving,
  formError,
  isEditing,
  hasCredential,
}: ServerFormProps) {
  // Inputs on the card use the secondary track; focus handled by the
  // global focus-visible ring (theme-consistent with SourceForm).
  const inputClass =
    'w-full px-3 py-2 bg-secondary border border-border rounded-lg text-sm focus:outline-none focus:border-primary/50';
  const [showPassword, setShowPassword] = useState(false);

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      onCancel();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 sm:p-6 animate-in fade-in duration-150"
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? '编辑媒体服务器' : '添加媒体服务器'}
        tabIndex={-1}
        className="w-full max-w-lg bg-card border border-border rounded-xl p-6 shadow-lg space-y-4 text-foreground animate-in zoom-in-95 duration-150 focus:outline-none"
      >
        <div className="flex items-center justify-between pb-2 border-b border-border/50">
          <div>
            <h3 className="text-base font-semibold">{isEditing ? '编辑媒体服务器' : '添加媒体服务器'}</h3>
            {isEditing && (
              hasCredential ? (
                <p className="text-xs text-muted-foreground mt-0.5">留空密码则保留原有登录凭证</p>
              ) : (
                <p className="text-xs text-destructive font-medium mt-0.5">未登录，请输入密码以完成登录</p>
              )
            )}
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-accent rounded-lg transition-colors focus-ring"
            aria-label="关闭弹窗"
            title="关闭"
          >
            <X size={16} />
          </button>
        </div>

        {formError && (
          <div className="flex items-center gap-2 p-3 bg-destructive/10 text-destructive rounded-lg text-sm" role="alert">
            <AlertCircle size={16} className="flex-shrink-0" />
            <span>{formError}</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="server-type" className="block text-xs font-medium text-muted-foreground mb-1.5">
              类型
            </label>
            <select
              id="server-type"
              value={form.type}
              onChange={(e) => onChange({ ...form, type: e.target.value as 'jellyfin' | 'emby' })}
              className={inputClass}
            >
              <option value="jellyfin">Jellyfin</option>
              <option value="emby">Emby</option>
            </select>
          </div>
          <div>
            <label htmlFor="server-name" className="block text-xs font-medium text-muted-foreground mb-1.5">
              名称
            </label>
            <input
              id="server-name"
              type="text"
              value={form.name}
              onChange={(e) => onChange({ ...form, name: e.target.value })}
              placeholder="我的服务器"
              className={inputClass}
            />
          </div>
        </div>

        <div>
          <label htmlFor="server-url" className="block text-xs font-medium text-muted-foreground mb-1.5">
            服务器地址
          </label>
          <div className="flex gap-2">
            <input
              id="server-url"
              type="url"
              value={form.baseUrl}
              onChange={(e) => onChange({ ...form, baseUrl: e.target.value })}
              placeholder="http://192.168.1.100:8096"
              className={inputClass}
            />
            {onDetect && (
              <button
                type="button"
                onClick={onDetect}
                disabled={detecting || !form.baseUrl.trim()}
                className="flex-shrink-0 inline-flex items-center gap-1 px-3 py-2 bg-secondary border border-border rounded-lg text-xs font-medium hover:bg-accent transition-colors disabled:opacity-50 focus-ring"
                title="自动探测 Jellyfin / Emby 并回填服务器名称"
              >
                {detecting ? <Loader2 size={13} className="animate-spin" /> : null}
                自动识别
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="server-username" className="block text-xs font-medium text-muted-foreground mb-1.5">
              用户名
            </label>
            <input
              id="server-username"
              type="text"
              value={form.username}
              onChange={(e) => onChange({ ...form, username: e.target.value })}
              autoComplete="off"
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="server-password" className="block text-xs font-medium text-muted-foreground mb-1.5">
              密码
            </label>
            <div className="relative">
              <input
                id="server-password"
                type={showPassword ? 'text' : 'password'}
                value={form.password}
                onChange={(e) => onChange({ ...form, password: e.target.value })}
                placeholder={isEditing ? (hasCredential ? '••••••••' : '请输入密码以完成登录') : ''}
                autoComplete="new-password"
                className={`${inputClass} pr-10`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground rounded transition-colors focus-ring"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                aria-pressed={showPassword}
              >
                {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between pt-3 border-t border-border/50">
          <button
            type="button"
            onClick={onTest}
            disabled={testing}
            className="flex items-center gap-1.5 px-3.5 py-2 border border-border rounded-lg hover:bg-accent transition-colors disabled:opacity-50 text-xs font-medium focus-ring"
          >
            {testing ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            测试连接
          </button>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="flex items-center gap-1 px-3.5 py-2 border border-border rounded-lg hover:bg-accent transition-colors text-xs focus-ring"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={saving}
              className="flex items-center gap-1.5 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors duration-150 text-xs font-medium focus-ring disabled:opacity-50 shadow-xs"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              {isEditing ? '保存修改' : '保存'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
