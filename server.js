#!/usr/bin/env node
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const UPSTREAM = process.env.DEVECO_BASE_URL || 'http://127.0.0.1:32167';
const SERVER_USER = process.env.DEVECO_SERVER_USER || 'deveco';
const SERVER_PASSWORD = process.env.DEVECO_SERVER_PASSWORD || '';
const PROVIDER_ID = process.env.DEVECO_PROVIDER_ID || 'deveco';
const MODEL_ID = process.env.DEVECO_MODEL_ID || 'DeepSeek-V4.1-Flash-1017';
const HOST = process.env.ADAPTER_HOST || '127.0.0.1';
const PORT = Number(process.env.ADAPTER_PORT || 32168);
const ADAPTER_API_KEY = process.env.ADAPTER_API_KEY || '';
const KEEP_SESSIONS = process.env.KEEP_SESSIONS === '1';
const AGENT_TASKS = process.env.AGENT_TOOLS !== '0';
const DEFAULT_WORKDIR = process.env.WORKDIR || '';
const ALLOW_IMAGES = process.env.ALLOW_IMAGES === '1';
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS || 600000);
const PROMPT_ACCEPT_TIMEOUT_MS = Number(process.env.PROMPT_ACCEPT_TIMEOUT_MS || 60000);
const EVENT_CONNECT_TIMEOUT_MS = Number(process.env.EVENT_CONNECT_TIMEOUT_MS || 8000);
const STREAM_REASONING = process.env.STREAM_REASONING !== '0';
const STREAM_KEEPALIVE_MS = Number(process.env.STREAM_KEEPALIVE_MS || 15000);
const STREAM_HEADER_DELAY_MS = Number(process.env.STREAM_HEADER_DELAY_MS || 5000);
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 8);
const SESSION_IDLE_MS = Number(process.env.SESSION_IDLE_MS || 30 * 60 * 1000);
const SESSION_CREATE_GAP_MS = Number(process.env.SESSION_CREATE_GAP_MS || 900);
const RATE_LIMIT_RETRIES = Number(process.env.RATE_LIMIT_RETRIES || 4);
const MIN_AGENT_SYSTEM_CHARS = Number(process.env.MIN_AGENT_SYSTEM_CHARS || 2000);
const LOG_FILE = process.env.ADAPTER_LOG_FILE === '0'
  ? ''
  : process.env.ADAPTER_LOG_FILE || path.join(__dirname, 'adapter.log');
const MAX_LOG_BYTES = Number(process.env.ADAPTER_LOG_MAX_BYTES || 8 * 1024 * 1024);

const AGENT_SYSTEM_HINT =
  'You are the coding agent behind an OpenAI-compatible client. You own the workspace and must do the work yourself with your own built-in tools (bash, read, edit, write, glob, grep, task, ...). Never answer with OpenAI tool_calls JSON, never ask the client to run a tool, and never describe tool calls you did not execute. Perform every file change, command and verification directly, then reply with a concise summary of what you actually did and the result.';

const UPSTREAM_AUTH =
  'Basic ' + Buffer.from(SERVER_USER + ':' + SERVER_PASSWORD).toString('base64');

let logStream = null;

function openLogStream() {
  if (!LOG_FILE) return;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) {
      try {
        fs.renameSync(LOG_FILE, LOG_FILE + '.1');
      } catch {
        /* rename best effort */
      }
    }
    logStream = fs.createWriteStream(LOG_FILE, { flags: 'a' });
    logStream.on('error', () => {
      logStream = null;
    });
  } catch {
    logStream = null;
  }
}

function log(...args) {
  const line = new Date().toISOString() + ' ' + args.map(stringifyArg).join(' ');
  console.log(line);
  if (logStream) {
    try {
      logStream.write(line + '\n');
    } catch {
      /* ignore */
    }
  }
}

function stringifyArg(value) {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function describeError(error) {
  if (!error) return 'Unknown error';
  let message = error.message || String(error);
  const cause = error.cause;
  if (cause && (cause.code || cause.message)) {
    message += ' (' + [cause.code, cause.message].filter(Boolean).join(': ') + ')';
  }
  return message;
}

function httpError(status, message, code) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function isClientAbort(error) {
  return Boolean(error && error.code === 'CLIENT_ABORT');
}

async function upstream(requestPath, options) {
  const opts = options || {};
  const res = await fetch(UPSTREAM + requestPath, {
    method: opts.method || 'GET',
    headers: Object.assign(
      {
        authorization: UPSTREAM_AUTH,
        'content-type': 'application/json',
      },
      opts.headers || {}
    ),
    body: opts.body,
    signal: opts.signal || AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  const text = await res.text();
  let body = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body };
}

let toolIdsPromise = null;
function getToolIds() {
  if (!toolIdsPromise) {
    toolIdsPromise = upstream('/experimental/tool/ids')
      .then((r) => (Array.isArray(r.body) ? r.body : []))
      .catch(() => []);
  }
  return toolIdsPromise;
}

async function buildToolMap(enabled) {
  const ids = await getToolIds();
  const map = {};
  for (const id of ids) map[id] = Boolean(enabled);
  return map;
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (!item) return '';
        if (typeof item === 'string') return item;
        if (item.type === 'text' && typeof item.text === 'string') return item.text;
        return '';
      })
      .join('');
  }
  return '';
}

