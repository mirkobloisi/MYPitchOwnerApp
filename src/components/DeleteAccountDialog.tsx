import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { useLanguage } from '../i18n/LanguageContext';
import { supabase } from '../lib/supabase';
import { weeklineColors as colors } from '../theme/palettes';

const SUPPORT_EMAIL = 'support@mypitchbookings.com';

type Preview = {
  account_type: 'owner' | 'staff';
  booked_matches: number;
  open_matches: number;
  last_match_at: string | null;
  payments_processing: number;
  academies: number;
  eligible: boolean;
  email: string;
  link_sent_at: string | null;
};

const copy = {
  en: {
    title: 'Delete account', cancel: 'Cancel', close: 'Close', send: 'Email me the link', again: 'Send again',
    bookingsTitle: 'You still have MYPitch bookings',
    bookings: 'MYPitch bookings still to be played: {count}, the last on {date}. To delete your account:',
    step1: 'Pause all your pitches, so no new bookings come in.',
    step2: 'Clear the bookings. Matches still waiting for players can be cancelled from the Agenda. Confirmed matches must be played, unless weather or an emergency stops them.',
    step3: 'Then press Delete account again.',
    paymentTitle: 'A payment is still processing',
    payment: 'A MYPitch payment to you is still being processed. Try again in a few days, or write to {support} if this message stays.',
    intro: 'We email a link to {email}. Nothing changes until you press the button on the page it opens. Then:',
    signIn: 'Your name, contact details, photos and sign-in are removed, in every MYPitch app.',
    pitches: 'Your sports centre and its pitches are closed, and your team loses access.',
    academy: 'Your academy is removed with its trainings, matches and chats. Families lose access to it.',
    staff: 'Your access to the sports centre ends.',
    records: 'Booking and payment records are kept as long as the law requires.',
    sentTitle: 'Check your email',
    sent: 'We sent a link to {email}. It works for 24 hours. Your account stays open until you press the button on that page.',
    error: 'This did not work. Check your connection and try again, or write to {support}.',
  },
  el: {
    title: 'Διαγραφή λογαριασμού', cancel: 'Ακύρωση', close: 'Κλείσιμο', send: 'Στείλτε μου τον σύνδεσμο', again: 'Αποστολή ξανά',
    bookingsTitle: 'Έχετε ακόμη κρατήσεις MYPitch',
    bookings: 'Κρατήσεις MYPitch που δεν έχουν παιχτεί: {count}, η τελευταία στις {date}. Για να διαγράψετε τον λογαριασμό:',
    step1: 'Θέστε όλα τα γήπεδά σας σε παύση, ώστε να μην έρχονται νέες κρατήσεις.',
    step2: 'Καθαρίστε τις κρατήσεις. Οι αγώνες που ψάχνουν ακόμη παίκτες ακυρώνονται από την Ατζέντα. Οι επιβεβαιωμένοι αγώνες πρέπει να παιχτούν, εκτός αν τους εμποδίσει ο καιρός ή έκτακτη ανάγκη.',
    step3: 'Μετά πατήστε ξανά Διαγραφή λογαριασμού.',
    paymentTitle: 'Μια πληρωμή είναι σε εξέλιξη',
    payment: 'Μια πληρωμή MYPitch προς εσάς βρίσκεται ακόμη σε επεξεργασία. Δοκιμάστε ξανά σε λίγες ημέρες, ή γράψτε στο {support} αν το μήνυμα παραμένει.',
    intro: 'Στέλνουμε έναν σύνδεσμο στο {email}. Τίποτα δεν αλλάζει μέχρι να πατήσετε το κουμπί στη σελίδα που ανοίγει. Τότε:',
    signIn: 'Το όνομα, τα στοιχεία επικοινωνίας, οι φωτογραφίες και η σύνδεσή σας διαγράφονται, σε κάθε εφαρμογή MYPitch.',
    pitches: 'Το αθλητικό κέντρο και τα γήπεδά σας κλείνουν, και η ομάδα σας χάνει την πρόσβαση.',
    academy: 'Η ακαδημία σας διαγράφεται μαζί με τις προπονήσεις, τους αγώνες και τις συνομιλίες. Οι οικογένειες χάνουν την πρόσβαση.',
    staff: 'Η πρόσβασή σας στο αθλητικό κέντρο λήγει.',
    records: 'Τα αρχεία κρατήσεων και πληρωμών διατηρούνται όσο απαιτεί ο νόμος.',
    sentTitle: 'Ελέγξτε το email σας',
    sent: 'Στείλαμε έναν σύνδεσμο στο {email}. Ισχύει για 24 ώρες. Ο λογαριασμός μένει ανοιχτός μέχρι να πατήσετε το κουμπί σε εκείνη τη σελίδα.',
    error: 'Δεν ολοκληρώθηκε. Ελέγξτε τη σύνδεση και δοκιμάστε ξανά, ή γράψτε στο {support}.',
  },
  ru: {
    title: 'Удалить аккаунт', cancel: 'Отмена', close: 'Закрыть', send: 'Прислать ссылку', again: 'Отправить ещё раз',
    bookingsTitle: 'У вас ещё есть бронирования MYPitch',
    bookings: 'Бронирования MYPitch, которые ещё не сыграны: {count}, последнее — {date}. Чтобы удалить аккаунт:',
    step1: 'Поставьте все поля на паузу, чтобы не поступали новые бронирования.',
    step2: 'Освободите календарь. Матчи, где ещё набирают игроков, можно отменить в расписании. Подтверждённые матчи нужно сыграть, если этому не помешают погода или чрезвычайная ситуация.',
    step3: 'Затем снова нажмите «Удалить аккаунт».',
    paymentTitle: 'Платёж ещё обрабатывается',
    payment: 'Платёж MYPitch в вашу пользу ещё обрабатывается. Попробуйте через несколько дней или напишите на {support}, если сообщение не исчезнет.',
    intro: 'Мы отправим ссылку на {email}. Ничего не изменится, пока вы не нажмёте кнопку на открывшейся странице. После этого:',
    signIn: 'Ваше имя, контакты, фотографии и вход удаляются во всех приложениях MYPitch.',
    pitches: 'Ваш спортивный центр и поля закрываются, а команда теряет доступ.',
    academy: 'Ваша академия удаляется вместе с тренировками, матчами и чатами. Семьи теряют к ней доступ.',
    staff: 'Ваш доступ к спортивному центру прекращается.',
    records: 'Записи о бронированиях и платежах хранятся столько, сколько требует закон.',
    sentTitle: 'Проверьте почту',
    sent: 'Мы отправили ссылку на {email}. Она действует 24 часа. Аккаунт остаётся открытым, пока вы не нажмёте кнопку на той странице.',
    error: 'Не получилось. Проверьте соединение и попробуйте ещё раз или напишите на {support}.',
  },
};

