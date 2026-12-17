package liveservice

import "net/http"

// Option configures a Client.
type Option func(*Client)

// WithHTTPClient sets the HTTP client copied into the live-service client.
func WithHTTPClient(httpClient http.Client) Option {
	return func(client *Client) {
		client.httpClient = &httpClient
	}
}
