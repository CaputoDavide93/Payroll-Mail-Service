import net from 'node:net';

// True for an address that only this machine can reach.
export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost') return true;
  if (h === '::1') return true;
  if (net.isIPv4(h)) return h.split('.')[0] === '127';
  const mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  return !!mapped && net.isIPv4(mapped[1]) && mapped[1].split('.')[0] === '127';
}

// The API moves payroll data and SMTP credentials, so it must not be reachable by anyone
// on the network without a password. A blank APP_PASSWORD is only allowed on loopback.
export function assertSafeBind(host, appPassword) {
  if (appPassword) return;
  if (isLoopbackHost(host)) return;
  throw new Error(
    `Refusing to start: APP_PASSWORD is blank and the server would listen on ${host}, which other machines can reach. ` +
    'Set APP_PASSWORD, or set BIND_HOST=127.0.0.1 to serve this machine only.'
  );
}
