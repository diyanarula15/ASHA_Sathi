import { describe, expect, it } from 'vitest';
import type { DraftIdentity, EvidenceSpan } from '../../src/domain/engineContracts';
import { parseBPNumber, parseNumber } from '../../src/domain/language/numbers';
import { parseTargetedField, parseVisit } from '../../src/domain/parser/parseVisit';

const draft: DraftIdentity = {
  id: 'opt-draft-1',
  beneficiaryId: 'P01',
  visitType: 'ANC',
  ancStage: 3,
  revision: 1,
  visitDate: '2026-11-29',
};

function assertDisjointValidSpans(transcript: string, spans: readonly EvidenceSpan[]) {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 0; i < sorted.length; i += 1) {
    const s = sorted[i]!;
    expect(s.start).toBeGreaterThanOrEqual(0);
    expect(s.end).toBeGreaterThan(s.start);
    expect(s.end).toBeLessThanOrEqual(transcript.length);
    expect(transcript.slice(s.start, s.end)).toBe(s.text);
    if (i > 0) {
      expect(s.start).toBeGreaterThanOrEqual(sorted[i - 1]!.end);
    }
  }
}

describe('Clinical parser ASR & Hinglish optimizations', () => {
  it('parses Devanagari-transliterated English compound numbers and Hindi variants without fuzzy guessing', () => {
    expect(parseNumber('वन हंड्रड ट्वेलव')).toEqual({ status: 'parsed', value: 112 });
    expect(parseNumber('सेवेंटी फोर')).toEqual({ status: 'parsed', value: 74 });
    expect(parseNumber('सिक्स्टी एट')).toEqual({ status: 'parsed', value: 68 });
    expect(parseNumber('नाइन्टी टू')).toEqual({ status: 'parsed', value: 92 });
    expect(parseNumber('एटी सिक्स')).toEqual({ status: 'parsed', value: 86 });
    expect(parseNumber('सेवेन')).toEqual({ status: 'parsed', value: 7 });
    expect(parseNumber('पिचहत्तर')).toEqual({ status: 'parsed', value: 75 });
    expect(parseBPNumber('वन हंड्रेड')).toEqual({ status: 'parsed', value: 100 });
    expect(parseBPNumber('वन ट्वेंटी')).toEqual({ status: 'parsed', value: 120 });
    // Preposition "फॉर" ("for") must NEVER be globally treated as 4.
    expect(parseNumber('फॉर').status).toBe('unrecognized');
  });

  it('extracts Devanagari Hinglish BP, months, symptom absence, and follow-up cleanly (HG01 / HG04)', () => {
    const hg01 = 'फोर मंथ प्रेग्नेंट बी पी वन हंड्रड ट्वेलव बाई सेवेंटी फोर नौ सिम्टम्स आयरन की गोली दिया नेक्स्ट विजिट आफ्टर वन मंथ';
    const res1 = parseVisit(hg01, { draft, source: 'browser' });
    expect(res1.fields.monthsPregnant.value).toBe(4);
    expect(res1.fields.monthsPregnant.state).toBe('needs_confirmation');
    expect(res1.fields.bp.value).toEqual({ systolic: 112, diastolic: 74 });
    expect(res1.fields.bp.state).toBe('needs_confirmation');
    expect(res1.fields.symptoms.value).toEqual([]);
    expect(res1.fields.symptoms.state).toBe('needs_confirmation');
    expect(res1.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(res1.fields.medicinesGiven.state).toBe('needs_confirmation');
    expect(res1.fields.followUpDate.value).toBe('2026-12-29');
    expect(res1.fields.followUpDate.state).toBe('needs_confirmation');
    assertDisjointValidSpans(hg01, res1.evidenceSpans);

    const hg04 = 'सिक्स मंथ प्रेग्नेंसी ब्लड प्रेशर 136 बाई 86 स्वेलिंग इन फीट एंड माइल्ड फीवर टी टी इंजेक्शन गिवन फॉलो अप आफ्टर सेवेन डेज';
    const res4 = parseVisit(hg04, { draft, source: 'browser' });
    expect(res4.fields.monthsPregnant.value).toBe(6);
    expect(res4.fields.bp.value).toEqual({ systolic: 136, diastolic: 86 });
    expect([...(res4.fields.symptoms.value ?? [])].sort()).toEqual(['fever', 'swelling']);
    expect(res4.fields.medicinesGiven.value).toEqual(['TT']);
    expect(res4.fields.followUpDate.value).toBe('2026-12-06');
    assertDisjointValidSpans(hg04, res4.evidenceSpans);
  });

  it('respects Devanagari "नॉट" negation so "टी टी नॉट गिवन" is absent, never present (safety boundary)', () => {
    const hg14 = 'माइल्ड स्वैलिंग इन फीट आई एफ ए गिवन टी टी नॉट गिवन';
    const res = parseVisit(hg14, { draft, source: 'browser' });
    expect(res.fields.symptoms.value).toEqual(['swelling']);
    expect(res.fields.medicinesGiven.state).toBe('needs_confirmation');
    expect(res.fields.medicinesGiven.value).toEqual(['IFA']);
    const ttFinding = res.fields.medicinesGiven.findings?.find((f) => f.concept === 'TT');
    expect(ttFinding?.status).toBe('absent');
    expect(ttFinding?.context).toBe('negated');
    assertDisjointValidSpans(hg14, res.evidenceSpans);
  });

  it('handles adjacent medicines ("आई एफ ए टी टी दिया") and Devanagari TT variants without span overlap', () => {
    const text = 'आठ महीने की गर्भवती है आई एफ ए टी टी दिया तीन दिन बाद फॉलो अप';
    const res = parseVisit(text, { draft, source: 'browser' });
    expect([...(res.fields.medicinesGiven.value ?? [])].sort()).toEqual(['IFA', 'TT']);
    expect(res.fields.medicinesGiven.state).toBe('needs_confirmation');
    expect(res.fields.followUpDate.value).toBe('2026-12-02');
    assertDisjointValidSpans(text, res.evidenceSpans);
  });

  it('keeps unpunctuated ASR spans strictly disjoint across planned TT, invalid BP, and trailing intervals', () => {
    const cases = [
      'बी पी एक सौ बीस बता अस्सी है सात महीने है अगली बार तिति का टीका लगाया जाएगा और आयरन की गोली देनी है',
      'तीन महीने की गर्भवती है ब्लड प्रेशर एक सौ बताचौंसद है कोई दिक्कत नहीं है फोलिक ऐसिड की गोली दी एक महीने बाद फॉलो अप',
      'मरीज सात महीने की गर्भवती है बीपी एक सौ बीस बता आसी है कोई लक्षण नहीं है आई एफ ए की गोली दे दी दो हफ से बाद अगली जांच है',
      'फॉर मंथ प्रेग्नेंट बी पी एफ एच एच एच बाय सेवेंटी फॉर नॉ सिम्पटम्स आयरन की गोली दिया नेक्स्ट विजिट आफ्टर वन मंथ',
    ];
    for (const transcript of cases) {
      const res = parseVisit(transcript, { draft, source: 'browser' });
      assertDisjointValidSpans(transcript, res.evidenceSpans);
    }

    const targeted75 = parseTargetedField('bp', '125 बटा पिचहत्तर है', { draft, source: 'browser' });
    expect(targeted75.candidate.state).toBe('needs_confirmation');
    expect(targeted75.candidate.value).toEqual({ systolic: 125, diastolic: 75 });
  });

  it('never marks future-planned Hindi vaccination ("लगेगा") as administered and keeps HO13 vocab spans disjoint', () => {
    const ho05 = 'बुखार नहीं है अगले महीने तीती का तीका लगेगा आज वितामिन की गोली दी';
    const res5 = parseVisit(ho05, { draft, source: 'browser' });
    expect(res5.fields.symptoms.state).toBe('needs_confirmation');
    expect(res5.fields.symptoms.value).toEqual([]);
    expect(res5.fields.medicinesGiven.state).toBe('missing');
    expect(res5.fields.medicinesGiven.value).toBeNull();
    assertDisjointValidSpans(ho05, res5.evidenceSpans);

    const ho13 = 'सात महीने बीपी एक सौ चौबिस बटा असी पैरों में भारीपन है लाल खुराक दे दी एक हफ्ते बाद फॉलो अप';
    const res13 = parseVisit(ho13, {
      draft,
      source: 'browser',
      vocabulary: {
        version: 1,
        scopeId: 'test',
        entries: [
          {
            id: 'v1', alias: 'पैरों में भारीपन', normalizedAlias: 'पैरों में भारीपन',
            target: { kind: 'symptom', code: 'swelling' }, enabled: true,
            createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
          },
          {
            id: 'v2', alias: 'लाल खुराक', normalizedAlias: 'लाल खुराक',
            target: { kind: 'medicine', code: 'IFA' }, enabled: true,
            createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z',
          },
        ],
      },
    });
    expect(res13.fields.monthsPregnant.value).toBe(7);
    expect(res13.fields.bp.value).toEqual({ systolic: 124, diastolic: 80 });
    expect(res13.fields.symptoms.value).toEqual(['swelling']);
    expect(res13.fields.medicinesGiven.value).toEqual(['IFA']);
    expect(res13.fields.followUpDate.value).toBe('2026-12-06');
    assertDisjointValidSpans(ho13, res13.evidenceSpans);
  });

  it('parses hosted CPU int8 and WebSpeech BP variants safely without mis-splitting valid 122/80 or pairing ages/months', () => {
    const validCases: Array<[string, { systolic: number; diastolic: number }]> = [
      ['बीपी एक सौ बीस बाईस अस्सी', { systolic: 120, diastolic: 80 }],
      ['बीपी एक सौ बाईस बाय अस्सी', { systolic: 122, diastolic: 80 }],
      ['बी.पी. 130/90', { systolic: 130, diastolic: 90 }],
      ['B.P. 140 by 90', { systolic: 140, diastolic: 90 }],
      ['रक्तचाप 126 बट्टा 82', { systolic: 126, diastolic: 82 }],
      ['ब्लडप्रेशर 130 भाई 90', { systolic: 130, diastolic: 90 }],
      ['BP 120 80', { systolic: 120, diastolic: 80 }],
      ['बीपी एक सौ बीस अस्सी', { systolic: 120, diastolic: 80 }],
    ];
    for (const [text, expected] of validCases) {
      const res = parseVisit(text, { draft, source: 'browser' });
      expect(res.fields.bp.state, text).toBe('needs_confirmation');
      expect(res.fields.bp.value, text).toEqual(expected);
      assertDisjointValidSpans(text, res.evidenceSpans);
    }

    const targetedSpace = parseTargetedField('bp', '130 90', { draft, source: 'browser' });
    expect(targetedSpace.candidate.state).toBe('needs_confirmation');
    expect(targetedSpace.candidate.value).toEqual({ systolic: 130, diastolic: 90 });

    // Safety: never pair a BP reading with a trailing pregnancy duration or 3rd ambiguous number.
    const withMonths = parseVisit('BP 130 7 महीने', { draft, source: 'browser' });
    expect(withMonths.fields.bp.value).toBeNull();
    const withTrailingUnit = parseVisit('BP 130 80 महीने', { draft, source: 'browser' });
    expect(withTrailingUnit.fields.bp.value).toBeNull();

    const tripleNums = parseVisit('BP 120 80 90', { draft, source: 'browser' });
    expect(tripleNums.fields.bp.state).toBe('ambiguous');
    expect(tripleNums.fields.bp.value).toBeNull();
  });
});
