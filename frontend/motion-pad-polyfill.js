/* Same-origin Web Bluetooth polyfill & touch/text-selection guard injected into proxied
 * legacy /motion-games/*.html pages. Connects any Motion game calling
 * navigator.bluetooth.requestDevice() (or reading window.PassportZone) to the Desktop
 * app's native Go BLE bridge (/api/ble/*). */
(() => {
  'use strict';
  if (typeof window === 'undefined') return;

  // Disable accidental text selection and context menu in game view (keeps inputs editable).
  if (typeof document !== 'undefined') {
    const injectTouchGuard = () => {
      if (document.getElementById('ap-game-touch-guard')) return;
      const style = document.createElement('style');
      style.id = 'ap-game-touch-guard';
      style.textContent =
        'html,body,body *{-webkit-user-select:none!important;user-select:none!important;-webkit-touch-callout:none!important;-webkit-tap-highlight-color:transparent!important;}'
        + "input,textarea,[contenteditable='true'],[contenteditable='']{-webkit-user-select:text!important;user-select:text!important;-webkit-touch-callout:default!important;}";
      (document.head || document.documentElement).appendChild(style);
    };
    injectTouchGuard();
    if (!document.head && typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', injectTouchGuard, { once: true });
    }
    const isEditable = (el) => {
      if (!el || el.nodeType !== 1) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || el.isContentEditable;
    };
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('selectstart', (ev) => {
        if (!isEditable(ev.target)) ev.preventDefault();
      }, { capture: true });
      document.addEventListener('contextmenu', (ev) => {
        if (!isEditable(ev.target)) ev.preventDefault();
      }, { capture: true });
    }
  }

  // Packaged v2 games use the host's PassportGame v2 postMessage bridge instead of legacy globals.
  if (window.PassportGame && window.PassportGame.__bridgeV2) return;

  let host = null;
  try {
    if (window.parent && window.parent !== window && window.parent.__apMotionBleBridge) {
      host = window.parent;
    }
  } catch {
    return;
  }
  if (!host) return;

  const bridge = host.__apMotionBleBridge;
  if (!bridge) return;

  // Expose host.PassportZone on window too for games that read window.PassportZone directly.
  if (host.PassportZone && !window.PassportZone) {
    let customZone = null;
    try {
      Object.defineProperty(window, 'PassportZone', {
        configurable: true,
        get: () => customZone || host.PassportZone,
        set: (v) => { customZone = v; },
      });
    } catch {
      window.PassportZone = host.PassportZone;
    }
  }

  const btPolyfill = {
    getAvailability: () => Promise.resolve(typeof bridge.isSupported === 'function' ? !!bridge.isSupported() : true),
    getDevices: () => Promise.resolve(typeof bridge.getDevices === 'function' ? bridge.getDevices() : []),
    requestDevice: (options) => bridge.requestDevice(options || {}),
  };

  try {
    Object.defineProperty(navigator, 'bluetooth', {
      configurable: true,
      enumerable: true,
      get: () => btPolyfill,
    });
  } catch {
    try {
      const proto = Object.getPrototypeOf(navigator);
      if (proto) {
        Object.defineProperty(proto, 'bluetooth', {
          configurable: true,
          enumerable: true,
          get: () => btPolyfill,
        });
      }
    } catch { /* ignore if host WebView locks navigator.bluetooth */ }
  }
})();
