// Time & Date: offline city / region / abbreviation table mapped to IANA time zones (the zone rules themselves
// come from the ICU tzdata inside the WebView2/Chromium runtime via Intl). Erasable TS only.
//
// Row format: "Name/Alias/…|Country/Alias/…|IANA zone" and an optional "|*" for the capital (a country name
// resolves to its capital's zone). The first name is the display label.

export const CITY_ROWS = `
London|United Kingdom/UK/Britain/Great Britain/England/Wales|Europe/London|*
Manchester|United Kingdom|Europe/London
Birmingham|United Kingdom|Europe/London
Liverpool|United Kingdom|Europe/London
Leeds|United Kingdom|Europe/London
Bristol|United Kingdom|Europe/London
Cardiff|United Kingdom|Europe/London
Edinburgh|United Kingdom/Scotland|Europe/London
Glasgow|United Kingdom|Europe/London
Belfast|United Kingdom/Northern Ireland|Europe/London
Dublin|Ireland|Europe/Dublin|*
Cork|Ireland|Europe/Dublin
Lisbon/Lisboa|Portugal|Europe/Lisbon|*
Porto|Portugal|Europe/Lisbon
Funchal/Madeira|Portugal|Atlantic/Madeira
Ponta Delgada/Azores|Portugal|Atlantic/Azores
Madrid|Spain|Europe/Madrid|*
Barcelona|Spain|Europe/Madrid
Valencia|Spain|Europe/Madrid
Seville/Sevilla|Spain|Europe/Madrid
Malaga|Spain|Europe/Madrid
Bilbao|Spain|Europe/Madrid
Palma/Mallorca/Majorca|Spain|Europe/Madrid
Las Palmas/Gran Canaria/Canary Islands|Spain|Atlantic/Canary
Santa Cruz de Tenerife/Tenerife|Spain|Atlantic/Canary
Paris|France|Europe/Paris|*
Marseille|France|Europe/Paris
Lyon|France|Europe/Paris
Toulouse|France|Europe/Paris
Nice|France|Europe/Paris
Nantes|France|Europe/Paris
Strasbourg|France|Europe/Paris
Bordeaux|France|Europe/Paris
Lille|France|Europe/Paris
Brussels/Bruxelles/Brussel|Belgium|Europe/Brussels|*
Antwerp/Antwerpen|Belgium|Europe/Brussels
Ghent/Gent|Belgium|Europe/Brussels
Liege/Liège|Belgium|Europe/Brussels
Amsterdam|Netherlands/Holland/The Netherlands|Europe/Amsterdam|*
Rotterdam|Netherlands|Europe/Amsterdam
The Hague/Den Haag|Netherlands|Europe/Amsterdam
Utrecht|Netherlands|Europe/Amsterdam
Eindhoven|Netherlands|Europe/Amsterdam
Luxembourg|Luxembourg|Europe/Luxembourg|*
Berlin|Germany/Deutschland|Europe/Berlin|*
Hamburg|Germany|Europe/Berlin
Munich/München/Muenchen|Germany|Europe/Berlin
Cologne/Köln/Koeln|Germany|Europe/Berlin
Frankfurt/Frankfurt am Main|Germany|Europe/Berlin
Stuttgart|Germany|Europe/Berlin
Düsseldorf/Duesseldorf|Germany|Europe/Berlin
Dortmund|Germany|Europe/Berlin
Essen|Germany|Europe/Berlin
Leipzig|Germany|Europe/Berlin
Bremen|Germany|Europe/Berlin
Dresden|Germany|Europe/Berlin
Hanover/Hannover|Germany|Europe/Berlin
Nuremberg/Nürnberg/Nuernberg|Germany|Europe/Berlin
Bonn|Germany|Europe/Berlin
Mannheim|Germany|Europe/Berlin
Karlsruhe|Germany|Europe/Berlin
Münster/Muenster|Germany|Europe/Berlin
Augsburg|Germany|Europe/Berlin
Wiesbaden|Germany|Europe/Berlin
Mainz|Germany|Europe/Berlin
Kiel|Germany|Europe/Berlin
Rostock|Germany|Europe/Berlin
Freiburg|Germany|Europe/Berlin
Erfurt|Germany|Europe/Berlin
Magdeburg|Germany|Europe/Berlin
Potsdam|Germany|Europe/Berlin
Saarbrücken/Saarbruecken|Germany|Europe/Berlin
Schwerin|Germany|Europe/Berlin
Vienna/Wien|Austria/Österreich|Europe/Vienna|*
Graz|Austria|Europe/Vienna
Linz|Austria|Europe/Vienna
Salzburg|Austria|Europe/Vienna
Innsbruck|Austria|Europe/Vienna
Bern/Berne|Switzerland/Schweiz/Suisse|Europe/Zurich|*
Zurich/Zürich/Zuerich|Switzerland|Europe/Zurich
Geneva/Genève/Geneve/Genf|Switzerland|Europe/Zurich
Basel|Switzerland|Europe/Zurich
Lausanne|Switzerland|Europe/Zurich
Lucerne/Luzern|Switzerland|Europe/Zurich
Lugano|Switzerland|Europe/Zurich
Vaduz|Liechtenstein|Europe/Vaduz|*
Monaco|Monaco|Europe/Monaco|*
Andorra la Vella|Andorra|Europe/Andorra|*
Rome/Roma|Italy/Italia|Europe/Rome|*
Milan/Milano|Italy|Europe/Rome
Naples/Napoli|Italy|Europe/Rome
Turin/Torino|Italy|Europe/Rome
Florence/Firenze|Italy|Europe/Rome
Venice/Venezia|Italy|Europe/Rome
Bologna|Italy|Europe/Rome
Genoa/Genova|Italy|Europe/Rome
Palermo|Italy|Europe/Rome
Vatican City|Vatican City/Vatican|Europe/Vatican|*
San Marino|San Marino|Europe/San_Marino|*
Valletta|Malta|Europe/Malta|*
Copenhagen/København|Denmark|Europe/Copenhagen|*
Aarhus|Denmark|Europe/Copenhagen
Oslo|Norway|Europe/Oslo|*
Bergen|Norway|Europe/Oslo
Stockholm|Sweden|Europe/Stockholm|*
Gothenburg/Göteborg|Sweden|Europe/Stockholm
Malmö/Malmo|Sweden|Europe/Stockholm
Helsinki|Finland|Europe/Helsinki|*
Reykjavik/Reykjavík|Iceland|Atlantic/Reykjavik|*
Tallinn|Estonia|Europe/Tallinn|*
Riga|Latvia|Europe/Riga|*
Vilnius|Lithuania|Europe/Vilnius|*
Warsaw/Warszawa|Poland/Polska|Europe/Warsaw|*
Kraków/Krakow/Cracow|Poland|Europe/Warsaw
Wrocław/Wroclaw|Poland|Europe/Warsaw
Gdańsk/Gdansk|Poland|Europe/Warsaw
Poznań/Poznan|Poland|Europe/Warsaw
Łódź/Lodz|Poland|Europe/Warsaw
Prague/Praha|Czechia/Czech Republic|Europe/Prague|*
Brno|Czechia|Europe/Prague
Bratislava|Slovakia|Europe/Bratislava|*
Budapest|Hungary|Europe/Budapest|*
Ljubljana|Slovenia|Europe/Ljubljana|*
Zagreb|Croatia|Europe/Zagreb|*
Split|Croatia|Europe/Zagreb
Sarajevo|Bosnia and Herzegovina/Bosnia|Europe/Sarajevo|*
Belgrade/Beograd|Serbia|Europe/Belgrade|*
Podgorica|Montenegro|Europe/Podgorica|*
Skopje|North Macedonia/Macedonia|Europe/Skopje|*
Tirana|Albania|Europe/Tirane|*
Pristina|Kosovo|Europe/Belgrade|*
Sofia|Bulgaria|Europe/Sofia|*
Bucharest|Romania|Europe/Bucharest|*
Cluj-Napoca|Romania|Europe/Bucharest
Chișinău/Chisinau|Moldova|Europe/Chisinau|*
Kyiv/Kiev|Ukraine|Europe/Kyiv|*
Lviv|Ukraine|Europe/Kyiv
Odesa/Odessa|Ukraine|Europe/Kyiv
Kharkiv|Ukraine|Europe/Kyiv
Minsk|Belarus|Europe/Minsk|*
Athens|Greece|Europe/Athens|*
Thessaloniki|Greece|Europe/Athens
Nicosia|Cyprus|Asia/Nicosia|*
Ankara|Turkey/Türkiye/Turkiye|Europe/Istanbul|*
Istanbul|Turkey|Europe/Istanbul
Izmir|Turkey|Europe/Istanbul
Antalya|Turkey|Europe/Istanbul
Moscow/Moskva|Russia|Europe/Moscow|*
Saint Petersburg/St Petersburg|Russia|Europe/Moscow
Kazan|Russia|Europe/Moscow
Sochi|Russia|Europe/Moscow
Kaliningrad|Russia|Europe/Kaliningrad
Samara|Russia|Europe/Samara
Yekaterinburg|Russia|Asia/Yekaterinburg
Omsk|Russia|Asia/Omsk
Novosibirsk|Russia|Asia/Novosibirsk
Krasnoyarsk|Russia|Asia/Krasnoyarsk
Irkutsk|Russia|Asia/Irkutsk
Yakutsk|Russia|Asia/Yakutsk
Vladivostok|Russia|Asia/Vladivostok
Magadan|Russia|Asia/Magadan
Petropavlovsk-Kamchatsky/Kamchatka|Russia|Asia/Kamchatka
Tbilisi|Georgia|Asia/Tbilisi|*
Yerevan|Armenia|Asia/Yerevan|*
Baku|Azerbaijan|Asia/Baku|*
Abu Dhabi|United Arab Emirates/UAE/Emirates|Asia/Dubai|*
Dubai|United Arab Emirates|Asia/Dubai
Doha|Qatar|Asia/Qatar|*
Manama|Bahrain|Asia/Bahrain|*
Kuwait City|Kuwait|Asia/Kuwait|*
Riyadh|Saudi Arabia|Asia/Riyadh|*
Jeddah|Saudi Arabia|Asia/Riyadh
Mecca/Makkah|Saudi Arabia|Asia/Riyadh
Muscat|Oman|Asia/Muscat|*
Sanaa|Yemen|Asia/Aden|*
Tehran|Iran|Asia/Tehran|*
Baghdad|Iraq|Asia/Baghdad|*
Erbil|Iraq|Asia/Baghdad
Damascus|Syria|Asia/Damascus|*
Beirut|Lebanon|Asia/Beirut|*
Amman|Jordan|Asia/Amman|*
Jerusalem|Israel|Asia/Jerusalem|*
Tel Aviv|Israel|Asia/Jerusalem
Haifa|Israel|Asia/Jerusalem
Ramallah|Palestine|Asia/Hebron|*
Gaza|Palestine|Asia/Gaza
Kabul|Afghanistan|Asia/Kabul|*
Islamabad|Pakistan|Asia/Karachi|*
Karachi|Pakistan|Asia/Karachi
Lahore|Pakistan|Asia/Karachi
New Delhi/Delhi|India|Asia/Kolkata|*
Mumbai/Bombay|India|Asia/Kolkata
Kolkata/Calcutta|India|Asia/Kolkata
Chennai/Madras|India|Asia/Kolkata
Bengaluru/Bangalore|India|Asia/Kolkata
Hyderabad|India|Asia/Kolkata
Pune|India|Asia/Kolkata
Ahmedabad|India|Asia/Kolkata
Jaipur|India|Asia/Kolkata
Kathmandu|Nepal|Asia/Kathmandu|*
Thimphu|Bhutan|Asia/Thimphu|*
Dhaka|Bangladesh|Asia/Dhaka|*
Colombo|Sri Lanka|Asia/Colombo|*
Malé/Male|Maldives|Indian/Maldives|*
Tashkent|Uzbekistan|Asia/Tashkent|*
Samarkand|Uzbekistan|Asia/Samarkand
Astana/Nur-Sultan|Kazakhstan|Asia/Almaty|*
Almaty|Kazakhstan|Asia/Almaty
Bishkek|Kyrgyzstan|Asia/Bishkek|*
Dushanbe|Tajikistan|Asia/Dushanbe|*
Ashgabat|Turkmenistan|Asia/Ashgabat|*
Ulaanbaatar/Ulan Bator|Mongolia|Asia/Ulaanbaatar|*
Beijing/Peking|China/PRC|Asia/Shanghai|*
Shanghai|China|Asia/Shanghai
Guangzhou/Canton|China|Asia/Shanghai
Shenzhen|China|Asia/Shanghai
Chengdu|China|Asia/Shanghai
Chongqing|China|Asia/Shanghai
Wuhan|China|Asia/Shanghai
Hangzhou|China|Asia/Shanghai
Xi'an/Xian|China|Asia/Shanghai
Tianjin|China|Asia/Shanghai
Nanjing|China|Asia/Shanghai
Ürümqi/Urumqi|China|Asia/Urumqi
Hong Kong|Hong Kong|Asia/Hong_Kong|*
Macau/Macao|Macau/Macao|Asia/Macau|*
Taipei|Taiwan|Asia/Taipei|*
Tokyo|Japan|Asia/Tokyo|*
Osaka|Japan|Asia/Tokyo
Kyoto|Japan|Asia/Tokyo
Yokohama|Japan|Asia/Tokyo
Nagoya|Japan|Asia/Tokyo
Sapporo|Japan|Asia/Tokyo
Fukuoka|Japan|Asia/Tokyo
Seoul|South Korea/Korea/Republic of Korea|Asia/Seoul|*
Busan|South Korea|Asia/Seoul
Pyongyang|North Korea|Asia/Pyongyang|*
Manila|Philippines|Asia/Manila|*
Cebu|Philippines|Asia/Manila
Hanoi|Vietnam/Viet Nam|Asia/Ho_Chi_Minh|*
Ho Chi Minh City/Saigon|Vietnam|Asia/Ho_Chi_Minh
Bangkok|Thailand|Asia/Bangkok|*
Phuket|Thailand|Asia/Bangkok
Chiang Mai|Thailand|Asia/Bangkok
Vientiane|Laos|Asia/Vientiane|*
Phnom Penh|Cambodia|Asia/Phnom_Penh|*
Naypyidaw|Myanmar/Burma|Asia/Yangon|*
Yangon/Rangoon|Myanmar|Asia/Yangon
Kuala Lumpur|Malaysia|Asia/Kuala_Lumpur|*
George Town/Penang|Malaysia|Asia/Kuala_Lumpur
Kuching|Malaysia|Asia/Kuching
Singapore|Singapore|Asia/Singapore|*
Jakarta|Indonesia|Asia/Jakarta|*
Surabaya|Indonesia|Asia/Jakarta
Bandung|Indonesia|Asia/Jakarta
Denpasar/Bali|Indonesia|Asia/Makassar
Makassar|Indonesia|Asia/Makassar
Jayapura|Indonesia|Asia/Jayapura
Bandar Seri Begawan|Brunei|Asia/Brunei|*
Dili|Timor-Leste/East Timor|Asia/Dili|*
Canberra|Australia|Australia/Sydney|*
Sydney|Australia|Australia/Sydney
Melbourne|Australia|Australia/Melbourne
Brisbane|Australia|Australia/Brisbane
Gold Coast|Australia|Australia/Brisbane
Cairns|Australia|Australia/Brisbane
Perth|Australia|Australia/Perth
Adelaide|Australia|Australia/Adelaide
Darwin|Australia|Australia/Darwin
Hobart|Australia|Australia/Hobart
Broken Hill|Australia|Australia/Broken_Hill
Eucla|Australia|Australia/Eucla
Lord Howe Island|Australia|Australia/Lord_Howe
Wellington|New Zealand/NZ/Aotearoa|Pacific/Auckland|*
Auckland|New Zealand|Pacific/Auckland
Christchurch|New Zealand|Pacific/Auckland
Queenstown|New Zealand|Pacific/Auckland
Chatham Islands|New Zealand|Pacific/Chatham
Suva|Fiji|Pacific/Fiji|*
Port Moresby|Papua New Guinea|Pacific/Port_Moresby|*
Nouméa/Noumea|New Caledonia|Pacific/Noumea|*
Apia|Samoa|Pacific/Apia|*
Nukuʻalofa/Nukualofa|Tonga|Pacific/Tongatapu|*
Honiara|Solomon Islands|Pacific/Guadalcanal|*
Port Vila|Vanuatu|Pacific/Efate|*
Tarawa|Kiribati|Pacific/Tarawa|*
Kiritimati/Christmas Island|Kiribati|Pacific/Kiritimati
Majuro|Marshall Islands|Pacific/Majuro|*
Palikir|Micronesia|Pacific/Pohnpei|*
Ngerulmud/Koror|Palau|Pacific/Palau|*
Hagåtña/Hagatna/Guam|Guam|Pacific/Guam|*
Papeete/Tahiti|French Polynesia|Pacific/Tahiti|*
Pago Pago|American Samoa|Pacific/Pago_Pago|*
Alofi|Niue|Pacific/Niue|*
Avarua/Rarotonga|Cook Islands|Pacific/Rarotonga|*
Washington DC/Washington D.C./Washington/DC|United States/USA/US/United States of America/America|America/New_York|*
New York/New York City/NYC|United States|America/New_York
Boston|United States|America/New_York
Philadelphia|United States|America/New_York
Miami|United States|America/New_York
Atlanta|United States|America/New_York
Orlando|United States|America/New_York
Tampa|United States|America/New_York
Charlotte|United States|America/New_York
Pittsburgh|United States|America/New_York
Baltimore|United States|America/New_York
Cleveland|United States|America/New_York
Columbus|United States|America/New_York
Raleigh|United States|America/New_York
Detroit|United States|America/Detroit
Indianapolis|United States|America/Indiana/Indianapolis
Louisville|United States|America/Kentucky/Louisville
Chicago|United States|America/Chicago
Houston|United States|America/Chicago
Dallas|United States|America/Chicago
Austin|United States|America/Chicago
San Antonio|United States|America/Chicago
New Orleans|United States|America/Chicago
Minneapolis|United States|America/Chicago
St. Louis/Saint Louis|United States|America/Chicago
Kansas City|United States|America/Chicago
Nashville|United States|America/Chicago
Memphis|United States|America/Chicago
Milwaukee|United States|America/Chicago
Oklahoma City|United States|America/Chicago
Denver|United States|America/Denver
Salt Lake City|United States|America/Denver
Albuquerque|United States|America/Denver
Boise|United States|America/Boise
Phoenix|United States|America/Phoenix
Tucson|United States|America/Phoenix
Los Angeles/LA|United States|America/Los_Angeles
San Francisco/SF|United States|America/Los_Angeles
San Diego|United States|America/Los_Angeles
San Jose|United States|America/Los_Angeles
Sacramento|United States|America/Los_Angeles
Seattle|United States|America/Los_Angeles
Portland|United States|America/Los_Angeles
Las Vegas|United States|America/Los_Angeles
Anchorage|United States|America/Anchorage
Juneau|United States|America/Juneau
Honolulu|United States|Pacific/Honolulu
Ottawa|Canada|America/Toronto|*
Toronto|Canada|America/Toronto
Montreal/Montréal|Canada|America/Toronto
Quebec City/Québec|Canada|America/Toronto
Winnipeg|Canada|America/Winnipeg
Regina|Canada|America/Regina
Saskatoon|Canada|America/Regina
Calgary|Canada|America/Edmonton
Edmonton|Canada|America/Edmonton
Yellowknife|Canada|America/Edmonton
Vancouver|Canada|America/Vancouver
Victoria|Canada|America/Vancouver
Whitehorse|Canada|America/Whitehorse
Halifax|Canada|America/Halifax
St. John's/Saint John's|Canada|America/St_Johns
Iqaluit|Canada|America/Iqaluit
Mexico City/CDMX/Ciudad de México|Mexico/México|America/Mexico_City|*
Guadalajara|Mexico|America/Mexico_City
Monterrey|Mexico|America/Monterrey
Cancún/Cancun|Mexico|America/Cancun
Mérida/Merida|Mexico|America/Merida
Chihuahua|Mexico|America/Chihuahua
Hermosillo|Mexico|America/Hermosillo
Mazatlán/Mazatlan|Mexico|America/Mazatlan
Tijuana|Mexico|America/Tijuana
Guatemala City|Guatemala|America/Guatemala|*
San Salvador|El Salvador|America/El_Salvador|*
Tegucigalpa|Honduras|America/Tegucigalpa|*
Managua|Nicaragua|America/Managua|*
San José|Costa Rica|America/Costa_Rica|*
Panama City|Panama|America/Panama|*
Belmopan|Belize|America/Belize|*
Belize City|Belize|America/Belize
Havana/La Habana|Cuba|America/Havana|*
Kingston|Jamaica|America/Jamaica|*
Nassau|Bahamas/The Bahamas|America/Nassau|*
Santo Domingo|Dominican Republic|America/Santo_Domingo|*
Port-au-Prince|Haiti|America/Port-au-Prince|*
San Juan|Puerto Rico|America/Puerto_Rico|*
Port of Spain|Trinidad and Tobago/Trinidad|America/Port_of_Spain|*
Bridgetown|Barbados|America/Barbados|*
Hamilton|Bermuda|Atlantic/Bermuda|*
Willemstad|Curaçao/Curacao|America/Curacao|*
Nuuk|Greenland|America/Nuuk|*
Bogotá/Bogota|Colombia|America/Bogota|*
Medellín/Medellin|Colombia|America/Bogota
Caracas|Venezuela|America/Caracas|*
Quito|Ecuador|America/Guayaquil|*
Guayaquil|Ecuador|America/Guayaquil
Galápagos/Galapagos|Ecuador|Pacific/Galapagos
Lima|Peru|America/Lima|*
La Paz|Bolivia|America/La_Paz|*
Santiago|Chile|America/Santiago|*
Punta Arenas|Chile|America/Punta_Arenas
Easter Island/Rapa Nui|Chile|Pacific/Easter
Buenos Aires|Argentina|America/Argentina/Buenos_Aires|*
Córdoba/Cordoba|Argentina|America/Argentina/Cordoba
Mendoza|Argentina|America/Argentina/Mendoza
Montevideo|Uruguay|America/Montevideo|*
Asunción/Asuncion|Paraguay|America/Asuncion|*
Brasília/Brasilia|Brazil/Brasil|America/Sao_Paulo|*
São Paulo/Sao Paulo|Brazil|America/Sao_Paulo
Rio de Janeiro/Rio|Brazil|America/Sao_Paulo
Belo Horizonte|Brazil|America/Sao_Paulo
Curitiba|Brazil|America/Sao_Paulo
Porto Alegre|Brazil|America/Sao_Paulo
Salvador|Brazil|America/Bahia
Fortaleza|Brazil|America/Fortaleza
Recife|Brazil|America/Recife
Belém/Belem|Brazil|America/Belem
Manaus|Brazil|America/Manaus
Rio Branco|Brazil|America/Rio_Branco
Fernando de Noronha|Brazil|America/Noronha
Georgetown|Guyana|America/Guyana|*
Paramaribo|Suriname|America/Paramaribo|*
Cayenne|French Guiana|America/Cayenne|*
Stanley|Falkland Islands/Falklands|Atlantic/Stanley|*
Cairo|Egypt|Africa/Cairo|*
Alexandria|Egypt|Africa/Cairo
Tripoli|Libya|Africa/Tripoli|*
Tunis|Tunisia|Africa/Tunis|*
Algiers|Algeria|Africa/Algiers|*
Rabat|Morocco|Africa/Casablanca|*
Casablanca|Morocco|Africa/Casablanca
Marrakesh/Marrakech|Morocco|Africa/Casablanca
Laayoune|Western Sahara|Africa/El_Aaiun|*
Nouakchott|Mauritania|Africa/Nouakchott|*
Dakar|Senegal|Africa/Dakar|*
Banjul|Gambia/The Gambia|Africa/Banjul|*
Bissau|Guinea-Bissau|Africa/Bissau|*
Conakry|Guinea|Africa/Conakry|*
Freetown|Sierra Leone|Africa/Freetown|*
Monrovia|Liberia|Africa/Monrovia|*
Yamoussoukro|Côte d'Ivoire/Cote d'Ivoire/Ivory Coast|Africa/Abidjan|*
Abidjan|Côte d'Ivoire|Africa/Abidjan
Accra|Ghana|Africa/Accra|*
Lomé/Lome|Togo|Africa/Lome|*
Porto-Novo|Benin|Africa/Porto-Novo|*
Cotonou|Benin|Africa/Porto-Novo
Abuja|Nigeria|Africa/Lagos|*
Lagos|Nigeria|Africa/Lagos
Niamey|Niger|Africa/Niamey|*
Ouagadougou|Burkina Faso|Africa/Ouagadougou|*
Bamako|Mali|Africa/Bamako|*
N'Djamena/Ndjamena|Chad|Africa/Ndjamena|*
Khartoum|Sudan|Africa/Khartoum|*
Juba|South Sudan|Africa/Juba|*
Addis Ababa|Ethiopia|Africa/Addis_Ababa|*
Asmara|Eritrea|Africa/Asmara|*
Djibouti|Djibouti|Africa/Djibouti|*
Mogadishu|Somalia|Africa/Mogadishu|*
Nairobi|Kenya|Africa/Nairobi|*
Mombasa|Kenya|Africa/Nairobi
Kampala|Uganda|Africa/Kampala|*
Kigali|Rwanda|Africa/Kigali|*
Gitega|Burundi|Africa/Bujumbura|*
Bujumbura|Burundi|Africa/Bujumbura
Dodoma|Tanzania|Africa/Dar_es_Salaam|*
Dar es Salaam|Tanzania|Africa/Dar_es_Salaam
Zanzibar|Tanzania|Africa/Dar_es_Salaam
Kinshasa|DR Congo/DRC/Democratic Republic of the Congo/Congo-Kinshasa|Africa/Kinshasa|*
Lubumbashi|DR Congo|Africa/Lubumbashi
Brazzaville|Republic of the Congo/Congo/Congo-Brazzaville|Africa/Brazzaville|*
Yaoundé/Yaounde|Cameroon|Africa/Douala|*
Douala|Cameroon|Africa/Douala
Libreville|Gabon|Africa/Libreville|*
Malabo|Equatorial Guinea|Africa/Malabo|*
Bangui|Central African Republic|Africa/Bangui|*
São Tomé/Sao Tome|São Tomé and Príncipe/Sao Tome and Principe|Africa/Sao_Tome|*
Luanda|Angola|Africa/Luanda|*
Lusaka|Zambia|Africa/Lusaka|*
Harare|Zimbabwe|Africa/Harare|*
Lilongwe|Malawi|Africa/Blantyre|*
Maputo|Mozambique|Africa/Maputo|*
Windhoek|Namibia|Africa/Windhoek|*
Gaborone|Botswana|Africa/Gaborone|*
Pretoria|South Africa|Africa/Johannesburg|*
Johannesburg/Joburg|South Africa|Africa/Johannesburg
Cape Town|South Africa|Africa/Johannesburg
Durban|South Africa|Africa/Johannesburg
Maseru|Lesotho|Africa/Maseru|*
Mbabane|Eswatini/Swaziland|Africa/Mbabane|*
Antananarivo|Madagascar|Indian/Antananarivo|*
Port Louis|Mauritius|Indian/Mauritius|*
Victoria|Seychelles|Indian/Mahe|*
Moroni|Comoros|Indian/Comoro|*
Saint-Denis|Réunion/Reunion|Indian/Reunion|*
Praia|Cape Verde/Cabo Verde|Atlantic/Cape_Verde|*
`;

