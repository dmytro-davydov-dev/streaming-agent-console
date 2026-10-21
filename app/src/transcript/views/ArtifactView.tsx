import { memo, useState } from "react";

import type { ArtifactRecord } from "../model";

import { isRecord } from "../decode";

const PREVIEW_ROWS = 25;

type Props = { artifact: ArtifactRecord | null; artifactId: string; qa?: boolean };

/** One artifact at its place in the transcript. `qa` marks it as a transcript message in its own right. */
export const ArtifactView = memo(function ArtifactView({ artifact, artifactId, qa = false }: Props) {
  const marker = qa ? { "data-qa": "msg-v2" } : {};
  if (!artifact) {
    return (
      <div {...marker} className="rounded-md border border-dashed border-neutral-300 px-3 py-2 text-xs text-neutral-500">
        Artifact <code>{artifactId}</code> was referenced but never delivered.
      </div>
    );
  }
  switch (artifact.type) {
    case "table":
      return (
        <div {...marker}>
          <TableArtifact columns={artifact.columns} />
        </div>
      );
    case "file":
      return (
        <div {...marker}>
          <FileCard name={artifact.fileName} size={artifact.fileSize} type={artifact.fileType} />
        </div>
      );
    case "chart":
      return (
        <div {...marker}>
          <ChartPlaceholder data={artifact.data} layout={artifact.layout} />
        </div>
      );
    case "unsupported":
      return (
        <div {...marker} className="rounded-md border border-dashed border-neutral-300 px-3 py-2 text-xs text-neutral-500">
          Unsupported artifact type <code>{artifact.wireType}</code> — not shown.
        </div>
      );
  }
});

/** Columns arrive column-major and may be uneven; short columns pad with blank cells. */
function TableArtifact({ columns }: { columns: Record<string, unknown[]> }) {
  const [expanded, setExpanded] = useState(false);
  const names = Object.keys(columns);
  const rowCount = Math.max(0, ...names.map((name) => columns[name].length));
  const shown = expanded ? rowCount : Math.min(rowCount, PREVIEW_ROWS);

  if (names.length === 0) {
    return <p className="text-xs text-neutral-500">Empty table.</p>;
  }
  return (
    <figure className="overflow-hidden rounded-md border border-neutral-200 bg-white">
      <div className="max-h-[28rem] overflow-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-neutral-50">
            <tr>
              {names.map((name) => (
                <th className="border-b border-neutral-200 px-3 py-2 font-semibold whitespace-nowrap" key={name} scope="col">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: shown }, (_, row) => (
              <tr className="odd:bg-white even:bg-neutral-50/60" key={row}>
                {names.map((name) => (
                  <td className="border-b border-neutral-100 px-3 py-1.5 align-top tabular-nums" key={name}>
                    {formatCell(columns[name][row])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="flex items-center justify-between border-t border-neutral-200 px-3 py-1.5 text-xs text-neutral-500">
        <span>
          {rowCount} {rowCount === 1 ? "row" : "rows"} × {names.length} {names.length === 1 ? "column" : "columns"}
        </span>
        {rowCount > PREVIEW_ROWS && (
          <button className="font-medium text-neutral-700 hover:underline" onClick={() => setExpanded(!expanded)} type="button">
            {expanded ? "Show fewer" : `Show all ${rowCount}`}
          </button>
        )}
      </figcaption>
    </figure>
  );
}

function formatCell(value: unknown): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "number") {
    return Number.isInteger(value) ? value.toLocaleString() : value.toLocaleString(undefined, { maximumFractionDigits: 4 });
  }
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function FileCard({ name, size, type }: { name: string; size: number | null | undefined; type: string | null | undefined }) {
  const details = [type, size !== null && size !== undefined ? formatBytes(size) : null].filter(Boolean).join(" · ");
  return (
    <div className="inline-flex max-w-full items-center gap-3 rounded-md border border-neutral-200 bg-white px-3 py-2">
      <span aria-hidden className="grid h-8 w-8 shrink-0 place-items-center rounded bg-neutral-100 text-[10px] font-semibold text-neutral-600 uppercase">
        {extension(name)}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">{name}</span>
        {details && <span className="block truncate text-xs text-neutral-500">{details}</span>}
      </span>
    </div>
  );
}

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= 5 ? name.slice(dot + 1) : "file";
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Charts are a labelled placeholder (permitted by the brief): title and series, no plot. */
function ChartPlaceholder({ data, layout }: { data: unknown[]; layout: Record<string, unknown> }) {
  const title = chartTitle(layout.title);
  const series = data.map((trace, index) =>
    isRecord(trace) && typeof trace.name === "string" ? trace.name : `Series ${index + 1}`,
  );
  const kinds = [...new Set(data.map((trace) => (isRecord(trace) && typeof trace.type === "string" ? trace.type : null)))].filter(
    (kind): kind is string => kind !== null,
  );
  return (
    <figure
      aria-label={`Chart: ${title ?? "untitled"}`}
      className="rounded-md border border-dashed border-neutral-300 bg-neutral-50 px-4 py-5"
      role="img"
    >
      <figcaption className="text-sm font-medium">{title ?? "Untitled chart"}</figcaption>
      <p className="mt-1 text-xs text-neutral-500">
        Chart preview not rendered{kinds.length > 0 ? ` (${kinds.join(", ")})` : ""} · {series.length} series
        {series.length > 0 && `: ${series.slice(0, 6).join(", ")}${series.length > 6 ? ", …" : ""}`}
      </p>
    </figure>
  );
}

function chartTitle(title: unknown): string | null {
  if (typeof title === "string") {
    return title;
  }
  return isRecord(title) && typeof title.text === "string" ? title.text : null;
}
