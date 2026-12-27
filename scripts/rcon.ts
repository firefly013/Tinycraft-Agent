/** 极简 RCON 客户端：给 smoke 脚本发 give/tp/fill/data get 等命令。 */
import net from 'node:net';

export interface RconOptions {
  host?: string;
  port?: number;
  password?: string;
  timeoutMs?: number;
}

export function rconCommand(command: string, options: RconOptions = {}): Promise<string> {
  const host = options.host ?? process.env.RCON_HOST ?? process.env.MC_HOST ?? '127.0.0.1';
  const port = options.port ?? Number(process.env.RCON_PORT ?? 25575);
  const password = options.password ?? process.env.RCON_PASSWORD ?? 'tinycraft';
  const timeoutMs = options.timeoutMs ?? 15_000;

  return new Promise((resolve, reject) => {
    const socket = net.connect(port, host);
    let buffer = Buffer.alloc(0);
    let authed = false;
    let nextId = 1;
    const packet = (id: number, type: number, body: string): Buffer => {
      const text = Buffer.from(body, 'utf8');
      const length = 4 + 4 + text.length + 2;
      const out = Buffer.alloc(4 + length);
      out.writeInt32LE(length, 0);
      out.writeInt32LE(id, 4);
      out.writeInt32LE(type, 8);
      text.copy(out, 12);
      out.writeUInt8(0, 12 + text.length);
      out.writeUInt8(0, 13 + text.length);
      return out;
    };
    socket.on('connect', () => socket.write(packet(nextId++, 3, password)));
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
      while (buffer.length >= 4) {
        const length = buffer.readInt32LE(0);
        if (buffer.length < 4 + length) break;
        const id = buffer.readInt32LE(4);
        const type = buffer.readInt32LE(8);
        const body = buffer
          .subarray(12, 4 + length - 2)
          .toString('utf8')
          .replace(/§[0-9a-fk-or]/gi, '');
        buffer = buffer.subarray(4 + length);
        if (!authed) {
          if (type !== 2 || id === -1) {
            socket.end();
            reject(new Error('RCON 认证失败'));
            return;
          }
          authed = true;
          socket.write(packet(nextId++, 2, command));
          continue;
        }
        if (type === 0) {
          socket.end();
          resolve(body.trim());
        }
      }
    });
    socket.on('error', reject);
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error('RCON 超时'));
    });
  });
}
