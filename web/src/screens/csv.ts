// Import CSV : colonnes reconnues en français ou en anglais (séparateur , ou ;).
export interface CsvRow {
  address: string;
  name: string;
  phone: string;
  note: string;
  lat: number | null;
  lon: number | null;
  start: string;
  end: string;
  priority: number;
}

function splitLine(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { out.push(cur.trim()); cur = ""; }
    else cur += c;
  }
  out.push(cur.trim());
  return out;
}

const ALIASES: Record<keyof CsvRow, string[]> = {
  address: ["adresse", "address", "addr", "rue"],
  name: ["nom", "name", "client", "customer"],
  phone: ["telephone", "téléphone", "tel", "tél", "phone"],
  note: ["note", "notes", "instructions", "commentaire"],
  lat: ["lat", "latitude"],
  lon: ["lon", "lng", "long", "longitude"],
  start: ["debut", "début", "start", "de", "from"],
  end: ["fin", "end", "a", "à", "to"],
  priority: ["priorite", "priorité", "priority"],
};

export function parseCsv(text: string): CsvRow[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = (lines[0].match(/;/g)?.length ?? 0) > (lines[0].match(/,/g)?.length ?? 0) ? ";" : ",";
  const header = splitLine(lines[0], sep).map((h) => h.toLowerCase());
  const col = (k: keyof CsvRow) => header.findIndex((h) => ALIASES[k].includes(h));
  const hasHeader = col("address") >= 0 || col("lat") >= 0;
  const idx = Object.fromEntries((Object.keys(ALIASES) as (keyof CsvRow)[]).map((k) => [k, hasHeader ? col(k) : k === "address" ? 0 : -1])) as Record<keyof CsvRow, number>;
  const rows = hasHeader ? lines.slice(1) : lines;
  return rows.map((l) => {
    const c = splitLine(l, sep);
    const get = (k: keyof CsvRow) => (idx[k] >= 0 ? c[idx[k]] ?? "" : "");
    const num = (k: keyof CsvRow) => {
      const v = parseFloat(get(k).replace(",", "."));
      return Number.isFinite(v) ? v : null;
    };
    const p = get("priority").toLowerCase();
    return {
      address: get("address"),
      name: get("name"),
      phone: get("phone"),
      note: get("note"),
      lat: num("lat"),
      lon: num("lon"),
      start: get("start"),
      end: get("end"),
      priority: /urg|2/.test(p) ? 2 : /haut|high|1|oui|yes/.test(p) ? 1 : 0,
    };
  }).filter((r) => r.address || (r.lat != null && r.lon != null));
}
