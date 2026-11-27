import { isISODate } from '../date';
import { HINDI_NUMBER_WORDS } from './lexicon';

const MONTH_NAMES = [
  'जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून',
  'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर',
] as const;

/** Deterministic cardinal words through 9999, including full calendar years. */
export function numberToHindiWords(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 9999) {
    throw new RangeError('Hindi read-back requires an integer from 0 through 9999.');
  }
  if (value < 100) return HINDI_NUMBER_WORDS[value]!;
  if (value < 1000) {
    const hundreds = Math.floor(value / 100);
    const remainder = value % 100;
    return `${HINDI_NUMBER_WORDS[hundreds]} सौ${remainder ? ` ${numberToHindiWords(remainder)}` : ''}`;
  }
  const thousands = Math.floor(value / 1000);
  const remainder = value % 1000;
  return `${HINDI_NUMBER_WORDS[thousands]} हज़ार${remainder ? ` ${numberToHindiWords(remainder)}` : ''}`;
}

export function formatBPReadback(bp: { systolic: number; diastolic: number }): string {
  return `${numberToHindiWords(bp.systolic)} बाय ${numberToHindiWords(bp.diastolic)}`;
}

export function formatMonthsReadback(months: number): string {
  return `${numberToHindiWords(months)} महीने`;
}

export function formatDateReadback(value: string): string {
  if (!isISODate(value)) throw new RangeError('Date read-back requires a valid ISO calendar date.');
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return `${numberToHindiWords(day)} ${MONTH_NAMES[month - 1]} ${numberToHindiWords(year)}`;
}
