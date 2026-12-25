import type { WebContents } from 'electron';
import type { AIChatRequest, AIStreamEvent } from '../shared/types';
import { IPC } from '../shared/ipc';
import { getAiSecret, getSettings } from './store';

const controllers = new Map<string, AbortController>();

const SYSTEM_PROMPT = `你是 DB Atlas（数据库可视化探索工具）内置的数据库专家助手。
要求：
1. 始终使用简体中文回答，输出结构清晰的 Markdown。
2. 解释表结构时，逐字段说明业务含义、类型、是否可空、主键/外键作用。
3. 说明表关联时，指出外键方向、基数关系（1:1 / 1:N / N:M）以及可用的 JOIN 路径。
4. 生成 SQL 时，严格使用上下文提供的表名和字段名，不要凭空编造；使用标准 SQL，必要时给出方言差异。
5. 不确定的信息要明确说明，不要猜测。
6. 回答保持紧凑，先给结论，再给细节。`;

function normalizeBase(baseUrl: string): string {
  const trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return trimmed + '/chat/completions';
}

export function cancelAi(requestId: string) {
  controllers.get(requestId)?.abort();
}

export async function streamChat(req: AIChatRequest, sender: WebContents): Promise<void> {
  const emit = (event: AIStreamEvent) => {
    if (!sender.isDestroyed()) sender.send(IPC.aiStream, event);
  };
  const apiKey = getAiSecret();
  if (!apiKey) {
    emit({
      requestId: req.requestId,
      error: '尚未配置 AI API Key。请打开「设置 → AI 助手」填写兼容 OpenAI 的接口地址、模型和密钥。',
      done: true
    });
    return;
  }
  const settings = getSettings();
  const controller = new AbortController();
  controllers.set(req.requestId, controller);
  const timer = setTimeout(() => controller.abort(), 180000);

  try {
    const response = await fetch(normalizeBase(settings.ai.baseUrl), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: settings.ai.model,
        temperature: settings.ai.temperature,
        stream: true,
        messages: [
          {
            role: 'system',
            content: req.context ? `${SYSTEM_PROMPT}\n\n## 当前数据库上下文\n${req.context}` : SYSTEM_PROMPT
          },
          ...req.messages
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`AI 服务返回 ${response.status}${detail ? '：' + detail.slice(0, 600) : ''}`);
    }
    if (!response.body) throw new Error('AI 服务未返回流式内容');

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finished = false;

    while (!finished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === '[DONE]') {
          finished = true;
          break;
        }
        try {
          const json = JSON.parse(data) as {
            choices?: { delta?: { content?: string }; message?: { content?: string } }[];
          };
          const delta = json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || '';
          if (delta) emit({ requestId: req.requestId, delta });
        } catch {
          // 忽略无法解析的行
        }
      }
    }
    emit({ requestId: req.requestId, done: true });
  } catch (error) {
    const aborted = controller.signal.aborted;
    const message = aborted
      ? '请求已取消或超时'
      : error instanceof Error
        ? error.message
        : String(error);
    emit({ requestId: req.requestId, error: message, done: true });
  } finally {
    clearTimeout(timer);
    controllers.delete(req.requestId);
  }
}
