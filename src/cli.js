#!/usr/bin/env node
import { fetchShowDocPage } from './showdoc.js';

const USAGE = `用法：showdoc-fetch <ShowDoc链接> [选项]

选项：
  --out <目录>        输出根目录，默认 ~/.showdoc-fetcher
  --no-images         不下载图片
  --json              只输出结果元信息 JSON

环境变量：
  SHOWDOC_USER_TOKEN  个人令牌（登录后 F12 → Application → Local Storage → userinfo → user_token），推荐
  SHOWDOC_API_KEY     项目级 api_key（项目设置 → 开放API）
  SHOWDOC_API_TOKEN   项目级 api_token
  SHOWDOC_COOKIE      浏览器登录 Cookie，作为兜底
  SHOWDOC_OUTPUT_DIR  输出根目录（可被 --out 覆盖）

认证按 user_token → api_key/api_token → Cookie → 匿名 的顺序自动尝试。
`;

function parseArgs(argv) {
  const options = { url: '', outputDir: '', downloadImages: true, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--out') {
      options.outputDir = argv[++i] || '';
    } else if (arg === '--no-images') {
      options.downloadImages = false;
    } else if (arg === '--json') {
      options.json = true;
    } else if (!arg.startsWith('-') && !options.url) {
      options.url = arg;
    }
  }
  return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help || !options.url) {
  process.stdout.write(USAGE);
  process.exit(options.help ? 0 : 2);
}

try {
  const result = await fetchShowDocPage(options.url, {
    outputDir: options.outputDir || undefined,
    downloadImages: options.downloadImages,
  });

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          pageId: result.pageId,
          itemId: result.itemId,
          title: result.title,
          webUrl: result.webUrl,
          auth: result.auth,
          markdownPath: result.markdownPath,
          imagesDir: result.imagesDir,
          imageCount: result.imageCount,
          warnings: result.warnings,
        },
        null,
        2
      )}\n`
    );
  } else {
    process.stdout.write(result.markdown);
    process.stderr.write(`\n已保存：${result.markdownPath.replace(/\\/g, '/')}\n`);
    process.stderr.write(`图片目录：${result.imagesDir.replace(/\\/g, '/')}（${result.imageCount} 张）\n`);
  }
} catch (error) {
  process.stderr.write(`读取失败：${error.message}\n`);
  process.exit(1);
}
