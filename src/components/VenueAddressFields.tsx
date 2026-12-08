import Ionicons from '@expo/vector-icons/Ionicons';
import React, { RefObject, useRef, useState } from 'react';
import { Pressable, StyleProp, Text, TextInput, TextStyle, View, ViewStyle } from 'react-native';

import { VENUE_COUNTRIES, VenueAddress, venueAddressCopy } from '../lib/venueAddress';
import { weeklineColors as colors } from '../theme/palettes';
import OptionsModal from './OptionsModal';

type Props = {
  value: VenueAddress;
  onChange: (next: VenueAddress) => void;
  language: string;
  /** The registration form's own styles, so these fields match the others. */
  styles: {
    sectionLabel: StyleProp<TextStyle>;
    fields: StyleProp<ViewStyle>;
    fullField: StyleProp<ViewStyle>;
    halfField: StyleProp<ViewStyle>;
    label: StyleProp<TextStyle>;
    input: StyleProp<TextStyle>;
  };
  streetRef: RefObject<TextInput | null>;
  /** Called when the keyboard's "next" leaves the last field. */
  onDone: () => void;
};

export default function VenueAddressFields({ value, onChange, language, styles, streetRef, onDone }: Props) {
  const copy = venueAddressCopy[language as keyof typeof venueAddressCopy] ?? venueAddressCopy.en;
  const names = language === 'el' || language === 'ru' ? language : 'en';
  const [open, setOpen] = useState<'country' | 'city' | null>(null);
  const numberRef = useRef<TextInput>(null);
  const postalRef = useRef<TextInput>(null);

  const country = VENUE_COUNTRIES.find((item) => item.value === value.country) ?? VENUE_COUNTRIES[0];
  const city = country.cities.find((item) => item.value === value.city) ?? country.cities[0];
  const countryOptions = VENUE_COUNTRIES.map((item) => ({ value: item.value, label: item.names[names] }));
  const cityOptions = country.cities.map((item) => ({ value: item.value, label: item.names[names] }));

  const dropdown = (kind: 'country' | 'city', label: string, selected: string) => (
    <View style={styles.halfField}>
      <Text style={styles.label}>{label}</Text>
      <Pressable onPress={() => setOpen(kind)} accessibilityRole="button" accessibilityLabel={`${label}: ${selected}`}>
        <View style={[styles.input as StyleProp<ViewStyle>, { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }]}>
          <Text numberOfLines={1} style={{ color: '#F2F7FA', fontSize: 14, fontWeight: '500', flexShrink: 1 }}>{selected}</Text>
          <Ionicons name="chevron-down" size={16} color="#7693A5" />
        </View>
      </Pressable>
    </View>
  );

  return (
    <>
      <Text style={styles.sectionLabel}>{copy.title}</Text>
      <View style={styles.fields}>
        {dropdown('country', copy.country, country.names[names])}
        {dropdown('city', copy.city, city.names[names])}
        <View style={styles.fullField}>
          <Text style={styles.label}>{copy.street}</Text>
          <TextInput ref={streetRef} value={value.street} onChangeText={(street) => onChange({ ...value, street })} placeholder={copy.streetPlaceholder} placeholderTextColor="#7693A5" autoComplete="street-address" maxLength={120} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => numberRef.current?.focus()} style={styles.input} accessibilityLabel={copy.street} />
        </View>
        <View style={styles.halfField}>
          <Text style={styles.label}>{copy.number}</Text>
          <TextInput ref={numberRef} value={value.streetNumber} onChangeText={(streetNumber) => onChange({ ...value, streetNumber })} placeholder="12" placeholderTextColor="#7693A5" maxLength={20} returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => postalRef.current?.focus()} style={styles.input} accessibilityLabel={copy.number} />
        </View>
        <View style={styles.halfField}>
          <Text style={styles.label}>{copy.postalCode}</Text>
          <TextInput ref={postalRef} value={value.postalCode} onChangeText={(postalCode) => onChange({ ...value, postalCode })} placeholder="3030" placeholderTextColor="#7693A5" keyboardType="number-pad" autoComplete="postal-code" maxLength={12} returnKeyType="next" submitBehavior="submit" onSubmitEditing={onDone} style={styles.input} accessibilityLabel={copy.postalCode} />
        </View>
      </View>
      <OptionsModal
        visible={open !== null}
        title={open === 'city' ? copy.city : copy.country}
        options={open === 'city' ? cityOptions : countryOptions}
        value={open === 'city' ? city.value : country.value}
        onSelect={(next) => {
          if (open === 'city') onChange({ ...value, city: next });
          else {
            const chosen = VENUE_COUNTRIES.find((item) => item.value === next);
            if (chosen) onChange({ ...value, country: next, city: chosen.cities[0].value });
          }
        }}
        onClose={() => setOpen(null)}
        colors={colors}
      />
    </>
  );
}
