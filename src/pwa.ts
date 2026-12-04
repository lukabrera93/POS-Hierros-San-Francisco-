import { registerSW } from "virtual:pwa-register";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface PwaState {
  isInstallable: boolean;
  isInstalled: boolean;
  isIOS: boolean;
  isOnline: boolean;
}

declare global {
  interface Window {
    HSF_PWA?: {
      getState: () => PwaState;
      install: () => Promise<boolean>;
      subscribe: (cb: (state: PwaState) => void) => () => void;
    };
  }
}

let pwaMounted = false;

export function mountPwaSupport(): void {
  if (pwaMounted || typeof window === "undefined") return;
  pwaMounted = true;

  let deferredPrompt: BeforeInstallPromptEvent | null = null;
  let isInstalled =
    (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;

  const ua = (window.navigator.userAgent || "").toLowerCase();
  const isIOS = /iphone|ipad|ipod/.test(ua);
  let isOnline = typeof navigator !== "undefined" ? navigator.onLine : true;

  const listeners = new Set<(state: PwaState) => void>();

  const getState = (): PwaState => ({
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    isOnline,
  });

  const emit = () => {
    const state = getState();
    for (const cb of listeners) {
      try {
        cb(state);
      } catch {
        // ignore listener errors
      }
    }
    window.dispatchEvent(new CustomEvent("hsf-pwa-change", { detail: state }));
  };

  window.addEventListener("beforeinstallprompt", (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    emit();
  });

  window.addEventListener("appinstalled", () => {
    isInstalled = true;
    deferredPrompt = null;
    emit();
  });

  if (window.matchMedia) {
    const mq = window.matchMedia("(display-mode: standalone)");
    const onChange = (ev: MediaQueryListEvent) => {
      if (ev.matches) {
        isInstalled = true;
        deferredPrompt = null;
        emit();
      }
    };
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", onChange);
    }
  }

  window.addEventListener("online", () => {
    isOnline = true;
    emit();
  });

  window.addEventListener("offline", () => {
    isOnline = false;
    emit();
  });

  try {
    if ("serviceWorker" in navigator) {
      registerSW({
        immediate: true,
        onRegisterError(err) {
          console.warn("PWA SW warning:", err);
        },
      });
    }
  } catch (err) {
    console.warn("PWA init warning:", err);
  }

  window.HSF_PWA = {
    getState,
    install: async () => {
      if (!deferredPrompt) return false;
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === "accepted") {
        isInstalled = true;
        deferredPrompt = null;
        emit();
        return true;
      }
      return false;
    },
    subscribe: (cb) => {
      listeners.add(cb);
      cb(getState());
      return () => listeners.delete(cb);
    },
  };

  emit();
}
