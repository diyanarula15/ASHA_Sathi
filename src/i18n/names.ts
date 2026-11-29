import { getLang } from './locale';

// Display-only Latin spellings for the synthetic fixture names. Stored records and identity checks keep the Hindi name.
// shortcut: fixed table for the 8 demo households; real data would need a transliteration library or a stored Latin name.
const latin: Readonly<Record<string, string>> = {
  'सुनीता देवी': 'Sunita Devi', 'कमला देवी': 'Kamla Devi', 'रेखा देवी': 'Rekha Devi', 'मीना देवी': 'Meena Devi',
  'आशा देवी': 'Asha Devi', 'पूजा देवी': 'Pooja Devi', 'गीता देवी': 'Geeta Devi',
  'रमेश': 'Ramesh', 'सुरेश': 'Suresh', 'मोहन': 'Mohan', 'दिनेश': 'Dinesh', 'महेश': 'Mahesh',
  'राजेश': 'Rajesh', 'विनोद': 'Vinod', 'अशोक': 'Ashok',
};

/** Display-only Latin spelling for search matching regardless of UI language. */
export function latinName(name: string): string {
  return latin[name] ?? name;
}

/** A person's name in the current interface language; unknown names are shown as stored. */
export function personName(name: string): string {
  return getLang() === 'en' ? latin[name] ?? name : name;
}

/** First letter for the initials badge, in the script being shown. */
export function initial(name: string): string {
  const shown = personName(name);
  // Devanagari initials keep a following vowel sign/nukta so the glyph renders whole (e.g. सु).
  return shown.match(/^[ऀ-ॿ][़ा-्]*/)?.[0] ?? shown.charAt(0).toUpperCase();
}
