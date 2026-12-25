import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/** 兜底渲染异常，避免整个界面白屏。 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('界面渲染异常', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="crash-screen">
          <div className="crash-card">
            <h2>界面遇到了一点问题</h2>
            <p>异常已被捕获，本地数据不会受影响。可以重新加载界面继续使用。</p>
            <pre>{this.state.error.message}</pre>
            <div className="crash-actions">
              <button className="btn primary" onClick={() => window.location.reload()}>
                重新加载
              </button>
              <button className="btn ghost" onClick={() => this.setState({ error: null })}>
                返回界面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
