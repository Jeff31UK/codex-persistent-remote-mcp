# Contributing to Codex Persistent Remote MCP

Thank you for your interest in contributing to this project! 

## Getting Started

1. Fork the repository
2. Clone your fork: `git clone https://github.com/Jeff31UK/codex-persistent-remote-mcp.git`
3. Create a feature branch: `git checkout -b feature/your-feature-name`
4. Make your changes
5. Test thoroughly
6. Commit with clear messages: `git commit -m "Add: feature description"`
7. Push to your fork: `git push origin feature/your-feature-name`
8. Open a Pull Request

## Development Setup

```bash
# Install dependencies
npm install

# Run in development mode with auto-reload
npm run dev

# Test with a local instance
MCP_API_KEY=test-key AUTO_EXIT=false npm start
```

## Code Style

- Use ES6+ features
- Keep functions small and focused
- Add comments for complex logic
- Follow existing code patterns

## Testing

Before submitting:
1. Test all MCP operations (start, send, end, list sessions)
2. Verify security features work (API key, rate limiting)
3. Check for memory leaks with long-running sessions
4. Test network connectivity from different machines

## Security

- Never commit secrets or API keys
- Always validate user input
- Test authentication thoroughly
- Report security issues privately

## Pull Request Guidelines

- Describe what changes you made and why
- Reference any related issues
- Include screenshots for UI changes
- Ensure all tests pass
- Update documentation if needed

## Questions?

Open an issue for discussion before making large changes.