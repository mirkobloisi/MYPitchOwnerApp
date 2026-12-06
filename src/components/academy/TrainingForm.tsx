import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import {
  HubTraining,
  MAX_REMINDERS,
  TeamDirectory,
  TrainingResult,
  VenuePitch,
  fetchMatchPeople,
  fetchPitchIsFree,
  saveHubTraining,
} from '../../lib/academyHub';
import { fill, useAcademyHubLabels } from '../../lib/academyHubLabels';
import type { AcademyRow } from '../../lib/academyData';
import { weeklineColors as colors } from '../../theme/palettes';
import { MAPS_LINK, QUARTERS, atMinutes, clock, dateValue, mapsPlaceName, reminderChoices, reminderLabel, webField } from './MatchForm';
import { Button, CheckRow, Chip, Dialog, ui } from './ui';

// This screen only runs on the web, where the browser's own date and time pickers work best.
const WebInput = 'input' as any;
const WebSelect = 'select' as any;
const WebOption = 'option' as any;

const WEEK_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];

type Props = {
  visible: boolean;
  /** The training being edited, or null for a new one. */
  training: HubTraining | null;
  /** True when later trainings of the same series exist, so an edit can cover them. */
  hasFollowing: boolean;
  initialAcademyId: string | null;
  academies: AcademyRow[];
  directory: TeamDirectory;
  pitches: VenuePitch[];
  onClose: () => void;
  onSaved: (result: { created: boolean; count: number; skipped: number; notified: number }) => void;
};

