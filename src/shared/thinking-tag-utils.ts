const THINKING_OPEN_TAG_RE_ACU = /<(think|thinking|thought)(?:\s[^<>]*)?(?<!\/)>/gi;

interface ThinkingTagToken_ACU {
  type: 'open' | 'close';
  start: number;
  end: number;
}

/**
 * 判断 [tokenStart, tokenEnd) 是否位于同一行内的 Markdown 行内代码反引号（`...` / ``...``）之中。
 * 真实的外层思考块起止标签不会包裹在行内代码里；思考文本里举例的 `<thinking>...</thinking>` / `</thinking>` 经常如此。
 */
function isInsideInlineBackticksOnLine_ACU(text: string, tokenStart: number, tokenEnd: number): boolean {
  const lineStart = text.lastIndexOf('\n', tokenStart - 1) + 1;
  const nextNewline = text.indexOf('\n', tokenStart);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  if (tokenEnd > lineEnd) return false;

  let i = lineStart;
  while (i < lineEnd) {
    if (text[i] !== '`') {
      i++;
      continue;
    }
    let tickCount = 0;
    while (i + tickCount < lineEnd && text[i + tickCount] === '`') {
      tickCount++;
    }
    const openTicksEnd = i + tickCount;

    let j = openTicksEnd;
    let closeTicksStart = -1;
    while (j < lineEnd) {
      if (text[j] !== '`') {
        j++;
        continue;
      }
      let run = 0;
      while (j + run < lineEnd && text[j + run] === '`') {
        run++;
      }
      if (run === tickCount) {
        closeTicksStart = j;
        break;
      }
      j += run;
    }

    if (closeTicksStart !== -1) {
      if (tokenStart >= openTicksEnd && tokenEnd <= closeTicksStart) {
        return true;
      }
      i = closeTicksStart + tickCount;
    } else {
      i = openTicksEnd;
    }
  }

  return false;
}

function stripAllAngleBrackets_ACU(inner: string): string {
  let cleaned = inner;
  while (/<[^<>]*?>/.test(cleaned)) {
    cleaned = cleaned.replace(/<([^<>]*?)>/g, '$1');
  }
  return cleaned;
}

function collectSameTagBareTokens_ACU(text: string, tagName: string, fromIndex: number): ThinkingTagToken_ACU[] {
  const tokenRe = new RegExp(`<(?:(${tagName})(?:\\s[^<>]*)?(?<!\\/)|\\/(${tagName})\\s*)>`, 'gi');
  tokenRe.lastIndex = fromIndex;
  const tokens: ThinkingTagToken_ACU[] = [];
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(text)) !== null) {
    const start = match.index;
    const end = tokenRe.lastIndex;
    if (isInsideInlineBackticksOnLine_ACU(text, start, end)) continue;
    tokens.push({
      type: match[1] ? 'open' : 'close',
      start,
      end,
    });
  }
  return tokens;
}

/**
 * 剥离 <think> / <thinking> / <thought> 闭合思考块内部标签的尖括号（保留外层思考标签本身），
 * 防止思考文本中提及的 <UpdateVariable>、<标签触发>、<tableEdit> 等标签在提取或排除规则中发生跨区误匹配。
 * 支持思考块内部出现同名标签嵌套示例（如 `<thinking>...</thinking>`）或未加反引号的同标签提及，避免提前闭合漏剥后续标签。
 */
export function stripAngleBracketsInsideThinkingBlocks_ACU(text: string): string {
  const source = String(text ?? '');
  if (!source) return source;

  let result = '';
  let cursor = 0;
  THINKING_OPEN_TAG_RE_ACU.lastIndex = 0;

  while (cursor < source.length) {
    THINKING_OPEN_TAG_RE_ACU.lastIndex = cursor;
    const openMatch = THINKING_OPEN_TAG_RE_ACU.exec(source);
    if (!openMatch) {
      result += source.slice(cursor);
      break;
    }

    const openStart = openMatch.index;
    const openEnd = THINKING_OPEN_TAG_RE_ACU.lastIndex;
    if (isInsideInlineBackticksOnLine_ACU(source, openStart, openEnd)) {
      result += source.slice(cursor, openEnd);
      cursor = openEnd;
      continue;
    }

    const tagName = openMatch[1].toLowerCase();
    const tokens = collectSameTagBareTokens_ACU(source, tagName, openEnd);

    let depth = 1;
    let matchedClose: ThinkingTagToken_ACU | null = null;
    let fallbackClose: ThinkingTagToken_ACU | null = null;
    let minPositiveDepth = Infinity;

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type === 'open') {
        depth++;
      } else {
        depth--;
        if (depth === 0) {
          matchedClose = token;
          while (i + 1 < tokens.length && tokens[i + 1].type === 'close') {
            i++;
            matchedClose = tokens[i];
          }
          break;
        }
        if (depth > 0 && depth < minPositiveDepth) {
          minPositiveDepth = depth;
          fallbackClose = token;
        }
      }
    }

    const finalClose = matchedClose ?? fallbackClose;
    if (!finalClose) {
      result += source.slice(cursor, openEnd);
      cursor = openEnd;
      continue;
    }

    result += source.slice(cursor, openEnd);
    result += stripAllAngleBrackets_ACU(source.slice(openEnd, finalClose.start));
    result += source.slice(finalClose.start, finalClose.end);
    cursor = finalClose.end;
  }

  return result;
}
