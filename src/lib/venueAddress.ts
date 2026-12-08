// The sports centre address asked for at owner registration. Add a country or a
// city here when MYPitch starts serving it; `value` is what gets stored.

export type VenueAddress = {
  country: string;
  city: string;
  street: string;
  streetNumber: string;
  postalCode: string;
};

type Names = { en: string; el: string; ru: string };

export const VENUE_COUNTRIES: { value: string; names: Names; postalCode: RegExp; cities: { value: string; names: Names }[] }[] = [
  {
    value: 'Cyprus',
    names: { en: 'Cyprus', el: 'Κύπρος', ru: 'Кипр' },
    postalCode: /^\d{4}$/,
    cities: [{ value: 'Limassol', names: { en: 'Limassol', el: 'Λεμεσός', ru: 'Лимасол' } }],
  },
];

export const EMPTY_VENUE_ADDRESS: VenueAddress = {
  country: 'Cyprus',
  city: 'Limassol',
  street: '',
  streetNumber: '',
  postalCode: '',
};

export const venueAddressCopy = {
  en: {
    title: 'Sports centre address',
    country: 'Country',
    city: 'City',
    street: 'Street',
    streetPlaceholder: 'Street name',
    number: 'Number',
    postalCode: 'Postal code',
    missing: 'Enter the street, number and postal code of your sports centre.',
    badPostalCode: 'The postal code has 4 digits.',
  },
  el: {
    title: 'Διεύθυνση αθλητικού κέντρου',
    country: 'Χώρα',
    city: 'Πόλη',
    street: 'Οδός',
    streetPlaceholder: 'Όνομα οδού',
    number: 'Αριθμός',
    postalCode: 'Ταχυδρομικός κώδικας',
    missing: 'Συμπληρώστε την οδό, τον αριθμό και τον ταχυδρομικό κώδικα του αθλητικού κέντρου.',
    badPostalCode: 'Ο ταχυδρομικός κώδικας έχει 4 ψηφία.',
  },
  ru: {
    title: 'Адрес спортивного центра',
    country: 'Страна',
    city: 'Город',
    street: 'Улица',
    streetPlaceholder: 'Название улицы',
    number: 'Номер дома',
    postalCode: 'Почтовый индекс',
    missing: 'Укажите улицу, номер дома и почтовый индекс спортивного центра.',
    badPostalCode: 'Почтовый индекс состоит из 4 цифр.',
  },
};

type Language = keyof typeof venueAddressCopy;

/** What is still wrong with the address, in the reader's language, or null. */
export function venueAddressError(address: VenueAddress, language: string): string | null {
  const copy = venueAddressCopy[language as Language] ?? venueAddressCopy.en;
  if (!address.street.trim() || !address.streetNumber.trim() || !address.postalCode.trim()) return copy.missing;
  const country = VENUE_COUNTRIES.find((item) => item.value === address.country);
  if (country && !country.postalCode.test(address.postalCode.trim())) return copy.badPostalCode;
  return null;
}
