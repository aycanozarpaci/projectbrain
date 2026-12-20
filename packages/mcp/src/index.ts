import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createServer, type ServerOptions } from './server.js';

export { createServer, SERVER_NAME, SERVER_VERSION, type ServerOptions } from './server.js';

/**
 * Serves MCP over stdin/stdout until the client disconnects. Nothing else may write to stdout:
 * it carries JSON-RPC.
 */
export async function runStdioServer(opts: ServerOptions): Promise<void> {
  const server = createServer(opts);
  const transport = new StdioServerTransport();
  const closed = new Promise<void>((resolve) => {
    transport.onclose = () => resolve();
    // The client closing its end of the pipe also ends the session.
    process.stdin.once('end', () => resolve());
    process.stdin.once('close', () => resolve());
  });
  await server.connect(transport);
  await closed;
  await server.close();
}
