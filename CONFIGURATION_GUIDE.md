# Configuration & Deployment Guide

## 📋 Prerequisites

Before deploying this adapter, ensure you have:

1. **DevEco Studio** running locally with its AI service active
2. **Node.js** ≥ 18.0.0
3. **Access to DevEco server credentials** (username and password)

---

## 🔧 Step 1: Start DevEco AI Service

The DevEco AI service must be running before the adapter can connect to it.

### Check if DevEco service is running

```bash
# Check if port 32167 is listening (default DevEco port)
lsof -nP -iTCP:32167 -sTCP:LISTEN
```

Expected output:
```
COMMAND   PID   USER   FD   TYPE             DEVICE   SIZE/OFF   NODE   NAME
node    12345  dragon   25u  IPv6  0x...       0t0                 TCP  127.0.0.1:32167 (LISTEN)
```

If the service is not running, start DevEco Studio and enable the AI features.

### Extract DevEco server credentials

The DevEco service uses basic authentication. You need to obtain:
- **Username**: Usually `deveco` (default)
- **Password**: Generated when DevEco starts (check DevEco logs or configuration)

```bash
# Find the DevEco process and extract password from environment
DEVECO_PID=$(lsof -nP -iTCP:32167 -sTCP:LISTEN -t | head -1)
ps eww -p "${DEVECO_PID}" -o command= | tr ' ' '\n' | sed -n 's/^DEVECO_SERVER_PASSWORD=//p'
```

> **Note**: If your DevEco installation uses a custom port, adjust `DEVECO_BASE_URL` accordingly.

---

## ⚙️ Step 2: Configure the Adapter

### Create your `.env` file

```bash
# Copy the example file
cp .env.example .env

# Edit with your actual values
nano .env
```

### Complete `.env` Configuration Reference

Here's a fully annotated `.env` file with all options explained:

```bash
# ============================================
# Server Configuration
# ============================================

# Host to listen on (use 127.0.0.1 for local-only access)
ADAPTER_HOST=127.0.0.1

# Port to listen on (default: 32168, adjacent to DevEco's 32167)
ADAPTER_PORT=32168

# Optional API key for authenticating clients to the adapter.
# Leave empty to disable authentication (not recommended for production).
ADAPTER_API_KEY=your_secret_key_here

# ============================================
# Upstream Configuration (DevEco AI Service)
# ============================================

# URL of the DevEco AI service (default: http://127.0.0.1:32167)
DEVECO_BASE_URL=http://127.0.0.1:32167

# DevEco service username (default: deveco)
DEVECO_SERVER_USER=deveco

# DevEco service password (obtain from your DevEco installation)
DEVECO_SERVER_PASSWORD=your_deveco_password

# ============================================
# Model Configuration
# ============================================

# AI provider identifier (default: deveco)
DEVECO_PROVIDER_ID=deveco

# Model ID to use (default: DeepSeek-V4.1-Flash-1017)
# Adjust if your DevEco installation uses a different model
DEVECO_MODEL_ID=DeepSeek-V4.1-Flash-1017

# ============================================
# Session Management
# ============================================

# Whether to keep sessions after idle timeout (false = auto-delete)
KEEP_SESSIONS=false

# Whether to enable Agent Tasks (tool calling) support
AGENT_TASKS=true

# Default working directory for agent tasks (empty = auto-detect from conversation)
DEFAULT_WORKDIR=

# Whether to allow image inputs (false if your model is text-only)
ALLOW_IMAGES=false

# ============================================
# Timeout Configuration (milliseconds)
# ============================================

# Upstream request timeout (default: 600000 = 10 minutes)
UPSTREAM_TIMEOUT_MS=600000

# Prompt acceptance timeout (default: 60000 = 60 seconds)
PROMPT_ACCEPT_TIMEOUT_MS=60000

# Event stream connection timeout (default: 8000 = 8 seconds)
EVENT_CONNECT_TIMEOUT_MS=8000

# ============================================
# Streaming Configuration
# ============================================

# Whether to stream reasoning content (default: true)
STREAM_REASONING=true

# Keep-alive interval for SSE connections (default: 15000 = 15 seconds)
STREAM_KEEPALIVE_MS=15000

# Delay before sending SSE headers (default: 5000 = 5 seconds)
STREAM_HEADER_DELAY_MS=5000

# ============================================
# Session Pool Configuration
# ============================================

# Maximum number of concurrent sessions (default: 8)
MAX_SESSIONS=8

# Session idle timeout before auto-cleanup (default: 1800000 = 30 minutes)
SESSION_IDLE_MS=1800000

# Minimum gap between session creations (default: 900ms)
SESSION_CREATE_GAP_MS=900

# ============================================
# Rate Limiting
# ============================================

# Maximum retries on rate-limited responses (default: 4)
RATE_LIMIT_RETRIES=4

# Minimum system prompt length to trigger Agent Tasks mode (default: 2000 chars)
MIN_AGENT_SYSTEM_CHARS=2000

# ============================================
# Logging Configuration
# ============================================

# Log file path (use "0" to disable file logging)
ADAPTER_LOG_FILE=adapter.log

# Maximum log file size in bytes before rotation (default: 8388608 = 8MB)
ADAPTER_LOG_MAX_BYTES=8388608
```

