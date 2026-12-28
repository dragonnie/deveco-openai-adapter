# DevEco OpenAI Adapter - Technical Architecture

## 📋 项目概述

**DevEco OpenAI Adapter** 是一个 OpenAI 兼容的 API 适配器，用于将 DevEco AI 服务（本地运行）转换为标准的 OpenAI Chat Completions API 格式。它实现了完整的 OpenAI API 兼容层，支持流式响应、会话管理、工具调用和推理内容流式传输。

### 核心特性

- ✅ **OpenAI API 兼容** - 完全兼容 OpenAI Chat Completions API 规范
- 🔄 **流式响应** - 支持 Server-Sent Events (SSE) 流式输出
- 🎯 **会话管理** - 智能会话复用和清理机制
- 🛠️ **工具调用** - 支持函数调用和 Agent Tasks
- 🧠 **推理流式** - 支持推理内容（reasoning_content）流式传输
- 🔐 **API 认证** - 支持 Bearer Token 和 API Key 认证
- 📊 **健康检查** - 内置健康检查端点
- 📝 **详细日志** - 完整的运行时日志记录

---

## 🏗️ 技术架构

### 系统架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                         Client Application                       │
│  (OpenAI SDK, ChatGPT, LangChain, etc.)                          │
└────────────────────────────┬────────────────────────────────────┘
                             │ HTTP/HTTPS
                             │ POST /v1/chat/completions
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

### 技术栈

| 组件 | 技术 | 说明 |
|------|------|------|
| **运行时** | Node.js | 原生 Node.js，无依赖 |
| **HTTP 服务器** | Node.js `http` 模块 | 内置 HTTP 服务器 |
| **流处理** | Node.js Streams | Server-Sent Events (SSE) |
| **日志** | 文件流 + 控制台 | 可配置的日志输出 |
| **会话管理** | Map 数据结构 | 内存中会话池 |
| **加密** | Node.js `crypto` | SHA1 哈希、Base64 编码 |

---

## 📦 核心组件

### 1. HTTP Server

**位置**: `server.js` - `http.createServer()`

**功能**:
- 监听指定端口（默认 32168）
- 处理 CORS 预检请求
- 路由处理：
  - `GET /health` - 健康检查
  - `GET /v1/models` - 模型列表
  - `POST /v1/chat/completions` - 对话补全
  - `POST /chat/completions` - 对话补全（兼容模式）
- 请求验证和错误处理
- 优雅关闭支持

**关键代码**:
```javascript
server.listen(PORT, HOST, () => {
  log('listening on http://' + HOST + ':' + PORT);
});
```

---

### 2. Session Manager

**位置**: `server.js` - `sessions` Map

**功能**:
- 管理活跃会话（Agent Tasks 模式）
- 会话复用逻辑
- 会话清理和超时管理
- 并发控制（Session Gate）

**会话键生成**:
```javascript
function conversationKey(turns, workspace) {
  const firstUser = turns.find((t) => t.role === 'user');
  const anchor = firstUser ? firstUser.text.slice(0, 6000) : '';
  return crypto
    .createHash('sha1')
    .update(workspace || '')
    .update('\u0000')
    .update(anchor)
    .digest('hex');
}
```

**会话条目结构**:
```javascript
{
  key: string,           // 会话键
  id: string,            // 上游会话 ID
  turns: array,          // 对话轮次
  workspace: string,     // 工作目录
  lastUsed: number,      // 最后使用时间戳
  active: number,        // 活跃计数器
  lock: Promise,         // 并发锁
}
```

**清理策略**:
- 会话空闲超过 30 分钟（SESSION_IDLE_MS）自动清理
- 最多保留 8 个会话（MAX_SESSIONS）
- 保留活跃会话和当前会话

---

### 3. Auxiliary Session Manager

**位置**: `server.js` - `auxSessions` Map

**功能**:
- 管理辅助会话（非 Agent Tasks 模式）
- 基于系统提示词的会话缓存
- TTL 机制（15 分钟）
- 使用次数限制（最多 20 次）

**辅助会话键生成**:
```javascript
function auxSessionKey(system) {
  return crypto
    .createHash('sha1')
    .update(system || '')
    .digest('hex')
    .slice(0, 12);
}
```

---

### 4. Upstream Connector

**位置**: `server.js` - `upstream()` 函数

**功能**:
- 与 DevEco AI 服务通信
- 支持超时控制
- 自动重试（429/503 错误）
- 错误解析和转换

