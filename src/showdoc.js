import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { decodeEntities, extractHtmlImages, getAttr, htmlToMarkdown } from './html-to-md.js';

const REQUEST_TIMEOUT_MS = 30_000;
const IMAGE_TIMEOUT_MS = 60_000;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

export function getRuntimeConfig() {
  return {
    userToken: process.env.SHOWDOC_USER_TOKEN || '',
    apiKey: process.env.SHOWDOC_API_KEY || '',
    apiToken: process.env.SHOWDOC_API_TOKEN || '',
    cookie: process.env.SHOWDOC_COOKIE || '',
    outputDir: process.env.SHOWDOC_OUTPUT_DIR || '',
  };
}

function apiBaseFor(url) {
  const pathname = url.pathname.replace(/\/+$/, '');
  if (/\/server\/index\.php$/i.test(pathname)) return url.origin + pathname;
  const prefix = pathname.replace(/\/web$/i, '').replace(/\/index\.php$/i, '');
  return `${url.origin}${prefix}/server/index.php`;
}

export function parseShowDocUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('缺少 ShowDoc 链接');
  if (/^\d+$/.test(raw)) {
    throw new Error('只提供页面 ID 不够，需要完整 ShowDoc 链接（用于确定服务器地址）');
  }

  const hashIndex = raw.indexOf('#');
  if (hashIndex !== -1) {
    const url = new URL(raw.slice(0, hashIndex));
    const hash = raw.slice(hashIndex + 1);
    const numeric = hash
      .split('/')
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s));
    if (!numeric.length) throw new Error(`无法从 ShowDoc 链接中识别页面 ID：${raw}`);
    return {
      server: url.origin,
      apiBase: apiBaseFor(url),
      pageId: numeric[numeric.length - 1],
      itemId: numeric.length >= 2 ? numeric[numeric.length - 2] : '',
      webUrl: raw,
    };
  }

  const url = new URL(raw);
  const pageId = url.searchParams.get('page_id') || '';
  if (!pageId) throw new Error(`链接里没有页面 ID，请使用 /web/#/<项目ID>/<页面ID> 形式的链接：${raw}`);
  return {
    server: url.origin,
    apiBase: apiBaseFor(url),
    pageId,
    itemId: url.searchParams.get('item_id') || '',
    webUrl: raw,
  };
}

function buildAttempts(config) {
  const attempts = [];
  if (config.userToken) {
    attempts.push({ name: 'user_token', params: { user_token: config.userToken } });
  }
  if (config.apiKey && config.apiToken) {
    attempts.push({ name: 'api_key+api_token', params: { api_key: config.apiKey, api_token: config.apiToken } });
  }
  if (config.cookie) {
    attempts.push({ name: 'cookie', params: {}, cookie: config.cookie });
  }
  return attempts;
}

function isSuccessBody(body) {
  if (!body || typeof body !== 'object') return false;
  if (body.error_code === 0 || body.error_code === '0') return Boolean(body.data);
  if (body.status === 1 && body.data) return true;
  return body.page_content !== undefined && body.error_code === undefined;
}

async function requestPage(apiBase, pageId, attempt) {
  const params = new URLSearchParams({ page_id: pageId, ...attempt.params });
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'application/json',
  };
  if (attempt.cookie) headers.Cookie = attempt.cookie;

  const response = await fetch(`${apiBase}?s=/api/page/info`, {
    method: 'POST',
    headers,
    body: params.toString(),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`ShowDoc 返回了非 JSON 响应（HTTP ${response.status}）：${text.slice(0, 200)}`);
  }
  return body;
}

