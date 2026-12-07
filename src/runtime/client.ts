/**
 * Minimal client for the Godot Dev Bridge: one JSON object per line over TCP.
 *
 * Kept deliberately dumb (no pooling, no retries) so a dead game fails fast and
 * the caller can decide whether to restart the runtime.
 */
import net from 'node:net';

export interface BridgeResponse {
  ok: boolean;
  error?: string;
  took_ms?: number;
  [key: string]: unknown;
}

export class BridgeClient {
  constructor(
    private readonly port: number,
    private readonly host = '127.0.0.1',
    private readonly token = process.env.GODOT_DEV_BRIDGE_TOKEN ?? '',
  ) {}

  request(payload: Record<string, unknown>, timeoutMs = 15_000): Promise<BridgeResponse> {
    const body = JSON.stringify(this.token ? { ...payload, token: this.token } : payload) + '\n';
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ port: this.port, host: this.host });
      let buffer = '';
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      const timer = setTimeout(() => {
        finish(() => reject(new Error(`bridge timeout after ${timeoutMs}ms on port ${this.port}`)));
      }, timeoutMs);

      socket.setEncoding('utf8');
      socket.on('connect', () => socket.write(body));
      socket.on('data', (chunk) => {
        buffer += chunk;
        const newline = buffer.indexOf('\n');
        if (newline < 0) return;
        clearTimeout(timer);
        const line = buffer.slice(0, newline);
        finish(() => {
          try {
            resolve(JSON.parse(line) as BridgeResponse);
          } catch {
            reject(new Error(`bridge sent invalid JSON: ${line.slice(0, 200)}`));
          }
        });
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        finish(() => reject(error));
      });
      socket.on('close', () => {
        clearTimeout(timer);
        finish(() => reject(new Error('bridge closed the connection without an answer')));
      });
    });
  }

  async ping(timeoutMs = 2000): Promise<BridgeResponse> {
    return this.request({ cmd: 'ping' }, timeoutMs);
  }
}
