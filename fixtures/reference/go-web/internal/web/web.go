package web

import (
	"embed"
	"encoding/json"
	"net/http"

	"example.com/reference-app/internal/domain"
)

//go:embed static
var static embed.FS

func Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", file("index.html"))
	mux.HandleFunc("GET /app.js", file("app.js"))
	mux.HandleFunc("GET /styles.css", file("styles.css"))
	mux.HandleFunc("GET /api/health", health)
	return mux
}

func file(name string) http.HandlerFunc {
	return func(response http.ResponseWriter, request *http.Request) {
		http.ServeFileFS(response, request, static, "static/"+name)
	}
}

func health(response http.ResponseWriter, _ *http.Request) {
	body, err := json.Marshal(domain.CurrentHealth())
	if err != nil {
		http.Error(response, "health unavailable", http.StatusInternalServerError)
		return
	}
	response.Header().Set("Content-Type", "application/json")
	_, _ = response.Write(body)
}
