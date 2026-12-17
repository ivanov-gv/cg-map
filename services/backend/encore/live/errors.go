package main

import "errors"

var (
	errConcurrentUpdate     = errors.New("concurrent updates exhausted retries")
	errUnexpectedReplyCount = errors.New("unexpected Redis reply count")
)