/** States, provinces and regions people type instead of a city ("Texas", "Queensland"). Same row format. */
export const REGION_ROWS = `
California|United States|America/Los_Angeles
Washington State|United States|America/Los_Angeles
Oregon|United States|America/Los_Angeles
Nevada|United States|America/Los_Angeles
Arizona|United States|America/Phoenix
Colorado|United States|America/Denver
Utah|United States|America/Denver
Texas|United States|America/Chicago
Illinois|United States|America/Chicago
Minnesota|United States|America/Chicago
Florida|United States|America/New_York
Massachusetts|United States|America/New_York
New Jersey|United States|America/New_York
Pennsylvania|United States|America/New_York
Virginia|United States|America/New_York
Hawaii|United States|Pacific/Honolulu
Alaska|United States|America/Anchorage
Ontario|Canada|America/Toronto
Quebec Province|Canada|America/Toronto
British Columbia|Canada|America/Vancouver
Alberta|Canada|America/Edmonton
Manitoba|Canada|America/Winnipeg
Saskatchewan|Canada|America/Regina
Nova Scotia|Canada|America/Halifax
Newfoundland|Canada|America/St_Johns
New South Wales/NSW|Australia|Australia/Sydney
Victoria|Australia|Australia/Melbourne
Queensland|Australia|Australia/Brisbane
Western Australia|Australia|Australia/Perth
South Australia|Australia|Australia/Adelaide
Northern Territory|Australia|Australia/Darwin
Tasmania|Australia|Australia/Hobart
Bavaria/Bayern|Germany|Europe/Berlin
Catalonia/Catalunya|Spain|Europe/Madrid
Siberia|Russia|Asia/Novosibirsk
Silicon Valley/Bay Area|United States|America/Los_Angeles
`;

