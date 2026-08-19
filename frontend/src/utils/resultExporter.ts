/**
 * Result exporter - 查询结果导出器.
 *
 * 导出被建模为一条三阶段的小流水线，每一段都是独立可测的纯函数
 * （最后一个阶段除外，它负责副作用）：
 *
 *   resolveDataset(result)  ->  确认并取出待导出的结果集
 *   serializeResult(...)    ->  把结果集序列化为 CSV / JSON 文本
 *   saveToLocal(...)        ->  生成 Blob 并驱动浏览器保存文件
 *
 * 入口 `runResultExport` 负责把三个阶段串起来，并把执行摘要返回给调用方
 * （工具栏按钮与 AI 助手"查查"共用这一份逻辑）。
 */

import { QueryResult } from "../types/query";

/** 支持的导出种类。 */
export type ExportKind = "csv" | "json";

/** 一次成功导出的摘要信息。 */
export interface ExportSummary {
  /** 最终生成的文件名（含扩展名）。 */
  file: string;
  /** 导出的数据行数。 */
  rows: number;
  /** 导出种类。 */
  kind: ExportKind;
}

/** 各导出种类对应的 MIME 类型。 */
const MIME_BY_KIND: Record<ExportKind, string> = {
  csv: "text/csv",
  json: "application/json",
};

/**
 * 阶段一 · 取结果集：校验并返回待导出的数据。
 * 结果集为空（或尚未执行过查询）时抛出明确异常，由调用方决定如何提示。
 */
export function resolveDataset(
  result: QueryResult | null | undefined
): QueryResult {
  if (!result || !Array.isArray(result.rows)) {
    throw new Error("还没有可导出的查询结果");
  }
  return result;
}

/**
 * 阶段二 · 序列化：把结果集转成目标格式的文本。
 * - csv ：带 UTF-8 BOM（Excel 直接打开不乱码），所有字段统一加引号转义；
 * - json：输出包含导出时间与列信息的结构化对象，便于留档比对。
 */
export function serializeResult(result: QueryResult, kind: ExportKind): string {
  const headers = result.columns.map((col) => col.name);

  if (kind === "json") {
    const payload = {
      exportedAt: new Date().toISOString(),
      columns: headers,
      rowCount: result.rowCount,
      rows: result.rows,
    };
    return JSON.stringify(payload, null, 2);
  }

  const escape = (value: unknown): string => {
    if (value === null || value === undefined) return "";
    return `"${String(value).replace(/"/g, '""')}"`;
  };

  const body = [
    headers.map(escape).join(","),
    ...result.rows.map((row) => headers.map((h) => escape(row[h])).join(",")),
  ].join("\r\n");

  // ﻿ 即 UTF-8 BOM，保证 Excel 识别编码
  return `﻿${body}`;
}

/**
 * 阶段三 · 保存文件：构造 Blob 并触发浏览器下载，随后立即释放对象 URL。
 */
export function saveToLocal(
  text: string,
  file: string,
  mimeType: string
): void {
  const blob = new Blob([text], { type: `${mimeType};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * 生成导出文件名，形如 `query_export_interview_db_20260805_093000.csv`。
 * 时间戳取本地时间并压成紧凑数字串，避免 Windows 文件名里出现冒号。
 */
export function composeExportFilename(
  databaseName: string,
  kind: ExportKind
): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `query_export_${databaseName || "db"}_${stamp}.${kind}`;
}

/**
 * 串联三个阶段完成一次导出，返回摘要。
 * 任何阶段失败都会向上抛错，调用方可据此向用户展示失败原因。
 */
export function runResultExport(
  result: QueryResult | null | undefined,
  databaseName: string,
  kind: ExportKind
): ExportSummary {
  const dataset = resolveDataset(result);
  const text = serializeResult(dataset, kind);
  const file = composeExportFilename(databaseName, kind);
  saveToLocal(text, file, MIME_BY_KIND[kind]);
  return { file, rows: dataset.rowCount, kind };
}
