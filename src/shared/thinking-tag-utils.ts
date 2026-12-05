const THINKING_BLOCK_RE_ACU = /(<(think|thinking|thought)(?:\s[^<>]*)?(?<!\/)>)([\s\S]*?)(<\/\2\s*>)/gi;

/**
 * 剥离 <think> / <thinking> / <thought> 闭合思考块内部标签的尖括号（保留外层思考标签本身），
 * 防止思考文本中提及的 <UpdateVariable>、<标签触发>、<tableEdit> 等标签在提取或排除规则中发生跨区误匹配。
 */
export function stripAngleBracketsInsideThinkingBlocks_ACU(text: string): string {
  const source = String(text ?? '');
  if (!source) return source;
  return source.replace(
    THINKING_BLOCK_RE_ACU,
    (_full, openTag: string, _tagName: string, inner: string, closeTag: string) => {
      let cleanedInner = inner;
      while (/<[^<>]*?>/.test(cleanedInner)) {
        cleanedInner = cleanedInner.replace(/<([^<>]*?)>/g, '$1');
      }
      return `${openTag}${cleanedInner}${closeTag}`;
    },
  );
}