async function fetchPageData(config, parsed) {
  const attempts = buildAttempts(config);
  if (!attempts.length) attempts.push({ name: 'anonymous', params: {} });

  const errors = [];
  for (const attempt of attempts) {
    const body = await requestPage(parsed.apiBase, parsed.pageId, attempt);
    if (isSuccessBody(body)) {
      return { data: body.data && typeof body.data === 'object' ? body.data : body, auth: attempt.name };
    }
    const message = body?.error_message || body?.message || `error_code=${body?.error_code ?? 'unknown'}`;
    errors.push(`${attempt.name}：${message}`);
  }

  const tried = errors.join('；');
  const hint = config.userToken || config.apiKey || config.cookie
    ? '请确认凭证有效且账号有该项目权限。'
    : '请配置 SHOWDOC_USER_TOKEN（登录后 F12 → Application → Local Storage → userinfo → user_token），或 SHOWDOC_API_KEY + SHOWDOC_API_TOKEN（项目设置 → 开放API），也可以用 SHOWDOC_COOKIE 直接带浏览器登录态。';
  throw new Error(`无法读取 ShowDoc 页面 ${parsed.pageId}。已尝试认证：${tried}。${hint}`);
}

function looksLikeHtml(text) {
  return /<(p|div|table|section|article|h[1-6]|ul|ol|pre|blockquote)\b/i.test(text);
}

function parseRunApiContent(rawContent) {
  const text = decodeEntities(String(rawContent || '')).trim();
  if (!text.startsWith('{') || !/"info"\s*:/.test(text)) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && parsed.info && (parsed.request || parsed.response)) {
      return parsed;
    }
  } catch {
    /* 不是 RunAPI JSON */
  }
  return null;
}

function mdTable(headers, rows) {
  const clean = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
  const lines = [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`];
  for (const row of rows) lines.push(`| ${row.map(clean).join(' | ')} |`);
  return lines.join('\n');
}

function requiredText(value) {
  return String(value) === '1' ? '是' : '否';
}

function runApiToMarkdown(api) {
  const info = api.info || {};
  const method = String(info.method || 'GET').toUpperCase();
  const out = [`## ${info.title || '接口'}`, ''];

  out.push(`- 请求：\`${method} ${info.url || ''}\``);
  if (info.description) out.push(`- 说明：${info.description}`);
  if (api.remark) out.push(`- 备注：${api.remark}`);
  out.push('');

  const req = api.request || {};
  const paramSections = [
    ['Query 参数', req.query],
    ['请求头', req.headers],
    ['路径参数', req.pathVariable],
    ['Cookie', req.cookies],
  ];
  for (const [label, list] of paramSections) {
    const rows = (Array.isArray(list) ? list : []).filter((p) => p && String(p.name || '').trim());
    if (!rows.length) continue;
    out.push(`### ${label}`, '');
    out.push(
      mdTable(
        ['参数', '类型', '必填', '示例', '说明'],
        rows.map((p) => [p.name, p.type, requiredText(p.require), p.value, p.remark])
      ),
      ''
    );
  }

  const params = req.params || {};
  const bodyRows = [];
  const collect = (list, location) => {
    for (const p of Array.isArray(list) ? list : []) {
      if (p && String(p.name || '').trim()) {
        bodyRows.push([p.name, p.type, requiredText(p.require), p.value, p.remark, location]);
      }
    }
  };
  collect(params.formdata, 'form-data');
  collect(params.urlencoded, 'x-www-form-urlencoded');
  if (bodyRows.length) {
    out.push('### 请求体', '');
    out.push(mdTable(['参数', '类型', '必填', '示例', '说明', '位置'], bodyRows), '');
  }

  if (params.json && String(params.json).trim()) {
    out.push('### 请求体 JSON', '', '```json', String(params.json).trim(), '```', '');
  }
  const jsonDesc = (Array.isArray(params.jsonDesc) ? params.jsonDesc : []).filter(
    (p) => p && String(p.name || '').trim()
  );
  if (jsonDesc.length) {
    out.push('### 请求体字段', '');
    out.push(
      mdTable(
        ['参数', '类型', '必填', '示例', '说明'],
        jsonDesc.map((p) => [p.name, p.type, requiredText(p.require), p.value, p.remark])
      ),
      ''
    );
  }

  const resp = api.response || {};
  if (resp.responseStatus) out.push('### 响应状态', '', String(resp.responseStatus), '');

  const respDesc = (Array.isArray(resp.responseParamsDesc) ? resp.responseParamsDesc : []).filter(
    (p) => p && String(p.name || '').trim()
  );
  if (respDesc.length) {
    out.push('### 响应字段', '');
    out.push(mdTable(['字段', '类型', '说明'], respDesc.map((p) => [p.name, p.type, p.remark])), '');
  }

  const example = resp.responseExample || resp.responseText || '';
  if (String(example).trim()) {
    out.push('### 响应示例', '', '```json', String(example).trim(), '```', '');
  }

  return out.join('\n').trim();
}

function formatTime(value) {
  if (value === undefined || value === null || value === '') return '';
  const text = String(value);
  if (/^\d{10}$/.test(text)) {
    const date = new Date(Number(text) * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
  return text;
}

function resolveImageUrl(src, server) {
  if (!src) return '';
  if (src.startsWith('data:')) return src;
  if (src.startsWith('//')) return `https:${src}`;
  if (/^https?:\/\//i.test(src)) return src;
  if (src.startsWith('/')) return server + src;
  return `${server}/${src}`;
}

function imageCandidates(src, server) {
  const candidates = [resolveImageUrl(src, server)];
  if (src.startsWith('/Public/') || src.startsWith('Public/')) {
    candidates.push(`${server}/server${src.startsWith('/') ? '' : '/'}${src}`);
  }
  return [...new Set(candidates.filter(Boolean))];
}

function extensionFrom(source, contentType) {
  const mime = (contentType || '').toLowerCase().split(';')[0].trim();
  const byMime = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/gif': '.gif',
    'image/webp': '.webp',
    'image/svg+xml': '.svg',
    'image/bmp': '.bmp',
    'image/x-icon': '.ico',
  };
  if (byMime[mime]) return byMime[mime];
  const pathname = (() => {
    try {
      return new URL(source, 'https://showdoc.local').pathname;
    } catch {
      return source;
    }
  })();
  const match = pathname.match(/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i);
  return match ? `.${match[1].toLowerCase().replace('jpeg', 'jpg')}` : '.png';
}

function decodeDataUrl(src) {
  const match = src.match(/^data:([^;,]+)?(;base64)?,(.*)$/s);
  if (!match) throw new Error('无法解析 data URL');
  const mime = match[1] || 'image/png';
  const buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]));
  return { buffer, contentType: mime };
}

