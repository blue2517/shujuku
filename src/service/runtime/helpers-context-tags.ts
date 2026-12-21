/**
 * service/runtime/helpers-context-tags.ts — 上下文标签提取/过滤
 * 从 helpers-remaining.ts 拆出
 */
import { DEFAULT_PLOT_SETTINGS_ACU } from "../../shared/defaults-json.js";
import {
  normalizeExcludeRules_ACU,
  normalizeExtractRules_ACU,
} from "../../shared/utils";
import { stripAngleBracketsInsideThinkingBlocks_ACU } from "../../shared/thinking-tag-utils";

export { stripAngleBracketsInsideThinkingBlocks_ACU };

function extractContextTags_ACU(
  text: string,
  tagNames: string[],
  excludeUserMessages = false,
) {
  if (!text || !tagNames || tagNames.length === 0) {
    return text;
  }

  let result = text;

  // 如果排除用户消息，则需要按行处理
  if (excludeUserMessages) {
    const lines = result.split("\n");
    const processedLines = lines.map((line: string) => {
      // 检查是否是用户消息行（通常以特定格式标识）
      if (
        line.includes("[User]") ||
        line.includes("User:") ||
        line.includes("用户:")
      ) {
        return line; // 用户消息不处理
      }
      // 对非用户消息行进行标签提取
      return extractTagsFromLine(line, tagNames);
    });
    result = processedLines.join("\n");
  } else {
    result = extractTagsFromLine(result, tagNames);
  }

  return result;
}

// 辅助函数：从单行文本中提取标签内容
function extractTagsFromLine(text: string, tagNames: string[]) {
  if (!text || !tagNames || tagNames.length === 0) {
    return text;
  }

  let result = text;
  const extractedParts: string[] = [];

  tagNames.forEach((tagName: string) => {
    const content = extractLastTagContent(text, tagName);
    if (content !== null) {
      extractedParts.push(`<${tagName}>${content}</${tagName}>`);
    }
  });

  if (extractedParts.length > 0) {
    result = extractedParts.join("\n\n");
  }

  return result;
}

// 辅助函数：提取文本中最后一个指定标签的内容
function extractLastTagContent(text: string, tagName: string) {
  if (!text || !tagName) return null;
  const lower = text.toLowerCase();
  const open = `<${tagName.toLowerCase()}>`;
  const close = `</${tagName.toLowerCase()}>`;

  const closeIdx = lower.lastIndexOf(close);
  if (closeIdx === -1) return null;

  const openIdx = lower.lastIndexOf(open, closeIdx);
  if (openIdx === -1) return null;

  const contentStart = openIdx + open.length;
  const content = text.slice(contentStart, closeIdx);
  return content;
}

export function getDefaultPlotContextExtractRules_ACU() {
  return normalizeExtractRules_ACU(
    DEFAULT_PLOT_SETTINGS_ACU.contextExtractRules,
    DEFAULT_PLOT_SETTINGS_ACU.contextExtractTags || "",
  );
}

export function getDefaultPlotContextExcludeRules_ACU() {
  return normalizeExcludeRules_ACU(
    DEFAULT_PLOT_SETTINGS_ACU.contextExcludeRules,
    DEFAULT_PLOT_SETTINGS_ACU.contextExcludeTags || "",
  );
}

function removeMatchedBoundaries_ACU(
  text: string,
  startBoundary: string,
  endBoundary: string,
) {
  let source = String(text ?? "");
  const start = String(startBoundary || "");
  const end = String(endBoundary || "");
  if (!source || !start || !end) return source;

  const lowerStart = start.toLowerCase();
  const lowerEnd = end.toLowerCase();

  while (true) {
    const lowerSource = source.toLowerCase();
    const startIdx = lowerSource.indexOf(lowerStart);
    if (startIdx === -1) break;

    const endIdx = lowerSource.indexOf(lowerEnd, startIdx + start.length);
    if (endIdx === -1) break;

    const removeTo = endIdx + end.length;
    if (removeTo <= startIdx) break;

    source = source.slice(0, startIdx) + source.slice(removeTo);
  }

  return source;
}

