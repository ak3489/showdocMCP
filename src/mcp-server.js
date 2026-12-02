#!/usr/bin/env node
import readline from 'node:readline';

import { fetchShowDocPage } from './showdoc.js';

const SERVER_INFO = { name: 'showdoc-mcp', version: '1.0.0' };
const SUPPORTED_PROTOCOLS = ['2024-11-05', '2025-03-26', '2025-06-18'];
const MAX_TEXT_CHARS = 60_000;

const TOOLS = [
  {
    name: 'showdoc_fetch_page',
    description:
      '读取私有 ShowDoc 页面：输入一条 ShowDoc 链接（如 https://showdoc.example.com/web/#/513305/6935），返回页面标题、正文 Markdown，并把正文中的图片下载到本地。当 TAPD 需求或评论里贴出 ShowDoc 接口文档链接时，应调用本工具获取接口定义，不要猜测接口字段。',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'ShowDoc 页面完整链接，形如 /web/#/<项目ID>/<页面ID>',
        },
        download_images: {
          type: 'boolean',
          description: '是否下载图片到本地，默认 true',
          default: true,
        },
      },
      required: ['url'],
    },
  },
];

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function truncate(text) {
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS)}\n\n…（内容过长已截断，完整内容请阅读本地 Markdown 文件）`;
}

async function handleToolCall(id, params) {
  if (params?.name !== 'showdoc_fetch_page') {
    replyError(id, -32602, `未知工具：${params?.name}`);
    return;
  }

  const args = params?.arguments || {};
  if (!args.url) {
    reply(id, { content: [{ type: 'text', text: '缺少参数 url：请传入 ShowDoc 页面链接。' }], isError: true });
    return;
  }

  try {
    const result = await fetchShowDocPage(String(args.url), {
      downloadImages: args.download_images !== false,
    });

    const header =
      `已读取 ShowDoc《${result.title}》（页面 ${result.pageId}）。\n` +
      `图片：${result.imageCount} 张，目录 ${result.imagesDir.replace(/\\/g, '/')}；需要看图时直接读取该目录下的文件。\n\n`;

    reply(id, {
      content: [{ type: 'text', text: header + truncate(result.markdown) }],
      isError: false,
    });
  } catch (error) {
    reply(id, {
      content: [{ type: 'text', text: `读取 ShowDoc 失败：${error.message}` }],
      isError: true,
    });
  }
}

async function handleMessage(message) {
  if (!message || typeof message !== 'object') return;
  const { id, method, params } = message;
  if (method === undefined || id === undefined) return;

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : '2024-11-05';
      reply(id, {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          '当用户提供 ShowDoc 链接，或 TAPD 需求/评论里出现 ShowDoc 接口文档链接时，先调用 showdoc_fetch_page 获取接口定义，再开始分析或实现；不要凭页面标题猜测字段。',
      });
      return;
    }
    case 'ping':
      reply(id, {});
      return;
    case 'tools/list':
      reply(id, { tools: TOOLS });
      return;
    case 'tools/call':
      await handleToolCall(id, params);
      return;
    case 'resources/list':
      reply(id, { resources: [] });
      return;
    case 'prompts/list':
      reply(id, { prompts: [] });
      return;
    default:
      replyError(id, -32601, `未实现的方法：${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

let queue = Promise.resolve();
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    process.stderr.write(`[showdoc-mcp] 无法解析 JSON-RPC 消息：${trimmed.slice(0, 200)}\n`);
    return;
  }
  queue = queue
    .then(() => handleMessage(message))
    .catch((error) => {
      process.stderr.write(`[showdoc-mcp] 处理消息出错：${error?.stack || error}\n`);
      if (message?.id !== undefined) replyError(message.id, -32603, `内部错误：${error?.message || error}`);
    });
});

rl.on('close', () => {
  queue.finally(() => process.exit(0));
});

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
