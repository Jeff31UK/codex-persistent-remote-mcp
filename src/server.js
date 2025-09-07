import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { SessionManager } from './sessionManager.js';
import { createServer as createHttpServer } from 'http';

export function createServer() {
  const sessionManager = new SessionManager();
  const server = new Server(
    {
      name: 'codex-persistent',
      version: '1.0.0',
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'start_session',
        description: 'Start a new persistent Codex session',
        inputSchema: {
          type: 'object',
          properties: {
            model: {
              type: 'string',
              enum: ['gpt-5-minimal', 'gpt-5-low', 'gpt-5-medium', 'gpt-5-high'],
              default: 'gpt-5-medium',
              description: 'Model and reasoning effort level:\n- gpt-5-minimal: Fastest responses with limited reasoning\n- gpt-5-low: Balances speed with some reasoning\n- gpt-5-medium: Default; solid balance of reasoning and latency\n- gpt-5-high: Maximizes reasoning depth for complex problems',
            },
            approval_policy: {
              type: 'string',
              enum: ['untrusted', 'on-failure', 'on-request', 'never'],
              description: 'Approval policy for shell commands',
            },
            sandbox: {
              type: 'string',
              enum: ['none', 'read-only', 'workspace-write', 'danger-full-access'],
              description: 'Sandbox mode (none = no sandbox, allows file reading)',
            },
            config_options: {
              type: 'object',
              description: 'Additional configuration options (e.g., {"model_reasoning_effort": "high"})',
            },
          },
        },
      },
      {
        name: 'send_prompt',
        description: 'Send a prompt to an active Codex session',
        inputSchema: {
          type: 'object',
          properties: {
            session_id: {
              type: 'string',
              description: 'The session ID to send the prompt to',
            },
            prompt: {
              type: 'string',
              description: 'The prompt to send to Codex',
            },
          },
          required: ['session_id', 'prompt'],
        },
      },
      {
        name: 'end_session',
        description: 'End a Codex session',
        inputSchema: {
          type: 'object',
          properties: {
            session_id: {
              type: 'string',
              description: 'The session ID to end',
            },
          },
          required: ['session_id'],
        },
      },
      {
        name: 'list_sessions',
        description: 'List all active Codex sessions',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    try {
      switch (name) {
        case 'start_session': {
          // Parse model selection to extract base model and effort level
          const modelSelection = args.model || 'gpt-5-medium';
          let baseModel = 'gpt-5';
          let effort = 'medium';
          
          if (modelSelection.startsWith('gpt-5-')) {
            const parts = modelSelection.split('-');
            baseModel = 'gpt-5';
            effort = parts[2] || 'medium';
          }
          
          const config = {
            model: baseModel,
            approvalPolicy: args.approval_policy,
            sandbox: args.sandbox,
            configOptions: {
              ...args.config_options,
              model_reasoning_effort: effort
            },
          };
          
          const sessionId = await sessionManager.createSession(config);
          
          // Format display to show the combined model-effort selection
          const displayConfig = {
            model: modelSelection,
            approvalPolicy: config.approvalPolicy,
            sandbox: config.sandbox,
            ...args.config_options
          };
          
          return {
            content: [
              {
                type: 'text',
                text: `Started new Codex session with ID: ${sessionId}\n\nConfiguration:\n${JSON.stringify(displayConfig, null, 2)}\n\nSession is ready to receive prompts.`,
              },
            ],
          };
        }

        case 'send_prompt': {
          const { session_id, prompt } = args;
          
          try {
            const response = await sessionManager.sendPrompt(session_id, prompt);
            
            return {
              content: [
                {
                  type: 'text',
                  text: response,
                },
              ],
            };
          } catch (error) {
            if (error.message.includes('not found')) {
              return {
                content: [
                  {
                    type: 'text',
                    text: `Error: Session ${session_id} not found. Please start a new session first using start_session.`,
                  },
                ],
              };
            }
            throw error;
          }
        }

        case 'end_session': {
          const { session_id } = args;
          sessionManager.closeSession(session_id);
          
          return {
            content: [
              {
                type: 'text',
                text: `Session ${session_id} has been closed.`,
              },
            ],
          };
        }

        case 'list_sessions': {
          const sessions = sessionManager.listSessions();
          
          if (sessions.length === 0) {
            return {
              content: [
                {
                  type: 'text',
                  text: 'No active sessions.',
                },
              ],
            };
          }
          
          const sessionList = sessions.map(s => 
            `- ID: ${s.id}\n  Ready: ${s.isReady}\n  Last Activity: ${new Date(s.lastActivity).toLocaleString()}\n  Config: ${JSON.stringify(s.config, null, 2)}`
          ).join('\n\n');
          
          return {
            content: [
              {
                type: 'text',
                text: `Active sessions:\n\n${sessionList}`,
              },
            ],
          };
        }

        default:
          throw new Error(`Unknown tool: ${name}`);
      }
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Error: ${error.message}`,
          },
        ],
        isError: true,
      };
    }
  });

  process.on('SIGINT', () => {
    console.log('Shutting down, closing all sessions...');
    sessionManager.closeAll();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    console.log('Shutting down, closing all sessions...');
    sessionManager.closeAll();
    process.exit(0);
  });

  return { server, sessionManager };
}

export async function runServer() {
  const { server } = createServer();
  const port = process.env.PORT || 3000;
  const apiKey = process.env.MCP_API_KEY;
  const allowedIPs = process.env.ALLOWED_IPS ? process.env.ALLOWED_IPS.split(',') : [];
  
  // Rate limiting setup
  const requestCounts = new Map();
  const RATE_LIMIT = 100; // requests per minute
  const RATE_WINDOW = 60000; // 1 minute in ms
  
  const transport = new StreamableHTTPServerTransport({
    enableJsonResponse: true
  });
  
  await server.connect(transport);
  
  const httpServer = createHttpServer(async (req, res) => {
    // Get client IP
    const clientIP = req.socket.remoteAddress;
    
    // IP allowlist check
    if (allowedIPs.length > 0 && !allowedIPs.includes(clientIP)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden: IP not allowed\n');
      console.error(`[SECURITY] Blocked request from unauthorized IP: ${clientIP}`);
      return;
    }
    
    // Rate limiting
    const now = Date.now();
    const clientKey = `${clientIP}:${Math.floor(now / RATE_WINDOW)}`;
    const count = (requestCounts.get(clientKey) || 0) + 1;
    requestCounts.set(clientKey, count);
    
    // Clean old entries
    if (requestCounts.size > 1000) {
      const oldKey = `${clientIP}:${Math.floor(now / RATE_WINDOW) - 1}`;
      requestCounts.delete(oldKey);
    }
    
    if (count > RATE_LIMIT) {
      res.writeHead(429, { 'Content-Type': 'text/plain' });
      res.end('Too Many Requests\n');
      console.error(`[SECURITY] Rate limit exceeded for IP: ${clientIP}`);
      return;
    }
    
    // API Key authentication (if configured)
    if (apiKey && req.url?.startsWith('/mcp')) {
      const authHeader = req.headers['authorization'];
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized: Missing API key\n');
        return;
      }
      
      const providedKey = authHeader.substring(7);
      if (providedKey !== apiKey) {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized: Invalid API key\n');
        console.error(`[SECURITY] Invalid API key attempt from IP: ${clientIP}`);
        return;
      }
    }
    
    // Set CORS headers (more restrictive)
    const origin = req.headers.origin || 'http://localhost';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    
    if (req.method === 'OPTIONS') {
      res.writeHead(200);
      res.end();
      return;
    }
    
    // Handle MCP requests
    if (req.url === '/mcp' || req.url?.startsWith('/mcp/')) {
      await transport.handleRequest(req, res);
    } else if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'codex-persistent-mcp' }));
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found\n');
    }
  });
  
  // Bind to all interfaces to allow external connections
  const host = process.env.HOST || '0.0.0.0';
  
  httpServer.listen(port, host, () => {
    console.error(`Codex Persistent MCP Server running on http://${host}:${port}`);
    console.error(`MCP endpoint: http://${host}:${port}/mcp`);
    console.error(`Health check: http://${host}:${port}/health`);
    
    // Security status
    console.error('\n[SECURITY CONFIG]');
    console.error(`- API Key: ${apiKey ? 'ENABLED' : '🔴 DISABLED - CRITICAL SECURITY RISK!'}`);
    console.error(`- Allowed IPs: ${allowedIPs.length > 0 ? allowedIPs.join(', ') : 'ALL (open to network)'}`);
    console.error(`- Rate Limit: ${RATE_LIMIT} requests/minute`);
    console.error(`- Binding: ${host}:${port} ${host === '0.0.0.0' ? '(accepting external connections)' : ''}`);
    
    if (!apiKey && host === '0.0.0.0') {
      console.error('\n🔴 CRITICAL WARNING: Server is exposed to network without authentication!');
      console.error('   Anyone on your network can access this server!');
      console.error('   IMMEDIATELY set MCP_API_KEY environment variable:');
      console.error('   MCP_API_KEY=$(openssl rand -hex 32) npm start');
    } else if (!apiKey) {
      console.error('\n⚠️  WARNING: Running without API key authentication!');
      console.error('   Set MCP_API_KEY environment variable to secure your server.');
    }
  });
}