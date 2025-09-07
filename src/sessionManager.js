import { spawn } from 'child_process';
import { v4 as uuidv4 } from 'uuid';

export class CodexSession {
  constructor(id, config = {}) {
    this.id = id;
    this.config = config;
    this.process = null;
    this.outputBuffer = '';
    this.isReady = false;
    this.lastActivity = Date.now();
    this.responseCallbacks = [];
    this.sessionId = null; // Codex's internal session ID
  }

  async start() {
    const args = ['proto'];
    
    if (this.config.model) {
      args.push('-c', `model="${this.config.model}"`);
    }
    
    if (this.config.approvalPolicy) {
      args.push('-c', `approval_policy="${this.config.approvalPolicy}"`);
    }

    // Configure sandbox permissions based on sandbox mode
    if (this.config.sandbox === 'none' || this.config.sandbox === 'danger-full-access') {
      args.push('-c', 'sandbox_permissions=["disk-full-read-access"]');
    } else if (this.config.sandbox === 'workspace-write') {
      args.push('-c', 'sandbox_permissions=["disk-read-only"]');
    } else if (this.config.sandbox === 'read-only') {
      args.push('-c', 'sandbox_permissions=[]');
    }
    
    if (this.config.configOptions) {
      Object.entries(this.config.configOptions).forEach(([key, value]) => {
        if (typeof value === 'string') {
          args.push('-c', `${key}="${value}"`);
        } else {
          args.push('-c', `${key}=${JSON.stringify(value)}`);
        }
      });
    }

    console.error(`[DEBUG] Starting Codex process [${this.id}] with args:`, args);
    
    this.process = spawn('codex', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env }
    });

    this.process.stdout.on('data', (data) => {
      this.outputBuffer += data.toString();
      this.lastActivity = Date.now();
      
      // Process complete JSON messages
      const lines = this.outputBuffer.split('\n');
      let remainingBuffer = '';
      
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (line && line.startsWith('{') && line.endsWith('}')) {
          try {
            const message = JSON.parse(line);
            console.error(`[DEBUG] Received message from Codex [${this.id}]:`, JSON.stringify(message));
            this.handleProtocolMessage(message);
          } catch (e) {
            console.error(`[ERROR] Failed to parse JSON [${this.id}]: ${line}`);
            console.error(`[ERROR] Parse error:`, e);
          }
        } else if (i === lines.length - 1) {
          // Keep incomplete line in buffer
          remainingBuffer = lines[i];
        } else if (line) {
          // Log non-JSON lines for debugging
          console.error(`[DEBUG] Non-JSON output [${this.id}]: ${line}`);
        }
      }
      
      this.outputBuffer = remainingBuffer;
    });

    this.process.stderr.on('data', (data) => {
      const stderr = data.toString();
      console.error(`Codex stderr [${this.id}]:`, stderr);
      // Ignore INFO/ERROR log lines from stderr
      if (!stderr.includes('[32m INFO[0m') && !stderr.includes('[31mERROR[0m')) {
        // Real error, not just logging
      }
    });

    this.process.on('exit', (code) => {
      console.log(`Codex process [${this.id}] exited with code ${code}`);
      this.isReady = false;
      
      // Reject any pending callbacks
      while (this.responseCallbacks.length > 0) {
        const callback = this.responseCallbacks.shift();
        callback(`Error: Codex process exited unexpectedly with code ${code}`);
      }
    });

    await this.waitForReady();
  }

  handleProtocolMessage(message) {
    const msgType = message.msg?.type || message.type || 'unknown';
    console.error(`[DEBUG] Handling message type: ${msgType} [${this.id}]`);
    
    // Track message count during task
    if (this.currentResponse && msgType !== 'task_complete') {
      this.currentResponse.messageCount++;
      
      // Check if we're getting too many messages (possible infinite loop)
      if (this.currentResponse.messageCount > 2000) {
        console.error(`[WARNING] Received ${this.currentResponse.messageCount} messages without task_complete - possible Codex issue`);
        
        // Force complete the task with accumulated message
        if (this.responseCallbacks.length > 0) {
          const callback = this.responseCallbacks.shift();
          const finalMessage = this.currentResponse.message || 
                              'Task incomplete - Codex sent too many messages without completing';
          console.error(`[WARNING] Forcing task completion with accumulated message`);
          callback(finalMessage);
          this.currentResponse = null;
          this.isReady = true;
          return;
        }
      }
    }
    
    // Handle both msg wrapped and direct messages
    const msgData = message.msg || message;
    
    if (msgData) {
      switch (msgData.type) {
        case 'session_configured':
          this.sessionId = msgData.session_id;
          this.isReady = true;
          console.error(`[INFO] Session ${this.id} configured with Codex session ID: ${this.sessionId}`);
          break;
          
        case 'task_started':
          console.error(`[DEBUG] Task started [${this.id}]`);
          // Initialize response accumulator
          this.currentResponse = {
            reasoning: '',
            message: '',
            complete: false,
            messageCount: 0,
            startTime: Date.now()
          };
          break;
          
        case 'agent_reasoning':
        case 'agent_reasoning_delta':
          // Accumulate reasoning text
          if (this.currentResponse) {
            if (msgData.text) {
              this.currentResponse.reasoning = msgData.text;
            } else if (msgData.delta) {
              this.currentResponse.reasoning += msgData.delta;
            }
          }
          break;
          
        case 'agent_message':
          // Full message received
          console.error(`[DEBUG] Agent message received [${this.id}]:`, msgData.message);
          if (this.currentResponse) {
            this.currentResponse.message = msgData.message;
          }
          break;
          
        case 'agent_message_delta':
          // Accumulate message deltas
          if (this.currentResponse && msgData.delta) {
            this.currentResponse.message += msgData.delta;
          }
          break;
          
        case 'task_complete':
          console.error(`[DEBUG] Task complete [${this.id}]`);
          console.error(`[DEBUG] Callbacks in queue: ${this.responseCallbacks.length}`);
          console.error(`[DEBUG] Current response exists: ${!!this.currentResponse}`);
          console.error(`[DEBUG] Message data:`, msgData);
          
          if (this.responseCallbacks.length > 0) {
            const callback = this.responseCallbacks.shift();
            // Return the final message - try multiple sources
            const finalMessage = msgData.last_agent_message || 
                                msgData.message || 
                                this.currentResponse?.message || 
                                'Task completed but no message was provided';
            console.error(`[DEBUG] Sending response to callback [${this.id}]:`, finalMessage);
            callback(finalMessage);
          } else {
            console.error(`[WARNING] Task complete but no callbacks waiting [${this.id}]`);
          }
          this.currentResponse = null;
          this.isReady = true;
          break;
          
        case 'tool_use':
        case 'shell_command':
        case 'tool_call':
        case 'exec_command_begin':
        case 'exec_command_output_delta':
        case 'exec_command_end':
          // Handle tool use and command execution messages - accumulate until we get the final response
          console.error(`[DEBUG] Codex tool/command [${this.id}]:`, msgData.type);
          // Don't set isReady to true yet, wait for the final response
          break;
          
        case 'error':
          console.error(`[ERROR] Codex error [${this.id}]:`, msgData);
          if (this.responseCallbacks.length > 0) {
            const callback = this.responseCallbacks.shift();
            const errorMessage = msgData.error || msgData.message || msgData.details || JSON.stringify(msgData);
            callback(`Error: ${errorMessage}`);
          }
          this.currentResponse = null;
          this.isReady = true;
          break;
          
        case 'token_count':
        case 'agent_reasoning_section_break':
          // Informational messages, ignore
          break;
          
        case 'consent_request':
          // Handle consent request - auto-approve for now
          console.error(`[DEBUG] Consent request [${this.id}]:`, msgData);
          // For now, we'll treat this as requiring user intervention
          if (this.responseCallbacks.length > 0) {
            const callback = this.responseCallbacks.shift();
            callback(`Error: Codex is requesting consent for an action. This requires interactive approval which is not supported in persistent mode.`);
            this.currentResponse = null;
          }
          this.isReady = true;
          break;
          
        case 'task_cancelled':
          console.error(`[DEBUG] Task cancelled [${this.id}]`);
          if (this.responseCallbacks.length > 0) {
            const callback = this.responseCallbacks.shift();
            callback(`Task was cancelled`);
            this.currentResponse = null;
          }
          this.isReady = true;
          break;
          
        default:
          console.error(`[DEBUG] Unknown message type [${this.id}]:`, msgData.type);
          console.error(`[DEBUG] Full message data:`, JSON.stringify(msgData));
      }
    }
  }

  async waitForReady(timeout = 30000) {
    const start = Date.now();
    while (!this.isReady && Date.now() - start < timeout) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!this.isReady) {
      throw new Error(`Codex session ${this.id} failed to start within ${timeout}ms`);
    }
  }

  async sendPrompt(prompt) {
    if (!this.isReady) {
      throw new Error(`Session ${this.id} is not ready`);
    }

    return new Promise((resolve, reject) => {
      // Create a timeout handler
      let timeoutId;
      
      // Wrap the resolve function to clear timeout when called
      const wrappedResolve = (response) => {
        if (timeoutId) {
          clearTimeout(timeoutId);
        }
        resolve(response);
      };
      
      // Add the wrapped resolver to callbacks
      this.responseCallbacks.push(wrappedResolve);
      this.isReady = false;
      
      // Based on Codex source code analysis, the correct proto format is:
      // Submission { id: string, op: Op }
      // Op::UserTurn contains all the fields directly (not nested)
      const messageId = Date.now().toString();
      
      // Create the proper UserTurn message based on the Rust struct
      const message = {
        id: messageId,
        op: {
          type: 'user_turn',
          // All UserTurn fields go directly in op
          items: [
            {
              type: 'text',
              text: prompt  // Text field is correct based on proto protocol
            }
          ],
          cwd: process.cwd(),
          approval_policy: this.config.approvalPolicy || 'never',  // kebab-case values: untrusted, on-failure, on-request, never
          // Map our sandbox modes to Codex proto sandbox_policy modes
          sandbox_policy: { 
            mode: this.config.sandbox === 'none' ? 'danger-full-access' : 
                  (this.config.sandbox || 'read-only')
          },
          model: this.config.model || 'gpt-5',
          effort: this.config.configOptions?.model_reasoning_effort || 'medium',  // lowercase: minimal, low, medium, high
          summary: this.config.configOptions?.model_reasoning_summary || 'auto'  // lowercase: auto, concise, detailed, none
        }
      };
      
      console.error(`[DEBUG] Sending message to Codex [${this.id}]:`, JSON.stringify(message));
      this.process.stdin.write(JSON.stringify(message) + '\n');
      
      // Set timeout that properly cleans up
      timeoutId = setTimeout(() => {
        // Remove the callback from the queue
        const index = this.responseCallbacks.indexOf(wrappedResolve);
        if (index > -1) {
          this.responseCallbacks.splice(index, 1);
        }
        this.isReady = true;
        resolve('Response timeout - no response received from Codex within 180 seconds');
      }, 180000); // 180 second timeout (3 minutes)
    });
  }

  close() {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
  }
}

