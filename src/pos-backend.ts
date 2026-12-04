import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type DocumentData,
  type Unsubscribe,
} from "firebase/firestore";
import type { User } from "firebase/auth";
import {
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogleAccount,
  signOutGoogleAccount,
  subscribeGoogleAuth,
} from "./firebase.js";

class AppError extends Error {
  code: number;
  constructor(msg: string, code = 400) {
    super(msg);
    this.code = code;
  }
}

type Rol = "administrador" | "cajero" | "deposito";

const ROLES: Record<string, string> = {
  administrador: "Administrador",
  cajero: "Cajero / Vendedor",
  deposito: "Depósito",
};

const PERMISOS: Record<string, string[]> = {
  administrador: [
    "ver_costos",
    "gestionar_productos",
    "ajustar_stock",
    "compras",
    "vender",
    "anular_venta",
    "presupuestos",
    "clientes",
    "proveedores",
    "caja",
    "ver_reportes",
    "respaldos",
    "usuarios",
  ],
  cajero: ["vender", "presupuestos", "clientes", "caja"],
  deposito: [
    "ver_costos",
    "ajustar_stock",
    "compras",
    "proveedores",
  ],
};

function permisosDe(rol: string): Set<string> {
  return new Set(PERMISOS[rol] ?? []);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function ahoraLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function hoyLocal(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function fechaMasDiasLocal(dias: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dias);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function redondear100(n: number): number {
  return Math.round(n / 100) * 100;
}

function gs(n: number): string {
  const i = Math.trunc(n);
  return i.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function txt(d: Record<string, unknown>, k: string, maxLen = 500): string {
  const v = d[k];
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  return s.slice(0, maxLen);
}

function entero(v: unknown, campo: string, minimo = 0): number {
  if (v === null || v === undefined || String(v).trim() === "") {
    throw new AppError(`${campo} es obligatorio.`);
  }
  const n = Number(String(v).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new AppError(`${campo} debe ser un número entero.`);
  }
  if (n < minimo) {
    throw new AppError(
      minimo === 0
        ? `${campo} no puede ser negativo.`
        : `${campo} debe ser al menos ${minimo}.`
    );
  }
  return n;
}

function porcentajeVal(v: unknown): number {
  if (v === null || v === undefined || String(v).trim() === "") {
    throw new AppError("El porcentaje de ganancia no es válido.");
  }
  const p = Number(String(v).trim());
  if (!Number.isFinite(p)) {
    throw new AppError("El porcentaje de ganancia no es válido.");
  }
  if (p < 0 || p > 10000) {
    throw new AppError("El porcentaje de ganancia debe estar entre 0 y 10000.");
  }
  return p;
}

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Pure JS SHA-256 fallback if WebCrypto is unavailable in non-secure HTTP contexts
function sha256Fallback(ascii: string): string {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));
  const maxWord = Math.pow(2, 32);
  let result = "";
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;
  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;
  const isComposite: Record<number, boolean> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = true;
      hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
    }
  }
  ascii += "\x80";
  while ((ascii.length % 64) - 56) ascii += "\x00";
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;
  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15],
        w2 = w[i - 2];
      const a = hash[0],
        e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }
  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? "0" : "") + b.toString(16);
    }
  }
  return result;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const buf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return sha256Fallback(unescape(encodeURIComponent(input)));
}