**关键配置**:
```javascript
const UPSTREAM = process.env.DEVECO_BASE_URL || 'http://127.0.0.1:32167';
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 600000);
const RATE_LIMIT_RETRIES = Number(process.env.RATE_LIMIT_RETRIES || 4);
```

**API 端点**:
- `POST /session` - 创建会话
- `POST /session/{id}/message` - 发送消息
- `POST /session/{id}/prompt_async` - 异步提示接受
- `GET /session/{id}/event` - 事件流
- `DELETE /session/{id}` - 删除会话
- `GET /experimental/tool/ids` - 获取工具 ID 列表

---

### 5. Event Stream Parser

**位置**: `server.js` - `createSseParser()`

**功能**:
- 解析 Server-Sent Events (SSE) 数据
- 事件类型处理：
  - `session.idle` - 会话空闲
  - `session.error` - 会话错误
  - `message.updated` - 消息更新
  - `message.part.updated` - 部分更新
  - `message.part.delta` - 内容增量

**事件处理**:
```javascript
function createSseParser(onEvent) {
  let buffer = '';
  return function push(chunk) {
    buffer += String(chunk).replace(/\r\n/g, '\n');
    let index;
    while ((index = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const dataLines = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
      }
      if (!dataLines.length) continue;
      const raw = dataLines.join('\n').trim();
      if (!raw) continue;
      let event = null;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (event) onEvent(event);
    }
  };
}
```

---

### 6. Turn Tracker

**位置**: `server.js` - `createTurnTracker()`

**功能**:
- 跟踪对话轮次
- 处理增量内容（delta）
- 支持推理内容（reasoning）
- 会话状态同步

**关键方法**:
- `handle(event)` - 处理 SSE 事件
- `reconcile(messageID, finalText)` - 最终内容合并
- `waitIdle()` - 等待会话空闲
- `isIdle()` - 检查是否空闲
- `streamClosed()` - 关闭流
- `isClosed()` - 检查是否关闭

---

### 7. SSE Sink

**位置**: `server.js` - `createSseSink()`

**功能**:
- 生成 SSE 格式的响应
- 流式输出文本和推理内容
- 自动发送 keep-alive 心跳
- 完成时发送 `[DONE]` 标记

**SSE 格式**:
```
data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello"},"finish_reason":null}]}

: keep-alive

data: [DONE]
```

---

### 8. Log System

**位置**: `server.js` - `log()` 函数

**功能**:
- 双重输出（控制台 + 文件）
- 可配置的日志文件路径
- 自动轮转（最大 8MB）
- 详细的请求日志

**日志格式**:
```
2026-12-28T02:47:01.414Z chat agent=1 stream=1 msgs=93 turns=73 tools=25 sysChars=31885 workspace=/path/to/workspace reasoning=-
```

---

## 📡 API 接口

### 1. Health Check

**端点**: `GET /health` 或 `GET /v1/health`

**响应**:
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

---

### 2. Model List

**端点**: `GET /v1/models` 或 `GET /models`

**响应**:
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

---

### 3. Chat Completions

**端点**: `POST /v1/chat/completions` 或 `POST /chat/completions`

**认证**:
- Header: `Authorization: Bearer <API_KEY>`
- Header: `x-api-key: <API_KEY>`

**请求示例**:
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

**流式响应示例**:
```
data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"role":"assistant","content":"Hi"},"finish_reason":null}]}

data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"reasoning_content":"Let me think..."},"finish_reason":null}]}

data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{"content":" there!"},"finish_reason":null}]}

data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"id":"chatcmpl-xxx","object":"chat.completion.chunk","created":1701234567,"model":"DeepSeek-V4.1-Flash-1017","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}

data: [DONE]
```

**非流式响应示例**:
```json
{
  "id": "chatcmpl-xxx",
  "object": "chat.completion",
  "created": 1701234567,
  "model": "DeepSeek-V4.1-Flash-1017",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Hi there!"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 10,
    "completion_tokens": 5,
    "total_tokens": 15
  }
}
```

---

## ⚙️ 配置说明

### 环境变量

