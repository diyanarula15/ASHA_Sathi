import { dateInTimeZone, systemClock, type Clock } from '../domain/clock';
import type { AncStage, Beneficiary } from '../domain/types';

type Seed = {
  id: string;
  name: string;
  husbandName: string;
  householdLabel: string;
  ancStage: AncStage;
  dueInDays: number;
};

/** Entirely fictional records; IDs and household numbers intentionally differ. */
const seeds: readonly Seed[] = [
  { id: 'P01', name: 'सुनीता देवी', husbandName: 'रमेश', householdLabel: '12', ancStage: 3, dueInDays: 0 },
  { id: 'P02', name: 'कमला देवी', husbandName: 'सुरेश', householdLabel: '8', ancStage: 1, dueInDays: 1 },
  { id: 'P03', name: 'रेखा देवी', husbandName: 'मोहन', householdLabel: '19', ancStage: 2, dueInDays: 2 },
  { id: 'P04', name: 'मीना देवी', husbandName: 'दिनेश', householdLabel: '4', ancStage: 4, dueInDays: -1 },
  { id: 'P05', name: 'सुनीता देवी', husbandName: 'महेश', householdLabel: '27', ancStage: 2, dueInDays: 0 },
  { id: 'P06', name: 'आशा देवी', husbandName: 'राजेश', householdLabel: '31', ancStage: 1, dueInDays: 3 },
  { id: 'P07', name: 'पूजा देवी', husbandName: 'विनोद', householdLabel: '16', ancStage: 3, dueInDays: 4 },
  { id: 'P08', name: 'गीता देवी', husbandName: 'अशोक', householdLabel: '22', ancStage: 4, dueInDays: 7 },
];

/** UTC is used only for arithmetic on an already resolved IST calendar date. */
function offsetCalendarDate(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function createBeneficiaries(clock: Clock = systemClock): Beneficiary[] {
  const today = dateInTimeZone(clock());

  return seeds.map(({ dueInDays, ...seed }) =>
    Object.freeze({
      ...seed,
      visitType: 'ANC' as const,
      dueDate: offsetCalendarDate(today, dueInDays),
    }),
  );
}
