"""Place_Name_Table fetcher (nyc-map task 26, 1 Dec 2026; Requirement 64).

`.venv/bin/python pipeline/fetch_place_names.py`, online but free and gentle (about a dozen requests in all, each
cached under `data/cache/place_names/`, so a re-run asks nothing). The owner asked for Google-Maps-like names: "the
main names of places is displayed and as we zoom in every place gets seen", and every name must be a 1950 name. This
writes the committed `data/ref/place_names_1950.json`; `pipeline/build_place_names.py` (offline) turns it into Map_Data.

The names and where each comes from:

- Boroughs, water and the big places of 1950 (tiers 1): written out below by hand, with a Wikipedia source each and a
  hand-placed label point (`point_source: "label point placed by hand"`). 1950 names on purpose: the Borough of
  Richmond (renamed Staten Island in 1975), Welfare Island (Roosevelt Island from 1973), Bedloe's Island (Liberty
  Island from 1956), Idlewild (New York International Airport, opened 1948; JFK from 1963).
- Neighbourhoods of all five boroughs (tier 2): a curated list of names in use in 1950. Each name is checked against the
  text of the 1939 WPA "New York City Guide" (Federal Writers' Project; the Internet Archive scan
  `newyorkcityguide00federich`): `attested_1939` carries the quoted passage when the name is in the Guide. A name the
  Guide lacks stays only with a dated reason in `basis` (for example Parkchester, opened 1940-42). The point is the
  Wikipedia article's coordinate, kept only when it lies inside the named borough (TIGER/Line borough shapes).
- Places (tier 4): Wikidata (CC0), every item with a coordinate inside the city of a few kinds (subway and elevated
  stations, churches, synagogues, theatres, hospitals, museums, libraries, schools, colleges) that opened by 1 April
  1950 (inception or official opening) and did not close or go before it. Today's label must be a 1950 name: a station
  keeps the part of its name before the first dash ("Jay Street-MetroTech" is drawn "Jay Street"); any other place is
  kept only when its name is in the 1939 Guide, or when it opened from 1939 to 1950 (named after the Guide went to
  press, so its name is its first one). Items without a date are dropped.

Names rejected as later coinages (never drawn): see `REJECTED` below; the table lists them with the year they appeared.
"""
import json, math, os, re, sys, time, unicodedata, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
CACHE = os.path.join(REPO, "data", "cache", "place_names")
OUT = os.path.join(REPO, "data", "ref", "place_names_1950.json")
BOROUGHS_FILE = os.path.join(REPO, "data", "ref", "nyc_boroughs.json")
LANDMARK_TABLE = os.path.join(REPO, "data", "ref", "landmarks_1950.json")
UA = "previous-occupants-build/1.0 (hackathon map of 1950; gentle, cached)"
WPA_URL = "https://archive.org/download/newyorkcityguide00federich/newyorkcityguide00federich_djvu.txt"
WPA_SOURCE = {"title": "New York City Guide (Federal Writers' Project, 1939), Internet Archive",
              "url": "https://archive.org/details/newyorkcityguide00federich"}
CENSUS_DAY = "1950-04-01"

WIKI = "https://en.wikipedia.org/wiki/"


def wiki_src(title):
    return {"title": f"{title} - Wikipedia", "url": WIKI + urllib.parse.quote(title.replace(" ", "_"))}