| 变量名 | 默认值 | 说明 |
|--------|--------|------|
| `ADAPTER_HOST` | `127.0.0.1` | 适配器监听地址 |
| `ADAPTER_PORT` | `32168` | 适配器监听端口 |
| `ADAPTER_API_KEY` | `""` | API 认证密钥（可选） |
| `DEVECO_BASE_URL` | `http://127.0.0.1:32167` | DevEco AI 服务地址 |
| `DEVECO_SERVER_USER` | `deveco` | DevEco 服务用户名 |
| `DEVECO_SERVER_PASSWORD` | `""` | DevEco 服务密码 |
| `DEVECO_PROVIDER_ID` | `deveco` | AI 提供商 ID |
| `DEVECO_MODEL_ID` | `DeepSeek-V4.1-Flash-1017` | 模型 ID |
| `KEEP_SESSIONS` | `false` | 是否保留会话（不自动删除） |
| `AGENT_TASKS` | `true` | 是否启用 Agent Tasks |
| `DEFAULT_WORKDIR` | `""` | 默认工作目录 |
| `ALLOW_IMAGES` | `false` | 是否允许图像输入 |
| `UPSTREAM_TIMEOUT_MS` | `600000` | 上游请求超时（毫秒） |
| `PROMPT_ACCEPT_TIMEOUT_MS` | `60000` | 提示接受超时（毫秒） |
| `EVENT_CONNECT_TIMEOUT_MS` | `8000` | 事件连接超时（毫秒） |
| `STREAM_REASONING` | `true` | 是否流式输出推理内容 |
| `STREAM_KEEPALIVE_MS` | `15000` | Keep-alive 心跳间隔（毫秒） |
| `STREAM_HEADER_DELAY_MS` | `5000` | SSE 头部延迟（毫秒） |
| `MAX_SESSIONS` | `8` | 最大会话数 |
| `SESSION_IDLE_MS` | `1800000` | 会话空闲超时（30 分钟） |
| `SESSION_CREATE_GAP_MS` | `900` | 会话创建间隔（毫秒） |
| `RATE_LIMIT_RETRIES` | `4` | 限流重试次数 |
| `MIN_AGENT_SYSTEM_CHARS` | `2000` | Agent Tasks 最小系统提示词字符数 |
| `ADAPTER_LOG_FILE` | `adapter.log` | 日志文件路径 |
| `ADAPTER_LOG_MAX_BYTES` | `8388608` | 日志文件最大大小（8MB） |

---

## 🚀 使用方法

### 启动适配器

#### 方式 1: 使用启动脚本（推荐）

```bash
# 前台运行
./start.sh foreground

# 后台守护进程
./start.sh start

# 停止
./start.sh stop

# 重启
./start.sh restart

# 查看状态
./start.sh status
```

#### 方式 2: 手动启动

```bash
# 前台运行
node server.js

# 后台运行
nohup node server.js >> adapter.out 2>&1 &

# 指定配置运行
DEVECO_BASE_URL=http://127.0.0.1:32167 \
ADAPTER_PORT=32168 \
ADAPTER_API_KEY=your-api-key \
node server.js
```

---

### 调用 API

#### 使用 cURL

```bash
# 健康检查
curl http://127.0.0.1:32168/health

# 非流式对话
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

# 流式对话
curl -X POST http://127.0.0.1:32168/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer your-api-key" \
  -d '{
    "model": "DeepSeek-V4.1-Flash-1017",
    "messages": [
      {"role": "user", "content": "Hello!"}
    ],
    "stream": true
  }'
```

#### 使用 OpenAI SDK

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

## 📝 日志分析

### 日志文件

- **主日志**: `adapter.log`
- **输出日志**: `adapter.out`（stdout/stderr 重定向）

### 日志示例

```
2026-12-28T02:47:01.414Z chat agent=1 stream=1 msgs=93 turns=73 tools=25 sysChars=31885 workspace=/path/to/workspace reasoning=-
2026-12-28T02:47:01.420Z upstream session created ses_xxxxxxxxxxxxxxxxxxxxxxxxxx workspace=/path/to/workspace key=xxxxxxxx
2026-12-28T02:47:01.424Z event stream unavailable: trackActivity is not defined
2026-12-28T02:47:01.428Z chat ok stream=1 chars=871 reused=0 workspace=/path/to/workspace ms=237559
```

### 日志字段说明

| 字段 | 说明 |
|------|------|
| `chat` | 操作类型 |
| `agent` | 是否为 Agent Tasks 模式（1=是，0=否） |
| `stream` | 是否流式输出（1=是，0=否） |
| `msgs` | 消息数量 |
| `turns` | 对话轮次 |
| `tools` | 工具数量 |
| `sysChars` | 系统提示词字符数 |
| `workspace` | 工作目录 |
| `reasoning` | 推理内容流式输出（high/medium/low/none） |
| `reused` | 是否复用会话（1=是，0=否） |
| `chars` | 响应字符数 |
| `ms` | 响应时间（毫秒） |

