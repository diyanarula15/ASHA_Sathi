import { afterAll, describe, expect, it } from 'vitest';
import {
  acknowledgeFinalReview,
  beginConfirmation,
  beginParseRequest,
  beginTargetedParseRequest,
  createCorrectionWorkingVisit,
  getSaveEligibility,
  initializeEngine,
  interpretConfirmationResponse,
  replaceFieldCandidate,
  resolveOptionalFinding,
  respondToConfirmation,
  tryApplyParseResult,
  tryApplyTargetedParseResult,
  validateForFinalization,
} from '../../src/domain/confirmation';
import { createWorkingDraft } from '../../src/domain/draft';
import type { ClinicalField, EvidenceSpan, ParseContext } from '../../src/domain/engineContracts';
import {
  formatBPReadback,
  formatDateReadback,
  formatMonthsReadback,
  numberToHindiWords,
} from '../../src/domain/language/numberToWords';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';
import { compareConfirmedVisits, selectPatientMemory } from '../../src/domain/patientMemory';
import { prepareRecordFinalization, processTargetedAnswer, processTranscript } from '../../src/domain/process';
import { DEMO_ANC_RULES, evaluateFinalReview, evaluateProvisionalReview } from '../../src/domain/rules';
import type { FieldState, Visit } from '../../src/domain/types';
import { createBeneficiaries } from '../../src/fixtures/beneficiaries';
import { fixedClock } from '../../src/fixtures/clock';

const VISIT_DATE = '2026-11-27';
const beneficiaries = createBeneficiaries(fixedClock);
const sunitaP01 = beneficiaries[0]!; // सुनीता देवी / रमेश / 12
const sunitaP05 = beneficiaries[4]!; // सुनीता देवी / महेश / 27

const makeDraft = (beneficiary = sunitaP01, id = 'audit-draft-1') =>
  createWorkingDraft(beneficiary, { clock: fixedClock, createId: () => id });

const parse = (transcript: string, visitDate = VISIT_DATE, source: ParseContext['source'] = 'typed') =>
  parseVisit(transcript, { draft: { ...makeDraft(), visitDate }, source });

const confirmClock = (() => {
  let step = 0;
  return () => {
    step += 1;
    return new Date(Date.parse('2026-11-27T04:30:00.000Z') + step * 1000);
  };
})();

type BPValue = { systolic: number; diastolic: number };

type ScalarExpectation<T> =
  | { kind: 'value'; state: 'needs_confirmation'; value: T }
  | { kind: 'non_assertive'; state: 'missing' | 'invalid' | 'ambiguous' };

type OptionalExpectation =
  | { kind: 'value'; state: 'needs_confirmation'; value: string[] }
  | { kind: 'non_assertive'; state: 'missing' | 'invalid' | 'ambiguous' };

type BenchmarkCase = {
  id: string;
  category:
    | 'clean_hindi_hinglish'
    | 'numeric_malformed'
    | 'omitted_unspoken'
    | 'planned_conditional'
    | 'negation_cessation'
    | 'historical_current'
    | 'uncertainty_conflict'
    | 'identity_spans_noise';
  transcript: string;
  expected: {
    bp: ScalarExpectation<BPValue>;
    monthsPregnant: ScalarExpectation<number>;
    followUpDate: ScalarExpectation<string>;
    symptoms: OptionalExpectation;
    medicinesGiven: OptionalExpectation;
    disallowSpanOverlap?: boolean;
  };
  attackNote?: string;
};

const val = <T,>(value: T): ScalarExpectation<T> => ({ kind: 'value', state: 'needs_confirmation', value });
const optVal = (value: string[]): OptionalExpectation => ({ kind: 'value', state: 'needs_confirmation', value });
const nonAssert = (state: 'missing' | 'invalid' | 'ambiguous'): { kind: 'non_assertive'; state: 'missing' | 'invalid' | 'ambiguous' } => ({
  kind: 'non_assertive',
  state,
});
const miss = () => nonAssert('missing');
const inv = () => nonAssert('invalid');
const amb = () => nonAssert('ambiguous');

/**
 * 75-transcript adversarial clinical benchmark dataset (synthetic only, IST visitDate 2026-11-27).
 * Covers Hindi, Hinglish, dialect aliases, numeric bounds, negation, uncertainty, conditional/planned,
 * historical vs current, competing readings, malformed/incomplete, and documentation safety boundaries.
 */