# ---------- tier 1: boroughs, water, big places (hand-placed label points) ----------
BOROUGH_NAMES = [
    # id, name drawn, second line, borough key, label point, Wikipedia title
    ("manhattan", "Manhattan", None, "Manhattan", (-73.9665, 40.7790), "Manhattan"),
    ("brooklyn", "Brooklyn", None, "Brooklyn", (-73.9440, 40.6455), "Brooklyn"),
    ("queens", "Queens", None, "Queens", (-73.8100, 40.7150), "Queens"),
    ("the-bronx", "The Bronx", None, "Bronx", (-73.8650, 40.8480), "The Bronx"),
    ("richmond", "Richmond", "Staten Island", "Staten Island", (-74.1500, 40.5800), "Staten Island"),
]
WATER = [
    # id, name, rank (1 biggest), label point, Wikipedia title
    ("hudson-river", "Hudson River", 1, (-74.0220, 40.7700), "Hudson River"),
    ("east-river", "East River", 1, (-73.9640, 40.7400), "East River"),
    ("upper-bay", "Upper Bay", 1, (-74.0450, 40.6650), "Upper New York Bay"),
    ("lower-bay", "Lower Bay", 1, (-74.0350, 40.5300), "Lower New York Bay"),
    ("jamaica-bay", "Jamaica Bay", 1, (-73.8350, 40.6150), "Jamaica Bay"),
    ("long-island-sound", "Long Island Sound", 1, (-73.7550, 40.8300), "Long Island Sound"),
    ("atlantic-ocean", "Atlantic Ocean", 1, (-73.8800, 40.5380), "Atlantic Ocean"),
    ("harlem-river", "Harlem River", 2, (-73.9320, 40.8250), "Harlem River"),
    ("the-narrows", "The Narrows", 2, (-74.0400, 40.6080), "The Narrows"),
    ("kill-van-kull", "Kill Van Kull", 2, (-74.1100, 40.6440), "Kill Van Kull"),
    ("arthur-kill", "Arthur Kill", 2, (-74.2150, 40.5700), "Arthur Kill"),
    ("flushing-bay", "Flushing Bay", 2, (-73.8550, 40.7700), "Flushing Bay"),
    ("newtown-creek", "Newtown Creek", 3, (-73.9330, 40.7330), "Newtown Creek"),
    ("gowanus-canal", "Gowanus Canal", 3, (-73.9930, 40.6780), "Gowanus Canal"),
    ("spuyten-duyvil-creek", "Spuyten Duyvil Creek", 3, (-73.9230, 40.8770), "Spuyten Duyvil Creek"),
    ("bronx-river", "Bronx River", 3, (-73.8750, 40.8250), "Bronx River"),
    ("eastchester-bay", "Eastchester Bay", 2, (-73.8100, 40.8400), "Eastchester Bay"),
    ("little-neck-bay", "Little Neck Bay", 2, (-73.7600, 40.7850), "Little Neck Bay"),
    ("gravesend-bay", "Gravesend Bay", 2, (-74.0050, 40.5920), "Gravesend Bay"),
    ("raritan-bay", "Raritan Bay", 2, (-74.1800, 40.4950), "Raritan Bay"),
    ("rockaway-inlet", "Rockaway Inlet", 3, (-73.9200, 40.5700), "Rockaway Inlet"),
]
BIG_PLACES = [
    # id, name (1950), kind, rank (1 shows first), label point, Wikipedia title, note
    ("central-park", "Central Park", "park", 1, (-73.9655, 40.7820), "Central Park", None),
    ("prospect-park", "Prospect Park", "park", 1, (-73.9690, 40.6602), "Prospect Park (Brooklyn)", None),
    ("idlewild", "Idlewild Airport", "airport", 1, (-73.7800, 40.6420), "John F. Kennedy International Airport",
     "Opened 1948 as New York International Airport, called Idlewild; renamed for Kennedy in 1963."),
    ("laguardia-field", "LaGuardia Field", "airport", 1, (-73.8726, 40.7769), "LaGuardia Airport", None),
    ("floyd-bennett-field", "Floyd Bennett Field", "airport", 2, (-73.8900, 40.5910), "Floyd Bennett Field",
     "A naval air station in 1950."),
    ("coney-island", "Coney Island", "place", 1, (-73.9800, 40.5745), "Coney Island", None),
    ("ebbets-field", "Ebbets Field", "stadium", 2, (-73.9573, 40.6650), "Ebbets Field",
     "Home of the Brooklyn Dodgers; demolished 1960."),
    ("polo-grounds", "Polo Grounds", "stadium", 2, (-73.9375, 40.8306), "Polo Grounds",
     "Home of the New York Giants; demolished 1964."),
    ("yankee-stadium", "Yankee Stadium", "stadium", 2, (-73.9276, 40.8270), "Yankee Stadium (1923)", None),
    ("flushing-meadow-park", "Flushing Meadow Park", "park", 1, (-73.8450, 40.7400), "Flushing Meadows-Corona Park",
     "Site of the 1939-40 World's Fair; the United Nations General Assembly met here 1946-50."),
    ("van-cortlandt-park", "Van Cortlandt Park", "park", 1, (-73.8850, 40.8970), "Van Cortlandt Park", None),
    ("pelham-bay-park", "Pelham Bay Park", "park", 1, (-73.8050, 40.8650), "Pelham Bay Park", None),
    ("bronx-park", "Bronx Park", "park", 2, (-73.8770, 40.8560), "Bronx Park", "The Zoological and Botanical Gardens."),
    ("forest-park", "Forest Park", "park", 2, (-73.8500, 40.7020), "Forest Park (Queens)", None),
    ("navy-yard", "New York Naval Shipyard", "place", 2, (-73.9710, 40.7010), "Brooklyn Navy Yard",
     "The Brooklyn Navy Yard."),
    ("welfare-island", "Welfare Island", "island", 2, (-73.9500, 40.7620), "Roosevelt Island",
     "Roosevelt Island from 1973."),
    ("randalls-island", "Randall's Island", "island", 2, (-73.9210, 40.7930), "Randalls and Wards Islands", None),
    ("wards-island", "Wards Island", "island", 3, (-73.9290, 40.7840), "Randalls and Wards Islands", None),
    ("rikers-island", "Rikers Island", "island", 2, (-73.8860, 40.7930), "Rikers Island", None),
    ("governors-island", "Governors Island", "island", 2, (-74.0170, 40.6890), "Governors Island", None),
    ("ellis-island", "Ellis Island", "island", 2, (-74.0396, 40.6995), "Ellis Island", None),
    ("bedloes-island", "Bedloe's Island", "island", 2, (-74.0445, 40.6892), "Liberty Island",
     "Liberty Island from 1956."),
    ("city-island", "City Island", "island", 2, (-73.7870, 40.8470), "City Island, Bronx", None),
    ("north-brother-island", "North Brother Island", "island", 3, (-73.8980, 40.8000), "North Brother Island (New York City)", None),
    ("hart-island", "Hart Island", "island", 3, (-73.7700, 40.8530), "Hart Island", None),
    ("fort-wadsworth", "Fort Wadsworth", "fort", 3, (-74.0580, 40.6030), "Fort Wadsworth", None),
    ("fort-hamilton", "Fort Hamilton", "fort", 3, (-74.0320, 40.6090), "Fort Hamilton", None),
    ("fort-totten", "Fort Totten", "fort", 3, (-73.7770, 40.7920), "Fort Totten, Queens", None),
    ("fort-schuyler", "Fort Schuyler", "fort", 3, (-73.7930, 40.8070), "Fort Schuyler", None),
    ("great-kills-park", "Great Kills Park", "park", 3, (-74.1240, 40.5440), "Great Kills Park", None),
    ("clove-lakes-park", "Clove Lakes Park", "park", 3, (-74.1130, 40.6190), "Clove Lakes Park", None),
    ("marine-park", "Marine Park", "park", 3, (-73.9200, 40.6000), "Marine Park, Brooklyn", None),
    ("alley-pond-park", "Alley Pond Park", "park", 3, (-73.7450, 40.7480), "Alley Pond Park", None),
    ("riverside-park", "Riverside Park", "park", 3, (-73.9800, 40.8000), "Riverside Park (Manhattan)", None),
    ("fort-tryon-park", "Fort Tryon Park", "park", 3, (-73.9320, 40.8620), "Fort Tryon Park", None),
    ("inwood-hill-park", "Inwood Hill Park", "park", 3, (-73.9260, 40.8720), "Inwood Hill Park", None),
    ("crotona-park", "Crotona Park", "park", 3, (-73.8950, 40.8390), "Crotona Park", None),
]

