import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { fetchShowDocPage, parseShowDocUrl } from '../src/showdoc.js';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let port = 0;
const imageRequests = [];

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);

  if (url.pathname.startsWith('/Public/') || url.pathname.startsWith('/server/Public/')) {
    imageRequests.push({ path: url.pathname, cookie: req.headers.cookie || '' });
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(PNG);
    return;
  }

  if (url.pathname === '/server/index.php' && url.searchParams.get('s') === '/api/page/info') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const params = new URLSearchParams(body);
      const pageId = params.get('page_id');
      const authorized =
        params.get('user_token') === 'good-token' ||
        (params.get('api_key') === 'good-key' && params.get('api_token') === 'good-secret') ||
        (req.headers.cookie || '').includes('sid=good');

      if (!authorized) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error_code: 10103, error_message: '您没有访问权限' }));
        return;
      }

      const pages = {
        '6935': {
          page_id: 6935,
          page_title: '用户接口',
          addtime: 1700000000,
          updatetime: '2026-12-01 10:00:00',
          is_markdown: 1,
          page_content:
            '## 获取用户\n\n请求：`GET /api/user/:id`\n\n' +
            '![时序图](/Public/Uploads/a.png)\n\n' +
            '| 字段 | 类型 | 说明 |\n| --- | --- | --- |\n| id | int | 用户 ID |\n\n' +
            `<img src="http://127.0.0.1:${port}/Public/Uploads/b.png" alt="字段截图">`,
        },
        '7000': {
          page_id: 7000,
          page_title: '创建订单',
          is_markdown: 0,
          page_content:
            '<h2>创建订单</h2><p>请求方法：<strong>POST</strong></p>' +
            '<table><tr><th>字段</th><th>类型</th></tr><tr><td>amount</td><td>number</td></tr></table>' +
            '<p><img src="/Public/Uploads/c.png" alt="示例"></p>',
        },
        '8000': {
          page_id: 8000,
          page_title: '详情',
          is_markdown: 0,
          page_content: JSON.stringify({
            info: {
              title: '列表',
              method: 'get',
              url: 'http://localhost:9502/system/packInfo/detail?packId=PACK-260129001',
              description: '',
            },
            request: {
              params: {
                mode: 'formdata',
                formdata: [{ name: '', type: 'string', value: '', require: '1', remark: '' }],
                urlencoded: [],
                json: '',
              },
              headers: [],
              cookies: [],
              query: [{ name: 'packId', type: 'string', value: 'PACK-260129001', require: '1', remark: '套餐id' }],
              pathVariable: [],
            },
            response: {
              responseStatus: 200,
              responseParamsDesc: [
                { name: 'packId', type: 'string', remark: '套餐id' },
                { name: 'packName', type: 'string', remark: '套餐名称' },
              ],
              responseExample: '{"msg":"操作成功","code":200}',
              responseText: '{"msg":"操作成功","code":200}',
            },
            remark: '',
          }).replace(/"/g, '&quot;'),
        },
      };

      const page = pages[pageId];
      if (!page) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error_code: 10101, error_message: '页面不存在' }));
        return;
      }

      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error_code: 0, error_message: 'ok', data: page }));
    });
    return;
  }

  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'showdoc-e2e-'));

try {
  assert.equal(parseShowDocUrl(`${origin}/web/#/513305/6935`).pageId, '6935');
  assert.equal(parseShowDocUrl(`${origin}/web/#/513305/6935`).itemId, '513305');
  assert.equal(parseShowDocUrl(`${origin}/doc/web/#/3/2587`).apiBase, `${origin}/doc/server/index.php`);

  // 1. user_token 成功，Markdown 页面，相对/绝对图片各一张
  const first = await fetchShowDocPage(`${origin}/web/#/513305/6935`, {
    config: { userToken: 'good-token' },
    outputDir: tmpRoot,
  });
  assert.equal(first.title, '用户接口');
  assert.equal(first.auth, 'user_token');
  assert.equal(first.imageCount, 2);
  assert.match(first.markdown, /## 获取用户/);
  assert.match(first.markdown, /!\[时序图\]\(images\/02\.png\)/);
  assert.match(first.markdown, /!\[字段截图\]\(images\/01\.png\)/);
  assert.match(first.markdown, /\| id \| int \| 用户 ID \|/);

  const pageImages = (await readdir(path.join(tmpRoot, '6935', 'images'))).sort();
  assert.deepEqual(pageImages, ['01.png', '02.png']);
  assert.ok((await readFile(path.join(tmpRoot, '6935', 'images', '01.png'))).equals(PNG));

  const saved = await readFile(path.join(tmpRoot, '6935', 'page.md'), 'utf8');
  assert.match(saved, /- 认证方式：user_token/);

  // 2. 坏 user_token 回退到 api_key/api_token
  const second = await fetchShowDocPage(`${origin}/web/#/513305/6935`, {
    config: { userToken: 'bad-token', apiKey: 'good-key', apiToken: 'good-secret' },
    outputDir: tmpRoot,
  });
  assert.equal(second.auth, 'api_key+api_token');

  // 3. Cookie 认证 + HTML 页面转换
  const third = await fetchShowDocPage(`${origin}/web/#/513305/7000`, {
    config: { cookie: 'sid=good' },
    outputDir: tmpRoot,
  });
  assert.equal(third.auth, 'cookie');
  assert.match(third.markdown, /## 创建订单/);
  assert.match(third.markdown, /\*\*POST\*\*/);
  assert.match(third.markdown, /\| 字段 \| 类型 \|/);
  assert.match(third.markdown, /!\[示例\]\(images\/01\.png\)/);
  assert.ok(imageRequests.some((item) => item.cookie.includes('sid=good')), '图片请求应带 Cookie');

  // 4. RunAPI 页面（HTML 实体编码的 JSON）应转成结构化 Markdown
  const runApi = await fetchShowDocPage(`${origin}/web/#/513305/8000`, {
    config: { userToken: 'good-token' },
    outputDir: tmpRoot,
  });
  assert.match(runApi.markdown, /## 列表/);
  assert.match(runApi.markdown, /GET http:\/\/localhost:9502\/system\/packInfo\/detail/);
  assert.match(runApi.markdown, /\| packId \| string \| 是 \|/);
  assert.match(runApi.markdown, /### 响应字段/);
  assert.match(runApi.markdown, /```json/);
  assert.doesNotMatch(runApi.markdown, /&quot;/);
  assert.equal(runApi.imageCount, 0);

  // 5. 全部凭证无效时报出权限错误
  await assert.rejects(    fetchShowDocPage(`${origin}/web/#/513305/6935`, {
      config: { userToken: 'bad-token', apiKey: 'bad', apiToken: 'bad' },
      outputDir: tmpRoot,
      downloadImages: false,
    }),
    /您没有访问权限/
  );

  console.log('ShowDoc E2E mock 测试通过：多认证回退、Markdown/HTML 转换、图片下载均正常');
} finally {
  server.close();
  await rm(tmpRoot, { recursive: true, force: true });
}
