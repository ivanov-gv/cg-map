// Command map-changes compares PMTiles archives and writes per-release tile change files.
package main

import (
	"flag"
	"fmt"
	"log"
)

func main() {
	newestPath := flag.String("newest", "", "newest PMTiles archive")
	outputDirectory := flag.String("output", "", "directory for changes JSON files")
	flag.Parse()

	application := newApp()
	olderPaths := flag.Args()
	err := application.run(*newestPath, *outputDirectory, olderPaths)
	if err != nil {
		runError := fmt.Errorf(
			"application.run [newestPath='%s', outputDirectory='%s', older archives=%d]: %w",
			*newestPath, *outputDirectory, len(olderPaths), err,
		)
		log.Fatal(runError)
	}
}
