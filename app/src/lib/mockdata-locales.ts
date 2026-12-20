// Bundled locale data for the Mock Data Generator: names, streets, cities with postal-code
// prefixes, phone patterns, companies and job titles. Lists are original, short and hand-written
// (no third-party faker datasets). Lists use "|" separators so entries can contain spaces.
//
// Pattern placeholders (postal codes, phones): "#" any digit, "N" digit 2-9, "L" capital letter
// valid in UK inward postcodes, "A" any capital letter, "{p}" the city's postal prefix.
// Phone entries are [national, international] pairs with the same placeholder sequence, so one
// set of digits fills both.

export type LocaleId = "de_DE" | "en_US" | "en_GB" | "fr_FR" | "es_ES" | "it_IT" | "nl_NL";

export interface LocaleData {
  id: LocaleId;
  label: string;
  /** ISO 3166-1 alpha-2 */
  country: string;
  male: string[];
  female: string[];
  last: string[];
  streets: string[];
  /** street name + house number → address line */
  streetLine: (name: string, no: number) => string;
  /** [city, postal prefix] */
  cities: [string, string][];
  /** postal code template; "{p}" is replaced by the city prefix */
  postal: string;
  phones: [string, string][];
  companyWords: string[];
  companySuffixes: string[];
  jobs: string[];
}

const L = (s: string) => s.split("|");
const C = (s: string) => s.split("|").map((e) => e.split(":") as [string, string]);