---

## 🔧 部署说明

### 生产环境部署

#### 1. 使用 PM2 管理进程

```bash
# 安装 PM2
npm install -g pm2

# 启动适配器
pm2 start server.js --name deveco-adapter

# 设置开机自启
pm2 startup
pm2 save

# 查看状态
pm2 status

# 查看日志
pm2 logs deveco-adapter

# 重启
pm2 restart deveco-adapter

# 停止
pm2 stop deveco-adapter
```

#### 2. 使用 Docker

```dockerfile
FROM node:18-alpine

WORKDIR /app

COPY server.js .

EXPOSE 32168

CMD ["node", "server.js"]
```

```bash
# 构建镜像
docker build -t deveco-adapter .

# 运行容器
docker run -d \
  -p 32168:32168 \
  -e DEVECO_BASE_URL=http://host.docker.internal:32167 \
  --name deveco-adapter \
  deveco-adapter
```

#### 3. 使用 systemd

```ini
# /etc/systemd/system/deveco-adapter.service
[Unit]
Description=DevEco OpenAI Adapter
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=/path/to/deveco-openai-adapter
ExecStart=/usr/bin/node /path/to/deveco-openai-adapter/server.js
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
# 启用服务
systemctl daemon-reload
systemctl enable deveco-adapter
systemctl start deveco-adapter

# 查看状态
systemctl status deveco-adapter
```

---

## 🐛 故障排查

### 常见问题

#### 1. 连接不上上游服务

**错误**: `upstream_error: connect ECONNREFUSED`

**解决方案**:
```bash
# 检查 DevEco 服务是否运行
lsof -iTCP:32167 -sTCP:LISTEN

# 检查环境变量
echo $DEVECO_BASE_URL

# 测试连接
curl http://127.0.0.1:32167/health
```

#### 2. 限流错误

**错误**: `upstream_error: rate limited`

**解决方案**:
- 增加重试次数：`RATE_LIMIT_RETRIES=8`
- 增加会话创建间隔：`SESSION_CREATE_GAP_MS=1500`
- 检查上游服务配置

#### 3. 会话超时

**错误**: `upstream_error: Timed out waiting for model response`

**解决方案**:
```bash
# 增加超时时间
UPSTREAM_TIMEOUT_MS=1200000  # 20 分钟
```

#### 4. 日志文件过大

**解决方案**:
```bash
# 设置日志轮转
ADAPTER_LOG_MAX_BYTES=4194304  # 4MB
```

---

## 📊 性能优化

### 1. 会话复用

- 启用 Agent Tasks 模式：`AGENT_TASKS=true`
- 设置合适的工作目录：`DEFAULT_WORKDIR=/path/to/workspace`

### 2. 流式输出

- 使用流式响应减少延迟：`stream=true`
- 启用推理流式输出：`STREAM_REASONING=true`

### 3. 并发控制

```bash
# 限制最大会话数
MAX_SESSIONS=4

# 设置会话空闲超时
SESSION_IDLE_MS=900000  # 15 分钟
```

### 4. 日志优化

```bash
# 禁用日志文件，只输出到控制台
ADAPTER_LOG_FILE=0
```

---

## 🔐 安全建议

1. **API 密钥认证**:
   ```bash
   ADAPTER_API_KEY=your-strong-api-key
   ```

2. **网络隔离**:
   - 只监听本地：`ADAPTER_HOST=127.0.0.1`
   - 使用防火墙限制访问

3. **密码保护**:
   - 设置强密码：`DEVECO_SERVER_PASSWORD=your-strong-password`
   - 使用环境变量或密钥管理工具

4. **HTTPS 支持**:
   - 使用 Nginx 反向代理
   - 配置 SSL/TLS 证书

---

## 📚 参考资料

- [OpenAI API 文档](https://platform.openai.com/docs/api-reference/chat)
- [Node.js HTTP Server](https://nodejs.org/api/http.html)
- [Server-Sent Events](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events)
- [DevEco AI Service 文档](https://developers.deveco.com/)

---

## 📄 许可证

本项目遵循 MIT 许可证。

---

**文档版本**: 1.0
**最后更新**: 2026-12-28
**维护者**: dragonnie