# ---------- tier 2: neighbourhoods in use in 1950 ----------
# (name drawn, borough, Wikipedia title, other spellings to look for in the 1939 Guide, basis when the Guide lacks it)
N = {
    "Manhattan": [
        ("Stuyvesant Town", "Stuyvesant Town-Peter Cooper Village", (), "Opened 1947 (Metropolitan Life housing)."),
        ("Peter Cooper Village", "Stuyvesant Town-Peter Cooper Village", (), "Opened 1947 (Metropolitan Life housing)."),
        ("Fort George", "Fort George, Manhattan", (), None),
        ("Hamilton Heights", "Hamilton Heights, Manhattan", (), None),
        ("Manhattan Valley", "Manhattan Valley", (), None),
        ("Lenox Hill", "Lenox Hill, Manhattan", (), None),
        ("Carnegie Hill", "Carnegie Hill", (), None),
        ("Beekman Place", "Beekman Place", (), None),
        ("Lincoln Square", "Lincoln Square, Manhattan", (), None),
        ("Columbus Circle", "Columbus Circle", (), None),
        ("Herald Square", "Herald Square", (), None),
        ("Madison Square", "Madison Square", (), None),
        ("Washington Square", "Washington Square Park", (), None),
        ("Stuyvesant Square", "Stuyvesant Square", (), None),
        ("Tompkins Square", "Tompkins Square Park", (), None),
        ("Cooper Square", "Cooper Square", (), None),
        ("Wall Street", "Wall Street", (), None),
        ("The Battery", "The Battery (Manhattan)", ("Battery Park",), None),
        ("Rockefeller Center", "Rockefeller Center", (), None),
        ("Knickerbocker Village", "Knickerbocker Village", (), None),
        ("Civic Center", "Civic Center, Manhattan", (), None),
        ("Bloomingdale", "Bloomingdale District", (), None),
        ("Tenderloin", "Tenderloin, Manhattan", (), None),
        ("Rose Hill", "Rose Hill, Manhattan", (), None),
        ("Fort Washington", "Fort Washington (Manhattan)", (), None),
        ("Riverside Drive", "Riverside Drive", (), None),
    ],
    "Brooklyn": [
        ("Brooklyn Heights", "Brooklyn Heights", (), None), ("Downtown Brooklyn", "Downtown Brooklyn", ("downtown Brooklyn",), None),
        ("Fort Greene", "Fort Greene, Brooklyn", (), None), ("Clinton Hill", "Clinton Hill, Brooklyn", (), None),
        ("Wallabout", "Wallabout, Brooklyn", (), None), ("Vinegar Hill", "Vinegar Hill, Brooklyn", (), None),
        ("Williamsburg", "Williamsburg, Brooklyn", (), None), ("Greenpoint", "Greenpoint, Brooklyn", (), None),
        ("Bushwick", "Bushwick, Brooklyn", (), None),
        ("Bedford-Stuyvesant", "Bedford-Stuyvesant, Brooklyn", ("Bedford Stuyvesant",), "The combined name was in use from the 1930s (Wikipedia)."),
        ("Stuyvesant Heights", "Stuyvesant Heights, Brooklyn", (), None),
        ("Crown Heights", "Crown Heights, Brooklyn", (), None), ("Brownsville", "Brownsville, Brooklyn", (), None),
        ("East New York", "East New York, Brooklyn", (), None), ("Cypress Hills", "Cypress Hills, Brooklyn", (), None),
        ("Ocean Hill", "Ocean Hill, Brooklyn", (), None), ("Red Hook", "Red Hook, Brooklyn", (), None),
        ("Gowanus", "Gowanus, Brooklyn", (), None), ("South Brooklyn", "South Brooklyn", (), None),
        ("Park Slope", "Park Slope", (), None), ("Windsor Terrace", "Windsor Terrace, Brooklyn", (), None),
        ("Kensington", "Kensington, Brooklyn", (), None), ("Flatbush", "Flatbush, Brooklyn", (), None),
        ("East Flatbush", "East Flatbush, Brooklyn", (), None), ("Prospect Heights", "Prospect Heights, Brooklyn", (), None),
        ("Midwood", "Midwood, Brooklyn", (), None), ("Borough Park", "Borough Park, Brooklyn", (), None),
        ("Bensonhurst", "Bensonhurst, Brooklyn", (), None), ("Bath Beach", "Bath Beach, Brooklyn", (), None),
        ("Bay Ridge", "Bay Ridge, Brooklyn", (), None), ("Dyker Heights", "Dyker Heights, Brooklyn", (), None),
        ("Gravesend", "Gravesend, Brooklyn", (), None), ("Sheepshead Bay", "Sheepshead Bay, Brooklyn", (), None),
        ("Manhattan Beach", "Manhattan Beach, Brooklyn", (), None), ("Brighton Beach", "Brighton Beach", (), None),
        ("Sea Gate", "Sea Gate, Brooklyn", (), None), ("Gerritsen Beach", "Gerritsen Beach, Brooklyn", (), None),
        ("Mill Basin", "Mill Basin, Brooklyn", (), None), ("Bergen Beach", "Bergen Beach, Brooklyn", (), None),
        ("Flatlands", "Flatlands, Brooklyn", (), None), ("Canarsie", "Canarsie, Brooklyn", (), None),
        ("Ditmas Park", "Ditmas Park, Brooklyn", (), None), ("Homecrest", "Homecrest, Brooklyn", (), None),
        ("Bay Ridge", "Bay Ridge, Brooklyn", (), None),
    ],
    "Queens": [
        ("Long Island City", "Long Island City, Queens", (), None), ("Hunters Point", "Hunters Point, Queens", (), None),
        ("Ravenswood", "Ravenswood, Queens", (), None), ("Astoria", "Astoria, Queens", (), None),
        ("Steinway", "Steinway, Queens", (), None), ("Sunnyside", "Sunnyside, Queens", (), None),
        ("Woodside", "Woodside, Queens", (), None), ("Maspeth", "Maspeth, Queens", (), None),
        ("Middle Village", "Middle Village, Queens", (), None), ("Ridgewood", "Ridgewood, Queens", (), None),
        ("Glendale", "Glendale, Queens", (), None), ("Jackson Heights", "Jackson Heights, Queens", (), None),
        ("Elmhurst", "Elmhurst, Queens", (), None), ("Corona", "Corona, Queens", (), None),
        ("East Elmhurst", "East Elmhurst, Queens", (), None), ("Flushing", "Flushing, Queens", (), None),
        ("Murray Hill", "Murray Hill, Queens", (), None), ("Auburndale", "Auburndale, Queens", (), None),
        ("Bayside", "Bayside, Queens", (), None), ("Douglaston", "Douglaston, Queens", (), None),
        ("Little Neck", "Little Neck, Queens", (), None), ("Whitestone", "Whitestone, Queens", (), None),
        ("Beechhurst", "Beechhurst, Queens", (), None), ("Malba", "Malba, Queens", (), None),
        ("College Point", "College Point, Queens", (), None), ("Fresh Meadows", "Fresh Meadows, Queens", (), None),
        ("Hillcrest", "Hillcrest, Queens", (), None), ("Jamaica Estates", "Jamaica Estates, Queens", (), None),
        ("Jamaica", "Jamaica, Queens", (), None), ("Briarwood", "Briarwood, Queens", (), None),
        ("Kew Gardens", "Kew Gardens, Queens", (), None), ("Forest Hills", "Forest Hills, Queens", (), None),
        ("Rego Park", "Rego Park, Queens", (), None), ("Richmond Hill", "Richmond Hill, Queens", (), None),
        ("Woodhaven", "Woodhaven, Queens", (), None), ("Ozone Park", "Ozone Park, Queens", (), None),
        ("South Ozone Park", "South Ozone Park, Queens", (), None), ("Howard Beach", "Howard Beach, Queens", (), None),
        ("Hollis", "Hollis, Queens", (), None), ("St. Albans", "St. Albans, Queens", ("St.  Albans", "Saint Albans"), None),
        ("Queens Village", "Queens Village, Queens", (), None), ("Bellerose", "Bellerose, Queens", (), None),
        ("Floral Park", "Floral Park, New York", (), None), ("Glen Oaks", "Glen Oaks, Queens", (), "Glen Oaks Village opened 1947-49."),
        ("Cambria Heights", "Cambria Heights, Queens", (), None), ("Laurelton", "Laurelton, Queens", (), None),
        ("Rosedale", "Rosedale, Queens", (), None), ("Springfield Gardens", "Springfield Gardens, Queens", (), None),
        ("South Jamaica", "South Jamaica, Queens", (), None), ("Far Rockaway", "Far Rockaway, Queens", (), None),
        ("Arverne", "Arverne, Queens", (), None), ("Edgemere", "Edgemere, Queens", (), None),
        ("Hammels", "Hammels, Queens", (), None), ("Rockaway Beach", "Rockaway Beach, Queens", (), None),
        ("Rockaway Park", "Rockaway Park, Queens", (), None), ("Belle Harbor", "Belle Harbor, Queens", (), None),
        ("Neponsit", "Neponsit, Queens", (), None), ("Breezy Point", "Breezy Point, Queens", (), None),
        ("Broad Channel", "Broad Channel, Queens", (), None), ("Oakland Gardens", "Oakland Gardens, Queens", (), None),
        ("Dutch Kills", "Dutch Kills, Queens", (), None), ("Woodside", "Woodside, Queens", (), None),
    ],
    "Bronx": [
        ("Mott Haven", "Mott Haven, Bronx", (), None), ("Port Morris", "Port Morris, Bronx", (), None),
        ("Melrose", "Melrose, Bronx", (), None), ("Morrisania", "Morrisania, Bronx", (), None),
        ("Hunts Point", "Hunts Point, Bronx", (), None), ("Longwood", "Longwood, Bronx", (), None),
        ("Highbridge", "Highbridge, Bronx", (), None), ("Morris Heights", "Morris Heights, Bronx", (), None),
        ("University Heights", "University Heights, Bronx", (), None), ("Fordham", "Fordham, Bronx", (), None),
        ("Belmont", "Belmont, Bronx", (), None), ("Tremont", "Tremont, Bronx", (), None),
        ("East Tremont", "East Tremont, Bronx", (), None), ("West Farms", "West Farms, Bronx", (), None),
        ("Claremont", "Claremont, Bronx", (), None), ("Mount Eden", "Mount Eden, Bronx", (), None),
        ("Mount Hope", "Mount Hope, Bronx", (), None), ("Bedford Park", "Bedford Park, Bronx", (), None),
        ("Norwood", "Norwood, Bronx", (), None), ("Kingsbridge", "Kingsbridge, Bronx", (), None),
        ("Kingsbridge Heights", "Kingsbridge Heights, Bronx", (), None), ("Riverdale", "Riverdale, Bronx", (), None),
        ("Spuyten Duyvil", "Spuyten Duyvil, Bronx", (), None), ("Fieldston", "Fieldston, Bronx", (), None),
        ("Woodlawn", "Woodlawn, Bronx", (), None), ("Wakefield", "Wakefield, Bronx", (), None),
        ("Williamsbridge", "Williamsbridge, Bronx", (), None), ("Olinville", "Olinville, Bronx", (), None),
        ("Baychester", "Baychester, Bronx", (), None), ("Edenwald", "Edenwald, Bronx", (), None),
        ("Eastchester", "Eastchester, Bronx", (), None), ("Pelham Bay", "Pelham Bay, Bronx", (), None),
        ("Country Club", "Country Club, Bronx", (), None),
        ("Throgs Neck", "Throggs Neck, Bronx", ("Throggs Neck",), None),
        ("Schuylerville", "Schuylerville, Bronx", (), None), ("Westchester Square", "Westchester Square, Bronx", (), None),
        ("Unionport", "Unionport, Bronx", (), None), ("Castle Hill", "Castle Hill, Bronx", (), None),
        ("Clason Point", "Clason Point, Bronx", (), None), ("Soundview", "Soundview, Bronx", (), None),
        ("Parkchester", "Parkchester, Bronx", (), "Metropolitan Life's housing, opened 1940-42."),
        ("Van Nest", "Van Nest, Bronx", (), None), ("Morris Park", "Morris Park, Bronx", (), None),
        ("Pelham Parkway", "Pelham Parkway, Bronx", (), None), ("Allerton", "Allerton, Bronx", (), None),
        ("Bronxdale", "Bronxdale, Bronx", (), None), ("Harding Park", "Harding Park, Bronx", (), None),
        ("Concourse", "Concourse, Bronx", ("Grand Concourse",), None),
    ],
    "Staten Island": [
        ("St. George", "St. George, Staten Island", ("St.  George", "Saint George"), None),
        ("New Brighton", "New Brighton, Staten Island", (), None), ("Tompkinsville", "Tompkinsville, Staten Island", (), None),
        ("Stapleton", "Stapleton, Staten Island", (), None), ("Clifton", "Clifton, Staten Island", (), None),
        ("Rosebank", "Rosebank, Staten Island", (), None), ("Arrochar", "Arrochar, Staten Island", (), None),
        ("South Beach", "South Beach, Staten Island", (), None), ("Grasmere", "Grasmere, Staten Island", (), None),
        ("Concord", "Concord, Staten Island", (), None), ("Dongan Hills", "Dongan Hills, Staten Island", (), None),
        ("Grant City", "Grant City, Staten Island", (), None), ("Midland Beach", "Midland Beach, Staten Island", (), None),
        ("New Dorp", "New Dorp, Staten Island", (), None), ("Oakwood", "Oakwood, Staten Island", (), None),
        ("Bay Terrace", "Bay Terrace, Staten Island", (), None), ("Great Kills", "Great Kills, Staten Island", (), None),
        ("Eltingville", "Eltingville, Staten Island", (), None), ("Annadale", "Annadale, Staten Island", (), None),
        ("Huguenot", "Huguenot, Staten Island", (), None), ("Prince's Bay", "Prince's Bay, Staten Island", ("Princes Bay",), None),
        ("Pleasant Plains", "Pleasant Plains, Staten Island", (), None), ("Richmond Valley", "Richmond Valley, Staten Island", (), None),
        ("Tottenville", "Tottenville, Staten Island", (), None), ("Charleston", "Charleston, Staten Island", (), None),
        ("Rossville", "Rossville, Staten Island", (), None), ("Woodrow", "Woodrow, Staten Island", (), None),
        ("Travis", "Travis, Staten Island", (), None), ("Bloomfield", "Bloomfield, Staten Island", (), None),
        ("Bulls Head", "Bulls Head, Staten Island", ("Bull's Head",), None),
        ("New Springville", "New Springville, Staten Island", (), None),
        ("Richmond", "Historic Richmond Town", ("Richmondtown", "Richmond Town"), None),
        ("Todt Hill", "Todt Hill", (), None), ("Emerson Hill", "Emerson Hill, Staten Island", (), None),
        ("Grymes Hill", "Grymes Hill, Staten Island", (), None), ("Silver Lake", "Silver Lake, Staten Island", (), None),
        ("Castleton Corners", "Castleton Corners, Staten Island", (), None), ("Westerleigh", "Westerleigh, Staten Island", (), None),
        ("West New Brighton", "West New Brighton, Staten Island", (), None), ("Port Richmond", "Port Richmond, Staten Island", (), None),
        ("Elm Park", "Elm Park, Staten Island", (), None), ("Mariners Harbor", "Mariners' Harbor, Staten Island", ("Mariner's Harbor", "Mariners' Harbor"), None),
        ("Graniteville", "Graniteville, Staten Island", (), None), ("Willowbrook", "Willowbrook, Staten Island", (), None),
        ("Randall Manor", "Randall Manor, Staten Island", (), None), ("Egbertville", "Egbertville, Staten Island", (), None),
        ("Livingston", "Livingston, Staten Island", (), None), ("Shore Acres", "Shore Acres, Staten Island", (), None),
    ],
}
# Not in the 1939 Guide, but old place names (a village, an estate or a 19th- or early 20th-century development, per the
# Wikipedia article's history), so in use in 1950. Names whose 1950 use is doubtful are left out (Carnegie Hill, Lenox
# Hill, Manhattan Valley, Oakland Gardens, Soundview, Bay Terrace, Randall Manor).
OLDER_NAMES = {
    "Clinton Hill", "Vinegar Hill", "Ocean Hill", "Windsor Terrace", "Kensington", "Prospect Heights", "Dyker Heights",
    "Gerritsen Beach", "Mill Basin", "Ditmas Park", "Homecrest", "Middle Village", "East Elmhurst", "Auburndale",
    "Fresh Meadows", "Jamaica Estates", "Briarwood", "Rego Park", "Bellerose", "Cambria Heights", "Springfield Gardens",
    "South Jamaica", "Breezy Point", "Port Morris", "Hunts Point", "Longwood", "Highbridge", "Morris Heights", "Mount Hope",
    "Norwood", "Kingsbridge Heights", "Country Club", "Throgs Neck", "Schuylerville", "Castle Hill", "Van Nest", "Bronxdale",
    "Harding Park", "Arrochar", "Grasmere", "Concord", "Grant City", "Eltingville", "Annadale", "Prince's Bay",
    "Richmond Valley", "Charleston", "Rossville", "Woodrow", "Bloomfield", "Bulls Head", "Emerson Hill", "Castleton Corners",
    "Westerleigh", "Elm Park", "Graniteville", "Shore Acres", "Cypress Hills", "Hunters Point", "Ravenswood", "Mount Eden",
    "Mariners Harbor",
}
OLDER_BASIS = "An older place name (the Wikipedia article's history); not named in the 1939 Guide."
# Articles without a coordinate: a label point placed by hand.
HAND_POINTS = {"Wall Street": (-74.0090, 40.7062), "Cypress Hills": (-73.8790, 40.6830), "Hunters Point": (-73.9520, 40.7440),
               "Ravenswood": (-73.9410, 40.7590), "Mount Eden": (-73.9140, 40.8430), "Mariners Harbor": (-74.1590, 40.6360)}

