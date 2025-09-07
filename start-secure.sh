#!/bin/bash

# Secure startup script for Codex Persistent MCP Server

# Check if API key is set
if [ -z "$MCP_API_KEY" ]; then
    echo "🔴 ERROR: MCP_API_KEY is not set!"
    echo ""
    echo "For network access, you MUST set an API key."
    echo "Generate one with: openssl rand -hex 32"
    echo ""
    echo "Then start the server with:"
    echo "  MCP_API_KEY=your-key-here npm start"
    echo ""
    echo "Or add it to a .env file:"
    echo "  echo 'MCP_API_KEY=your-key-here' > .env"
    echo "  npm start"
    exit 1
fi

# Start the server
echo "✅ Starting server with API key authentication..."
npm start