package epodgorica

import "net/http"

// Option configures a Client.
type Option func(*Client)

// WithHTTPClient sets the HTTP client copied into the ePodgorica client.
func WithHTTPClient(httpClient http.Client) Option {
	return func(client *Client) {
		client.httpClient = httpClient
	}
}

// WithVehiclesURL sets the vehicle feed URL, primarily for tests.
func WithVehiclesURL(url string) Option {
	return func(client *Client) {
		client.vehiclesURL = url
	}
}

// WithCarParksURL sets the car park report URL, primarily for tests.
func WithCarParksURL(url string) Option {
	return func(client *Client) {
		client.carParksURL = url
	}
}