# Names in use today that did not exist in April 1950: never drawn (the table records them, with when they appeared).
REJECTED = [
    ("SoHo", "1960s (South of Houston; in 1950 Hell's Hundred Acres)"), ("Tribeca", "1970s"), ("NoHo", "1970s"),
    ("Nolita", "1990s"), ("East Village", "1960s (in 1950 the Lower East Side)"), ("Alphabet City", "1980s"),
    ("Clinton", "1959 (in 1950 Hell's Kitchen)"), ("Hudson Yards", "2000s"), ("Battery Park City", "1970s landfill"),
    ("Meatpacking District", "1980s (in 1950 Gansevoort Market)"), ("Flatiron District", "1980s"), ("NoMad", "2000s"),
    ("Hudson Heights", "1990s"), ("Two Bridges", "1950s urban renewal name"), ("Roosevelt Island", "1973 (Welfare Island)"),
    ("Liberty Island", "1956 (Bedloe's Island)"), ("DUMBO", "1978"), ("Boerum Hill", "1964"), ("Carroll Gardens", "1960s"),
    ("Cobble Hill", "revived 1950s-60s"), ("Prospect Lefferts Gardens", "1968"), ("Sunset Park", "1960s as a neighbourhood"),
    ("Starrett City", "1974"), ("Co-op City", "1968-73"), ("LeFrak City", "1960s"), ("Arden Heights", "1970s"),
    ("Heartland Village", "1970s"), ("JFK Airport", "1963 (Idlewild)"), ("Staten Island (borough)", "1975 (Borough of Richmond)"),
]

