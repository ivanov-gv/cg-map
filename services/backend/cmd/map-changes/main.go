// Command map-changes compares PMTiles archives and writes a tile change file for the previous release.
package main

import (
	"flag"
	"fmt"
	"log"
)

func main() {
	newestPath := flag.String("newest", "", "newest PMTiles archive")
	previousPath := flag.String("previous", "", "previous PMTiles archive")
	outputDirectory := flag.String("output", "", "directory for a changes JSON file")
	flag.Parse()

	application := newApp()
	arguments := flag.Args()
	err := application.run(*previousPath, *newestPath, *outputDirectory, arguments)
	if err != nil {
		runError := fmt.Errorf(
			"application.run [previousPath='%s', newestPath='%s', outputDirectory='%s', arguments=%d]: %w",
			*previousPath, *newestPath, *outputDirectory, len(arguments), err,
		)
		log.Fatal(runError)
	}
}