function randomSalt(): string {
  const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  const arr = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < 16; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < 16; i++) out += chars[arr[i] % chars.length];
  return out;
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomSalt();
  const hex = await sha256Hex(`${salt}:${password}`);
  return `sha256$${salt}$${hex}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "sha256") return false;
  const expected = await sha256Hex(`${parts[1]}:${password}`);
  return expected === parts[2];
}

// ---------- Reactive In-Memory Store + Live Firestore Sync ----------
const CORE_COLS = [
  "appUsers",
  "productos",
  "clientes",
  "proveedores",
  "compras",
  "ventas",
  "presupuestos",
  "cajas",
  "movimientosCaja",
] as const;

interface ColEntry {
  docs: Map<string, DocumentData & { id: string }>;
  list: Array<DocumentData & { id: string }>;
  loaded: boolean;
  ready: Promise<void>;
  resolveReady: (() => void) | null;
  unsub: Unsubscribe | null;
}

interface WorkspaceStore {
  uid: string;
  wsData: DocumentData | null;
  wsLoaded: boolean;
  wsReady: Promise<void>;
  resolveWsReady: (() => void) | null;
  wsUnsub: Unsubscribe | null;
  cols: Map<string, ColEntry>;
  creatingWs: Promise<DocumentData> | null;
  lastLocalWriteAt: number;
}

let store: WorkspaceStore | null = null;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function destroyStore(): void {
  if (!store) return;
  if (store.wsUnsub) store.wsUnsub();
  for (const c of store.cols.values()) {
    if (c.unsub) c.unsub();
  }
  store = null;
}

function scheduleUiSyncNotification(col: string): void {
  if (typeof window === "undefined") return;
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    window.dispatchEvent(new CustomEvent("hsf-data-changed", { detail: { col } }));
  }, 80);
}

function subscribeCollectionInStore(s: WorkspaceStore, colName: string): ColEntry {
  const existing = s.cols.get(colName);
  if (existing) return existing;

  let resolveFn: (() => void) | null = null;
  const ready = new Promise<void>((res) => {
    resolveFn = res;
  });

  const entry: ColEntry = {
    docs: new Map(),
    list: [],
    loaded: false,
    ready,
    resolveReady: resolveFn,
    unsub: null,
  };
  s.cols.set(colName, entry);

  const q = query(
    collection(db, "workspaces", s.uid, colName),
    where("ownerUid", "==", s.uid)
  );

  entry.unsub = onSnapshot(
    q,
    (snap) => {
      if (store !== s) return;
      const nextDocs = new Map<string, DocumentData & { id: string }>();
      const nextList: Array<DocumentData & { id: string }> = [];
      snap.forEach((d) => {
        const obj = { id: d.id, ...(d.data() as DocumentData) };
        nextDocs.set(d.id, obj);
        nextList.push(obj);
      });
      entry.docs = nextDocs;
      entry.list = nextList;
      const wasLoaded = entry.loaded;
      entry.loaded = true;
      if (entry.resolveReady) {
        entry.resolveReady();
        entry.resolveReady = null;
      }
      if (wasLoaded && !snap.metadata.hasPendingWrites && Date.now() - s.lastLocalWriteAt > 300) {
        scheduleUiSyncNotification(colName);
      }
    },
    (err) => {
      if (entry.resolveReady) {
        entry.resolveReady();
        entry.resolveReady = null;
      }
      console.warn(`Sync warning on ${colName}:`, err);
    }
  );

  return entry;
}

function initStoreForUid(uid: string): WorkspaceStore {
  if (store && store.uid === uid) return store;
  destroyStore();

  let resolveWs: (() => void) | null = null;
  const wsReady = new Promise<void>((res) => {
    resolveWs = res;
  });

  const s: WorkspaceStore = {
    uid,
    wsData: null,
    wsLoaded: false,
    wsReady,
    resolveWsReady: resolveWs,
    wsUnsub: null,
    cols: new Map(),
    creatingWs: null,
    lastLocalWriteAt: 0,
  };
  store = s;

  const wsRef = doc(db, "workspaces", uid);
  s.wsUnsub = onSnapshot(
    wsRef,
    (snap) => {
      if (store !== s) return;
      s.wsData = snap.exists() ? snap.data() : null;
      s.wsLoaded = true;
      if (s.resolveWsReady) {
        s.resolveWsReady();
        s.resolveWsReady = null;
      }
    },
    (err) => {
      if (s.resolveWsReady) {
        s.resolveWsReady();
        s.resolveWsReady = null;
      }
      console.warn("Workspace sync warning:", err);
    }
  );

  // Warm up all operational collections in parallel right away
  for (const colName of CORE_COLS) {
    subscribeCollectionInStore(s, colName);
  }

  return s;
}

function getActiveStore(uid: string): WorkspaceStore {
  if (store && store.uid === uid) return store;
  return initStoreForUid(uid);
}

// ---------- State & Session ----------
const SESSION_HINT_KEY = "hsf_session_hint_v1";

function saveSessionHint(hint: Record<string, unknown> | null): void {
  try {
    if (hint) localStorage.setItem(SESSION_HINT_KEY, JSON.stringify(hint));
    else localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // ignore storage errors
  }
}

let currentGoogleUser: User | null = null;
let googleReadyResolve: (() => void) | null = null;
const googleReadyPromise = new Promise<void>((resolve) => {
  googleReadyResolve = resolve;
});
setTimeout(() => {
  if (googleReadyResolve) {
    googleReadyResolve();
    googleReadyResolve = null;
  }
}, 4000);

subscribeGoogleAuth((u) => {
  const prevUid = currentGoogleUser?.uid || null;
  currentGoogleUser = u;
  if (u && u.emailVerified) {
    getActiveStore(u.uid);
  } else {
    destroyStore();
    saveSessionHint(null);
  }
  if (googleReadyResolve) {
    googleReadyResolve();
    googleReadyResolve = null;
  }
  if (prevUid !== (u?.uid || null)) {
    window.dispatchEvent(new CustomEvent("hsf-auth-changed", { detail: { user: u } }));
  }
});

function sessionKey(uid: string): string {
  return `hsf_app_user_${uid}`;
}

function getSavedAppUserId(uid: string): string | null {
  try {
    return localStorage.getItem(sessionKey(uid));
  } catch {
    return null;
  }
}

function setSavedAppUserId(uid: string, userId: string | null): void {
  try {
    if (userId) localStorage.setItem(sessionKey(uid), userId);
    else {
      localStorage.removeItem(sessionKey(uid));
      saveSessionHint(null);
    }
  } catch {
    // ignore storage restriction
  }
}

function requireGoogleUser(): User {
  if (!currentGoogleUser) {
    throw new AppError("Vinculá primero tu cuenta de Google.", 401);
  }
  if (!currentGoogleUser.emailVerified) {
    throw new AppError("La cuenta de Google debe tener el correo verificado.", 401);
  }
  return currentGoogleUser;
}

function wsPath(uid: string, col?: string, id?: string): string {
  if (!col) return `workspaces/${uid}`;
  if (!id) return `workspaces/${uid}/${col}`;
  return `workspaces/${uid}/${col}/${id}`;
}

async function listCol<T extends DocumentData>(
  uid: string,
  colName: string
): Promise<Array<T & { id: string }>> {
  const s = getActiveStore(uid);
  const entry = subscribeCollectionInStore(s, colName);
  if (!entry.loaded) {
    await entry.ready;
  }
  return entry.list as Array<T & { id: string }>;
}

async function listColFresh<T extends DocumentData>(
  uid: string,
  colName: string
): Promise<Array<T & { id: string }>> {
  const path = wsPath(uid, colName);
  try {
    const q = query(
      collection(db, "workspaces", uid, colName),
      where("ownerUid", "==", uid)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as T) }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

function getDocFromStore(
  uid: string,
  colName: string,
  id: string
): (DocumentData & { id: string }) | undefined {
  const s = getActiveStore(uid);
  const entry = s.cols.get(colName);
  return entry?.docs.get(id);
}

async function ensureWorkspace(uid: string): Promise<DocumentData> {
  const s = getActiveStore(uid);
  if (!s.wsLoaded) {
    await s.wsReady;
  }
  if (s.wsData) return s.wsData;
  if (s.creatingWs) return s.creatingWs;

  const path = wsPath(uid);
  const ref = doc(db, "workspaces", uid);
  const initial = {
    ownerUid: uid,
    negocioNombre: "Hierros San Francisco",
    nextVentaNumero: 1,
    nextPresupuestoNumero: 1,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  s.wsData = { ...initial, createdAt: new Date(), updatedAt: new Date() };
  s.creatingWs = (async () => {
    try {
      await setDoc(ref, initial);
      return s.wsData!;
    } catch (err) {
      s.wsData = null;
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      s.creatingWs = null;
    }
  })();
  return s.creatingWs;
}

type BatchOp =
  | { type: "set"; ref: ReturnType<typeof doc>; data: Record<string, unknown> }
  | { type: "update"; ref: ReturnType<typeof doc>; data: Record<string, unknown> }
  | { type: "delete"; ref: ReturnType<typeof doc> };

function sanitizeLocalData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === "createdAt" || k === "updatedAt") {
      out[k] = new Date();
    } else {
      out[k] = v;
    }
  }
  return out;
}

function applyOpsToStore(s: WorkspaceStore, ops: BatchOp[]): void {
  s.lastLocalWriteAt = Date.now();
  for (const op of ops) {
    const parts = op.ref.path.split("/");
    if (parts.length === 2 && parts[0] === "workspaces" && parts[1] === s.uid) {
      if (op.type === "set") {
        s.wsData = sanitizeLocalData(op.data);
      } else if (op.type === "update" && s.wsData) {
        s.wsData = { ...s.wsData, ...sanitizeLocalData(op.data) };
      }
      continue;
    }
    if (parts.length === 4 && parts[0] === "workspaces" && parts[1] === s.uid) {
      const colName = parts[2];
      const docId = parts[3];
      const entry = s.cols.get(colName);
      if (!entry) continue;
      if (op.type === "set") {
        const clean = { id: docId, ...sanitizeLocalData(op.data) };
        entry.docs.set(docId, clean);
      } else if (op.type === "update") {
        const prev = entry.docs.get(docId);
        if (prev) {
          entry.docs.set(docId, { ...prev, ...sanitizeLocalData(op.data), id: docId });
        }
      } else {
        entry.docs.delete(docId);
      }
      entry.list = Array.from(entry.docs.values());
    }
  }
}

async function commitOps(
  ops: BatchOp[],
  pathHint: string,
  options?: { waitForServer?: boolean }
): Promise<void> {
  const uid = currentGoogleUser?.uid;
  if (uid && store && store.uid === uid) {
    applyOpsToStore(store, ops);
  }

  const runCommit = async () => {
    try {
      for (let i = 0; i < ops.length; i += 400) {
        const chunk = ops.slice(i, i + 400);
        const batch = writeBatch(db);
        for (const op of chunk) {
          if (op.type === "set") batch.set(op.ref, op.data);
          else if (op.type === "update") batch.update(op.ref, op.data);
          else batch.delete(op.ref);
        }
        await batch.commit();
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, pathHint);
    }
  };

  const commitPromise = runCommit();
  const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;

  if (options?.waitForServer && isOnline) {
    await commitPromise;
  } else {
    commitPromise.catch((err) => {
      console.error("Background Firestore sync error:", err);
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("hsf-sync-error", { detail: { message: err instanceof Error ? err.message : String(err) } }));
      }
    });
  }
}

interface AppUserDoc {
  ownerUid: string;
  nombre: string;
  usuario: string;
  claveHash: string;
  rol: Rol;
  activo: boolean;
}

async function requireAppSession(perm?: string): Promise<{
  uid: string;
  google: User;
  user: AppUserDoc & { id: string };
}> {
  const g = requireGoogleUser();
  const uid = g.uid;
  const users = await listCol<AppUserDoc>(uid, "appUsers");
  const savedId = getSavedAppUserId(uid);
  const active = savedId
    ? users.find((u) => u.id === savedId && u.activo)
    : undefined;
  if (!active) {
    saveSessionHint(null);
    throw new AppError("Iniciá sesión para continuar.", 401);
  }
  if (perm && !permisosDe(active.rol).has(perm)) {
    throw new AppError("Tu usuario no tiene permiso para esta acción.", 403);
  }
  return { uid, google: g, user: active };
}

function resumenCaja(
  caja: DocumentData & { id: string },
  movs: Array<DocumentData & { id: string }>
) {
  const rel = movs.filter((m) => m.cajaId === caja.id);
  let ve = 0;
  let vt = 0;
  let oi = 0;
  let eg = 0;
  for (const m of rel) {
    if (m.formaPago === "efectivo") {
      if (m.tipo === "ingreso" && m.concepto === "venta") ve += Number(m.monto || 0);
      else if (m.tipo === "ingreso") oi += Number(m.monto || 0);
      else eg += Number(m.monto || 0);
    } else if (m.formaPago === "transferencia" && m.concepto === "venta") {
      vt += Number(m.monto || 0);
    }
  }
  const inicial = Number(caja.montoInicial || 0);
  return {
    ventas_efectivo: ve,
    ventas_transferencia: vt,
    otros_ingresos: oi,
    egresos: eg,
    efectivo_esperado: inicial + ve + oi - eg,
    movimientos: rel
      .slice()
      .sort((a, b) => String(a.fechaHora).localeCompare(String(b.fechaHora)))
      .map((m) => ({
        id: m.id,
        caja_id: m.cajaId,
        fecha_hora: m.fechaHora,
        tipo: m.tipo,
        concepto: m.concepto,
        forma_pago: m.formaPago,
        monto: m.monto,
        referencia_id: m.referenciaId,
        descripcion: m.descripcion,
      })),
  };
}

function formatTicket(v: {
  numero: number;
  fechaHora: string;
  clienteNombre: string;
  usuarioNombre: string;
  items: Array<{ nombre: string; cantidad: number; precio_unitario: number; subtotal: number }>;
  total: number;
  pagoEfectivo: number;
  pagoTransferencia: number;
  vuelto: number;
  estado: string;
  anuladaEn: string;
  motivoAnulacion: string;
  copia?: boolean;
}): string {
  const numStr = String(v.numero).padStart(6, "0");
  const lines = [
    "HIERROS SAN FRANCISCO",
    `${v.copia ? "COPIA DE TICKET - " : ""}VENTA N.º ${numStr}`,
    `Fecha: ${v.fechaHora}`,
  ];
  if (v.clienteNombre) lines.push(`Cliente: ${v.clienteNombre}`);
  if (v.usuarioNombre) lines.push(`Atendió: ${v.usuarioNombre}`);
  lines.push("----------------------------------------");
  for (const it of v.items) {
    lines.push(`${it.nombre}`);
    lines.push(`  ${it.cantidad} x ${gs(it.precio_unitario)} Gs. = ${gs(it.subtotal)} Gs.`);
  }
  lines.push("----------------------------------------");
  lines.push(`TOTAL:           ${gs(v.total)} Gs.`);
  if (v.pagoEfectivo > 0) lines.push(`Efectivo:        ${gs(v.pagoEfectivo)} Gs.`);
  if (v.pagoTransferencia > 0) lines.push(`Transferencia:   ${gs(v.pagoTransferencia)} Gs.`);
  if (v.vuelto > 0) lines.push(`Vuelto:          ${gs(v.vuelto)} Gs.`);
  if (v.estado === "anulada") {
    lines.push("----------------------------------------");
    lines.push(`*** VENTA ANULADA (${v.anuladaEn}) ***`);
    lines.push(`Motivo: ${v.motivoAnulacion}`);
  }
  lines.push("----------------------------------------");
  lines.push("Documento no válido como factura fiscal.");
  return lines.join("\n");
}

function mapProductoOut(p: DocumentData & { id: string }, verCostos: boolean) {
  const base: Record<string, unknown> = {
    id: p.id,
    nombre: p.nombre,
    medida: p.medida || "",
    precio_venta: p.precioVenta,
    stock_actual: p.stockActual,
    stock_minimo: p.stockMinimo,
    activo: p.activo ? 1 : 0,
  };
  if (verCostos) {
    base.costo_vigente = p.costoVigente;
    base.porcentaje_ganancia = p.porcentajeGanancia;
  }
  return base;
}

const LOCAL_BACKUPS_KEY = "hsf_backup_log";
function recordBackupHistory(entry: { nombre: string; fecha: string; resumen: string }) {
  try {
    const raw = localStorage.getItem(LOCAL_BACKUPS_KEY);
    const list = raw ? (JSON.parse(raw) as Array<{ nombre: string; fecha: string; resumen: string }>) : [];
    list.unshift(entry);
    localStorage.setItem(LOCAL_BACKUPS_KEY, JSON.stringify(list.slice(0, 20)));
  } catch {
    // ignore
  }
}

function getBackupHistory(): Array<{ nombre: string; fecha: string; resumen: string }> {
  try {
    const raw = localStorage.getItem(LOCAL_BACKUPS_KEY);
    return raw ? (JSON.parse(raw) as Array<{ nombre: string; fecha: string; resumen: string }>) : [];
  } catch {
    return [];
  }
}

function downloadJsonFile(filename: string, obj: unknown): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

const BACKUP_SUBCOLS = [
  "appUsers",
  "productos",
  "historialPrecios",
  "movimientosStock",
  "proveedores",
  "clientes",
  "compras",
  "ventas",
  "presupuestos",
  "cajas",
  "movimientosCaja",
  "auditoria",
] as const;

async function exportFullWorkspaceBackup(uid: string) {
  const wsData = await ensureWorkspace(uid);
  const entries = await Promise.all(
    BACKUP_SUBCOLS.map(async (c) => {
      const rows = await listColFresh<DocumentData>(uid, c);
      return [
        c,
        rows.map((r) => {
          const copy: Record<string, unknown> = { ...r };
          delete copy.createdAt;
          delete copy.updatedAt;
          return copy;
        }),
      ] as const;
    })
  );
  const collections: Record<string, Array<Record<string, unknown>>> = Object.fromEntries(entries);
  return {
    app: "Hierros San Francisco",
    version: 1,
    fecha: ahoraLocal(),
    workspace: {
      negocioNombre: String(wsData.negocioNombre || "Hierros San Francisco"),
      nextVentaNumero: Number(wsData.nextVentaNumero || 1),
      nextPresupuestoNumero: Number(wsData.nextPresupuestoNumero || 1),
    },
    collections,
  };
}

// ---------- Unified API Router ----------
export async function posApi(
  rawPath: string,
  method = "GET",
  body?: unknown
): Promise<unknown> {
  await googleReadyPromise;
  const m = method.toUpperCase();
  const [pathOnly, qs] = rawPath.split("?");
  const params = new URLSearchParams(qs || "");
  const d = (body && typeof body === "object" && !Array.isArray(body)
    ? body
    : {}) as Record<string, unknown>;

  // ---- AUTH & ME ----
  if (pathOnly === "/me" && m === "GET") {
    if (!currentGoogleUser) {
      saveSessionHint(null);
      return { logged: false, googleLinked: false, setup: false };
    }
    const uid = currentGoogleUser.uid;
    const [, users] = await Promise.all([
      ensureWorkspace(uid),
      listCol<AppUserDoc>(uid, "appUsers"),
    ]);
    const savedId = getSavedAppUserId(uid);
    const active = savedId
      ? users.find((u) => u.id === savedId && u.activo)
      : undefined;
    if (active) {
      const meObj = {
        logged: true,
        googleLinked: true,
        googleEmail: currentGoogleUser.email || "",
        googleName: currentGoogleUser.displayName || "",
        googlePhoto: currentGoogleUser.photoURL || "",
        id: active.id,
        nombre: active.nombre,
        usuario: active.usuario,
        rol: active.rol,
        rol_nombre: ROLES[active.rol] ?? active.rol,
        permisos: Array.from(permisosDe(active.rol)).sort(),
      };
      saveSessionHint(meObj);
      return meObj;
    }
    saveSessionHint(null);
    return {
      logged: false,
      googleLinked: true,
      googleEmail: currentGoogleUser.email || "",
      googleName: currentGoogleUser.displayName || "",
      googlePhoto: currentGoogleUser.photoURL || "",
      setup: users.length === 0,
    };
  }

  if (pathOnly === "/setup" && m === "POST") {
    const g = requireGoogleUser();
    const uid = g.uid;
    const [, existing] = await Promise.all([
      ensureWorkspace(uid),
      listCol<AppUserDoc>(uid, "appUsers"),
    ]);
    if (existing.length > 0) {
      throw new AppError("El sistema ya fue configurado.", 403);
    }
    const nombre = txt(d, "nombre", 100);
    const usuario = txt(d, "usuario", 60);
    const clave = typeof d.clave === "string" ? d.clave : "";
    if (!nombre || !usuario || clave.length < 6) {
      throw new AppError(
        "Completá el nombre y el usuario. La clave debe tener al menos 6 caracteres."
      );
    }
    const userId = newId();
    const claveHash = await hashPassword(clave);
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "appUsers", userId),
          data: {
            ownerUid: uid,
            nombre,
            usuario,
            claveHash,
            rol: "administrador",
            activo: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "appUsers", userId)
    );
    setSavedAppUserId(uid, userId);
    return { ok: true };
  }

  if (pathOnly === "/login" && m === "POST") {
    const g = requireGoogleUser();
    const uid = g.uid;
    const usuario = txt(d, "usuario", 60);
    const clave = typeof d.clave === "string" ? d.clave : "";
    const users = await listCol<AppUserDoc>(uid, "appUsers");
    const u = users.find(
      (x) => x.activo && x.usuario.toLowerCase() === usuario.toLowerCase()
    );
    if (!u || !(await verifyPassword(clave, u.claveHash))) {
      throw new AppError("Usuario o clave incorrectos.", 401);
    }
    setSavedAppUserId(uid, u.id);
    return { ok: true };
  }

  if (pathOnly === "/logout" && m === "POST") {
    if (currentGoogleUser) setSavedAppUserId(currentGoogleUser.uid, null);
    saveSessionHint(null);
    return { ok: true };
  }

  // ---- BOOTSTRAP (Single fast in-memory bundle) ----
  if (pathOnly === "/bootstrap" && m === "GET") {
    const { uid, user } = await requireAppSession();
    const perms = permisosDe(user.rol);
    const verCostos = perms.has("ver_costos");

    const tasks: Array<Promise<void>> = [
      listCol(uid, "productos").then(() => undefined),
    ];
    if (perms.has("clientes")) tasks.push(listCol(uid, "clientes").then(() => undefined), listCol(uid, "ventas").then(() => undefined));
    if (perms.has("proveedores")) tasks.push(listCol(uid, "proveedores").then(() => undefined), listCol(uid, "compras").then(() => undefined));
    if (perms.has("compras")) tasks.push(listCol(uid, "compras").then(() => undefined));
    if (perms.has("presupuestos")) tasks.push(listCol(uid, "presupuestos").then(() => undefined));
    if (perms.has("caja")) tasks.push(listCol(uid, "cajas").then(() => undefined), listCol(uid, "movimientosCaja").then(() => undefined));
    await Promise.all(tasks);

    const productos = (await listCol(uid, "productos"))
      .filter((p) => p.activo)
      .sort((a, b) =>
        `${a.nombre} ${a.medida || ""}`.localeCompare(`${b.nombre} ${b.medida || ""}`)
      )
      .map((p) => mapProductoOut(p, verCostos));

    let clientes: unknown[] = [];
    if (perms.has("clientes")) {
      const clis = (await listCol(uid, "clientes"))
        .filter((c) => c.activo)
        .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
      const ventas = await listCol(uid, "ventas");
      const totals = new Map<string, number>();
      for (const v of ventas) {
        if (v.estado === "completada" && v.clienteId) {
          totals.set(v.clienteId, (totals.get(v.clienteId) || 0) + Number(v.total || 0));
        }
      }
      clientes = clis.map((c) => ({
        id: c.id,
        nombre: c.nombre,
        ruc_ci: c.rucCi || "",
        telefono: c.telefono || "",
        direccion: c.direccion || "",
        notas: c.notas || "",
        total: totals.get(c.id) || 0,
      }));
    }

    let proveedores: unknown[] = [];
    if (perms.has("proveedores")) {
      const prvs = (await listCol(uid, "proveedores"))
        .filter((p) => p.activo)
        .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
      const comprasAll = await listCol(uid, "compras");
      const totals = new Map<string, number>();
      for (const c of comprasAll) {
        if (c.proveedorId) {
          totals.set(c.proveedorId, (totals.get(c.proveedorId) || 0) + Number(c.total || 0));
        }
      }
      proveedores = prvs.map((p) => ({
        id: p.id,
        nombre: p.nombre,
        ruc: p.ruc || "",
        telefono: p.telefono || "",
        ciudad: p.ciudad || "",
        contacto: p.contacto || "",
        notas: p.notas || "",
        total: totals.get(p.id) || 0,
      }));
    }

    let compras: unknown[] = [];
    if (perms.has("compras")) {
      const list = (await listCol(uid, "compras"))
        .sort((a, b) => String(b.fechaHora).localeCompare(String(a.fechaHora)))
        .slice(0, 60);
      for (const c of list) {
        for (const it of (c.items as Array<Record<string, unknown>>) || []) {
          compras.push({
            id: c.id,
            fecha_hora: c.fechaHora,
            proveedor: c.proveedorNombre || "",
            nro_comprobante: c.nroComprobante || "",
            lugar_compra: c.lugarCompra || "",
            producto: it.nombre_producto || "",
            cantidad: it.cantidad || 0,
            costo_unitario: it.costo_unitario || 0,
            total: c.total,
            estado: c.estado,
          });
        }
      }
    }

    let presupuestos: unknown[] = [];
    if (perms.has("presupuestos")) {
      const hoy = hoyLocal();
      presupuestos = (await listCol(uid, "presupuestos"))
        .sort((a, b) => Number(b.numero) - Number(a.numero))
        .map((p) => ({
          id: p.id,
          numero: p.numero,
          fecha_hora: p.fechaHora,
          valido_hasta: p.validoHasta,
          cliente: p.cliente || "",
          observaciones: p.observaciones || "",
          total: p.total,
          estado: p.estado === "pendiente" && String(p.validoHasta) < hoy ? "vencido" : String(p.estado),
          items: p.items || [],
        }));
    }

    let caja: Record<string, unknown> = { abierta: false, historial: [], movimientos: [] };
    if (perms.has("caja")) {
      const cajas = await listCol(uid, "cajas");
      const movs = await listCol(uid, "movimientosCaja");
      const ab = cajas.find((c) => c.estado === "abierta");
      const historial = cajas
        .filter((c) => c.estado === "cerrada")
        .sort((a, b) => String(b.abiertaEn).localeCompare(String(a.abiertaEn)))
        .slice(0, 15)
        .map((c) => ({
          id: c.id,
          abierta_en: c.abiertaEn,
          cerrada_en: c.cerradaEn,
          efectivo_esperado: c.efectivoEsperado,
          efectivo_contado: c.efectivoContado,
          diferencia: c.diferencia,
        }));
      if (ab) {
        caja = {
          abierta: true,
          id: ab.id,
          abierta_en: ab.abiertaEn,
          monto_inicial: ab.montoInicial,
          ...resumenCaja(ab, movs),
          historial,
        };
      } else {
        caja = { abierta: false, historial, movimientos: [] };
      }
    }

    return { productos, clientes, proveedores, compras, presupuestos, caja };
  }

  // ---- PRODUCTOS ----
  if (pathOnly === "/productos" && m === "GET") {
    const { uid, user } = await requireAppSession();
    const verCostos = permisosDe(user.rol).has("ver_costos");
    const rows = (await listCol(uid, "productos"))
      .filter((p) => p.activo)
      .sort((a, b) =>
        `${a.nombre} ${a.medida || ""}`.localeCompare(`${b.nombre} ${b.medida || ""}`)
      );
    return rows.map((p) => mapProductoOut(p, verCostos));
  }

  if (pathOnly === "/productos" && m === "POST") {
    const { uid, user } = await requireAppSession("gestionar_productos");
    await ensureWorkspace(uid);
    const nombre = txt(d, "nombre", 140);
    if (!nombre) throw new AppError("Escribí el nombre del producto.");
    const medida = txt(d, "medida", 80);
    const costo = entero(d.costo, "El costo");
    const porcentaje = porcentajeVal(d.porcentaje);
    const stock = entero(d.stock ?? 0, "El stock inicial");
    const stockMin = entero(d.stock_minimo ?? 0, "El stock mínimo");
    const precio = redondear100(costo * (1 + porcentaje / 100));

    const prodId = newId();
    const nowStr = ahoraLocal();
    const ops: BatchOp[] = [
      {
        type: "set",
        ref: doc(db, "workspaces", uid, "productos", prodId),
        data: {
          ownerUid: uid,
          nombre,
          medida,
          costoVigente: costo,
          porcentajeGanancia: porcentaje,
          precioVenta: precio,
          stockActual: stock,
          stockMinimo: stockMin,
          activo: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
    ];
    if (stock > 0) {
      const movId = newId();
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosStock", movId),
        data: {
          ownerUid: uid,
          productoId: prodId,
          fechaHora: nowStr,
          tipo: "inventario_inicial",
          cantidad: stock,
          stockResultante: stock,
          referenciaId: prodId,
          motivo: "Stock inicial al cargar producto",
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }
    await commitOps(ops, wsPath(uid, "productos", prodId));
    return { id: prodId, precio_venta: precio };
  }

  const prodMatch = pathOnly.match(/^\/productos\/([^/]+)$/);
  if (prodMatch && m === "PUT") {
    const pid = prodMatch[1];
    const { uid, user } = await requireAppSession("gestionar_productos");
    await listCol(uid, "productos");
    const p = getDocFromStore(uid, "productos", pid);
    if (!p) throw new AppError("Producto no encontrado.", 404);
    const costo = entero(d.costo, "El costo");
    const porcentaje = porcentajeVal(d.porcentaje);
    const precio = redondear100(costo * (1 + porcentaje / 100));
    const histId = newId();
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "productos", pid),
          data: {
            costoVigente: costo,
            porcentajeGanancia: porcentaje,
            precioVenta: precio,
            updatedAt: serverTimestamp(),
          },
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "historialPrecios", histId),
          data: {
            ownerUid: uid,
            productoId: pid,
            fechaHora: ahoraLocal(),
            costoAnterior: Number(p.costoVigente || 0),
            costoNuevo: costo,
            precioAnterior: Number(p.precioVenta || 0),
            precioNuevo: precio,
            origen: "correccion_manual",
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            createdAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "productos", pid)
    );
    return { precio_venta: precio };
  }

  const prodMinMatch = pathOnly.match(/^\/productos\/([^/]+)\/minimo$/);
  if (prodMinMatch && m === "PUT") {
    const pid = prodMinMatch[1];
    const { uid } = await requireAppSession("ajustar_stock");
    await listCol(uid, "productos");
    const p = getDocFromStore(uid, "productos", pid);
    if (!p) throw new AppError("Producto no encontrado.", 404);
    const stockMin = entero(d.stock_minimo, "El stock mínimo");
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "productos", pid),
          data: { stockMinimo: stockMin, updatedAt: serverTimestamp() },
        },
      ],
      wsPath(uid, "productos", pid)
    );
    return { ok: true };
  }

  const prodMovMatch = pathOnly.match(/^\/productos\/([^/]+)\/movimientos$/);
  if (prodMovMatch && m === "GET") {
    const pid = prodMovMatch[1];
    const { uid } = await requireAppSession();
    const rows = (await listCol(uid, "movimientosStock"))
      .filter((x) => x.productoId === pid)
      .sort((a, b) => String(b.fechaHora).localeCompare(String(a.fechaHora)))
      .slice(0, 60);
    return rows.map((x) => ({
      id: x.id,
      fecha_hora: x.fechaHora,
      tipo: x.tipo,
      cantidad: x.cantidad,
      stock_resultante: x.stockResultante,
      motivo: x.motivo || "",
      usuario: x.usuarioNombre || "",
    }));
  }

  if (pathOnly === "/productos/importar/confirmar" && m === "POST") {
    const { uid, user } = await requireAppSession("gestionar_productos");
    const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
    if (!items.length) throw new AppError("No hay productos para importar.");
    const existing = await listCol(uid, "productos");
    const existingKeys = new Set(
      existing
        .filter((p) => p.activo)
        .map((p) => `${String(p.nombre).toLowerCase()}||${String(p.medida || "").toLowerCase()}`)
    );
    const nowStr = ahoraLocal();
    const ops: BatchOp[] = [];
    let creados = 0;
    for (const row of items) {
      const nombre = txt(row, "nombre", 140);
      if (!nombre) continue;
      const medida = txt(row, "medida", 80);
      const key = `${nombre.toLowerCase()}||${medida.toLowerCase()}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      const costo = entero(row.costo, "El costo", 0);
      const porcentaje = porcentajeVal(row.porcentaje);
      const stock = entero(row.stock ?? 0, "El stock", 0);
      const stockMin = entero(row.stock_minimo ?? 0, "El stock mínimo", 0);
      const precio = redondear100(costo * (1 + porcentaje / 100));
      const pid = newId();
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "productos", pid),
        data: {
          ownerUid: uid,
          nombre,
          medida,
          costoVigente: costo,
          porcentajeGanancia: porcentaje,
          precioVenta: precio,
          stockActual: stock,
          stockMinimo: stockMin,
          activo: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      });
      if (stock > 0) {
        const movId = newId();
        ops.push({
          type: "set",
          ref: doc(db, "workspaces", uid, "movimientosStock", movId),
          data: {
            ownerUid: uid,
            productoId: pid,
            fechaHora: nowStr,
            tipo: "inventario_inicial",
            cantidad: stock,
            stockResultante: stock,
            referenciaId: pid,
            motivo: "Importación desde archivo",
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            createdAt: serverTimestamp(),
          },
        });
      }
      creados++;
    }
    if (ops.length) await commitOps(ops, wsPath(uid, "productos"));
    return { creados };
  }

  // ---- INVENTARIO AJUSTES / CONTEO ----
  if (pathOnly === "/inventario/ajuste" && m === "POST") {
    const { uid, user } = await requireAppSession("ajustar_stock");
    const pid = txt(d, "producto_id", 128);
    const motivoBase = txt(d, "motivo", 200);
    const nota = txt(d, "nota", 100);
    if (!motivoBase) throw new AppError("Elegí el motivo del ajuste.");
    const motivo = (motivoBase + (nota ? `: ${nota}` : "")).slice(0, 300);
    const nuevo = entero(d.nuevo_stock, "El stock nuevo", 0);
    await listCol(uid, "productos");
    const p = getDocFromStore(uid, "productos", pid);
    if (!p) throw new AppError("Producto no encontrado.", 404);
    const actual = Number(p.stockActual || 0);
    const delta = nuevo - actual;
    if (delta === 0) {
      throw new AppError("El stock nuevo es igual al actual. No hay nada que ajustar.");
    }
    const movId = newId();
    const auditId = newId();
    const nowStr = ahoraLocal();
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "productos", pid),
          data: { stockActual: nuevo, updatedAt: serverTimestamp() },
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "movimientosStock", movId),
          data: {
            ownerUid: uid,
            productoId: pid,
            fechaHora: nowStr,
            tipo: delta > 0 ? "ajuste_entrada" : "ajuste_salida",
            cantidad: delta,
            stockResultante: nuevo,
            referenciaId: pid,
            motivo,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            createdAt: serverTimestamp(),
          },
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "auditoria", auditId),
          data: {
            ownerUid: uid,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            fechaHora: nowStr,
            accion: "stock_ajustado",
            tabla: "productos",
            registroId: pid,
            detalle: `${p.nombre}: ${actual} -> ${nuevo}`.slice(0, 500),
            motivo,
            createdAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "productos", pid)
    );
    return { ok: true };
  }

  if (pathOnly === "/inventario/conteo" && m === "POST") {
    const { uid, user } = await requireAppSession("ajustar_stock");
    const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
    if (!items.length) throw new AppError("No hay conteos para aplicar.");
    const allProds = await listCol(uid, "productos");
    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    const nowStr = ahoraLocal();
    const ops: BatchOp[] = [];
    let ajustados = 0;
    for (const it of items) {
      const pid = txt(it, "producto_id", 128);
      const prod = prodMap.get(pid);
      if (!prod) continue;
      const contado = entero(it.contado, "La cantidad contada", 0);
      const actual = Number(prod.stockActual || 0);
      const diff = contado - actual;
      if (diff === 0) continue;
      ops.push({
        type: "update",
        ref: doc(db, "workspaces", uid, "productos", pid),
        data: { stockActual: contado, updatedAt: serverTimestamp() },
      });
      const movId = newId();
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosStock", movId),
        data: {
          ownerUid: uid,
          productoId: pid,
          fechaHora: nowStr,
          tipo: diff > 0 ? "ajuste_entrada" : "ajuste_salida",
          cantidad: diff,
          stockResultante: contado,
          referenciaId: pid,
          motivo: "Conteo físico",
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
      ajustados++;
    }
    if (ops.length) await commitOps(ops, wsPath(uid, "productos"));
    return { ajustados };
  }

  // ---- CLIENTES & PROVEEDORES ----
  if (pathOnly === "/clientes" && m === "GET") {
    const { uid } = await requireAppSession("clientes");
    const [clisRaw, ventas] = await Promise.all([
      listCol(uid, "clientes"),
      listCol(uid, "ventas"),
    ]);
    const clis = clisRaw
      .filter((c) => c.activo)
      .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
    const totals = new Map<string, number>();
    for (const v of ventas) {
      if (v.estado === "completada" && v.clienteId) {
        totals.set(v.clienteId, (totals.get(v.clienteId) || 0) + Number(v.total || 0));
      }
    }
    return clis.map((c) => ({
      id: c.id,
      nombre: c.nombre,
      ruc_ci: c.rucCi || "",
      telefono: c.telefono || "",
      direccion: c.direccion || "",
      notas: c.notas || "",
      total: totals.get(c.id) || 0,
    }));
  }

  if (pathOnly === "/clientes" && m === "POST") {
    const { uid } = await requireAppSession("clientes");
    await ensureWorkspace(uid);
    const nombre = txt(d, "nombre", 140);
    if (!nombre) throw new AppError("Escribí el nombre.");
    const cid = newId();
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "clientes", cid),
          data: {
            ownerUid: uid,
            nombre,
            rucCi: txt(d, "ruc_ci", 40),
            telefono: txt(d, "telefono", 40),
            direccion: txt(d, "direccion", 200),
            notas: txt(d, "notas", 500),
            activo: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "clientes", cid)
    );
    return { id: cid };
  }

  const cliMatch = pathOnly.match(/^\/clientes\/([^/]+)$/);
  if (cliMatch && m === "PUT") {
    const cid = cliMatch[1];
    const { uid } = await requireAppSession("clientes");
    await listCol(uid, "clientes");
    const existing = getDocFromStore(uid, "clientes", cid);
    if (!existing) throw new AppError("Cliente no encontrado.", 404);
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (d.activo === false) {
      patch.activo = false;
    } else {
      const nombre = txt(d, "nombre", 140);
      if (!nombre) throw new AppError("Escribí el nombre.");
      patch.nombre = nombre;
      patch.rucCi = txt(d, "ruc_ci", 40);
      patch.telefono = txt(d, "telefono", 40);
      patch.direccion = txt(d, "direccion", 200);
      patch.notas = txt(d, "notas", 500);
    }
    await commitOps(
      [{ type: "update", ref: doc(db, "workspaces", uid, "clientes", cid), data: patch }],
      wsPath(uid, "clientes", cid)
    );
    return { ok: true };
  }

  const cliHistMatch = pathOnly.match(/^\/clientes\/([^/]+)\/ventas$/);
  if (cliHistMatch && m === "GET") {
    const cid = cliHistMatch[1];
    const { uid } = await requireAppSession("clientes");
    return (await listCol(uid, "ventas"))
      .filter((v) => v.clienteId === cid)
      .sort((a, b) => String(b.fechaHora).localeCompare(String(a.fechaHora)))
      .map((v) => ({
        id: v.id,
        numero: v.numero,
        fecha_hora: v.fechaHora,
        total: v.total,
        estado: v.estado,
      }));
  }

  if (pathOnly === "/proveedores" && m === "GET") {
    const { uid } = await requireAppSession("proveedores");
    const [prvsRaw, compras] = await Promise.all([
      listCol(uid, "proveedores"),
      listCol(uid, "compras"),
    ]);
    const prvs = prvsRaw
      .filter((p) => p.activo)
      .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre)));
    const totals = new Map<string, number>();
    for (const c of compras) {
      if (c.proveedorId) {
        totals.set(c.proveedorId, (totals.get(c.proveedorId) || 0) + Number(c.total || 0));
      }
    }
    return prvs.map((p) => ({
      id: p.id,
      nombre: p.nombre,
      ruc: p.ruc || "",
      telefono: p.telefono || "",
      ciudad: p.ciudad || "",
      contacto: p.contacto || "",
      notas: p.notas || "",
      total: totals.get(p.id) || 0,
    }));
  }

  if (pathOnly === "/proveedores" && m === "POST") {
    const { uid } = await requireAppSession("proveedores");
    await ensureWorkspace(uid);
    const nombre = txt(d, "nombre", 140);
    if (!nombre) throw new AppError("Escribí el nombre.");
    const pid = newId();
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "proveedores", pid),
          data: {
            ownerUid: uid,
            nombre,
            ruc: txt(d, "ruc", 40),
            telefono: txt(d, "telefono", 40),
            ciudad: txt(d, "ciudad", 80),
            contacto: txt(d, "contacto", 100),
            notas: txt(d, "notas", 500),
            activo: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "proveedores", pid)
    );
    return { id: pid };
  }

  const prvMatch = pathOnly.match(/^\/proveedores\/([^/]+)$/);
  if (prvMatch && m === "PUT") {
    const pid = prvMatch[1];
    const { uid } = await requireAppSession("proveedores");
    await listCol(uid, "proveedores");
    const existing = getDocFromStore(uid, "proveedores", pid);
    if (!existing) throw new AppError("Proveedor no encontrado.", 404);
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (d.activo === false) {
      patch.activo = false;
    } else {
      const nombre = txt(d, "nombre", 140);
      if (!nombre) throw new AppError("Escribí el nombre.");
      patch.nombre = nombre;
      patch.ruc = txt(d, "ruc", 40);
      patch.telefono = txt(d, "telefono", 40);
      patch.ciudad = txt(d, "ciudad", 80);
      patch.contacto = txt(d, "contacto", 100);
      patch.notas = txt(d, "notas", 500);
    }
    await commitOps(
      [{ type: "update", ref: doc(db, "workspaces", uid, "proveedores", pid), data: patch }],
      wsPath(uid, "proveedores", pid)
    );
    return { ok: true };
  }

  const prvHistMatch = pathOnly.match(/^\/proveedores\/([^/]+)\/compras$/);
  if (prvHistMatch && m === "GET") {
    const pid = prvHistMatch[1];
    const { uid } = await requireAppSession("proveedores");
    const out: Array<Record<string, unknown>> = [];
    const list = (await listCol(uid, "compras"))
      .filter((c) => c.proveedorId === pid)
      .sort((a, b) => String(b.fechaHora).localeCompare(String(a.fechaHora)));
    for (const c of list) {
      for (const it of (c.items as Array<Record<string, unknown>>) || []) {
        out.push({
          id: c.id,
          fecha_hora: c.fechaHora,
          nro_comprobante: c.nroComprobante || "",
          lugar_compra: c.lugarCompra || "",
          producto: it.nombre_producto || "",
          cantidad: it.cantidad || 0,
          costo_unitario: it.costo_unitario || 0,
          total: c.total,
        });
      }
    }
    return out;
  }

  // ---- COMPRAS ----
  if (pathOnly === "/compras" && m === "GET") {
    const { uid } = await requireAppSession("compras");
    const out: Array<Record<string, unknown>> = [];
    const list = (await listCol(uid, "compras"))
      .sort((a, b) => String(b.fechaHora).localeCompare(String(a.fechaHora)))
      .slice(0, 60);
    for (const c of list) {
      for (const it of (c.items as Array<Record<string, unknown>>) || []) {
        out.push({
          id: c.id,
          fecha_hora: c.fechaHora,
          proveedor: c.proveedorNombre || "",
          nro_comprobante: c.nroComprobante || "",
          lugar_compra: c.lugarCompra || "",
          producto: it.nombre_producto || "",
          cantidad: it.cantidad || 0,
          costo_unitario: it.costo_unitario || 0,
          total: c.total,
          estado: c.estado,
        });
      }
    }
    return out;
  }

  if (pathOnly === "/compras" && m === "POST") {
    const { uid, user } = await requireAppSession("compras");
    const rawItems = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
    if (!rawItems.length) throw new AppError("Agregá al menos un producto a la compra.");
    if (rawItems.length > 100) throw new AppError("Máximo 100 ítems por compra.");

    const formaPago = txt(d, "forma_pago", 20) === "efectivo_caja" ? "efectivo_caja" : "otro";
    const provNombre = txt(d, "proveedor", 140);
    const nroComprobante = txt(d, "nro_comprobante", 80);
    const lugarCompra = txt(d, "lugar_compra", 120);

    const [allProds, allProvs, allCajas, allMovCaja] = await Promise.all([
      listCol(uid, "productos"),
      listCol(uid, "proveedores"),
      listCol(uid, "cajas"),
      listCol(uid, "movimientosCaja"),
    ]);

    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    let total = 0;
    const itemsClean: Array<{
      producto_id: string;
      nombre_producto: string;
      cantidad: number;
      costo_unitario: number;
      subtotal: number;
    }> = [];

    for (const it of rawItems) {
      const pid = txt(it, "producto_id", 128);
      const p = prodMap.get(pid);
      if (!p || !p.activo) throw new AppError("Uno de los productos ya no existe.");
      const cantidad = entero(it.cantidad, "La cantidad", 1);
      const costoUnit = entero(it.costo_unitario ?? it.costo, "El costo unitario", 1);
      const subtotal = cantidad * costoUnit;
      total += subtotal;
      itemsClean.push({
        producto_id: pid,
        nombre_producto: `${p.nombre}${p.medida ? " " + p.medida : ""}`.trim(),
        cantidad,
        costo_unitario: costoUnit,
        subtotal,
      });
    }

    const cajaAbierta = allCajas.find((c) => c.estado === "abierta");
    if (formaPago === "efectivo_caja") {
      if (!cajaAbierta) {
        throw new AppError("Para pagar con efectivo de caja, primero abrí la caja.");
      }
      const res = resumenCaja(cajaAbierta, allMovCaja);
      if (res.efectivo_esperado < total) {
        throw new AppError("No hay suficiente efectivo en caja para pagar esta compra.");
      }
    }

    const nowStr = ahoraLocal();
    const ops: BatchOp[] = [];
    let proveedorId = "";
    if (provNombre) {
      const existingProv = allProvs.find(
        (x) => String(x.nombre).toLowerCase() === provNombre.toLowerCase()
      );
      if (existingProv) {
        proveedorId = existingProv.id;
      } else {
        proveedorId = newId();
        ops.push({
          type: "set",
          ref: doc(db, "workspaces", uid, "proveedores", proveedorId),
          data: {
            ownerUid: uid,
            nombre: provNombre,
            ruc: "",
            telefono: "",
            ciudad: "",
            contacto: "",
            notas: "",
            activo: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        });
      }
    }

    const compraId = newId();
    ops.push({
      type: "set",
      ref: doc(db, "workspaces", uid, "compras", compraId),
      data: {
        ownerUid: uid,
        fechaHora: nowStr,
        proveedorId,
        proveedorNombre: provNombre,
        nroComprobante,
        lugarCompra,
        formaPago,
        total,
        usuarioId: user.id,
        usuarioNombre: user.nombre,
        estado: "registrada",
        items: itemsClean,
        createdAt: serverTimestamp(),
      },
    });

    const stockAccum = new Map<string, number>();
    const costUpdates = new Map<string, number>();
    const avisos: string[] = [];
    for (const it of itemsClean) {
      stockAccum.set(it.producto_id, (stockAccum.get(it.producto_id) || 0) + it.cantidad);
      costUpdates.set(it.producto_id, Math.max(costUpdates.get(it.producto_id) || 0, it.costo_unitario));
    }

    for (const [pid, delta] of stockAccum.entries()) {
      const p = prodMap.get(pid)!;
      const stockNuevo = Number(p.stockActual || 0) + delta;
      const oldCost = Number(p.costoVigente || 0);
      const oldPrice = Number(p.precioVenta || 0);
      const boughtCost = costUpdates.get(pid) || oldCost;
      const newCost = boughtCost > oldCost ? boughtCost : oldCost;
      const pct = Number(p.porcentajeGanancia || 0);
      const newPrice = newCost > oldCost ? redondear100(newCost * (1 + pct / 100)) : oldPrice;

      ops.push({
        type: "update",
        ref: doc(db, "workspaces", uid, "productos", pid),
        data: {
          stockActual: stockNuevo,
          costoVigente: newCost,
          precioVenta: newPrice,
          updatedAt: serverTimestamp(),
        },
      });
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosStock", newId()),
        data: {
          ownerUid: uid,
          productoId: pid,
          fechaHora: nowStr,
          tipo: "compra",
          cantidad: delta,
          stockResultante: stockNuevo,
          referenciaId: compraId,
          motivo: provNombre ? `Compra a ${provNombre}` : "Compra de mercadería",
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
      if (newCost !== oldCost) {
        avisos.push(`${p.nombre}: subió el costo a ${gs(newCost)} Gs. y el precio a ${gs(newPrice)} Gs.`);
        ops.push({
          type: "set",
          ref: doc(db, "workspaces", uid, "historialPrecios", newId()),
          data: {
            ownerUid: uid,
            productoId: pid,
            fechaHora: nowStr,
            costoAnterior: oldCost,
            costoNuevo: newCost,
            precioAnterior: oldPrice,
            precioNuevo: newPrice,
            origen: "compra",
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            createdAt: serverTimestamp(),
          },
        });
      }
    }

    if (formaPago === "efectivo_caja" && cajaAbierta && total > 0) {
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosCaja", newId()),
        data: {
          ownerUid: uid,
          cajaId: cajaAbierta.id,
          fechaHora: nowStr,
          tipo: "egreso",
          concepto: "compra_contado",
          formaPago: "efectivo",
          monto: total,
          referenciaId: compraId,
          descripcion: provNombre ? `Compra a ${provNombre}` : "Compra en efectivo",
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }

    await commitOps(ops, wsPath(uid, "compras", compraId));
    return { id: compraId, total, avisos };
  }

  // ---- VENTAS ----
  if (pathOnly === "/ventas" && m === "GET") {
    const { uid } = await requireAppSession("vender");
    const desde = params.get("desde") || hoyLocal();
    const hasta = params.get("hasta") || hoyLocal();
    return (await listCol(uid, "ventas"))
      .filter((v) => {
        const f = String(v.fechaHora).slice(0, 10);
        return f >= desde && f <= hasta;
      })
      .sort((a, b) => Number(b.numero) - Number(a.numero))
      .map((v) => ({
        id: v.id,
        numero: v.numero,
        fecha_hora: v.fechaHora,
        cliente: v.clienteNombre || "",
        total: v.total,
        estado: v.estado,
        motivo_anulacion: v.motivoAnulacion || "",
        usuario: v.usuarioNombre || "",
      }));
  }

  const ventaGetMatch = pathOnly.match(/^\/ventas\/([^/]+)$/);
  if (ventaGetMatch && m === "GET") {
    const vid = ventaGetMatch[1];
    const { uid } = await requireAppSession("vender");
    await listCol(uid, "ventas");
    const v = getDocFromStore(uid, "ventas", vid);
    if (!v) throw new AppError("Venta no encontrada.", 404);
    return {
      id: v.id,
      numero: v.numero,
      estado: v.estado,
      ticket: formatTicket({
        numero: Number(v.numero),
        fechaHora: String(v.fechaHora),
        clienteNombre: String(v.clienteNombre || ""),
        usuarioNombre: String(v.usuarioNombre || ""),
        items: (v.items as Array<{
          nombre: string;
          cantidad: number;
          precio_unitario: number;
          subtotal: number;
        }>) || [],
        total: Number(v.total || 0),
        pagoEfectivo: Number(v.pagoEfectivo || 0),
        pagoTransferencia: Number(v.pagoTransferencia || 0),
        vuelto: Number(v.vuelto || 0),
        estado: String(v.estado),
        anuladaEn: String(v.anuladaEn || ""),
        motivoAnulacion: String(v.motivoAnulacion || ""),
        copia: true,
      }),
    };
  }

  if (pathOnly === "/ventas" && m === "POST") {
    const { uid, user } = await requireAppSession("vender");
    const rawItems = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
    if (!rawItems.length) throw new AppError("Agregá al menos un producto a la venta.");
    if (rawItems.length > 100) throw new AppError("Máximo 100 ítems por venta.");

    const pagoEf = entero(d.efectivo ?? 0, "El efectivo");
    const pagoTr = entero(d.transferencia ?? 0, "La transferencia");
    const clienteId = txt(d, "cliente_id", 128);
    const presupuestoId = txt(d, "presupuesto_id", 128);

    const [wsData, allProds, allClis, allCajas] = await Promise.all([
      ensureWorkspace(uid),
      listCol(uid, "productos"),
      listCol(uid, "clientes"),
      listCol(uid, "cajas"),
    ]);

    const cajaAbierta = allCajas.find((c) => c.estado === "abierta");
    if (!cajaAbierta) {
      throw new AppError("Abrí la caja antes de registrar una venta.");
    }

    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    const requestedQty = new Map<string, number>();
    for (const it of rawItems) {
      const pid = txt(it, "producto_id", 128);
      const cant = entero(it.cantidad, "La cantidad", 1);
      requestedQty.set(pid, (requestedQty.get(pid) || 0) + cant);
    }

    let total = 0;
    const itemsClean: Array<{
      producto_id: string;
      nombre: string;
      cantidad: number;
      precio_unitario: number;
      costo_unitario: number;
      subtotal: number;
    }> = [];

    for (const [pid, cant] of requestedQty.entries()) {
      const p = prodMap.get(pid);
      if (!p || !p.activo) throw new AppError("Uno de los productos ya no existe.");
      if (Number(p.stockActual || 0) < cant) {
        throw new AppError(
          `Stock insuficiente de ${p.nombre}. Disponible: ${p.stockActual}.`
        );
      }
    }

    for (const it of rawItems) {
      const pid = txt(it, "producto_id", 128);
      const p = prodMap.get(pid)!;
      const cant = entero(it.cantidad, "La cantidad", 1);
      const precioUnit = Number(p.precioVenta || 0);
      const costoUnit = Number(p.costoVigente || 0);
      const subtotal = cant * precioUnit;
      total += subtotal;
      itemsClean.push({
        producto_id: pid,
        nombre: `${p.nombre}${p.medida ? " " + p.medida : ""}`.trim(),
        cantidad: cant,
        precio_unitario: precioUnit,
        costo_unitario: costoUnit,
        subtotal,
      });
    }

    if (pagoTr > total) {
      throw new AppError("La transferencia no puede superar el total de la venta.");
    }
    const faltante = total - pagoTr;
    if (pagoEf + pagoTr < total) {
      throw new AppError("El monto recibido no cubre el total de la venta.");
    }
    const vuelto = Math.max(0, pagoEf - faltante);
    const efectivoNetoCaja = faltante;

    let clienteNombre = "";
    if (clienteId) {
      const cli = allClis.find((c) => c.id === clienteId);
      if (cli) clienteNombre = String(cli.nombre);
    }

    const numero = Number(wsData.nextVentaNumero || 1);
    const nowStr = ahoraLocal();
    const ventaId = newId();
    const ops: BatchOp[] = [
      {
        type: "update",
        ref: doc(db, "workspaces", uid),
        data: {
          nextVentaNumero: numero + 1,
          updatedAt: serverTimestamp(),
        },
      },
      {
        type: "set",
        ref: doc(db, "workspaces", uid, "ventas", ventaId),
        data: {
          ownerUid: uid,
          numero,
          fechaHora: nowStr,
          clienteId,
          clienteNombre,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          total,
          pagoEfectivo: pagoEf,
          pagoTransferencia: pagoTr,
          vuelto,
          estado: "completada",
          anuladaEn: "",
          anuladaPor: "",
          motivoAnulacion: "",
          items: itemsClean,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
      },
    ];

    for (const [pid, cant] of requestedQty.entries()) {
      const p = prodMap.get(pid)!;
      const stockNuevo = Number(p.stockActual || 0) - cant;
      ops.push({
        type: "update",
        ref: doc(db, "workspaces", uid, "productos", pid),
        data: { stockActual: stockNuevo, updatedAt: serverTimestamp() },
      });
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosStock", newId()),
        data: {
          ownerUid: uid,
          productoId: pid,
          fechaHora: nowStr,
          tipo: "venta",
          cantidad: -cant,
          stockResultante: stockNuevo,
          referenciaId: ventaId,
          motivo: `Venta Nº ${String(numero).padStart(6, "0")}`,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }

    if (efectivoNetoCaja > 0) {
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosCaja", newId()),
        data: {
          ownerUid: uid,
          cajaId: cajaAbierta.id,
          fechaHora: nowStr,
          tipo: "ingreso",
          concepto: "venta",
          formaPago: "efectivo",
          monto: efectivoNetoCaja,
          referenciaId: ventaId,
          descripcion: `Venta Nº ${String(numero).padStart(6, "0")}`,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }
    if (pagoTr > 0) {
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosCaja", newId()),
        data: {
          ownerUid: uid,
          cajaId: cajaAbierta.id,
          fechaHora: nowStr,
          tipo: "ingreso",
          concepto: "venta",
          formaPago: "transferencia",
          monto: pagoTr,
          referenciaId: ventaId,
          descripcion: `Venta Nº ${String(numero).padStart(6, "0")}`,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }

    if (presupuestoId) {
      await listCol(uid, "presupuestos");
      const pr = getDocFromStore(uid, "presupuestos", presupuestoId);
      if (pr && pr.estado === "pendiente") {
        ops.push({
          type: "update",
          ref: doc(db, "workspaces", uid, "presupuestos", presupuestoId),
          data: {
            estado: "convertido",
            ventaId,
            updatedAt: serverTimestamp(),
          },
        });
      }
    }

    await commitOps(ops, wsPath(uid, "ventas", ventaId));
    const ticket = formatTicket({
      numero,
      fechaHora: nowStr,
      clienteNombre,
      usuarioNombre: user.nombre,
      items: itemsClean,
      total,
      pagoEfectivo: pagoEf,
      pagoTransferencia: pagoTr,
      vuelto,
      estado: "completada",
      anuladaEn: "",
      motivoAnulacion: "",
    });
    return { id: ventaId, numero, total, vuelto, ticket };
  }

  const ventaAnularMatch = pathOnly.match(/^\/ventas\/([^/]+)\/anular$/);
  if (ventaAnularMatch && m === "POST") {
    const vid = ventaAnularMatch[1];
    const { uid, user } = await requireAppSession("anular_venta");
    const motivo = txt(d, "motivo", 300);
    if (!motivo) throw new AppError("Escribí el motivo de la anulación.");

    const [allVentas, allProds, allCajas, allMovCaja] = await Promise.all([
      listCol(uid, "ventas"),
      listCol(uid, "productos"),
      listCol(uid, "cajas"),
      listCol(uid, "movimientosCaja"),
    ]);
    const v = allVentas.find((x) => x.id === vid);
    if (!v) throw new AppError("Venta no encontrada.", 404);
    if (v.estado === "anulada") throw new AppError("Esta venta ya está anulada.");

    const cajaAbierta = allCajas.find((c) => c.estado === "abierta");
    const devEfectivo = Math.max(0, Number(v.total || 0) - Number(v.pagoTransferencia || 0));
    if (devEfectivo > 0) {
      if (!cajaAbierta) {
        throw new AppError("Abrí la caja para poder registrar la devolución en efectivo.");
      }
      const res = resumenCaja(cajaAbierta, allMovCaja);
      if (res.efectivo_esperado < devEfectivo) {
        throw new AppError("No hay suficiente efectivo en caja para devolver esta venta.");
      }
    }

    const nowStr = ahoraLocal();
    const ops: BatchOp[] = [
      {
        type: "update",
        ref: doc(db, "workspaces", uid, "ventas", vid),
        data: {
          estado: "anulada",
          anuladaEn: nowStr,
          anuladaPor: user.nombre.slice(0, 100),
          motivoAnulacion: motivo,
          updatedAt: serverTimestamp(),
        },
      },
      {
        type: "set",
        ref: doc(db, "workspaces", uid, "auditoria", newId()),
        data: {
          ownerUid: uid,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          fechaHora: nowStr,
          accion: "anular_venta",
          tabla: "ventas",
          registroId: vid,
          detalle: `Anulación venta Nº ${String(v.numero).padStart(6, "0")}`,
          motivo,
          createdAt: serverTimestamp(),
        },
      },
    ];

    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    const items = (v.items as Array<{ producto_id: string; cantidad: number }>) || [];
    const byProd = new Map<string, number>();
    for (const it of items) {
      byProd.set(it.producto_id, (byProd.get(it.producto_id) || 0) + Number(it.cantidad || 0));
    }
    for (const [pid, cant] of byProd.entries()) {
      const p = prodMap.get(pid);
      if (!p) continue;
      const stockNuevo = Number(p.stockActual || 0) + cant;
      ops.push({
        type: "update",
        ref: doc(db, "workspaces", uid, "productos", pid),
        data: { stockActual: stockNuevo, updatedAt: serverTimestamp() },
      });
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosStock", newId()),
        data: {
          ownerUid: uid,
          productoId: pid,
          fechaHora: nowStr,
          tipo: "anulacion_venta",
          cantidad: cant,
          stockResultante: stockNuevo,
          referenciaId: vid,
          motivo,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }

    if (devEfectivo > 0 && cajaAbierta) {
      ops.push({
        type: "set",
        ref: doc(db, "workspaces", uid, "movimientosCaja", newId()),
        data: {
          ownerUid: uid,
          cajaId: cajaAbierta.id,
          fechaHora: nowStr,
          tipo: "egreso",
          concepto: "anulacion",
          formaPago: "efectivo",
          monto: devEfectivo,
          referenciaId: vid,
          descripcion: `Devolución venta Nº ${String(v.numero).padStart(6, "0")}`,
          usuarioId: user.id,
          usuarioNombre: user.nombre,
          createdAt: serverTimestamp(),
        },
      });
    }

    await commitOps(ops, wsPath(uid, "ventas", vid));
    return { ok: true };
  }

  // ---- PRESUPUESTOS ----
  if (pathOnly === "/presupuestos" && m === "GET") {
    const { uid } = await requireAppSession("presupuestos");
    const hoy = hoyLocal();
    return (await listCol(uid, "presupuestos"))
      .sort((a, b) => Number(b.numero) - Number(a.numero))
      .map((p) => {
        const estado =
          p.estado === "pendiente" && String(p.validoHasta) < hoy
            ? "vencido"
            : String(p.estado);
        return {
          id: p.id,
          numero: p.numero,
          fecha_hora: p.fechaHora,
          valido_hasta: p.validoHasta,
          cliente: p.cliente || "",
          observaciones: p.observaciones || "",
          total: p.total,
          estado,
          items: p.items || [],
        };
      });
  }

  const prGetMatch = pathOnly.match(/^\/presupuestos\/([^/]+)$/);
  if (prGetMatch && m === "GET") {
    const prid = prGetMatch[1];
    const { uid } = await requireAppSession("presupuestos");
    const [allPrs, allProds] = await Promise.all([
      listCol(uid, "presupuestos"),
      listCol(uid, "productos"),
    ]);
    const pr = allPrs.find((x) => x.id === prid);
    if (!pr) throw new AppError("Presupuesto no encontrado.", 404);
    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    const items = ((pr.items as Array<Record<string, unknown>>) || []).map((it) => {
      const p = prodMap.get(String(it.producto_id || ""));
      return {
        producto_id: String(it.producto_id || ""),
        nombre_producto: String(it.nombre_producto || ""),
        cantidad: Number(it.cantidad || 1),
        precio_unitario: Number(it.precio_unitario || 0),
        precio_actual: p ? Number(p.precioVenta || 0) : Number(it.precio_unitario || 0),
        subtotal: Number(it.subtotal || 0),
      };
    });
    const numPad = String(pr.numero).padStart(6, "0");
    const lines = [
      "HIERROS SAN FRANCISCO",
      `PRESUPUESTO N.º ${numPad}`,
      `Fecha: ${pr.fechaHora} · Válido hasta: ${pr.validoHasta}`,
    ];
    if (pr.cliente) lines.push(`Cliente: ${pr.cliente}`);
    lines.push("----------------------------------------");
    for (const it of items) {
      lines.push(it.nombre_producto);
      lines.push(`  ${it.cantidad} x ${gs(it.precio_unitario)} Gs. = ${gs(it.subtotal)} Gs.`);
    }
    lines.push("----------------------------------------");
    lines.push(`TOTAL: ${gs(Number(pr.total || 0))} Gs.`);
    if (pr.observaciones) lines.push(`Obs.: ${pr.observaciones}`);
    lines.push("Documento no válido como factura.");
    return {
      id: pr.id,
      numero: pr.numero,
      fecha_hora: pr.fechaHora,
      valido_hasta: pr.validoHasta,
      cliente: pr.cliente || "",
      observaciones: pr.observaciones || "",
      total: pr.total,
      estado: pr.estado,
      items,
      texto: lines.join("\n"),
    };
  }

  if (pathOnly === "/presupuestos" && m === "POST") {
    const { uid, user } = await requireAppSession("presupuestos");
    const rawItems = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
    if (!rawItems.length) throw new AppError("Agregá al menos un producto al presupuesto.");
    if (rawItems.length > 100) throw new AppError("Máximo 100 ítems por presupuesto.");

    const dias = entero(d.validez_dias ?? d.dias_validez ?? 7, "Los días de validez", 1);
    const cliente = txt(d, "cliente", 140);
    const observaciones = txt(d, "observaciones", 400);
    const [wsData, allProds] = await Promise.all([
      ensureWorkspace(uid),
      listCol(uid, "productos"),
    ]);
    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    let total = 0;
    const itemsClean: Array<{
      producto_id: string;
      nombre_producto: string;
      cantidad: number;
      precio_unitario: number;
      subtotal: number;
    }> = [];
    for (const it of rawItems) {
      const pid = txt(it, "producto_id", 128);
      const p = prodMap.get(pid);
      if (!p || !p.activo) throw new AppError("Uno de los productos ya no existe.");
      const cant = entero(it.cantidad, "La cantidad", 1);
      const precioUnit = Number(p.precioVenta || 0);
      const subtotal = cant * precioUnit;
      total += subtotal;
      itemsClean.push({
        producto_id: pid,
        nombre_producto: `${p.nombre}${p.medida ? " " + p.medida : ""}`.trim(),
        cantidad: cant,
        precio_unitario: precioUnit,
        subtotal,
      });
    }

    const numero = Number(wsData.nextPresupuestoNumero || 1);
    const nowStr = ahoraLocal();
    const validoHasta = fechaMasDiasLocal(dias);
    const prId = newId();

    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid),
          data: {
            nextPresupuestoNumero: numero + 1,
            updatedAt: serverTimestamp(),
          },
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "presupuestos", prId),
          data: {
            ownerUid: uid,
            numero,
            fechaHora: nowStr,
            validoHasta,
            cliente,
            observaciones,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            total,
            estado: "pendiente",
            ventaId: "",
            items: itemsClean,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "presupuestos", prId)
    );
    return { id: prId, numero, total, valido_hasta: validoHasta };
  }

  const prRechMatch = pathOnly.match(/^\/presupuestos\/([^/]+)\/rechazar$/);
  if (prRechMatch && m === "POST") {
    const prid = prRechMatch[1];
    const { uid } = await requireAppSession("presupuestos");
    await listCol(uid, "presupuestos");
    const pr = getDocFromStore(uid, "presupuestos", prid);
    if (!pr) throw new AppError("Presupuesto no encontrado.", 404);
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "presupuestos", prid),
          data: { estado: "rechazado", updatedAt: serverTimestamp() },
        },
      ],
      wsPath(uid, "presupuestos", prid)
    );
    return { ok: true };
  }

  const prCargarMatch = pathOnly.match(/^\/presupuestos\/([^/]+)\/cargar$/);
  if (prCargarMatch && m === "POST") {
    const prid = prCargarMatch[1];
    const { uid } = await requireAppSession("vender");
    const [allPrs, allProds] = await Promise.all([
      listCol(uid, "presupuestos"),
      listCol(uid, "productos"),
    ]);
    const pr = allPrs.find((x) => x.id === prid);
    if (!pr) throw new AppError("Presupuesto no encontrado.", 404);
    const prodMap = new Map(allProds.map((p) => [p.id, p]));
    const avisos: string[] = [];
    const items: Array<{
      producto_id: string;
      nombre: string;
      cantidad: number;
      precio_venta: number;
    }> = [];
    for (const it of (pr.items as Array<Record<string, unknown>>) || []) {
      const pid = String(it.producto_id || "");
      const p = prodMap.get(pid);
      if (!p || !p.activo) {
        avisos.push(`${it.nombre_producto}: producto eliminado.`);
        continue;
      }
      const cant = Number(it.cantidad || 1);
      const precioActual = Number(p.precioVenta || 0);
      if (precioActual !== Number(it.precio_unitario || 0)) {
        avisos.push(`${p.nombre}: precio actualizado a ${gs(precioActual)} Gs.`);
      }
      if (Number(p.stockActual || 0) < cant) {
        avisos.push(`${p.nombre}: stock actual ${p.stockActual} (pedido ${cant}).`);
      }
      items.push({
        producto_id: pid,
        nombre: `${p.nombre}${p.medida ? " " + p.medida : ""}`.trim(),
        cantidad: cant,
        precio_venta: precioActual,
      });
    }
    return { items, avisos };
  }

  // ---- CAJA ----
  if (pathOnly === "/caja" && m === "GET") {
    const { uid } = await requireAppSession("caja");
    const [cajas, movs] = await Promise.all([
      listCol(uid, "cajas"),
      listCol(uid, "movimientosCaja"),
    ]);
    const ab = cajas.find((c) => c.estado === "abierta");
    const historial = cajas
      .filter((c) => c.estado === "cerrada")
      .sort((a, b) => String(b.abiertaEn).localeCompare(String(a.abiertaEn)))
      .slice(0, 15)
      .map((c) => ({
        id: c.id,
        abierta_en: c.abiertaEn,
        cerrada_en: c.cerradaEn,
        efectivo_esperado: c.efectivoEsperado,
        efectivo_contado: c.efectivoContado,
        diferencia: c.diferencia,
      }));
    if (ab) {
      return {
        abierta: true,
        id: ab.id,
        abierta_en: ab.abiertaEn,
        monto_inicial: ab.montoInicial,
        ...resumenCaja(ab, movs),
        historial,
      };
    }
    return { abierta: false, historial, movimientos: [] };
  }

  if (pathOnly === "/caja/abrir" && m === "POST") {
    const { uid, user } = await requireAppSession("caja");
    await ensureWorkspace(uid);
    const monto = entero(d.monto_inicial ?? 0, "El monto inicial");
    const cajas = await listCol(uid, "cajas");
    if (cajas.some((c) => c.estado === "abierta")) {
      throw new AppError("Ya hay una caja abierta.");
    }
    const cajaId = newId();
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "cajas", cajaId),
          data: {
            ownerUid: uid,
            abiertaEn: ahoraLocal(),
            usuarioAperturaId: user.id,
            usuarioAperturaNombre: user.nombre,
            montoInicial: monto,
            cerradaEn: "",
            usuarioCierreId: "",
            usuarioCierreNombre: "",
            efectivoEsperado: 0,
            efectivoContado: 0,
            diferencia: 0,
            observaciones: "",
            estado: "abierta",
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "cajas", cajaId)
    );
    return { ok: true };
  }

  if (pathOnly === "/caja/movimiento" && m === "POST") {
    const { uid, user } = await requireAppSession("caja");
    const concepto = txt(d, "concepto", 40);
    const tipos: Record<string, "ingreso" | "egreso"> = {
      gasto: "egreso",
      retiro: "egreso",
      ingreso_varios: "ingreso",
    };
    const tipo = tipos[concepto];
    if (!tipo) throw new AppError("Elegí el tipo de movimiento.");
    const monto = entero(d.monto, "El monto", 1);
    const desc = txt(d, "descripcion", 300);
    if (!desc) throw new AppError("Escribí una descripción del movimiento.");

    const [cajas, movs] = await Promise.all([
      listCol(uid, "cajas"),
      listCol(uid, "movimientosCaja"),
    ]);
    const ab = cajas.find((c) => c.estado === "abierta");
    if (!ab) throw new AppError("Abrí la caja para registrar movimientos.");
    if (tipo === "egreso" && resumenCaja(ab, movs).efectivo_esperado < monto) {
      throw new AppError("No hay suficiente efectivo en caja para este egreso.");
    }
    const movId = newId();
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "movimientosCaja", movId),
          data: {
            ownerUid: uid,
            cajaId: ab.id,
            fechaHora: ahoraLocal(),
            tipo,
            concepto,
            formaPago: "efectivo",
            monto,
            referenciaId: "",
            descripcion: desc,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            createdAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "movimientosCaja", movId)
    );
    return { ok: true };
  }

  if (pathOnly === "/caja/cerrar" && m === "POST") {
    const { uid, user } = await requireAppSession("caja");
    const contado = entero(d.efectivo_contado, "El efectivo contado");
    const obs = txt(d, "observaciones", 400);
    const [cajas, movs] = await Promise.all([
      listCol(uid, "cajas"),
      listCol(uid, "movimientosCaja"),
    ]);
    const ab = cajas.find((c) => c.estado === "abierta");
    if (!ab) throw new AppError("No hay una caja abierta.");
    const esperado = resumenCaja(ab, movs).efectivo_esperado;
    const diferencia = contado - esperado;
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "cajas", ab.id),
          data: {
            cerradaEn: ahoraLocal(),
            usuarioCierreId: user.id,
            usuarioCierreNombre: user.nombre,
            efectivoEsperado: esperado,
            efectivoContado: contado,
            diferencia,
            observaciones: obs,
            estado: "cerrada",
            updatedAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "cajas", ab.id)
    );
    return { esperado, contado, diferencia };
  }

  // ---- REPORTES ----
  if (pathOnly === "/reportes" && m === "GET") {
    const { uid } = await requireAppSession("ver_reportes");
    const desde = params.get("desde") || hoyLocal();
    const hasta = params.get("hasta") || hoyLocal();

    const [ventas, prods] = await Promise.all([
      listCol(uid, "ventas"),
      listCol(uid, "productos"),
    ]);

    const enRango = ventas.filter((v) => {
      if (v.estado !== "completada") return false;
      const f = String(v.fechaHora).slice(0, 10);
      return f >= desde && f <= hasta;
    });

    let totalVentas = 0;
    let efectivo = 0;
    let transferencia = 0;
    let costoTotal = 0;
    const porDiaMap = new Map<
      string,
      { fecha: string; tickets: number; total: number; ganancia: number }
    >();
    const prodStats = new Map<
      string,
      { producto: string; cantidad: number; monto: number; ganancia: number }
    >();

    for (const v of enRango) {
      const vt = Number(v.total || 0);
      const tr = Number(v.pagoTransferencia || 0);
      const ef = Math.max(0, vt - tr);
      totalVentas += vt;
      efectivo += ef;
      transferencia += tr;
      const dia = String(v.fechaHora).slice(0, 10);
      const dayRec = porDiaMap.get(dia) || {
        fecha: dia,
        tickets: 0,
        total: 0,
        ganancia: 0,
      };
      dayRec.tickets += 1;
      dayRec.total += vt;

      let ventaGanancia = 0;
      for (const it of (v.items as Array<Record<string, unknown>>) || []) {
        const cant = Number(it.cantidad || 0);
        const sub = Number(it.subtotal || 0);
        const cost = Number(it.costo_unitario || 0) * cant;
        const itemGan = sub - cost;
        costoTotal += cost;
        ventaGanancia += itemGan;
        const pid = String(it.producto_id || it.nombre);
        const cur = prodStats.get(pid) || {
          producto: String(it.nombre || ""),
          cantidad: 0,
          monto: 0,
          ganancia: 0,
        };
        cur.cantidad += cant;
        cur.monto += sub;
        cur.ganancia += itemGan;
        prodStats.set(pid, cur);
      }
      dayRec.ganancia += ventaGanancia;
      porDiaMap.set(dia, dayRec);
    }

    const tickets = enRango.length;
    const ganancia = totalVentas - costoTotal;
    const porDia = Array.from(porDiaMap.values()).sort((a, b) =>
      b.fecha.localeCompare(a.fecha)
    );
    const masVendidos = Array.from(prodStats.values());

    const hace30 = fechaMasDiasLocal(-30);
    const vendidos30 = new Set<string>();
    for (const v of ventas) {
      if (v.estado !== "completada") continue;
      if (String(v.fechaHora).slice(0, 10) >= hace30) {
        for (const it of (v.items as Array<Record<string, unknown>>) || []) {
          vendidos30.add(String(it.producto_id || ""));
        }
      }
    }

    const activos = prods.filter((p) => p.activo);
    const stockBajo = activos
      .filter((p) => Number(p.stockActual || 0) <= Number(p.stockMinimo || 0))
      .sort((a, b) => Number(a.stockActual || 0) - Number(b.stockActual || 0))
      .map((p) => ({
        nombre: p.nombre,
        medida: p.medida || "",
        stock_actual: p.stockActual,
        stock_minimo: p.stockMinimo,
      }));
    const sinMov30 = activos
      .filter((p) => Number(p.stockActual || 0) > 0 && !vendidos30.has(p.id))
      .map((p) => ({
        nombre: p.nombre,
        medida: p.medida || "",
        stock_actual: p.stockActual,
      }));

    return {
      tickets,
      total: totalVentas,
      promedio: tickets ? Math.round(totalVentas / tickets) : 0,
      pagos: { efectivo, transferencia },
      costo: costoTotal,
      ganancia,
      por_dia: porDia,
      mas_vendidos: masVendidos,
      stock_bajo: stockBajo,
      sin_movimiento: sinMov30,
    };
  }

  // ---- USUARIOS & MI CLAVE ----
  if (pathOnly === "/usuarios" && m === "GET") {
    const { uid } = await requireAppSession("usuarios");
    return (await listCol<AppUserDoc>(uid, "appUsers"))
      .sort((a, b) => a.nombre.localeCompare(b.nombre))
      .map((u) => ({
        id: u.id,
        nombre: u.nombre,
        usuario: u.usuario,
        rol: u.rol,
        activo: u.activo ? 1 : 0,
      }));
  }

  if (pathOnly === "/usuarios" && m === "POST") {
    const { uid, user } = await requireAppSession("usuarios");
    const nombre = txt(d, "nombre", 100);
    const usuario = txt(d, "usuario", 60);
    const clave = typeof d.clave === "string" ? d.clave : "";
    const rol = txt(d, "rol", 20) as Rol;
    if (!nombre || !usuario || clave.length < 6) {
      throw new AppError(
        "Completá nombre, usuario y una clave de al menos 6 caracteres."
      );
    }
    if (!Object.prototype.hasOwnProperty.call(ROLES, rol)) {
      throw new AppError("Rol no válido.");
    }
    const existing = await listCol<AppUserDoc>(uid, "appUsers");
    if (existing.some((x) => x.usuario.toLowerCase() === usuario.toLowerCase())) {
      throw new AppError("Ese nombre de usuario ya existe.");
    }
    const id = newId();
    const claveHash = await hashPassword(clave);
    await commitOps(
      [
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "appUsers", id),
          data: {
            ownerUid: uid,
            nombre,
            usuario,
            claveHash,
            rol,
            activo: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          },
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "auditoria", newId()),
          data: {
            ownerUid: uid,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            fechaHora: ahoraLocal(),
            accion: "crear_usuario",
            tabla: "appUsers",
            registroId: id,
            detalle: `${usuario} (${rol})`.slice(0, 500),
            motivo: "",
            createdAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "appUsers", id)
    );
    return { id };
  }

  const usrMatch = pathOnly.match(/^\/usuarios\/([^/]+)$/);
  if (usrMatch && m === "PUT") {
    const targetId = usrMatch[1];
    const { uid, user } = await requireAppSession("usuarios");
    const users = await listCol<AppUserDoc>(uid, "appUsers");
    const target = users.find((u) => u.id === targetId);
    if (!target) throw new AppError("Usuario no encontrado.", 404);
    const patch: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (typeof d.activo === "boolean") {
      if (!d.activo && target.rol === "administrador") {
        const adminsActivos = users.filter(
          (u) => u.activo && u.rol === "administrador"
        );
        if (adminsActivos.length <= 1 && adminsActivos[0]?.id === targetId) {
          throw new AppError("Tiene que quedar al menos un administrador activo.");
        }
      }
      patch.activo = d.activo;
    } else {
      const nombre = txt(d, "nombre", 100);
      const rol = txt(d, "rol", 20) as Rol;
      if (!nombre || !Object.prototype.hasOwnProperty.call(ROLES, rol)) {
        throw new AppError("Nombre o rol inválido.");
      }
      if (target.rol === "administrador" && rol !== "administrador") {
        const adminsActivos = users.filter(
          (u) => u.activo && u.rol === "administrador"
        );
        if (adminsActivos.length <= 1 && adminsActivos[0]?.id === targetId) {
          throw new AppError("Tiene que quedar al menos un administrador activo.");
        }
      }
      patch.nombre = nombre;
      patch.rol = rol;
      if (typeof d.clave === "string" && d.clave.length > 0) {
        if (d.clave.length < 6) {
          throw new AppError("La clave nueva debe tener al menos 6 caracteres.");
        }
        patch.claveHash = await hashPassword(d.clave);
      }
    }
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "appUsers", targetId),
          data: patch,
        },
        {
          type: "set",
          ref: doc(db, "workspaces", uid, "auditoria", newId()),
          data: {
            ownerUid: uid,
            usuarioId: user.id,
            usuarioNombre: user.nombre,
            fechaHora: ahoraLocal(),
            accion: "editar_usuario",
            tabla: "appUsers",
            registroId: targetId,
            detalle: `${target.usuario}`.slice(0, 500),
            motivo: "",
            createdAt: serverTimestamp(),
          },
        },
      ],
      wsPath(uid, "appUsers", targetId)
    );
    return { ok: true };
  }

  if (pathOnly === "/mi-clave" && m === "POST") {
    const { uid, user } = await requireAppSession();
    const actual = typeof d.actual === "string" ? d.actual : "";
    const nueva = typeof d.nueva === "string" ? d.nueva : "";
    if (!(await verifyPassword(actual, user.claveHash))) {
      throw new AppError("La clave actual no coincide.");
    }
    if (nueva.length < 6) {
      throw new AppError("La clave nueva debe tener al menos 6 caracteres.");
    }
    const claveHash = await hashPassword(nueva);
    await commitOps(
      [
        {
          type: "update",
          ref: doc(db, "workspaces", uid, "appUsers", user.id),
          data: { claveHash, updatedAt: serverTimestamp() },
        },
      ],
      wsPath(uid, "appUsers", user.id)
    );
    return { ok: true };
  }

  // ---- RESPALDOS (JSON en la nube) ----
  if (pathOnly === "/respaldos" && m === "GET") {
    await requireAppSession("respaldos");
    return getBackupHistory();
  }

  if (pathOnly === "/respaldos" && m === "POST") {
    const { uid } = await requireAppSession("respaldos");
    const backupObj = await exportFullWorkspaceBackup(uid);
    const stamp = ahoraLocal().replace(/[: ]/g, "-");
    const filename = `respaldo-hierros-san-francisco-${stamp}.json`;
    const prodCount = backupObj.collections.productos?.length || 0;
    const ventCount = backupObj.collections.ventas?.length || 0;
    downloadJsonFile(filename, backupObj);
    recordBackupHistory({
      nombre: filename,
      fecha: backupObj.fecha,
      resumen: `${prodCount} prod · ${ventCount} ventas`,
    });
    return { nombre: filename, ok: true };
  }

  if (pathOnly === "/respaldos/restaurar" && m === "POST") {
    const { uid } = await requireAppSession("respaldos");
    const rawJson = typeof d.jsonText === "string" ? d.jsonText : "";
    let parsed: {
      workspace?: { negocioNombre?: string; nextVentaNumero?: number; nextPresupuestoNumero?: number };
      collections?: Record<string, Array<Record<string, unknown>>>;
    };
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new AppError("El archivo de respaldo no es un JSON válido.");
    }
    if (!parsed || !parsed.collections || !Array.isArray(parsed.collections.appUsers)) {
      throw new AppError("El archivo no corresponde a un respaldo de Hierros San Francisco.");
    }

    // Safety copy before overwriting
    const safety = await exportFullWorkspaceBackup(uid);
    downloadJsonFile(
      `respaldo-seguridad-previo-${ahoraLocal().replace(/[: ]/g, "-")}.json`,
      safety
    );

    const deleteOps: BatchOp[] = [];
    const existingAll = await Promise.all(
      BACKUP_SUBCOLS.map(async (colName) => ({
        colName,
        rows: await listColFresh(uid, colName),
      }))
    );
    for (const { colName, rows } of existingAll) {
      for (const r of rows) {
        deleteOps.push({ type: "delete", ref: doc(db, "workspaces", uid, colName, r.id) });
      }
    }
    if (deleteOps.length) {
      await commitOps(deleteOps, wsPath(uid), { waitForServer: true });
    }

    const restoreOps: BatchOp[] = [];
    restoreOps.push({
      type: "update",
      ref: doc(db, "workspaces", uid),
      data: {
        negocioNombre: String(parsed.workspace?.negocioNombre || "Hierros San Francisco").slice(0, 80),
        nextVentaNumero: Math.max(1, Number(parsed.workspace?.nextVentaNumero || 1)),
        nextPresupuestoNumero: Math.max(1, Number(parsed.workspace?.nextPresupuestoNumero || 1)),
        updatedAt: serverTimestamp(),
      },
    });

    for (const colName of BACKUP_SUBCOLS) {
      const rows = parsed.collections[colName] || [];
      for (const r of rows) {
        const docId = typeof r.id === "string" && /^[a-zA-Z0-9_\-]+$/.test(r.id) ? r.id : newId();
        const clean: Record<string, unknown> = { ...r, ownerUid: uid, createdAt: serverTimestamp() };
        delete clean.id;
        if (
          colName === "appUsers" ||
          colName === "productos" ||
          colName === "proveedores" ||
          colName === "clientes" ||
          colName === "ventas" ||
          colName === "presupuestos" ||
          colName === "cajas"
        ) {
          clean.updatedAt = serverTimestamp();
        }
        restoreOps.push({
          type: "set",
          ref: doc(db, "workspaces", uid, colName, docId),
          data: clean,
        });
      }
    }

    await commitOps(restoreOps, wsPath(uid), { waitForServer: true });
    setSavedAppUserId(uid, null);
    return { ok: true };
  }

  throw new AppError(`Ruta no soportada: ${m} ${pathOnly}`, 404);
}

