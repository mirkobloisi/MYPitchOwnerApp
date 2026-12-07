import Ionicons from '@expo/vector-icons/Ionicons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { Text } from 'react-native';

import { AuthButton, AuthPageCard, authText } from '../components/AuthPageCard';
import { useLanguage } from '../i18n/LanguageContext';
import { supabase } from '../lib/supabase';
import { weeklineColors as colors } from '../theme/palettes';

const SUPPORT_EMAIL = 'support@mypitchbookings.com';

const copy = {
  en: {
    title: 'Close your account?',
    intro: 'This cannot be undone. Your MYPitch sign-in and personal details are removed. If you own a sports centre, its pitches, team access and academy are closed too.',
    confirm: 'Close my account',
    keep: 'Keep my account',
    doneTitle: 'Account closed',
    done: 'We have emailed you a confirmation. Thank you for having been with us.',
    blockedTitle: 'Not closed yet',
    blocked: 'A MYPitch booking or payment is now open on your account. Sign in, open Profile and choose Delete account to see what to do.',
    invalid: 'This link has expired or was already used. To close your account, choose Delete account in your Profile again.',
    error: 'This did not work. Check your connection and try again, or write to {support}.',
    back: 'Go to sign in',
  },
  el: {
    title: 'Κλείσιμο του λογαριασμού;',
    intro: 'Δεν μπορεί να αναιρεθεί. Η σύνδεση MYPitch και τα προσωπικά σας στοιχεία διαγράφονται. Αν έχετε αθλητικό κέντρο, κλείνουν και τα γήπεδα, η πρόσβαση της ομάδας και η ακαδημία του.',
    confirm: 'Κλείσιμο του λογαριασμού μου',
    keep: 'Διατήρηση του λογαριασμού',
    doneTitle: 'Ο λογαριασμός έκλεισε',
    done: 'Σας στείλαμε email επιβεβαίωσης. Ευχαριστούμε που ήσασταν μαζί μας.',
    blockedTitle: 'Δεν έκλεισε ακόμη',
    blocked: 'Υπάρχει πλέον ανοιχτή κράτηση ή πληρωμή MYPitch στον λογαριασμό σας. Συνδεθείτε, ανοίξτε το Προφίλ και επιλέξτε Διαγραφή λογαριασμού για να δείτε τι πρέπει να γίνει.',
    invalid: 'Ο σύνδεσμος έληξε ή έχει ήδη χρησιμοποιηθεί. Για να κλείσετε τον λογαριασμό, επιλέξτε ξανά Διαγραφή λογαριασμού στο Προφίλ.',
    error: 'Δεν ολοκληρώθηκε. Ελέγξτε τη σύνδεση και δοκιμάστε ξανά, ή γράψτε στο {support}.',
    back: 'Μετάβαση στη σύνδεση',
  },
  ru: {
    title: 'Закрыть аккаунт?',
    intro: 'Это нельзя отменить. Ваш вход в MYPitch и персональные данные будут удалены. Если у вас спортивный центр, его поля, доступ команды и академия тоже будут закрыты.',
    confirm: 'Закрыть мой аккаунт',
    keep: 'Сохранить аккаунт',
    doneTitle: 'Аккаунт закрыт',
    done: 'Мы отправили вам подтверждение по email. Спасибо, что были с нами.',
    blockedTitle: 'Пока не закрыт',
    blocked: 'На вашем аккаунте теперь есть открытое бронирование или платёж MYPitch. Войдите, откройте Профиль и выберите «Удалить аккаунт», чтобы увидеть, что нужно сделать.',
    invalid: 'Ссылка устарела или уже использована. Чтобы закрыть аккаунт, снова выберите «Удалить аккаунт» в Профиле.',
    error: 'Не получилось. Проверьте соединение и попробуйте ещё раз или напишите на {support}.',
    back: 'Перейти ко входу',
  },
};

/**
 * The page behind the "Confirm account closure" email. Nothing happens until the
 * button is pressed, so an email scanner opening the link cannot close anything.
 */
export default function ConfirmAccountDeletionScreen() {
  const { token } = useLocalSearchParams<{ token?: string }>();
  const router = useRouter();
  const { language } = useLanguage();
  const c = copy[language] ?? copy.en;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [state, setState] = useState<'ask' | 'closed' | 'blocked' | 'invalid'>(token ? 'ask' : 'invalid');

  async function close() {
    setError('');
    setBusy(true);
    try {
      const { data, error: failed } = await supabase.functions.invoke('close-account', { body: { token: String(token) } });
      if (failed || !data?.status) throw failed ?? new Error('No answer');
      // If this browser was signed in to the closed account, forget that sign-in.
      if (data.status === 'closed') {
        const { error: gone } = await supabase.auth.getUser();
        if (gone) await supabase.auth.signOut({ scope: 'local' });
      }
      setState(data.status);
    } catch {
      setError(c.error.replace('{support}', SUPPORT_EMAIL));
    } finally {
      setBusy(false);
    }
  }

  if (state !== 'ask') {
    return (
      <AuthPageCard>
        <Ionicons
          name={state === 'closed' ? 'checkmark-circle' : state === 'blocked' ? 'calendar-outline' : 'link-outline'}
          size={36}
          color={state === 'closed' ? colors.greenLight : colors.greyDark}
          style={{ alignSelf: 'center' }}
        />
        {state === 'invalid' ? null : (
          <Text style={[authText.title, authText.center]}>{state === 'closed' ? c.doneTitle : c.blockedTitle}</Text>
        )}
        <Text style={[authText.intro, authText.center]}>
          {state === 'closed' ? c.done : state === 'blocked' ? c.blocked : c.invalid}
        </Text>
        <AuthButton label={c.back} onPress={() => router.replace('/login')} variant="outline" />
      </AuthPageCard>
    );
  }

  return (
    <AuthPageCard>
      <Ionicons name="trash-outline" size={34} color={colors.blueLight} style={{ alignSelf: 'center' }} />
      <Text style={[authText.title, authText.center]}>{c.title}</Text>
      <Text style={[authText.intro, authText.center]}>{c.intro}</Text>
      {error ? <Text style={[authText.error, authText.center]}>{error}</Text> : null}
      <AuthButton label={c.confirm} onPress={close} busy={busy} variant="danger" />
      <AuthButton label={c.keep} onPress={() => router.replace('/login')} variant="outline" />
    </AuthPageCard>
  );
}