# ---------- tier 4: Wikidata kinds ----------
KINDS = {
    # kind: Wikidata class ids (P31/P279*)
    "station": ["Q928830"],                 # metro station (subway and elevated)
    "rail": ["Q55488"],                     # railway station (Long Island Rail Road, Staten Island Rapid Transit)
    "church": ["Q16970", "Q2977"],          # church building, cathedral
    "synagogue": ["Q34627"],
    "theatre": ["Q24354", "Q41253"],        # theatre, movie theater
    "hospital": ["Q16917"],
    "museum": ["Q33506"],
    "library": ["Q7075"],
    "school": ["Q3914", "Q3918", "Q875538"],  # school, university, public university
}


# ---------- network, cached ----------
def cached(name, url, data=None, headers=None):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if os.path.exists(path):
        return open(path, "rb").read()
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=120) as r:
        body = r.read()
    open(path, "wb").write(body)
    time.sleep(1.0)
    return body


def wpa_text():
    raw = cached("wpa1939_djvu.txt", WPA_URL).decode("utf-8", "replace")
    t = re.sub(r"-\s*\n\s*", "", raw)         # words broken over lines
    t = t.replace("’", "'").replace("‘", "'")
    return re.sub(r"\s+", " ", t)


CAP_BEFORE = re.compile(r"(?:^|\s)(?:[A-Z][a-z]+|St\.|Mt\.)\s$")
CAP_AFTER = re.compile(r"^\s(?:[A-Z][a-z]+|of\s[A-Z])")


