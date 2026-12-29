/**
 * service/runtime/plot-runtime/plot-data-format.ts
 * 剧情推进 — 表格数据格式化（LLM 可读文本 / 大纲表 / 纪要索引）
 * 从 helpers-plot-runtime.ts 拆出（L26-L219）
 */
import { logDebug_ACU, logError_ACU, logWarn_ACU } from '../../../shared/utils';
import { getCharLorebooks_ACU } from '../../../data/gateways/character-gateway';
import { getLorebookEntries_ACU } from '../../../data/gateways/worldbook-gateway';
import { getIsolationPrefix_ACU } from '../../worldbook/injection-engine';

  export function formatTableDataForLLM_ACU(jsonData: any) {
    if (!jsonData || typeof jsonData !== 'object' || Object.keys(jsonData).length === 0) {
      return '当前无任何可用的表格数据。';
    }

    let output = '以下是当前角色聊天记录中，由st-memory-enhancement插件保存的全部表格数据：\n';

    for (const sheetId in jsonData) {
      if (Object.prototype.hasOwnProperty.call(jsonData, sheetId)) {
        const sheet = jsonData[sheetId];
        if (sheet && sheet.name && sheet.content && sheet.content.length > 1) {
          output += `\n## 表格: ${sheet.name}\n`;
          const headers = sheet.content[0].slice(1);
          const rows = sheet.content.slice(1);

          rows.forEach((row: any, rowIndex: number) => {
            const rowData = row.slice(1);
            let rowOutput = '';
            let hasContent = false;
            headers.forEach((header: any, index: number) => {
              const cellValue = rowData[index];
              if (cellValue !== null && cellValue !== undefined && String(cellValue).trim() !== '') {
                rowOutput += `  - ${header}: ${cellValue}\n`;
                hasContent = true;
              }
            });

            if (hasContent) {
              output += `\n### ${sheet.name} - 第 ${rowIndex + 1} 条记录\n${rowOutput}`;
            }
          });
        }
      }
    }
    output += '\n--- 表格数据结束 ---\n';
    return output;
  }

  /** 从世界书获取"纪要索引"条目内容（用于$5优先替换） */
  export async function getSummaryIndexContentForPlot_ACU(plotSettings: any) {
    try {
      const plotCfg = plotSettings?.plotWorldbookConfig;
      const worldbookSource = plotCfg?.source || 'character';
      let bookNames: string[] = [];
      
      if (worldbookSource === 'manual' && Array.isArray(plotCfg?.manualSelection) && plotCfg.manualSelection.length) {
        bookNames = plotCfg.manualSelection;
      } else {
        try {
          const charLorebooks = await getCharLorebooks_ACU({ type: 'all' });
          if (charLorebooks.primary) bookNames.push(charLorebooks.primary);
          if (charLorebooks.secondary) bookNames.push(charLorebooks.secondary);
          if (Array.isArray(charLorebooks.additional)) bookNames.push(...charLorebooks.additional);
        } catch (e) {
          return null;
        }
      }
      bookNames = [...new Set(bookNames.map((name: any) => String(name || '').trim()).filter(Boolean))];
      
      const isoPrefix = getIsolationPrefix_ACU();
      const baseComment = 'TavernDB-ACU-CustomExport-纪要索引';
      const targetComment = isoPrefix + baseComment;
      
      for (const bookName of bookNames) {
        try {
          const entries = await getLorebookEntries_ACU(bookName);
          const indexEntry = entries?.find((entry: any) => {
            const comment = String(entry?.comment || '').trim();
            return comment === targetComment || comment.endsWith(baseComment);
          });
          if (indexEntry?.content) {
            logDebug_ACU('[剧情推进] $5 从世界书纪要索引条目获取成功' + (indexEntry.enabled ? '' : '(条目已禁用)'));
            return indexEntry.content;
          }
        } catch (e) {
          continue;
        }
      }
      return null;
    } catch (error) {
      logError_ACU('[剧情推进] 获取纪要索引条目失败:', error);
      return null;
    }
  }

  /** [剧情推进专用] $5 只注入"总体大纲"表（含表头） */
  export function formatOutlineTableForPlot_ACU(
    allTablesJson: any,
    options: { excludeRecentCount?: number; excludeIndexCodes?: string[] } = {},
  ) {
    try {
      if (!allTablesJson || typeof allTablesJson !== 'object') {
        return '总体大纲表：未获取到表格数据。';
      }
      const sheets: any[] = Object.values(allTablesJson).filter((x: any) => x && typeof x === 'object' && x.name && x.content);
      const outline = sheets.find(s => String(s.name || '').trim() === '总体大纲');
      if (!outline || !Array.isArray(outline.content) || outline.content.length === 0) {
        return '总体大纲表：未找到该表或表结构为空。';
      }

      const headerRow = Array.isArray(outline.content[0]) ? outline.content[0] : [];
      const headers = headerRow.slice(1).map((h: any) => String(h ?? '').trim()).filter(Boolean);
      let out = `## 表格: 总体大纲\n`;
      out += headers.length ? `Columns: ${headers.join(', ')}\n` : 'Columns: (无表头)\n';

      const allRows = outline.content.slice(1).filter((r: any) => Array.isArray(r));
      const excludeCodeSet = new Set(
        (Array.isArray(options?.excludeIndexCodes) ? options.excludeIndexCodes : [])
          .map(code => String(code ?? '').trim().toUpperCase())
          .filter(Boolean),
      );
      const excludeRecentCount = Math.max(0, Math.floor(Number(options?.excludeRecentCount) || 0));
      let rows = allRows;
      if (excludeCodeSet.size > 0) {
        rows = allRows.filter((row: any) => !row.slice(1).some((cell: any) => excludeCodeSet.has(String(cell ?? '').trim().toUpperCase())));
      } else if (excludeRecentCount > 0) {
        rows = allRows.slice(0, Math.max(0, allRows.length - excludeRecentCount));
      }
      if (rows.length === 0) {
        out += '(无数据行)\n';
        return out;
      }

      rows.forEach((row: any, idx: number) => {
        const cells = row.slice(1);
        const parts: string[] = [];
        for (let i = 0; i < headers.length; i++) {
          const v = cells[i];
          if (v !== null && v !== undefined && String(v).trim() !== '') {
            parts.push(`${headers[i]}: ${String(v)}`);
          }
        }
        out += parts.length ? `- [${idx}] ${parts.join(' | ')}\n` : `- [${idx}] (空行)\n`;
      });
      return out;
    } catch (e) {
      return '总体大纲表：格式化时发生错误。';
    }
  }

  /** [剧情推进专用] $5 从纪要表本地数据读取概要和编码索引两列 */
  export function formatSummaryIndexForPlot_ACU(
    allTablesJson: any,
    options: { excludeRecentCount?: number; excludeIndexCodes?: string[] } = {},
  ) {
    try {
      if (!allTablesJson || typeof allTablesJson !== 'object') {
        logDebug_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 未获取到表格数据');
        return { success: false, content: '纪要索引：未获取到表格数据。' };
      }
      const sheets: any[] = Object.values(allTablesJson).filter((x: any) => x && typeof x === 'object' && x.name && x.content);
      const summaryTable = sheets.find(s => {
        const name = String(s.name || '').trim();
        return name === '纪要表' || name === '总结表';
      });
      
      if (!summaryTable) {
        logDebug_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 未找到纪要表，可用表格:', sheets.map(s => s.name));
        return { success: false, content: '纪要索引：未找到纪要表。' };
      }
      
      if (!Array.isArray(summaryTable.content) || summaryTable.content.length <= 1) {
        logDebug_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 纪要表为空，content长度:', summaryTable.content?.length);
        return { success: false, content: '纪要索引：纪要表为空。' };
      }

      const headerRow = Array.isArray(summaryTable.content[0]) ? summaryTable.content[0] : [];
      logDebug_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 纪要表表头:', JSON.stringify(headerRow));
      
      const summaryColIdx = headerRow.findIndex((h: any) => {
        const name = String(h ?? '').trim();
        return name === '概览' || name === '概要';
      });
      const indexColIdx = headerRow.findIndex((h: any) => String(h ?? '').trim() === '编码索引');
      
      if (summaryColIdx === -1 || indexColIdx === -1) {
        logWarn_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 未找到概要列或编码索引列，概要列索引=', summaryColIdx, ', 编码索引列索引=', indexColIdx);
        return { success: false, content: '纪要索引：未找到概要列或编码索引列。' };
      }

      let out = `## 表格: 纪要索引\n`;
      out += `Columns: 概要, 编码索引\n`;

      const allRows = summaryTable.content.slice(1).filter((r: any) => Array.isArray(r));
      const excludeCodeSet = new Set(
        (Array.isArray(options?.excludeIndexCodes) ? options.excludeIndexCodes : [])
          .map(code => String(code ?? '').trim().toUpperCase())
          .filter(Boolean),
      );
      const excludeRecentCount = Math.max(0, Math.floor(Number(options?.excludeRecentCount) || 0));
      let rows = allRows;
      if (excludeCodeSet.size > 0) {
        rows = allRows.filter((row: any) => !excludeCodeSet.has(String(row[indexColIdx] ?? '').trim().toUpperCase()));
      } else if (excludeRecentCount > 0) {
        rows = allRows.slice(0, Math.max(0, allRows.length - excludeRecentCount));
      }
      if (rows.length === 0) {
        out += '(无数据行)\n';
        return { success: true, content: out };
      }

      rows.forEach((row: any, idx: number) => {
        const summary = row[summaryColIdx] ? String(row[summaryColIdx]).trim() : '';
        const indexCode = row[indexColIdx] ? String(row[indexColIdx]).trim() : '';
        if (summary || indexCode) {
          out += `- [${idx}] 概要: ${summary} | 编码索引: ${indexCode}\n`;
        }
      });
      logDebug_ACU('[剧情推进] formatSummaryIndexForPlot_ACU: 成功生成纪要索引，行数=', rows.length);
      return { success: true, content: out };
    } catch (e) {
      logError_ACU('[剧情推进] 格式化纪要索引时出错:', e);
      return { success: false, content: '纪要索引：格式化时发生错误。' };
    }
  }

  function resolvePlotSummaryColumnIndex_ACU(headerRow: any[], columnName: string): number {
    const target = String(columnName ?? '').trim();
    if (!target) return -1;
    const exactIdx = headerRow.findIndex((h: any, index: number) => index > 0 && String(h ?? '').trim() === target);
    if (exactIdx >= 0) return exactIdx;
    const summaryAliases = ['概览', '概要', '概述', '摘要'];
    if (summaryAliases.includes(target)) {
      return headerRow.findIndex((h: any, index: number) => index > 0 && summaryAliases.includes(String(h ?? '').trim()));
    }
    return -1;
  }

  /**
   * [剧情推进专用] 按指定编码列表与指定列从纪要表投影内容给推进 AI（不写回世界书常驻条目）。
   */
  export function formatSummaryRowsForPlotByColumns_ACU(
    allTablesJson: any,
    options: { columns?: string[]; filterIndexCodes?: string[] | null; excludeRecentCount?: number; excludeIndexCodes?: string[] } = {},
  ): { success: boolean; content: string; rowCount: number } {
    try {
      if (!allTablesJson || typeof allTablesJson !== 'object') {
        return { success: false, content: '纪要索引：未获取到表格数据。', rowCount: 0 };
      }
      const sheets: any[] = Object.values(allTablesJson).filter((x: any) => x && typeof x === 'object' && x.name && x.content);
      const summaryTable = sheets.find(s => {
        const name = String(s.name || '').trim();
        return name === '纪要表' || name === '总结表';
      });
      if (!summaryTable || !Array.isArray(summaryTable.content) || summaryTable.content.length <= 1) {
        return { success: false, content: '纪要索引：未找到纪要表或纪要表为空。', rowCount: 0 };
      }

      const headerRow = Array.isArray(summaryTable.content[0]) ? summaryTable.content[0] : [];
      const indexColIdx = headerRow.findIndex((h: any) => String(h ?? '').trim() === '编码索引');
      if (indexColIdx === -1) {
        return { success: false, content: '纪要索引：未找到编码索引列。', rowCount: 0 };
      }

      const requestedCols = Array.isArray(options.columns)
        ? Array.from(new Set(options.columns.map(c => String(c ?? '').trim()).filter(Boolean)))
        : [];
      const resolvedCols = requestedCols
        .map(colName => ({ colName, colIdx: resolvePlotSummaryColumnIndex_ACU(headerRow, colName) }))
        .filter(item => item.colIdx >= 0)
        .sort((a, b) => a.colIdx - b.colIdx);
      if (resolvedCols.length === 0) {
        return { success: false, content: '纪要索引：未匹配到所选注入列。', rowCount: 0 };
      }

      const filterSet = Array.isArray(options.filterIndexCodes)
        ? new Set(options.filterIndexCodes.map(code => String(code ?? '').trim()).filter(Boolean))
        : null;

      const allDataRows = summaryTable.content.slice(1).filter((r: any) => Array.isArray(r));
      const excludeCodeSet = new Set(
        (Array.isArray(options.excludeIndexCodes) ? options.excludeIndexCodes : [])
          .map(code => String(code ?? '').trim().toUpperCase())
          .filter(Boolean),
      );
      const excludeRecentCount = Math.max(0, Math.floor(Number(options.excludeRecentCount) || 0));
      const dataRows = (!filterSet && excludeCodeSet.size === 0 && excludeRecentCount > 0)
        ? allDataRows.slice(0, Math.max(0, allDataRows.length - excludeRecentCount))
        : allDataRows;
      const blocks: string[] = [];
      for (const row of dataRows) {
        const indexCode = String(row[indexColIdx] ?? '').trim();
        if (!indexCode) continue;
        if (excludeCodeSet.size > 0 && excludeCodeSet.has(indexCode.toUpperCase())) continue;
        if (filterSet && !filterSet.has(indexCode)) continue;

        const fieldLines: string[] = [];
        for (const { colName, colIdx } of resolvedCols) {
          if (colIdx === indexColIdx) continue;
          const val = String(row[colIdx] ?? '').trim();
          if (val) {
            fieldLines.push(`- ${colName}: ${val}`);
          }
        }
        if (fieldLines.length === 0 && !resolvedCols.some(item => item.colIdx === indexColIdx)) continue;
        blocks.push(fieldLines.length > 0 ? `### [${indexCode}]\n${fieldLines.join('\n')}` : `### [${indexCode}]`);
      }

      const header = `## 表格: 纪要索引（共 ${blocks.length} 条）`;
      const content = blocks.length > 0 ? `${header}\n\n${blocks.join('\n\n')}` : `${header}\n(无匹配数据行)`;
      return { success: true, content, rowCount: blocks.length };
    } catch (e) {
      logError_ACU('[剧情推进] 按列格式化纪要内容时出错:', e);
      return { success: false, content: '纪要索引：格式化时发生错误。', rowCount: 0 };
    }
  }

  /** [剧情推进专用] 从本地表格数据中提取全部有效的 AM 编码列表及记录总数 */
  export function extractAllAmCodesFromSummaryTable_ACU(allTablesJson: any): { totalCount: number; codes: string[]; foundTable: boolean } {
    if (!allTablesJson || typeof allTablesJson !== 'object') {
      return { totalCount: 0, codes: [], foundTable: false };
    }
    const sheets: any[] = Object.values(allTablesJson).filter((x: any) => x && typeof x === 'object' && x.name && Array.isArray(x.content));
    if (sheets.length === 0) {
      return { totalCount: 0, codes: [], foundTable: false };
    }

    const targetNames = ['纪要表', '总结表', '总体大纲', '大纲表', '纪要'];
    let summaryTable = sheets.find(s => targetNames.includes(String(s.name || '').trim()));

    if (!summaryTable) {
      summaryTable = sheets.find(s => {
        if (!Array.isArray(s.content) || s.content.length === 0) return false;
        const headers = Array.isArray(s.content[0]) ? s.content[0] : [];
        return headers.some((h: any) => {
          const name = String(h ?? '').trim();
          return name === '编码索引' || name === 'AM编码' || name === 'code_index';
        });
      });
    }

    if (!summaryTable || !Array.isArray(summaryTable.content) || summaryTable.content.length <= 1) {
      return { totalCount: 0, codes: [], foundTable: !!summaryTable };
    }

    const headerRow = Array.isArray(summaryTable.content[0]) ? summaryTable.content[0] : [];
    let indexColIdx = headerRow.findIndex((h: any) => {
      const name = String(h ?? '').trim();
      return name === '编码索引' || name === 'AM编码' || name === 'code_index' || name === '编码';
    });

    if (indexColIdx === -1) {
      const sampleRows = summaryTable.content.slice(1, 6);
      for (let c = 0; c < headerRow.length; c++) {
        if (sampleRows.some((r: any) => Array.isArray(r) && /^AM\d+/i.test(String(r[c] ?? '').trim()))) {
          indexColIdx = c;
          break;
        }
      }
    }

    if (indexColIdx === -1) {
      return { totalCount: 0, codes: [], foundTable: true };
    }

    const rows = summaryTable.content.slice(1).filter((r: any) => Array.isArray(r));
    const codes: string[] = [];
    rows.forEach((row: any) => {
      const rawVal = row[indexColIdx];
      if (rawVal !== null && rawVal !== undefined) {
        const code = String(rawVal).trim();
        if (code) {
          codes.push(code);
        }
      }
    });

    return { totalCount: rows.length, codes, foundTable: true };
  }

  /**
   * [剧情推进专用] 从世界书 Markdown 表格格式的纪要索引文本中排除最近 N 条数据行。
   * 若提供 excludeIndexCodes，则按编码精确剔除（幂等，避免重复排除）；否则按顺序剔除最后 N 条数据行。
   */
  export function excludeRecentRowsFromSummaryIndexContent_ACU(
    content: string,
    options: { excludeRecentCount?: number; excludeIndexCodes?: string[] } = {},
  ): string {
    if (typeof content !== 'string' || !content.trim()) return content;
    const excludeRecentCount = Math.max(0, Math.floor(Number(options.excludeRecentCount) || 0));
    const excludeCodeSet = new Set(
      (Array.isArray(options.excludeIndexCodes) ? options.excludeIndexCodes : [])
        .map(code => String(code ?? '').trim().toUpperCase())
        .filter(Boolean),
    );
    if (excludeRecentCount <= 0 && excludeCodeSet.size === 0) return content;

    const lines = content.split(/\r?\n/);
    const sepIdx = lines.findIndex(line => /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line));
    if (sepIdx === -1) return content;

    const dataRowIndices: number[] = [];
    for (let i = sepIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\|.*\|\s*$/.test(lines[i])) {
        dataRowIndices.push(i);
      } else {
        break;
      }
    }
    if (dataRowIndices.length === 0) return content;

    const dropIndices = new Set<number>();
    if (excludeCodeSet.size > 0) {
      for (const rowLineIdx of dataRowIndices) {
        const cells = lines[rowLineIdx].split('|').slice(1, -1).map(cell => cell.trim().toUpperCase());
        if (cells.some(cell => excludeCodeSet.has(cell))) {
          dropIndices.add(rowLineIdx);
        }
      }
    } else if (excludeRecentCount > 0) {
      const startDrop = Math.max(0, dataRowIndices.length - excludeRecentCount);
      for (let i = startDrop; i < dataRowIndices.length; i += 1) {
        dropIndices.add(dataRowIndices[i]);
      }
    }

    if (dropIndices.size === 0) return content;
    return lines.filter((_, idx) => !dropIndices.has(idx)).join('\n');
  }

  /** [剧情推进专用] 为跳过 AI 调用的直出任务构建模拟响应文本 */
  export function buildDirectRecallTaskResponse_ACU(
    codes: string[],
    task?: Record<string, any>,
    meta?: { totalCount?: number; excludedCount?: number },
  ): string {
    const codeListStr = codes.length > 0 ? codes.join(', ') : '';
    const extractTags = String(task?.extractTags || 'recall');
    const tagList = extractTags.split(',').map(t => t.trim().toLowerCase()).filter(Boolean);

    const excludedCount = Math.max(0, Math.floor(Number(meta?.excludedCount) || 0));
    const totalCount = meta?.totalCount !== undefined ? Number(meta.totalCount) : (codes.length + excludedCount);
    let response = excludedCount > 0
      ? `<thought>当前纪要总数(${totalCount})未超过召回阈值，已固定排除最新 ${excludedCount} 条，执行本地直出剩余 ${codes.length} 条编码。</thought>\n`
      : `<thought>当前纪要总数(${codes.length})未超过召回阈值，执行本地全量直出召回。</thought>\n`;
    if (tagList.includes('recall') || tagList.length === 0) {
      response += `<recall>\n${codeListStr}\n</recall>\n`;
    }
    if (tagList.includes('supplement')) {
      response += `<supplement>\n</supplement>\n`;
    }
    if (tagList.includes('match')) {
      response += `<match>\n</match>\n`;
    }
    return response.trim();
  }
