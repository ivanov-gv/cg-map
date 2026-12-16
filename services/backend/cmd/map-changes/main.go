// Command map-changes compares PMTiles archives and writes per-release tile change files.
package main

import (
	"flag"
	"fmt"
	"log"
)

func main() {
	newestPath := flag.String("newest", "", "newest PMTiles archive")
	previousPath := flag.String("previous", "", "previous PMTiles archive")
	outputDirectory := flag.String("output", "", "directory for changes JSON files")
	flag.Parse()

	application := newApp()
	arguments := flag.Args()
	err := application.run(*newestPath, *previousPath, *outputDirectory, arguments)
	if err != nil {
		runError := fmt.Errorf(
			"application.run [newestPath='%s', previousPath='%s', outputDirectory='%s', arguments=%d]: %w",
			*newestPath, *previousPath, *outputDirectory, len(arguments), err,
		)
		log.Fatal(runError)
	}
}
