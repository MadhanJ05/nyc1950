# Fixture_Tile_Set (map tiles)

Raw, unmodified 256 x 256 JPEG tiles from the NYC GeoServer Tile Services (TMS), recorded once by
`app/scripts/record-tiles.ts` for the Component_Tests and the E2E_Suite in Fixture_Mode (nyc-map Req 11).

Layout: `<layer>/<z>/<x>/<y>.jpg` with XYZ `y` counted from the top. Layers: `1951` (photo:1951),
`1924` (photo:1924) and `today` (photo:2024). `manifest.json` lists every tile with its byte size and SHA-256,
and under `missing` the addresses where the service has no imagery (HTTP 404).

Attribution: aerial imagery © City of New York, licensed under the Creative Commons Attribution 4.0
International licence (CC BY 4.0), https://creativecommons.org/licenses/by/4.0/ .
Source: NYC GeoServer Tile Services, https://api.nyc.gov/geoserver/gwc/service/tms/1.0.0/ .
The tiles are unchanged; the app tones them when it serves them.
