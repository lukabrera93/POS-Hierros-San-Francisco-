import { initializeApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type User,
} from "firebase/auth";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from "firebase/firestore";
import firebaseConfig from "../firebase-applet-config.json" with { type: "json" };

const app = initializeApp(firebaseConfig);

function createDb(): Firestore {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager(),
        }),
      },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = createDb();
export const auth = getAuth(app);

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

export async function signInWithGoogleAccount(): Promise<User> {
  try {
    const res = await signInWithPopup(auth, googleProvider);
    return res.user;
  } catch (error: unknown) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? String((error as { code: unknown }).code)
        : "";
    if (code === "auth/popup-closed-by-user") {
      throw new Error("Cerraste la ventana de Google antes de completar el acceso.");
    }
    if (code === "auth/cancelled-popup-request") {
      throw new Error("Ya hay una ventana de acceso con Google abierta.");
    }
    if (code === "auth/popup-blocked") {
      throw new Error(
        "El navegador bloqueó la ventana emergente de Google. Permití las ventanas emergentes para continuar."
      );
    }
    if (code === "auth/unauthorized-domain") {
      throw new Error(
        `El dominio "${window.location.hostname}" no está autorizado en Firebase Authentication. Agregalo en Firebase Console -> Authentication -> Settings -> Authorized domains.`
      );
    }
    if (code === "auth/network-request-failed") {
      throw new Error("No se pudo conectar con Google. Verificá tu conexión a internet.");
    }
    throw new Error(
      error instanceof Error ? error.message : "No se pudo vincular la cuenta de Google."
    );
  }
}

export async function signOutGoogleAccount(): Promise<void> {
  await signOut(auth);
}

export function subscribeGoogleAuth(
  cb: (user: User | null) => void
): () => void {
  return onAuthStateChanged(
    auth,
    cb,
    (err) => {
      console.warn("Firebase Auth state warning:", err);
      cb(null);
    }
  );
}
