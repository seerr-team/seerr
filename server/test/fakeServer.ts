import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeServer {
  port: number;
  /** Requests received so far, as `METHOD /path?query` */
  requests: string[];
  headers: http.IncomingHttpHeaders[];
  /** JSON bodies by path (without query). Anything else is a 404 */
  routes: Record<string, unknown>;
  /** Answers everything with a 503 while set */
  isDown: boolean;
  close: () => Promise<void>;
}

/** Starts a JSON server on the loopback interface to stand in for a service */
export async function startFakeServer(
  routes: Record<string, unknown> = {}
): Promise<FakeServer> {
  const fake: FakeServer = {
    port: 0,
    requests: [],
    headers: [],
    routes,
    isDown: false,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };

  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    fake.requests.push(`${req.method} ${req.url}`);
    fake.headers.push(req.headers);

    const body = fake.routes[pathname];
    const status = fake.isDown ? 503 : body === undefined ? 404 : 200;

    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(status === 200 ? body : {}));
  });

  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  fake.port = (server.address() as AddressInfo).port;

  return fake;
}
