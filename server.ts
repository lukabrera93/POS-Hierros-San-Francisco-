import express, { Request, Response, NextFunction } from "express";
import multer from "multer";
import ExcelJS from "exceljs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync, backup } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const BASE = __dirname;
const DATA = path.join(BASE, "data");
const BACKUPS = path.join(BASE, "respaldos");
const STATIC_DIR = path.join(BASE, "static");

fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(BACKUPS, { recursive: true });

const DB_PATH = process.env.POS_DB
  ? path.resolve(BASE, process.env.POS_DB)
  : path.join(DATA, "pos.db");
const REDONDEO = 100; // los precios se redondean a multiplos de 100 Gs.

const keyFile = path.join(DATA, "secret.key");
if (!fs.existsSync(keyFile)) {
  fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), "utf8");
}
const SECRET_KEY = fs.readFileSync(keyFile, "utf8").trim();

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuarios(
 id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, usuario TEXT UNIQUE NOT NULL,
 clave_hash TEXT NOT NULL, rol TEXT NOT NULL DEFAULT 'administrador',
 activo INTEGER NOT NULL DEFAULT 1, creado_en TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS configuracion(clave TEXT PRIMARY KEY, valor TEXT);
CREATE TABLE IF NOT EXISTS productos(
 id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, medida TEXT NOT NULL DEFAULT '',
 costo_vigente INTEGER NOT NULL CHECK(costo_vigente>=0),
 porcentaje_ganancia REAL NOT NULL CHECK(porcentaje_ganancia>=0),
 precio_venta INTEGER NOT NULL,
 stock_actual INTEGER NOT NULL DEFAULT 0 CHECK(stock_actual>=0),
 stock_minimo INTEGER NOT NULL DEFAULT 0,
 activo INTEGER NOT NULL DEFAULT 1, creado_en TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS historial_costos_precios(
 id INTEGER PRIMARY KEY, producto_id INTEGER NOT NULL REFERENCES productos(id),
 fecha_hora TEXT NOT NULL, costo_anterior INTEGER, costo_nuevo INTEGER,
 precio_anterior INTEGER, precio_nuevo INTEGER, origen TEXT NOT NULL, usuario_id INTEGER);
CREATE TABLE IF NOT EXISTS proveedores(
 id INTEGER PRIMARY KEY, nombre TEXT UNIQUE NOT NULL, ruc TEXT, telefono TEXT, ciudad TEXT,
 activo INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS compras(
 id INTEGER PRIMARY KEY, fecha_hora TEXT NOT NULL, proveedor_id INTEGER REFERENCES proveedores(id),
 nro_comprobante TEXT, lugar_compra TEXT, total INTEGER NOT NULL, usuario_id INTEGER,
 estado TEXT NOT NULL DEFAULT 'registrada');
CREATE TABLE IF NOT EXISTS compras_detalle(
 id INTEGER PRIMARY KEY, compra_id INTEGER NOT NULL REFERENCES compras(id),
 producto_id INTEGER NOT NULL REFERENCES productos(id),
 cantidad INTEGER NOT NULL CHECK(cantidad>0), costo_unitario INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS ventas(
 id INTEGER PRIMARY KEY, numero INTEGER UNIQUE NOT NULL, fecha_hora TEXT NOT NULL,
 usuario_id INTEGER, total INTEGER NOT NULL, estado TEXT NOT NULL DEFAULT 'completada');
CREATE TABLE IF NOT EXISTS ventas_detalle(
 id INTEGER PRIMARY KEY, venta_id INTEGER NOT NULL REFERENCES ventas(id),
 producto_id INTEGER NOT NULL REFERENCES productos(id), nombre_producto TEXT NOT NULL,
 cantidad INTEGER NOT NULL CHECK(cantidad>0), precio_unitario INTEGER NOT NULL,
 costo_unitario INTEGER NOT NULL, subtotal INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS pagos_venta(
 id INTEGER PRIMARY KEY, venta_id INTEGER NOT NULL REFERENCES ventas(id),
 forma_pago TEXT NOT NULL, monto INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS movimientos_stock(
 id INTEGER PRIMARY KEY, producto_id INTEGER NOT NULL REFERENCES productos(id),
 fecha_hora TEXT NOT NULL, tipo TEXT NOT NULL, cantidad INTEGER NOT NULL,
 stock_resultante INTEGER NOT NULL, referencia_id INTEGER, usuario_id INTEGER);
CREATE TABLE IF NOT EXISTS presupuestos(
 id INTEGER PRIMARY KEY, numero INTEGER UNIQUE NOT NULL, fecha_hora TEXT NOT NULL, valido_hasta TEXT NOT NULL,
 cliente TEXT, observaciones TEXT, usuario_id INTEGER, total INTEGER NOT NULL,
 estado TEXT NOT NULL DEFAULT 'pendiente', venta_id INTEGER REFERENCES ventas(id));
CREATE TABLE IF NOT EXISTS presupuestos_detalle(
 id INTEGER PRIMARY KEY, presupuesto_id INTEGER NOT NULL REFERENCES presupuestos(id),
 producto_id INTEGER NOT NULL REFERENCES productos(id), nombre_producto TEXT NOT NULL,
 cantidad INTEGER NOT NULL CHECK(cantidad>0), precio_unitario INTEGER NOT NULL, subtotal INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cajas(
 id INTEGER PRIMARY KEY, abierta_en TEXT NOT NULL, usuario_apertura_id INTEGER, monto_inicial INTEGER NOT NULL DEFAULT 0,
 cerrada_en TEXT, usuario_cierre_id INTEGER, efectivo_esperado INTEGER, efectivo_contado INTEGER, diferencia INTEGER,
 observaciones TEXT, estado TEXT NOT NULL DEFAULT 'abierta');
CREATE TABLE IF NOT EXISTS movimientos_caja(
 id INTEGER PRIMARY KEY, caja_id INTEGER NOT NULL REFERENCES cajas(id), fecha_hora TEXT NOT NULL,
 tipo TEXT NOT NULL, concepto TEXT NOT NULL, forma_pago TEXT NOT NULL, monto INTEGER NOT NULL CHECK(monto>0),
 referencia_id INTEGER, descripcion TEXT, usuario_id INTEGER);
CREATE INDEX IF NOT EXISTS ix_movcaja ON movimientos_caja(caja_id);
CREATE TABLE IF NOT EXISTS auditoria(
 id INTEGER PRIMARY KEY, usuario_id INTEGER, fecha_hora TEXT NOT NULL, accion TEXT NOT NULL,
 tabla TEXT, registro_id INTEGER, detalle TEXT, motivo TEXT);
CREATE TABLE IF NOT EXISTS clientes(
 id INTEGER PRIMARY KEY, nombre TEXT NOT NULL, ruc_ci TEXT, telefono TEXT, direccion TEXT, notas TEXT,
 activo INTEGER NOT NULL DEFAULT 1, creado_en TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS ix_prod_nombre ON productos(nombre);
CREATE INDEX IF NOT EXISTS ix_ventas_fecha ON ventas(fecha_hora);
CREATE INDEX IF NOT EXISTS ix_mov_prod ON movimientos_stock(producto_id, fecha_hora);
`;

class AppError extends Error {
  code: number;
  constructor(msg: string, code = 400) {
    super(msg);
    this.code = code;
  }
}

function conectar(dbPath = DB_PATH, readOnly = false): DatabaseSync {
  const conn = new DatabaseSync(dbPath, {
    readOnly,
    enableForeignKeyConstraints: true,
    timeout: 5000,
  });
  return conn;
}

let activeDb: DatabaseSync = conectar();
let sessionEpoch = 1;

function db(): DatabaseSync {
  return activeDb;
}

function initDb(conn: DatabaseSync = activeDb): void {
  conn.exec(SCHEMA);
  conn
    .prepare(
      "INSERT OR IGNORE INTO configuracion VALUES('negocio_nombre','Hierrería')"
    )
    .run();

  const ventaCols = (
    conn.prepare("PRAGMA table_info(ventas)").all() as Array<{ name: string }>
  ).map((r) => r.name);
  for (const [nombre, tipo] of [
    ["anulada_en", "TEXT"],
    ["anulada_por", "INTEGER"],
    ["motivo_anulacion", "TEXT"],
    ["cliente_id", "INTEGER"],
  ]) {
    if (!ventaCols.includes(nombre)) {
      conn.exec(`ALTER TABLE ventas ADD COLUMN ${nombre} ${tipo}`);
    }
  }

  const movCols = (
    conn
      .prepare("PRAGMA table_info(movimientos_stock)")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
  if (!movCols.includes("motivo")) {
    conn.exec("ALTER TABLE movimientos_stock ADD COLUMN motivo TEXT");
  }

  const provCols = (
    conn
      .prepare("PRAGMA table_info(proveedores)")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
  for (const nombre of ["contacto", "notas"]) {
    if (!provCols.includes(nombre)) {
      conn.exec(`ALTER TABLE proveedores ADD COLUMN ${nombre} TEXT`);
    }
  }
}

function tx<T>(fn: (c: DatabaseSync) => T): T {
  const c = db();
  c.exec("BEGIN IMMEDIATE");
  try {
    const res = fn(c);
    c.exec("COMMIT");
    return res;
  } catch (err) {
    try {
      c.exec("ROLLBACK");
    } catch {
      // ignore rollback failure if not in transaction
    }
    throw err;
  }
}

function depurar(): void {
  const rules: Array<[string, number]> = [
    ["pos-", 30],
    ["manual-", 50],
    ["antes-", 10],
  ];
  const files = fs.readdirSync(BACKUPS);
  for (const [pref, quedan] of rules) {
    const matched = files
      .filter((x) => x.startsWith(pref) && x.endsWith(".db"))
      .sort();
    if (matched.length > quedan) {
      for (const f of matched.slice(0, matched.length - quedan)) {
        fs.unlinkSync(path.join(BACKUPS, f));
      }
    }
  }
}

async function copiarDb(destino: string): Promise<void> {
  await backup(activeDb, destino);
}

async function respaldoInicial(): Promise<void> {
  if (!fs.existsSync(DB_PATH)) return;
  const destino = path.join(BACKUPS, `pos-${hoyIso()}.db`);
  if (!fs.existsSync(destino)) {
    await copiarDb(destino);
  }
  depurar();
}

// ---------- Password hashing (compatible with Werkzeug scrypt & pbkdf2) ----------
const SALT_CHARS =
  "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function genSalt(len = 16): string {
  const bytes = crypto.randomBytes(len);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += SALT_CHARS[bytes[i] % SALT_CHARS.length];
  }
  return out;
}

function hashPassword(password: string): string {
  const N = 32768;
  const r = 8;
  const p = 1;
  const salt = genSalt(16);
  const derived = crypto.scryptSync(password, salt, 64, {
    N,
    r,
    p,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt:${N}:${r}:${p}$${salt}$${derived.toString("hex")}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3) return false;
  const [method, salt, expectedHex] = parts;
  if (!expectedHex) return false;

  let actualBuf: Buffer;
  if (method.startsWith("scrypt:")) {
    const mParts = method.split(":");
    const N = Number(mParts[1]) || 32768;
    const r = Number(mParts[2]) || 8;
    const p = Number(mParts[3]) || 1;
    const keylen = expectedHex.length / 2;
    actualBuf = crypto.scryptSync(password, salt, keylen, {
      N,
      r,
      p,
      maxmem: 128 * 1024 * 1024,
    });
  } else if (method.startsWith("pbkdf2:")) {
    const mParts = method.split(":");
    const digest = mParts[1] || "sha256";
    const iters = Number(mParts[2]) || 260000;
    const keylen = expectedHex.length / 2;
    actualBuf = crypto.pbkdf2Sync(password, salt, iters, keylen, digest);
  } else {
    return false;
  }

  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

// ---------- Signed Session Cookies ----------
const SESSION_COOKIE = "pos_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

interface SessionPayload {
  uid: number;
  exp: number;
  epoch: number;
}

function signSession(uid: number): string {
  const payload: SessionPayload = {
    uid,
    exp: Date.now() + SESSION_TTL_MS,
    epoch: sessionEpoch,
  };
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", SECRET_KEY)
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

function verifySession(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const data = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", SECRET_KEY)
    .update(data)
    .digest("base64url");
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(data, "base64url").toString("utf8")
    ) as SessionPayload;
    if (
      typeof parsed.uid !== "number" ||
      typeof parsed.exp !== "number" ||
      parsed.exp < Date.now() ||
      parsed.epoch !== sessionEpoch
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(req: Request): Record<string, string> {
  const hdr = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!hdr) return out;
  for (const part of hdr.split(";")) {
    const idx = part.indexOf("=");
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

function isHttpsReq(req: Request): boolean {
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string") {
    return proto.split(",")[0].trim() === "https";
  }
  return req.secure;
}

function setSessionCookie(req: Request, res: Response, uid: number): void {
  const val = signSession(uid);
  const https = isHttpsReq(req);
  res.cookie(SESSION_COOKIE, val, {
    httpOnly: true,
    path: "/",
    maxAge: SESSION_TTL_MS,
    sameSite: https ? "none" : "lax",
    secure: https,
  });
}

function clearSessionCookie(req: Request, res: Response): void {
  const https = isHttpsReq(req);
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    path: "/",
    sameSite: https ? "none" : "lax",
    secure: https,
  });
}

// ---------- Permissions ----------
const ROLES: Record<string, string> = {
  administrador: "Administrador",
  cajero: "Cajero / Vendedor",
  deposito: "Depósito",
};

const TODOS = new Set([
  "vender",
  "anular_venta",
  "presupuestos",
  "caja",
  "clientes",
  "compras",
  "ajustar_stock",
  "proveedores",
  "ver_costos",
  "gestionar_productos",
  "ver_reportes",
  "respaldos",
  "usuarios",
]);

const PERMISOS: Record<string, Set<string>> = {
  administrador: TODOS,
  cajero: new Set(["vender", "presupuestos", "caja", "clientes"]),
  deposito: new Set(["compras", "ajustar_stock", "proveedores", "ver_costos"]),
};

function permisosDe(rol: string): Set<string> {
  return PERMISOS[rol] ?? new Set();
}

interface UsuarioRow {
  id: number;
  nombre: string;
  usuario?: string;
  rol: string;
  activo: number;
  clave_hash?: string;
}

interface AuthedRequest extends Request {
  user?: UsuarioRow;
}

function usuarioActual(req: Request): UsuarioRow | undefined {
  const cookies = parseCookies(req);
  const sess = verifySession(cookies[SESSION_COOKIE]);
  if (!sess) return undefined;
  return db()
    .prepare("SELECT id, nombre, rol, activo FROM usuarios WHERE id=?")
    .get(sess.uid) as UsuarioRow | undefined;
}

function loginRequerido(
  req: AuthedRequest,
  res: Response,
  next: NextFunction
): void {
  const u = usuarioActual(req);
  if (!u || !u.activo) {
    clearSessionCookie(req, res);
    next(new AppError("Iniciá sesión para continuar.", 401));
    return;
  }
  req.user = u;
  next();
}

function requiere(perm: string) {
  return (req: AuthedRequest, _res: Response, next: NextFunction): void => {
    const u = req.user;
    if (!u || !permisosDe(u.rol).has(perm)) {
      next(new AppError("No tenés permiso para hacer esto.", 403));
      return;
    }
    next();
  };
}

const clientDeltaStorage = new AsyncLocalStorage<number>();
let lastClientDeltaMs: number | null = null;

function computeClientDeltaMs(
  epochStr: unknown,
  tzOffsetStr: unknown
): number | null {
  const epoch = Number(epochStr);
  const tzOffset = Number(tzOffsetStr);
  if (!Number.isFinite(epoch) || !Number.isFinite(tzOffset)) return null;
  if (Math.abs(tzOffset) > 14 * 60) return null;
  const serverNow = Date.now();
  const clientLocalMs = epoch - tzOffset * 60_000;
  if (Math.abs(epoch - serverNow) < 120_000) {
    return -tzOffset * 60_000;
  }
  return clientLocalMs - serverNow;
}

function clientShiftedDate(ms = Date.now()): Date {
  const storeDelta = clientDeltaStorage.getStore();
  const delta =
    storeDelta !== undefined
      ? storeDelta
      : lastClientDeltaMs !== null
      ? lastClientDeltaMs
      : -new Date(ms).getTimezoneOffset() * 60_000;
  return new Date(ms + delta);
}

// ---------- Formatting & Validation Helpers ----------
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function ahora(): string {
  const d = clientShiftedDate();
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate()
  )} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(
    d.getUTCSeconds()
  )}`;
}

function hoyIso(): string {
  const d = clientShiftedDate();
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate()
  )}`;
}

function fechaMasDias(dias: number): string {
  const d = clientShiftedDate();
  d.setUTCDate(d.getUTCDate() + dias);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate()
  )}`;
}

function stampAhora(): string {
  const d = clientShiftedDate();
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(
    d.getUTCDate()
  )}-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(
    d.getUTCSeconds()
  )}`;
}

function formatFechaMs(ms: number): string {
  const d = clientShiftedDate(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(
    d.getUTCDate()
  )} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
}

function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function precioDe(costo: number, pct: number): number {
  return Math.round((costo * (1 + pct / 100.0)) / REDONDEO) * REDONDEO;
}

function entero(v: unknown, nombre: string, minimo = 0): number {
  if (v === null || v === undefined || typeof v === "boolean") {
    throw new AppError(`${nombre} debe ser un número entero.`);
  }
  const s = String(v).trim();
  if (!/^-?\d+$/.test(s)) {
    throw new AppError(`${nombre} debe ser un número entero.`);
  }
  const n = Number(s);
  if (!Number.isSafeInteger(n)) {
    throw new AppError(`${nombre} debe ser un número entero.`);
  }
  if (n < minimo) {
    throw new AppError(`${nombre} no puede ser menor a ${minimo}.`);
  }
  return n;
}

function numPct(v: unknown): number {
  if (v === null || v === undefined || typeof v === "boolean") {
    throw new AppError("El porcentaje de ganancia no es válido.");
  }
  const s = String(v).trim();
  if (!s) {
    throw new AppError("El porcentaje de ganancia no es válido.");
  }
  const p = Number(s);
  if (!Number.isFinite(p)) {
    throw new AppError("El porcentaje de ganancia no es válido.");
  }
  if (p < 0) {
    throw new AppError("El porcentaje de ganancia no puede ser negativo.");
  }
  return p;
}

function gs(n: number): string {
  const i = Math.trunc(n);
  return i.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function txt(d: Record<string, unknown>, k: string): string {
  const v = d[k];
  return typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
}

function nombreFicha(d: Record<string, unknown>): string {
  const n = txt(d, "nombre");
  if (!n) throw new AppError("Escribí el nombre.");
  return n;
}

function bodyObj(req: Request): Record<string, unknown> {
  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    return req.body as Record<string, unknown>;
  }
  return {};
}

// ---------- App Setup ----------
const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "10mb" }));
app.use((req, _res, next) => {
  const delta = computeClientDeltaMs(
    req.headers["x-client-epoch"],
    req.headers["x-client-tz-offset"]
  );
  if (delta !== null) {
    lastClientDeltaMs = delta;
    clientDeltaStorage.run(delta, next);
    return;
  }
  next();
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 },
});

const asyncHandler =
  (fn: (req: AuthedRequest, res: Response) => Promise<void> | void) =>
  (req: AuthedRequest, res: Response, next: NextFunction): void => {
    Promise.resolve(fn(req, res)).catch(next);
  };

// ---------- sesión ----------
app.get("/api/me", (req, res) => {
  const row = db().prepare("SELECT COUNT(*) AS n FROM usuarios").get() as {
    n: number;
  };
  const u = usuarioActual(req);
  if (u && u.activo) {
    res.json({
      logged: true,
      nombre: u.nombre,
      rol: u.rol,
      rol_nombre: ROLES[u.rol] ?? u.rol,
      permisos: Array.from(permisosDe(u.rol)).sort(),
    });
    return;
  }
  res.json({ logged: false, setup: row.n === 0 });
});

app.post("/api/setup", (req, res) => {
  const d = bodyObj(req);
  const uid = tx((c) => {
    const cnt = (
      c.prepare("SELECT COUNT(*) AS n FROM usuarios").get() as { n: number }
    ).n;
    if (cnt) {
      throw new AppError("El sistema ya fue configurado.", 403);
    }
    const nombre = txt(d, "nombre");
    const usuario = txt(d, "usuario");
    const clave = typeof d.clave === "string" ? d.clave : "";
    if (!nombre || !usuario || clave.length < 6) {
      throw new AppError(
        "Completá el nombre y el usuario. La clave debe tener al menos 6 caracteres."
      );
    }
    const cur = c
      .prepare(
        "INSERT INTO usuarios(nombre,usuario,clave_hash) VALUES(?,?,?)"
      )
      .run(nombre, usuario, hashPassword(clave));
    return Number(cur.lastInsertRowid);
  });
  setSessionCookie(req, res, uid);
  res.json({ ok: true });
});

app.post("/api/login", (req, res) => {
  const d = bodyObj(req);
  const usuario = txt(d, "usuario");
  const clave = typeof d.clave === "string" ? d.clave : "";
  const u = db()
    .prepare("SELECT * FROM usuarios WHERE usuario=? AND activo=1")
    .get(usuario) as UsuarioRow | undefined;
  if (!u || !u.clave_hash || !verifyPassword(clave, u.clave_hash)) {
    throw new AppError("Usuario o clave incorrectos.", 401);
  }
  setSessionCookie(req, res, u.id);
  res.json({ ok: true });
});

app.post("/api/logout", (req, res) => {
  clearSessionCookie(req, res);
  res.json({ ok: true });
});

// ---------- productos ----------
app.get("/api/productos", loginRequerido, (req: AuthedRequest, res) => {
  const rows = db()
    .prepare("SELECT * FROM productos WHERE activo=1 ORDER BY nombre, medida")
    .all() as Array<Record<string, unknown>>;
  const out = rows.map((r) => ({ ...r }));
  if (!permisosDe(req.user!.rol).has("ver_costos")) {
    for (const d of out) {
      delete d.costo_vigente;
      delete d.porcentaje_ganancia;
    }
  }
  res.json(out);
});

app.post(
  "/api/productos",
  loginRequerido,
  requiere("gestionar_productos"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const nombre = txt(d, "nombre");
    if (!nombre) throw new AppError("Indicá el nombre del producto.");
    const costo = entero(d.costo, "El costo");
    if (costo <= 0) throw new AppError("El costo debe ser mayor a cero.");
    const pct = numPct(d.porcentaje ?? 0);
    const stock = entero(d.stock ?? 0, "El stock");
    const minimo = entero(d.stock_minimo ?? 0, "El stock mínimo");
    const precio = precioDe(costo, pct);
    const uid = req.user!.id;

    const pid = tx((c) => {
      const cur = c
        .prepare(
          `INSERT INTO productos(nombre,medida,costo_vigente,porcentaje_ganancia,precio_venta,stock_actual,stock_minimo)
           VALUES(?,?,?,?,?,?,?)`
        )
        .run(nombre, txt(d, "medida"), costo, pct, precio, stock, minimo);
      const id = Number(cur.lastInsertRowid);
      c.prepare(
        `INSERT INTO historial_costos_precios(producto_id,fecha_hora,costo_nuevo,precio_nuevo,origen,usuario_id)
         VALUES(?,?,?,?,'alta',?)`
      ).run(id, ahora(), costo, precio, uid);
      if (stock) {
        c.prepare(
          `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,usuario_id)
           VALUES(?,?,'inventario_inicial',?,?,?)`
        ).run(id, ahora(), stock, stock, uid);
      }
      return id;
    });
    res.json({ id: pid });
  }
);

app.put(
  "/api/productos/:pid",
  loginRequerido,
  requiere("gestionar_productos"),
  (req: AuthedRequest, res) => {
    const pid = Number(req.params.pid);
    if (!Number.isInteger(pid)) {
      throw new AppError("Producto no encontrado.", 404);
    }
    const d = bodyObj(req);
    tx((c) => {
      const p = c
        .prepare("SELECT * FROM productos WHERE id=?")
        .get(pid) as Record<string, number> | undefined;
      if (!p) throw new AppError("Producto no encontrado.", 404);
      const costo =
        "costo" in d ? entero(d.costo, "El costo") : p.costo_vigente;
      const pct =
        "porcentaje" in d ? numPct(d.porcentaje) : p.porcentaje_ganancia;
      if (costo <= 0) throw new AppError("El costo debe ser mayor a cero.");
      const precio = precioDe(costo, pct);
      c.prepare(
        "UPDATE productos SET costo_vigente=?, porcentaje_ganancia=?, precio_venta=? WHERE id=?"
      ).run(costo, pct, precio, pid);
      c.prepare(
        `INSERT INTO historial_costos_precios(producto_id,fecha_hora,costo_anterior,costo_nuevo,precio_anterior,precio_nuevo,origen,usuario_id)
         VALUES(?,?,?,?,?,?,'correccion_manual',?)`
      ).run(
        pid,
        ahora(),
        p.costo_vigente,
        costo,
        p.precio_venta,
        precio,
        req.user!.id
      );
    });
    res.json({ ok: true });
  }
);

// ---------- caja helpers ----------
interface CajaRow {
  id: number;
  abierta_en: string;
  monto_inicial: number;
  estado: string;
}

interface MovCajaRow {
  id: number;
  caja_id: number;
  fecha_hora: string;
  tipo: string;
  concepto: string;
  forma_pago: string;
  monto: number;
  referencia_id: number | null;
  descripcion: string | null;
  usuario_id: number | null;
}

function cajaAbierta(c: DatabaseSync): CajaRow | undefined {
  return c
    .prepare("SELECT * FROM cajas WHERE estado='abierta' ORDER BY id DESC LIMIT 1")
    .get() as CajaRow | undefined;
}

function resumenCaja(c: DatabaseSync, caja: CajaRow) {
  const rows = c
    .prepare("SELECT * FROM movimientos_caja WHERE caja_id=? ORDER BY id")
    .all(caja.id) as unknown as MovCajaRow[];
  let ve = 0;
  let vt = 0;
  let oi = 0;
  let eg = 0;
  for (const m of rows) {
    if (m.forma_pago === "efectivo") {
      if (m.tipo === "egreso") eg += m.monto;
      else if (m.concepto === "venta") ve += m.monto;
      else oi += m.monto;
    } else if (m.concepto === "venta") {
      vt += m.monto;
    } else if (m.concepto === "anulacion") {
      vt -= m.monto;
    }
  }
  return {
    ventas_efectivo: ve,
    ventas_transferencia: vt,
    otros_ingresos: oi,
    egresos: eg,
    efectivo_esperado: caja.monto_inicial + ve + oi - eg,
    movimientos: rows.map((m) => ({ ...m })),
  };
}

// ---------- compras ----------
app.get("/api/compras", loginRequerido, requiere("compras"), (_req, res) => {
  const rows = db()
    .prepare(
      `SELECT c.id, c.fecha_hora, COALESCE(pr.nombre,'') AS proveedor, c.nro_comprobante, c.lugar_compra,
              d.cantidad, d.costo_unitario, p.nombre || ' ' || p.medida AS producto
       FROM compras c JOIN compras_detalle d ON d.compra_id=c.id JOIN productos p ON p.id=d.producto_id
       LEFT JOIN proveedores pr ON pr.id=c.proveedor_id
       WHERE c.estado='registrada' ORDER BY c.id DESC, d.id LIMIT 200`
    )
    .all();
  res.json(rows);
});

app.post(
  "/api/compras",
  loginRequerido,
  requiere("compras"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const items = Array.isArray(d.items)
      ? (d.items as Array<Record<string, unknown>>)
      : [];
    if (!items.length) {
      throw new AppError("Agregá al menos un producto a la compra.");
    }
    const uid = req.user!.id;
    const result = tx((c) => {
      const avisos: string[] = [];
      let total = 0;
      const nombreProv = txt(d, "proveedor");
      let provId: number | null = null;
      if (nombreProv) {
        c.prepare("INSERT OR IGNORE INTO proveedores(nombre) VALUES(?)").run(
          nombreProv
        );
        const provRow = c
          .prepare("SELECT id FROM proveedores WHERE nombre=?")
          .get(nombreProv) as { id: number };
        provId = provRow.id;
      }
      const cur = c
        .prepare(
          `INSERT INTO compras(fecha_hora,proveedor_id,nro_comprobante,lugar_compra,total,usuario_id)
           VALUES(?,?,?,?,0,?)`
        )
        .run(
          ahora(),
          provId,
          txt(d, "nro_comprobante"),
          txt(d, "lugar_compra"),
          uid
        );
      const cid = Number(cur.lastInsertRowid);

      for (const it of items) {
        const pid = Number(it.producto_id);
        const p = Number.isInteger(pid)
          ? (c.prepare("SELECT * FROM productos WHERE id=?").get(pid) as
              | {
                  id: number;
                  nombre: string;
                  medida: string;
                  stock_actual: number;
                  costo_vigente: number;
                  precio_venta: number;
                  porcentaje_ganancia: number;
                }
              | undefined)
          : undefined;
        if (!p) throw new AppError("Producto no encontrado en la compra.", 404);
        const q = entero(it.cantidad, "La cantidad", 1);
        const co = entero(it.costo, "El costo", 1);
        total += q * co;
        c.prepare(
          "INSERT INTO compras_detalle(compra_id,producto_id,cantidad,costo_unitario) VALUES(?,?,?,?)"
        ).run(cid, p.id, q, co);
        const nuevoStock = p.stock_actual + q;
        let costo = p.costo_vigente;
        let precio = p.precio_venta;
        const nom = `${p.nombre} ${p.medida}`.trim();
        if (co > costo) {
          costo = co;
          precio = precioDe(costo, p.porcentaje_ganancia);
          c.prepare(
            `INSERT INTO historial_costos_precios(producto_id,fecha_hora,costo_anterior,costo_nuevo,precio_anterior,precio_nuevo,origen,usuario_id)
             VALUES(?,?,?,?,?,?,'compra',?)`
          ).run(
            p.id,
            ahora(),
            p.costo_vigente,
            costo,
            p.precio_venta,
            precio,
            uid
          );
          avisos.push(
            `${nom}: el costo subió de ${p.costo_vigente} a ${costo} Gs. y el precio pasó de ${p.precio_venta} a ${precio} Gs.`
          );
        } else if (co < costo) {
          avisos.push(
            `${nom}: costo pagado ${co} menor al vigente. Se mantiene ${costo} Gs. y el precio no cambia.`
          );
        }
        c.prepare(
          "UPDATE productos SET stock_actual=?, costo_vigente=?, precio_venta=? WHERE id=?"
        ).run(nuevoStock, costo, precio, p.id);
        c.prepare(
          `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,referencia_id,usuario_id)
           VALUES(?,?,'compra',?,?,?,?)`
        ).run(p.id, ahora(), q, nuevoStock, cid, uid);
      }

      c.prepare("UPDATE compras SET total=? WHERE id=?").run(total, cid);
      if (d.forma_pago === "efectivo_caja") {
        const caja = cajaAbierta(c);
        if (!caja) {
          throw new AppError(
            "Abrí la caja para pagar la compra con efectivo de caja."
          );
        }
        if (resumenCaja(c, caja).efectivo_esperado < total) {
          throw new AppError(
            "No hay suficiente efectivo en caja para pagar esta compra."
          );
        }
        c.prepare(
          `INSERT INTO movimientos_caja(caja_id,fecha_hora,tipo,concepto,forma_pago,monto,referencia_id,descripcion,usuario_id)
           VALUES(?,?,'egreso','compra_contado','efectivo',?,?,?,?)`
        ).run(caja.id, ahora(), total, cid, `Compra Nº ${cid}`, uid);
      }
      return { id: cid, total, avisos };
    });
    res.json(result);
  }
);

// ---------- presupuestos helper ----------
function estadoEfectivo(r: { estado: string; valido_hasta: string }): string {
  if (r.estado === "pendiente" && r.valido_hasta < hoyIso()) {
    return "vencido";
  }
  return r.estado;
}

// ---------- ventas ----------
app.post(
  "/api/ventas",
  loginRequerido,
  requiere("vender"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const items = Array.isArray(d.items)
      ? (d.items as Array<Record<string, unknown>>)
      : [];
    if (!items.length) {
      throw new AppError("Agregá al menos un producto a la venta.");
    }
    const efectivo = entero(d.efectivo ?? 0, "El efectivo");
    const transf = entero(d.transferencia ?? 0, "La transferencia");
    const uid = req.user!.id;
    const presid = d.presupuesto_id ? Number(d.presupuesto_id) : null;
    const clienteId = d.cliente_id ? Number(d.cliente_id) : null;

    const result = tx((c) => {
      if (presid) {
        const pr = c
          .prepare("SELECT * FROM presupuestos WHERE id=?")
          .get(presid) as { estado: string; valido_hasta: string } | undefined;
        if (!pr || estadoEfectivo(pr) !== "pendiente") {
          throw new AppError("El presupuesto ya no está vigente.");
        }
      }
      const caja = cajaAbierta(c);
      if (!caja) {
        throw new AppError("Abrí la caja antes de vender (pestaña Caja).");
      }
      let nombreCli = "";
      if (clienteId) {
        const cl = c
          .prepare("SELECT nombre FROM clientes WHERE id=? AND activo=1")
          .get(clienteId) as { nombre: string } | undefined;
        if (!cl) throw new AppError("Cliente no encontrado.", 404);
        nombreCli = cl.nombre;
      }

      const pedido = new Map<number, number>();
      for (const it of items) {
        const pid = Number(it.producto_id);
        const q = entero(it.cantidad, "La cantidad", 1);
        pedido.set(pid, (pedido.get(pid) ?? 0) + q);
      }

      interface ProdRow {
        id: number;
        nombre: string;
        medida: string;
        stock_actual: number;
        precio_venta: number;
        costo_vigente: number;
      }
      const lineas: Array<[ProdRow, number, number]> = [];
      let total = 0;

      for (const [pid, q] of pedido.entries()) {
        const p = Number.isInteger(pid)
          ? (c
              .prepare("SELECT * FROM productos WHERE id=? AND activo=1")
              .get(pid) as ProdRow | undefined)
          : undefined;
        if (!p) throw new AppError("Producto no encontrado.", 404);
        if (q > p.stock_actual) {
          throw new AppError(
            `No hay stock suficiente de ${`${p.nombre} ${p.medida}`.trim()}. Stock disponible: ${
              p.stock_actual
            }.`
          );
        }
        const sub = q * p.precio_venta;
        total += sub;
        lineas.push([p, q, sub]);
      }

      if (efectivo + transf < total) {
        throw new AppError(
          `El pago no alcanza. Faltan ${gs(total - efectivo - transf)} Gs.`
        );
      }
      if (transf > total) {
        throw new AppError(
          "La transferencia no puede superar el total de la venta."
        );
      }

      const maxNum = c
        .prepare("SELECT COALESCE(MAX(numero),0) AS m FROM ventas")
        .get() as { m: number };
      const numero = maxNum.m + 1;
      const fecha = ahora();
      const cur = c
        .prepare(
          "INSERT INTO ventas(numero,fecha_hora,usuario_id,total,cliente_id) VALUES(?,?,?,?,?)"
        )
        .run(numero, fecha, uid, total, clienteId);
      const vid = Number(cur.lastInsertRowid);

      if (presid) {
        c.prepare(
          "UPDATE presupuestos SET estado='convertido', venta_id=? WHERE id=?"
        ).run(vid, presid);
      }

      const texto: string[] = [];
      for (const [p, q, sub] of lineas) {
        const nom = `${p.nombre} ${p.medida}`.trim();
        c.prepare(
          `INSERT INTO ventas_detalle(venta_id,producto_id,nombre_producto,cantidad,precio_unitario,costo_unitario,subtotal)
           VALUES(?,?,?,?,?,?,?)`
        ).run(vid, p.id, nom, q, p.precio_venta, p.costo_vigente, sub);
        const nuevo = p.stock_actual - q;
        c.prepare("UPDATE productos SET stock_actual=? WHERE id=?").run(
          nuevo,
          p.id
        );
        c.prepare(
          `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,referencia_id,usuario_id)
           VALUES(?,?,'venta',?,?,?,?)`
        ).run(p.id, fecha, -q, nuevo, vid, uid);
        texto.push(`${q} x ${nom}\n      ${gs(p.precio_venta)}  =  ${gs(sub)}`);
      }

      if (efectivo) {
        c.prepare(
          "INSERT INTO pagos_venta(venta_id,forma_pago,monto) VALUES(?,'efectivo',?)"
        ).run(vid, Math.min(efectivo, total - transf));
      }
      if (transf) {
        c.prepare(
          "INSERT INTO pagos_venta(venta_id,forma_pago,monto) VALUES(?,'transferencia',?)"
        ).run(vid, transf);
      }

      const efecNeto = Math.min(efectivo, total - transf);
      for (const [forma, monto] of [
        ["efectivo", efecNeto],
        ["transferencia", transf],
      ] as Array<[string, number]>) {
        if (monto > 0) {
          c.prepare(
            `INSERT INTO movimientos_caja(caja_id,fecha_hora,tipo,concepto,forma_pago,monto,referencia_id,descripcion,usuario_id)
             VALUES(?,?,'ingreso','venta',?,?,?,?,?)`
          ).run(caja.id, fecha, forma, monto, vid, `Venta Nº ${numero}`, uid);
        }
      }

      const vuelto = efectivo + transf - total;
      const negRow = c
        .prepare("SELECT valor FROM configuracion WHERE clave='negocio_nombre'")
        .get() as { valor: string };
      const ticket = [
        negRow.valor.toUpperCase(),
        `Ticket Nº ${String(numero).padStart(6, "0")}`,
        fecha,
        ...(nombreCli ? [`Cliente: ${nombreCli}`] : []),
        "-".repeat(32),
        ...texto,
        "-".repeat(32),
        `TOTAL: ${gs(total)} Gs.`,
        `Efectivo: ${gs(efectivo)}  Transf.: ${gs(transf)}`,
        `Vuelto: ${gs(vuelto)}`,
        "Gracias por su compra",
      ].join("\n");

      return { id: vid, numero, total, vuelto, ticket };
    });

    res.json(result);
  }
);

app.get("/api/ventas", loginRequerido, requiere("vender"), (req, res) => {
  const hoy = hoyIso();
  const desde =
    typeof req.query.desde === "string" && req.query.desde
      ? req.query.desde
      : hoy;
  const hasta =
    typeof req.query.hasta === "string" && req.query.hasta
      ? req.query.hasta
      : hoy;
  if (!isIsoDate(desde) || !isIsoDate(hasta)) {
    throw new AppError("Las fechas no son válidas.");
  }
  const rows = db()
    .prepare(
      `SELECT v.id, v.numero, v.fecha_hora, v.total, v.estado, v.motivo_anulacion, COALESCE(c.nombre,'') AS cliente
       FROM ventas v LEFT JOIN clientes c ON c.id=v.cliente_id
       WHERE date(v.fecha_hora) BETWEEN ? AND ? ORDER BY v.id DESC LIMIT 300`
    )
    .all(desde, hasta);
  res.json(rows);
});

app.get("/api/ventas/:vid", loginRequerido, requiere("vender"), (req, res) => {
  const vid = Number(req.params.vid);
  const c = db();
  const v = Number.isInteger(vid)
    ? (c.prepare("SELECT * FROM ventas WHERE id=?").get(vid) as
        | {
            id: number;
            numero: number;
            fecha_hora: string;
            total: number;
            estado: string;
            motivo_anulacion: string | null;
            cliente_id: number | null;
          }
        | undefined)
    : undefined;
  if (!v) throw new AppError("Venta no encontrada.", 404);
  const negRow = c
    .prepare("SELECT valor FROM configuracion WHERE clave='negocio_nombre'")
    .get() as { valor: string };
  const cl = v.cliente_id
    ? (c
        .prepare("SELECT nombre FROM clientes WHERE id=?")
        .get(v.cliente_id) as { nombre: string } | undefined)
    : undefined;

  const t: string[] = [
    negRow.valor.toUpperCase(),
    `Ticket Nº ${String(v.numero).padStart(6, "0")} (COPIA)`,
    v.fecha_hora,
    ...(cl ? [`Cliente: ${cl.nombre}`] : []),
    "-".repeat(32),
  ];

  const detalles = c
    .prepare("SELECT * FROM ventas_detalle WHERE venta_id=? ORDER BY id")
    .all(vid) as Array<{
    cantidad: number;
    nombre_producto: string;
    precio_unitario: number;
    subtotal: number;
  }>;
  for (const d of detalles) {
    t.push(
      `${d.cantidad} x ${d.nombre_producto}\n      ${gs(
        d.precio_unitario
      )}  =  ${gs(d.subtotal)}`
    );
  }

  const pagos: Record<string, number> = {};
  for (const r of c
    .prepare("SELECT forma_pago, monto FROM pagos_venta WHERE venta_id=?")
    .all(vid) as Array<{ forma_pago: string; monto: number }>) {
    pagos[r.forma_pago] = r.monto;
  }

  t.push(
    "-".repeat(32),
    `TOTAL: ${gs(v.total)} Gs.`,
    `Efectivo: ${gs(pagos.efectivo ?? 0)}  Transf.: ${gs(
      pagos.transferencia ?? 0
    )}`
  );
  if (v.estado === "anulada") {
    t.push("*** VENTA ANULADA ***", `Motivo: ${v.motivo_anulacion ?? ""}`);
  }
  res.json({ ticket: t.join("\n") });
});

app.post(
  "/api/ventas/:vid/anular",
  loginRequerido,
  requiere("anular_venta"),
  (req: AuthedRequest, res) => {
    const vid = Number(req.params.vid);
    const d = bodyObj(req);
    const motivo = txt(d, "motivo");
    if (!motivo) throw new AppError("Escribí el motivo de la anulación.");
    const uid = req.user!.id;

    tx((c) => {
      const v = Number.isInteger(vid)
        ? (c.prepare("SELECT * FROM ventas WHERE id=?").get(vid) as
            | { id: number; numero: number; total: number; estado: string }
            | undefined)
        : undefined;
      if (!v) throw new AppError("Venta no encontrada.", 404);
      if (v.estado !== "completada") {
        throw new AppError("Esta venta ya está anulada.");
      }
      const caja = cajaAbierta(c);
      if (!caja) {
        throw new AppError(
          "Abrí la caja para anular la venta: la devolución se registra en la caja."
        );
      }
      const pagos: Record<string, number> = {};
      for (const r of c
        .prepare("SELECT forma_pago, monto FROM pagos_venta WHERE venta_id=?")
        .all(vid) as Array<{ forma_pago: string; monto: number }>) {
        pagos[r.forma_pago] = r.monto;
      }
      if ((pagos.efectivo ?? 0) > resumenCaja(c, caja).efectivo_esperado) {
        throw new AppError(
          "No hay suficiente efectivo en caja para devolver el dinero de esta venta."
        );
      }
      const ahora_ = ahora();
      for (const [forma, monto] of Object.entries(pagos)) {
        if (monto > 0) {
          c.prepare(
            `INSERT INTO movimientos_caja(caja_id,fecha_hora,tipo,concepto,forma_pago,monto,referencia_id,descripcion,usuario_id)
             VALUES(?,?,'egreso','anulacion',?,?,?,?,?)`
          ).run(
            caja.id,
            ahora_,
            forma,
            monto,
            vid,
            `Anulación venta Nº ${v.numero}`,
            uid
          );
        }
      }
      const dets = c
        .prepare("SELECT producto_id, cantidad FROM ventas_detalle WHERE venta_id=?")
        .all(vid) as Array<{ producto_id: number; cantidad: number }>;
      for (const det of dets) {
        const p = c
          .prepare("SELECT stock_actual FROM productos WHERE id=?")
          .get(det.producto_id) as { stock_actual: number };
        const nuevo = p.stock_actual + det.cantidad;
        c.prepare("UPDATE productos SET stock_actual=? WHERE id=?").run(
          nuevo,
          det.producto_id
        );
        c.prepare(
          `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,referencia_id,usuario_id)
           VALUES(?,?,'anulacion_venta',?,?,?,?)`
        ).run(det.producto_id, ahora_, det.cantidad, nuevo, vid, uid);
      }
      c.prepare(
        "UPDATE ventas SET estado='anulada', anulada_en=?, anulada_por=?, motivo_anulacion=? WHERE id=?"
      ).run(ahora_, uid, motivo, vid);
      c.prepare(
        "INSERT INTO auditoria(usuario_id,fecha_hora,accion,tabla,registro_id,detalle,motivo) VALUES(?,?,'venta_anulada','ventas',?,?,?)"
      ).run(
        uid,
        ahora_,
        vid,
        `Venta Nº ${v.numero} por ${v.total} Gs.`,
        motivo
      );
    });
    res.json({ ok: true });
  }
);

// ---------- usuarios ----------
function adminsActivos(c: DatabaseSync): number {
  const r = c
    .prepare(
      "SELECT COUNT(*) AS n FROM usuarios WHERE rol='administrador' AND activo=1"
    )
    .get() as { n: number };
  return r.n;
}

function nuevaClave(d: Record<string, unknown>, obligatoria: boolean): string {
  const clave = typeof d.clave === "string" ? d.clave : "";
  if (obligatoria || clave) {
    if (clave.length < 6) {
      throw new AppError("La clave debe tener al menos 6 caracteres.");
    }
  }
  return clave;
}

app.get("/api/usuarios", loginRequerido, requiere("usuarios"), (_req, res) => {
  const rows = db()
    .prepare("SELECT id, nombre, usuario, rol, activo FROM usuarios ORDER BY nombre")
    .all();
  res.json(rows);
});

app.post(
  "/api/usuarios",
  loginRequerido,
  requiere("usuarios"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const nombre = txt(d, "nombre");
    const usuario = txt(d, "usuario");
    const rol = txt(d, "rol");
    if (!nombre || !usuario) {
      throw new AppError("Completá el nombre y el usuario.");
    }
    if (!Object.prototype.hasOwnProperty.call(PERMISOS, rol)) {
      throw new AppError("Elegí un rol válido.");
    }
    const clave = nuevaClave(d, true);
    tx((c) => {
      if (
        c
          .prepare("SELECT 1 FROM usuarios WHERE lower(usuario)=lower(?)")
          .get(usuario)
      ) {
        throw new AppError("Ya existe un usuario con ese nombre de usuario.");
      }
      const cur = c
        .prepare(
          "INSERT INTO usuarios(nombre,usuario,clave_hash,rol) VALUES(?,?,?,?)"
        )
        .run(nombre, usuario, hashPassword(clave), rol);
      c.prepare(
        "INSERT INTO auditoria(usuario_id,fecha_hora,accion,tabla,registro_id,detalle) VALUES(?,?,'usuario_creado','usuarios',?,?)"
      ).run(
        req.user!.id,
        ahora(),
        Number(cur.lastInsertRowid),
        `${usuario} (${rol})`
      );
    });
    res.json({ ok: true });
  }
);

app.put(
  "/api/usuarios/:uid",
  loginRequerido,
  requiere("usuarios"),
  (req: AuthedRequest, res) => {
    const uid_ = Number(req.params.uid);
    const d = bodyObj(req);
    tx((c) => {
      const u = Number.isInteger(uid_)
        ? (c.prepare("SELECT * FROM usuarios WHERE id=?").get(uid_) as
            | { id: number; usuario: string; rol: string }
            | undefined)
        : undefined;
      if (!u) throw new AppError("Usuario no encontrado.", 404);
      const cambios: string[] = [];
      if ("activo" in d) {
        if (uid_ === req.user!.id && !d.activo) {
          throw new AppError("No podés desactivar tu propio usuario.");
        }
        c.prepare("UPDATE usuarios SET activo=? WHERE id=?").run(
          d.activo ? 1 : 0,
          uid_
        );
        cambios.push(`activo=${d.activo ? 1 : 0}`);
      } else {
        const nombre = txt(d, "nombre");
        const rol = "rol" in d ? txt(d, "rol") : u.rol;
        if (!nombre) throw new AppError("Escribí el nombre.");
        if (!Object.prototype.hasOwnProperty.call(PERMISOS, rol)) {
          throw new AppError("Elegí un rol válido.");
        }
        c.prepare("UPDATE usuarios SET nombre=?, rol=? WHERE id=?").run(
          nombre,
          rol,
          uid_
        );
        if (rol !== u.rol) cambios.push(`rol ${u.rol} -> ${rol}`);
        const clave = nuevaClave(d, false);
        if (clave) {
          c.prepare("UPDATE usuarios SET clave_hash=? WHERE id=?").run(
            hashPassword(clave),
            uid_
          );
          cambios.push("clave restablecida");
        }
      }
      if (adminsActivos(c) < 1) {
        throw new AppError(
          "Tiene que quedar al menos un administrador activo."
        );
      }
      if (cambios.length) {
        c.prepare(
          "INSERT INTO auditoria(usuario_id,fecha_hora,accion,tabla,registro_id,detalle) VALUES(?,?,'usuario_modificado','usuarios',?,?)"
        ).run(
          req.user!.id,
          ahora(),
          uid_,
          `${u.usuario}: ${cambios.join(", ")}`
        );
      }
    });
    res.json({ ok: true });
  }
);

app.post("/api/mi-clave", loginRequerido, (req: AuthedRequest, res) => {
  const d = bodyObj(req);
  const nueva = nuevaClave({ clave: d.nueva }, true);
  tx((c) => {
    const u = c
      .prepare("SELECT * FROM usuarios WHERE id=?")
      .get(req.user!.id) as { id: number; clave_hash: string };
    const actual = typeof d.actual === "string" ? d.actual : "";
    if (!verifyPassword(actual, u.clave_hash)) {
      throw new AppError("La clave actual no es correcta.");
    }
    c.prepare("UPDATE usuarios SET clave_hash=? WHERE id=?").run(
      hashPassword(nueva),
      u.id
    );
  });
  res.json({ ok: true });
});

// ---------- importacion de productos ----------
const ALIAS: Record<string, string> = {
  nombre: "nombre",
  producto: "nombre",
  descripcion: "nombre",
  medida: "medida",
  costo: "costo",
  costodecompra: "costo",
  preciodecosto: "costo",
  porcentaje: "porcentaje",
  ganancia: "porcentaje",
  porcentajeganancia: "porcentaje",
  stock: "stock",
  cantidad: "stock",
  existencia: "stock",
  stockminimo: "stock_minimo",
  minimo: "stock_minimo",
};
const MAX_FILAS = 2000;

function norm(h: unknown): string {
  const s = String(h ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return s.replace(/[^a-z0-9]/g, "");
}

function aNumero(v: unknown): number | null {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  let t = String(v)
    .trim()
    .replace(/Gs\./g, "")
    .replace(/Gs/g, "")
    .replace(/%/g, "")
    .replace(/\s+/g, "")
    .replace(/\u00a0/g, "");
  if (t.includes(",") && t.includes(".")) {
    t =
      t.lastIndexOf(",") > t.lastIndexOf(".")
        ? t.replace(/\./g, "").replace(",", ".")
        : t.replace(/,/g, "");
  } else if (t.includes(",")) {
    t = /^\d{1,3}(,\d{3})+$/.test(t)
      ? t.replace(/,/g, "")
      : t.replace(",", ".");
  } else if (/^\d{1,3}(\.\d{3})+$/.test(t)) {
    t = t.replace(/\./g, "");
  }
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error("NaN");
  return n;
}

function parseCsvLines(text: string, sep: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === sep) {
        row.push(field);
        field = "";
      } else if (ch === "\r") {
        if (text[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function cellScalar(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return null;
  if (typeof val === "object") {
    if (val instanceof Date) return val.toISOString();
    if ("result" in val) return val.result ?? null;
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text).join("");
    }
    if ("text" in val) return val.text;
    if ("error" in val) return null;
  }
  return val;
}

async function leerTabla(file: Express.Multer.File): Promise<unknown[][]> {
  const nombre = (file.originalname || "").toLowerCase();
  const datos = file.buffer;
  if (nombre.endsWith(".xlsx")) {
    try {
      const wb = new ExcelJS.Workbook();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await wb.xlsx.load(datos as any);
      const ws = wb.worksheets[0];
      if (!ws) return [];
      const out: unknown[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const vals: unknown[] = [];
        const raw = row.values;
        if (Array.isArray(raw)) {
          for (let i = 1; i < raw.length; i++) {
            vals.push(cellScalar(raw[i] as ExcelJS.CellValue));
          }
        }
        out.push(vals);
      });
      return out;
    } catch {
      throw new AppError(
        "No se pudo leer el archivo de Excel. Probá guardarlo de nuevo como .xlsx o como CSV."
      );
    }
  }
  if (nombre.endsWith(".csv") || nombre.endsWith(".txt")) {
    let texto = datos.toString("utf8");
    if (texto.includes("\uFFFD")) {
      texto = datos.toString("latin1");
    }
    if (texto.startsWith("\ufeff")) texto = texto.slice(1);
    const primera = texto.trim() ? texto.split(/\r?\n/)[0] : "";
    const seps = [";", ",", "\t"];
    let sep = ";";
    let best = -1;
    for (const s of seps) {
      const cnt = primera.split(s).length - 1;
      if (cnt > best) {
        best = cnt;
        sep = s;
      }
    }
    return parseCsvLines(texto, sep);
  }
  throw new AppError(
    "Formato no admitido. Usá un archivo Excel (.xlsx) o CSV."
  );
}

function analizarImportacion(
  c: DatabaseSync,
  rawRows: unknown[][],
  pctDef: number
) {
  const rows = rawRows.filter(
    (r) => r && r.some((x) => x !== null && x !== undefined && String(x).trim() !== "")
  );
  if (!rows.length) throw new AppError("El archivo está vacío.");
  const hdr = rows[0].map((x) => ALIAS[norm(x)] ?? null);
  if (!hdr.includes("nombre") || !hdr.includes("costo")) {
    throw new AppError(
      "No encontré las columnas obligatorias: nombre y costo. Descargá la plantilla y usá esos títulos en la primera fila."
    );
  }
  if (rows.length - 1 > MAX_FILAS) {
    throw new AppError(
      `El archivo tiene más de ${MAX_FILAS} filas. Dividilo en partes.`
    );
  }
  const idx: Record<string, number> = {};
  for (let i = 0; i < hdr.length; i++) {
    const k = hdr[i];
    if (k && !(k in idx)) idx[k] = i;
  }
  const existentes = new Set<string>();
  for (const r of c
    .prepare("SELECT nombre, medida FROM productos")
    .all() as Array<{ nombre: string; medida: string }>) {
    existentes.add(
      `${r.nombre.trim().toLowerCase()}\0${r.medida.trim().toLowerCase()}`
    );
  }

  const validos: Array<{
    fila: number;
    nombre: string;
    medida: string;
    costo: number;
    porcentaje: number;
    precio: number;
    stock: number;
    stock_minimo: number;
  }> = [];
  const errores: Array<{ fila: number; error: string }> = [];
  const omitidos: Array<{ fila: number; nombre: string; motivo: string }> = [];
  const vistos = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const n = i + 1;
    const row = rows[i];
    const val = (k: string): unknown => {
      const col = idx[k];
      return col !== undefined && col < row.length ? row[col] : null;
    };
    const num = (k: string, etiqueta: string): number | null => {
      try {
        return aNumero(val(k));
      } catch {
        throw new Error(`${etiqueta} no es un número válido.`);
      }
    };

    try {
      const nombre = String(val("nombre") ?? "").trim();
      if (!nombre) throw new Error("Falta el nombre.");
      const medida = String(val("medida") ?? "").trim();
      const costoRaw = num("costo", "El costo");
      if (costoRaw === null || Number.isNaN(costoRaw) || costoRaw <= 0) {
        throw new Error("El costo debe ser un número mayor a cero.");
      }
      let pct = num("porcentaje", "El porcentaje");
      pct = pct === null ? pctDef : pct;
      if (Number.isNaN(pct) || pct < 0) {
        throw new Error("El porcentaje no puede ser negativo.");
      }
      const enteros: number[] = [];
      for (const [k, et] of [
        ["stock", "El stock"],
        ["stock_minimo", "El stock mínimo"],
      ]) {
        let v = num(k, et);
        v = v === null ? 0 : v;
        if (Number.isNaN(v) || v < 0 || v !== Math.trunc(v)) {
          throw new Error(`${et} debe ser un número entero, sin decimales.`);
        }
        enteros.push(Math.trunc(v));
      }

      const clave = `${nombre.toLowerCase()}\0${medida.toLowerCase()}`;
      if (existentes.has(clave) || vistos.has(clave)) {
        omitidos.push({
          fila: n,
          nombre: `${nombre} ${medida}`.trim(),
          motivo: "Ya existe un producto con ese nombre y medida.",
        });
        continue;
      }
      vistos.add(clave);
      const costo = Math.round(costoRaw);
      validos.push({
        fila: n,
        nombre,
        medida,
        costo,
        porcentaje: pct,
        precio: precioDe(costo, pct),
        stock: enteros[0],
        stock_minimo: enteros[1],
      });
    } catch (e) {
      errores.push({
        fila: n,
        error: e instanceof Error ? e.message : "Error en fila.",
      });
    }
  }
  return { validos, errores, omitidos };
}

app.get(
  "/api/productos/plantilla",
  loginRequerido,
  requiere("gestionar_productos"),
  (_req, res) => {
    const csvTxt =
      "nombre;medida;costo;porcentaje;stock;stock_minimo\r\n" +
      "Hierro 8 mm;12 m;48000;30;40;10\r\n" +
      "Alambre de atar;rollo 1 kg;14000;35;25;8\r\n";
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      "attachment; filename=plantilla-productos.csv"
    );
    res.send("\ufeff" + csvTxt);
  }
);

app.post(
  "/api/productos/importar",
  loginRequerido,
  requiere("gestionar_productos"),
  upload.single("archivo"),
  asyncHandler(async (req: AuthedRequest, res) => {
    const f = req.file;
    if (!f) throw new AppError("Elegí un archivo.");
    const pctStr = req.body?.porcentaje ?? "30";
    const pctDef = Number(pctStr || 30);
    if (!Number.isFinite(pctDef)) {
      throw new AppError("El porcentaje por defecto no es válido.");
    }
    if (pctDef < 0) {
      throw new AppError("El porcentaje por defecto no puede ser negativo.");
    }
    const rows = await leerTabla(f);
    if (req.body?.simular === "1") {
      const { validos, errores, omitidos } = analizarImportacion(
        db(),
        rows,
        pctDef
      );
      res.json({
        listos: validos.slice(0, 50),
        total_listos: validos.length,
        errores: errores.slice(0, 100),
        total_errores: errores.length,
        omitidos: omitidos.slice(0, 100),
        total_omitidos: omitidos.length,
      });
      return;
    }
    const uid = req.user!.id;
    const out = tx((c) => {
      const { validos, errores, omitidos } = analizarImportacion(
        c,
        rows,
        pctDef
      );
      if (errores.length) {
        throw new AppError(
          `El archivo tiene ${errores.length} fila(s) con errores. No se importó nada: corregilas y probá de nuevo.`
        );
      }
      if (!validos.length) {
        throw new AppError("No hay productos nuevos para importar.");
      }
      const f_ = ahora();
      for (const p of validos) {
        const cur = c
          .prepare(
            `INSERT INTO productos(nombre,medida,costo_vigente,porcentaje_ganancia,precio_venta,stock_actual,stock_minimo)
             VALUES(?,?,?,?,?,?,?)`
          )
          .run(
            p.nombre,
            p.medida,
            p.costo,
            p.porcentaje,
            p.precio,
            p.stock,
            p.stock_minimo
          );
        const newId = Number(cur.lastInsertRowid);
        c.prepare(
          `INSERT INTO historial_costos_precios(producto_id,fecha_hora,costo_nuevo,precio_nuevo,origen,usuario_id)
           VALUES(?,?,?,?,'importacion',?)`
        ).run(newId, f_, p.costo, p.precio, uid);
        if (p.stock) {
          c.prepare(
            `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,usuario_id,motivo)
             VALUES(?,?,'inventario_inicial',?,?,?,'Importación desde archivo')`
          ).run(newId, f_, p.stock, p.stock, uid);
        }
      }
      return { importados: validos.length, omitidos: omitidos.length };
    });
    res.json(out);
  })
);

// ---------- inventario ----------
function ajustarStock(
  c: DatabaseSync,
  pid: number,
  nuevo: number,
  motivo: string,
  uid: number
): number {
  const p = Number.isInteger(pid)
    ? (c
        .prepare("SELECT * FROM productos WHERE id=? AND activo=1")
        .get(pid) as
        | {
            id: number;
            nombre: string;
            medida: string;
            stock_actual: number;
          }
        | undefined)
    : undefined;
  if (!p) throw new AppError("Producto no encontrado.", 404);
  const delta = nuevo - p.stock_actual;
  if (delta === 0) return 0;
  const f = ahora();
  c.prepare("UPDATE productos SET stock_actual=? WHERE id=?").run(nuevo, pid);
  c.prepare(
    `INSERT INTO movimientos_stock(producto_id,fecha_hora,tipo,cantidad,stock_resultante,usuario_id,motivo)
     VALUES(?,?,?,?,?,?,?)`
  ).run(
    pid,
    f,
    delta > 0 ? "ajuste_entrada" : "ajuste_salida",
    delta,
    nuevo,
    uid,
    motivo
  );
  c.prepare(
    "INSERT INTO auditoria(usuario_id,fecha_hora,accion,tabla,registro_id,detalle,motivo) VALUES(?,?,'stock_ajustado','productos',?,?,?)"
  ).run(
    uid,
    f,
    pid,
    `${`${p.nombre} ${p.medida}`.trim()}: ${p.stock_actual} -> ${nuevo}`,
    motivo
  );
  return delta;
}

app.post(
  "/api/inventario/ajuste",
  loginRequerido,
  requiere("ajustar_stock"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const nuevo = entero(d.nuevo_stock, "El stock nuevo");
    const motivo = txt(d, "motivo");
    if (!motivo) throw new AppError("Elegí el motivo del ajuste.");
    const nota = txt(d, "nota");
    tx((c) => {
      if (
        !ajustarStock(
          c,
          Number(d.producto_id),
          nuevo,
          motivo + (nota ? `: ${nota}` : ""),
          req.user!.id
        )
      ) {
        throw new AppError(
          "El stock nuevo es igual al actual. No hay nada que ajustar."
        );
      }
    });
    res.json({ ok: true });
  }
);

app.post(
  "/api/inventario/conteo",
  loginRequerido,
  requiere("ajustar_stock"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const items = Array.isArray(d.items)
      ? (d.items as Array<Record<string, unknown>>)
      : [];
    if (!items.length) throw new AppError("No cargaste ningún conteo.");
    const n = tx((c) => {
      let count = 0;
      for (const it of items) {
        if (
          ajustarStock(
            c,
            Number(it.producto_id),
            entero(it.contado, "El conteo"),
            "Conteo físico",
            req.user!.id
          )
        ) {
          count++;
        }
      }
      return count;
    });
    res.json({ ajustados: n });
  }
);

app.put(
  "/api/productos/:pid/minimo",
  loginRequerido,
  requiere("ajustar_stock"),
  (req, res) => {
    const pid = Number(req.params.pid);
    const d = bodyObj(req);
    const m = entero(d.stock_minimo, "El stock mínimo");
    tx((c) => {
      if (
        !Number.isInteger(pid) ||
        !c.prepare("SELECT 1 FROM productos WHERE id=?").get(pid)
      ) {
        throw new AppError("Producto no encontrado.", 404);
      }
      c.prepare("UPDATE productos SET stock_minimo=? WHERE id=?").run(m, pid);
    });
    res.json({ ok: true });
  }
);

app.get("/api/productos/:pid/movimientos", loginRequerido, (req, res) => {
  const pid = Number(req.params.pid);
  const rows = db()
    .prepare(
      `SELECT m.fecha_hora, m.tipo, m.cantidad, m.stock_resultante, COALESCE(m.motivo,'') AS motivo,
              COALESCE(u.nombre,'') AS usuario,
              CASE WHEN m.tipo IN ('venta','anulacion_venta') THEN (SELECT numero FROM ventas WHERE id=m.referencia_id) ELSE m.referencia_id END AS ref
       FROM movimientos_stock m LEFT JOIN usuarios u ON u.id=m.usuario_id
       WHERE m.producto_id=? ORDER BY m.id DESC LIMIT 200`
    )
    .all(pid);
  res.json(rows);
});

// ---------- proveedores y clientes ----------
app.get(
  "/api/proveedores",
  loginRequerido,
  requiere("proveedores"),
  (_req, res) => {
    const rows = db()
      .prepare(
        `SELECT p.id, p.nombre, p.ruc, p.telefono, p.ciudad, p.contacto, p.notas,
                COALESCE(SUM(CASE WHEN c.estado='registrada' THEN c.total END),0) AS total, MAX(c.fecha_hora) AS ultima
         FROM proveedores p LEFT JOIN compras c ON c.proveedor_id=p.id WHERE p.activo=1 GROUP BY p.id ORDER BY p.nombre`
      )
      .all();
    res.json(rows);
  }
);

app.post(
  "/api/proveedores",
  loginRequerido,
  requiere("proveedores"),
  (req, res) => {
    const d = bodyObj(req);
    const n = nombreFicha(d);
    tx((c) => {
      if (c.prepare("SELECT 1 FROM proveedores WHERE nombre=?").get(n)) {
        throw new AppError("Ya existe un proveedor con ese nombre.");
      }
      c.prepare(
        "INSERT INTO proveedores(nombre,ruc,telefono,ciudad,contacto,notas) VALUES(?,?,?,?,?,?)"
      ).run(
        n,
        txt(d, "ruc"),
        txt(d, "telefono"),
        txt(d, "ciudad"),
        txt(d, "contacto"),
        txt(d, "notas")
      );
    });
    res.json({ ok: true });
  }
);

app.put(
  "/api/proveedores/:pid",
  loginRequerido,
  requiere("proveedores"),
  (req, res) => {
    const pid = Number(req.params.pid);
    const d = bodyObj(req);
    tx((c) => {
      if (
        !Number.isInteger(pid) ||
        !c.prepare("SELECT 1 FROM proveedores WHERE id=?").get(pid)
      ) {
        throw new AppError("Proveedor no encontrado.", 404);
      }
      if ("activo" in d) {
        c.prepare("UPDATE proveedores SET activo=? WHERE id=?").run(
          d.activo ? 1 : 0,
          pid
        );
      } else {
        const n = nombreFicha(d);
        if (
          c
            .prepare("SELECT 1 FROM proveedores WHERE nombre=? AND id<>?")
            .get(n, pid)
        ) {
          throw new AppError("Ya existe un proveedor con ese nombre.");
        }
        c.prepare(
          "UPDATE proveedores SET nombre=?, ruc=?, telefono=?, ciudad=?, contacto=?, notas=? WHERE id=?"
        ).run(
          n,
          txt(d, "ruc"),
          txt(d, "telefono"),
          txt(d, "ciudad"),
          txt(d, "contacto"),
          txt(d, "notas"),
          pid
        );
      }
    });
    res.json({ ok: true });
  }
);

app.get(
  "/api/proveedores/:pid/compras",
  loginRequerido,
  requiere("proveedores"),
  (req, res) => {
    const pid = Number(req.params.pid);
    const rows = db()
      .prepare(
        `SELECT c.fecha_hora, c.nro_comprobante, c.lugar_compra, p.nombre || ' ' || p.medida AS producto, d.cantidad, d.costo_unitario
         FROM compras c JOIN compras_detalle d ON d.compra_id=c.id JOIN productos p ON p.id=d.producto_id
         WHERE c.proveedor_id=? AND c.estado='registrada' ORDER BY c.id DESC, d.id LIMIT 200`
      )
      .all(pid);
    res.json(rows);
  }
);

app.get("/api/clientes", loginRequerido, requiere("clientes"), (_req, res) => {
  const rows = db()
    .prepare(
      `SELECT c.id, c.nombre, c.ruc_ci, c.telefono, c.direccion, c.notas,
              COALESCE(SUM(CASE WHEN v.estado='completada' THEN v.total END),0) AS total, MAX(v.fecha_hora) AS ultima
       FROM clientes c LEFT JOIN ventas v ON v.cliente_id=c.id WHERE c.activo=1 GROUP BY c.id ORDER BY c.nombre`
    )
    .all();
  res.json(rows);
});

app.post("/api/clientes", loginRequerido, requiere("clientes"), (req, res) => {
  const d = bodyObj(req);
  const n = nombreFicha(d);
  tx((c) => {
    c.prepare(
      "INSERT INTO clientes(nombre,ruc_ci,telefono,direccion,notas) VALUES(?,?,?,?,?)"
    ).run(
      n,
      txt(d, "ruc_ci"),
      txt(d, "telefono"),
      txt(d, "direccion"),
      txt(d, "notas")
    );
  });
  res.json({ ok: true });
});

app.put(
  "/api/clientes/:cid",
  loginRequerido,
  requiere("clientes"),
  (req, res) => {
    const cid = Number(req.params.cid);
    const d = bodyObj(req);
    tx((c) => {
      if (
        !Number.isInteger(cid) ||
        !c.prepare("SELECT 1 FROM clientes WHERE id=?").get(cid)
      ) {
        throw new AppError("Cliente no encontrado.", 404);
      }
      if ("activo" in d) {
        c.prepare("UPDATE clientes SET activo=? WHERE id=?").run(
          d.activo ? 1 : 0,
          cid
        );
      } else {
        c.prepare(
          "UPDATE clientes SET nombre=?, ruc_ci=?, telefono=?, direccion=?, notas=? WHERE id=?"
        ).run(
          nombreFicha(d),
          txt(d, "ruc_ci"),
          txt(d, "telefono"),
          txt(d, "direccion"),
          txt(d, "notas"),
          cid
        );
      }
    });
    res.json({ ok: true });
  }
);

app.get(
  "/api/clientes/:cid/ventas",
  loginRequerido,
  requiere("clientes"),
  (req, res) => {
    const cid = Number(req.params.cid);
    const rows = db()
      .prepare(
        "SELECT numero, fecha_hora, total, estado FROM ventas WHERE cliente_id=? ORDER BY id DESC LIMIT 100"
      )
      .all(cid);
    res.json(rows);
  }
);

// ---------- respaldos ----------
const NOMBRE_OK = /^[A-Za-z0-9._-]+\.db$/;

function validarRespaldo(filePath: string): void {
  const fd = fs.openSync(filePath, "r");
  try {
    const hdr = Buffer.alloc(16);
    fs.readSync(fd, hdr, 0, 16, 0);
    if (hdr.toString("ascii") !== "SQLite format 3\0") {
      throw new AppError("El archivo no es un respaldo válido.");
    }
  } finally {
    fs.closeSync(fd);
  }

  let c: DatabaseSync | null = null;
  let ok = "";
  const tablas = new Set<string>();
  let n = 0;
  try {
    c = conectar(filePath, true);
    const integrity = c.prepare("PRAGMA integrity_check").get() as Record<
      string,
      string
    >;
    ok = Object.values(integrity)[0] ?? "";
    for (const r of c
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as Array<{ name: string }>) {
      tablas.add(r.name);
    }
    if (tablas.has("usuarios")) {
      const cnt = c
        .prepare("SELECT COUNT(*) AS n FROM usuarios")
        .get() as { n: number };
      n = cnt.n;
    }
  } catch {
    throw new AppError("El archivo no es un respaldo válido.");
  } finally {
    c?.close();
  }

  if (
    ok !== "ok" ||
    !tablas.has("usuarios") ||
    !tablas.has("productos") ||
    !tablas.has("ventas") ||
    n === 0
  ) {
    throw new AppError("El archivo no es un respaldo válido de este sistema.");
  }
}

async function restaurarDesde(srcPath: string): Promise<void> {
  validarRespaldo(srcPath);
  await copiarDb(path.join(BACKUPS, `antes-de-restaurar-${stampAhora()}.db`));

  const src = conectar(srcPath, true);
  try {
    await backup(src, DB_PATH);
  } catch {
    throw new AppError(
      "No se pudo restaurar porque la base está en uso. Probá de nuevo en unos segundos."
    );
  } finally {
    src.close();
  }
  activeDb.close();
  activeDb = conectar();
  initDb(activeDb);
  depurar();
  sessionEpoch++;
}

app.get("/api/respaldos", loginRequerido, requiere("respaldos"), (_req, res) => {
  const out: Array<{
    nombre: string;
    tamano: number;
    tipo: string;
    fecha: string;
  }> = [];
  for (const f of fs.readdirSync(BACKUPS)) {
    if (NOMBRE_OK.test(f)) {
      const st = fs.statSync(path.join(BACKUPS, f));
      const tipo = f.startsWith("pos-")
        ? "Automático"
        : f.startsWith("manual-")
        ? "Manual"
        : f.startsWith("antes-")
        ? "Seguridad"
        : "Otro";
      const fecha = formatFechaMs(st.mtimeMs);
      out.push({ nombre: f, tamano: st.size, tipo, fecha });
    }
  }
  out.sort((a, b) => (a.fecha < b.fecha ? 1 : a.fecha > b.fecha ? -1 : 0));
  res.json(out);
});

app.post(
  "/api/respaldos",
  loginRequerido,
  requiere("respaldos"),
  asyncHandler(async (_req, res) => {
    const nombre = `manual-${stampAhora()}.db`;
    await copiarDb(path.join(BACKUPS, nombre));
    depurar();
    res.json({ nombre });
  })
);

app.get(
  "/api/respaldos/:nombre/descargar",
  loginRequerido,
  requiere("respaldos"),
  (req, res) => {
    const nombre = String(req.params.nombre);
    const full = path.join(BACKUPS, nombre);
    if (!NOMBRE_OK.test(nombre) || !fs.existsSync(full)) {
      throw new AppError("Respaldo no encontrado.", 404);
    }
    res.download(full, `respaldo-pos-hierros-${nombre}`);
  }
);

app.post(
  "/api/respaldos/restaurar",
  loginRequerido,
  requiere("respaldos"),
  upload.single("archivo"),
  asyncHandler(async (req, res) => {
    if (req.file) {
      const tmp = path.join(BACKUPS, "subido-temporal.tmp");
      fs.writeFileSync(tmp, req.file.buffer);
      try {
        await restaurarDesde(tmp);
      } finally {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      }
    } else {
      const d = bodyObj(req);
      const nombre = typeof d.nombre === "string" ? d.nombre : "";
      const full = path.join(BACKUPS, nombre);
      if (!NOMBRE_OK.test(nombre) || !fs.existsSync(full)) {
        throw new AppError("Respaldo no encontrado.", 404);
      }
      await restaurarDesde(full);
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  })
);

// ---------- presupuestos ----------
app.get(
  "/api/presupuestos",
  loginRequerido,
  requiere("presupuestos"),
  (_req, res) => {
    const rows = db()
      .prepare("SELECT * FROM presupuestos ORDER BY id DESC LIMIT 200")
      .all() as Array<Record<string, unknown>>;
    const out = rows.map((r) => ({
      ...r,
      estado: estadoEfectivo({
        estado: String(r.estado),
        valido_hasta: String(r.valido_hasta),
      }),
    }));
    res.json(out);
  }
);

app.get(
  "/api/presupuestos/:pid",
  loginRequerido,
  requiere("presupuestos"),
  (req, res) => {
    const pid = Number(req.params.pid);
    const c = db();
    const r = Number.isInteger(pid)
      ? (c.prepare("SELECT * FROM presupuestos WHERE id=?").get(pid) as
          | Record<string, unknown>
          | undefined)
      : undefined;
    if (!r) throw new AppError("Presupuesto no encontrado.", 404);
    const items = c
      .prepare(
        `SELECT d.producto_id, d.nombre_producto, d.cantidad, d.precio_unitario, d.subtotal,
                p.precio_venta AS precio_actual, p.stock_actual
         FROM presupuestos_detalle d JOIN productos p ON p.id=d.producto_id
         WHERE d.presupuesto_id=? ORDER BY d.id`
      )
      .all(pid) as Array<{
      producto_id: number;
      nombre_producto: string;
      cantidad: number;
      precio_unitario: number;
      subtotal: number;
      precio_actual: number;
      stock_actual: number;
    }>;

    const negRow = c
      .prepare("SELECT valor FROM configuracion WHERE clave='negocio_nombre'")
      .get() as { valor: string };
    const t: string[] = [
      negRow.valor.toUpperCase(),
      `PRESUPUESTO Nº ${String(r.numero).padStart(6, "0")}`,
      "No válido como factura",
      String(r.fecha_hora),
      `Válido hasta: ${r.valido_hasta}`,
    ];
    if (r.cliente) t.push(`Cliente: ${r.cliente}`);
    t.push("-".repeat(32));
    for (const i of items) {
      t.push(
        `${i.cantidad} x ${i.nombre_producto}\n      ${gs(
          i.precio_unitario
        )}  =  ${gs(i.subtotal)}`
      );
    }
    t.push("-".repeat(32), `TOTAL: ${gs(Number(r.total))} Gs.`);
    if (r.observaciones) t.push(String(r.observaciones));
    t.push("Los precios pueden cambiar después de la fecha de validez.");

    res.json({
      ...r,
      estado: estadoEfectivo({
        estado: String(r.estado),
        valido_hasta: String(r.valido_hasta),
      }),
      items,
      texto: t.join("\n"),
    });
  }
);

app.post(
  "/api/presupuestos",
  loginRequerido,
  requiere("presupuestos"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const items = Array.isArray(d.items)
      ? (d.items as Array<Record<string, unknown>>)
      : [];
    if (!items.length) {
      throw new AppError("Agregá al menos un producto al presupuesto.");
    }
    const dias = entero(d.validez_dias ?? 7, "La validez", 1);

    const result = tx((c) => {
      const pedido = new Map<number, number>();
      for (const it of items) {
        const pid = Number(it.producto_id);
        const q = entero(it.cantidad, "La cantidad", 1);
        pedido.set(pid, (pedido.get(pid) ?? 0) + q);
      }

      interface ProdRow {
        id: number;
        nombre: string;
        medida: string;
        precio_venta: number;
      }
      const lineas: Array<[ProdRow, number, number]> = [];
      let total = 0;
      for (const [pid, q] of pedido.entries()) {
        const p = Number.isInteger(pid)
          ? (c
              .prepare("SELECT * FROM productos WHERE id=? AND activo=1")
              .get(pid) as ProdRow | undefined)
          : undefined;
        if (!p) throw new AppError("Producto no encontrado.", 404);
        const sub = q * p.precio_venta;
        total += sub;
        lineas.push([p, q, sub]);
      }

      const maxNum = c
        .prepare("SELECT COALESCE(MAX(numero),0) AS m FROM presupuestos")
        .get() as { m: number };
      const numero = maxNum.m + 1;
      const hasta = fechaMasDias(dias);
      const cur = c
        .prepare(
          `INSERT INTO presupuestos(numero,fecha_hora,valido_hasta,cliente,observaciones,usuario_id,total)
           VALUES(?,?,?,?,?,?,?)`
        )
        .run(
          numero,
          ahora(),
          hasta,
          txt(d, "cliente"),
          txt(d, "observaciones"),
          req.user!.id,
          total
        );
      const presid = Number(cur.lastInsertRowid);
      for (const [p, q, sub] of lineas) {
        c.prepare(
          `INSERT INTO presupuestos_detalle(presupuesto_id,producto_id,nombre_producto,cantidad,precio_unitario,subtotal)
           VALUES(?,?,?,?,?,?)`
        ).run(
          presid,
          p.id,
          `${p.nombre} ${p.medida}`.trim(),
          q,
          p.precio_venta,
          sub
        );
      }
      return { id: presid, numero };
    });
    res.json(result);
  }
);

app.post(
  "/api/presupuestos/:pid/rechazar",
  loginRequerido,
  requiere("presupuestos"),
  (req, res) => {
    const pid = Number(req.params.pid);
    tx((c) => {
      const r = Number.isInteger(pid)
        ? (c.prepare("SELECT * FROM presupuestos WHERE id=?").get(pid) as
            | { estado: string }
            | undefined)
        : undefined;
      if (!r) throw new AppError("Presupuesto no encontrado.", 404);
      if (r.estado !== "pendiente") {
        throw new AppError("Solo se puede rechazar un presupuesto pendiente.");
      }
      c.prepare("UPDATE presupuestos SET estado='rechazado' WHERE id=?").run(
        pid
      );
    });
    res.json({ ok: true });
  }
);

// ---------- reportes ----------
app.get(
  "/api/reportes",
  loginRequerido,
  requiere("ver_reportes"),
  (req, res) => {
    const hoy = hoyIso();
    const desde =
      typeof req.query.desde === "string" && req.query.desde
        ? req.query.desde
        : hoy;
    const hasta =
      typeof req.query.hasta === "string" && req.query.hasta
        ? req.query.hasta
        : hoy;
    if (!isIsoDate(desde) || !isIsoDate(hasta)) {
      throw new AppError("Las fechas no son válidas.");
    }
    if (desde > hasta) {
      throw new AppError(
        "La fecha desde no puede ser posterior a la fecha hasta."
      );
    }

    const c = db();
    const w = "v.estado='completada' AND date(v.fecha_hora) BETWEEN ? AND ?";
    const gan = "SUM((d.precio_unitario-d.costo_unitario)*d.cantidad)";

    const v = c
      .prepare(`SELECT COUNT(*) n, COALESCE(SUM(total),0) t FROM ventas v WHERE ${w}`)
      .get(desde, hasta) as { n: number; t: number };
    const g = c
      .prepare(
        `SELECT COALESCE(${gan},0) g, COALESCE(SUM(d.costo_unitario*d.cantidad),0) costo FROM ventas_detalle d JOIN ventas v ON v.id=d.venta_id WHERE ${w}`
      )
      .get(desde, hasta) as { g: number; costo: number };

    const pagos: Record<string, number> = {};
    for (const r of c
      .prepare(
        `SELECT p.forma_pago f, SUM(p.monto) m FROM pagos_venta p JOIN ventas v ON v.id=p.venta_id WHERE ${w} GROUP BY p.forma_pago`
      )
      .all(desde, hasta) as Array<{ f: string; m: number }>) {
      pagos[r.f] = r.m;
    }

    const porDia = c
      .prepare(
        `SELECT date(v.fecha_hora) fecha, COUNT(DISTINCT v.id) tickets, SUM(d.subtotal) total, ${gan} ganancia FROM ventas v JOIN ventas_detalle d ON d.venta_id=v.id WHERE ${w} GROUP BY date(v.fecha_hora) ORDER BY fecha DESC`
      )
      .all(desde, hasta);

    const top = c
      .prepare(
        `SELECT d.nombre_producto producto, SUM(d.cantidad) cantidad, SUM(d.subtotal) monto, ${gan} ganancia FROM ventas_detalle d JOIN ventas v ON v.id=d.venta_id WHERE ${w} GROUP BY d.producto_id ORDER BY cantidad DESC LIMIT 50`
      )
      .all(desde, hasta);

    const bajo = c
      .prepare(
        "SELECT nombre, medida, stock_actual, stock_minimo FROM productos WHERE activo=1 AND stock_actual<=stock_minimo ORDER BY stock_actual, nombre"
      )
      .all();

    const hace30 = fechaMasDias(-30);
    const sin = c
      .prepare(
        `SELECT nombre, medida, stock_actual FROM productos p WHERE activo=1 AND stock_actual>0
         AND NOT EXISTS (SELECT 1 FROM ventas_detalle d JOIN ventas v ON v.id=d.venta_id WHERE d.producto_id=p.id
         AND v.estado='completada' AND date(v.fecha_hora)>=?) ORDER BY stock_actual DESC`
      )
      .all(hace30);

    res.json({
      desde,
      hasta,
      tickets: v.n,
      total: v.t,
      promedio: v.n ? Math.trunc(v.t / v.n) : 0,
      ganancia: g.g,
      costo: g.costo,
      pagos,
      por_dia: porDia,
      mas_vendidos: top,
      stock_bajo: bajo,
      sin_movimiento: sin,
    });
  }
);

// ---------- caja ----------
app.get("/api/caja", loginRequerido, requiere("caja"), (_req, res) => {
  const c = db();
  const ab = cajaAbierta(c);
  const historial = c
    .prepare("SELECT * FROM cajas WHERE estado='cerrada' ORDER BY id DESC LIMIT 15")
    .all();
  if (ab) {
    res.json({
      abierta: true,
      id: ab.id,
      abierta_en: ab.abierta_en,
      monto_inicial: ab.monto_inicial,
      ...resumenCaja(c, ab),
      historial,
    });
    return;
  }
  res.json({ abierta: false, historial });
});

app.post(
  "/api/caja/abrir",
  loginRequerido,
  requiere("caja"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const monto = entero(d.monto_inicial ?? 0, "El monto inicial");
    tx((c) => {
      if (cajaAbierta(c)) throw new AppError("Ya hay una caja abierta.");
      c.prepare(
        "INSERT INTO cajas(abierta_en,usuario_apertura_id,monto_inicial) VALUES(?,?,?)"
      ).run(ahora(), req.user!.id, monto);
    });
    res.json({ ok: true });
  }
);

const CONCEPTOS: Record<string, string> = {
  gasto: "egreso",
  retiro: "egreso",
  ingreso_varios: "ingreso",
};

app.post(
  "/api/caja/movimiento",
  loginRequerido,
  requiere("caja"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const concepto = txt(d, "concepto");
    if (!Object.prototype.hasOwnProperty.call(CONCEPTOS, concepto)) {
      throw new AppError("Elegí el tipo de movimiento.");
    }
    const monto = entero(d.monto, "El monto", 1);
    const desc = txt(d, "descripcion");
    if (!desc) throw new AppError("Escribí una descripción del movimiento.");

    tx((c) => {
      const caja = cajaAbierta(c);
      if (!caja) throw new AppError("Abrí la caja para registrar movimientos.");
      const tipo = CONCEPTOS[concepto];
      if (tipo === "egreso" && resumenCaja(c, caja).efectivo_esperado < monto) {
        throw new AppError(
          "No hay suficiente efectivo en caja para este egreso."
        );
      }
      c.prepare(
        `INSERT INTO movimientos_caja(caja_id,fecha_hora,tipo,concepto,forma_pago,monto,descripcion,usuario_id)
         VALUES(?,?,?,?,'efectivo',?,?,?)`
      ).run(caja.id, ahora(), tipo, concepto, monto, desc, req.user!.id);
    });
    res.json({ ok: true });
  }
);

app.post(
  "/api/caja/cerrar",
  loginRequerido,
  requiere("caja"),
  (req: AuthedRequest, res) => {
    const d = bodyObj(req);
    const contado = entero(d.efectivo_contado, "El efectivo contado");
    const result = tx((c) => {
      const ab = cajaAbierta(c);
      if (!ab) throw new AppError("No hay una caja abierta.");
      const esperado = resumenCaja(c, ab).efectivo_esperado;
      c.prepare(
        `UPDATE cajas SET cerrada_en=?,usuario_cierre_id=?,efectivo_esperado=?,efectivo_contado=?,diferencia=?,
         observaciones=?,estado='cerrada' WHERE id=?`
      ).run(
        ahora(),
        req.user!.id,
        esperado,
        contado,
        contado - esperado,
        txt(d, "observaciones"),
        ab.id
      );
      return { esperado, contado, diferencia: contado - esperado };
    });
    res.json(result);
  }
);

// ---------- static frontend ----------
app.use(express.static(STATIC_DIR));
app.get(["/movil", "/movil/"], (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, "movil.html"));
});
app.get("/", (_req, res) => {
  res.sendFile(path.join(STATIC_DIR, "index.html"));
});

// ---------- error handler ----------
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.code).json({ error: err.message });
    return;
  }
  console.error(err);
  res.status(500).json({ error: "Ocurrió un error interno." });
});

initDb(activeDb);
await respaldoInicial();

const PORT = 3000;
app.listen(PORT, "0.0.0.0", () => {
  console.log(`POS Hierros escuchando en http://0.0.0.0:${PORT}`);
});
