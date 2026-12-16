package live

import (
	_ "embed"
	"net/http"
)

//go:embed page.html
var pageHTML []byte

// NewPageHandler serves the test-only live inspector, which is not part of the Web app.
func NewPageHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		_, _ = w.Write(pageHTML)
	})
}
