package region

import (
	"math"
	"testing"

	"github.com/ivanov-gv/cg-map/services/backend/internal/model/geo"
)

func TestContains(t *testing.T) {
	testCases := []struct {
		name     string
		position geo.Position
		want     bool
	}{
		{name: "inside Montenegro", position: geo.Position{Longitude: 19.244735, Latitude: 42.448127}, want: true},
		{name: "west edge", position: geo.Position{Longitude: 17.8, Latitude: 42.44}, want: true},
		{name: "east edge", position: geo.Position{Longitude: 21.0, Latitude: 42.44}, want: true},
		{name: "south edge", position: geo.Position{Longitude: 19.24, Latitude: 41.3}, want: true},
		{name: "north edge", position: geo.Position{Longitude: 19.24, Latitude: 44.1}, want: true},
		{name: "west of region", position: geo.Position{Longitude: 17.799999, Latitude: 42.44}, want: false},
		{name: "east of region", position: geo.Position{Longitude: 21.000001, Latitude: 42.44}, want: false},
		{name: "south of region", position: geo.Position{Longitude: 19.24, Latitude: 41.299999}, want: false},
		{name: "north of region", position: geo.Position{Longitude: 19.24, Latitude: 44.100001}, want: false},
		{name: "NaN longitude", position: geo.Position{Longitude: math.NaN(), Latitude: 42.44}, want: false},
		{name: "NaN latitude", position: geo.Position{Longitude: 19.24, Latitude: math.NaN()}, want: false},
		{name: "positive infinite longitude", position: geo.Position{Longitude: math.Inf(1), Latitude: 42.44}, want: false},
		{name: "negative infinite latitude", position: geo.Position{Longitude: 19.24, Latitude: math.Inf(-1)}, want: false},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			if got := Contains(testCase.position); got != testCase.want {
				t.Errorf("Contains(%+v) = %t, want %t", testCase.position, got, testCase.want)
			}
		})
	}
}
