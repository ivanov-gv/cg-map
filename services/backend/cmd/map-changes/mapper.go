package main

import "github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"

func toChangesDocument(changes mapchange.Changes) changesDocument {
	return changesDocument{
		Version: changesFormatVersion,
		From:    changes.From,
		To:      changes.To,
		Changed: changes.Changed,
		Removed: changes.Removed,
	}
}
