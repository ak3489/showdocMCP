const NAMED_ENTITIES = {
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ldquo: '\u201c',
  rdquo: '\u201d',
  lsquo: '\u2018',
  rsquo: '\u2019',
  hellip: '\u2026',
  mdash: '\u2014',
  ndash: '\u2013',
  middot: '\u00b7',
  copy: '\u00a9',
  reg: '\u00ae',
  times: '\u00d7',
  divide: '\u00f7',
  yen: '\u00a5',
  deg: '\u00b0',
  plusmn: '\u00b1',
  bull: '\u2022',
};

export function decodeEntities(input) {
  if (!input) return '';
  return String(input).replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (all, ent) => {
    if (ent[0] === '#') {
      const hex = ent[1].toLowerCase() === 'x';
      const code = hex ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return all;
      try {
        return String.fromCodePoint(code);
      } catch {
        return all;
      }
    }
    const value = NAMED_ENTITIES[ent.toLowerCase()];
    return value != null ? value : all;
  });
}

export function getAttr(tag, name) {
  const re = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = tag.match(re);
  if (!m) return '';
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

export function extractHtmlImages(html) {
  if (!html) return [];
  const sources = [];
  const re = /<img\b[^>]*>/gi;
  let m;
  while ((m = re.exec(html))) {
    const src = getAttr(m[0], 'src');
    if (src) sources.push(src);
  }
  return [...new Set(sources)];
}

function stripTags(html) {
  return html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '');
}

function cellText(html) {
  const text = decodeEntities(stripTags(html)).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
  return text.trim();
}

function convertTable(tableHtml) {
  const rows = [...tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)];
  if (!rows.length) return '';
  const data = rows
    .map((r) => [...r[1].matchAll(/<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) => cellText(c[2])))
    .filter((r) => r.length);
  if (!data.length) return '';
  const cols = Math.max(...data.map((r) => r.length));
  const normalized = data.map((r) => {
    const cells = [...r];
    while (cells.length < cols) cells.push('');
    return cells;
  });
  const lines = [];
  normalized.forEach((row, index) => {
    lines.push(`| ${row.join(' | ')} |`);
    if (index === 0) lines.push(`| ${row.map(() => '---').join(' | ')} |`);
  });
  return `\n\n${lines.join('\n')}\n\n`;
}

export function htmlToMarkdown(html, { imageMap } = {}) {
  if (!html) return '';
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/\r\n?/g, '\n');

  s = s.replace(/<table\b[\s\S]*?<\/table>/gi, (t) => convertTable(t));

  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = getAttr(tag, 'src');
    const alt = getAttr(tag, 'alt') || '图片';
    const local = src && imageMap ? imageMap.get(src) : null;
    const href = local || src;
    if (!href) return '';
    return `\n\n![${alt}](${href})\n\n`;
  });

  s = s.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (all, attrs, inner) => {
    const href = getAttr(`<a ${attrs}>`, 'href');
    const text = stripTags(inner).trim();
    if (!href) return text;
    return `[${text || href}](${href})`;
  });

  s = s.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (all, inner) => {
    const code = decodeEntities(stripTags(inner).replace(/^\n+|\n+$/g, ''));
    return `\n\n\`\`\`\n${code}\n\`\`\`\n\n`;
  });

  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (all, inner) => `\`${decodeEntities(stripTags(inner))}\``);

  for (let level = 1; level <= 6; level += 1) {
    const re = new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi');
    s = s.replace(re, (all, inner) => `\n\n${'#'.repeat(level)} ${stripTags(inner).trim()}\n\n`);
  }

  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (all, tag, inner) => `**${stripTags(inner).trim()}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (all, tag, inner) => `*${stripTags(inner).trim()}*`);
  s = s.replace(/<(del|s|strike)\b[^>]*>([\s\S]*?)<\/\1>/gi, (all, tag, inner) => `~~${stripTags(inner).trim()}~~`);

  s = s.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (all, inner) => {
    const lines = stripTags(inner)
      .trim()
      .split('\n')
      .map((line) => `> ${line.trim()}`)
      .join('\n');
    return `\n\n${lines}\n\n`;
  });

  s = s.replace(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (all, inner) => {
    let index = 0;
    const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (li, content) => {
      index += 1;
      return `${index}. ${stripTags(content).trim()}\n`;
    });
    return `\n${stripTags(items)}\n`;
  });

  s = s.replace(/<ul\b[^>]*>([\s\S]*?)<\/ul>/gi, (all, inner) => {
    const items = inner.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (li, content) => `- ${stripTags(content).trim()}\n`);
    return `\n${stripTags(items)}\n`;
  });

  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (all, content) => `- ${stripTags(content).trim()}\n`);
  s = s.replace(/<hr\b[^>]*\/?>/gi, '\n\n---\n\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|header|footer|h[1-6]|tr|table|ul|ol|blockquote|pre|figure)>/gi, '\n\n');
  s = s.replace(/<(p|div|section|article|header|footer)\b[^>]*>/gi, '\n\n');
  s = s.replace(/<[^>]+>/g, '');

  s = decodeEntities(s);
  s = s
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n');
  s = s.replace(/[ \t]{2,}/g, ' ');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}