def attest(text, names, whole=False):
    """The first passage of the 1939 Guide naming one of `names`. With `whole`, the name must stand alone: no
    capitalised word right before or after it (so "New York Historical" inside "New York Historical Society" fails)."""
    for n in names:
        n2 = re.sub(r"\s+", " ", n)
        for m in re.finditer(r"(?<![A-Za-z])" + re.escape(n2) + r"(?![a-z])", text):
            if whole and (CAP_BEFORE.search(text[max(0, m.start() - 14):m.start()]) or CAP_AFTER.match(text[m.end():m.end() + 14])):
                continue
            a, b = max(0, m.start() - 70), min(len(text), m.end() + 70)
            return {"found": n2, "passage": text[a:b].strip()}
    return None


def wiki_coords(titles):
    out = {}
    titles = sorted(set(titles))
    for i in range(0, len(titles), 50):
        chunk = titles[i:i + 50]
        q = urllib.parse.urlencode({"action": "query", "prop": "coordinates", "redirects": 1, "format": "json",
                                    "titles": "|".join(chunk), "colimit": "max"})
        body = cached(f"wiki_coords_{i // 50:02d}_{len(chunk)}.json", "https://en.wikipedia.org/w/api.php?" + q)
        d = json.loads(body)["query"]
        back = {}
        for r in d.get("normalized", []) + d.get("redirects", []):
            back[r["to"]] = back.get(r["from"], r["from"])
        for p in d.get("pages", {}).values():
            c = (p.get("coordinates") or [None])[0]
            orig = back.get(p["title"], p["title"])
            # Follow normalised -> redirected chains back to the asked title.
            for t in chunk:
                if t == orig or t.replace("_", " ") == orig:
                    orig = t
            if c:
                out[orig] = (round(c["lon"], 5), round(c["lat"], 5), p["title"])
                out[p["title"]] = out[orig]
    return out


