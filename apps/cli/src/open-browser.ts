import { spawn } from 'node:child_process';

// Besides agent-tools.ts the only place in ProjectBrain that starts a process (see the boundaries test): it hands the
// dashboard's own sign-in URL to the system's browser opener. Nothing from a repository ever
// reaches it.

/**
 * Hands a dashboard URL to the system's default browser. Only our own http://127.0.0.1 URLs come
 * here, and they go as a single argument without a shell, so nothing in them is interpreted.
 */
export function openInBrowser(url: string): boolean {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_\/-]*$/.test(url)) return false;
  const [command, args] =
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
