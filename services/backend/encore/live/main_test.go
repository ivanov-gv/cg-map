package main

import (
	"context"
	"fmt"
	"os"
	"testing"

	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
)

const (
	infraConfigPathEnvironment = "ENCORE_INFRA_CONFIG_PATH"
	testServiceProcessEnv      = "CGMAP_ENCORE_TEST_SERVICE_PROCESS"
	testServiceSecretEnv       = "CGMAP_ENCORE_TEST_SECRET"
)

// idleChecker keeps service-process tests from calling the upstream.
type idleChecker struct{}

func (idleChecker) Check(context.Context) serviceLive.Report {
	return serviceLive.Report{}
}

// TestMain requires the harness config so SDK tests never start a user's Encore daemon.
func TestMain(m *testing.M) {
	if os.Getenv(infraConfigPathEnvironment) == "" {
		_, _ = fmt.Fprintln(os.Stderr, "ENCORE_INFRA_CONFIG_PATH is required; run tools/test-with-postgres.sh")
		os.Exit(1)
	}
	if os.Getenv(testServiceProcessEnv) == "1" {
		if err := run(idleChecker{}, os.Getenv(testServiceSecretEnv)); err != nil {
			_, _ = fmt.Fprintf(os.Stderr, "test service: %v\n", err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	os.Exit(m.Run())
}