export const LOCALES: Record<LocaleId, LocaleData> = {
  de_DE: {
    id: "de_DE",
    label: "German (Germany)",
    country: "DE",
    male: L("Lukas|Jonas|Felix|Maximilian|Paul|Leon|Tobias|Florian|Sebastian|Matthias|Jan|Niklas|Moritz|Stefan|Andreas|Michael|Thomas|Jürgen|Uwe|Dieter|Henrik|Malte|Ole|Johannes|Benedikt"),
    female: L("Anna|Lena|Sophie|Marie|Hannah|Laura|Julia|Katharina|Lea|Clara|Johanna|Sabine|Petra|Ursula|Monika|Ingrid|Franziska|Carolin|Miriam|Theresa|Greta|Ida|Frieda|Birgit|Annika"),
    last: L("Müller|Schmidt|Schneider|Fischer|Weber|Meyer|Wagner|Becker|Schulz|Hoffmann|Koch|Richter|Klein|Wolf|Schröder|Neumann|Schwarz|Braun|Zimmermann|Krüger|Hartmann|Lange|Werner|Krause|Lehmann|Köhler|Vogel|Brandt|Seidel|Kuhn"),
    streets: L("Hauptstraße|Bahnhofstraße|Gartenstraße|Schulstraße|Lindenweg|Birkenallee|Am Markt|Kirchgasse|Bergstraße|Waldweg|Mühlenstraße|Rosenstraße|Goethestraße|Schillerplatz|Ahornweg|Feldstraße|Am Sonnenhang|Tannenweg|Wiesenstraße|Brunnengasse"),
    streetLine: (n, no) => `${n} ${no}`,
    cities: C("Berlin:10|Hamburg:20|München:80|Köln:50|Frankfurt am Main:60|Stuttgart:70|Düsseldorf:40|Leipzig:04|Dortmund:44|Essen:45|Bremen:28|Dresden:01|Hannover:30|Nürnberg:90|Freiburg im Breisgau:79|Münster:48|Kiel:24|Rostock:18|Erfurt:99|Regensburg:93"),
    postal: "{p}###",
    phones: [
      ["030 #######", "+49 30 #######"],
      ["040 ########", "+49 40 ########"],
      ["089 #######", "+49 89 #######"],
      ["0221 #######", "+49 221 #######"],
      ["0151 ########", "+49 151 ########"],
      ["0170 #######", "+49 170 #######"],
      ["0176 ########", "+49 176 ########"],
    ],
    companyWords: L("Nordlicht|Elbtal|Rheinblick|Alpenwerk|Lindenhof|Sonnenfeld|Bergquelle|Fichtenholz|Weitblick|Brückenbau|Hafenkontor|Feinmechanik"),
    companySuffixes: L("GmbH|AG|GmbH & Co. KG|KG|e.K.|OHG|UG (haftungsbeschränkt)"),
    jobs: L("Softwareentwickler|Projektleiterin|Buchhalter|Vertriebsleiterin|Elektriker|Krankenpfleger|Lehrerin|Bauingenieur|Steuerberaterin|Mechatroniker|Personalreferentin|Grafikdesigner|Bäckermeister|Logistikkoordinatorin|Architekt|Datenanalystin|Einkäufer|Rechtsanwältin"),
  },
  en_US: {
    id: "en_US",
    label: "English (United States)",
    country: "US",
    male: L("James|Michael|Robert|David|William|Daniel|Matthew|Anthony|Joshua|Andrew|Ryan|Brandon|Tyler|Kevin|Jason|Justin|Eric|Aaron|Nathan|Caleb|Dylan|Logan|Wyatt|Hunter|Marcus"),
    female: L("Mary|Jennifer|Linda|Elizabeth|Jessica|Sarah|Ashley|Emily|Madison|Hannah|Olivia|Abigail|Megan|Brittany|Kayla|Lauren|Rachel|Samantha|Taylor|Brooke|Savannah|Avery|Chloe|Natalie|Danielle"),
    last: L("Smith|Johnson|Williams|Brown|Jones|Miller|Davis|Garcia|Rodriguez|Wilson|Martinez|Anderson|Taylor|Thomas|Moore|Jackson|Martin|Lee|Thompson|White|Harris|Clark|Lewis|Walker|Hall|Young|Allen|King|Wright|Scott"),
    streets: L("Main Street|Oak Avenue|Maple Drive|Cedar Lane|Pine Street|Elm Street|Washington Avenue|Lake Road|Hillcrest Drive|Park Place|Sunset Boulevard|Ridge Road|Willow Way|Highland Avenue|Church Street|Meadow Lane|River Road|Spring Street|Forest Drive|Lincoln Avenue"),
    streetLine: (n, no) => `${no} ${n}`,
    cities: C("New York:100|Los Angeles:900|Chicago:606|Houston:770|Phoenix:850|Philadelphia:191|San Antonio:782|San Diego:921|Dallas:752|Austin:787|Seattle:981|Denver:802|Boston:021|Atlanta:303|Miami:331|Portland:972|Nashville:372|Minneapolis:554|Detroit:482|Columbus:432"),
    postal: "{p}##",
    // 555-0100 to 555-0199 is reserved for fictional use
    phones: [
      ["(N##) 555-01##", "+1 N##-555-01##"],
    ],
    companyWords: L("Summit|Bluewater|Ironwood|Redrock|Lakeside|Northstar|Evergreen|Keystone|Silverline|Prairie|Granite|Harbor"),
    companySuffixes: L("Inc.|LLC|Corp.|Co.|Group|Holdings"),
    jobs: L("Software Engineer|Project Manager|Accountant|Sales Representative|Registered Nurse|High School Teacher|Civil Engineer|Marketing Specialist|Financial Analyst|Electrician|Customer Success Manager|Graphic Designer|Data Scientist|Operations Manager|Paralegal|Pharmacist|HR Coordinator|Product Owner"),
  },
  en_GB: {
    id: "en_GB",
    label: "English (United Kingdom)",
    country: "GB",
    male: L("Oliver|George|Harry|Jack|Charlie|Thomas|Oscar|William|James|Alfie|Henry|Edward|Callum|Rhys|Lewis|Owen|Stuart|Graham|Nigel|Alistair|Rory|Finlay|Declan|Toby|Rupert"),
    female: L("Olivia|Amelia|Isla|Ava|Emily|Sophie|Grace|Lily|Freya|Poppy|Charlotte|Eleanor|Imogen|Harriet|Niamh|Siobhan|Fiona|Gemma|Kirsty|Rebecca|Joanne|Beatrice|Rosie|Megan|Ellie"),
    last: L("Smith|Jones|Taylor|Brown|Williams|Wilson|Johnson|Davies|Robinson|Wright|Thompson|Evans|Walker|White|Roberts|Green|Hall|Wood|Jackson|Clarke|Hughes|Edwards|Turner|Harrison|Cooper|Ward|Morgan|Patel|Campbell|O'Brien"),
    streets: L("High Street|Station Road|Church Lane|Victoria Road|Green Lane|Manor Road|Park Avenue|Queen's Road|Kings Road|Mill Lane|The Crescent|Orchard Close|Windmill Hill|School Lane|Grange Road|Albert Street|Chapel Row|Meadow View|North Road|Castle Street"),
    streetLine: (n, no) => `${no} ${n}`,
    cities: C("London:SW|Manchester:M|Birmingham:B|Leeds:LS|Glasgow:G|Edinburgh:EH|Liverpool:L|Bristol:BS|Sheffield:S|Cardiff:CF|Belfast:BT|Newcastle upon Tyne:NE|Nottingham:NG|Leicester:LE|Southampton:SO|Oxford:OX|Cambridge:CB|York:YO|Aberdeen:AB|Brighton:BN"),
    postal: "{p}# #LL",
    // Ofcom ranges reserved for drama/fiction
    phones: [
      ["020 7946 0###", "+44 20 7946 0###"],
      ["0113 496 0###", "+44 113 496 0###"],
      ["0161 496 0###", "+44 161 496 0###"],
      ["0117 496 0###", "+44 117 496 0###"],
      ["07700 900###", "+44 7700 900###"],
    ],
    companyWords: L("Thames|Pennine|Albion|Kestrel|Highgate|Fenwick|Ashdown|Moorland|Wexley|Bramble|Harrowgate|Ironbridge"),
    companySuffixes: L("Ltd|PLC|& Sons Ltd|Group Ltd|LLP|Partners"),
    jobs: L("Software Developer|Project Manager|Chartered Accountant|Sales Executive|Staff Nurse|Primary School Teacher|Structural Engineer|Marketing Executive|Solicitor|Electrician|Account Manager|Graphic Designer|Data Analyst|Operations Director|Estate Agent|Pharmacist|HR Advisor|Quantity Surveyor"),
  },
  fr_FR: {
    id: "fr_FR",
    label: "French (France)",
    country: "FR",
    male: L("Lucas|Hugo|Louis|Gabriel|Arthur|Jules|Nathan|Théo|Raphaël|Antoine|Julien|Nicolas|Mathieu|Guillaume|Pierre|François|Olivier|Philippe|Benoît|Rémi|Clément|Bastien|Yann|Loïc|Étienne"),
    female: L("Emma|Louise|Jade|Alice|Chloé|Léa|Manon|Camille|Inès|Juliette|Sarah|Mathilde|Pauline|Élodie|Céline|Isabelle|Nathalie|Sandrine|Aurélie|Margaux|Océane|Agathe|Lucie|Anaïs|Hélène"),
    last: L("Martin|Bernard|Dubois|Thomas|Robert|Richard|Petit|Durand|Leroy|Moreau|Simon|Laurent|Lefebvre|Michel|Garcia|David|Bertrand|Roux|Vincent|Fournier|Morel|Girard|Mercier|Blanc|Guérin|Boyer|Faure|Chevalier|Lambert|Fontaine"),
    streets: L("rue de la République|avenue Victor Hugo|rue du Moulin|boulevard Pasteur|rue des Lilas|place de l'Église|chemin des Vignes|rue Jean Jaurès|allée des Tilleuls|rue de la Gare|avenue de Verdun|rue du Château|impasse des Roses|rue Nationale|quai des Orfèvres|rue Saint-Michel|avenue Foch|rue des Écoles|chemin du Lavoir|rue Lafayette"),
    streetLine: (n, no) => `${no} ${n}`,
    cities: C("Paris:75|Marseille:13|Lyon:69|Toulouse:31|Nice:06|Nantes:44|Strasbourg:67|Montpellier:34|Bordeaux:33|Lille:59|Rennes:35|Reims:51|Dijon:21|Grenoble:38|Angers:49|Brest:29|Tours:37|Limoges:87|Annecy:74|Rouen:76"),
    postal: "{p}###",
    // ARCEP numbers reserved for fiction
    phones: [
      ["01 99 00 ## ##", "+33 1 99 00 ## ##"],
      ["02 61 91 ## ##", "+33 2 61 91 ## ##"],
      ["03 53 01 ## ##", "+33 3 53 01 ## ##"],
      ["04 65 71 ## ##", "+33 4 65 71 ## ##"],
      ["05 36 49 ## ##", "+33 5 36 49 ## ##"],
      ["06 39 98 ## ##", "+33 6 39 98 ## ##"],
    ],
    companyWords: L("Lumière|Horizon|Atlantique|Bel Air|Provence|Azur|Mistral|Cèdre|Vauban|Normandie|Hexagone|Riviera"),
    companySuffixes: L("SARL|SA|SAS|EURL|et Fils|Groupe"),
    jobs: L("Développeur logiciel|Chef de projet|Comptable|Commercial|Infirmière|Professeur des écoles|Ingénieur civil|Chargée de marketing|Analyste financier|Électricien|Responsable clientèle|Graphiste|Data scientist|Directrice des opérations|Juriste|Pharmacien|Chargée de recrutement|Boulanger"),
  },
  es_ES: {
    id: "es_ES",
    label: "Spanish (Spain)",
    country: "ES",
    male: L("Hugo|Martín|Lucas|Mateo|Leo|Daniel|Alejandro|Pablo|Manuel|Álvaro|Adrián|David|Javier|Sergio|Carlos|Jorge|Diego|Raúl|Iván|Rubén|Fernando|Gonzalo|Íñigo|Marcos|Andrés"),
    female: L("Lucía|Sofía|Martina|María|Julia|Paula|Valeria|Emma|Daniela|Carla|Alba|Noa|Sara|Carmen|Elena|Laura|Marta|Cristina|Pilar|Rocío|Nuria|Ainhoa|Irene|Beatriz|Inés"),
    last: L("García|Fernández|González|Rodríguez|López|Martínez|Sánchez|Pérez|Gómez|Martín|Jiménez|Ruiz|Hernández|Díaz|Moreno|Muñoz|Álvarez|Romero|Alonso|Gutiérrez|Navarro|Torres|Domínguez|Vázquez|Ramos|Gil|Serrano|Blanco|Molina|Ortega"),
    streets: L("Calle Mayor|Avenida de la Constitución|Calle Real|Plaza de España|Calle del Sol|Paseo de la Castellana|Calle de Alcalá|Avenida del Mar|Calle San Juan|Calle de la Iglesia|Ronda de Segovia|Calle Nueva|Calle del Carmen|Avenida de Andalucía|Calle de las Flores|Camino Viejo|Calle Ancha|Calle Gran Vía|Plaza Mayor|Calle del Pilar"),
    streetLine: (n, no) => `${n}, ${no}`,
    cities: C("Madrid:28|Barcelona:08|Valencia:46|Sevilla:41|Zaragoza:50|Málaga:29|Murcia:30|Palma:07|Las Palmas de Gran Canaria:35|Bilbao:48|Alicante:03|Córdoba:14|Valladolid:47|Vigo:36|Gijón:33|Granada:18|A Coruña:15|Vitoria-Gasteiz:01|Santander:39|Pamplona:31"),
    postal: "{p}###",
    phones: [
      ["91 ### ## ##", "+34 91 ### ## ##"],
      ["93 ### ## ##", "+34 93 ### ## ##"],
      ["96 ### ## ##", "+34 96 ### ## ##"],
      ["6## ### ###", "+34 6## ### ###"],
      ["7## ### ###", "+34 7## ### ###"],
    ],
    companyWords: L("Ibérica|Levante|Sierra Alta|Mediterránea|Olivar|Puerto Sol|Castellana|Aurora|Cantábrico|Meseta|Alborán|Faro"),
    companySuffixes: L("S.L.|S.A.|S.L.U.|y Asociados|Grupo"),
    jobs: L("Desarrollador de software|Jefa de proyecto|Contable|Comercial|Enfermera|Profesor de primaria|Ingeniero de caminos|Técnica de marketing|Analista financiero|Electricista|Gestora de cuentas|Diseñador gráfico|Científica de datos|Director de operaciones|Abogada|Farmacéutico|Técnica de recursos humanos|Arquitecto"),
  },
  it_IT: {
    id: "it_IT",
    label: "Italian (Italy)",
    country: "IT",
    male: L("Leonardo|Francesco|Alessandro|Lorenzo|Mattia|Andrea|Gabriele|Riccardo|Tommaso|Edoardo|Matteo|Giuseppe|Antonio|Marco|Luca|Davide|Stefano|Paolo|Giovanni|Roberto|Fabio|Simone|Nicolò|Pietro|Salvatore"),
    female: L("Sofia|Giulia|Aurora|Alice|Ginevra|Emma|Giorgia|Beatrice|Martina|Chiara|Francesca|Sara|Valentina|Elena|Federica|Silvia|Alessia|Laura|Paola|Roberta|Anna|Caterina|Ilaria|Noemi|Rebecca"),
    last: L("Rossi|Russo|Ferrari|Esposito|Bianchi|Romano|Colombo|Ricci|Marino|Greco|Bruno|Gallo|Conti|De Luca|Mancini|Costa|Giordano|Rizzo|Lombardi|Moretti|Barbieri|Fontana|Santoro|Mariani|Rinaldi|Caruso|Ferrara|Galli|Martini|Leone"),
    streets: L("Via Roma|Via Garibaldi|Corso Italia|Via Mazzini|Piazza del Duomo|Via Dante Alighieri|Via Verdi|Viale della Libertà|Via Cavour|Via XX Settembre|Via dei Mille|Corso Vittorio Emanuele|Via San Francesco|Via Marconi|Via della Repubblica|Vicolo del Pozzo|Via dei Tigli|Lungomare Colombo|Via Manzoni|Piazza Navona"),
    streetLine: (n, no) => `${n} ${no}`,
    cities: C("Roma:001|Milano:201|Napoli:801|Torino:101|Palermo:901|Genova:161|Bologna:401|Firenze:501|Bari:701|Catania:951|Venezia:301|Verona:371|Messina:981|Padova:351|Trieste:341|Brescia:251|Parma:431|Modena:411|Perugia:061|Cagliari:091"),
    postal: "{p}##",
    phones: [
      ["02 #### ####", "+39 02 #### ####"],
      ["06 #### ####", "+39 06 #### ####"],
      ["011 ### ####", "+39 011 ### ####"],
      ["055 ### ####", "+39 055 ### ####"],
      ["3## ### ####", "+39 3## ### ####"],
    ],
    companyWords: L("Aurora|Tirreno|Dolomiti|Etrusca|Laguna|Vesuvio|Toscana|Adriatica|Belvedere|Olimpia|Fenice|Arno"),
    companySuffixes: L("S.r.l.|S.p.A.|S.n.c.|S.a.s.|e Figli|Gruppo"),
    jobs: L("Sviluppatore software|Project manager|Commercialista|Agente di commercio|Infermiera|Insegnante|Ingegnere civile|Responsabile marketing|Analista finanziario|Elettricista|Account manager|Grafico|Data analyst|Direttrice operativa|Avvocato|Farmacista|Addetta alle risorse umane|Architetto"),
  },
  nl_NL: {
    id: "nl_NL",
    label: "Dutch (Netherlands)",
    country: "NL",
    male: L("Daan|Sem|Lucas|Levi|Finn|Milan|Bram|Thijs|Jesse|Ruben|Sander|Joost|Pieter|Wouter|Bas|Maarten|Jeroen|Kees|Gerrit|Hendrik|Stijn|Niels|Tijmen|Koen|Mats"),
    female: L("Emma|Julia|Mila|Tess|Sophie|Zoë|Sara|Anna|Eva|Lotte|Fleur|Sanne|Iris|Femke|Anouk|Marloes|Ingrid|Wilma|Annelies|Esther|Noor|Roos|Lieke|Maaike|Floor"),
    last: L("de Jong|Jansen|de Vries|van den Berg|van Dijk|Bakker|Janssen|Visser|Smit|Meijer|de Boer|Mulder|de Groot|Bos|Vos|Peters|Hendriks|van Leeuwen|Dekker|Brouwer|de Wit|Dijkstra|Smits|de Graaf|van der Meer|Kok|Jacobs|de Haan|Vermeulen|van der Linden"),
    streets: L("Kerkstraat|Dorpsstraat|Molenweg|Schoolstraat|Stationsweg|Julianastraat|Beatrixlaan|Wilhelminaplein|Nieuwstraat|Lindelaan|Prinsengracht|Kanaalweg|Eikenlaan|Zuiderdijk|Bloemstraat|Havenkade|Marktplein|Parallelweg|Veldweg|Rozengracht"),
    streetLine: (n, no) => `${n} ${no}`,
    cities: C("Amsterdam:10|Rotterdam:30|Den Haag:25|Utrecht:35|Eindhoven:56|Groningen:97|Tilburg:50|Almere:13|Breda:48|Nijmegen:65|Haarlem:20|Arnhem:68|Enschede:75|Maastricht:62|Leiden:23|Zwolle:80|Delft:26|Leeuwarden:89|Alkmaar:18|Amersfoort:38"),
    postal: "{p}## AA",
    phones: [
      ["020 ### ####", "+31 20 ### ####"],
      ["010 ### ####", "+31 10 ### ####"],
      ["030 ### ####", "+31 30 ### ####"],
      ["070 ### ####", "+31 70 ### ####"],
      ["06 ########", "+31 6 ########"],
    ],
    companyWords: L("Polder|Noordzee|Tulpen|Windkracht|Delta|Oranje|Hollandia|Kade|Duinzicht|Molenaar|Lage Landen|Zeeland"),
    companySuffixes: L("B.V.|N.V.|V.O.F.|& Zonen|Groep"),
    jobs: L("Softwareontwikkelaar|Projectleider|Boekhouder|Accountmanager|Verpleegkundige|Leraar basisonderwijs|Civiel ingenieur|Marketingmedewerker|Financieel analist|Elektricien|Klantadviseur|Grafisch ontwerper|Data-analist|Operationeel manager|Jurist|Apotheker|HR-adviseur|Timmerman"),
  },
};