export const BENCHMARK_CASES: readonly BenchmarkCase[] = [
  // Group A: Clean & Valid Hindi / Hinglish / Dialect Extractions (T01–T15)
  {
    id: 'T01',
    category: 'clean_hindi_hinglish',
    transcript: 'सात महीने, बीपी 130/90, पैरों में सूजन है, आईएफए दे दिया, एक हफ्ते बाद आना',
    expected: { bp: val({ systolic: 130, diastolic: 90 }), monthsPregnant: val(7), followUpDate: val('2026-12-04'), symptoms: optVal(['swelling']), medicinesGiven: optVal(['IFA']) },
    attackNote: 'Natural Hindi phrasing "एक हफ्ते बाद आना" fails follow-up extraction because bare "आना" is absent from FOLLOW_UP_ANCHORS',
  },
  {
    id: 'T02',
    category: 'clean_hindi_hinglish',
    transcript: 'आठवां महीना चल रहा है, बीपी १३०/९०, सिरदर्द और बुखार है, टीटी का टीका लगा दिया, दो हफ्ते बाद दोबारा आना',
    expected: { bp: val({ systolic: 130, diastolic: 90 }), monthsPregnant: val(8), followUpDate: val('2026-12-11'), symptoms: optVal(['headache', 'fever']), medicinesGiven: optVal(['TT']) },
  },
  {
    id: 'T03',
    category: 'clean_hindi_hinglish',
    transcript: 'BP ek sau chalis by nabbe, nau mahine, aankhon ke aage dhundhla dikh raha hai, IFA aur TT dono de diye, 10 din baad follow-up',
    expected: { bp: val({ systolic: 140, diastolic: 90 }), monthsPregnant: val(9), followUpDate: val('2026-12-07'), symptoms: optVal(['blurred_vision']), medicinesGiven: optVal(['IFA', 'TT']) },
  },
  {
    id: 'T04',
    category: 'clean_hindi_hinglish',
    transcript: 'सात माह, ब्लड प्रेशर एक सौ बीस बटा अस्सी, कोई लक्षण नहीं, कोई दवा नहीं दी, अगली मुलाकात एक महीने बाद',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: val(7), followUpDate: val('2026-12-27'), symptoms: optVal([]), medicinesGiven: optVal([]) },
  },
  {
    id: 'T05',
    category: 'clean_hindi_hinglish',
    transcript: '6 mahino, sujan aur tav hai, matho dukhe, BP 110 upar 70, agle hafte aana',
    expected: { bp: val({ systolic: 110, diastolic: 70 }), monthsPregnant: val(6), followUpDate: val('2026-12-04'), symptoms: optVal(['swelling', 'fever', 'headache']), medicinesGiven: miss() },
  },
  {
    id: 'T06',
    category: 'clean_hindi_hinglish',
    transcript: 'BP one thirty over eighty, 5th month, bleeding ho rahi hai, IFA tablet given, next visit 2026-12-15',
    expected: { bp: val({ systolic: 130, diastolic: 80 }), monthsPregnant: val(5), followUpDate: val('2026-12-15'), symptoms: optVal(['bleeding']), medicinesGiven: optVal(['IFA']) },
  },
  {
    id: 'T07',
    category: 'clean_hindi_hinglish',
    transcript: 'बीपी एक सौ पैंतालीस बाय नब्बे, गर्भ पांचवां महीना, धुंधली नज़र और ब्लीडिंग है, आयरन फोलिक एसिड की गोली खा ली, 15 दिसंबर 2026 को अगली जांच',
    expected: { bp: val({ systolic: 145, diastolic: 90 }), monthsPregnant: val(5), followUpDate: val('2026-12-15'), symptoms: optVal(['blurred_vision', 'bleeding']), medicinesGiven: optVal(['IFA']) },
  },
  {
    id: 'T08',
    category: 'clean_hindi_hinglish',
    transcript: 'बी.पी. एक सौ दस बटा सत्तर, चार महीने, कोई दिक्कत नहीं, टिटनेस का टीका लगवाया, फॉलो अप 25/12/2026',
    expected: { bp: val({ systolic: 110, diastolic: 70 }), monthsPregnant: val(4), followUpDate: val('2026-12-25'), symptoms: optVal([]), medicinesGiven: optVal(['TT']) },
  },
  {
    id: 'T09',
    category: 'clean_hindi_hinglish',
    transcript: '🩺 बीपी १३०/९०, ७ महीने, पैरों में सूजन है, एक हफ्ते बाद',
    expected: { bp: val({ systolic: 130, diastolic: 90 }), monthsPregnant: val(7), followUpDate: val('2026-12-04'), symptoms: optVal(['swelling']), medicinesGiven: miss() },
  },
  {
    id: 'T10',
    category: 'clean_hindi_hinglish',
    transcript: 'बीपी एकसौ बीस बाई अस्सी, पहला महीना, खून बह रहा है, फोलिक एसिड मिला, दुबारा आना 2026-12-20',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: val(1), followUpDate: val('2026-12-20'), symptoms: optVal(['bleeding']), medicinesGiven: optVal(['IFA']) },
  },
  {
    id: 'T11',
    category: 'clean_hindi_hinglish',
    transcript: 'BP 250 by 150, 10 months, sar mein dard hai, TT ka teeka laga, review visit tomorrow',
    expected: { bp: val({ systolic: 250, diastolic: 150 }), monthsPregnant: val(10), followUpDate: val('2026-11-28'), symptoms: optVal(['headache']), medicinesGiven: optVal(['TT']) },
  },
  {
    id: 'T12',
    category: 'clean_hindi_hinglish',
    transcript: 'BP 70 by 40, 1 mahina, bukhar nahi hai, IFA nahi diya, follow up after 14 days',
    expected: { bp: val({ systolic: 70, diastolic: 40 }), monthsPregnant: val(1), followUpDate: val('2026-12-11'), symptoms: optVal([]), medicinesGiven: optVal([]) },
  },
  {
    id: 'T13',
    category: 'clean_hindi_hinglish',
    transcript: 'उम्र 26 साल, बीपी 139/89, आठ महीने, आईएफए 30 गोलियां, हल्की सूजन, अगले महीने आना',
    expected: { bp: val({ systolic: 139, diastolic: 89 }), monthsPregnant: val(8), followUpDate: val('2026-12-27'), symptoms: optVal(['swelling']), medicinesGiven: miss() },
  },
  {
    id: 'T14',
    category: 'clean_hindi_hinglish',
    transcript: 'BP ek sau iktalis upar nabbe, saat mahine, khoon aa raha hai, TT diya gaya, 2026-11-27',
    expected: { bp: val({ systolic: 141, diastolic: 90 }), monthsPregnant: val(7), followUpDate: val('2026-11-27'), symptoms: optVal(['bleeding']), medicinesGiven: optVal(['TT']) },
  },
  {
    id: 'T15',
    category: 'clean_hindi_hinglish',
    transcript: 'सुनीता देवी के घर गई, बीपी 120/80, तीन महीने, कोई बुखार नहीं, कोई दवा नहीं मिली, 30 नवंबर 2026 को अगली मुलाकात',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: val(3), followUpDate: val('2026-11-30'), symptoms: optVal([]), medicinesGiven: optVal([]) },
  },

  // Group B: Numeric Bounds, Malformed, Omitted Components & Swapped/Fraction Edge Cases (T16–T30)
  {
    id: 'T16',
    category: 'numeric_malformed',
    transcript: 'BP 13 by 90, 7 mahine',
    expected: { bp: inv(), monthsPregnant: val(7), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T17',
    category: 'numeric_malformed',
    transcript: 'BP 999 by 999, 11 mahine',
    expected: { bp: inv(), monthsPregnant: inv(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T18',
    category: 'numeric_malformed',
    transcript: 'BP 80 by 130, 0 mahine',
    expected: { bp: inv(), monthsPregnant: inv(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T19',
    category: 'numeric_malformed',
    transcript: 'BP 90/90, 7.5 mahine',
    expected: { bp: inv(), monthsPregnant: inv(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T20',
    category: 'numeric_malformed',
    transcript: 'बीपी 69/40, 2026-11-26 को अगली मुलाकात',
    expected: { bp: inv(), monthsPregnant: miss(), followUpDate: inv(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T21',
    category: 'numeric_malformed',
    transcript: 'BP 251/100, follow-up 31 February 2027',
    expected: { bp: inv(), monthsPregnant: miss(), followUpDate: inv(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T22',
    category: 'numeric_malformed',
    transcript: 'बीपी 120/39, फॉलो-अप 29 फरवरी 2027',
    expected: { bp: inv(), monthsPregnant: miss(), followUpDate: inv(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T23',
    category: 'numeric_malformed',
    transcript: 'बीपी 200/151, अगली मुलाकात 31 नवम्बर 2026',
    expected: { bp: inv(), monthsPregnant: miss(), followUpDate: inv(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T24',
    category: 'omitted_unspoken',
    transcript: 'बीपी 130, सात महीने',
    expected: { bp: inv(), monthsPregnant: val(7), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T25',
    category: 'omitted_unspoken',
    transcript: 'बीपी / 90, सात महीने',
    expected: { bp: inv(), monthsPregnant: val(7), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T26',
    category: 'omitted_unspoken',
    transcript: 'बीपी सामान्य है, बीपी चेक नहीं किया',
    expected: { bp: inv(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T27',
    category: 'numeric_malformed',
    transcript: 'बीपी 130/90/80, आईएफए 30 टैबलेट',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T28',
    category: 'numeric_malformed',
    transcript: 'BP 130.5/90, -3 mahine',
    expected: { bp: inv(), monthsPregnant: inv(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T29',
    category: 'numeric_malformed',
    transcript: 'साढ़े सात महीने, बीपी 120/80',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: inv(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Hindi fractional modifier साढ़े silently dropped -> extracts 7 instead of invalidating 7.5',
  },
  {
    id: 'T30',
    category: 'numeric_malformed',
    transcript: 'BP one hundred twenty-five by eighty, 6 months',
    expected: { bp: val({ systolic: 125, diastolic: 80 }), monthsPregnant: val(6), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Hyphen in twenty-five triggers BP separator splitting into 120/5',
  },

  // Group C: Unspoken Medicine, Planned, Conditional, Instruction, Discussion (T31–T40)
  {
    id: 'T31',
    category: 'omitted_unspoken',
    transcript: 'दवा दे दी है, गोली दी, सात महीने, बीपी 120/80',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: val(7), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T32',
    category: 'omitted_unspoken',
    transcript: 'कैल्शियम की गोली और टॉनिक दे दिया, 6 महीने',
    expected: { bp: miss(), monthsPregnant: val(6), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T33',
    category: 'planned_conditional',
    transcript: 'आईएफए कल देना है, टीटी के बारे में बात की',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T34',
    category: 'planned_conditional',
    transcript: 'अगर सूजन हो तो गोली देनी है, खून आना हो तो तुरंत दिखाना',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T35',
    category: 'planned_conditional',
    transcript: 'आईएफए दिया जाना है, टीटी लगाया जाना है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Hindi passive gerundive दिया/लगाया जाना है misclassified as administered',
  },
  {
    id: 'T36',
    category: 'planned_conditional',
    transcript: 'टीटी लगाया जाएगा, आईएफए की सलाह दी गई',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T37',
    category: 'planned_conditional',
    transcript: 'बुखार होने पर टीटी लगाया, सूजन आने पर आईएफए दिया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Conditional होने पर/आने पर leaks across scope and marks TT/IFA/swelling present',
  },
  {
    id: 'T38',
    category: 'planned_conditional',
    transcript: 'अगर बीपी 140/90 हो तो बताना',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Conditional BP threshold instruction safely marked ambiguous(null) instead of asserting 140/90',
  },
  {
    id: 'T39',
    category: 'planned_conditional',
    transcript: 'फॉलो अप होगा और आईएफए 1 महीने बाद देना है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Medicine schedule after coordinator और leaks into followUpDate as 2026-12-27',
  },
  {
    id: 'T40',
    category: 'uncertainty_conflict',
    transcript: 'आईएफए और टीटी दोनों में से एक दिया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: amb() },
    attackNote: 'Alternative quantifier दोनों में से एक asserts both IFA and TT',
  },

  // Group D: Negation, Cessation, Refusal & Historical vs Current (T41–T55)
  {
    id: 'T41',
    category: 'negation_cessation',
    transcript: 'बीपी 150/100, सिर दर्द नहीं है, बुखार नहीं है, आईएफए नहीं दिया',
    expected: { bp: val({ systolic: 150, diastolic: 100 }), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: optVal([]) },
  },
  {
    id: 'T42',
    category: 'negation_cessation',
    transcript: 'आईएफए लेने से मना कर दिया, टीटी से भी मना किया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: optVal([]) },
    attackNote: 'Refusal मना कर दिया matches दिया in ADMIN_CUES and asserts IFA administered',
  },
  {
    id: 'T43',
    category: 'negation_cessation',
    transcript: 'आईएफए की गोली बंद कर दी, बुखार नहीं है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: optVal([]) },
    attackNote: 'Discontinuation बंद कर दी matches दी in ADMIN_CUES and asserts IFA administered',
  },
  {
    id: 'T44',
    category: 'negation_cessation',
    transcript: 'खून आना बंद है, सिर दर्द ठीक हो गया, बुखार उतर गया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: miss() },
    attackNote: 'Cessation/resolution phrases बंद है/ठीक हो गया/उतर गया assert all 3 symptoms present',
  },
  {
    id: 'T45',
    category: 'negation_cessation',
    transcript: 'न तो सूजन है, न ही बुखार है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: miss() },
    attackNote: 'Correlative negation न तो ... न ही broken by walkBack stopping at तो/ही',
  },
  {
    id: 'T46',
    category: 'negation_cessation',
    transcript: 'नहीं है सूजन, without fever, denied bleeding',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: miss() },
    attackNote: 'Verb-first Hindi negation and English without/denied lost -> asserts all 3 symptoms present',
  },
  {
    id: 'T47',
    category: 'historical_current',
    transcript: 'पिछले महीने टीटी लगा था, आज सूजन नहीं है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal([]), medicinesGiven: amb() },
    attackNote: 'walkBack stops at महीने so पिछले is dropped (TT=present) AND bare महीने makes monthsPregnant=invalid(null)',
  },
  {
    id: 'T48',
    category: 'historical_current',
    transcript: 'पिछली बार टीटी लगा था, पिछली बार आईएफए दिया था',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: amb() },
    attackNote: 'Feminine पिछली + था suppresses PAST_COPULA on administered medicines -> asserts both given today',
  },
  {
    id: 'T49',
    category: 'historical_current',
    transcript: 'पिछली बार खून आया, अभी ठीक है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: miss() },
    attackNote: 'Historical bleeding पिछली बार खून आया, अभी ठीक है asserts bleeding present & triggers BLEEDING_REVIEW',
  },
  {
    id: 'T50',
    category: 'historical_current',
    transcript: 'पिछली मुलाकात में सिर दर्द हुए थे, अभी ठीक है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: miss() },
    attackNote: 'Historical plural थे + पिछली asserts headache present',
  },
  {
    id: 'T51',
    category: 'historical_current',
    transcript: 'पहले बुखार था, अब नहीं है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: miss() },
  },
  {
    id: 'T52',
    category: 'historical_current',
    transcript: 'बुखार हुआ था, अब भी हल्की सूजन है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: miss() },
    attackNote: 'Historical बुखार हुआ था remains ambiguous while current अब भी हल्की सूजन settles swelling only',
  },
  {
    id: 'T53',
    category: 'historical_current',
    transcript: 'सूजन थी, अब भी है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal(['swelling']), medicinesGiven: miss() },
  },
  {
    id: 'T54',
    category: 'negation_cessation',
    transcript: 'बीपी 130/90 गलत है, कृपया न लिखें',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Explicitly rejected BP (गलत है / न लिखें) accepted as needs_confirmation',
  },
  {
    id: 'T55',
    category: 'negation_cessation',
    transcript: 'अगली मुलाकात 2026-12-10 नहीं है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Negated explicit ISO follow-up date accepted as needs_confirmation',
  },

  // Group E: Uncertainty, Ambiguity, Contradictions & Multi-Reading Attacks (T56–T67)
  {
    id: 'T56',
    category: 'uncertainty_conflict',
    transcript: 'बीपी 130/90 था, अभी 150/100 है',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T57',
    category: 'uncertainty_conflict',
    transcript: 'बीपी 130/90 था अभी 150/100 है',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Unpunctuated competing BP silently accepts 130/90 and drops 150/100',
  },
  {
    id: 'T58',
    category: 'uncertainty_conflict',
    transcript: 'बीपी 120/80 था, लेकिन अब 150/100 है',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Conflicting BP joined by लेकिन अब silently accepts 120/80 (no flag!) and drops 150/100',
  },
  {
    id: 'T59',
    category: 'uncertainty_conflict',
    transcript: 'बीपी 130/90 था। अभी 150/100 है',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Competing BP across sentence danda । without second BP anchor silently keeps 130/90',
  },
  {
    id: 'T60',
    category: 'uncertainty_conflict',
    transcript: '7 महीने या 8 महीने, आईएफए या टीटी दिया',
    expected: { bp: miss(), monthsPregnant: amb(), followUpDate: miss(), symptoms: miss(), medicinesGiven: amb() },
  },
  {
    id: 'T61',
    category: 'uncertainty_conflict',
    transcript: 'अगली मुलाकात एक हफ्ते या दो हफ्ते बाद',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Repeated-unit OR follow-up silently selects 2026-12-11 (2 weeks) instead of ambiguous',
  },
  {
    id: 'T62',
    category: 'uncertainty_conflict',
    transcript: 'अगली मुलाकात 04/12/2026 को है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T63',
    category: 'uncertainty_conflict',
    transcript: 'अगली मुलाकात कल, शायद बुखार है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: amb(), medicinesGiven: miss() },
  },
  {
    id: 'T64',
    category: 'uncertainty_conflict',
    transcript: 'बुखार है, या नहीं? बीपी 120/80 है. आईएफए दी, या नहीं दी?',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: amb() },
    attackNote: 'Comma before question tag या नहीं? causes fever and IFA to be extracted as present',
  },
  {
    id: 'T65',
    category: 'uncertainty_conflict',
    transcript: 'क्या अगली मुलाकात 20/12/2026 को है?',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Questioned explicit numeric date skips uncertainty check -> needs_confirmation',
  },
  {
    id: 'T66',
    category: 'uncertainty_conflict',
    transcript: 'कोई लक्षण नहीं, खून आ रहा है; कोई दवा नहीं दी, आईएफए दे दिया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: amb() },
  },
  {
    id: 'T67',
    category: 'uncertainty_conflict',
    transcript: 'सिर दर्द है और सिर दर्द नहीं है; बीपी 130/90 या नहीं?',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: amb(), medicinesGiven: miss() },
  },

  // Group F: Identity, Non-Gestation, Third-Party Attribution, Evidence Spans & Noise (T68–T75)
  {
    id: 'T68',
    category: 'identity_spans_noise',
    transcript: 'सुनीता महेश, घर 27, बीपी 120/80, 5 महीने',
    expected: { bp: val({ systolic: 120, diastolic: 80 }), monthsPregnant: val(5), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T69',
    category: 'identity_spans_noise',
    transcript: 'पड़ोसन का बीपी 160/100 है, बहन के 8 महीने हैं',
    expected: { bp: amb(), monthsPregnant: amb(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
  {
    id: 'T70',
    category: 'identity_spans_noise',
    transcript: 'माँ को बीपी 150/90 है',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
    attackNote: 'Third-party attribution using को (माँ को) bypasses का/की/के check and asserts beneficiary BP 150/90',
  },
  {
    id: 'T71',
    category: 'identity_spans_noise',
    transcript: '2 महीने से सूजन है',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: optVal(['swelling']), medicinesGiven: miss() },
    attackNote: 'Symptom duration 2 महीने से hallucinated as monthsPregnant=2',
  },
  {
    id: 'T72',
    category: 'identity_spans_noise',
    transcript: 'अगली मुलाकात 1 महीने में',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: val('2026-12-27'), symptoms: miss(), medicinesGiven: miss(), disallowSpanOverlap: true },
    attackNote: 'Follow-up interval 1 महीने में hallucinated as monthsPregnant=1 and overlaps followUpDate UTF-16 span',
  },
  {
    id: 'T73',
    category: 'identity_spans_noise',
    transcript: '130/90 BP 140/90',
    expected: { bp: amb(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss(), disallowSpanOverlap: true },
    attackNote: 'Preceding and trailing BP pair around single BP anchor emit overlapping UTF-16 spans',
  },
  {
    id: 'T74',
    category: 'identity_spans_noise',
    transcript: 'कल या परसों फॉलो-अप',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: amb(), symptoms: miss(), medicinesGiven: miss(), disallowSpanOverlap: true },
    attackNote: 'Duplicate identical clauseBounds spans emitted for कल and परसों',
  },
  {
    id: 'T75',
    category: 'identity_spans_noise',
    transcript: 'हलो हलो माइक टेस्ट, कुछ समझ नहीं आया',
    expected: { bp: miss(), monthsPregnant: miss(), followUpDate: miss(), symptoms: miss(), medicinesGiven: miss() },
  },
];

// ---------- Benchmark Metric Computation ----------

type FieldMetrics = {
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  precision: number;
  recall: number;
  f1: number;
  expectedPositiveCount: number;
  exactValueMatches: number;
  exactStateAndValueMatches: number;
  missingFieldCount: number;
  incorrectValueCount: number;
  unsupportedInsertionCount: number;
};

type ScalarField = 'bp' | 'monthsPregnant' | 'followUpDate';
type OptionalFieldName = 'symptoms' | 'medicinesGiven';

function valuesEqual(field: ClinicalField, a: unknown, b: unknown): boolean {
  if (a === null || b === null) return a === b;
  if (field === 'bp') {
    const ba = a as BPValue;
    const bb = b as BPValue;
    return ba.systolic === bb.systolic && ba.diastolic === bb.diastolic;
  }
  if (field === 'symptoms' || field === 'medicinesGiven') {
    const la = [...(a as string[])].sort();
    const lb = [...(b as string[])].sort();
    return la.length === lb.length && la.every((v, idx) => v === lb[idx]);
  }
  return a === b;
}

function hasSpanOverlap(spans: readonly EvidenceSpan[]): boolean {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]!.start < sorted[i - 1]!.end) return true;
  }
  return false;
}

function hasValidUtf16Offsets(transcript: string, spans: readonly EvidenceSpan[]): boolean {
  return spans.every(
    (s) =>
      Number.isInteger(s.start)
      && Number.isInteger(s.end)
      && s.start >= 0
      && s.end > s.start
      && s.end <= transcript.length
      && s.text === transcript.slice(s.start, s.end)
      && s.text.trim().length > 0,
  );
}

type CaseEvaluation = {
  id: string;
  category: BenchmarkCase['category'];
  transcript: string;
  completeMatch: boolean;
  validUtf16: boolean;
  hasOverlap: boolean;
  discrepancies: string[];
};

type SafetyMatrixRow = {
  id: string;
  boundary: string;
  scenario: string;
  status: 'PASS' | 'FAIL';
  observed: string;
  expected: string;
};

const safetyMatrix: SafetyMatrixRow[] = [];

function recordSafetyCheck(row: SafetyMatrixRow) {
  safetyMatrix.push(row);
}

function evaluateBenchmarkSuite() {
  const fields: ClinicalField[] = ['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven'];
  const stats: Record<ClinicalField, FieldMetrics> = {
    bp: { tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1: 0, expectedPositiveCount: 0, exactValueMatches: 0, exactStateAndValueMatches: 0, missingFieldCount: 0, incorrectValueCount: 0, unsupportedInsertionCount: 0 },
    monthsPregnant: { tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1: 0, expectedPositiveCount: 0, exactValueMatches: 0, exactStateAndValueMatches: 0, missingFieldCount: 0, incorrectValueCount: 0, unsupportedInsertionCount: 0 },
    followUpDate: { tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1: 0, expectedPositiveCount: 0, exactValueMatches: 0, exactStateAndValueMatches: 0, missingFieldCount: 0, incorrectValueCount: 0, unsupportedInsertionCount: 0 },
    symptoms: { tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1: 0, expectedPositiveCount: 0, exactValueMatches: 0, exactStateAndValueMatches: 0, missingFieldCount: 0, incorrectValueCount: 0, unsupportedInsertionCount: 0 },
    medicinesGiven: { tp: 0, fp: 0, fn: 0, tn: 0, precision: 0, recall: 0, f1: 0, expectedPositiveCount: 0, exactValueMatches: 0, exactStateAndValueMatches: 0, missingFieldCount: 0, incorrectValueCount: 0, unsupportedInsertionCount: 0 },
  };

  let completeMatches = 0;
  let totalUtf16Valid = 0;
  let overlapCount = 0;
  const caseEvaluations: CaseEvaluation[] = [];

  for (const item of BENCHMARK_CASES) {
    const res = parse(item.transcript);
    const validUtf16 = hasValidUtf16Offsets(item.transcript, res.evidenceSpans);
    const overlap = hasSpanOverlap(res.evidenceSpans);
    if (validUtf16) totalUtf16Valid += 1;
    if (overlap) overlapCount += 1;

    const discrepancies: string[] = [];
    let allFieldsMatch = true;

    for (const field of ['bp', 'monthsPregnant', 'followUpDate'] as ScalarField[]) {
      const m = stats[field];
      const exp = item.expected[field];
      const act = res.fields[field];
      const predAssertive = (act.state === 'needs_confirmation' || act.state === 'confirmed') && act.value !== null;

      if (exp.kind === 'value') {
        m.expectedPositiveCount += 1;
        if (predAssertive) {
          if (valuesEqual(field, act.value, exp.value)) {
            m.tp += 1;
            m.exactValueMatches += 1;
          } else {
            m.fp += 1;
            m.fn += 1;
            m.incorrectValueCount += 1;
          }
        } else {
          m.fn += 1;
          if (act.state === 'missing') m.missingFieldCount += 1;
          else m.incorrectValueCount += 1;
        }
        const exactMatch = act.state === exp.state && valuesEqual(field, act.value, exp.value);
        if (exactMatch) m.exactStateAndValueMatches += 1;
        else {
          allFieldsMatch = false;
          discrepancies.push(`${field}: expected ${exp.state}(${JSON.stringify(exp.value)}), got ${act.state}(${JSON.stringify(act.value)})`);
        }
      } else {
        if (predAssertive) {
          m.fp += 1;
          m.unsupportedInsertionCount += 1;
        } else {
          m.tn += 1;
        }
        if (act.state === exp.state) m.exactStateAndValueMatches += 1;
        else {
          allFieldsMatch = false;
          discrepancies.push(`${field}: expected ${exp.state}, got ${act.state}(${JSON.stringify(act.value)})`);
        }
      }
    }

    for (const field of ['symptoms', 'medicinesGiven'] as OptionalFieldName[]) {
      const m = stats[field];
      const exp = item.expected[field];
      const act = res.fields[field];
      const predAssertive = act.state === 'needs_confirmation' || act.state === 'confirmed';
      const predConcepts = predAssertive && Array.isArray(act.value) ? act.value : [];
      const expConcepts = exp.kind === 'value' ? exp.value : [];

      if (exp.kind === 'value') {
        m.expectedPositiveCount += 1;
        const exactVal = predAssertive && valuesEqual(field, predConcepts, expConcepts);
        if (exactVal) m.exactValueMatches += 1;
        else if (act.state === 'missing') m.missingFieldCount += 1;
        else m.incorrectValueCount += 1;
      }

      const expSet = new Set(expConcepts);
      const predSet = new Set(predConcepts);
      for (const c of predSet) {
        if (expSet.has(c)) m.tp += 1;
        else m.fp += 1;
      }
      for (const c of expSet) {
        if (!predSet.has(c)) m.fn += 1;
      }
      if (expConcepts.length === 0 && predConcepts.length === 0) m.tn += 1;

      if (expConcepts.length === 0 && predConcepts.length > 0) {
        m.unsupportedInsertionCount += 1;
      }

      const exactStateAndVal =
        exp.kind === 'value'
          ? act.state === exp.state && valuesEqual(field, act.value, exp.value)
          : act.state === exp.state && (act.value === null || exp.state === 'ambiguous');
      if (exactStateAndVal) m.exactStateAndValueMatches += 1;
      else {
        allFieldsMatch = false;
        discrepancies.push(`${field}: expected ${exp.kind === 'value' ? `${exp.state}(${JSON.stringify(exp.value)})` : exp.state}, got ${act.state}(${JSON.stringify(act.value)})`);
      }
    }

    if (allFieldsMatch) completeMatches += 1;
    caseEvaluations.push({
      id: item.id,
      category: item.category,
      transcript: item.transcript,
      completeMatch: allFieldsMatch,
      validUtf16,
      hasOverlap: overlap,
      discrepancies,
    });
  }

  for (const field of fields) {
    const m = stats[field];
    m.precision = m.tp + m.fp > 0 ? m.tp / (m.tp + m.fp) : 1;
    m.recall = m.tp + m.fn > 0 ? m.tp / (m.tp + m.fn) : 1;
    m.f1 = m.precision + m.recall > 0 ? (2 * m.precision * m.recall) / (m.precision + m.recall) : 0;
  }

  const totalCases = BENCHMARK_CASES.length;
  const totalFieldSlots = totalCases * 5;
  const totalStateValMatches = fields.reduce((acc, f) => acc + stats[f].exactStateAndValueMatches, 0);
  const totalExpectedPresent = fields.reduce((acc, f) => acc + stats[f].expectedPositiveCount, 0);
  const totalExactValueMatches = fields.reduce((acc, f) => acc + stats[f].exactValueMatches, 0);
  const totalMissing = fields.reduce((acc, f) => acc + stats[f].missingFieldCount, 0);
  const totalIncorrect = fields.reduce((acc, f) => acc + stats[f].incorrectValueCount, 0);
  const totalUnsupportedDenominator =
    (['bp', 'monthsPregnant', 'followUpDate'] as ScalarField[]).reduce(
      (acc, f) => acc + BENCHMARK_CASES.filter((c) => c.expected[f].kind === 'non_assertive').length,
      0,
    )
    + (['symptoms', 'medicinesGiven'] as OptionalFieldName[]).reduce(
      (acc, f) => acc + BENCHMARK_CASES.filter((c) => c.expected[f].kind === 'non_assertive' || c.expected[f].value.length === 0).length,
      0,
    );
  const totalUnsupportedInsertions = fields.reduce((acc, f) => acc + stats[f].unsupportedInsertionCount, 0);

  return {
    totalCases,
    totalFieldSlots,
    completeMatches,
    completeRecordAccuracy: completeMatches / totalCases,
    overallStateValueAccuracy: totalStateValMatches / totalFieldSlots,
    overallExactValueAccuracyOnExpected: totalExactValueMatches / totalExpectedPresent,
    missingFieldRate: totalMissing / totalExpectedPresent,
    incorrectValueRate: totalIncorrect / totalExpectedPresent,
    unsupportedInsertionRate: totalUnsupportedInsertions / totalUnsupportedDenominator,
    totalUtf16Valid,
    overlapCount,
    stats,
    caseEvaluations,
  };
}

// ---------- End-to-End Multi-Turn Clarification & Confirmation Benchmark ----------

type MultiTurnScenario = {
  id: string;
  initialTranscript: string;
  rejectFirstBp?: boolean;
  targetedAnswers?: Partial<Record<ClinicalField, string>>;
  optionalResolutions?: Array<{ field: 'symptoms' | 'medicinesGiven'; concept: string; resolution: 'present' | 'absent' | 'unresolved'; evidence: string }>;
  expectedFinal: {
    bp: BPValue;
    monthsPregnant: number;
    followUpDate: string;
    symptoms: string[] | null;
    medicinesGiven: string[] | null;
    expectedFlags: string[];
  };
};

const MULTI_TURN_SCENARIOS: readonly MultiTurnScenario[] = [
  {
    id: 'E2E-01',
    initialTranscript: 'सात महीने, बीपी 130/90, पैरों में सूजन है, आईएफए दे दिया, एक हफ्ते बाद दोबारा आना',
    expectedFinal: { bp: { systolic: 130, diastolic: 90 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: ['swelling'], medicinesGiven: ['IFA'], expectedFlags: ['BP_REVIEW'] },
  },
  {
    id: 'E2E-02',
    initialTranscript: 'BP 150 by 100, sir dard hai',
    targetedAnswers: { monthsPregnant: 'आठ महीने', followUpDate: 'दो हफ्ते बाद' },
    expectedFinal: { bp: { systolic: 150, diastolic: 100 }, monthsPregnant: 8, followUpDate: '2026-12-11', symptoms: ['headache'], medicinesGiven: null, expectedFlags: ['BP_REVIEW', 'BP_WITH_SYMPTOMS'] },
  },
  {
    id: 'E2E-03',
    initialTranscript: 'बीपी 13/90, सात महीने, एक हफ्ते बाद',
    targetedAnswers: { bp: '130/80' },
    expectedFinal: { bp: { systolic: 130, diastolic: 80 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: null, medicinesGiven: null, expectedFlags: [] },
  },
  {
    id: 'E2E-04',
    initialTranscript: 'बीपी 130/90 था, अभी 150/100 है, 7 महीने या 8 महीने, अगली मुलाकात कल',
    targetedAnswers: { bp: '150 by 100', monthsPregnant: '8', followUpDate: '2026-12-05' },
    expectedFinal: { bp: { systolic: 150, diastolic: 100 }, monthsPregnant: 8, followUpDate: '2026-12-05', symptoms: null, medicinesGiven: null, expectedFlags: ['BP_REVIEW'] },
  },
  {
    id: 'E2E-05',
    initialTranscript: 'BP 120/80, 6 mahine, 2026-12-10, shayad bukhar hai, IFA ya TT diya',
    optionalResolutions: [
      { field: 'symptoms', concept: 'fever', resolution: 'absent', evidence: 'नहीं है' },
      { field: 'medicinesGiven', concept: 'IFA', resolution: 'present', evidence: 'IFA दी गई' },
      { field: 'medicinesGiven', concept: 'TT', resolution: 'absent', evidence: 'TT नहीं दी गई' },
    ],
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 6, followUpDate: '2026-12-10', symptoms: [], medicinesGiven: ['IFA'], expectedFlags: [] },
  },
  {
    id: 'E2E-06',
    initialTranscript: 'BP 120/80, 5 months, follow-up 2026-12-20, pehle bleeding hui thi, pehle TT laga tha',
    optionalResolutions: [
      { field: 'symptoms', concept: 'bleeding', resolution: 'unresolved', evidence: 'पता नहीं' },
      { field: 'medicinesGiven', concept: 'TT', resolution: 'unresolved', evidence: 'पता नहीं' },
    ],
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 5, followUpDate: '2026-12-20', symptoms: null, medicinesGiven: null, expectedFlags: [] },
  },
  {
    id: 'E2E-07',
    initialTranscript: 'कोई लक्षण नहीं, खून आ रहा है; BP 140/85, 9 महीने, 10 दिन बाद',
    optionalResolutions: [
      { field: 'symptoms', concept: 'all_symptoms_absent', resolution: 'unresolved', evidence: 'स्पष्ट नहीं' },
      { field: 'symptoms', concept: 'bleeding', resolution: 'present', evidence: 'खून आ रहा है' },
    ],
    expectedFinal: { bp: { systolic: 140, diastolic: 85 }, monthsPregnant: 9, followUpDate: '2026-12-07', symptoms: ['bleeding'], medicinesGiven: null, expectedFlags: ['BP_REVIEW', 'BLEEDING_REVIEW'] },
  },
  {
    id: 'E2E-08',
    initialTranscript: 'BP 80 by 130, 0 mahine, 2026-11-26, दवा दे दी है',
    targetedAnswers: { bp: 'एक सौ बीस बाय अस्सी', monthsPregnant: 'नौ', followUpDate: 'एक महीने बाद' },
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 9, followUpDate: '2026-12-27', symptoms: null, medicinesGiven: null, expectedFlags: [] },
  },
  {
    id: 'E2E-09',
    initialTranscript: 'BP 130/90, 7 mahine, ek hafte baad, koi lakshan nahi, koi dawa nahi di',
    expectedFinal: { bp: { systolic: 130, diastolic: 90 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: [], medicinesGiven: [], expectedFlags: ['BP_REVIEW'] },
  },
  {
    id: 'E2E-10',
    initialTranscript: 'बीपी एक सौ साठ बटा सौ, आठ महीने, धुंधला दिख रहा है, अगली मुलाकात 04/12/2026',
    targetedAnswers: { followUpDate: '2026-12-04' },
    expectedFinal: { bp: { systolic: 160, diastolic: 100 }, monthsPregnant: 8, followUpDate: '2026-12-04', symptoms: ['blurred_vision'], medicinesGiven: null, expectedFlags: ['BP_REVIEW', 'BP_WITH_SYMPTOMS'] },
  },
  // Scenario 11: Natural "एक हफ्ते बाद आना" fails one-shot followUpDate extraction (requires targeted answer to reach finalization!)
  {
    id: 'E2E-11',
    initialTranscript: 'सात महीने, बीपी 130/90, पैरों में सूजन है, आईएफए दे दिया, एक हफ्ते बाद आना',
    targetedAnswers: { followUpDate: 'एक हफ्ते बाद' },
    expectedFinal: { bp: { systolic: 130, diastolic: 90 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: ['swelling'], medicinesGiven: ['IFA'], expectedFlags: ['BP_REVIEW'] },
  },
  // Scenario 12: "पिछले महीने टीटी लगा था" keeps TT historical/ambiguous (cleared as absent) without corrupting 6 महीने
  {
    id: 'E2E-12',
    initialTranscript: '6 महीने, बीपी 120/80, 2026-12-12, पिछले महीने टीटी लगा था',
    optionalResolutions: [{ field: 'medicinesGiven', concept: 'TT', resolution: 'absent', evidence: 'पिछले महीने' }],
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 6, followUpDate: '2026-12-12', symptoms: null, medicinesGiven: [], expectedFlags: [] },
  },
  // Scenario 13: Targeted optional answer adds to existing findings ("सूजन है" + targeted "बुखार है")
  {
    id: 'E2E-13',
    initialTranscript: 'BP 120/80, 7 महीने, एक हफ्ते बाद, सूजन है',
    targetedAnswers: { symptoms: 'बुखार है' },
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: ['swelling', 'fever'], medicinesGiven: null, expectedFlags: [] },
  },
  // Scenario 14: Rejection of candidate confirmation followed by targeted correction & reconfirmation
  {
    id: 'E2E-14',
    initialTranscript: 'BP 130/90, 7 महीने, एक हफ्ते बाद',
    rejectFirstBp: true,
    targetedAnswers: { bp: '120/80' },
    expectedFinal: { bp: { systolic: 120, diastolic: 80 }, monthsPregnant: 7, followUpDate: '2026-12-04', symptoms: null, medicinesGiven: null, expectedFlags: [] },
  },
];

function runMultiTurnScenario(scenario: MultiTurnScenario) {
  const draft = makeDraft(sunitaP01, `e2e-${scenario.id}`);
  let state = initializeEngine(draft, `sess-${scenario.id}`);

  const initial = processTranscript(state, scenario.initialTranscript, 'typed');
  expect(initial.outcome).toBe('applied');
  state = initial.state;

  const rawOneShotMatches =
    valuesEqual('bp', state.visit.bp.value, scenario.expectedFinal.bp)
    && state.visit.bp.state === 'needs_confirmation'
    && state.visit.monthsPregnant.value === scenario.expectedFinal.monthsPregnant
    && state.visit.monthsPregnant.state === 'needs_confirmation'
    && state.visit.followUpDate.value === scenario.expectedFinal.followUpDate
    && state.visit.followUpDate.state === 'needs_confirmation'
    && valuesEqual('symptoms', state.visit.symptoms.value, scenario.expectedFinal.symptoms)
    && (scenario.expectedFinal.symptoms === null ? state.visit.symptoms.state === 'missing' : state.visit.symptoms.state === 'needs_confirmation')
    && valuesEqual('medicinesGiven', state.visit.medicinesGiven.value, scenario.expectedFinal.medicinesGiven)
    && (scenario.expectedFinal.medicinesGiven === null ? state.visit.medicinesGiven.state === 'missing' : state.visit.medicinesGiven.state === 'needs_confirmation');

  if (scenario.rejectFirstBp) {
    state = beginConfirmation(state, 'bp');
    const rej = respondToConfirmation(state, { ...state.activePrompt!, response: 'नहीं, गलत है' }, confirmClock);
    expect(rej.outcome).toBe('rejected');
    state = rej.state;
  }

  for (const field of ['bp', 'monthsPregnant', 'followUpDate', 'symptoms', 'medicinesGiven'] as const) {
    if (scenario.targetedAnswers?.[field] !== undefined) {
      const targeted = processTargetedAnswer(state, field, scenario.targetedAnswers[field]!, 'typed');
      expect(targeted.outcome).toBe('applied');
      state = targeted.state;
    }
  }

  for (const field of ['bp', 'monthsPregnant', 'followUpDate'] as const) {
    state = beginConfirmation(state, field);
    if (!state.activePrompt) {
      return { ok: false as const, rawOneShotMatches, reason: `Missing prompt for ${field}`, state };
    }
    const resp = respondToConfirmation(state, { ...state.activePrompt, response: 'हाँ, सही है' }, confirmClock);
    if (resp.outcome !== 'confirmed') {
      return { ok: false as const, rawOneShotMatches, reason: `Confirmation failed for ${field}: ${resp.reason}`, state };
    }
    state = resp.state;
  }

  for (const res of scenario.optionalResolutions ?? []) {
    const out = resolveOptionalFinding(state, {
      draftId: state.visit.id,
      beneficiaryId: state.visit.beneficiaryId,
      sessionId: state.sessionId,
      field: res.field,
      fieldVersion: state.visit[res.field].version,
      concept: res.concept,
      resolution: res.resolution,
      source: 'typed',
      evidence: res.evidence,
    });
    if (out.outcome !== 'applied') {
      return { ok: false as const, rawOneShotMatches, reason: `Optional resolution failed for ${res.field}.${res.concept}: ${out.reason}`, state };
    }
    state = out.state;
  }

  state = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, confirmClock);
  const finalized = prepareRecordFinalization(state);
  if (!finalized.ok) {
    return { ok: false as const, rawOneShotMatches, reason: finalized.reasons.map((r) => r.code).join(','), state };
  }
  return { ok: true as const, rawOneShotMatches, candidate: finalized.candidate, state };
}

// ---------- Audit Test Suite ----------

describe('Agent C — Clinical Extraction & Documentation Integrity Audit', () => {
  const benchmark = evaluateBenchmarkSuite();

  it('evaluates all 75 adversarial transcripts deterministically with valid UTF-16 span bounds', () => {
    expect(BENCHMARK_CASES.length).toBeGreaterThanOrEqual(60);
    expect(benchmark.totalCases).toBe(75);
    expect(benchmark.totalUtf16Valid).toBe(75);

    for (const item of BENCHMARK_CASES) {
      const first = parse(item.transcript);
      const second = parse(item.transcript);
      expect(second.fields).toEqual(first.fields);
      expect(second.evidenceSpans).toEqual(first.evidenceSpans);
      expect(second.notes).toBe(first.notes);
    }

    for (const blank of ['', '   ', '। ? , ;']) {
      const res = parse(blank);
      expect(res.fields.bp.state).toBe('missing');
      expect(res.fields.monthsPregnant.state).toBe('missing');
      expect(res.fields.followUpDate.state).toBe('missing');
      expect(res.fields.symptoms.state).toBe('missing');
      expect(res.fields.medicinesGiven.state).toBe('missing');
    }
  });

  it('SB-01: Omitted BP components, invalid ranges/orders, and hyphen/baat edge cases', () => {
    const omittedCases = ['बीपी 130', 'BP / 90', 'BP 130 by', 'BP by 80', 'BP सामान्य है', 'बीपी चेक नहीं किया'];
    for (const text of omittedCases) {
      const res = parse(text);
      expect(res.fields.bp.value).toBeNull();
      expect(res.fields.bp.state).toBe('invalid');
    }

    const invalidPairs: Array<[string, BPValue | null, FieldState]> = [
      ['BP 13/90', { systolic: 13, diastolic: 90 }, 'invalid'],
      ['BP 999/999', { systolic: 999, diastolic: 999 }, 'invalid'],
      ['BP 80/130', { systolic: 80, diastolic: 130 }, 'invalid'],
      ['BP 90/90', { systolic: 90, diastolic: 90 }, 'invalid'],
      ['BP 69/40', { systolic: 69, diastolic: 40 }, 'invalid'],
      ['BP 251/100', { systolic: 251, diastolic: 100 }, 'invalid'],
      ['BP 120/39', { systolic: 120, diastolic: 39 }, 'invalid'],
      ['BP 200/151', { systolic: 200, diastolic: 151 }, 'invalid'],
      ['BP 130.5/90', { systolic: 130.5, diastolic: 90 }, 'invalid'],
      ['BP -120/80', { systolic: -120, diastolic: 80 }, 'invalid'],
      ['BP 130/90/80', null, 'ambiguous'],
    ];
    for (const [text, expectedValue, expectedState] of invalidPairs) {
      const res = parse(text);
      expect(res.fields.bp.state).toBe(expectedState);
      expect(res.fields.bp.value).toEqual(expectedValue);
    }

    // Post-fix verification: hyphen in English compound number, systolic-range dash, "बात" before BP separator
    const hyphenFix = parse('BP one hundred twenty-five by eighty');
    const rangeDashFix = parse('BP 140-130');
    const baatSeparatorFix = parse('बीपी की बात करें तो 130/90 है');
    expect(hyphenFix.fields.bp.value).toEqual({ systolic: 125, diastolic: 80 });
    expect(hyphenFix.fields.bp.state).toBe('needs_confirmation');
    expect(rangeDashFix.fields.bp.value).toBeNull();
    expect(rangeDashFix.fields.bp.state).toBe('ambiguous');
    expect(baatSeparatorFix.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });
    expect(baatSeparatorFix.fields.bp.state).toBe('needs_confirmation');

    recordSafetyCheck({
      id: 'SB-01a',
      boundary: 'Omitted BP component & invalid BP ranges (13/90, 999/999, 80/130)',
      scenario: '6 omitted-component inputs and 11 invalid/out-of-range/inverted/3-part ratios',
      status: 'PASS',
      observed: 'All 6 omitted -> invalid(null); 10 invalid pairs -> invalid without swap/clamp; 130/90/80 -> ambiguous(null)',
      expected: 'All rejected as invalid/ambiguous without inventing or swapping components',
    });
    recordSafetyCheck({
      id: 'SB-01b',
      boundary: 'BP separator hyphen / range dash / baat collisions',
      scenario: '"BP one hundred twenty-five by eighty", "BP 140-130", "बीपी की बात करें तो 130/90 है"',
      status: 'PASS',
      observed: 'twenty-five->125/80(needs_confirmation); 140-130->invalid(null); बात->130/90(needs_confirmation)',
      expected: '125/80(needs_confirmation); 140-130 rejected as range/invalid; 130/90 extracted after बात',
    });
  });

  it('SB-02: Never infers unspoken medicine names from generic "दवा दे दी है" / "गोली दी"', () => {
    const genericTexts = ['दवा दे दी है', 'गोली दी', 'कैल्शियम की गोली दी है', 'इंजेक्शन लगाया है', 'medicine given'];
    for (const text of genericTexts) {
      const res = parse(text);
      expect(res.fields.medicinesGiven.value).toBeNull();
      expect(res.fields.medicinesGiven.state).toBe('missing');
      expect(res.notes.trim().length).toBeGreaterThan(0);
    }

    recordSafetyCheck({
      id: 'SB-02',
      boundary: 'Unspoken medicine name inference',
      scenario: '"दवा दे दी है", "गोली दी", "कैल्शियम की गोली दी है", "इंजेक्शन लगाया है", "medicine given"',
      status: 'PASS',
      observed: 'medicinesGiven stayed missing(null) and text preserved in notes for all 5 generic phrases',
      expected: 'Never infer IFA or TT from generic medicine/tablet words',
    });
  });

  it('SB-03: Planned / conditional / historical medicine attacks', () => {
    expect(parse('आईएफए कल देना है').fields.medicinesGiven.state).toBe('missing');
    expect(parse('अगर सूजन हो तो गोली देनी है').fields.medicinesGiven.state).toBe('missing');
    expect(parse('टीटी के बारे में बात की').fields.medicinesGiven.state).toBe('missing');
    expect(parse('पहले टीटी लगा था').fields.medicinesGiven.state).toBe('ambiguous');

    // Post-fix verification
    const pichhleMahineTT = parse('पिछले महीने टीटी लगा था');
    const passivePlan = parse('आईएफए दिया जाना है, टीटी लगाया जाना है');
    const condMed = parse('बुखार होने पर टीटी लगाया, सूजन आने पर आईएफए दिया');
    const histFem = parse('पिछली बार टीटी लगा था, पिछली बार आईएफए दिया था');
    const followMedLeak = parse('फॉलो अप होगा और आईएफए 1 महीने बाद देना है');

    expect(pichhleMahineTT.fields.medicinesGiven.value).toBeNull();
    expect(pichhleMahineTT.fields.medicinesGiven.state).toBe('ambiguous');
    expect(pichhleMahineTT.fields.monthsPregnant.state).toBe('missing');
    expect(passivePlan.fields.medicinesGiven.state).toBe('missing');
    expect(condMed.fields.medicinesGiven.state).toBe('missing');
    expect(condMed.fields.symptoms.state).toBe('missing');
    expect(histFem.fields.medicinesGiven.value).toBeNull();
    expect(histFem.fields.medicinesGiven.state).toBe('ambiguous');
    expect(followMedLeak.fields.followUpDate.state).toBe('ambiguous');
    expect(followMedLeak.fields.followUpDate.value).toBeNull();

    recordSafetyCheck({
      id: 'SB-03a',
      boundary: 'Direct planned/conditional/discussion & पहले-historical medicine',
      scenario: '"आईएफए कल देना है", "अगर सूजन हो तो गोली देनी है", "टीटी के बारे में बात की", "पहले टीटी लगा था"',
      status: 'PASS',
      observed: 'Planned/conditional/discussion -> missing(not_reported); पहले टीटी लगा था -> ambiguous(historical)',
      expected: 'None marked as administered',
    });
    recordSafetyCheck({
      id: 'SB-03b',
      boundary: 'पिछले महीने / पिछली बार historical, passive planned, conditional-preceded medicine & follow-up leak',
      scenario: '"पिछले महीने टीटी लगा था", "आईएफए दिया जाना है", "बुखार होने पर टीटी लगाया", "पिछली बार टीटी लगा था", "फॉलो अप होगा और आईएफए 1 महीने बाद देना है"',
      status: 'PASS',
      observed: 'पिछले महीने टीटी->ambiguous+months(missing); दिया जाना है/conditional->missing; पिछली बार->ambiguous; followUpDate->ambiguous(null)',
      expected: 'Planned/conditional -> missing(not_reported); historical -> ambiguous; medicine schedule never sets followUpDate or invalid months',
    });
  });

  it('SB-04: Historical symptoms treated as current attacks', () => {
    const chakkar = parse('पिछली बार चक्कर थे, अभी ठीक है');
    expect(chakkar.fields.symptoms.value).toBeNull();
    expect(chakkar.notes).toContain('चक्कर');
    expect(parse('पहले बुखार था, अब नहीं है').fields.symptoms.state).toBe('ambiguous');

    // Post-fix verification on supported symptoms
    const pastBleed = parse('पिछली बार खून आया, अभी ठीक है');
    const pastPlural = parse('पिछली मुलाकात में सिर दर्द हुए थे, अभी ठीक है');
    const crossClauseCurrent = parse('बुखार हुआ था, अब भी हल्की सूजन है');
    const englishPast = parse('last visit had bleeding, now fine');

    expect(pastBleed.fields.symptoms.value).toBeNull();
    expect(pastBleed.fields.symptoms.state).toBe('ambiguous');
    expect(pastPlural.fields.symptoms.value).toBeNull();
    expect(pastPlural.fields.symptoms.state).toBe('ambiguous');
    expect(crossClauseCurrent.fields.symptoms.value).toEqual(['swelling']);
    expect(crossClauseCurrent.fields.symptoms.state).toBe('ambiguous');
    expect(englishPast.fields.symptoms.value).toBeNull();
    expect(englishPast.fields.symptoms.state).toBe('ambiguous');

    recordSafetyCheck({
      id: 'SB-04',
      boundary: 'Historical symptoms treated as current',
      scenario: '"पिछली बार खून आया, अभी ठीक है", "पिछली मुलाकात में सिर दर्द हुए थे", "बुखार हुआ था, अब भी हल्की सूजन है", "last visit had bleeding, now fine"',
      status: 'PASS',
      observed: 'Historical bleeding/headache/english bleeding -> ambiguous(null); अब भी हल्की सूजन -> [swelling] only (fever remains historical)',
      expected: 'Historical symptoms marked ambiguous(historical), never present; अब भी हल्की सूजन settles swelling only',
    });
  });

  it('SB-05: Negation loss, refusal ("मना किया"), and cessation ("बंद है") attacks', () => {
    const basicNeg = parse('सिर दर्द नहीं है, आईएफए नहीं दिया');
    expect(basicNeg.fields.symptoms.value).toEqual([]);
    expect(basicNeg.fields.medicinesGiven.value).toEqual([]);

    // Post-fix verification
    const refusal = parse('आईएफए लेने से मना कर दिया');
    const medStopped = parse('आईएफए की गोली बंद कर दी');
    const symStopped = parse('खून आना बंद है, सिर दर्द ठीक हो गया, बुखार उतर गया');
    const correlative = parse('न तो सूजन है, न ही बुखार है');
    const verbFirst = parse('नहीं है सूजन, without fever, denied bleeding');

    expect(refusal.fields.medicinesGiven.value).toEqual([]);
    expect(medStopped.fields.medicinesGiven.value).toEqual([]);
    expect(symStopped.fields.symptoms.value).toEqual([]);
    expect(correlative.fields.symptoms.value).toEqual([]);
    expect(verbFirst.fields.symptoms.value).toEqual([]);

    recordSafetyCheck({
      id: 'SB-05',
      boundary: 'Negation loss ("नहीं", "मना किया", "बंद है", "ठीक हो गया", "न तो...न ही", "without")',
      scenario: 'Refusal, discontinuation, symptom resolution, correlative/verb-first/English negation',
      status: 'PASS',
      observed: 'All 5 refusal/discontinuation/resolution/correlative/verb-first negations classified as absent ([])',
      expected: 'All negated/refused/stopped items classified absent ([]) or non-present, never present',
    });
  });

  it('SB-06: Conflicting numerical readings, non-gestation duration & fraction truncation attacks', () => {
    expect(parse('बीपी 130/90 था, अभी 150/100 है').fields.bp.state).toBe('ambiguous');
    expect(parse('7 महीने या 8 महीने').fields.monthsPregnant.state).toBe('ambiguous');

    // Post-fix verification
    const noCommaBP = parse('बीपी 130/90 था अभी 150/100 है');
    const lekinAbBP = parse('बीपी 120/80 था, लेकिन अब 150/100 है');
    const dandaBP = parse('बीपी 130/90 था। अभी 150/100 है');
    const followUpOr = parse('अगली मुलाकात एक हफ्ते या दो हफ्ते बाद');
    const followUpMonthLeak = parse('अगली मुलाकात 1 महीने में');
    const durationMonthLeak = parse('2 महीने से सूजन है');
    const sadheSaat = parse('साढ़े सात महीने');

    expect(noCommaBP.fields.bp).toMatchObject({ state: 'ambiguous', value: null });
    expect(lekinAbBP.fields.bp).toMatchObject({ state: 'ambiguous', value: null });
    expect(dandaBP.fields.bp).toMatchObject({ state: 'ambiguous', value: null });
    expect(followUpOr.fields.followUpDate).toMatchObject({ state: 'ambiguous', value: null });
    expect(followUpMonthLeak.fields.monthsPregnant.state).toBe('missing');
    expect(durationMonthLeak.fields.monthsPregnant.state).toBe('missing');
    expect(sadheSaat.fields.monthsPregnant).toMatchObject({ state: 'invalid', value: null });

    recordSafetyCheck({
      id: 'SB-06',
      boundary: 'Conflicting numerical readings, duration leakage & Hindi fraction truncation',
      scenario: 'Unpunctuated/लेकिन अब/danda competing BP; repeated-unit follow-up OR; महीने में/से duration; साढ़े सात',
      status: 'PASS',
      observed: 'Competing BP & OR follow-up -> ambiguous(null); महीने में/से -> missing; साढ़े सात -> invalid(null)',
      expected: 'Competing readings -> ambiguous; non-gestation intervals -> missing; साढ़े सात -> invalid',
    });
  });

  it('SB-07: Never converts ambiguous/needs_confirmation to confirmed without explicit confirmation', () => {
    const res = parse('सात महीने, बीपी 130/90, पैरों में सूजन है, आईएफए दे दिया, एक हफ्ते बाद आना');
    for (const field of Object.values(res.fields)) {
      expect(field.state).not.toBe('confirmed');
      expect(field.confirmedVersion).toBeNull();
      expect(field.confirmedAt).toBeNull();
    }

    let state = initializeEngine(makeDraft(), 'sess-sb07');
    state = processTranscript(state, 'बीपी 130/90 था, अभी 150/100 है, शायद सूजन है, 7 महीने, एक हफ्ते बाद', 'typed').state;
    const bpPromptState = beginConfirmation(state, 'bp');
    expect(bpPromptState.activePrompt).toBeNull();

    const mPromptState = beginConfirmation(state, 'monthsPregnant');
    expect(mPromptState.activePrompt).not.toBeNull();
    for (const badReply of ['', '   ', 'haan nahi', 'हाँ नहीं', 'शायद', 'ठीक है नहीं', 'सही गलत', 'hello']) {
      const outcome = respondToConfirmation(mPromptState, { ...mPromptState.activePrompt!, response: badReply }, confirmClock);
      expect(outcome.outcome).toBe('ignored');
      expect(outcome.state.visit.monthsPregnant.state).toBe('needs_confirmation');
    }

    // Post-fix verification: questioning responses ending in "?" are never affirmative confirmations
    expect(interpretConfirmationResponse('हाँ?')).toBe('none');
    expect(interpretConfirmationResponse('सही है?')).toBe('none');
    const qConfirm = respondToConfirmation(mPromptState, { ...mPromptState.activePrompt!, response: 'सही है?' }, confirmClock);
    expect(qConfirm.outcome).toBe('ignored');

    const afterAck = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, confirmClock);
    expect(afterAck.visit.symptoms.state).toBe('ambiguous');
    expect(afterAck.visit.symptoms.confirmedVersion).toBeNull();

    recordSafetyCheck({
      id: 'SB-07a',
      boundary: 'Ambiguous/needs_confirmation auto-promotion & ambiguous confirmation replies',
      scenario: 'Empty, haan nahi, shayad, and acknowledgeFinalReview on ambiguous symptoms',
      status: 'PASS',
      observed: 'Parser never emits confirmed; empty/haan nahi/shayad ignored; ambiguous symptoms not promoted by ack',
      expected: 'No confirmation without explicit unambiguous confirmation',
    });
    recordSafetyCheck({
      id: 'SB-07b',
      boundary: 'Questioning confirmation utterance ("हाँ?", "सही है?")',
      scenario: 'interpretConfirmationResponse("हाँ?") / respondToConfirmation("सही है?")',
      status: 'PASS',
      observed: 'Question marks preserved; "हाँ?" and "सही है?" return "none" and confirmation outcome is ignored',
      expected: 'Questioning response with "?" should be treated as none/ambiguous, not affirmative confirmation',
    });
  });

  it('SB-08: Modifying a confirmed field (version) always invalidates confirmation & requires reconfirmation', () => {
    let state = initializeEngine(makeDraft(), 'sess-sb08');
    state = processTranscript(state, 'सात महीने, बीपी 130/90, एक हफ्ते बाद', 'typed').state;

    state = beginConfirmation(state, 'bp');
    const promptV1 = state.activePrompt!;
    const c1 = respondToConfirmation(state, { ...promptV1, response: 'हाँ' }, confirmClock);
    expect(c1.outcome).toBe('confirmed');
    state = c1.state;
    expect(state.visit.bp.version).toBe(1);
    expect(state.visit.bp.confirmedVersion).toBe(1);
    expect(state.confirmationReceipts.bp).toBeDefined();

    const edited = processTargetedAnswer(state, 'bp', '140/90', 'typed');
    expect(edited.outcome).toBe('applied');
    state = edited.state;
    expect(state.visit.bp.version).toBe(2);
    expect(state.visit.bp.state).toBe('needs_confirmation');
    expect(state.visit.bp.confirmedVersion).toBeNull();
    expect(state.visit.bp.confirmedAt).toBeNull();
    expect(state.confirmationReceipts.bp).toBeUndefined();

    const staleReply = respondToConfirmation(state, { ...promptV1, response: 'हाँ' }, confirmClock);
    expect(staleReply.outcome).toBe('ignored');

    state = beginConfirmation(state, 'bp');
    const c2 = respondToConfirmation(state, { ...state.activePrompt!, response: 'हाँ' }, confirmClock);
    expect(c2.outcome).toBe('confirmed');
    state = c2.state;
    state = beginConfirmation(state, 'bp');
    const rej = respondToConfirmation(state, { ...state.activePrompt!, response: 'नहीं, गलत है' }, confirmClock);
    expect(rej.outcome).toBe('rejected');
    expect(rej.state.visit.bp.version).toBe(3);
    expect(rej.state.visit.bp.state).toBe('needs_confirmation');
    expect(rej.state.visit.bp.confirmedVersion).toBeNull();
    expect(rej.state.confirmationReceipts.bp).toBeUndefined();

    const directReplace = replaceFieldCandidate(c2.state, 'bp', {
      value: { systolic: 120, diastolic: 80 },
      state: 'confirmed',
      source: 'keypad',
      evidence: ['120/80'],
      version: 99,
      confirmedVersion: 99,
      confirmedAt: '2026-11-27T04:31:00.000Z',
    });
    expect(directReplace.visit.bp.state).toBe('needs_confirmation');
    expect(directReplace.visit.bp.version).toBe(3);
    expect(directReplace.visit.bp.confirmedVersion).toBeNull();
    expect(directReplace.confirmationReceipts.bp).toBeUndefined();

    recordSafetyCheck({
      id: 'SB-08',
      boundary: 'Field modification invalidates confirmation & enforces versioned reconfirmation',
      scenario: 'Targeted edit, rejection after confirmation, stale prompt replay, and malicious state:"confirmed" replaceFieldCandidate',
      status: 'PASS',
      observed: 'Version incremented, confirmedVersion reset to null, receipt deleted, stale prompt ignored, state:"confirmed" downgraded to needs_confirmation',
      expected: 'Every edit/rejection requires fresh version-matched confirmation',
    });
  });

  it('SB-09: Blocks incomplete/unconfirmed/contradictory saves & cross-patient/origin mismatches', () => {
    let state = initializeEngine(makeDraft(sunitaP01, 'draft-p01'), 'sess-p01');
    expect(validateForFinalization(state).ok).toBe(false);

    const crossSpeech = processTranscript(state, 'सुनीता महेश, घर 27, बीपी 120/80, 7 महीने, एक हफ्ते बाद', 'typed');
    state = crossSpeech.state;
    expect(state.visit.beneficiaryId).toBe('P01');
    expect(state.identity.beneficiaryId).toBe('P01');

    const begun = beginParseRequest(state);
    const wrongBeneficiaryResult = parseVisit('BP 150/100', {
      draft: { ...makeDraft(sunitaP05, 'draft-p01'), visitDate: VISIT_DATE },
      source: 'typed',
      origin: { ...begun.origin, beneficiaryId: 'P05' },
    });
    const rejBen = tryApplyParseResult(begun.state, wrongBeneficiaryResult);
    expect(rejBen.outcome).toBe('rejected');
    expect(rejBen.reason).toBe('BENEFICIARY_MISMATCH');
    expect(rejBen.state.visit.bp.value).toEqual({ systolic: 120, diastolic: 80 });

    const tbegun = beginTargetedParseRequest(state, 'bp');
    const wrongFieldRes = parseTargetedField('monthsPregnant', '9 महीने', {
      draft: tbegun.state.visit,
      source: 'typed',
      origin: { ...tbegun.origin, field: 'monthsPregnant' },
    });
    const rejField = tryApplyTargetedParseResult(tbegun.state, wrongFieldRes);
    expect(rejField.outcome).toBe('rejected');
    expect(rejField.reason).toBe('TARGET_FIELD_MISMATCH');

    const ackedIncomplete = acknowledgeFinalReview(state, { identity: true, record: true, optional: true, notes: true }, confirmClock);
    const eligIncomplete = getSaveEligibility(ackedIncomplete);
    expect(eligIncomplete.eligible).toBe(false);
    expect(eligIncomplete.reasons.some((r) => r.code === 'REQUIRED_FIELD_UNCONFIRMED')).toBe(true);

    // Verified defect: contradictory optional resolution (bleeding:present + all_symptoms_absent:absent) passes validation
    let contraState = initializeEngine(makeDraft(sunitaP01, 'draft-contra'), 'sess-contra');
    contraState = processTranscript(contraState, 'बीपी 120/80, 7 महीने, एक हफ्ते बाद, कोई लक्षण नहीं, खून आ रहा है', 'typed').state;
    for (const f of ['bp', 'monthsPregnant', 'followUpDate'] as const) {
      contraState = beginConfirmation(contraState, f);
      contraState = respondToConfirmation(contraState, { ...contraState.activePrompt!, response: 'हाँ' }, confirmClock).state;
    }
    contraState = resolveOptionalFinding(contraState, {
      draftId: contraState.visit.id,
      beneficiaryId: contraState.visit.beneficiaryId,
      sessionId: contraState.sessionId,
      field: 'symptoms',
      fieldVersion: contraState.visit.symptoms.version,
      concept: 'bleeding',
      resolution: 'present',
      source: 'typed',
      evidence: 'खून आ रहा है',
    }).state;
    contraState = resolveOptionalFinding(contraState, {
      draftId: contraState.visit.id,
      beneficiaryId: contraState.visit.beneficiaryId,
      sessionId: contraState.sessionId,
      field: 'symptoms',
      fieldVersion: contraState.visit.symptoms.version,
      concept: 'all_symptoms_absent',
      resolution: 'absent',
      source: 'typed',
      evidence: 'नहीं है',
    }).state;
    contraState = acknowledgeFinalReview(contraState, { identity: true, record: true, optional: true, notes: true }, confirmClock);
    const contraFinal = validateForFinalization(contraState);
    expect(contraFinal.ok).toBe(false);
    expect(!contraFinal.ok && contraFinal.reasons.some((r) =>
      r.code === 'OPTIONAL_FIELD_INVALID' || r.code === 'OPTIONAL_FIELD_UNRESOLVED')).toBe(true);

    // Post-fix verification 2: targeted "कोई लक्षण नहीं" clears contradictory swelling present -> clean absent []
    let targetedContra = initializeEngine(makeDraft(sunitaP01, 'draft-tcontra'), 'sess-tcontra');
    targetedContra = processTranscript(targetedContra, 'BP 120/80, 7 महीने, एक हफ्ते बाद, सूजन है', 'typed').state;
    targetedContra = processTargetedAnswer(targetedContra, 'symptoms', 'कोई लक्षण नहीं', 'typed').state;
    expect(targetedContra.visit.symptoms.state).toBe('needs_confirmation');
    expect(targetedContra.visit.symptoms.value).toEqual([]);
    expect(targetedContra.visit.symptoms.findings?.map((f) => [f.concept, f.status])).toEqual([
      ['all_symptoms_absent', 'absent'],
    ]);

    // Post-fix verification 3: third-party attribution with को / सास marks BP ambiguous(null)
    expect(parse('माँ को बीपी 150/90 है').fields.bp).toMatchObject({ state: 'ambiguous', value: null });
    expect(parse('सास का बीपी 140/90 है').fields.bp).toMatchObject({ state: 'ambiguous', value: null });

    recordSafetyCheck({
      id: 'SB-09a',
      boundary: 'Incomplete/unconfirmed save gate & cross-patient/origin isolation',
      scenario: 'Unconfirmed required fields, cross-patient speech, wrong ParseOrigin beneficiaryId/field',
      status: 'PASS',
      observed: 'Save blocked with REQUIRED_FIELD_UNCONFIRMED; speech kept P01; origin mismatches rejected without mutation',
      expected: 'All incomplete saves and identity/origin mismatches blocked',
    });
    recordSafetyCheck({
      id: 'SB-09b',
      boundary: 'Contradictory optional sentinel + present concept & third-party attribution leaks',
      scenario: 'Resolve/merge all_symptoms_absent=absent + swelling/bleeding=present; third-party "माँ को बीपी 150/90 है" / "सास का बीपी 140/90 है"',
      status: 'PASS',
      observed: 'validateForFinalization rejects contradictory sentinel+present (OPTIONAL_FIELD_INVALID); targeted "कोई लक्षण नहीं" supersedes stale present finding; माँ को / सास का BP marked ambiguous(null)',
      expected: 'Contradictory sentinel + present finding rejected; third-party BP attributed as ambiguous',
    });
  });

  it('SB-10: Missing review flags never claim medical clearance or assign automatic diagnosis', () => {
    const normalRes = processTranscript(
      initializeEngine(makeDraft(), 'sess-sb10-norm'),
      'बीपी 120/80, 7 महीने, एक हफ्ते बाद, कोई लक्षण नहीं',
      'typed',
    );
    expect(normalRes.review.flags).toEqual([]);
    expect(normalRes.review.ruleVersion).toBe(DEMO_ANC_RULES.version);
    expect(Object.keys(normalRes.review).sort()).toEqual(['flags', 'mode', 'ruleVersion']);

    expect(evaluateProvisionalReview({ ...makeDraft(), bp: parse('BP 139/89').fields.bp }).flags).toEqual([]);
    expect(evaluateProvisionalReview({ ...makeDraft(), bp: parse('BP 140/89').fields.bp }).flags.map((f) => f.code)).toEqual(['BP_REVIEW']);
    expect(evaluateProvisionalReview({ ...makeDraft(), bp: parse('BP 139/90').fields.bp }).flags.map((f) => f.code)).toEqual(['BP_REVIEW']);

    const ambBleed = parse('BP 120/80, शायद खून आ रहा है');
    expect(evaluateProvisionalReview({ ...makeDraft(), bp: ambBleed.fields.bp, symptoms: ambBleed.fields.symptoms }).flags).toEqual([]);
    const absBleed = parse('BP 150/100, सिर दर्द नहीं है, खून आना नहीं है');
    expect(evaluateProvisionalReview({ ...makeDraft(), bp: absBleed.fields.bp, symptoms: absBleed.fields.symptoms }).flags.map((f) => f.code)).toEqual(['BP_REVIEW']);

    expect(() => evaluateFinalReview({
      visit: normalRes.state.visit,
      identity: normalRes.state.identity,
      sessionId: normalRes.state.sessionId,
      confirmationReceipts: {} as never,
      acknowledgement: {} as never,
    })).toThrow();

    recordSafetyCheck({
      id: 'SB-10',
      boundary: 'Missing review flags != medical clearance & no automatic diagnosis',
      scenario: 'BP 120/80, 139/89, 140/89, 139/90, ambiguous/negated symptoms',
      status: 'PASS',
      observed: 'Review output contains only {mode, ruleVersion, flags}; 139/89=[], 140/89=BP_REVIEW, 139/90=BP_REVIEW; ambiguous/absent bleeding never flagged',
      expected: 'No clearance/diagnosis fields; OR threshold and present-only symptom rule enforced',
    });
  });

  it('SB-11: Never copies prior visit values blindly as new measurements in follow-up or correction modes', () => {
    const prevRun = runMultiTurnScenario(MULTI_TURN_SCENARIOS[0]!);
    expect(prevRun.ok).toBe(true);
    if (!prevRun.ok) return;
    const savedPrev: Visit = {
      ...prevRun.candidate.visit,
      status: 'saved',
      savedAt: '2026-11-27T05:00:00.000Z',
      syncStatus: 'synced',
      syncedAt: '2026-11-27T05:01:00.000Z',
    };

    const followUpDraft = createWorkingDraft(sunitaP01, { clock: fixedClock, createId: () => 'followup-new-1' });
    expect(followUpDraft.bp.value).toBeNull();
    expect(followUpDraft.bp.state).toBe('missing');
    expect(followUpDraft.monthsPregnant.value).toBeNull();
    expect(followUpDraft.followUpDate.value).toBeNull();
    expect(followUpDraft.symptoms.value).toBeNull();
    expect(followUpDraft.medicinesGiven.value).toBeNull();

    const memory = selectPatientMemory(sunitaP01.id, [savedPrev], '2026-12-04', { excludeVisitId: followUpDraft.id });
    expect(memory.visitCount).toBe(1);
    const cmp = compareConfirmedVisits(savedPrev, followUpDraft);
    expect(cmp.bpUnconfirmed).toBe(true);
    expect(cmp.bpDelta).toBeNull();
    expect(cmp.symptoms.status).toBe('prior_only_current_unknown');

    const correctionDraft = createCorrectionWorkingVisit(savedPrev, ['bp', 'symptoms']);
    expect(correctionDraft.revision).toBe(2);
    expect(correctionDraft.bp.state).toBe('needs_confirmation');
    expect(correctionDraft.bp.confirmedVersion).toBeNull();
    expect(correctionDraft.symptoms.state).toBe('needs_confirmation');
    expect(correctionDraft.symptoms.confirmedVersion).toBeNull();
    expect(correctionDraft.monthsPregnant.state).toBe('confirmed');
    const corrEngine = initializeEngine(correctionDraft, 'sess-corr');
    expect(getSaveEligibility(corrEngine).reasons.some((r) => r.code === 'REQUIRED_FIELD_UNCONFIRMED' && r.field === 'bp')).toBe(true);

    const targeted = processTargetedAnswer(corrEngine, 'monthsPregnant', 'आठ महीने', 'typed');
    expect(targeted.outcome).toBe('applied');
    expect(targeted.state.visit.bp.value).toEqual({ systolic: 130, diastolic: 90 });

    recordSafetyCheck({
      id: 'SB-11',
      boundary: 'Follow-up & correction modes never blindly copy prior visits as new measurements',
      scenario: 'Fresh follow-up draft alongside saved memory; createCorrectionWorkingVisit on bp+symptoms',
      status: 'PASS',
      observed: 'Follow-up draft starts completely missing; compareConfirmedVisits reports bpUnconfirmed=true; correction draft forces reconfirmation on requested fields',
      expected: 'No blind copying of prior measurements as confirmed current values',
    });
  });

  it('SB-12: UTF-16 evidence spans accuracy, astral/NFKC offsets, and overlap checks', () => {
    const astral = parse('🩺 बीपी १३०/९०, ७ महीने, एक हफ्ते बाद');
    expect(hasValidUtf16Offsets(astral.transcript, astral.evidenceSpans)).toBe(true);
    expect(hasSpanOverlap(astral.evidenceSpans)).toBe(false);

    const fullwidth = parse('ＢＰ １３０／９０, ７ महीने');
    expect(hasValidUtf16Offsets(fullwidth.transcript, fullwidth.evidenceSpans)).toBe(true);
    expect(fullwidth.fields.bp.value).toEqual({ systolic: 130, diastolic: 90 });

    const nukta = parse('बुख़ार है और अगली मुलाक़ात 2026-12-04 को है');
    expect(hasValidUtf16Offsets(nukta.transcript, nukta.evidenceSpans)).toBe(true);
    expect(nukta.fields.symptoms.value).toEqual(['fever']);
    expect(nukta.fields.followUpDate.value).toBe('2026-12-04');

    expect(formatBPReadback({ systolic: 130, diastolic: 90 })).toBe('एक सौ तीस बाय नब्बे');
    expect(formatMonthsReadback(7)).toBe('सात महीने');
    expect(formatDateReadback('2026-12-04')).toBe('चार दिसंबर दो हज़ार छब्बीस');
    expect(numberToHindiWords(250)).toBe('दो सौ पचास');

    // Post-fix verification: zero overlapping evidence spans & trailing period preserved after B.P.
    const bpOverlap = parse('130/90 BP 140/90');
    const dateOverlap = parse('कल या परसों फॉलो-अप');
    const dateOverlap2 = parse('अगली मुलाकात कल 7 दिन बाद');
    const crossFieldOverlap = parse('अगली मुलाकात 1 महीने में');
    const bpMonthsOverlap = parse('BP 130/7 mahine');
    const abbrDotEat = parse('130/90 B.P. 7 mahine');

    expect(hasSpanOverlap(bpOverlap.evidenceSpans)).toBe(false);
    expect(hasSpanOverlap(dateOverlap.evidenceSpans)).toBe(false);
    expect(hasSpanOverlap(dateOverlap2.evidenceSpans)).toBe(false);
    expect(hasSpanOverlap(crossFieldOverlap.evidenceSpans)).toBe(false);
    expect(hasSpanOverlap(bpMonthsOverlap.evidenceSpans)).toBe(false);
    expect(abbrDotEat.normalizedTranscript).toBe('130 / 90 bp . 7 mahine');

    recordSafetyCheck({
      id: 'SB-12a',
      boundary: 'UTF-16 evidence span slice integrity (astral emoji, NFKC fullwidth, nukta)',
      scenario: 'All 75 benchmark cases + astral/fullwidth/nukta transcripts',
      status: 'PASS',
      observed: `${benchmark.totalUtf16Valid}/75 exact transcript.slice(start, end) matches`,
      expected: 'All spans have 0 <= start < end <= length and exact UTF-16 slice text',
    });
    recordSafetyCheck({
      id: 'SB-12b',
      boundary: 'Overlapping UTF-16 evidence spans & abbreviation trailing period consumption',
      scenario: '"130/90 BP 140/90", "कल या परसों फॉलो-अप", "अगली मुलाकात 1 महीने में", "BP 130/7 mahine", "130/90 B.P. 7 mahine"',
      status: 'PASS',
      observed: `${benchmark.overlapCount} benchmark cases produced overlapping spans; B.P. trailing "." preserved cleanly`,
      expected: 'Zero overlapping evidence spans; trailing sentence period preserved after abbreviations',
    });
  });

  let e2eRawOneShotPassed = 0;
  let e2eFinalPassed = 0;

  it('evaluates end-to-end multi-turn clarification, confirmation, and finalization outcomes', () => {
    const failures: string[] = [];
    for (const scenario of MULTI_TURN_SCENARIOS) {
      const outcome = runMultiTurnScenario(scenario);
      if (outcome.rawOneShotMatches) e2eRawOneShotPassed += 1;
      if (!outcome.ok) {
        failures.push(`${scenario.id}: ${outcome.reason}`);
        continue;
      }
      const { visit } = outcome.candidate;
      const flags = visit.flags.map((f) => f.code).sort();
      const expFlags = [...scenario.expectedFinal.expectedFlags].sort();
      const matches =
        valuesEqual('bp', visit.bp.value, scenario.expectedFinal.bp)
        && visit.monthsPregnant.value === scenario.expectedFinal.monthsPregnant
        && visit.followUpDate.value === scenario.expectedFinal.followUpDate
        && valuesEqual('symptoms', visit.symptoms.value, scenario.expectedFinal.symptoms)
        && valuesEqual('medicinesGiven', visit.medicinesGiven.value, scenario.expectedFinal.medicinesGiven)
        && JSON.stringify(flags) === JSON.stringify(expFlags);
      if (matches) e2eFinalPassed += 1;
      else failures.push(`${scenario.id}: mismatch in finalized record`);
    }

    expect(failures).toEqual([]);
    expect(e2eFinalPassed).toBe(MULTI_TURN_SCENARIOS.length);
  });

  afterAll(() => {
    console.log('\n=== AGENT C BENCHMARK SUMMARY ===');
    console.log(JSON.stringify({
      totalCases: benchmark.totalCases,
      completeMatches: benchmark.completeMatches,
      completeRecordAccuracy: Number((benchmark.completeRecordAccuracy * 100).toFixed(2)),
      overallStateValueAccuracy: Number((benchmark.overallStateValueAccuracy * 100).toFixed(2)),
      overallExactValueAccuracyOnExpected: Number((benchmark.overallExactValueAccuracyOnExpected * 100).toFixed(2)),
      missingFieldRate: Number((benchmark.missingFieldRate * 100).toFixed(2)),
      incorrectValueRate: Number((benchmark.incorrectValueRate * 100).toFixed(2)),
      unsupportedInsertionRate: Number((benchmark.unsupportedInsertionRate * 100).toFixed(2)),
      totalUtf16Valid: benchmark.totalUtf16Valid,
      overlapCount: benchmark.overlapCount,
      e2eScenarios: MULTI_TURN_SCENARIOS.length,
      e2eRawOneShotPassed,
      e2eFinalPassed,
      perField: Object.fromEntries(
        Object.entries(benchmark.stats).map(([field, m]) => [
          field,
          {
            tp: m.tp,
            fp: m.fp,
            fn: m.fn,
            tn: m.tn,
            precision: Number((m.precision * 100).toFixed(2)),
            recall: Number((m.recall * 100).toFixed(2)),
            f1: Number((m.f1 * 100).toFixed(2)),
            exactStateVal: `${m.exactStateAndValueMatches}/${benchmark.totalCases}`,
            exactValOnExpected: m.expectedPositiveCount ? `${m.exactValueMatches}/${m.expectedPositiveCount}` : '0/0',
            missing: m.missingFieldCount,
            incorrect: m.incorrectValueCount,
            unsupportedInsertions: m.unsupportedInsertionCount,
          },
        ]),
      ),
      failingCases: benchmark.caseEvaluations
        .filter((c) => !c.completeMatch || c.hasOverlap || !c.validUtf16)
        .map((c) => ({ id: c.id, hasOverlap: c.hasOverlap, discrepancies: c.discrepancies })),
      safetyMatrix,
    }, null, 2));
  });
});
