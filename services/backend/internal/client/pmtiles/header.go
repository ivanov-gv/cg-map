package pmtiles

import (
	"encoding/binary"
	"fmt"
)

// Header is the decoded fixed-size PMTiles v3 header
type Header struct {
	SpecVersion uint8

	RootDirectoryOffset   uint64
	RootDirectoryLength   uint64
	MetadataOffset        uint64
	MetadataLength        uint64
	LeafDirectoriesOffset uint64
	LeafDirectoriesLength uint64
	TileDataOffset        uint64
	TileDataLength        uint64

	AddressedTiles uint64
	TileEntries    uint64
	TileContents   uint64

	Clustered           bool
	InternalCompression Compression
	TileCompression     Compression
	TileType            TileType

	MinZoom uint8
	MaxZoom uint8
	// bounds in degrees
	MinLongitude float64
	MinLatitude  float64
	MaxLongitude float64
	MaxLatitude  float64

	CenterZoom      uint8
	CenterLongitude float64
	CenterLatitude  float64
}

// decodeHeader parses and validates the first HeaderBytes bytes of an archive
func decodeHeader(headerData []byte) (Header, error) {
	if len(headerData) < HeaderBytes || string(headerData[:len(magic)]) != magic {
		return Header{}, ErrInvalidMagic
	}
	version := headerData[specVersionOffset]
	if version != specVersion {
		return Header{}, fmt.Errorf("decodeHeader [version=%d]: %w", version, ErrUnsupportedVersion)
	}

	uint64At := func(offset int) uint64 { return binary.LittleEndian.Uint64(headerData[offset:]) }
	// positions are stored as signed integers in units of 1e-7 degrees
	degreesAt := func(offset int) float64 {
		return float64(int32(binary.LittleEndian.Uint32(headerData[offset:]))) / storedUnitsPerDegree
	}

	return Header{
		SpecVersion:           version,
		RootDirectoryOffset:   uint64At(rootDirOffset),
		RootDirectoryLength:   uint64At(rootDirBytes),
		MetadataOffset:        uint64At(jsonMetadataOffset),
		MetadataLength:        uint64At(jsonMetadataBytes),
		LeafDirectoriesOffset: uint64At(leafDirOffset),
		LeafDirectoriesLength: uint64At(leafDirBytes),
		TileDataOffset:        uint64At(tileDataOffset),
		TileDataLength:        uint64At(tileDataBytes),
		AddressedTiles:        uint64At(numAddressedTiles),
		TileEntries:           uint64At(numTileEntries),
		TileContents:          uint64At(numTileContents),
		Clustered:             headerData[clustered] == clusteredFlag,
		InternalCompression:   Compression(headerData[internalCompression]),
		TileCompression:       Compression(headerData[tileCompression]),
		TileType:              TileType(headerData[tileType]),
		MinZoom:               headerData[minZoom],
		MaxZoom:               headerData[maxZoom],
		MinLongitude:          degreesAt(minLonE7),
		MinLatitude:           degreesAt(minLatE7),
		MaxLongitude:          degreesAt(maxLonE7),
		MaxLatitude:           degreesAt(maxLatE7),
		CenterZoom:            headerData[centerZoom],
		CenterLongitude:       degreesAt(centerLonE7),
		CenterLatitude:        degreesAt(centerLatE7),
	}, nil
}
