package mapchanges

import "errors"

// ErrUnsupportedTileCompression is returned when an archive uses an unsupported tile encoding.
var ErrUnsupportedTileCompression = errors.New("unsupported tile compression")
