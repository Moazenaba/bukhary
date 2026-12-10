// Sends the site's own errors to the server log (POST /api/monitor/logs), in small batches.
// Never throws, never loops: a failed send is dropped (the next error tries again).

type Level = 'crash' | 'error' | 'warn' | 'info';
interface Entry { level: Level; kind: string; message: string; context?: Record<string, unknown>; at: string }

const MAX_QUEUE = 50;
let queue: Entry[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let tokenOf: () => string | null = () => null;
const seen = new Map<string, number>();

/** The access token comes from api.ts (set once at start), so this file has no import cycle. */
export function setLogToken(get: () => string | null) {
  tokenOf = get;
}

export function reportClient(level: Level, kind: string, message: string, context?: Record<string, unknown>) {
  try {
    // The same message once a minute at most (an error inside a render loop must not flood the log).
    const key = `${kind}|${message.slice(0, 200)}`;
    const last = seen.get(key) ?? 0;
    if (Date.now() - last < 60_000) return;
    seen.set(key, Date.now());
    queue.push({ level, kind, message: message.slice(0, 4000), context, at: new Date().toISOString() });
    if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE);
    if (!timer) timer = setTimeout(flush, level === 'crash' ? 1000 : 10_000);
  } catch {
    // never break the page for a log
  }
}

export function flush() {
  if (timer) clearTimeout(timer);
  timer = null;
  const token = tokenOf();
  if (!queue.length || !token) return;
  const entries = queue.splice(0, MAX_QUEUE);
  void fetch('/api/monitor/logs', {
    method: 'POST',
    keepalive: true,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Client': 'web',
      'X-App-Platform': 'web',
      'X-Device': navigator.userAgent.slice(0, 120),
    },
    body: JSON.stringify({ entries }),
  }).catch(() => undefined);
}

/** Uncaught errors and rejected promises become «crash» / «error» rows. */
export function installClientLog() {
  window.addEventListener('error', (e) => {
    reportClient('crash', 'js', `${e.message}\n${e.error?.stack ?? ''}`.trim(), { source: e.filename, line: e.lineno, page: location.hash });
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    // Server refusals are already shown to the user and logged by api.ts; skip them here.
    if (r && typeof r === 'object' && 'status' in r) return;
    reportClient('error', 'promise', r instanceof Error ? `${r.message}\n${r.stack ?? ''}` : String(r), { page: location.hash });
  });
  window.addEventListener('pagehide', flush);
}
