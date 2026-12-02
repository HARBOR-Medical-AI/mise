/**
 * @file Standing in for what a PACS answer says about a person.
 *
 * A demo runs against a live hospital PACS, and a live PACS answers with
 * the names, record numbers and dates of real patients. This substitutes a
 * stable stand-in for each of those before an answer reaches a screen, so a
 * projector, a screenshot or a recording carries none of them.
 *
 * What this is NOT: anonymisation in the regulatory sense. A record number
 * is seven digits, an accession eight, and a hash of a space that small is
 * enumerable in under a second — so the salt below is what stands between a
 * token and the value behind it. The salt is made once per daemon and never
 * written down, which makes tokens stable through one demo and meaningless
 * after it. Two runs of the same demo do not agree, and that is the point:
 * a pairing leaked from one recording says nothing about any other.
 *
 * The DICOM identifiers are deliberately left alone. They are not shown in
 * a listing and they are what the kernel reconciles an answer against, so
 * standing in for them would break the answer while hiding nothing.
 *
 * @module
 */

import crypto from 'crypto';

/**
 * The secret behind every token, made once per process.
 *
 * A daemon is a session, so this is a session's salt: stable while the
 * demo runs, gone when it ends.
 */
const SALT: Buffer = crypto.randomBytes(32);

/** How many hex characters a stand-in identifier carries. */
const TOKEN_CHARS: number = 8;

/** Family names for the stand-in, chosen to read as names and nothing more. */
const SURNAMES: ReadonlyArray<string> = [
  'ASHDOWN', 'BELLWEATHER', 'CARRICK', 'DUNMORE', 'EASTWICK', 'FAIRHOLM',
  'GRANTLEY', 'HARBOURNE', 'IRVINGTON', 'JARRETT', 'KESTREL', 'LOWNDES',
  'MARCHETTI', 'NORWOOD', 'OAKLEY', 'PENHALE', 'QUILLON', 'RAVENSCAR',
  'STARLING', 'THORNBURY', 'UNDERHILL', 'VANTAGE', 'WESTMARCH', 'YARROW',
];

/** Given names for the stand-in. */
const FORENAMES: ReadonlyArray<string> = [
  'ALDEN', 'BRIONY', 'CASPAR', 'DELPHINE', 'EAMON', 'FENELLA', 'GARETH',
  'HESTER', 'ISOLDE', 'JASPER', 'KERENSA', 'LOWELL', 'MERIEL', 'NEVIN',
  'ORLA', 'PERRIN', 'QUENBY', 'ROSALIND', 'SEVERIN', 'TAMSIN', 'ULRIC',
  'VERITY', 'WYNTER', 'XANTHE',
];

/**
 * The stand-in for one value: stable for this session, opaque outside it.
 *
 * @param value - The real value.
 * @param chars - How many hex characters to keep.
 * @returns The stand-in, or an empty string for an empty value.
 */
export function token_derive(value: string, chars: number = TOKEN_CHARS): string {
  if (value === '') return '';
  return crypto.createHash('sha256').update(SALT).update(value).digest('hex').slice(0, chars);
}

/**
 * A stand-in name, in the form DICOM writes one.
 *
 * The same person reads the same way everywhere in one answer, which is
 * what makes a demo followable; a different session gives a different
 * person the same name and nobody can tell.
 *
 * @param value - The real name.
 * @returns A name of the same shape, carrying nothing of the original.
 */
export function nameStandIn_derive(value: string): string {
  if (value === '') return '';
  const digest: Buffer = crypto.createHash('sha256').update(SALT).update(value).digest();
  const surname: string = SURNAMES[digest[0] % SURNAMES.length] as string;
  const forename: string = FORENAMES[digest[1] % FORENAMES.length] as string;
  return `${surname}^${forename}`;
}

