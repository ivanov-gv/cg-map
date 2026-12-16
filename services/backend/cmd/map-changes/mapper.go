package main

import "github.com/ivanov-gv/cg-map/services/backend/internal/model/mapchange"

func toChangesDocument(changes mapchange.Changes) changesDocument {
	changed := changes.Changed
	if changed == nil {
		changed = []string{}
	}
	removed := changes.Removed
	if removed == nil {
		removed = []string{}
	}
	return changesDocument{
		Version: changesFormatVersion,
		From:    changes.From,
		To:      changes.To,
		Changed: changed,
		Removed: removed,
	}
}