function removeLastMatchedBoundary_ACU(
  text: string,
  startBoundary: string,
  endBoundary: string,
) {
  return removeMatchedBoundaries_ACU(text, startBoundary, endBoundary);
}

export function applyExcludeRulesToText_ACU(
  text: string,
  { excludeRules = [] as any[], excludeTags = "" } = {},
) {
  let result = String(text ?? "");
  const rules = normalizeExcludeRules_ACU(excludeRules, excludeTags);
  if (!result || rules.length === 0) return result;

  result = stripAngleBracketsInsideThinkingBlocks_ACU(result);
  rules.forEach((rule) => {
    result = removeMatchedBoundaries_ACU(result, rule.start, rule.end);
  });

  return result.replace(/\n{3,}/g, "\n\n").trim();
}

function extractLastMatchedBoundary_ACU(
  text: string,
  startBoundary: string,
  endBoundary: string,
) {
  const source = String(text ?? "");
  const start = String(startBoundary || "");
  const end = String(endBoundary || "");
  if (!source || !start || !end) return null;

  const lowerSource = source.toLowerCase();
  const lowerStart = start.toLowerCase();
  const lowerEnd = end.toLowerCase();

  const endIdx = lowerSource.lastIndexOf(lowerEnd);
  if (endIdx === -1) return null;
  const startIdx = lowerSource.lastIndexOf(lowerStart, Math.max(0, endIdx - 1));
  if (startIdx === -1) return null;

  const rangeEnd = endIdx + end.length;
  if (rangeEnd <= startIdx) return null;
  return source.slice(startIdx, rangeEnd);
}

function applyExtractRulesToText_ACU(
  text: string,
  { extractRules = [] as any[], extractTags = "" } = {},
) {
  const source = String(text ?? "");
  const rules = normalizeExtractRules_ACU(extractRules, extractTags);
  if (!source || rules.length === 0) return source;

  const sanitizedSource = stripAngleBracketsInsideThinkingBlocks_ACU(source);
  const parts: string[] = [];
  rules.forEach((rule: any) => {
    const matched = extractLastMatchedBoundary_ACU(
      sanitizedSource,
      rule.start,
      rule.end,
    );
    if (matched !== null) parts.push(matched);
  });
  if (parts.length === 0) return sanitizedSource;
  return parts.join("\n\n");
}

export function applyContextTagFilters_ACU(
  text: string,
  {
    extractTags = "",
    extractRules = [] as any[],
    excludeTags = "",
    excludeRules = [] as any[],
  } = {},
) {
  let result = String(text ?? "");
  result = applyExtractRulesToText_ACU(result, { extractRules, extractTags });
  result = applyExcludeRulesToText_ACU(result, { excludeRules, excludeTags });
  return result;
}

/**
 * 复用当前剧情推进预设的上下文标签筛选规则（提取 + 排除）清洗 AI 回复文本。
 * 仅用于 AI 回复，切勿对包含剧情推进指令的本轮用户输入调用。
 */
export function applyPlotPresetContextTagFilters_ACU(
  text: string,
  plotSettings?: Record<string, any> | null,
): string {
  const source = String(text ?? "");
  if (!source) return "";
  const effectivePlotSettings = {
    ...DEFAULT_PLOT_SETTINGS_ACU,
    ...(plotSettings && typeof plotSettings === "object" ? plotSettings : {}),
  };
  const extractTags = String(effectivePlotSettings.contextExtractTags || "").trim();
  const extractRules = normalizeExtractRules_ACU(
    effectivePlotSettings.contextExtractRules,
    extractTags,
  );
  const excludeTags = String(effectivePlotSettings.contextExcludeTags || "").trim();
  const excludeRules = normalizeExcludeRules_ACU(
    effectivePlotSettings.contextExcludeRules,
    excludeTags,
  );
  if (
    !extractTags &&
    extractRules.length === 0 &&
    !excludeTags &&
    excludeRules.length === 0
  ) {
    return source;
  }
  return applyContextTagFilters_ACU(source, {
    extractTags,
    extractRules,
    excludeTags,
    excludeRules,
  });
}