/**
 * Whether a value is a real calendar date written as DICOM writes one:
 * eight digits whose month and day exist (`20240230` does not).
 *
 * @param value - The value.
 * @returns True for a real date.
 *
 * @example
 * ```ts
 * date_isReal('20240229'); // true
 * date_isReal('98769901'); // false
 * ```
 */
export function date_isReal(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const year: number = Number(value.slice(0, 4));
  const month: number = Number(value.slice(4, 6));
  const day: number = Number(value.slice(6, 8));
  const calendar: Date = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
}

/**
 * A study date, coarsened to the month it fell in.
 *
 * Something that is not a real date is withheld rather than passed on: a
 * field a PACS filled with free text, or with digits that only look like a
 * date, may hold anything at all.
 *
 * @param value - A DICOM date, `YYYYMMDD`.
 * @returns The first of that month, or nothing when it is not a real date.
 */
export function date_convertToMonth(value: string): string {
  return date_isReal(value) ? `${value.slice(0, 6)}01` : '';
}

/** How each identifying field is stood in for. */
const STAND_INS: Readonly<Record<string, (value: string) => string>> = {
  PatientID: (value: string): string => token_derive(value),
  PatientName: nameStandIn_derive,
  OtherPatientIDs: (value: string): string => token_derive(value),
  OtherPatientNames: nameStandIn_derive,
  PatientMotherBirthName: nameStandIn_derive,
  AccessionNumber: (value: string): string => token_derive(value),
  // A birth date is withheld whole: an age, with a modality and a small
  // institution, identifies a person where a month of imaging does not.
  PatientBirthDate: (): string => '',
  PatientBirthTime: (): string => '',
  PatientAge: (): string => '',
  PatientAddress: (): string => '',
  PatientTelephoneNumbers: (): string => '',
  StudyDate: date_convertToMonth,
  SeriesDate: date_convertToMonth,
  ReferringPhysicianName: nameStandIn_derive,
  PerformingPhysicianName: nameStandIn_derive,
  OperatorsName: nameStandIn_derive,
  PhysiciansOfRecord: nameStandIn_derive,
  NameOfPhysiciansReadingStudy: nameStandIn_derive,
  InstitutionName: (value: string): string => (value === '' ? '' : `SITE ${token_derive(value, 4)}`),
  InstitutionAddress: (): string => '',
};

/** The fields this stands in for, for a caller that needs to know. */
export const STOOD_IN_FIELDS: ReadonlyArray<string> = Object.keys(STAND_INS);

/**
 * Stands in for one field's value.
 *
 * @param field - The DICOM keyword.
 * @param value - What the PACS said.
 * @returns The stand-in, or the value unchanged when the field identifies nobody.
 */
export function field_standIn(field: string, value: string): string {
  const rule: ((value: string) => string) | undefined = STAND_INS[field];
  return rule === undefined ? value : rule(value);
}

/**
 * The identifying field a key names, however it is spelled.
 *
 * A PACS answer is not always in DICOM's own spelling: a gateway may say
 * `patient_id`, and an operator may type `patientid`. The key is read
 * without case or underscores, so every spelling of an identifying field
 * gets that field's stand-in.
 *
 * @param key - A key, as it arrived.
 * @returns The DICOM keyword it names, or null when it names no identifying field.
 */
export function identifyingField_find(key: string): string | null {
  const plain: string = key.replace(/_/g, '').toLowerCase();
  return STOOD_IN_FIELDS.find((field: string): boolean => field.toLowerCase() === plain) ?? null;
}

/**
 * Stands in for the values in a query's own terms.
 *
 * The line an operator typed is the first thing on a screen and it carries
 * the record number they typed. This rewrites the terms so the echoed line
 * names the same token the rows do — which also ties the line to the answer
 * below it, rather than hiding it behind stars that a PACS would read as a
 * wildcard.
 *
 * @param criteria - The question, as field to value.
 * @returns The question with identifying values stood in for.
 */
export function criteria_standIn(criteria: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(criteria).map(([field, value]: [string, string]): [string, string] =>
      [field, field_standIn(field, value)]),
  );
}
