package epodgorica

// vehiclesURL is the fixed public ePodgorica vehicle endpoint, polled by the map at epodgorica.me/javniprevoz/mapa.
const vehiclesURL = "https://adminapi.prevoz.podgorica.me/api/dispatcher/vehicles/public"

// carParksURL is the fixed public ePodgorica car park endpoint.
const carParksURL = "https://api.epodgorica.me/api/public/parking/lots"

// maxUpstreamBytes bounds the upstream body to 512000 bytes.
const maxUpstreamBytes = 512000

// maxCarParkLots bounds the car park list so a broken or hostile answer cannot grow without limit.
const maxCarParkLots = 200
