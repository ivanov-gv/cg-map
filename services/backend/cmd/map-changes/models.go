package main

const changesFormatVersion = 1

type changesDocument struct {
	Version int      `json:"version"`
	From    string   `json:"from"`
	To      string   `json:"to"`
	Changed []string `json:"changed"`
	Removed []string `json:"removed"`
}