export class SessionManager {
  constructor() {
    this.sessions = new Map();
    this.sessionTimeout = 30 * 60 * 1000; // 30 minutes
    this.exitWhenEmpty = process.env.AUTO_EXIT !== 'false'; // Default true, set AUTO_EXIT=false to disable
    this.exitWhenEmptyTimeout = 5 * 60 * 1000; // 5 minutes
    this.lastSessionActivity = Date.now();
    this.exitTimer = null;
    
    setInterval(() => this.cleanupInactiveSessions(), 60000);
  }

  async createSession(config = {}) {
    const id = uuidv4();
    const session = new CodexSession(id, config);
    await session.start();
    this.sessions.set(id, session);
    this.lastSessionActivity = Date.now();
    this.clearExitTimer();
    return id;
  }

  getSession(id) {
    const session = this.sessions.get(id);
    if (session) {
      session.lastActivity = Date.now();
    }
    return session;
  }

  async sendPrompt(sessionId, prompt) {
    const session = this.getSession(sessionId);
    if (!session) {
      throw new Error(`Session ${sessionId} not found`);
    }
    return await session.sendPrompt(prompt);
  }

  closeSession(id) {
    const session = this.sessions.get(id);
    if (session) {
      session.close();
      this.sessions.delete(id);
      this.checkForExit();
    }
  }

