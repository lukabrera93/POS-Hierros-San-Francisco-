import { mountPosBridge } from "./pos-backend.js";
import { mountPwaSupport } from "./pwa.js";

declare global {
  interface Window {
    __HSF_START?: () => void;
  }
}

mountPosBridge();
mountPwaSupport();

if (typeof window.__HSF_START === "function") {
  window.__HSF_START();
} else {
  window.dispatchEvent(new CustomEvent("hsf-bridge-ready"));
}
