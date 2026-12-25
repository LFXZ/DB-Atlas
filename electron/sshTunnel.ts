import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { ConnectionConfig } from '../shared/types';

export interface SshTunnel {
  host: string;
  port: number;
  close: () => void;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => (port ? resolve(port) : reject(new Error('无法分配本地端口'))));
    });
  });
}

function waitPort(port: number, proc: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const probe = () => {
      if (settled) return;
      if (proc.exitCode !== null) {
        finish(new Error(`ssh 进程已退出（code ${proc.exitCode}）`));
        return;
      }
      const socket = net.connect({ host: '127.0.0.1', port });
      socket.once('connect', () => {
        socket.destroy();
        finish();
      });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started >= timeoutMs) finish(new Error('等待本地隧道端口超时'));
        else setTimeout(probe, 350);
      });
    };
    probe();
  });
}

const DEFAULT_DB_PORTS: Record<string, number> = {
  mysql: 3306,
  mariadb: 3306,
  postgres: 5432,
  sqlserver: 1433,
  oracle: 1521,
  mongodb: 27017,
  redis: 6379,
  snowflake: 443
};

/**
 * 使用系统 ssh 客户端建立本地端口转发。
 * 仅支持密钥认证（非交互），未安装 ssh 或认证失败时会抛出明确错误。
 */
export async function openSshTunnel(config: ConnectionConfig): Promise<SshTunnel | null> {
  const options = config.options || {};
  const sshHost = (options.sshHost || '').trim();
  if (!sshHost) return null;
  const sshPort = (options.sshPort || '22').trim() || '22';
  const sshUser = (options.sshUser || '').trim();
  const keyPath = (options.sshKeyPath || '').trim();
  const dbHost = (config.host || '127.0.0.1').trim();
  const dbPort = config.port || DEFAULT_DB_PORTS[config.type] || 5432;
  const localPort = await freePort();
  const args = [
    '-N',
    '-L',
    `127.0.0.1:${localPort}:${dbHost}:${dbPort}`,
    '-p',
    sshPort,
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ExitOnForwardFailure=yes'
  ];
  if (keyPath) args.push('-i', keyPath);
  args.push(sshUser ? `${sshUser}@${sshHost}` : sshHost);

  let stderr = '';
  const proc = spawn('ssh', args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  proc.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf8')).slice(-800);
  });
  const spawnError = new Promise<never>((_resolve, reject) => {
    proc.once('error', (error) => reject(error));
  });
  try {
    await Promise.race([waitPort(localPort, proc, 10000), spawnError]);
  } catch (error) {
    proc.kill();
    const detail = stderr.trim() || (error instanceof Error ? error.message : String(error));
    throw new Error(
      `SSH 隧道建立失败：${detail}。请确认系统已安装 ssh 客户端、跳板机可访问，并使用私钥认证（暂不支持交互式密码）。`
    );
  }
  return {
    host: '127.0.0.1',
    port: localPort,
    close: () => {
      try {
        proc.kill();
      } catch {
        // 忽略进程已退出
      }
    }
  };
}
