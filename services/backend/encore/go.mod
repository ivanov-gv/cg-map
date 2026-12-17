module github.com/ivanov-gv/cg-map/services/backend/encore

go 1.27.4

require (
	github.com/coder/websocket v1.8.15
	github.com/ivanov-gv/cg-map/services/backend v0.0.0-00010101000000-000000000000
	github.com/quasilyte/go-ruleguard/dsl v0.3.23
	github.com/samber/mo v1.17.0
	sdk.encore.dev/v2 v2.0.6
)

require (
	github.com/cespare/xxhash/v2 v2.3.0 // indirect
	github.com/go-logr/logr v1.4.4 // indirect
	github.com/go-logr/stdr v1.2.2 // indirect
	github.com/jackc/pgx/v5 v5.13.0 // indirect
	github.com/samber/lo v1.53.0 // indirect
	go.opentelemetry.io/auto/sdk v1.2.1 // indirect
	go.opentelemetry.io/otel v1.46.0 // indirect
	go.opentelemetry.io/otel/metric v1.46.0 // indirect
	go.opentelemetry.io/otel/trace v1.46.0 // indirect
	golang.org/x/text v0.41.0 // indirect
	google.golang.org/protobuf v1.36.11 // indirect
	sdk.encore.dev/runtime/darwin-amd64/v2 v2.0.6 // indirect
	sdk.encore.dev/runtime/darwin-arm64/v2 v2.0.6 // indirect
	sdk.encore.dev/runtime/linux-amd64/v2 v2.0.6 // indirect
	sdk.encore.dev/runtime/linux-arm64/v2 v2.0.6 // indirect
	sdk.encore.dev/runtime/windows-amd64/v2 v2.0.6 // indirect
)

replace github.com/ivanov-gv/cg-map/services/backend => ../
