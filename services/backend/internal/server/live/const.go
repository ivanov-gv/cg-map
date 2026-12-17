package live

const (
	maxWatchViewers     = 1000
	coordinateScale     = 1_000_000
	maxReportErrorBytes = 1 << 10
)

// MaxReportBodyBytes limits each encoded report message accepted over Connect.
const MaxReportBodyBytes = 1 << 20