/** Time zone abbreviations → IANA zone that observes it, plus the fixed offset (minutes) the abbreviation stands
 *  for. When the zone's real offset on the chosen date differs (e.g. "PST" in July), the tool uses the zone's real
 *  local time and shows a note. Ambiguous ones (IST, CST, BST…) use the most common meaning, noted in `note`. */
export const ABBREVIATIONS: { abbr: string; zone: string; offset: number; name: string; note?: string }[] = [
  { abbr: "UTC", zone: "UTC", offset: 0, name: "Coordinated Universal Time" },
  { abbr: "GMT", zone: "UTC", offset: 0, name: "Greenwich Mean Time" },
  { abbr: "UT", zone: "UTC", offset: 0, name: "Universal Time" },
  { abbr: "Z", zone: "UTC", offset: 0, name: "Zulu time (UTC)" },
  { abbr: "ZULU", zone: "UTC", offset: 0, name: "Zulu time (UTC)" },
  { abbr: "WET", zone: "Europe/Lisbon", offset: 0, name: "Western European Time" },
  { abbr: "WEST", zone: "Europe/Lisbon", offset: 60, name: "Western European Summer Time" },
  { abbr: "BST", zone: "Europe/London", offset: 60, name: "British Summer Time" },
  { abbr: "IST", zone: "Asia/Kolkata", offset: 330, name: "India Standard Time", note: "IST read as India Standard Time (not Irish or Israel time)" },
  { abbr: "CET", zone: "Europe/Berlin", offset: 60, name: "Central European Time" },
  { abbr: "CEST", zone: "Europe/Berlin", offset: 120, name: "Central European Summer Time" },
  { abbr: "MET", zone: "Europe/Berlin", offset: 60, name: "Middle European Time" },
  { abbr: "MEZ", zone: "Europe/Berlin", offset: 60, name: "Mitteleuropäische Zeit" },
  { abbr: "MESZ", zone: "Europe/Berlin", offset: 120, name: "Mitteleuropäische Sommerzeit" },
  { abbr: "EET", zone: "Europe/Athens", offset: 120, name: "Eastern European Time" },
  { abbr: "EEST", zone: "Europe/Athens", offset: 180, name: "Eastern European Summer Time" },
  { abbr: "MSK", zone: "Europe/Moscow", offset: 180, name: "Moscow Time" },
  { abbr: "TRT", zone: "Europe/Istanbul", offset: 180, name: "Turkey Time" },
  { abbr: "GST", zone: "Asia/Dubai", offset: 240, name: "Gulf Standard Time" },
  { abbr: "IRST", zone: "Asia/Tehran", offset: 210, name: "Iran Standard Time" },
  { abbr: "PKT", zone: "Asia/Karachi", offset: 300, name: "Pakistan Standard Time" },
  { abbr: "NPT", zone: "Asia/Kathmandu", offset: 345, name: "Nepal Time" },
  { abbr: "ICT", zone: "Asia/Bangkok", offset: 420, name: "Indochina Time" },
  { abbr: "WIB", zone: "Asia/Jakarta", offset: 420, name: "Western Indonesia Time" },
  { abbr: "SGT", zone: "Asia/Singapore", offset: 480, name: "Singapore Time" },
  { abbr: "HKT", zone: "Asia/Hong_Kong", offset: 480, name: "Hong Kong Time" },
  { abbr: "PHT", zone: "Asia/Manila", offset: 480, name: "Philippine Time" },
  { abbr: "AWST", zone: "Australia/Perth", offset: 480, name: "Australian Western Standard Time" },
  { abbr: "JST", zone: "Asia/Tokyo", offset: 540, name: "Japan Standard Time" },
  { abbr: "KST", zone: "Asia/Seoul", offset: 540, name: "Korea Standard Time" },
  { abbr: "ACST", zone: "Australia/Adelaide", offset: 570, name: "Australian Central Standard Time" },
  { abbr: "ACDT", zone: "Australia/Adelaide", offset: 630, name: "Australian Central Daylight Time" },
  { abbr: "AEST", zone: "Australia/Sydney", offset: 600, name: "Australian Eastern Standard Time" },
  { abbr: "AEDT", zone: "Australia/Sydney", offset: 660, name: "Australian Eastern Daylight Time" },
  { abbr: "NZST", zone: "Pacific/Auckland", offset: 720, name: "New Zealand Standard Time" },
  { abbr: "NZDT", zone: "Pacific/Auckland", offset: 780, name: "New Zealand Daylight Time" },
  { abbr: "SST", zone: "Pacific/Pago_Pago", offset: -660, name: "Samoa Standard Time" },
  { abbr: "HST", zone: "Pacific/Honolulu", offset: -600, name: "Hawaii Standard Time" },
  { abbr: "AKST", zone: "America/Anchorage", offset: -540, name: "Alaska Standard Time" },
  { abbr: "AKDT", zone: "America/Anchorage", offset: -480, name: "Alaska Daylight Time" },
  { abbr: "PST", zone: "America/Los_Angeles", offset: -480, name: "Pacific Standard Time" },
  { abbr: "PDT", zone: "America/Los_Angeles", offset: -420, name: "Pacific Daylight Time" },
  { abbr: "PT", zone: "America/Los_Angeles", offset: -480, name: "Pacific Time" },
  { abbr: "MST", zone: "America/Denver", offset: -420, name: "Mountain Standard Time" },
  { abbr: "MDT", zone: "America/Denver", offset: -360, name: "Mountain Daylight Time" },
  { abbr: "MT", zone: "America/Denver", offset: -420, name: "Mountain Time" },
  { abbr: "CST", zone: "America/Chicago", offset: -360, name: "Central Standard Time", note: "CST read as US Central Time (not China Standard Time)" },
  { abbr: "CDT", zone: "America/Chicago", offset: -300, name: "Central Daylight Time" },
  { abbr: "CT", zone: "America/Chicago", offset: -360, name: "Central Time" },
  { abbr: "EST", zone: "America/New_York", offset: -300, name: "Eastern Standard Time" },
  { abbr: "EDT", zone: "America/New_York", offset: -240, name: "Eastern Daylight Time" },
  { abbr: "ET", zone: "America/New_York", offset: -300, name: "Eastern Time" },
  { abbr: "AST", zone: "America/Halifax", offset: -240, name: "Atlantic Standard Time" },
  { abbr: "ADT", zone: "America/Halifax", offset: -180, name: "Atlantic Daylight Time" },
  { abbr: "NST", zone: "America/St_Johns", offset: -210, name: "Newfoundland Standard Time" },
  { abbr: "NDT", zone: "America/St_Johns", offset: -150, name: "Newfoundland Daylight Time" },
  { abbr: "BRT", zone: "America/Sao_Paulo", offset: -180, name: "Brasília Time" },
  { abbr: "ART", zone: "America/Argentina/Buenos_Aires", offset: -180, name: "Argentina Time" },
  { abbr: "CLT", zone: "America/Santiago", offset: -240, name: "Chile Standard Time" },
  { abbr: "WAT", zone: "Africa/Lagos", offset: 60, name: "West Africa Time" },
  { abbr: "CAT", zone: "Africa/Maputo", offset: 120, name: "Central Africa Time" },
  { abbr: "SAST", zone: "Africa/Johannesburg", offset: 120, name: "South Africa Standard Time" },
  { abbr: "EAT", zone: "Africa/Nairobi", offset: 180, name: "East Africa Time" },
  { abbr: "AOE", zone: "-12:00", offset: -720, name: "Anywhere on Earth" },
];

export interface Place {
  /** display name (first alias) */
  name: string;
  aliases: string[];
  country: string;
  countryAliases: string[];
  zone: string;
  capital: boolean;
}

function parseRows(rows: string): Place[] {
  const out: Place[] = [];
  for (const line of rows.split("\n")) {
    if (!line.trim()) continue;
    const [names, countries, zone, cap] = line.split("|");
    const aliases = names.split("/").map((s) => s.trim());
    const countryAliases = countries.split("/").map((s) => s.trim());
    out.push({ name: aliases[0], aliases, country: countryAliases[0], countryAliases, zone: zone.trim(), capital: cap?.trim() === "*" });
  }
  return out;
}

let cities: Place[] | null = null;
let regions: Place[] | null = null;
export const allCities = () => (cities ??= parseRows(CITY_ROWS));
export const allRegions = () => (regions ??= parseRows(REGION_ROWS));
