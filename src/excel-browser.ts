import ExcelJS from "exceljs";

export interface ParsedImportRow {
  fila: number;
  nombre: string;
  medida: string;
  costo: number;
  porcentaje: number;
  precio: number;
  stock: number;
  stock_minimo: number;
}

export interface ParsedImportError {
  fila: number;
  nombre: string;
  error: string;
}

function redondear100(n: number): number {
  return Math.round(n / 100) * 100;
}

function parseIntStrict(raw: unknown, label: string, minVal = 0): number {
  if (raw === null || raw === undefined || String(raw).trim() === "") {
    throw new Error(`${label} es obligatorio.`);
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) throw new Error(`${label} no es válido.`);
    const i = Math.round(raw);
    if (i < minVal) throw new Error(`${label} no puede ser menor que ${minVal}.`);
    return i;
  }
  const s = String(raw).trim().replace(/\./g, "").replace(",", ".");
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error(`${label} no es un número válido.`);
  const i = Math.round(n);
  if (i < minVal) throw new Error(`${label} no puede ser menor que ${minVal}.`);
  return i;
}

function parseFloatStrict(raw: unknown, label: string, minVal = 0): number {
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < minVal) {
      throw new Error(`${label} no es válido.`);
    }
    return raw;
  }
  const s = String(raw ?? "").trim().replace(",", ".");
  const n = Number(s);
  if (!Number.isFinite(n) || n < minVal) {
    throw new Error(`${label} no es válido.`);
  }
  return n;
}

function parseCsvLines(text: string): string[][] {
  const cleaned = text.replace(/^\uFEFF/, "");
  const lines = cleaned
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (!lines.length) return [];
  const sep = lines[0].includes(";") && !lines[0].includes(",") ? ";" : ",";
  return lines.map((line) => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === sep && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  });
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && v !== null) {
    if ("text" in v) return String((v as { text: unknown }).text ?? "").trim();
    if ("result" in v) return String((v as { result: unknown }).result ?? "").trim();
  }
  return String(v).trim();
}

export async function downloadProductTemplate(): Promise<void> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Productos");
  ws.addRow(["nombre", "medida", "costo", "porcentaje", "stock", "stock_minimo"]);
  ws.addRow(["Hierro 8 mm", "12 m", 28500, 30, 50, 10]);
  ws.addRow(["Caño estructural 40x40", "6 m · 1.6 mm", 62000, 30, 20, 5]);
  ws.getRow(1).font = { bold: true };
  ws.columns.forEach((col) => {
    col.width = 22;
  });
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "plantilla_productos_hierros_san_francisco.xlsx";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export async function parseProductImportFile(
  file: File,
  defaultPct: number,
  existingKeys: Set<string>
): Promise<{
  listos: ParsedImportRow[];
  existentes: Array<{ fila: number; nombre: string; medida: string }>;
  errores: ParsedImportError[];
  total_listos: number;
  total_existentes: number;
  total_errores: number;
}> {
  const nameLower = file.name.toLowerCase();
  let rows: unknown[][] = [];

  if (nameLower.endsWith(".xlsx")) {
    const wb = new ExcelJS.Workbook();
    const buf = await file.arrayBuffer();
    await wb.xlsx.load(buf);
    const ws = wb.worksheets[0];
    if (!ws) throw new Error("El archivo Excel no tiene hojas.");
    ws.eachRow((row) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      rows.push(vals);
    });
  } else if (nameLower.endsWith(".csv") || nameLower.endsWith(".txt")) {
    const txt = await file.text();
    rows = parseCsvLines(txt);
  } else {
    throw new Error("Formato no compatible. Usá un archivo .xlsx o .csv.");
  }

  if (rows.length < 2) {
    throw new Error("El archivo no tiene filas de productos para importar.");
  }

  const headers = rows[0].map((h) => cellText(h).toLowerCase());
  const idx = {
    nombre: headers.indexOf("nombre"),
    medida: headers.indexOf("medida"),
    costo: headers.indexOf("costo"),
    porcentaje: headers.indexOf("porcentaje"),
    stock: headers.indexOf("stock"),
    stock_minimo: headers.indexOf("stock_minimo"),
  };
  if (idx.nombre === -1 || idx.costo === -1) {
    throw new Error("El archivo debe tener al menos las columnas 'nombre' y 'costo'.");
  }

  const listos: ParsedImportRow[] = [];
  const existentes: Array<{ fila: number; nombre: string; medida: string }> = [];
  const errores: ParsedImportError[] = [];
  const seenInFile = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.every((c) => cellText(c) === "")) continue;
    const fila = i + 1;
    const nombre = cellText(r[idx.nombre]).slice(0, 140);
    const medida = idx.medida >= 0 ? cellText(r[idx.medida]).slice(0, 80) : "";
    try {
      if (!nombre) throw new Error("Falta el nombre.");
      const key = `${nombre.toLowerCase()}||${medida.toLowerCase()}`;
      if (existingKeys.has(key) || seenInFile.has(key)) {
        existentes.push({ fila, nombre, medida });
        continue;
      }
      const costo = parseIntStrict(r[idx.costo], "El costo", 0);
      const rawPct = idx.porcentaje >= 0 ? r[idx.porcentaje] : undefined;
      const porcentaje =
        rawPct === undefined || rawPct === null || cellText(rawPct) === ""
          ? defaultPct
          : parseFloatStrict(rawPct, "El porcentaje", 0);
      const rawStock = idx.stock >= 0 ? r[idx.stock] : undefined;
      const stock =
        rawStock === undefined || rawStock === null || cellText(rawStock) === ""
          ? 0
          : parseIntStrict(rawStock, "El stock", 0);
      const rawMin = idx.stock_minimo >= 0 ? r[idx.stock_minimo] : undefined;
      const stock_minimo =
        rawMin === undefined || rawMin === null || cellText(rawMin) === ""
          ? 0
          : parseIntStrict(rawMin, "El stock mínimo", 0);
      const precio = redondear100(costo * (1 + porcentaje / 100));
      seenInFile.add(key);
      listos.push({
        fila,
        nombre,
        medida,
        costo,
        porcentaje,
        precio,
        stock,
        stock_minimo,
      });
    } catch (err) {
      errores.push({
        fila,
        nombre: nombre || "(sin nombre)",
        error: err instanceof Error ? err.message : "Fila inválida",
      });
    }
  }

  return {
    listos,
    existentes,
    errores,
    total_listos: listos.length,
    total_existentes: existentes.length,
    total_errores: errores.length,
  };
}