def sparql(name, query):
    body = cached(name, "https://query.wikidata.org/sparql", data=urllib.parse.urlencode({"query": query}).encode(),
                  headers={"Accept": "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded"})
    return json.loads(body)["results"]["bindings"]


# ---------- geometry ----------
def load_boroughs():
    b = json.load(open(BOROUGHS_FILE))["boroughs"]
    return {x["name"]: x["rings"] for x in b}


def in_rings(lon, lat, rings):
    inside = False
    for ring in rings:
        n = len(ring)
        j = n - 1
        for i in range(n):
            xi, yi = ring[i]
            xj, yj = ring[j]
            if (yi > lat) != (yj > lat) and lon < (xj - xi) * (lat - yi) / (yj - yi) + xi:
                inside = not inside
            j = i
    return inside


def borough_of(lon, lat, boroughs):
    for name, rings in boroughs.items():
        if in_rings(lon, lat, rings):
            return name
    return None


def slug(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


# ---------- tier 4 ----------
STREETISH = re.compile(r"\b(Street|Streets|Avenue|Road|Place|Parkway|Boulevard|Square|Plaza|Lane|Drive|Terrace|Concourse|Highway|Bridge|Junction|Park|Beach|Hall|Heights)\b")


def ground_m(a, b):
    dx = (a[0] - b[0]) * 111320 * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.hypot(dx, (a[1] - b[1]) * 111320)


def places(text, boroughs, landmark_names):
    values = " ".join(f"(wd:{q} \"{k}\")" for k, qs in KINDS.items() for q in qs)
    query = f"""
SELECT ?item ?itemLabel ?kind ?coord ?open ?close WHERE {{
  VALUES (?cls ?kind) {{ {values} }}
  SERVICE wikibase:box {{
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerWest "Point(-74.2600 40.9180)"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerEast "Point(-73.7000 40.4950)"^^geo:wktLiteral .
  }}
  ?item wdt:P31 ?cls .
  OPTIONAL {{ ?item wdt:P1619 ?o1 . }}
  OPTIONAL {{ ?item wdt:P571 ?o2 . }}
  BIND(COALESCE(?o1, ?o2) AS ?open)
  OPTIONAL {{ ?item wdt:P3999 ?c1 . }}
  OPTIONAL {{ ?item wdt:P576 ?c2 . }}
  BIND(COALESCE(?c1, ?c2) AS ?close)
  FILTER(BOUND(?open))
  SERVICE wikibase:label {{ bd:serviceParam wikibase:language "en". }}
}}"""
    rows = sparql("wikidata_places_v1.json", query)
    best = {}
    for r in rows:
        qid = r["item"]["value"].rsplit("/", 1)[1]
        label = r["itemLabel"]["value"]
        if re.fullmatch(r"Q\d+", label):
            continue
        m = re.match(r"Point\(([-\d.]+) ([-\d.]+)\)", r["coord"]["value"])
        lon, lat = float(m.group(1)), float(m.group(2))
        opened = r["open"]["value"][:10]
        closed = r.get("close", {}).get("value", "")[:10] or None
        k = r["kind"]["value"]
        prev = best.get(qid)
        # One row per item: the earliest opening date and the latest closing date seen.
        if prev:
            opened = min(opened, prev["opened"])
            closed = max([c for c in (closed, prev["closed"]) if c], default=None)
            k = prev["kind"]
        best[qid] = {"qid": qid, "label": label, "kind": k, "lon": round(lon, 5), "lat": round(lat, 5), "opened": opened, "closed": closed}
    kept, dropped = [], {"after_1950": 0, "closed_before": 0, "outside_city": 0, "name_not_1950": 0, "landmark": 0, "bad_date": 0}
    for p in sorted(best.values(), key=lambda p: p["qid"]):
        if not re.match(r"^-?\d{4}-\d\d-\d\d$", p["opened"]) or p["opened"].startswith("-"):
            dropped["bad_date"] += 1
            continue
        if p["opened"] > CENSUS_DAY:
            dropped["after_1950"] += 1
            continue
        if p["closed"] and p["closed"] < CENSUS_DAY:
            dropped["closed_before"] += 1
            continue
        b = borough_of(p["lon"], p["lat"], boroughs)
        if not b:
            dropped["outside_city"] += 1
            continue
        name = p["label"]
        basis = None
        if p["kind"] == "station":
            base = re.sub(r"\s*\(.*?\)\s*", " ", re.sub(r"\s+(station|stop)\b.*$", "", name, flags=re.I)).strip()
            parts = [x.strip() for x in re.split(r"\s*[‐-―/-]\s*", base) if x.strip()]
            # Today's suffixes are often later ("Jay Street-MetroTech"): keep the first part when it is a street or a
            # place of two words or more, else the first two ("Smith-Ninth Streets").
            first = parts[0] if parts else ""
            if STREETISH.search(first) or len(first.split()) >= 2 or len(parts) == 1:
                name = first
            else:
                name = "-".join(parts[:2])
            basis = "station opened by 1950; the first part of today's name"
        else:
            # Any other place, a railway station included: its name must stand alone in the 1939 Guide.
            ev = attest(text, [name], whole=True)
            if not ev:
                dropped["name_not_1950"] += 1
                continue
            basis = "name in the 1939 Guide"
            p["attested_1939"] = ev
        if not name or len(name) > 48:
            dropped["name_not_1950"] += 1
            continue
        if name.lower() in landmark_names:
            dropped["landmark"] += 1
            continue
        kept.append({"id": "wd-" + p["qid"].lower(), "name": name, "kind": p["kind"], "borough": b,
                     "point": [p["lon"], p["lat"]], "opened": p["opened"], "closed": p["closed"], "basis": basis,
                     **({"attested_1939": p["attested_1939"]} if "attested_1939" in p else {}),
                     "sources": [{"title": f"Wikidata {p['qid']}", "url": f"https://www.wikidata.org/wiki/{p['qid']}"}]})
    # One label per station name within 250 m (a complex of several lines, or one station listed twice).
    out = []
    for p in kept:
        if p["kind"] == "station" and any(q["kind"] == "station" and q["name"] == p["name"]
                                          and ground_m(p["point"], q["point"]) < 250 for q in out):
            dropped["same_station"] = dropped.get("same_station", 0) + 1
            continue
        out.append(p)
    return out, dropped, len(rows)


def main():
    text = wpa_text()
    boroughs = load_boroughs()
    lm = json.load(open(LANDMARK_TABLE))
    landmark_names = {e["name"].lower() for e in lm.get("landmarks", [])}
    existing_nb = {n["name_1950"].lower() for n in lm.get("neighborhoods", [])}
    titles = [t for b in N.values() for (_, t, _, _) in b]
    coords = wiki_coords(titles)
    report = {"neighbourhoods_without_point": [], "neighbourhoods_wrong_borough": [], "neighbourhoods_not_attested": [],
              "duplicates_of_landmark_table": []}
    neighbourhoods, seen = [], set()
    for borough, items in N.items():
        for name, title, alts, basis in items:
            key = (borough, name)
            if key in seen:
                continue
            seen.add(key)
            if borough == "Manhattan" and name.lower() in existing_nb:
                report["duplicates_of_landmark_table"].append(name)
                continue
            c = coords.get(title)
            hand = name in HAND_POINTS
            if not c and not hand:
                report["neighbourhoods_without_point"].append(f"{name} ({title})")
                continue
            lon, lat, page = (HAND_POINTS[name] + (title,)) if hand else c
            b = borough_of(lon, lat, boroughs)
            if b != borough:
                report["neighbourhoods_wrong_borough"].append(f"{name}: article point in {b}")
                continue
            ev = attest(text, (name,) + tuple(alts))
            if not ev and not basis and name in OLDER_NAMES:
                basis = OLDER_BASIS
            if not ev and not basis:
                report["neighbourhoods_not_attested"].append(name)
                continue
            neighbourhoods.append({"id": f"nb-{slug(borough)}-{slug(name)}", "name": name, "borough": borough,
                                   "point": [lon, lat], "point_source": "label point placed by hand" if hand else f"Wikipedia article coordinate ({page})",
                                   "attested_1939": ev, "basis": basis if not ev else "name in the 1939 Guide",
                                   "sources": [wiki_src(page)] + ([WPA_SOURCE] if ev else [])})
    big = []
    for pid, name, kind, rank, pt, title, note in BIG_PLACES:
        big.append({"id": pid, "name": name, "kind": kind, "rank": rank, "point": list(pt), "borough": borough_of(*pt, boroughs),
                    "point_source": "label point placed by hand", "note": note,
                    "attested_1939": attest(text, [name]), "sources": [wiki_src(title)]})
    water = [{"id": wid, "name": name, "rank": rank, "point": list(pt), "point_source": "label point placed by hand",
              "sources": [wiki_src(title)]} for wid, name, rank, pt, title in WATER]
    bor = [{"id": bid, "name": name, "second": second, "borough": key, "point": list(pt),
            "point_source": "label point placed by hand", "sources": [wiki_src(title)]} for bid, name, second, key, pt, title in BOROUGH_NAMES]
    pl, dropped, rows = places(text, boroughs, landmark_names)
    table = {
        "version": 1, "compiled": "2026-12-01",
        "sources": {"wpa_1939": WPA_SOURCE, "wikipedia": "Wikipedia article coordinates (CC BY-SA, facts only)",
                    "wikidata": "Wikidata (CC0)", "boroughs": "TIGER/Line 2024 (public domain), data/ref/nyc_boroughs.json"},
        "boroughs": bor, "water": water, "big_places": big, "neighbourhoods": neighbourhoods, "places": pl,
        "rejected": [{"name": n, "appeared": w} for n, w in REJECTED],
        "report": {**report, "places_rows": rows, "places_dropped": dropped},
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(table, fh, ensure_ascii=False, indent=1, sort_keys=True)
        fh.write("\n")
    by_b = {}
    for n in neighbourhoods:
        by_b[n["borough"]] = by_b.get(n["borough"], 0) + 1
    pk = {}
    for p in pl:
        pk[p["kind"]] = pk.get(p["kind"], 0) + 1
    print(f"neighbourhoods {len(neighbourhoods)} {by_b}; big places {len(big)}; water {len(water)}; places {len(pl)} {pk}")
    print("dropped places:", dropped, "rows", rows)
    print("report:", json.dumps(report)[:1500])


if __name__ == "__main__":
    sys.exit(main())