async function downloadOne(src, { server, cookie, referer, imagesDir, index }) {
  let buffer;
  let contentType = '';

  if (src.startsWith('data:')) {
    const decoded = decodeDataUrl(src);
    buffer = decoded.buffer;
    contentType = decoded.contentType;
  } else {
    const headers = {};
    if (cookie) headers.Cookie = cookie;
    if (referer) headers.Referer = referer;

    let lastError;
    let got = null;
    for (const url of imageCandidates(src, server)) {
      try {
        const response = await fetch(url, {
          headers,
          redirect: 'follow',
          signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const type = response.headers.get('content-type') || '';
        if (type && !/^image\//i.test(type) && !/octet-stream/i.test(type)) {
          throw new Error(`返回的不是图片（${type}）`);
        }
        got = { buffer: Buffer.from(await response.arrayBuffer()), contentType: type };
        break;
      } catch (error) {
        lastError = error;
      }
    }
    if (!got) throw lastError || new Error('图片下载失败');
    buffer = got.buffer;
    contentType = got.contentType;
  }

  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('图片超过 25MB，已跳过');
  const filename = `${String(index).padStart(2, '0')}${extensionFrom(src, contentType)}`;
  await writeFile(path.join(imagesDir, filename), buffer);
  return filename;
}

function extractAllImageSources(content, isHtml) {
  const sources = new Set();
  for (const src of extractHtmlImages(content)) sources.add(src);
  if (!isHtml) {
    const re = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
    let match;
    while ((match = re.exec(content))) {
      const src = decodeEntities(match[1]);
      if (src) sources.add(src);
    }
  }
  return [...sources];
}

async function localizeImages(content, { isHtml, server, cookie, referer, imagesDir }) {
  const sources = extractAllImageSources(content, isHtml);
  const imageMap = new Map();
  const failures = [];
  let index = 0;

  for (const src of sources) {
    index += 1;
    try {
      const filename = await downloadOne(src, { server, cookie, referer, imagesDir, index });
      imageMap.set(src, `images/${filename}`);
    } catch (error) {
      failures.push({ src, reason: error.message });
      index -= 1;
    }
  }

  return { imageMap, failures, count: imageMap.size };
}

function replaceMarkdownImages(markdown, imageMap) {
  let result = markdown.replace(
    /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(\s+"[^"]*")?\s*\)/g,
    (all, alt, src, title) => {
      const local = imageMap.get(decodeEntities(src));
      if (!local) return all;
      return `![${alt}](${local}${title || ''})`;
    }
  );

  result = result.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = getAttr(tag, 'src');
    const alt = getAttr(tag, 'alt') || '图片';
    const local = imageMap.get(src);
    return local ? `![${alt}](${local})` : tag;
  });

  return result;
}