function contentHasImage(content) {
  if (!Array.isArray(content)) return false;
  return content.some(
    (item) =>
      item &&
      (item.type === 'image_url' ||
        item.type === 'input_image' ||
        item.type === 'image' ||
        item.type === 'image_base64')
  );
}

function trimCandidatePath(value) {
  return String(value || '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[.,;:]+$/, '');
}

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function extractWorkspace(messages) {
  const texts = [];
  for (const m of messages) {
    const text = contentToText(m && m.content);
    if (text) texts.push(text);
  }

  for (const text of texts) {
    if (text.indexOf('<user_info>') === -1) continue;
    const match = text.match(/Workspace Folder:\s*([^\r\n<]+)/);
    if (match) {
      const resolved = trimCandidatePath(match[1]);
      if (isDirectory(resolved)) return resolved;
    }
  }

  for (const text of texts) {
    const block = text.match(/<project_layout>([\s\S]*?)<\/project_layout>/);
    if (!block) continue;
    const primary = block[1].match(/Primary workspace directory:\s*([^\s<"'`]+)/);
    if (primary) {
      const resolved = trimCandidatePath(primary[1]);
      if (isDirectory(resolved)) return resolved;
    }
    const tokens = block[1].match(/\/(?:[^\s<>"'`]+)/g) || [];
    for (const token of tokens) {
      const resolved = trimCandidatePath(token);
      if (isDirectory(resolved)) return resolved;
    }
  }

  return null;
}

function hasWorkspaceContext(messages) {
  for (const m of messages) {
    const text = contentToText(m && m.content);
    if (!text) continue;
    if (text.indexOf('<user_info>') !== -1) return true;
    if (text.indexOf('<project_layout>') !== -1) return true;
    if (/Workspace Folder:\s*\//.test(text)) return true;
  }
  return false;
}

function withDirectory(directory, query) {
  if (!directory) return query ? '?' + query : '';
  return '?directory=' + encodeURIComponent(directory) + (query ? '&' + query : '');
}

function buildPrompt(messages) {
  const systems = [];
  const turns = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    const text = contentToText(m.content);
    if (!text) continue;
    if (m.role === 'system' || m.role === 'developer') {
      systems.push(text);
    } else {
      const label = m.role === 'assistant' ? 'Assistant' : 'User';
      turns.push(label + ': ' + text);
    }
  }
  return { system: systems.join('\n\n'), prompt: turns.join('\n\n') };
}

function normalizeTurns(messages) {
  const turns = [];
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'system' || m.role === 'developer') continue;
    const text = contentToText(m.content);
    if (!text) continue;
    turns.push({ role: m.role === 'assistant' ? 'assistant' : 'user', text });
  }
  return turns;
}

function turnsToPrompt(turns) {
  return turns
    .map((t) => (t.role === 'assistant' ? 'Assistant: ' : 'User: ') + t.text)
    .join('\n\n');
}

function prefixMatches(prev, curr) {
  if (!prev || prev.length === 0 || prev.length > curr.length) return false;
  for (let i = 0; i < prev.length; i++) {
    if (prev[i].role !== curr[i].role || prev[i].text !== curr[i].text) return false;
  }
  return true;
}

function pendingTurns(known, turns) {
  const pending = turns.slice(known.length);
  let start = 0;
  while (start < pending.length && pending[start].role === 'assistant') start++;
  if (start < pending.length) return pending.slice(start);
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === 'user') return [turns[i]];
  }
  return [turns[turns.length - 1]];
}

function extractAssistantText(messageBody) {
  if (!messageBody || !Array.isArray(messageBody.parts)) return '';
  return messageBody.parts
    .filter((p) => p && p.type === 'text' && !p.ignored && !p.synthetic)
    .map((p) => (typeof p.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

function extractSessionError(error) {
  if (!error) return 'Upstream session error';
  if (typeof error === 'string') return error;
  if (error.data && typeof error.data.message === 'string') return error.data.message;
  if (typeof error.message === 'string') return error.message;
  if (typeof error.name === 'string') return error.name;
  return 'Upstream session error';
}

async function fetchFinalAssistant(sessionID, directory) {
  const res = await upstream(
    '/session/' + sessionID + '/message' + withDirectory(directory, 'limit=10')
  );
  if (res.status !== 200 || !Array.isArray(res.body)) return null;
  for (let i = res.body.length - 1; i >= 0; i--) {
    const message = res.body[i];
    const info = message && message.info;
    if (!info || info.role !== 'assistant' || info.summary) continue;
    return {
      id: info.id,
      text: extractAssistantText(message),
      error: info.error || null,
    };
  }
  return null;
}

function upstreamError(status, body) {
  const info = body && body.info && body.info.error;
  let message = 'DevEco upstream error (HTTP ' + status + ')';
  if (info && info.data && info.data.message) message = info.data.message;
  else if (info && info.name) message = info.name;
  else if (body && typeof body.message === 'string') message = body.message;
  else if (body && body.name) message = body.name;
  message = String(message).replace(/^"+|"+$/g, '');
  return httpError(status, message, 'upstream_error');
}

function isRateLimited(status, message) {
  if (status === 429 || status === 503) return true;
  return /rate|too many|busy|retry later|overloaded|temporar|throttl/i.test(String(message || ''));
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    if (typeof timer.unref === 'function') timer.unref();
  });
}

let sessionGate = Promise.resolve();
let lastSessionCreateAt = 0;

function withSessionGate(task) {
  const run = sessionGate.then(async () => {
    const gap = lastSessionCreateAt + SESSION_CREATE_GAP_MS - Date.now();
    if (gap > 0) await sleep(gap);
    lastSessionCreateAt = Date.now();
    return task();
  });
  sessionGate = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function createSession(directory) {
  let attempt = 0;
  for (;;) {
    const res = await withSessionGate(() =>
      upstream('/session' + withDirectory(directory), {
        method: 'POST',
        body: JSON.stringify({
          title: 'WorkBuddy',
          model: { id: MODEL_ID, providerID: PROVIDER_ID },
        }),
      })
    );
    if (res.status === 200 && res.body && res.body.id) return res.body.id;
    const error = upstreamError(res.status, res.body);
    error.origin = 'createSession';
    if (!isRateLimited(res.status, error.message) || attempt >= 2) throw error;
    attempt += 1;
    const delay = 1500 * attempt;
    log('session create rate limited, retrying in ' + delay + 'ms');
    await sleep(delay);
  }
}

function deleteSession(sessionID, directory) {
  if (!sessionID) return;
  upstream('/session/' + sessionID + withDirectory(directory), {
    method: 'DELETE',
  }).catch(() => {});
}

function abortUpstreamSession(sessionID, directory) {
  if (!sessionID) return;
  upstream('/session/' + sessionID + '/abort' + withDirectory(directory), {
    method: 'POST',
  }).catch(() => {});
}

async function sendTurn(sessionID, system, turns, directory, options) {
  const opts = options || {};
  const body = {
    model: { providerID: PROVIDER_ID, modelID: MODEL_ID },
    tools: await buildToolMap(opts.tools === true),
    parts: [{ type: 'text', text: turnsToPrompt(turns) }],
  };
  if (system && system.trim()) body.system = system;
  let attempt = 0;
  for (;;) {
    const res = await upstream('/session/' + sessionID + '/message' + withDirectory(directory), {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.status === 200) {
      const text = extractAssistantText(res.body);
      if (text) return text;
      const sessionError = res.body && res.body.info && res.body.info.error;
      if (sessionError) throw httpError(502, extractSessionError(sessionError), 'upstream_error');
      throw httpError(502, 'Model returned no text', 'empty_response');
    }
    const error = upstreamError(res.status, res.body);
    error.origin = 'sendTurn';
    if (!isRateLimited(res.status, error.message) || attempt >= 2) throw error;
    attempt += 1;
    const delay = 1000 * attempt;
    log('prompt rate limited, retrying in ' + delay + 'ms');
    await sleep(delay);
  }
}

function abortError() {
  return httpError(499, 'Client disconnected', 'CLIENT_ABORT');
}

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

function createTurnTracker(sessionID, sink, onActivity) {
  const roles = new Map();
  const skipped = new Set();
  const assistantMessages = new Set();
  const parts = new Map();
  const textByMessage = new Map();
  let totalText = '';
  let idle = false;
  let started = false;
  let closed = false;
  let errorMessage = null;
  let wake = null;
  const completion = new Promise((resolve) => {
    wake = resolve;
  });

  function createPart(id, messageID) {
    return {
      id,
      messageID,
      type: null,
      text: '',
      emitted: 0,
      ignored: false,
      synthetic: false,
      pending: [],
    };
  }

  function canEmit(part) {
    if (!part) return false;
    if (part.type !== 'text' && part.type !== 'reasoning') return false;
    if (part.ignored || part.synthetic) return false;
    if (skipped.has(part.messageID)) return false;
    return roles.get(part.messageID) === 'assistant';
  }

  function emit(part, text) {
    if (!text) return;
    if (part.type === 'reasoning') {
      sink.reasoning(text);
      return;
    }
    sink.delta(text);
    totalText += text;
    textByMessage.set(part.messageID, (textByMessage.get(part.messageID) || '') + text);
  }

  function applyDelta(part, delta) {
    if (typeof delta !== 'string' || !delta) return;
    const role = roles.get(part.messageID);
    if (role !== undefined && role !== 'assistant') return;
    if (!part.type || role === undefined) {
      part.pending.push(delta);
      if (part.pending.length > 5000) part.pending.shift();
      return;
    }
    if (!canEmit(part)) return;
    if (part.text.length > part.emitted) {
      const next = part.text.slice(part.emitted, part.emitted + delta.length);
      if (next === delta) {
        part.emitted += delta.length;
        emit(part, delta);
        return;
      }
    }
    part.text += delta;
    part.emitted = part.text.length;
    emit(part, delta);
  }

  function applyFull(part, full) {
    if (typeof full !== 'string' || !part.type || !canEmit(part)) return;
    if (full.length <= part.emitted) return;
    const emittedText = part.text.slice(0, part.emitted);
    if (!full.startsWith(emittedText)) {
      if (full.length >= part.emitted) {
        part.text = full;
        part.emitted = Math.min(part.emitted, full.length);
      }
      return;
    }
    const suffix = full.slice(part.emitted);
    part.text = full;
    part.emitted = full.length;
    emit(part, suffix);
  }

  function flush(part) {
    if (!part || !part.pending.length || !part.type) return;
    if (roles.get(part.messageID) === undefined) return;
    const pending = part.pending;
    part.pending = [];
    for (const delta of pending) applyDelta(part, delta);
  }

  function flushForMessage(messageID) {
    for (const part of parts.values()) {
      if (part.messageID !== messageID) continue;
      flush(part);
    }
  }

  function handle(event) {
    if (!event || typeof event !== 'object') return;
    const props = event.properties;
    if (!props || props.sessionID !== sessionID) return;
    if (onActivity) onActivity();

    if (event.type === 'session.idle') {
      if (!started) return;
      idle = true;
      if (wake) wake();
      return;
    }

    if (event.type === 'session.error') {
      if (!errorMessage) errorMessage = extractSessionError(props.error);
      return;
    }

    if (event.type === 'message.updated') {
      const info = props.info;
      if (!info || typeof info.id !== 'string') return;
      roles.set(info.id, info.role);
      if (info.role === 'user') started = true;
      if (info.role === 'assistant' && !info.summary) assistantMessages.add(info.id);
      if (info.summary) skipped.add(info.id);
      if (info.role === 'assistant' || info.role === 'user') flushForMessage(info.id);
      return;
    }

    if (event.type === 'message.part.updated') {
      const incoming = props.part;
      if (!incoming || typeof incoming.id !== 'string') return;
      let part = parts.get(incoming.id);
      if (!part) {
        part = createPart(incoming.id, incoming.messageID);
        parts.set(incoming.id, part);
      }
      if (incoming.messageID) part.messageID = incoming.messageID;
      part.type = incoming.type;
      part.ignored = Boolean(incoming.ignored);
      part.synthetic = Boolean(incoming.synthetic);
      if (part.type === 'text' || part.type === 'reasoning') {
        applyFull(part, incoming.text);
        flush(part);
      }
      return;
    }

    if (event.type === 'message.part.delta') {
      if (props.field !== 'text' || typeof props.delta !== 'string') return;
      let part = parts.get(props.partID);
      if (!part) {
        part = createPart(props.partID, props.messageID);
        parts.set(props.partID, part);
      }
      if (props.messageID) part.messageID = props.messageID;
      applyDelta(part, props.delta);
    }
  }

  function reconcile(messageID, finalText) {
    if (!finalText) return;
    const known = messageID ? textByMessage.get(messageID) || '' : totalText;
    if (known === finalText || known.trim() === finalText.trim()) return;
    if (!known.trim()) {
      sink.delta(finalText);
      totalText += finalText;
      if (messageID) textByMessage.set(messageID, finalText);
      return;
    }
    if (finalText.startsWith(known)) {
      const suffix = finalText.slice(known.length);
      sink.delta(suffix);
      totalText += suffix;
      if (messageID) textByMessage.set(messageID, finalText);
      return;
    }
    log('stream reconcile skipped: final text does not extend streamed text');
  }

  return {
    handle,
    reconcile,
    totalText() {
      return totalText;
    },
    waitIdle() {
      return completion;
    },
    isIdle() {
      return idle;
    },
    streamClosed() {
      closed = true;
      if (!idle && wake) wake();
    },
    isClosed() {
      return closed;
    },
    errorMessage() {
      return errorMessage;
    },
    hasMessage(messageID) {
      return assistantMessages.has(messageID);
    },
  };
}

async function consumeEventStream(body, tracker, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const push = createSseParser((event) => tracker.handle(event));
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    if (!signal || !signal.aborted) log('event stream read error', describeError(error));
  } finally {
    tracker.streamClosed();
  }
}

async function streamTurn(sessionID, system, turns, directory, sink, clientSignal, toolsEnabled) {
  if (clientSignal && clientSignal.aborted) throw abortError();

  const eventAbort = new AbortController();
  const abortEvents = () => eventAbort.abort();
  if (clientSignal) {
    if (clientSignal.aborted) eventAbort.abort();
    else clientSignal.addEventListener('abort', abortEvents, { once: true });
  }

  let tracker = null;
  let eventTask = null;
  const activity = { at: Date.now() };
  const trackActivity = () => {
    activity.at = Date.now();
  };
  const trackedSink = {
    get started() {
      return sink.started;
    },
    delta(text) {
      trackActivity();
      sink.delta(text);
    },
    reasoning(text) {
      trackActivity();
      sink.reasoning(text);
    },
  };
  try {
    try {
      const connectAbort = new AbortController();
      const connectTimer = setTimeout(() => connectAbort.abort(), EVENT_CONNECT_TIMEOUT_MS);
      const eventRes = await fetch(UPSTREAM + '/event' + withDirectory(directory), {
        headers: { authorization: UPSTREAM_AUTH, accept: 'text/event-stream' },
        signal: AbortSignal.any([eventAbort.signal, connectAbort.signal]),
      });
      clearTimeout(connectTimer);
      if (eventRes.status === 200 && eventRes.body) {
        tracker = createTurnTracker(sessionID, trackedSink, trackActivity);
        eventTask = consumeEventStream(eventRes.body, tracker, eventAbort.signal);
      } else {
        log('event stream unavailable: HTTP ' + eventRes.status);
        await eventRes.text().catch(() => {});
      }
    } catch (error) {
      if (clientSignal && clientSignal.aborted) throw abortError();
      log('event stream unavailable:', describeError(error));
    }

    if (!tracker || tracker.isClosed()) {
      const text = await sendTurn(sessionID, system, turns, directory, { tools: toolsEnabled });
      sink.delta(text);
      return { text };
    }

    const body = {
      model: { providerID: PROVIDER_ID, modelID: MODEL_ID },
      tools: await buildToolMap(toolsEnabled),
      parts: [{ type: 'text', text: turnsToPrompt(turns) }],
    };
    if (system && system.trim()) body.system = system;

    const promptSignal = clientSignal
      ? AbortSignal.any([AbortSignal.timeout(PROMPT_ACCEPT_TIMEOUT_MS), clientSignal])
      : AbortSignal.timeout(PROMPT_ACCEPT_TIMEOUT_MS);
    let attempt = 0;
    for (;;) {
      const response = await fetch(
        UPSTREAM + '/session/' + sessionID + '/prompt_async' + withDirectory(directory),
        {
          method: 'POST',
          headers: {
            authorization: UPSTREAM_AUTH,
            'content-type': 'application/json',
          },
          body: JSON.stringify(body),
          signal: promptSignal,
        }
      );
      const raw = await response.text();
      if (response.status === 204 || response.status === 200) break;
      let parsed = null;
      if (raw) {
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = raw;
        }
      }
      const error = upstreamError(response.status, parsed);
      error.origin = 'promptAsync';
      if (!isRateLimited(response.status, error.message) || attempt >= 2) throw error;
      attempt += 1;
      const delay = 1000 * attempt;
      log('prompt accept rate limited, retrying in ' + delay + 'ms');
      await sleep(delay);
    }

    let idleTimer = null;
    const idleWait = new Promise((resolve) => {
      const tick = () => {
        const idleFor = Date.now() - activity.at;
        if (idleFor >= UPSTREAM_TIMEOUT_MS) {
          resolve('timeout');
          return;
        }
        idleTimer = setTimeout(tick, Math.min(5000, UPSTREAM_TIMEOUT_MS - idleFor));
      };
      idleTimer = setTimeout(tick, 5000);
    });
    const abortWait = clientSignal
      ? new Promise((resolve) => {
          if (clientSignal.aborted) {
            resolve('abort');
            return;
          }
          clientSignal.addEventListener('abort', () => resolve('abort'), { once: true });
        })
      : new Promise(() => {});
    let outcome;
    try {
      outcome = await Promise.race([
        tracker.waitIdle().then(() => 'idle'),
        idleWait,
        abortWait,
      ]);
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
    }
    if (outcome === 'abort' || (clientSignal && clientSignal.aborted)) throw abortError();
    if (outcome === 'timeout') throw httpError(504, 'Timed out waiting for model response', 'timeout');
    if (!tracker.isIdle()) {
      throw httpError(502, 'Event stream ended before session idle', 'stream_interrupted');
    }

    let final = null;
    try {
      final = await fetchFinalAssistant(sessionID, directory);
    } catch (error) {
      log('final message fetch failed:', describeError(error));
    }

    if (final && final.text && tracker.hasMessage(final.id)) {
      tracker.reconcile(final.id, final.text);
    }
    let finalText = tracker.totalText();
    if (!finalText && final && final.text) {
      sink.delta(final.text);
      finalText = final.text;
    }

    const errorMessage = tracker.errorMessage();
    if (!finalText) {
      if (final && final.error) throw httpError(502, extractSessionError(final.error), 'upstream_error');
      if (errorMessage) throw httpError(502, errorMessage, 'upstream_error');
      throw httpError(502, 'Model returned no text', 'empty_response');
    }
    if (final && final.error) log('stream session warning:', extractSessionError(final.error));
    else if (errorMessage) log('stream session warning:', errorMessage);
    return { text: finalText };
  } finally {
    abortEvents();
    if (eventTask) await eventTask.catch(() => {});
    if (clientSignal) clientSignal.removeEventListener('abort', abortEvents);
  }
}

const sessions = new Map();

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

function pruneSessions(keepKey) {
  const now = Date.now();
  for (const [key, entry] of sessions) {
    if (key === keepKey || entry.active > 0) continue;
    if (!entry.id) {
      sessions.delete(key);
      continue;
    }
    if (now - entry.lastUsed > SESSION_IDLE_MS) {
      sessions.delete(key);
      if (!KEEP_SESSIONS) deleteSession(entry.id, entry.workspace);
    }
  }
  if (sessions.size <= MAX_SESSIONS) return;
  const candidates = [...sessions.entries()]
    .filter(([key, entry]) => key !== keepKey && entry.active === 0)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  for (const [key, entry] of candidates) {
    if (sessions.size <= MAX_SESSIONS) break;
    sessions.delete(key);
    if (entry.id && !KEEP_SESSIONS) deleteSession(entry.id, entry.workspace);
  }
}

function acquireEntry(key, workspace) {
  let entry = sessions.get(key);
  if (!entry) {
    entry = {
      key,
      id: null,
      turns: [],
      workspace: workspace || null,
      lastUsed: Date.now(),
      active: 0,
      lock: Promise.resolve(),
    };
    sessions.set(key, entry);
  } else if (workspace) {
    entry.workspace = workspace;
  }
  entry.lastUsed = Date.now();
  pruneSessions(key);
  return entry;
}

function runWithEntry(entry, fn) {
  entry.active += 1;
  const finish = () => {
    entry.active = Math.max(0, entry.active - 1);
    entry.lastUsed = Date.now();
  };
  const run = entry.lock.then(fn, fn);
  const tracked = run.then(
    (value) => {
      finish();
      return value;
    },
    (error) => {
      finish();
      throw error;
    }
  );
  entry.lock = tracked.then(
    () => undefined,
    () => undefined
  );
  return tracked;
}

async function dropEntrySession(entry, directory) {
  const previousId = entry.id;
  entry.id = null;
  entry.turns = [];
  if (previousId && !KEEP_SESSIONS) deleteSession(previousId, directory || entry.workspace);
  return previousId;
}

function isAgentTaskRequest(payload, systemText, messages) {
  if (!AGENT_TASKS) return false;
  if (hasWorkspaceContext(messages)) return true;
  if (DEFAULT_WORKDIR) return true;
  const toolCount = Array.isArray(payload.tools) ? payload.tools.length : 0;
  if (toolCount > 0 && systemText.length >= MIN_AGENT_SYSTEM_CHARS) return true;
  return systemText.length >= MIN_AGENT_SYSTEM_CHARS * 4;
}

let lastWorkspace = null;

function resolveWorkspace(messages, agentTask) {
  const detected = extractWorkspace(messages);
  if (detected) lastWorkspace = detected;
  if (!agentTask) return detected || null;
  return DEFAULT_WORKDIR || detected || lastWorkspace || null;
}

async function deliver(sessionID, system, turns, workspace, sink, clientSignal, toolsEnabled) {
  if (sink) {
    const result = await streamTurn(
      sessionID,
      system,
      turns,
      workspace,
      sink,
      clientSignal,
      toolsEnabled
    );
    return result.text;
  }
  return sendTurn(sessionID, system, turns, workspace, { tools: toolsEnabled });
}

async function runAgentConversation(turns, system, workspace, sink, clientSignal) {
  const key = conversationKey(turns, workspace);
  const entry = acquireEntry(key, workspace);
  return runWithEntry(entry, async () => {
    const reusable =
      Boolean(entry.id) && entry.workspace === workspace && prefixMatches(entry.turns, turns);

    if (reusable) {
      const pending = pendingTurns(entry.turns, turns);
      try {
        const text = await deliver(entry.id, system, pending, workspace, sink, clientSignal, true);
        entry.turns = turns;
        entry.lastUsed = Date.now();
        return { text, workspace, session: entry.id, reused: true };
      } catch (error) {
        const streamed = Boolean(sink && sink.started);
        log('session reuse failed:', describeError(error));
        abortUpstreamSession(entry.id, workspace);
        await dropEntrySession(entry, workspace);
        if (isClientAbort(error) || streamed) throw error;
      }
    }

    if (entry.id) await dropEntrySession(entry, workspace);
    const sessionID = await createSession(workspace);
    entry.id = sessionID;
    entry.turns = [];
    entry.workspace = workspace;
    entry.lastUsed = Date.now();
    log('upstream session created', sessionID, 'workspace=' + (workspace || '(default)'), 'key=' + key.slice(0, 8));
    try {
      const text = await deliver(sessionID, system, turns, workspace, sink, clientSignal, true);
      entry.turns = turns;
      entry.lastUsed = Date.now();
      return { text, workspace, session: sessionID, reused: false };
    } catch (error) {
      abortUpstreamSession(sessionID, workspace);
      await dropEntrySession(entry, workspace);
      throw error;
    }
  });
}

const auxSessions = new Map();
const AUX_SESSION_MAX_USES = Number(process.env.AUX_SESSION_MAX_USES || 20);
const AUX_SESSION_TTL_MS = Number(process.env.AUX_SESSION_TTL_MS || 15 * 60 * 1000);

function auxSessionKey(system) {
  return crypto
    .createHash('sha1')
    .update(system || '')
    .digest('hex')
    .slice(0, 12);
}

let auxGate = Promise.resolve();

function withAuxGate(task) {
  const run = auxGate.then(task, task);
  auxGate = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function acquireAuxSession(system, workspace) {
  const key = auxSessionKey(system);
  return withAuxGate(async () => {
    const cached = auxSessions.get(key);
    if (
      cached &&
      Date.now() - cached.lastUsed < AUX_SESSION_TTL_MS &&
      cached.uses < AUX_SESSION_MAX_USES
    ) {
      cached.uses += 1;
      cached.lastUsed = Date.now();
      return { key, id: cached.id, workspace: cached.workspace, cached: true };
    }
    if (cached) {
      auxSessions.delete(key);
      if (!KEEP_SESSIONS) deleteSession(cached.id, cached.workspace);
    }
    if (auxSessions.size >= MAX_SESSIONS) {
      const oldest = [...auxSessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (oldest) {
        auxSessions.delete(oldest[0]);
        if (!KEEP_SESSIONS) deleteSession(oldest[1].id, oldest[1].workspace);
      }
    }
    const sessionID = await createSession(workspace);
    auxSessions.set(key, {
      id: sessionID,
      uses: 1,
      lastUsed: Date.now(),
      workspace: workspace || null,
    });
    return { key, id: sessionID, workspace: workspace || null, cached: false };
  });
}

async function runAuxConversation(turns, system, workspace, sink) {
  const acquired = await acquireAuxSession(system, workspace);
  try {
    const text = await sendTurn(acquired.id, system, turns, acquired.workspace, { tools: false });
    if (sink) sink.delta(text);
    return { text, workspace: acquired.workspace, session: acquired.id, reused: acquired.cached };
  } catch (error) {
    const cached = auxSessions.get(acquired.key);
    if (cached && cached.id === acquired.id) {
      auxSessions.delete(acquired.key);
      if (!KEEP_SESSIONS) deleteSession(acquired.id, acquired.workspace);
    }
    throw error;
  }
}

async function runChat(payload, sink, clientSignal) {
  if (clientSignal && clientSignal.aborted) throw abortError();

  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const turns = normalizeTurns(messages);
  if (!turns.length) throw httpError(400, 'No user content in messages', 'invalid_request_error');

  if (!ALLOW_IMAGES && messages.some((m) => m && contentHasImage(m.content))) {
    throw httpError(
      400,
      'This model is not a multimodal model and does not support image input; only text input is supported.',
      'unsupported_image_input'
    );
  }

  const built = buildPrompt(messages);
  const agentTask = isAgentTaskRequest(payload, built.system, messages);
  const workspace = resolveWorkspace(messages, agentTask);
  const system = agentTask
    ? [built.system, AGENT_SYSTEM_HINT].filter((part) => part && part.trim()).join('\n\n')
    : built.system;

  log(
    'chat',
    'agent=' + (agentTask ? 1 : 0),
    'stream=' + (sink ? 1 : 0),
    'msgs=' + messages.length,
    'turns=' + turns.length,
    'tools=' + (Array.isArray(payload.tools) ? payload.tools.length : 0),
    'sysChars=' + built.system.length,
    'workspace=' + (workspace || '(none)'),
    'reasoning=' + (payload.reasoning_effort || '-')
  );

  if (!agentTask) {
    return runAuxConversation(turns, system, workspace, sink);
  }
  return runAgentConversation(turns, system, workspace, sink, clientSignal);
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text || '').length / 4));
}

function chatCompletion(payload, text) {
  const promptTokens = estimateTokens(buildPrompt(payload.messages || []).prompt);
  const completionTokens = estimateTokens(text);
  return {
    id: 'chatcmpl-' + Date.now().toString(36),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: payload.model || MODEL_ID,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: text },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendError(res, status, message, type, code) {
  sendJson(res, status, {
    error: { message: message, type: type || 'upstream_error', code: code || status },
  });
}

function writeSse(res, data) {
  if (res.destroyed || res.writableEnded) return;
  res.write('data: ' + JSON.stringify(data) + '\n\n');
}

function createSseSink(res, payload) {
  const id = 'chatcmpl-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const model = payload.model || MODEL_ID;
  const reasoningEnabled = STREAM_REASONING && payload.reasoning_effort !== 'none';
  let started = false;
  let closed = false;
  let content = '';
  let keepalive = null;
  let headerTimer = null;

  function writable() {
    return !closed && !res.destroyed && !res.writableEnded;
  }

  function start() {
    if (started || !writable()) return;
    started = true;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    writeSse(res, {
      id,
      object: 'chat.completion.chunk',
      created,
      model,
      choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }],
    });
    keepalive = setInterval(() => {
      if (writable()) res.write(': keep-alive\n\n');
    }, STREAM_KEEPALIVE_MS);
    if (typeof keepalive.unref === 'function') keepalive.unref();
  }

  function close() {
    if (closed) return;
    closed = true;
    if (keepalive) clearInterval(keepalive);
    keepalive = null;
    if (headerTimer) clearTimeout(headerTimer);
    headerTimer = null;
  }

  headerTimer = setTimeout(start, STREAM_HEADER_DELAY_MS);
  if (typeof headerTimer.unref === 'function') headerTimer.unref();

  res.on('error', (error) => {
    log('response stream error:', describeError(error));
    close();
  });

  return {
    get started() {
      return started;
    },
    delta(text) {
      if (!text || !writable()) return;
      start();
      content += text;
      writeSse(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
      });
    },
    reasoning(text) {
      if (!reasoningEnabled || !text || !writable()) return;
      start();
      writeSse(res, {
        id,
        object: 'chat.completion.chunk',
        created,
        model,
        choices: [{ index: 0, delta: { reasoning_content: text }, finish_reason: null }],
      });
    },
    finish() {
      if (writable()) {
        start();
        writeSse(res, {
          id,
          object: 'chat.completion.chunk',
          created,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        });
        if (payload.stream_options && payload.stream_options.include_usage) {
          const promptTokens = estimateTokens(buildPrompt(payload.messages || []).prompt);
          const completionTokens = estimateTokens(content);
          writeSse(res, {
            id,
            object: 'chat.completion.chunk',
            created,
            model,
            choices: [],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              total_tokens: promptTokens + completionTokens,
            },
          });
        }
        res.write('data: [DONE]\n\n');
      }
      close();
      if (!res.destroyed && !res.writableEnded) res.end();
    },
    fail(status, message, code) {
      const httpStatus = status && status >= 400 ? status : 502;
      if (!started) {
        sendError(res, httpStatus, message, 'upstream_error', code);
        close();
        return;
      }
      if (writable()) {
        writeSse(res, {
          error: { message: message, type: 'upstream_error', code: code || httpStatus },
        });
        res.write('data: [DONE]\n\n');
      }
      close();
      if (!res.destroyed && !res.writableEnded) res.end();
    },
    close,
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 20 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function checkAuth(req) {
  if (!ADAPTER_API_KEY) return true;
  const auth = String(req.headers.authorization || '');
  if (auth === 'Bearer ' + ADAPTER_API_KEY) return true;
  return req.headers['x-api-key'] === ADAPTER_API_KEY;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
    });
    return res.end();
  }

  if (req.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
    return sendJson(res, 200, {
      status: 'ok',
      upstream: UPSTREAM,
      model: MODEL_ID,
      sessions: sessions.size,
      auxSessions: auxSessions.size,
      agentTasks: AGENT_TASKS,
      images: ALLOW_IMAGES,
    });
  }

  if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
    return sendJson(res, 200, {
      object: 'list',
      data: [
        { id: MODEL_ID, object: 'model', created: 0, owned_by: 'deveco' },
        { id: 'deveco-local', object: 'model', created: 0, owned_by: 'deveco' },
      ],
    });
  }

  if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
    if (!checkAuth(req)) return sendError(res, 401, 'Invalid API key', 'auth_error', 'invalid_api_key');
    const started = Date.now();
    let payload;
    try {
      const raw = await readBody(req);
      try {
        payload = raw ? JSON.parse(raw) : {};
      } catch {
        return sendError(res, 400, 'Invalid JSON body', 'invalid_request_error', 'invalid_json');
      }
    } catch (error) {
      return sendError(res, 400, error.message, 'invalid_request_error', 'invalid_body');
    }

    const streaming = Boolean(payload.stream);
    const sink = streaming ? createSseSink(res, payload) : null;
    const clientAbort = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.on('close', onClose);

    try {
      let result = null;
      let attempt = 0;
      for (;;) {
        try {
          result = await runChat(payload, sink, clientAbort.signal);
          break;
        } catch (error) {
          const retryable =
            !clientAbort.signal.aborted &&
            !isClientAbort(error) &&
            isRateLimited(error.status, error.message) &&
            !(sink && sink.started) &&
            attempt < RATE_LIMIT_RETRIES;
          if (!retryable) throw error;
          attempt += 1;
          const delay = 2000 * attempt * attempt;
          log(
            'upstream rate limited, retrying turn in ' + delay + 'ms',
            'attempt=' + attempt,
            describeError(error)
          );
          await sleep(delay);
        }
      }
      const summary =
        'chat ok stream=' + (streaming ? 1 : 0) +
        ' chars=' + result.text.length +
        ' reused=' + (result.reused ? 1 : 0) +
        ' workspace=' + (result.workspace || '(none)') +
        ' ms=' + (Date.now() - started);
      log(summary);
      if (sink) sink.finish();
      else sendJson(res, 200, chatCompletion(payload, result.text));
    } catch (error) {
      if (clientAbort.signal.aborted || isClientAbort(error)) {
        log('chat aborted by client', 'ms=' + (Date.now() - started));
      } else {
        const status = error.status && error.status >= 400 ? error.status : 502;
        const message = describeError(error);
        const code = error.code || 'upstream_error';
        log(
          'chat error',
          status,
          code,
          message,
          'origin=' + (error.origin || '-'),
          'ms=' + (Date.now() - started)
        );
        if (sink) sink.fail(status, message, code);
        else if (!res.headersSent) sendError(res, status, message, 'upstream_error', code);
      }
    } finally {
      res.removeListener('close', onClose);
      if (sink) sink.close();
    }
    return;
  }

  sendError(res, 404, 'Not found', 'not_found', 'not_found');
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, HOST, () => {
  openLogStream();
  if (!SERVER_PASSWORD) log('WARNING: DEVECO_SERVER_PASSWORD is empty; upstream will reject requests');
  log(
    'listening on http://' + HOST + ':' + PORT,
    'upstream=' + UPSTREAM,
    'model=' + PROVIDER_ID + '/' + MODEL_ID,
    'agentTasks=' + AGENT_TASKS,
    'images=' + ALLOW_IMAGES,
    'defaultWorkdir=' + (DEFAULT_WORKDIR || '(auto)'),
    'log=' + (LOG_FILE || '(stdout only)')
  );
});

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of auxSessions) {
    if (now - entry.lastUsed < AUX_SESSION_TTL_MS) continue;
    auxSessions.delete(key);
    if (!KEEP_SESSIONS) deleteSession(entry.id, entry.workspace);
  }
  for (const [key, entry] of sessions) {
    if (entry.active > 0) continue;
    if (now - entry.lastUsed < SESSION_IDLE_MS) continue;
    sessions.delete(key);
    if (entry.id && !KEEP_SESSIONS) deleteSession(entry.id, entry.workspace);
  }
}, 60000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

function shutdown(signal) {
  log('shutting down', signal);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => log('uncaught exception:', describeError(error)));
process.on('unhandledRejection', (error) => log('unhandled rejection:', describeError(error)));
