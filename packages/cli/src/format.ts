import pc from "picocolors";

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(value < 10 ? 2 : 1)} ${units[unitIndex]}`;
}

/** Prints an aligned `key  value` block, e.g. for a single created/fetched resource. */
export function printKeyValue(record: Record<string, unknown>): void {
  const keys = Object.keys(record);
  const width = Math.max(0, ...keys.map((k) => k.length));
  for (const key of keys) {
    console.log(`  ${pc.dim(key.padEnd(width))}  ${String(record[key])}`);
  }
}

// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, "");
}

function padVisible(cell: string, width: number): string {
  const visibleLength = stripAnsi(cell).length;
  return cell + " ".repeat(Math.max(0, width - visibleLength));
}

/** Prints a simple column-aligned table (headers colored bold, values left as given). */
export function printTable(headers: string[], rows: string[][]): void {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => stripAnsi(row[i] ?? "").length)),
  );
  const renderRow = (cells: string[]) => cells.map((cell, i) => padVisible(cell, widths[i])).join("  ");
  console.log(pc.bold(renderRow(headers)));
  for (const row of rows) console.log(renderRow(row));
}

export function statusColor(status: string): string {
  switch (status) {
    case "active":
      return pc.green(status);
    case "paused":
      return pc.yellow(status);
    case "rolled_back":
      return pc.red(status);
    case "disabled":
      return pc.dim(status);
    case "pending_approval":
      return pc.cyan(status);
    default:
      return status;
  }
}
