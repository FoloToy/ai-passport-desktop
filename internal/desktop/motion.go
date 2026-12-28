package desktop

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
)

const motionGameCSP = "default-src 'self' data: blob:; " +
	"script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; " +
	"style-src 'self' 'unsafe-inline' data: blob:; " +
	"img-src 'self' data: blob: https://ai-passport.folotoy.cn https://ai-passport.folotoy.com https://s.folotoy.cn https://cdn-passport.folotoy.cn https://cdn-passport.folotoy.com; " +
	"media-src 'self' data: blob: https://ai-passport.folotoy.cn https://ai-passport.folotoy.com https://s.folotoy.cn https://cdn-passport.folotoy.cn https://cdn-passport.folotoy.com; " +
	"font-src 'self' data: blob:; " +
	"connect-src 'self' https://ai-passport.folotoy.cn https://ai-passport.folotoy.com https://s.folotoy.cn https://cdn-passport.folotoy.cn https://cdn-passport.folotoy.com; " +
	"worker-src 'self' blob:; " +
	"frame-ancestors 'self'"

const motionPolyfillTag = `<script src="/motion-pad-polyfill.js"></script>`

var headOpenRe = regexp.MustCompile(`(?i)<head\b[^>]*>`)

// motionClient returns the HTTP client used for upstream Motion proxy calls.
func (s *Server) motionClient() *http.Client {
	return &http.Client{Timeout: 30 * time.Second}
}

