/**
 * Explicit Hindi cardinal lexicon, including every irregular form through 100.
 * Spelling cross-check: NIT Hamirpur Hindi Language Cell's counting reference;
 * accepted spelling variants are separate aliases, never fuzzy replacements.
 */
export const HINDI_NUMBER_WORDS: readonly string[] = Object.freeze([
  'शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ',
  'दस', 'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस',
  'बीस', 'इक्कीस', 'बाईस', 'तेईस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताईस', 'अट्ठाईस', 'उनतीस',
  'तीस', 'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अड़तीस', 'उनतालीस',
  'चालीस', 'इकतालीस', 'बयालीस', 'तैंतालीस', 'चवालीस', 'पैंतालीस', 'छियालीस', 'सैंतालीस', 'अड़तालीस', 'उनचास',
  'पचास', 'इक्यावन', 'बावन', 'तिरपन', 'चौवन', 'पचपन', 'छप्पन', 'सत्तावन', 'अट्ठावन', 'उनसठ',
  'साठ', 'इकसठ', 'बासठ', 'तिरसठ', 'चौंसठ', 'पैंसठ', 'छियासठ', 'सड़सठ', 'अड़सठ', 'उनहत्तर',
  'सत्तर', 'इकहत्तर', 'बहत्तर', 'तिहत्तर', 'चौहत्तर', 'पचहत्तर', 'छिहत्तर', 'सतहत्तर', 'अठहत्तर', 'उन्नासी',
  'अस्सी', 'इक्यासी', 'बयासी', 'तिरासी', 'चौरासी', 'पचासी', 'छियासी', 'सतासी', 'अठासी', 'नवासी',
  'नब्बे', 'इक्यानवे', 'बानवे', 'तिरानवे', 'चौरानवे', 'पचानवे', 'छियानवे', 'सत्तानवे', 'अट्ठानवे', 'निन्यानवे',
  'सौ',
]);

/** Space-separated alternatives for each exact number; not substring patterns. */
export const ROMAN_NUMBER_ALIASES: readonly string[] = Object.freeze([
  'shunya shoony shoonya zero', 'ek', 'do', 'teen tin', 'chaar char', 'paanch panch', 'chhah chhe chhah', 'saat sat', 'aath ath', 'nau',
  'das', 'gyarah gyaarah', 'barah baarah', 'terah', 'chaudah chaudha chauda', 'pandrah pandra', 'solah', 'satrah', 'atharah athara', 'unnees unnis',
  'bees bis', 'ikkees ikkis', 'baees baais bais', 'teis teees', 'chaubees chaubis', 'pachchees pachchis pachis', 'chhabbees chhabbis', 'sattais sattaaees', 'atthais atthaees', 'untees untis',
  'tees tis', 'iktees iktis', 'battees battis', 'taintees taintis', 'chauntees chauntis', 'paintees paintis', 'chhattees chhattis', 'saintees saintis', 'adtees adtis artees artis', 'untalees untalis',
  'chalees chalis', 'iktalees iktalis ektaalis', 'bayalees bayalis', 'taintalees taintalis', 'chavalees chavalis', 'paintalees paintalis', 'chhiyalees chhiyalis', 'saintalees saintalis', 'adtalees adtalis artalis', 'unchas unchaas',
  'pachas pachaas', 'ikyavan ikyaavan ikyawan', 'bavan baavan bawan', 'tirpan tirepan', 'chauvan chauwan chauban', 'pachpan', 'chhappan chappan', 'sattavan sattawan satavan', 'atthavan atthawan athavan', 'unsath unsaath',
  'sath saath', 'iksath iksaath', 'baasath basath', 'tirsath tirsaath', 'chaunsath chaunsaath', 'painsath painsaath', 'chhiyasath chhiyasaath', 'sadsath sarsath', 'adsath arsath', 'unhattar',
  'sattar satar', 'ikhattar ikahattar', 'bahattar', 'tihattar', 'chauhattar', 'pachhattar', 'chhihattar', 'satahattar sathattar', 'athhattar athahattar', 'unnasi unaasi',
  'assi assee asi', 'ikyasi ikyaasi', 'bayasi bayaasi', 'tirasi tiraasi', 'chaurasi chauraasi', 'pachasi pachaasi', 'chhiyasi chhiyaasi', 'satasi sataasi', 'athasi athaasi', 'navasi navaasi',
  'nabbe nabbay nabe nabbey', 'ikyanve ikyaanve ikyanwe', 'baanve banve banwe', 'tiranve tiraanve', 'chauranve chauraanve', 'pachanve pachaanve', 'chhiyanve chhiyaanve', 'sattanve sattaanve', 'atthanve atthaanve', 'ninyanve ninyaanve',
  'sau sow',
]);

export const DEVANAGARI_NUMBER_ALIASES: Readonly<Record<number, readonly string[]>> = Object.freeze({
  0: ['शुन्य', 'जीरो'], 5: ['पांच'], 6: ['छः', 'छै', 'छे'], 15: ['पन्द्रह'], 18: ['अट्ठारह'],
  19: ['उन्निस'], 27: ['सत्ताइस'], 28: ['अट्ठाइस'], 29: ['उन्तीस'], 31: ['इक्तीस'], 36: ['छ्त्तीस'],
  44: ['चौंतालीस'], 46: ['छयालीस'], 51: ['इक्याबन', 'इक्कावन'], 53: ['तिरेपन'], 54: ['चौबन'],
  57: ['सतावन'], 58: ['अटावन'], 59: ['उनसाठ'], 65: ['पैसठ'],
  79: ['उनासी'], 80: ['असी', 'आसी'], 90: ['नबे', 'नभे', 'नभभे', 'नब्वे'], 91: ['इक्यानबे'], 97: ['सतानवे'], 98: ['अटानवे'],
});
