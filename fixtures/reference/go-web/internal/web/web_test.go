package web

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func get(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
	return recorder
}

func TestServesThePage(t *testing.T) {
	page := get(t, "/")
	if page.Code != http.StatusOK || !strings.Contains(page.Body.String(), "<title>Aletha reference app</title>") {
		t.Fatalf("got %d: %s", page.Code, page.Body)
	}
}

func TestServesHealthAsJSON(t *testing.T) {
	health := get(t, "/api/health")
	if health.Code != http.StatusOK || health.Header().Get("Content-Type") != "application/json" || health.Body.String() != `{"ok":true}` {
		t.Fatalf("got %d %s: %s", health.Code, health.Header().Get("Content-Type"), health.Body)
	}
}

func TestServesNothingElse(t *testing.T) {
	for _, path := range []string{"/static/index.html", "/web.go", "/missing"} {
		if code := get(t, path).Code; code != http.StatusNotFound {
			t.Fatalf("%s: got %d", path, code)
		}
	}
}
