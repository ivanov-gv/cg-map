// Package main polls ePodgorica and sends live reports to the backend service.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/ivanov-gv/cg-map/services/backend/internal/client/epodgorica"
	"github.com/ivanov-gv/cg-map/services/backend/internal/client/liveservice"
	modelLive "github.com/ivanov-gv/cg-map/services/backend/internal/model/live"
	serviceLive "github.com/ivanov-gv/cg-map/services/backend/internal/service/live"
	"github.com/ivanov-gv/cg-map/services/backend/internal/utils/failurelog"
)

const (
	checkInterval    = 13 * time.Second
	liveReportSecret = "LIVE_REPORT_SECRET"
)

type config struct {
	serviceURL string
	secret     string
}

type reportChecker interface {
	Check(context.Context) modelLive.Report
}

type reportSender interface {
	Send(context.Context, modelLive.Report) error
}

func main() {
	if err := run(); err != nil {
		log.Printf("watcher: %v", err)
		os.Exit(1)
	}
}

func run() error {
	serviceURL := flag.String("service-url", "", "Live report service base URL")
	flag.Parse()
	secret := os.Getenv(liveReportSecret)
	configuration, err := parseConfig(*serviceURL, secret)
	if err != nil {
		hasServiceURL := *serviceURL != ""
		hasSecret := secret != ""
		return fmt.Errorf(
			"parseConfig [hasServiceURL=%t, hasSecret=%t]: %w",
			hasServiceURL,
			hasSecret,
			err,
		)
	}

	ctx, stopHandlingSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopHandlingSignals()

	upstream := epodgorica.NewClient()
	checker := serviceLive.NewChecker(upstream, upstream, time.Now)
	sender := liveservice.NewClient(configuration.serviceURL, configuration.secret)
	ticker := time.NewTicker(checkInterval)
	defer ticker.Stop()
	watch(ctx, checker, sender, ticker.C, time.Now, log.Printf)
	return nil
}

func parseConfig(serviceURL, secret string) (config, error) {
	if serviceURL == "" {
		return config{}, errMissingServiceURL
	}
	if secret == "" {
		return config{}, errMissingLiveReportSecret
	}

	parsedURL, err := url.Parse(serviceURL)
	if err != nil {
		// url.Parse errors repeat the full URL, which could expose credentials.
		return config{}, errInvalidServiceURL
	}
	hasNoQueryOrFragment := parsedURL.RawQuery == "" && !parsedURL.ForceQuery && !strings.Contains(serviceURL, "#")
	isAbsoluteServiceURL := parsedURL.Scheme != "" && parsedURL.Hostname() != "" && parsedURL.Opaque == "" && parsedURL.User == nil && hasNoQueryOrFragment
	if !isAbsoluteServiceURL {
		return config{}, errInvalidServiceURLShape
	}
	isHTTPS := strings.EqualFold(parsedURL.Scheme, "https")
	if isHTTPS {
		return config{serviceURL: serviceURL, secret: secret}, nil
	}
	isHTTP := strings.EqualFold(parsedURL.Scheme, "http")
	isLocalHTTP := isHTTP && isLocalhost(parsedURL.Hostname())
	if !isLocalHTTP {
		return config{}, errServiceURLMustUseHTTPS
	}
	return config{serviceURL: serviceURL, secret: secret}, nil
}

func isLocalhost(hostname string) bool {
	localhostName := strings.TrimSuffix(hostname, ".")
	isLocalhostName := strings.EqualFold(localhostName, "localhost") ||
		strings.HasSuffix(strings.ToLower(localhostName), ".localhost")
	if isLocalhostName {
		return true
	}
	address := net.ParseIP(hostname)
	return address != nil && address.IsLoopback()
}

func watch(ctx context.Context, checker reportChecker, sender reportSender, ticks <-chan time.Time, now func() time.Time, logf func(string, ...any)) {
	failureReporter := failurelog.NewFailureReporter("watcher: report send failed", "watcher: report send recovered")
	for ctx.Err() == nil {
		report := checker.Check(ctx)
		if ctx.Err() != nil {
			return
		}

		err := sender.Send(ctx, report)
		if ctx.Err() == nil {
			if logLine := failureReporter.RecordOutcome(err, now()); logLine != "" {
				logf("%s", logLine)
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-ticks:
		}
	}
}
