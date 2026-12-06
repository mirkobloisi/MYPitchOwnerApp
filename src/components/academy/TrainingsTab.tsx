import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { HubTraining, MatchPeople, TeamDirectory, VenuePitch, deleteHubTrainings, fetchMatchPeople } from '../../lib/academyHub';
import { fill, useAcademyHubLabels } from '../../lib/academyHubLabels';
import type { AcademyRow } from '../../lib/academyData';
import { weeklineColors as colors } from '../../theme/palettes';
import { reminderLabel } from './MatchForm';
import TrainingForm from './TrainingForm';
import { Button, Card, Chip, Dialog, Empty, Initials, SearchBox, ui } from './ui';

type Period = 'upcoming' | 'past';

const ALL = 'all';
const WEEK_MS = 7 * 86400000;

type Props = {
  academies: AcademyRow[];
  directory: TeamDirectory;
  pitches: VenuePitch[];
  trainings: HubTraining[];
  loading: boolean;
  onChanged: () => Promise<void>;
};

export default function TrainingsTab({ academies, directory, pitches, trainings, loading, onChanged }: Props) {
  const l = useAcademyHubLabels();
  const phone = useWindowDimensions().width < 768;
  const [period, setPeriod] = useState<Period>('upcoming');
  const [academyFilter, setAcademyFilter] = useState(ALL);
  const [search, setSearch] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<HubTraining | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [people, setPeople] = useState<MatchPeople | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const academyById = useMemo(() => new Map(academies.map((academy) => [academy.id, academy])), [academies]);
  const nameById = useMemo(
    () => new Map([...directory.players, ...directory.coaches].map((person) => [person.id, person.full_name])),
    [directory]
  );
  const coachIds = useMemo(() => new Set(directory.coaches.map((coach) => coach.id)), [directory.coaches]);

  const details = trainings.find((training) => training.id === detailsId) ?? null;
  const periodOf = (training: HubTraining): Period => new Date(training.ends_at).getTime() < Date.now() ? 'past' : 'upcoming';
  const followingOf = (training: HubTraining) => training.series_id
    ? trainings.filter((row) => row.series_id === training.series_id && row.starts_at > training.starts_at)
    : [];

  const filtered = trainings.filter((training) => academyFilter === ALL || training.academy_id === academyFilter);
  const query = search.trim().toLocaleLowerCase();
  const shown = filtered
    .filter((training) => periodOf(training) === period)
    .filter((training) => !query || [training.title, training.location_name, academyById.get(training.academy_id)?.name]
      .some((part) => part?.toLocaleLowerCase().includes(query)));
  if (period === 'past') shown.reverse();

  /** "Repeats weekly" or "Repeats every 2 weeks", read from the neighbouring trainings of the same series. */
  function seriesLabel(training: HubTraining): string | null {
    if (!training.series_id) return null;
    const mates = trainings.filter((row) => row.series_id === training.series_id).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    if (mates.length < 2) return null;
    const index = mates.findIndex((row) => row.id === training.id);
    const other = mates[index + 1] ?? mates[index - 1];
    const weeks = Math.max(1, Math.round(Math.abs(new Date(other.starts_at).getTime() - new Date(training.starts_at).getTime()) / WEEK_MS));
    return weeks === 1 ? l.seriesWeekly : fill(l.seriesEvery, { count: weeks });
  }

  function openCreate() {
    setNotice('');
    setEditing(null);
    setFormOpen(true);
  }

  useEffect(() => {
    setPeople(null);
    setConfirmDelete(false);
    if (!detailsId) return;
    setError('');
    let current = true;
    fetchMatchPeople(detailsId)
      .then((value) => { if (current) setPeople(value); })
      .catch(() => { if (current) setError(l.loadError); });
    return () => { current = false; };
  }, [detailsId, details?.starts_at]);

  async function remove(training: HubTraining, scope: 'this' | 'following') {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await deleteHubTrainings(training.id, scope);
      await onChanged();
      setDetailsId(null);
      setNotice(l.trainingDeleted);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : l.loadError);
    } finally {
      setBusy(false);
    }
  }

  const dayLabel = (iso: string) => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
  const heading = (training: HubTraining) => training.title?.trim() || academyById.get(training.academy_id)?.name || '';

  const attendees = people?.attendees ?? [];
  const playerRows = attendees.filter((row) => !coachIds.has(row.member_id) && nameById.has(row.member_id));
  const coachRows = attendees.filter((row) => coachIds.has(row.member_id));

  function attendeeList(title: string, rows: MatchPeople['attendees'], showAnswers: boolean) {
    return (
      <View style={styles.group}>
        <Text style={[ui.label, styles.noMargin]}>{title} ({rows.length})</Text>
        {rows.length === 0 ? <Text style={ui.hint}>{l.noneSelected}</Text> : rows.map((row) => (
          <View key={row.member_id} style={styles.attendee}>
            <Initials size={28} name={nameById.get(row.member_id) ?? '?'} tone={coachIds.has(row.member_id) ? 'orange' : 'blue'} />
            <Text style={[ui.rowTitle, ui.flexText]} numberOfLines={1}>{nameById.get(row.member_id)}</Text>
            {showAnswers ? (
              <Text style={[styles.response, row.response === 'going' && styles.going, row.response === 'not_going' && styles.notGoing]}>
                {row.response === 'going' ? l.going : row.response === 'not_going' ? l.notGoing : l.invited}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    );
  }

  function fact(icon: keyof typeof Ionicons.glyphMap, text: string) {
    return (
      <View style={styles.fact}>
        <Ionicons name={icon} size={16} color={colors.blueLight} />
        <Text style={[styles.factText, ui.flexText]}>{text}</Text>
      </View>
    );
  }

  const detailsPeriod = details ? periodOf(details) : 'upcoming';
  const detailsStarted = !!details && new Date(details.starts_at).getTime() <= Date.now();
  const detailsFollowing = details ? followingOf(details).length : 0;

  return (
    <View style={styles.layout}>
      <Card>
        <View style={styles.toolbar}>
          <View style={ui.chipRow}>
            {(['upcoming', 'past'] as Period[]).map((value) => (
              <Chip key={value} label={l[value]} count={filtered.filter((training) => periodOf(training) === value).length} active={period === value} onPress={() => setPeriod(value)} />
            ))}
          </View>
          <View style={styles.spacer} />
          <Button label={l.createTraining} icon="add" onPress={openCreate} style={phone && styles.fullWidth} />
        </View>
        {academies.length > 1 ? (
          <View style={ui.chipRow}>
            <Chip label={l.allAcademies} active={academyFilter === ALL} onPress={() => setAcademyFilter(ALL)} />
            {academies.map((academy) => <Chip key={academy.id} icon="shield-outline" label={academy.name} active={academyFilter === academy.id} onPress={() => setAcademyFilter(academy.id)} />)}
          </View>
        ) : null}
        <SearchBox value={search} onChangeText={setSearch} placeholder={l.searchTraining} />
        {notice ? <Text style={ui.success}>{notice}</Text> : null}

        {loading && trainings.length === 0 ? <ActivityIndicator color={colors.blueLight} style={styles.loading} /> : shown.length === 0 ? (
          <Empty icon="fitness-outline" text={query ? l.nothingFound : period === 'upcoming' ? l.noUpcomingTrainings : l.noPastTrainings} />
        ) : (
          <View>
            {shown.map((training) => {
              const date = new Date(training.starts_at);
              const series = seriesLabel(training);
              return (
                <View key={training.id} style={styles.row}>
                  <Pressable onPress={() => setDetailsId(training.id)} accessibilityRole="button" style={({ hovered, pressed }: any) => [styles.rowMain, hovered && ui.buttonHovered, pressed && ui.pressed]}>
                    <View style={styles.dateBlock}>
                      <Text style={styles.dateDay}>{date.toLocaleDateString(undefined, { weekday: 'short' }).toUpperCase()}</Text>
                      <Text style={styles.dateDate}>{date.toLocaleDateString(undefined, { day: '2-digit', month: 'short' }).toUpperCase()}</Text>
                      <Text style={styles.dateTime}>{timeLabel(training.starts_at)}</Text>
                    </View>
                    <View style={ui.flexText}>
                      <Text style={ui.rowTitle} numberOfLines={2}>{heading(training)}</Text>
                      <Text style={ui.rowHint} numberOfLines={1}>{[academyById.get(training.academy_id)?.name, training.location_name].filter(Boolean).join(' · ') || '—'}</Text>
                      <View style={styles.tags}>
                        {training.pitch_id ? <Text style={styles.tag}>{l.homePitch}</Text> : null}
                        {series ? <Text style={styles.tag}>{series}</Text> : null}
                        {!training.requires_confirmation ? <Text style={styles.tag}>{l.noConfirmationNeeded}</Text> : null}
                      </View>
                    </View>
                    <Ionicons name="chevron-forward" size={17} color={colors.grey} />
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}
      </Card>

      <TrainingForm
        visible={formOpen}
        training={editing}
        hasFollowing={editing ? followingOf(editing).length > 0 : false}
        initialAcademyId={academyFilter === ALL ? null : academyFilter}
        academies={academies}
        directory={directory}
        pitches={pitches}
        onClose={() => setFormOpen(false)}
        onSaved={({ created, count, skipped }) => {
          setFormOpen(false);
          setNotice(created
            ? skipped ? fill(l.trainingCreatedSkipped, { count, skipped }) : count === 1 ? l.trainingCreatedOne : fill(l.trainingCreated, { count })
            : skipped ? fill(l.trainingSavedSkipped, { skipped }) : l.trainingSaved);
          setPeriod('upcoming');
          void onChanged();
        }}
      />

      <Dialog
        visible={!!details}
        title={confirmDelete ? l.deleteTrainingTitle : details ? heading(details) : l.trainingDetails}
        subtitle={confirmDelete ? undefined : l.trainingDetails}
        onClose={() => setDetailsId(null)}
        closeLabel={l.close}
        width={560}
        footer={details ? confirmDelete ? (
          <>
            <Button tone="outline" label={l.keepTraining} onPress={() => setConfirmDelete(false)} />
            {detailsFollowing > 0 ? <Button tone="danger" label={l.deleteScopeFollowing} busy={busy} onPress={() => { void remove(details, 'following'); }} /> : null}
            <Button tone="danger" label={l.deleteScopeThis} busy={busy} onPress={() => { void remove(details, 'this'); }} />
          </>
        ) : detailsPeriod === 'past' || detailsStarted ? undefined : (
          <>
            <Button tone="danger" label={l.deleteTraining} onPress={() => setConfirmDelete(true)} />
            <Button label={l.editTraining} icon="create-outline" onPress={() => { setNotice(''); setEditing(details); setFormOpen(true); setDetailsId(null); }} />
          </>
        ) : undefined}
      >
        {!details ? null : confirmDelete ? (
          <>
            <Text style={ui.hint}>{l.deleteTrainingBody}</Text>
            {error ? <Text style={ui.error}>{error}</Text> : null}
          </>
        ) : (
          <>
            <View style={styles.group}>
              {fact('calendar-outline', `${dayLabel(details.starts_at)}, ${timeLabel(details.starts_at)} – ${timeLabel(details.ends_at)}`)}
              {fact('location-outline', details.location_name || '—')}
              {details.maps_url ? <Button small tone="outline" icon="map-outline" label={l.openMaps} onPress={() => { void Linking.openURL(details.maps_url!); }} style={styles.mapsButton} /> : null}
              {seriesLabel(details) ? fact('repeat-outline', seriesLabel(details)!) : null}
              {fact(details.announced_at ? 'checkmark-done-outline' : 'time-outline', details.announced_at ? l.notifiedYes : l.notifiedLater)}
              {!details.requires_confirmation ? fact('notifications-outline', l.noConfirmationNeeded) : null}
              {details.notes ? fact('document-text-outline', details.notes) : null}
            </View>
            {error ? <Text style={ui.error}>{error}</Text> : null}
            {!people ? (error ? null : <ActivityIndicator color={colors.blueLight} />) : (
              <>
                {people.reminders.length ? (
                  <View style={styles.group}>
                    <Text style={[ui.label, styles.noMargin]}>{l.reminders}</Text>
                    {people.reminders.map((reminder) => (
                      <View key={reminder.offset_minutes}>
                        {fact(reminder.sent_at && !reminder.skipped ? 'checkmark-done-outline' : 'notifications-outline',
                          `${reminderLabel(l, reminder.offset_minutes)}${reminder.sent_at ? ` · ${reminder.skipped ? l.reminderPassed : l.reminderSent}` : ''}`)}
                      </View>
                    ))}
                  </View>
                ) : null}
                {attendeeList(l.players, playerRows, details.requires_confirmation)}
                {attendeeList(l.coaches, coachRows, details.requires_confirmation)}
              </>
            )}
          </>
        )}
      </Dialog>
    </View>
  );
}

const styles = StyleSheet.create({
  layout: { width: '100%' },
  toolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  spacer: { flexGrow: 1 },
  fullWidth: { width: '100%' },
  loading: { marginVertical: 28 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.borderSoft },
  rowMain: { flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 13, paddingVertical: 4 },
  dateBlock: { width: 66, alignItems: 'center', paddingVertical: 7, borderRadius: 8, backgroundColor: colors.blueSoft },
  dateDay: { color: colors.grey, fontSize: 10.5, fontWeight: '700' },
  dateDate: { color: colors.white, fontSize: 13, fontWeight: '800' },
  dateTime: { color: colors.blueLight, fontSize: 12.5, fontWeight: '700' },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 5 },
  tag: { color: colors.blueLight, backgroundColor: colors.blueSoft, fontSize: 11, fontWeight: '700', paddingHorizontal: 7, paddingVertical: 2, borderRadius: 5, overflow: 'hidden' },
  group: { gap: 9 },
  noMargin: { marginBottom: 0 },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  factText: { color: colors.greySoft, fontSize: 14, lineHeight: 19 },
  mapsButton: { alignSelf: 'flex-start', marginLeft: 26 },
  attendee: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  response: { color: colors.grey, backgroundColor: colors.backgroundSoft, fontSize: 11.5, fontWeight: '700', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 5, overflow: 'hidden' },
  going: { color: colors.blueLight, backgroundColor: colors.blueSoft },
  notGoing: { color: colors.orange, backgroundColor: colors.orangeSoft },
});
