package carparks

import "time"

// trustedAgeLimit is the maximum age of a trusted car park report.
// The Backend wiki page ("Only data a person can trust") sets this limit.
const trustedAgeLimit = 60 * time.Second
