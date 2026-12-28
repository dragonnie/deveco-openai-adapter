# DevEco OpenAI Adapter

<div align="center">

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Node.js](https://img.shields.io/badge/node-%3E%3D18.0.0-brightgreen.svg)
![Version](https://img.shields.io/badge/version-1.0.0-blue.svg)

OpenAI-Compatible API Adapter for DevEco AI Service

[English](./README.md) | [中文](./README_CN.md)

</div>

---

## 📖 Overview

**DevEco OpenAI Adapter** is a fully OpenAI-compatible API adapter that converts the DevEco AI service (running locally) into the standard OpenAI Chat Completions API format. It implements a complete OpenAI API compatibility layer with streaming responses, session management, tool calling, and reasoning content streaming.

### ✨ Key Features

- ✅ **OpenAI API Compatible** - Fully compliant with OpenAI Chat Completions API specification
- 🔄 **Streaming Responses** - Supports Server-Sent Events (SSE) streaming output
- 🎯 **Session Management** - Intelligent session reuse and cleanup mechanism
- 🛠️ **Tool Calling** - Supports function calling and Agent Tasks
- 🧠 **Reasoning Streaming** - Supports reasoning content (`reasoning_content`) streaming
- 🔐 **API Authentication** - Supports Bearer Token and API Key authentication
- 📊 **Health Check** - Built-in health check endpoint
- 📝 **Detailed Logging** - Complete runtime logging

---

## 🚀 Quick Start

### Prerequisites

- Node.js >= 18.0.0
- DevEco AI Service (running on port 32167 by default)

### Installation

```bash
# Clone the repository
git clone https://github.com/yourusername/deveco-openai-adapter.git
cd deveco-openai-adapter

# Install dependencies (if any)
npm install
```

### Configuration

1. Copy the example environment file:

```bash
cp .env.example .env
```

2. Edit `.env` and configure your settings:

```bash
# Edit .env file
nano .env
```

**Important**: Never commit your `.env` file to GitHub! The `.env` file is included in `.gitignore`.

### Running the Adapter

#### Option 1: Using the startup script (recommended)

```bash
# Run in foreground
./start.sh foreground

# Run as daemon
./start.sh start

# Check status
./start.sh status

# Stop
./start.sh stop
```

#### Option 2: Manual start

```bash
# Start in foreground
node server.js

# Start in background with nohup
nohup node server.js >> adapter.out 2>&1 &
```

### Using with OpenAI SDK

```javascript
const { OpenAI } = require('openai');

const client = new OpenAI({
  baseURL: 'http://127.0.0.1:32168/v1',
  apiKey: 'your-api-key',
});

async function main() {
  const completion = await client.chat.completions.create({
    model: 'DeepSeek-V4.1-Flash-1017',
    messages: [
      { role: 'user', content: 'Hello!' }
    ],
    stream: true,
  });

  for await (const chunk of completion) {
    const content = chunk.choices[0]?.delta?.content || '';
    process.stdout.write(content);
  }
}

main();
```

---

## 📡 API Endpoints

### Health Check

**Endpoint**: `GET /health`

**Response**:

```json
{
  "status": "ok",
  "upstream": "http://127.0.0.1:32167",
  "model": "DeepSeek-V4.1-Flash-1017",
  "sessions": 2,
  "auxSessions": 1,
  "agentTasks": true,
  "images": false
}
```

### Model List

**Endpoint**: `GET /v1/models`

**Response**:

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

### Chat Completions

**Endpoint**: `POST /v1/chat/completions`

**Request**:

```json
{
  "model": "DeepSeek-V4.1-Flash-1017",
  "messages": [
    {"role": "system", "content": "You are a helpful assistant."},
    {"role": "user", "content": "Hello!"}
  ],
  "stream": true,
  "reasoning_effort": "high"
}
```

**Streaming Response**:

```
data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}

data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"reasoning_content":"Let me think..."},"finish_reason":null}]}

data: [DONE]
```

---

## ⚙️ Configuration

### Environment Variables

See [`.env.example`](./.env.example) for a complete list of configuration options.

#### Key Configuration Options

| Variable | Default | Description |
|----------|---------|-------------|
| `ADAPTER_HOST` | `127.0.0.1` | Adapter listen address |
| `ADAPTER_PORT` | `32168` | Adapter listen port |
| `ADAPTER_API_KEY` | `""` | API authentication key (optional) |
| `DEVECO_BASE_URL` | `http://127.0.0.1:32167` | DevEco AI service URL |
| `DEVECO_SERVER_USER` | `deveco` | DevEco service username |
| `DEVECO_SERVER_PASSWORD` | `""` | DevEco service password |
| `DEVECO_MODEL_ID` | `DeepSeek-V4.1-Flash-1017` | Model ID |
| `KEEP_SESSIONS` | `false` | Whether to keep sessions (no auto-delete) |
| `AGENT_TASKS` | `true` | Whether to enable Agent Tasks |
| `STREAM_REASONING` | `true` | Whether to stream reasoning content |
| `MAX_SESSIONS` | `8` | Maximum number of sessions |

---

## 🏗️ Architecture

### System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         Client Application                       │
│  (OpenAI SDK, ChatGPT, LangChain, etc.)                          │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTP/HTTPS
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                    DevEco OpenAI Adapter                         │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │  HTTP Server (Port 32168)                                  │  │
│  │  - Request Validation                                       │  │
│  │  - Authentication (Bearer Token / API Key)                 │  │
│  │  - Rate Limiting (Retry with exponential backoff)           │  │
│  └──────────────────┬────────────────────────────────────────┘  │
│                     │                                            │
│         ┌───────────┴───────────┐                                │
│         ▼                       ▼                                │
│  ┌─────────────────┐   ┌───────────────────────────────────┐   │
│  │   Session Mgr   │   │   Event Stream Parser (SSE)       │   │
│  │  - Session Pool  │   │  - Event Handling                 │   │
│  │  - Reuse Logic  │   │  - Delta Parsing                  │   │
│  │  - Cleanup      │   │  - Reasoning Streaming            │   │
│  └────────┬────────┘   └───────────────────────────────────┘   │
│           │                                                      │
│           ▼                                                      │
│  ┌───────────────────────────────────────────────────────────┐  │
│  │   Upstream Connector (DevEco AI Service)                   │  │
│  │  - POST /session (Create Session)                          │  │
│  │  - POST /session/{id}/message (Send Message)              │  │
│  │  - GET /session/{id}/event (Event Stream)                 │  │
│  │  - DELETE /session/{id} (Delete Session)                  │  │
│  └───────────────────────────────────────────────────────────┘  │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTP/HTTPS
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                  DevEco AI Service (Upstream)                    │
│  - DeepSeek-V4.1-Flash-1017 Model                               │
│  - Session Management                                           │
│  - Tool Execution                                               │
│  - Reasoning Streaming                                          │
└─────────────────────────────────────────────────────────────────┘
```

### Core Components

1. **HTTP Server** - Handles all incoming HTTP requests
2. **Session Manager** - Manages active sessions and conversation context
3. **Event Stream Parser** - Parses Server-Sent Events (SSE)
4. **Upstream Connector** - Communicates with DevEco AI service
5. **Turn Tracker** - Tracks conversation turns and streaming content

---

## 📚 Documentation

- [Technical Architecture](./TECHNICAL_ARCHITECTURE.md) - Detailed technical documentation
- [API Reference](./docs/API.md) - Complete API reference (coming soon)
- [Deployment Guide](./docs/DEPLOYMENT.md) - Deployment guides and best practices

---

## 🔒 Security

### Security Best Practices

1. **API Key Authentication**: Set a strong `ADAPTER_API_KEY` in production
2. **Network Isolation**: Only listen on localhost: `ADAPTER_HOST=127.0.0.1`
3. **Password Protection**: Set a strong `DEVECO_SERVER_PASSWORD`
4. **HTTPS Support**: Use Nginx reverse proxy with SSL/TLS certificates

### .env File Security

The `.env` file is automatically included in `.gitignore`. Never commit your `.env` file to GitHub!

```bash
# .gitignore
.env
*.log
*.out
```

---

## 📊 Logging

### Log Files

- **Main Log**: `adapter.log`
- **Output Log**: `adapter.out` (stdout/stderr redirected)

### Log Format

```
2026-12-28T02:47:01.414Z chat agent=1 stream=1 msgs=93 turns=73 tools=25 sysChars=31885 workspace=/path/to/drandroid reasoning=-
2026-12-28T02:47:01.420Z upstream session created ses_d458773f4ffegbOvRfSFGBAd8k
2026-12-28T02:47:01.428Z chat ok stream=1 chars=871 reused=0 ms=237559
```

### Log Fields

| Field | Description |
|-------|-------------|
| `chat` | Operation type |
| `agent` | Whether Agent Tasks mode (1=yes, 0=no) |
| `stream` | Whether streaming output (1=yes, 0=no) |
| `msgs` | Number of messages |
| `turns` | Number of conversation turns |
| `tools` | Number of tools |
| `sysChars` | System prompt character count |
| `workspace` | Working directory |
| `reasoning` | Reasoning content streaming (high/medium/low/none) |
| `reused` | Whether session was reused (1=yes, 0=no) |
| `chars` | Response character count |
| `ms` | Response time (milliseconds) |

---

## 🧪 Testing

### Manual Testing

```bash
# Health check
curl http://127.0.0.1:32168/health

# List models
curl http://127.0.0.1:32168/v1/models

# Chat completion (non-streaming)
curl -X POST http://127.0.0.1:32168/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-api-key" \
  -d '{
    "model": "DeepSeek-V4.1-Flash-1017",
    "messages": [
      {"role": "user", "content": "Hello!"}
    ],
    "stream": false
  }'
```

### Using OpenAI SDK

See [Quick Start](#using-with-openai-sdk) section for examples.

---

## 🐳 Docker Deployment

### Dockerfile

```dockerfile
FROM node:18-alpine

WORKDIR /app

COPY server.js .

EXPOSE 32168

CMD ["node", "server.js"]
```

### Build and Run

```bash
# Build image
docker build -t deveco-adapter .

# Run container
docker run -d \
  -p 32168:32168 \
  -e DEVECO_BASE_URL=http://host.docker.internal:32167 \
  --name deveco-adapter \
  deveco-adapter
```

---

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](./LICENSE) file for details.

---

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/AmazingFeature`)
3. Commit your changes (`git commit -m 'Add some AmazingFeature'`)
4. Push to the branch (`git push origin feature/AmazingFeature`)
5. Open a Pull Request

---

## 📞 Support

For support, please open an issue on GitHub.

---

## 🙏 Acknowledgments

- [OpenAI](https://openai.com/) - For the API specification
- [DevEco AI Service](https://developers.deveco.com/) - For the upstream service
- [Node.js](https://nodejs.org/) - For the runtime

---

<div align="center">

**Made with ❤️ by dragonnie**

</div>