declare global {
  interface Window {
    HSF_API?: (path: string, method?: string, body?: unknown) => Promise<unknown>;
    HSF_AUTH?: {
      linkGoogle: () => Promise<User>;
      unlinkGoogle: () => Promise<void>;
      downloadTemplate: () => Promise<void>;
      reviewExcelImport: (
        file: File,
        defaultPct: number,
        existingKeys: Set<string>
      ) => Promise<{
        listos: Array<{
          fila: number;
          nombre: string;
          medida: string;
          costo: number;
          porcentaje: number;
          precio: number;
          stock: number;
          stock_minimo: number;
        }>;
        existentes: Array<{ fila: number; nombre: string; medida: string }>;
        errores: Array<{ fila: number; nombre: string; error: string }>;
        total_listos: number;
        total_existentes: number;
        total_errores: number;
      }>;
      ahoraLocal: () => string;
      hoyLocal: () => string;
    };
  }
}

export function mountPosBridge(): void {
  window.HSF_API = posApi;
  window.HSF_AUTH = {
    linkGoogle: signInWithGoogleAccount,
    unlinkGoogle: async () => {
      if (currentGoogleUser) setSavedAppUserId(currentGoogleUser.uid, null);
      saveSessionHint(null);
      await signOutGoogleAccount();
    },
    downloadTemplate: async () => {
      const mod = await import("./excel-browser.js");
      return mod.downloadProductTemplate();
    },
    reviewExcelImport: async (file, defaultPct, existingKeys) => {
      const mod = await import("./excel-browser.js");
      return mod.parseProductImportFile(file, defaultPct, existingKeys);
    },
    ahoraLocal,
    hoyLocal,
  };
}