const LOCALES = { en: 'en-GB', el: 'el-GR', ru: 'ru-RU' };

export default function DeleteAccountDialog({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { language } = useLanguage();
  const { height } = useWindowDimensions();
  const c = copy[language] ?? copy.en;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async (fn: 'account_deletion_preview' | 'request_account_deletion') => {
    setBusy(true);
    setFailed(false);
    const { data, error } = await supabase.rpc(fn);
    if (error) setFailed(true);
    else setPreview(data as unknown as Preview);
    setBusy(false);
  }, []);

  useEffect(() => {
    if (!visible) return;
    setPreview(null);
    void run('account_deletion_preview');
  }, [visible, run]);

  const bookings = preview ? preview.booked_matches + preview.open_matches : 0;
  const view = !preview ? 'loading' : !preview.eligible ? 'blocked' : preview.link_sent_at ? 'sent' : 'ready';
  const title =
    view === 'blocked' ? (bookings > 0 ? c.bookingsTitle : c.paymentTitle) : view === 'sent' ? c.sentTitle : c.title;
  const lastMatch = preview?.last_match_at
    ? new Date(preview.last_match_at).toLocaleDateString(LOCALES[language] ?? LOCALES.en, { day: 'numeric', month: 'long' })
    : '';
  const effects = preview
    ? preview.account_type === 'owner'
      ? [c.signIn, c.pitches, ...(preview.academies > 0 ? [c.academy] : []), c.records]
      : [c.signIn, c.staff, c.records]
    : [];

  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={() => !busy && onClose()}>
      <Pressable style={styles.backdrop} onPress={() => !busy && onClose()}>
        <Pressable style={[styles.card, { maxHeight: height - 80 }]} onPress={() => {}}>
          <View style={styles.head}>
            <Text style={styles.title}>{title}</Text>
            <Pressable onPress={() => !busy && onClose()} accessibilityRole="button" accessibilityLabel={c.close} hitSlop={10}>
              <Ionicons name="close" size={23} color={colors.grey} />
            </Pressable>
          </View>

          <ScrollView style={styles.scroll}>
            {view === 'loading' && !failed ? <ActivityIndicator color={colors.blueLight} style={styles.spinner} /> : null}

            {view === 'blocked' && bookings > 0 ? (
              <>
                <Text style={styles.body}>{c.bookings.replace('{count}', String(bookings)).replace('{date}', lastMatch)}</Text>
                {[c.step1, c.step2, c.step3].map((step, index) => <Point key={step} mark={`${index + 1}.`} text={step} />)}
              </>
            ) : null}
            {view === 'blocked' && bookings === 0 ? (
              <Text style={styles.body}>{c.payment.replace('{support}', SUPPORT_EMAIL)}</Text>
            ) : null}

            {view === 'ready' ? (
              <>
                <Text style={styles.body}>{c.intro.replace('{email}', preview!.email)}</Text>
                {effects.map((effect) => <Point key={effect} mark="•" text={effect} />)}
              </>
            ) : null}

            {view === 'sent' ? <Text style={styles.body}>{c.sent.replace('{email}', preview!.email)}</Text> : null}

            {failed ? <Text style={styles.error} selectable>{c.error.replace('{support}', SUPPORT_EMAIL)}</Text> : null}
          </ScrollView>

          <View style={styles.actions}>
            <Pressable style={styles.outlineButton} onPress={onClose} disabled={busy} accessibilityRole="button">
              <Text style={styles.buttonText}>{view === 'ready' ? c.cancel : c.close}</Text>
            </Pressable>
            {view === 'ready' || view === 'sent' ? (
              <Pressable
                style={view === 'ready' ? styles.dangerButton : styles.outlineButton}
                onPress={() => void run('request_account_deletion')}
                disabled={busy}
                accessibilityRole="button"
              >
                {busy ? <ActivityIndicator size="small" color={colors.white} /> : null}
                <Text style={styles.buttonText}>{view === 'ready' ? c.send : c.again}</Text>
              </Pressable>
            ) : null}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function Point({ mark, text }: { mark: string; text: string }) {
  return (
    <View style={styles.point}>
      <Text style={styles.mark}>{mark}</Text>
      <Text style={styles.pointText}>{text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.68)', alignItems: 'center', justifyContent: 'center', padding: 18 },
  card: { width: '100%', maxWidth: 490, padding: 22, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 },
  title: { flex: 1, color: colors.white, fontSize: 21, fontWeight: '800' },
  scroll: { flexGrow: 0, flexShrink: 1 },
  spinner: { marginVertical: 24 },
  body: { color: colors.greySoft, fontSize: 14, lineHeight: 21, marginBottom: 10 },
  point: { flexDirection: 'row', gap: 8, marginBottom: 7 },
  mark: { color: colors.blueLight, fontSize: 14, lineHeight: 21 },
  pointText: { flex: 1, color: colors.greySoft, fontSize: 14, lineHeight: 21 },
  error: { color: colors.red, fontSize: 13, lineHeight: 19 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 10, marginTop: 14 },
  outlineButton: { minHeight: 40, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderWidth: 1, borderColor: colors.border, borderRadius: 9, backgroundColor: colors.backgroundSoft },
  dangerButton: { minHeight: 40, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, borderRadius: 9, backgroundColor: '#B3261E' },
  buttonText: { color: colors.white, fontSize: 14, fontWeight: '800' },
});
