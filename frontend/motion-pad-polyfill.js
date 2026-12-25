/* Same-origin Web Bluetooth polyfill injected into proxied /motion-games/*.html pages.
 * Connects any Motion game calling navigator.bluetooth.requestDevice() (or reading
 * window.PassportZone) to the Desktop app's native Go BLE bridge (/api/ble/*). */
(() => {
  'use strict';
  if (typeof window === 'undefined') return;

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
    try {
      Object.defineProperty(window, 'PassportZone', {
        configurable: true,
        get: () => host.PassportZone,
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