export async function fetchShowDocPage(input, options = {}) {
  const config = { ...getRuntimeConfig(), ...(options.config || {}) };
  const parsed = parseShowDocUrl(input);

  const { data, auth } = await fetchPageData(config, parsed);
  const title = String(data.page_title || data.title || `ShowDoc 页面 ${parsed.pageId}`);
  const rawContent = String(data.page_content ?? data.content ?? '');
  const runApi = parseRunApiContent(rawContent);
  const isMarkdownFlag = String(data.is_markdown ?? '') === '1' || data.is_markdown === true;
  const isHtml = !runApi && !isMarkdownFlag && looksLikeHtml(rawContent);

  const outRoot = path.resolve(options.outputDir || config.outputDir || path.join(os.homedir(), '.showdoc-fetcher'));
  const pageDir = path.join(outRoot, String(parsed.pageId));
  const imagesDir = path.join(pageDir, 'images');
  await mkdir(imagesDir, { recursive: true });

  const downloadImages = options.downloadImages !== false;
  let imageMap = new Map();
  let imageCount = 0;
  const warnings = [];

  if (!runApi && downloadImages) {
    const localized = await localizeImages(rawContent, {
      isHtml,
      server: parsed.server,
      cookie: config.cookie,
      referer: parsed.webUrl,
      imagesDir,
    });
    imageMap = localized.imageMap;
    imageCount = localized.count;
    for (const failure of localized.failures) {
      warnings.push(`图片未能下载（保留原链接）：${failure.src.slice(0, 160)}`);
    }
  }

  const bodyMarkdown = runApi
    ? runApiToMarkdown(runApi)
    : isHtml
      ? htmlToMarkdown(rawContent, { imageMap })
      : replaceMarkdownImages(rawContent, imageMap);

  const headerLines = [
    `# ${title}`,
    '',
    `- 来源：${parsed.webUrl}`,
    `- 页面 ID：${parsed.pageId}`,
    ...(parsed.itemId ? [`- 项目 ID：${parsed.itemId}`] : []),
    ...(data.updatetime || data.modified ? [`- 更新时间：${formatTime(data.updatetime || data.modified)}`] : []),
    ...(data.addtime || data.created ? [`- 创建时间：${formatTime(data.addtime || data.created)}`] : []),
    `- 认证方式：${auth}`,
    '',
    '## 内容',
    '',
  ];

  const footerLines = [
    '',
    '---',
    `- 本地 Markdown：${path.join(pageDir, 'page.md').replace(/\\/g, '/')}`,
    `- 图片目录：${imagesDir.replace(/\\/g, '/')}（共 ${imageCount} 张，Markdown 中以 images/ 相对路径引用）`,
  ];
  if (warnings.length) {
    footerLines.push('', '## 抓取提示', '');
    for (const warning of warnings) footerLines.push(`- ${warning}`);
  }

  const markdown = `${headerLines.join('\n')}\n${bodyMarkdown || '_（页面内容为空）_'}\n${footerLines.join('\n')}\n`;
  const markdownPath = path.join(pageDir, 'page.md');
  await writeFile(markdownPath, markdown, 'utf8');

  return {
    pageId: parsed.pageId,
    itemId: parsed.itemId,
    title,
    webUrl: parsed.webUrl,
    auth,
    markdown,
    markdownPath,
    imagesDir,
    imageCount,
    warnings,
  };
}
