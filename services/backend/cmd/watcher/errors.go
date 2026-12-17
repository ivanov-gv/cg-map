package main

import "errors"

var (
	errMissingServiceURL       = errors.New("missing -service-url")
	errMissingLiveReportSecret = errors.New("missing LIVE_REPORT_SECRET")
	errInvalidServiceURL       = errors.New("invalid -service-url")
	errInvalidServiceURLShape  = errors.New("-service-url must be an absolute URL without credentials, query, or fragment")
	errServiceURLMustUseHTTPS  = errors.New("-service-url must use HTTPS except for localhost")
)