export default function TrainingForm({ visible, training, hasFollowing, initialAcademyId, academies, directory, pitches, onClose, onSaved }: Props) {
  const l = useAcademyHubLabels();
  const [academyId, setAcademyId] = useState('');
  const [title, setTitle] = useState('');
  const [placeKind, setPlaceKind] = useState<'pitch' | 'maps'>('pitch');
  const [pitchId, setPitchId] = useState<string | null>(null);
  const [mapsUrl, setMapsUrl] = useState('');
  const [day, setDay] = useState('');
  const [start, setStart] = useState(18 * 60);
  const [end, setEnd] = useState(19 * 60 + 30);
  const [notes, setNotes] = useState('');
  const [players, setPlayers] = useState<Set<string>>(new Set());
  const [coaches, setCoaches] = useState<Set<string>>(new Set());
  const [requiresConfirmation, setRequiresConfirmation] = useState(true);
  const [reminders, setReminders] = useState<number[]>([]);
  const [repeat, setRepeat] = useState(false);
  const [everyWeeks, setEveryWeeks] = useState(1);
  const [endMode, setEndMode] = useState<'date' | 'forever'>('date');
  const [until, setUntil] = useState('');
  const [applyTo, setApplyTo] = useState<'this' | 'following'>('this');
  const [pitchFree, setPitchFree] = useState<boolean | null>(null);
  const [loadingPeople, setLoadingPeople] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const playersOf = (id: string) => directory.players.filter((player) => player.academy_ids.includes(id));

  // Fill the form once each time it opens; later refreshes must not undo what was typed.
  useEffect(() => {
    if (!visible) return;
    let current = true;
    setError('');
    setBusy(false);
    setPitchFree(null);
    setApplyTo('this');
    if (training) {
      const startsAt = new Date(training.starts_at);
      const endsAt = new Date(training.ends_at);
      setAcademyId(training.academy_id);
      setTitle(training.title ?? '');
      setPlaceKind(training.pitch_id ? 'pitch' : 'maps');
      setPitchId(training.pitch_id);
      setMapsUrl(training.pitch_id ? '' : training.maps_url ?? '');
      setDay(dateValue(startsAt));
      const startMinutes = startsAt.getHours() * 60 + startsAt.getMinutes();
      setStart(startMinutes);
      setEnd(startMinutes + Math.round((endsAt.getTime() - startsAt.getTime()) / 60000));
      setNotes(training.notes ?? '');
      setRequiresConfirmation(training.requires_confirmation);
      setRepeat(false);
      setPlayers(new Set());
      setCoaches(new Set());
      setReminders([]);
      setLoadingPeople(true);
      fetchMatchPeople(training.id)
        .then((people) => {
          if (!current) return;
          const invited = new Set(people.attendees.map((row) => row.member_id));
          setPlayers(new Set(playersOf(training.academy_id).filter((player) => invited.has(player.id)).map((player) => player.id)));
          setCoaches(new Set(directory.coaches.filter((coach) => invited.has(coach.id)).map((coach) => coach.id)));
          setReminders(people.reminders.map((row) => row.offset_minutes));
          setLoadingPeople(false);
        })
        .catch(() => { if (current) setError(l.loadError); });
    } else {
      const first = academies.find((academy) => academy.id === initialAcademyId)
        ?? academies.find((academy) => academy.is_main) ?? academies[0];
      const tomorrow = new Date();
      tomorrow.setDate(tomorrow.getDate() + 1);
      const inThreeMonths = new Date();
      inThreeMonths.setMonth(inThreeMonths.getMonth() + 3);
      setAcademyId(first?.id ?? '');
      setTitle('');
      setPlaceKind(pitches.length ? 'pitch' : 'maps');
      setPitchId(pitches.length === 1 ? pitches[0].id : null);
      setMapsUrl('');
      setDay(dateValue(tomorrow));
      setStart(18 * 60);
      setEnd(19 * 60 + 30);
      setNotes('');
      setPlayers(new Set(first ? playersOf(first.id).map((player) => player.id) : []));
      setCoaches(new Set());
      setRequiresConfirmation(true);
      setReminders([]);
      setRepeat(false);
      setEveryWeeks(1);
      setEndMode('date');
      setUntil(dateValue(inThreeMonths));
      setLoadingPeople(false);
    }
    return () => { current = false; };
  }, [visible, training?.id]);

  const startsAt = atMinutes(day, start);
  const endsAt = atMinutes(day, end);
  const chosenPitch = placeKind === 'pitch' ? pitchId : null;
  const startIso = startsAt?.toISOString() ?? '';
  const endIso = endsAt?.toISOString() ?? '';
  const timeChanged = !training || (!!startsAt && !!endsAt
    && (startsAt.getTime() !== new Date(training.starts_at).getTime() || endsAt.getTime() !== new Date(training.ends_at).getTime()));
  const slotChanged = timeChanged || chosenPitch !== training?.pitch_id;
  const repeating = !training && repeat;

  useEffect(() => {
    setPitchFree(null);
    if (!visible || !chosenPitch || !startIso || !endIso || endIso <= startIso) return;
    let current = true;
    const timer = setTimeout(() => {
      fetchPitchIsFree(chosenPitch, startIso, endIso, training?.id ?? null)
        .then((free) => { if (current) setPitchFree(free); })
        .catch(() => { /* Saving checks the pitch again. */ });
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [visible, chosenPitch, startIso, endIso, training?.id]);

  const academy = academies.find((row) => row.id === academyId) ?? null;
  const roster = playersOf(academyId);
  const coachList = useMemo(
    () => directory.coaches
      .filter((coach) => coach.status === 'active' || coaches.has(coach.id))
      .sort((a, b) => Number(b.academy_ids.includes(academyId)) - Number(a.academy_ids.includes(academyId))),
    [directory.coaches, academyId, coaches]
  );

  // A single training cannot take a reminder whose time has passed; in a series the
  // later trainings can, and the database leaves out the ones that no longer fit.
  const reminderPassed = (offset: number) => !repeating && (!startsAt || startsAt.getTime() - offset * 60000 <= Date.now());
  const activeReminders = reminders.filter((offset) => !reminderPassed(offset) || !!training);

  const occurrenceCount = useMemo(() => {
    if (!repeating || endMode !== 'date' || !day || !until) return null;
    const first = atMinutes(day, 0);
    const last = atMinutes(until, 0);
    if (!first || !last || last < first) return null;
    const days = Math.round((last.getTime() - first.getTime()) / 86400000);
    return Math.floor(days / (7 * everyWeeks)) + 1;
  }, [repeating, endMode, day, until, everyWeeks]);

  function chooseAcademy(id: string) {
    setAcademyId(id);
    setPlayers(new Set(playersOf(id).map((player) => player.id)));
  }

  function toggle(set: Set<string>, id: string) {
    const next = new Set(set);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  }

  async function save() {
    if (busy || loadingPeople) return;
    const link = mapsUrl.trim();
    if (!academy) { setError(l.needAcademy); return; }
    if (placeKind === 'maps' && link && !MAPS_LINK.test(link)) { setError(l.mapsInvalid); return; }
    if (!startsAt || !endsAt || endsAt <= startsAt) { setError(l.needTime); return; }
    if (timeChanged && startsAt.getTime() <= Date.now()) { setError(l.needFuture); return; }
    if (chosenPitch && slotChanged && pitchFree === false) { setError(l.pitchBusy); return; }
    if (repeating && endMode === 'date' && (!until || until < day)) { setError(l.needRepeatDate); return; }
    setBusy(true);
    setError('');
    try {
      const result: TrainingResult = await saveHubTraining({
        sessionId: training?.id ?? null,
        academyId: academy.id,
        startsAt: startsAt.toISOString(),
        endsAt: endsAt.toISOString(),
        pitchId: chosenPitch,
        locationName: chosenPitch ? null : link ? (link === training?.maps_url ? training.location_name : mapsPlaceName(link)) : null,
        mapsUrl: chosenPitch ? null : link || null,
        title,
        notes,
        playerIds: roster.filter((player) => players.has(player.id)).map((player) => player.id),
        coachIds: [...coaches],
        requiresConfirmation,
        reminders: activeReminders,
        repeatEveryWeeks: repeating ? everyWeeks : null,
        repeatUntil: repeating && endMode === 'date' ? until : null,
        openEnded: repeating && endMode === 'forever',
        applyTo: training && hasFollowing ? applyTo : 'this',
      });
      onSaved({ created: !training, count: result.created ?? 1, skipped: result.skipped?.length ?? 0, notified: result.notified });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : l.loadError);
    } finally {
      setBusy(false);
    }
  }

  const selectedPlayers = roster.filter((player) => players.has(player.id)).length;
  const endOptions = Array.from(new Set([...Array.from({ length: 32 }, (_, index) => start + (index + 1) * 15), end]))
    .filter((minutes) => minutes > start && minutes <= 24 * 60)
    .sort((a, b) => a - b);
  const startOptions = Array.from(new Set([...QUARTERS, start])).sort((a, b) => a - b);

  return (
    <Dialog
      visible={visible}
      title={training ? l.editTraining : l.newTraining}
      subtitle={l.trainingIntro}
      onClose={onClose}
      closeLabel={l.close}
      width={920}
      footer={(
        <View style={styles.footer}>
          {error ? <Text style={[ui.error, styles.footerError]} accessibilityRole="alert">{error}</Text> : <View style={styles.footerSpacer} />}
          <Button tone="outline" label={l.cancel} onPress={onClose} />
          <Button label={training ? l.saveChanges : l.saveTraining} icon="calendar" busy={busy} disabled={loadingPeople} onPress={() => { void save(); }} />
        </View>
      )}
    >
      <View style={styles.columns}>
        <View style={styles.column}>
          <View>
            <Text style={ui.label}>{l.yourTeam}</Text>
            <View style={ui.chipRow}>
              {(training ? academies.filter((row) => row.id === training.academy_id) : academies).map((row) => (
                <Chip key={row.id} icon="shield-outline" label={row.name} active={row.id === academyId} onPress={() => { if (!training) chooseAcademy(row.id); }} />
              ))}
            </View>
          </View>

          <View>
            <Text style={ui.label}>{l.trainingTitle}</Text>
            <TextInput value={title} onChangeText={setTitle} style={ui.input} placeholder={l.trainingTitlePlaceholder} placeholderTextColor={colors.greyDark} accessibilityLabel={l.trainingTitle} maxLength={140} />
          </View>

          <View style={styles.group}>
            <Text style={[ui.label, styles.noMargin]}>{l.place}</Text>
            <View style={ui.chipRow}>
              <Chip icon="football-outline" label={l.ownPitch} active={placeKind === 'pitch'} onPress={() => setPlaceKind('pitch')} />
              <Chip icon="location-outline" label={l.mapsPlace} active={placeKind === 'maps'} onPress={() => setPlaceKind('maps')} />
            </View>
            {placeKind === 'pitch' ? (
              pitches.length === 0 ? <Text style={ui.hint}>{l.noOwnPitch}</Text> : (
                <>
                  <View style={ui.chipRow}>
                    {pitches.map((pitch) => <Chip key={pitch.id} label={pitch.name} active={pitchId === pitch.id} onPress={() => setPitchId(pitchId === pitch.id ? null : pitch.id)} />)}
                  </View>
                  {chosenPitch && pitchFree !== null ? (
                    <Text style={pitchFree || !slotChanged ? ui.success : ui.error}>{pitchFree || !slotChanged ? l.pitchFree : l.pitchBusy}</Text>
                  ) : null}
                  <Text style={ui.hint}>{l.trainingPitchBlocks}</Text>
                </>
              )
            ) : (
              <TextInput value={mapsUrl} onChangeText={setMapsUrl} style={ui.input} placeholder={l.mapsPlaceholder} placeholderTextColor={colors.greyDark} accessibilityLabel={l.mapsPlace} autoCapitalize="none" autoCorrect={false} keyboardType="url" />
            )}
          </View>

          <View style={styles.timeRow}>
            <View style={styles.dateField}>
              <Text style={ui.label}>{l.date}</Text>
              <WebInput type="date" aria-label={l.date} value={day} min={training ? undefined : dateValue(new Date())} onChange={(event: any) => setDay(event.target.value)} style={webField} />
            </View>
            <View style={styles.timeField}>
              <Text style={ui.label}>{l.trainingStart}</Text>
              <WebSelect aria-label={l.trainingStart} value={start} onChange={(event: any) => { const next = Number(event.target.value); setEnd(Math.min(24 * 60, next + Math.max(15, end - start))); setStart(next); }} style={webField}>
                {startOptions.map((minutes) => <WebOption key={minutes} value={minutes}>{clock(minutes)}</WebOption>)}
              </WebSelect>
            </View>
            <View style={styles.timeField}>
              <Text style={ui.label}>{l.endTime}</Text>
              <WebSelect aria-label={l.endTime} value={end} onChange={(event: any) => setEnd(Number(event.target.value))} style={webField}>
                {endOptions.map((minutes) => <WebOption key={minutes} value={minutes}>{clock(minutes)}</WebOption>)}
              </WebSelect>
            </View>
          </View>

          {training ? (
            hasFollowing ? (
              <View style={styles.group}>
                <Text style={[ui.label, styles.noMargin]}>{l.applyTitle}</Text>
                <View style={ui.chipRow}>
                  <Chip label={l.applyThis} active={applyTo === 'this'} onPress={() => setApplyTo('this')} />
                  <Chip label={l.applyFollowing} active={applyTo === 'following'} onPress={() => setApplyTo('following')} />
                </View>
              </View>
            ) : null
          ) : (
            <View style={styles.group}>
              <Text style={[ui.label, styles.noMargin]}>{l.repeatTitle}</Text>
              <View style={ui.chipRow}>
                <Chip label={l.repeatNone} active={!repeat} onPress={() => setRepeat(false)} />
                <Chip icon="repeat-outline" label={l.repeatWeekly} active={repeat && everyWeeks === 1} onPress={() => { setRepeat(true); setEveryWeeks(1); }} />
                <Chip icon="repeat-outline" label={repeat && everyWeeks > 1 ? fill(l.repeatEvery, { count: everyWeeks }) : fill(l.repeatEvery, { count: 2 })} active={repeat && everyWeeks > 1} onPress={() => { setRepeat(true); if (everyWeeks === 1) setEveryWeeks(2); }} />
              </View>
              {repeat && everyWeeks > 1 ? (
                <View style={ui.chipRow}>
                  {WEEK_CHOICES.filter((count) => count > 1).map((count) => <Chip key={count} label={String(count)} active={everyWeeks === count} onPress={() => setEveryWeeks(count)} />)}
                </View>
              ) : null}
              {repeat ? (
                <>
                  <Text style={[ui.label, styles.noMargin]}>{l.repeatUntil}</Text>
                  <View style={ui.chipRow}>
                    <Chip label={l.repeatUntilDate} active={endMode === 'date'} onPress={() => setEndMode('date')} />
                    <Chip label={l.repeatForever} active={endMode === 'forever'} onPress={() => setEndMode('forever')} />
                  </View>
                  {endMode === 'date' ? (
                    <>
                      <WebInput type="date" aria-label={l.repeatUntil} value={until} min={day || undefined} onChange={(event: any) => setUntil(event.target.value)} style={webField} />
                      {occurrenceCount ? <Text style={ui.hint}>{fill(l.repeatCount, { count: occurrenceCount })}</Text> : null}
                    </>
                  ) : <Text style={ui.hint}>{l.repeatForeverHint}</Text>}
                </>
              ) : null}
            </View>
          )}

          <View>
            <Text style={ui.label}>{l.notes}</Text>
            <TextInput value={notes} onChangeText={setNotes} style={[ui.input, ui.textArea]} multiline placeholder={l.notesPlaceholder} placeholderTextColor={colors.greyDark} accessibilityLabel={l.notes} maxLength={1000} />
          </View>
        </View>

        <View style={styles.column}>
          <Text style={ui.cardTitle}>{l.who}</Text>
          {loadingPeople ? <ActivityIndicator color={colors.blueLight} /> : null}
          <View style={styles.group}>
            <View style={styles.listHeader}>
              <Text style={[ui.label, styles.listTitle]}>{l.players} · {fill(l.selected, { count: selectedPlayers })}</Text>
              {roster.length ? (
                <>
                  <Button small tone="outline" label={l.selectAll} disabled={selectedPlayers === roster.length} onPress={() => setPlayers(new Set(roster.map((player) => player.id)))} />
                  <Button small tone="outline" label={l.deselectAll} disabled={selectedPlayers === 0} onPress={() => setPlayers(new Set())} />
                </>
              ) : null}
            </View>
            {roster.length ? (
              <ScrollView nestedScrollEnabled style={styles.list} contentContainerStyle={styles.listContent}>
                {roster.map((player) => <CheckRow key={player.id} label={player.full_name} checked={players.has(player.id)} onPress={() => setPlayers((current) => toggle(current, player.id))} />)}
              </ScrollView>
            ) : <Text style={ui.hint}>{l.noAcademyPlayers}</Text>}
          </View>

          <View style={styles.group}>
            <View style={styles.listHeader}>
              <Text style={[ui.label, styles.listTitle]}>{l.coaches} · {fill(l.selected, { count: coaches.size })}</Text>
              {coachList.length ? (
                <>
                  <Button small tone="outline" label={l.selectAll} disabled={coachList.every((coach) => coaches.has(coach.id))} onPress={() => setCoaches(new Set(coachList.map((coach) => coach.id)))} />
                  <Button small tone="outline" label={l.deselectAll} disabled={coaches.size === 0} onPress={() => setCoaches(new Set())} />
                </>
              ) : null}
            </View>
            {coachList.length ? (
              <ScrollView nestedScrollEnabled style={styles.list} contentContainerStyle={styles.listContent}>
                {coachList.map((coach) => <CheckRow key={coach.id} label={coach.full_name} hint={coach.academy_ids.includes(academyId) ? l.assignedCoach : undefined} checked={coaches.has(coach.id)} onPress={() => setCoaches((current) => toggle(current, coach.id))} />)}
              </ScrollView>
            ) : <Text style={ui.hint}>{l.noOwnerCoaches}</Text>}
          </View>

          <View style={styles.group}>
            <Text style={[ui.label, styles.noMargin]}>{l.confirmTitle}</Text>
            <View style={ui.chipRow}>
              <Chip icon="checkmark-circle-outline" label={l.confirmAsk} active={requiresConfirmation} onPress={() => setRequiresConfirmation(true)} />
              <Chip icon="notifications-outline" label={l.confirmSkip} active={!requiresConfirmation} onPress={() => setRequiresConfirmation(false)} />
            </View>
            <Text style={ui.hint}>{l.confirmHint}</Text>
          </View>

          <View style={styles.group}>
            <Text style={[ui.label, styles.noMargin]}>{l.reminders}</Text>
            <Text style={ui.hint}>{l.remindersHint}</Text>
            <View style={ui.chipRow}>
              {reminderChoices(activeReminders).map((offset) => {
                const active = activeReminders.includes(offset);
                return (
                  <Chip
                    key={offset}
                    icon={active ? 'notifications' : undefined}
                    label={reminderLabel(l, offset)}
                    active={active}
                    disabled={!active && (activeReminders.length >= MAX_REMINDERS || reminderPassed(offset))}
                    onPress={() => setReminders(active ? activeReminders.filter((value) => value !== offset) : [...activeReminders, offset])}
                  />
                );
              })}
            </View>
          </View>
        </View>
      </View>
    </Dialog>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 22 },
  column: { flexGrow: 1, flexShrink: 1, flexBasis: 340, minWidth: 0, gap: 16 },
  group: { gap: 9 },
  noMargin: { marginBottom: 0 },
  timeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  dateField: { flexGrow: 1, flexShrink: 1, flexBasis: 170 },
  timeField: { flexGrow: 1, flexShrink: 1, flexBasis: 100 },
  listHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  listTitle: { flexGrow: 1, marginBottom: 0 },
  list: { maxHeight: 238, flexGrow: 0 },
  listContent: { gap: 6 },
  footer: { flexGrow: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 9 },
  footerError: { flexGrow: 1, flexShrink: 1, flexBasis: 200 },
  footerSpacer: { flexGrow: 1 },
});
