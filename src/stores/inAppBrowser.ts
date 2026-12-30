export interface InAppBrowserState {
  url: string;
  isOpen: boolean;
}

/** 页面加载完成后要在目标源注入执行一次的脚本（如把客户端登录态写入站点 localStorage） */
export interface InAppBrowserInject {
  script: string;
}

let currentUrl = "";
let currentInject: InAppBrowserInject | null = null;
let isOpen = false;
let isSuspended = false;
let listeners: Array<() => void> = [];

function emit() {
  listeners.forEach((fn) => fn());
}

export function getInAppBrowserUrl(): string {
  return currentUrl;
}

export function getInAppBrowserInject(): InAppBrowserInject | null {
  return currentInject;
}

export function isBrowserOpen(): boolean {
  return isOpen;
}

export function isBrowserSuspended(): boolean {
  return isSuspended;
}

export function openInAppBrowser(url: string, inject?: InAppBrowserInject) {
  currentUrl = url;
  currentInject = inject ?? null;
  isOpen = true;
  isSuspended = false;
  emit();
}

export function closeInAppBrowser() {
  isOpen = false;
  isSuspended = false;
  currentUrl = "";
  currentInject = null;
  emit();
}

export function suspendInAppBrowser() {
  if (isOpen) {
    isSuspended = true;
    isOpen = false;
    emit();
  }
}

export function resumeInAppBrowser() {
  if (isSuspended && currentUrl) {
    isOpen = true;
    isSuspended = false;
    emit();
  }
}

export function navigateInAppBrowser(url: string) {
  currentUrl = url;
  emit();
}

export function subscribeInAppBrowser(fn: () => void): () => void {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
}
