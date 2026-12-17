package live

import "time"

const (
	// maxReportAge is the maximum age or forward clock skew accepted for a live report.
	maxReportAge = 60 * time.Second
	// carParkCheckTimeout bounds one background car park request so a slow upstream never hangs.
	carParkCheckTimeout = 5 * time.Second
	// expiryNotificationDelay fires expiry broadcasts just after a part's trust limit passes.
	expiryNotificationDelay = time.Nanosecond
)