  listSessions() {
    return Array.from(this.sessions.entries()).map(([id, session]) => ({
      id,
      config: session.config,
      isReady: session.isReady,
      lastActivity: session.lastActivity
    }));
  }

  cleanupInactiveSessions() {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (now - session.lastActivity > this.sessionTimeout) {
        console.log(`Cleaning up inactive session ${id}`);
        this.closeSession(id);
      }
    }
  }

  checkForExit() {
    if (this.sessions.size === 0 && this.exitWhenEmpty) {
      console.error(`[INFO] No active sessions. Will exit in ${this.exitWhenEmptyTimeout / 1000} seconds if no new sessions are created.`);
      this.clearExitTimer();
      this.exitTimer = setTimeout(() => {
        console.error('[INFO] No sessions for timeout period. Exiting...');
        process.exit(0);
      }, this.exitWhenEmptyTimeout);
    } else if (this.sessions.size === 0 && !this.exitWhenEmpty) {
      console.error('[INFO] No active sessions. Server will continue running (AUTO_EXIT=false).');
      this.clearExitTimer();
    }
  }

  clearExitTimer() {
    if (this.exitTimer) {
      clearTimeout(this.exitTimer);
      this.exitTimer = null;
    }
  }

  closeAll() {
    for (const [id, session] of this.sessions.entries()) {
      session.close();
    }
    this.sessions.clear();
    this.clearExitTimer();
  }
}