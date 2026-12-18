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

// storedHeader is the PMTiles v3 header with the field order and sizes required by the format.
type storedHeader struct {
	Magic                 [7]byte
	Version               uint8
	RootDirectoryOffset   uint64
	RootDirectoryLength   uint64
	MetadataOffset        uint64
	MetadataLength        uint64
	LeafDirectoriesOffset uint64
	LeafDirectoriesLength uint64
	TileDataOffset        uint64
	TileDataLength        uint64
	AddressedTiles        uint64
	TileEntries           uint64
	TileContents          uint64
	Clustered             uint8
	InternalCompression   uint8
	TileCompression       uint8
	TileType              uint8
	MinZoom               uint8
	MaxZoom               uint8
	MinLongitude          int32
	MinLatitude           int32
	MaxLongitude          int32
	MaxLatitude           int32
	CenterZoom            uint8
	CenterLongitude       int32
	CenterLatitude        int32
}

// decodeHeader parses and validates the first HeaderBytes bytes of an archive
func decodeHeader(headerData []byte) (Header, error) {
	if len(headerData) < HeaderBytes || string(headerData[:len(magic)]) != magic {
		return Header{}, ErrInvalidMagic
	}
	var stored storedHeader
	if _, err := binary.Decode(headerData, binary.LittleEndian, &stored); err != nil {
		return Header{}, fmt.Errorf("binary.Decode [bytes=%d]: %w", len(headerData), err)
	}
	if stored.Version != specVersion {
		return Header{}, fmt.Errorf("header [version=%d]: %w", stored.Version, ErrUnsupportedVersion)
	}
	return stored.toHeader(), nil
}

func (stored storedHeader) toHeader() Header {
	return Header{
		SpecVersion:           stored.Version,
		RootDirectoryOffset:   stored.RootDirectoryOffset,
		RootDirectoryLength:   stored.RootDirectoryLength,
		MetadataOffset:        stored.MetadataOffset,
		MetadataLength:        stored.MetadataLength,
		LeafDirectoriesOffset: stored.LeafDirectoriesOffset,
		LeafDirectoriesLength: stored.LeafDirectoriesLength,
		TileDataOffset:        stored.TileDataOffset,
		TileDataLength:        stored.TileDataLength,
		AddressedTiles:        stored.AddressedTiles,
		TileEntries:           stored.TileEntries,
		TileContents:          stored.TileContents,
		Clustered:             stored.Clustered == clusteredFlag,
		InternalCompression:   Compression(stored.InternalCompression),
		TileCompression:       Compression(stored.TileCompression),
		TileType:              TileType(stored.TileType),
		MinZoom:               stored.MinZoom,
		MaxZoom:               stored.MaxZoom,
		MinLongitude:          float64(stored.MinLongitude) / storedUnitsPerDegree,
		MinLatitude:           float64(stored.MinLatitude) / storedUnitsPerDegree,
		MaxLongitude:          float64(stored.MaxLongitude) / storedUnitsPerDegree,
		MaxLatitude:           float64(stored.MaxLatitude) / storedUnitsPerDegree,
		CenterZoom:            stored.CenterZoom,
		CenterLongitude:       float64(stored.CenterLongitude) / storedUnitsPerDegree,
		CenterLatitude:        float64(stored.CenterLatitude) / storedUnitsPerDegree,
	}
}