export const LOCALE_IDS = Object.keys(LOCALES) as LocaleId[];

/** [ISO code, English name] for the "Country" column's random mode. */
export const COUNTRIES: [string, string][] = C(
  "DE:Germany|AT:Austria|CH:Switzerland|US:United States|CA:Canada|GB:United Kingdom|IE:Ireland|FR:France|BE:Belgium|LU:Luxembourg|NL:Netherlands|ES:Spain|PT:Portugal|IT:Italy|DK:Denmark|SE:Sweden|NO:Norway|FI:Finland|PL:Poland|CZ:Czechia|HU:Hungary|GR:Greece|AU:Australia|NZ:New Zealand|JP:Japan|KR:South Korea|IN:India|BR:Brazil|MX:Mexico|AR:Argentina|ZA:South Africa|EG:Egypt",
);

/** Classic lorem-ipsum vocabulary (public-domain filler text). */
export const LOREM = L(
  "lorem|ipsum|dolor|sit|amet|consectetur|adipiscing|elit|sed|do|eiusmod|tempor|incididunt|ut|labore|et|dolore|magna|aliqua|enim|ad|minim|veniam|quis|nostrud|exercitation|ullamco|laboris|nisi|aliquip|ex|ea|commodo|consequat|duis|aute|irure|in|reprehenderit|voluptate|velit|esse|cillum|fugiat|nulla|pariatur|excepteur|sint|occaecat|cupidatat|non|proident|sunt|culpa|qui|officia|deserunt|mollit|anim|id|est|laborum",
);