// serveMotionGamesAPI proxies GET ${origin}/api/motion-games with a bounded timeout.
// On upstream failure, returns 502 with structured JSON so the frontend falls back cleanly
// to the built-in official Motion game catalog.
func (s *Server) serveMotionGamesAPI(w http.ResponseWriter, r *http.Request) {
	origin := strings.TrimRight(s.origin(), "/")
	if origin == "" {
		reply(w, http.StatusBadGateway, apiError{Code: "network", Message: "motion games origin unavailable"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/api/motion-games", nil)
	if err != nil {
		reply(w, http.StatusBadGateway, apiError{Code: "network", Message: err.Error()})
		return
	}
	req.Header.Set("User-Agent", "AIPassportPlays/"+s.Version+" (desktop)")
	req.Header.Set("Accept", "application/json")
	if acct := s.account(); acct != nil {
		if tok := acct.SessionToken(); tok != "" {
			req.Header.Set("Cookie", "passport_session="+tok)
		}
	}
	resp, err := s.motionClient().Do(req)
	if err != nil {
		reply(w, http.StatusBadGateway, apiError{Code: "network", Message: err.Error()})
		return
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		reply(w, http.StatusBadGateway, apiError{Code: "network", Message: err.Error()})
		return
	}
	if resp.StatusCode != http.StatusOK || !json.Valid(body) {
		reply(w, http.StatusBadGateway, apiError{Code: "network", Message: "upstream motion games error: " + resp.Status})
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// validateMotionPath validates that a Motion asset request path (/motion-games/*,
// /api/motion-games/play/*, /api/motion-games/preview/*, or /api/motion-games/media/*)
// is safe and contains no path traversal segments or backslashes.
func validateMotionPath(r *http.Request) (string, bool) {
	rawPath := r.URL.Path
	rawEscaped := r.URL.EscapedPath()
	lowerEscaped := strings.ToLower(rawEscaped)
	if strings.Contains(rawPath, "..") || strings.Contains(rawPath, "\\") || strings.ContainsRune(rawPath, 0) {
		return "", false
	}
	if strings.Contains(lowerEscaped, "%2e%2e") || strings.Contains(lowerEscaped, "%5c") || strings.Contains(lowerEscaped, "%00") {
		return "", false
	}
	if decoded, err := url.PathUnescape(rawEscaped); err != nil || strings.Contains(decoded, "..") || strings.Contains(decoded, "\\") || strings.ContainsRune(decoded, 0) {
		return "", false
	}
	trailing := strings.HasSuffix(rawPath, "/")
	cleaned := path.Clean(rawPath)
	if trailing && !strings.HasSuffix(cleaned, "/") {
		cleaned += "/"
	}
	for _, prefix := range []string{"/motion-games/", "/api/motion-games/play/", "/api/motion-games/preview/", "/api/motion-games/media/"} {
		if strings.HasPrefix(cleaned, prefix) && cleaned != prefix {
			return cleaned, true
		}
	}
	return "", false
}

// injectMotionPolyfill injects the Desktop native BLE Web Bluetooth polyfill script
// into proxied Motion game HTML documents.
func injectMotionPolyfill(html []byte) []byte {
	if bytes.Contains(html, []byte("/motion-pad-polyfill.js")) {
		return html
	}
	if loc := headOpenRe.FindIndex(html); loc != nil {
		out := make([]byte, 0, len(html)+len(motionPolyfillTag)+1)
		out = append(out, html[:loc[1]]...)
		out = append(out, '\n')
		out = append(out, motionPolyfillTag...)
		out = append(out, html[loc[1]:]...)
		return out
	}
	out := make([]byte, 0, len(html)+len(motionPolyfillTag)+1)
	out = append(out, motionPolyfillTag...)
	out = append(out, '\n')
	out = append(out, html...)
	return out
}

// serveMotionAsset reverse-proxies static Motion game pages, scripts, covers and videos
// from ${origin}/motion-games/* on the same origin as the Desktop shell so games can share
// the native Go BLE pad bridge via window.parent.PassportZone and navigator.bluetooth.
func (s *Server) serveMotionAsset(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	cleanPath, ok := validateMotionPath(r)
	if !ok {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	origin := strings.TrimRight(s.origin(), "/")
	if origin == "" {
		http.Error(w, "Bad gateway", http.StatusBadGateway)
		return
	}
	targetURL := origin + cleanPath
	if r.URL.RawQuery != "" {
		targetURL += "?" + r.URL.RawQuery
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, r.Method, targetURL, nil)
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	req.Header.Set("User-Agent", "AIPassportPlays/"+s.Version+" (desktop)")
	isStartedBeacon := strings.HasPrefix(cleanPath, "/motion-games/started/")
	if !isStartedBeacon {
		if acct := s.account(); acct != nil {
			if tok := acct.SessionToken(); tok != "" {
				req.Header.Set("Cookie", "passport_session="+tok)
			}
		}
	}
	for _, h := range []string{"Range", "If-None-Match", "If-Modified-Since", "Accept", "X-Motion-Start"} {
		if v := r.Header.Get(h); v != "" {
			req.Header.Set(h, v)
		}
	}
	resp, err := s.motionClient().Do(req)
	if err != nil {
		http.Error(w, "Bad gateway", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	w.Header().Set("Content-Security-Policy", motionGameCSP)
	w.Header().Del("X-Frame-Options")

	ct := resp.Header.Get("Content-Type")
	isHTML := strings.Contains(strings.ToLower(ct), "text/html")

	if !isStartedBeacon && isHTML && r.Method == http.MethodGet && resp.StatusCode == http.StatusOK {
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 10<<20))
		if err != nil {
			http.Error(w, "Bad gateway", http.StatusBadGateway)
			return
		}
		// Packaged v2 games (/api/motion-games/play/* and /api/motion-games/preview/*) already
		// carry upstream's PassportGame v2 bridge + adapter; only inject the legacy Web Bluetooth
		// polyfill into /motion-games/* HTML.
		out := raw
		if strings.HasPrefix(cleanPath, "/motion-games/") && !bytes.Contains(raw, []byte("__bridgeV2")) {
			out = injectMotionPolyfill(raw)
		}
		w.Header().Set("Content-Type", ct)
		if strings.HasPrefix(cleanPath, "/api/motion-games/preview/") {
			w.Header().Set("Cache-Control", "private, no-store")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(out)
		return
	}

	for _, h := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "ETag", "Last-Modified", "Cache-Control"} {
		if v := resp.Header.Get(h); v != "" {
			w.Header().Set(h, v)
		}
	}
	if isStartedBeacon {
		w.Header().Set("Cache-Control", "no-store")
	}
	w.WriteHeader(resp.StatusCode)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
}