### Minimal Configuration (Using Defaults)

If you're using all default settings, you only need to set the DevEco password:

```bash
# Minimal .env - just set the required password
DEVECO_SERVER_PASSWORD=your_deveco_password
```

Everything else will use the built-in defaults.

---

## 🚀 Step 3: Start the Adapter

### Foreground Mode (for development)

```bash
node server.js
```

Expected output:
```
2026-12-28T05:03:40.385Z listening on http://127.0.0.1:32168 upstream=http://127.0.0.1:32167 model=deveco/DeepSeek-V4.1-Flash-1017 agentTasks=true images=false defaultWorkdir=(auto) log=./adapter.log
```

### Background Mode (daemon)

If you have the `start.sh` script available:

```bash
./start.sh start
```

Or manually:

```bash
nohup node server.js > adapter.out 2>&1 &
```

---

## ✅ Step 4: Verify the Adapter is Working

### Health Check

```bash
curl http://127.0.0.1:32168/health
```

Expected response:
```json
{
  "status": "ok",
  "upstream": "http://127.0.0.1:32167",
  "model": "DeepSeek-V4.1-Flash-1017",
  "sessions": 0,
  "auxSessions": 0,
  "agentTasks": true,
  "images": false
}
```

### Model List

```bash
curl http://127.0.0.1:32168/v1/models
```

Expected response:
```json
{
  "object": "list",
  "data": [
    {
      "id": "DeepSeek-V4.1-Flash-1017",
      "object": "model",
      "created": 0,
      "owned_by": "deveco"
    },
    {
      "id": "deveco-local",
      "object": "model",
      "created": 0,
      "owned_by": "deveco"
    }
  ]
}
```

### Test Chat Completion

```bash
curl -X POST http://127.0.0.1:32168/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your_secret_key_here" \
  -d '{
    "model": "DeepSeek-V4.1-Flash-1017",
    "messages": [
      {"role": "user", "content": "Hello!"}
    ],
    "stream": false
  }'
```

---

## 🎯 Step 5: Configure OpenAI Clients

### Using OpenAI Python SDK

```python
from openai import OpenAI

# Point to the adapter instead of OpenAI's API
client = OpenAI(
    base_url="http://127.0.0.1:32168/v1",
    api_key="your_secret_key_here"  # ADAPTER_API_KEY
)

response = client.chat.completions.create(
    model="DeepSeek-V4.1-Flash-1017",
    messages=[{"role": "user", "content": "Hello!"}],
)

print(response.choices[0].message.content)
```

### Using OpenAI Node.js SDK

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://127.0.0.1:32168/v1",
  apiKey: "your_secret_key_here", // ADAPTER_API_KEY
});

async function main() {
  const completion = await client.chat.completions.create({
    model: "DeepSeek-V4.1-Flash-1017",
    messages: [{ role: "user", content: "Hello!" }],
    stream: true,
  });

  for await (const chunk of completion) {
    process.stdout.write(chunk.choices[0]?.delta?.content || "");
  }
}

main();
```

### Using LangChain

```python
from langchain_openai import ChatOpenAI

# Configure LangChain to use the adapter
llm = ChatOpenAI(
    model="DeepSeek-V4.1-Flash-1017",
    openai_api_key="your_secret_key_here",
    openai_api_base="http://127.0.0.1:32168/v1",
)

response = llm.invoke("Hello!")
print(response.content)
```

---

## 🔄 Troubleshooting

### "connect ECONNREFUSED" Error

The DevEco service is not running. Start DevEco Studio and verify:

```bash
curl http://127.0.0.1:32167/health
```

### "Invalid API key" Error

You forgot to set `ADAPTER_API_KEY` or are sending the wrong key.

### "Model returned no text" Error

The upstream DevEco service may have failed. Check DevEco logs and try again.

### Timeouts

Increase `UPSTREAM_TIMEOUT_MS` if the model takes too long to respond:

```bash
UPSTREAM_TIMEOUT_MS=1200000  # 20 minutes
```

---

## 📝 Notes

- **Zero Dependencies**: The adapter uses only Node.js built-in modules. No `npm install` needed.
- **No Build Step**: Run `server.js` directly with `node`.
- **Configuration via Env**: All settings are controlled by environment variables. Use `.env` file or export variables.
- **Session Isolation**: Each conversation gets its own DevEco session. Sessions are cleaned up after idle timeout.
- **Agent Tasks**: When enabled, the adapter can handle tool-calling workloads where the model uses built-in tools (bash, file operations, etc.).
