import type { Pointer } from "bun:ffi";

import { cls, isKindOf, ivar, onMainThread, responds, sel, send, text, withPool } from "./objc.ts";

type ObjectId = Pointer | bigint;
export type FrameRateResult = "applied" | "unsupported";

function findFeature() {
  const preferences = cls("WKPreferences");
  if (!responds(preferences, "_features")) {
    return null;
  }
  const features = send.id(preferences, sel("_features"));
  const count = send.index(features, sel("count"));
  for (let index = 0; index < count; index += 1) {
    const feature = send.idWithIndex(features, sel("objectAtIndex:"), index);
    if (text(send.id(feature, sel("key"))) === "PreferPageRenderingUpdatesNear60FPSEnabled") {
      return feature;
    }
  }
  return null;
}

export function setPreferNear60FPS(preferences: ObjectId, enabled: boolean): FrameRateResult {
  return withPool(() => {
    const feature = findFeature();
    if (feature === null || !responds(preferences, "_setEnabled:forFeature:")) {
      return "unsupported";
    }
    onMainThread(preferences, "_setEnabled:forFeature:", [{ bool: enabled }, { id: feature }]);
    return "applied";
  });
}

export function isPreferNear60FPS(preferences: ObjectId): boolean | undefined {
  return withPool(() => {
    const feature = findFeature();
    if (feature === null || !responds(preferences, "_isEnabledForFeature:")) {
      return undefined;
    }
    return send.boolWithId(preferences, sel("_isEnabledForFeature:"), feature);
  });
}

function findWKWebView(view: ObjectId) {
  if (isKindOf(view, "WKWebView")) {
    return view;
  }
  const inner = ivar(view, "_webView") ?? ivar(view, "_nsView");
  return isKindOf(inner, "WKWebView") ? inner : null;
}

export function focusWebView(view: ObjectId): void {
  withPool(() => {
    const webview = findWKWebView(view);
    if (webview === null) {
      return;
    }
    const window = onMainThread(webview, "window", [], true);
    if (window === null || !responds(window, "makeFirstResponder:")) {
      return;
    }
    onMainThread(window, "makeFirstResponder:", [{ id: webview }]);
  });
}

export function setFullFrameRate(view: ObjectId, full: boolean): FrameRateResult {
  return withPool(() => {
    const webview = findWKWebView(view);
    if (webview === null) {
      return "unsupported";
    }
    const configuration = onMainThread(webview, "configuration", [], true);
    const preferences = configuration && onMainThread(configuration, "preferences", [], true);
    return preferences ? setPreferNear60FPS(preferences, !full) : "unsupported";
  });
}
