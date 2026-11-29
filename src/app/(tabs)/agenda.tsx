import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import AnimatedPressable from '../../components/AnimatedPressable';
import AnimatedSelectable from '../../components/AnimatedSelectable';
import AnimatedSwap from '../../components/AnimatedSwap';
import AppHeader from '../../components/AppHeader';
import Screen from '../../components/Screen';
import WebAgendaBookingModal from '../../components/WebAgendaBookingModal';
import WebAgendaManageModal from '../../components/WebAgendaManageModal';
import { useTranslation } from '../../i18n/LanguageContext';
import { useAcademyRealtime } from '../../lib/academyRealtime';
import { useAuth } from '../../lib/auth';
import { readBookingReference } from '../../lib/bookingReference';
import {
  AcademySessionOccurrence,
  fetchAgendaRange,
  MatchRow,
  MatchStatus,
  PitchBlockRow,
} from '../../lib/pitchData';
import { isPastDay } from '../../lib/slots';
import { supabase } from '../../lib/supabase';
import { useBreakpoint, WIDE_CONTENT_MAX_WIDTH } from '../../theme/breakpoints';
import { useViewportHeight } from '../../theme/contentZoom';
import { AppColors, weeklineColors } from '../../theme/palettes';
import { useAppTheme } from '../../theme/ThemeContext';
import { radius, spacing } from '../../theme/layout';
import { scaleFont } from '../../theme/typography';

type AgendaEvent =
  | { kind: 'match'; id: string; pitchId: string; startsAt: Date; endsAt: Date; match: MatchRow }
  | { kind: 'block'; id: string; pitchId: string; startsAt: Date; endsAt: Date; block: PitchBlockRow }
  | {
      kind: 'academy';
      id: string;
      pitchId: string;
      startsAt: Date;
      endsAt: Date;
      session: AcademySessionOccurrence;
    };

type ViewMode = 'week' | 'month';

// Include early and late bookings; the desktop grid scrolls within its panel.
const HOURS_START = 6;
const HOURS_END = 24;
const HOURS = Array.from({ length: HOURS_END - HOURS_START }, (_, i) => HOURS_START + i);
const HOUR_ROW_HEIGHT = 52;
const WEEK_GRID_HEIGHT = HOURS.length * HOUR_ROW_HEIGHT;
const PITCH_COLORS = ['#75C8EE', '#77D7BA', '#E9B46C', '#DDA0C8', '#B5A7EF', '#E59A86'];
const EMPTY_EVENTS: AgendaEvent[] = [];

function startOfMonth(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

function startOfWeek(date: Date) {
  const day = date.getDay();
  const mondayOffset = (day + 6) % 7;
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  start.setDate(start.getDate() - mondayOffset);
  return start;
}

function startOfCalendarGrid(monthStart: Date) {
  const day = monthStart.getDay();
  const mondayOffset = (day + 6) % 7;
  const start = new Date(monthStart);
  start.setDate(start.getDate() - mondayOffset);
  return start;
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

function hourFraction(date: Date) {
  return date.getHours() + date.getMinutes() / 60;
}

function formatHourLabel(hour: number) {
  return `${hour.toString().padStart(2, '0')}:00`;
}

function eventStatusMeta(
  event: AgendaEvent,
  colors: AppColors,
  t: (path: string) => string
) {
  if (event.kind === 'block') {
    // Pink, so a party reads as neither a match nor an ordinary booking.
    if (event.block.block_type === 'party') {
      const partyReference = readBookingReference(event.block.notes);
      return {
        label: partyReference.title || (partyReference.isWebParty ? t('agenda.partyDefault') : event.block.reference || t('agenda.partyDefault')),
        color: colors.pink,
        background: colors.pinkSoft,
      };
    }

    if (event.block.block_type === 'external_booking') {
      return { label: t('agenda.externalBookingDefault'), color: colors.blueLight, background: colors.blueSoft };
    }
    return { label: event.block.reference || event.block.reason || t('agenda.blockedDefault'), color: colors.greyDark, background: colors.neutralSoft };
  }

  if (event.kind === 'academy') {
    return {
      label: event.session.title,
      color: colors.neonLight,
      background: colors.neonSoft,
    };
  }

  const statusMeta: Record<MatchStatus, { label: string; color: string; background: string }> = {
    open: { label: t('agenda.statusPendingConfirmation'), color: colors.orange, background: colors.orangeSoft },
    almost_full: { label: t('agenda.statusPendingConfirmation'), color: colors.orange, background: colors.orangeSoft },
    fully_paid: { label: t('agenda.statusPendingConfirmation'), color: colors.orange, background: colors.orangeSoft },
    confirmed: { label: t('agenda.statusConfirmedPaid'), color: colors.greenLight, background: colors.greenSoft },
    completed: { label: t('agenda.statusCompleted'), color: colors.blueLight, background: colors.blueSoft },
    cancelled: { label: t('agenda.statusCancelled'), color: colors.greyDark, background: colors.neutralSoft },
  };

  return statusMeta[event.match.status];
}

function formatTime(date: Date) {
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export default function AgendaScreen() {
  const { colors: appColors } = useAppTheme();
  const { activePitch, pitches, setActivePitchId, pitchOwner } = useAuth();
  const { unread } = useAcademyRealtime();
  const router = useRouter();
  const { isDesktop, isTablet } = useBreakpoint();
  const viewportHeight = useViewportHeight();
  const { t, tList, language } = useTranslation();
  const WEEKDAY_LABELS = tList('agenda.weekdays');
  const MONTH_LABELS = tList('agenda.months');

  const [viewMode, setViewMode] = useState<ViewMode>(() => Platform.OS !== 'web' || isDesktop ? 'week' : 'month');
  const [visibleMonth, setVisibleMonth] = useState(() => startOfMonth(new Date()));
  const [weekStart, setWeekStart] = useState(() => {
    const today = new Date();
    return Platform.OS !== 'web'
      ? new Date(today.getFullYear(), today.getMonth(), today.getDate())
      : startOfWeek(today);
  });
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [events, setEvents] = useState<AgendaEvent[]>([]);
  const [loadedPitchId, setLoadedPitchId] = useState<string | null>(null);
  // Show every pitch of the owner at once, each in its own colour.
  const [allPitches, setAllPitches] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState('');
  const [pitchMenuOpen, setPitchMenuOpen] = useState(false);
  const [monthMenuOpen, setMonthMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [webBookingKind, setWebBookingKind] = useState<'blocked' | 'party' | 'external_booking' | null>(null);
  const [webManageBlockId, setWebManageBlockId] = useState<string | null>(null);
  const [monthStripWidth, setMonthStripWidth] = useState(0);
  const monthStripRef = useRef<ScrollView>(null);
  // The week grid scrolls and its scrollbar narrows the columns; the weekday
  // headers reserve exactly the same width so each one sits over its column.
  const gridScrollRef = useRef<ScrollView>(null);
  const [gridScrollbar, setGridScrollbar] = useState(0);
  const measureGridScrollbar = useCallback(() => {
    const node = (gridScrollRef.current as any)?.getScrollableNode?.() ?? (gridScrollRef.current as any);
    if (!node || typeof node.offsetWidth !== 'number') return;
    const width = Math.max(0, node.offsetWidth - node.clientWidth);
    setGridScrollbar((current) => (current === width ? current : width));
  }, []);
  const mobileTimelineRef = useRef<ScrollView>(null);
  const loadVersionRef = useRef(0);
  const isNativeMobile = Platform.OS !== 'web';
  const isCompactAgenda = isNativeMobile || !isDesktop;
  // A phone browser loses height to its address bar and our bottom bar, so the
  // controls above and below the timeline are tighter there.
  const isPhoneWeb = Platform.OS === 'web' && !isDesktop;
  // Very little height (a small phone, or one held sideways): the page scrolls
  // and the timeline keeps a usable size instead of shrinking to a sliver.
  const isShortPhone = isPhoneWeb && viewportHeight < 540;
  const isDesktopWeek = Platform.OS === 'web' && isDesktop && viewMode === 'week';
  const isDesktopMonth = Platform.OS === 'web' && isDesktop && viewMode === 'month';
  const isDesktopAgenda = isDesktopWeek || isDesktopMonth;
  const colors = isNativeMobile || Platform.OS === 'web' ? weeklineColors : appColors;
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const showAllPitches = allPitches && pitches.length > 1;
  const scopeKey = showAllPitches ? 'all:' + pitches.map((pitch) => pitch.id).join(',') : activePitch?.id ?? null;
  const pitchColorOf = (pitchId: string) => PITCH_COLORS[Math.max(0, pitches.findIndex((pitch) => pitch.id === pitchId)) % PITCH_COLORS.length];
  const pitchNameOf = (pitchId: string) => pitches.find((pitch) => pitch.id === pitchId)?.name ?? '';
  // Status colours for one pitch; with all pitches shown, the pitch colour wins
  // so the owner can tell the pitches apart at a glance.
  const eventMeta = (event: AgendaEvent) => {
    const meta = eventStatusMeta(event, colors, t);
    if (!showAllPitches) return meta;
    const color = pitchColorOf(event.pitchId);
    return { ...meta, color, background: color + '24' };
  };
  const desktopHourHeight = Math.min(56, Math.max(34, Math.round((viewportHeight - 247) / HOURS.length)));
  const desktopGridHeight = HOURS.length * desktopHourHeight;
  const monthDayCount = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 0).getDate();
  const mobileMonthDays = useMemo(
    () => Array.from({ length: monthDayCount }, (_, index) => new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), index + 1)),
    [monthDayCount, visibleMonth]
  );

  useEffect(() => {
    if (!monthStripWidth) return;
    const selectedIndex = viewMode === 'week' && isCompactAgenda
      ? Math.max(0, Math.round((Date.UTC(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate())
        - Date.UTC(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate())) / 86400000))
      : selectedDate.getDate() - 1;
    const itemWidth = 53;
    monthStripRef.current?.scrollTo({
      x: Math.max(0, selectedIndex * itemWidth - (monthStripWidth - itemWidth) / 2),
      animated: false,
    });
  }, [monthStripWidth, selectedDate, visibleMonth, viewMode, weekStart, isCompactAgenda]);

  // Open the day around the present hour. The timeline only exists once the
  // bookings have loaded, so this waits for that.
  useEffect(() => {
    if (!isCompactAgenda || isLoading) return;
    const initialHour = Math.min(Math.max(new Date().getHours() - 1, HOURS_START), HOURS_END - 5);
    const frame = requestAnimationFrame(() => {
      mobileTimelineRef.current?.scrollTo({ y: (initialHour - HOURS_START) * 64, animated: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [isCompactAgenda, isLoading]);

  const loadMonth = useCallback(async (silent = false) => {
    const loadVersion = ++loadVersionRef.current;
    if (!activePitch) {
      setEvents([]);
      setLoadedPitchId(null);
      setIsLoading(false);
      return;
    }

    if (!silent) setIsLoading(true);
    setErrorMessage('');

    try {
      const rangeStart = startOfCalendarGrid(visibleMonth);
      const rangeEnd = new Date(rangeStart);
      rangeEnd.setDate(rangeEnd.getDate() + (isNativeMobile ? 49 : 42));

      const scope = showAllPitches ? pitches : [activePitch];
      const results = await Promise.all(
        scope.map(async (pitch) => ({ pitchId: pitch.id, ...(await fetchAgendaRange(pitch.id, rangeStart, rangeEnd)) }))
      );
      const nextEvents: AgendaEvent[] = [];
      for (const { pitchId, matches, blocks, academySessions } of results) {
      // A cancelled match frees up its slot everywhere else (the User App's
      // booking list drops it, and get_pitch_busy_ranges stops counting it as
      // busy) — the calendar should match that instead of still showing a
      // "Cancelled" card and lighting up that day's dot forever.
      const activeMatches = matches.filter((match) => match.status !== 'cancelled');

      const matchEvents: AgendaEvent[] = activeMatches.map((match) => ({
        kind: 'match',
        id: match.id,
        pitchId,
        startsAt: new Date(match.starts_at),
        endsAt: new Date(match.ends_at),
        match,
      }));

      const blockEvents: AgendaEvent[] = blocks.map((block) => ({
        kind: 'block',
        id: block.id,
        pitchId,
        startsAt: new Date(block.start_time),
        endsAt: new Date(block.end_time),
        block,
      }));

      // A cancelled session frees its slot in get_pitch_busy_ranges, so the
      // calendar drops it too rather than showing a dead entry.
      const academyEvents: AgendaEvent[] = academySessions
        .filter((session) => !session.is_cancelled)
        .map((session) => ({
          kind: 'academy' as const,
          // A weekly session is one row, so its occurrences share an id —
          // the start time makes each one distinct for React's keys.
          id: `${session.id}:${session.starts_at}`,
          pitchId,
          startsAt: new Date(session.starts_at),
          endsAt: new Date(session.ends_at),
          session,
        }));

      nextEvents.push(...matchEvents, ...blockEvents, ...academyEvents);
      }

      if (loadVersion === loadVersionRef.current) {
        setEvents(nextEvents);
        setLoadedPitchId(scopeKey);
      }
    } catch (error) {
      if (loadVersion === loadVersionRef.current) {
        setErrorMessage(error instanceof Error ? error.message : t('agenda.couldNotLoad'));
      }
    } finally {
      if (loadVersion === loadVersionRef.current) setIsLoading(false);
    }
  }, [activePitch, visibleMonth, isNativeMobile, scopeKey]);

  useFocusEffect(
    useCallback(() => {
      loadMonth();
    }, [loadMonth])
  );

  useEffect(() => {
    if (Platform.OS !== 'web' || !activePitch) return;

    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { void loadMonth(true); }, 150);
    };
    const channel = supabase.channel(`agenda-live-${scopeKey}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'matches' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'pitch_blocks' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'academy', table: 'sessions' }, refresh)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') refresh();
      });
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    // Recover missed Realtime events after a socket or browser connection interruption.
    const fallbackTimer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, 30000);

    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      clearInterval(fallbackTimer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void supabase.removeChannel(channel);
    };
  }, [scopeKey, loadMonth]);

  const gridStart = startOfCalendarGrid(visibleMonth);
  const gridDays = useMemo(() => {
    const days: Date[] = [];
    for (let i = 0; i < 42; i += 1) {
      const day = new Date(gridStart);
      day.setDate(day.getDate() + i);
      days.push(day);
    }
    return days;
  }, [gridStart]);

  const weekDays = useMemo(() => {
    const days: Date[] = [];
    for (let i = 0; i < 7; i += 1) {
      const day = new Date(weekStart);
      day.setDate(day.getDate() + i);
      days.push(day);
    }
    return days;
  }, [weekStart]);

  const mobileWeekDays = useMemo(() => {
    return Array.from({ length: 8 }, (_, index) => {
      const day = new Date(weekStart);
      day.setDate(day.getDate() + index);
      return day;
    });
  }, [weekStart]);

  // Never show the previous pitch's bookings while a newly selected pitch loads.
  const pitchEvents = loadedPitchId === scopeKey ? events : EMPTY_EVENTS;
  const eventsByDay = useMemo(() => {
    const map = new Map<string, AgendaEvent[]>();
    pitchEvents.forEach((event) => {
      const key = event.startsAt.toDateString();
      const list = map.get(key) ?? [];
      list.push(event);
      map.set(key, list);
    });
    map.forEach((list) => list.sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()));
    return map;
  }, [pitchEvents]);

  const selectedDayEvents = eventsByDay.get(selectedDate.toDateString()) ?? [];

  // Nothing can be booked or blocked in the past, so the actions are disabled
  // rather than letting the owner fill in a form that would be refused.
  const selectedDayIsPast = isPastDay(selectedDate);
  const totalUnread = unread.players + unread.parents + unread.messages;

  // A quick at-a-glance summary of the visible month, built entirely from the
  // events already loaded for the calendar grid — no extra query needed.
  const monthStats = useMemo(() => {
    let confirmedMatches = 0;
    let pendingMatches = 0;
    let externalBookings = 0;
    let parties = 0;
    let unavailable = 0;

    pitchEvents.forEach((event) => {
      if (
        event.startsAt.getMonth() !== visibleMonth.getMonth() ||
        event.startsAt.getFullYear() !== visibleMonth.getFullYear()
      ) {
        return;
      }

      if (event.kind === 'match') {
        if (event.match.status === 'confirmed') confirmedMatches += 1;
        else if (event.match.status === 'open' || event.match.status === 'almost_full' || event.match.status === 'fully_paid') pendingMatches += 1;
      } else if (event.kind === 'academy') {
        // An academy training or match occupies the pitch just as a block does.
        unavailable += 1;
      } else if (event.block.block_type === 'external_booking') {
        externalBookings += 1;
      } else if (event.block.block_type === 'party') {
        parties += 1;
      } else {
        unavailable += 1;
      }
    });

    return {
      confirmedMatches,
      pendingMatches,
      externalBookings,
      parties,
      unavailable,
      total: confirmedMatches + pendingMatches + externalBookings + parties + unavailable,
    };
  }, [pitchEvents, visibleMonth]);

  // The month grid always loads a fixed 42-day (6-week) window. A week the
  // owner browses to in Week view can fall outside that window (e.g. flipping
  // several weeks ahead) — this checks for that so navigation can pull in a
  // fresh month of data instead of silently showing an empty week.
  function isWeekWithinLoadedRange(start: Date) {
    const loadedStart = startOfCalendarGrid(visibleMonth);
    const loadedEnd = new Date(loadedStart);
    loadedEnd.setDate(loadedEnd.getDate() + 42);
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return start >= loadedStart && end < loadedEnd;
  }

  function ensureMonthLoadedFor(weekStartDate: Date) {
    if (isWeekWithinLoadedRange(weekStartDate)) return;
    // Thursday of the week reliably falls in "the month this week belongs
    // to" even for a week that spans a month boundary.
    const pivot = new Date(weekStartDate);
    pivot.setDate(pivot.getDate() + 3);
    setVisibleMonth(startOfMonth(pivot));
  }

  function goToPreviousMonth() {
    const next = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() - 1, 1);
    setVisibleMonth(next);
    setSelectedDate(next);
  }

  function goToNextMonth() {
    const next = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth() + 1, 1);
    setVisibleMonth(next);
    setSelectedDate(next);
  }

  function selectMobileMonth(monthIndex: number, year = visibleMonth.getFullYear()) {
    const day = Math.min(selectedDate.getDate(), new Date(year, monthIndex + 1, 0).getDate());
    const next = new Date(year, monthIndex, day);
    setVisibleMonth(startOfMonth(next));
    setSelectedDate(next);
    if (isNativeMobile && viewMode === 'week') setWeekStart(next);
    setMonthMenuOpen(false);
  }

  function changeMonthMenuYear(amount: number) {
    const nextYear = visibleMonth.getFullYear() + amount;
    selectMobileMonth(visibleMonth.getMonth(), nextYear);
    setMonthMenuOpen(true);
  }

  function goToPreviousWeek() {
    const next = new Date(weekStart);
    next.setDate(next.getDate() - 7);
    ensureMonthLoadedFor(next);
    setWeekStart(next);
  }

  function goToNextWeek() {
    const next = new Date(weekStart);
    next.setDate(next.getDate() + 7);
    ensureMonthLoadedFor(next);
    setWeekStart(next);
  }

  function navigateMobileWeek(direction: -1 | 1) {
    const next = new Date(weekStart);
    next.setDate(next.getDate() + direction * 7);
    setWeekStart(next);
    setSelectedDate(next);
    setVisibleMonth(startOfMonth(next));
  }

  function selectAgendaDay(day: Date) {
    setSelectedDate(day);
    if (day.getMonth() !== visibleMonth.getMonth() || day.getFullYear() !== visibleMonth.getFullYear()) {
      setVisibleMonth(startOfMonth(day));
    }
  }

  function goToToday() {
    const today = new Date();
    setSelectedDate(today);
    setVisibleMonth(startOfMonth(today));
    setWeekStart(isNativeMobile
      ? new Date(today.getFullYear(), today.getMonth(), today.getDate())
      : startOfWeek(today));
    setPitchMenuOpen(false);
    setMonthMenuOpen(false);
  }

  function goToPrevious() {
    if (viewMode === 'week') goToPreviousWeek();
    else goToPreviousMonth();
  }

  function goToNext() {
    if (viewMode === 'week') goToNextWeek();
    else goToNextMonth();
  }

  function selectViewMode(mode: ViewMode) {
    if (mode === 'week') {
      const newWeekStart = isNativeMobile
        ? new Date(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate())
        : startOfWeek(selectedDate);
      ensureMonthLoadedFor(newWeekStart);
      setWeekStart(newWeekStart);
    } else {
      setVisibleMonth(startOfMonth(selectedDate));
    }
    setViewMode(mode);
  }

  function currentRangeLabel() {
    if (viewMode !== 'week') {
      return `${MONTH_LABELS[visibleMonth.getMonth()]} ${visibleMonth.getFullYear()}`;
    }
    const end = new Date(weekStart);
    end.setDate(end.getDate() + 6);
    if (weekStart.getMonth() === end.getMonth()) {
      return `${weekStart.getDate()} – ${end.getDate()} ${MONTH_LABELS[weekStart.getMonth()]} ${end.getFullYear()}`;
    }
    return `${weekStart.getDate()} ${MONTH_LABELS[weekStart.getMonth()]} – ${end.getDate()} ${MONTH_LABELS[end.getMonth()]} ${end.getFullYear()}`;
  }

  function openAddParty() {
    if (!activePitch) return;
    if (Platform.OS === 'web') { setWebBookingKind('party'); return; }
    router.push({
      pathname: '/add-external-booking',
      params: {
        pitchId: activePitch.id,
        date: selectedDate.toISOString(),
        kind: 'party',
      },
    });
  }

  function openAddExternalBooking() {
    if (!activePitch) return;
    if (Platform.OS === 'web') { setWebBookingKind('external_booking'); return; }
    router.push({
      pathname: '/add-external-booking',
      params: { pitchId: activePitch.id, date: selectedDate.toISOString() },
    });
  }

  function openBlockSlot() {
    if (!activePitch || selectedDayIsPast || activePitch.player_booking_paused) return;
    if (Platform.OS === 'web') { setWebBookingKind('blocked'); return; }
    router.push({
      pathname: '/block-slot',
      params: { pitchId: activePitch.id, date: selectedDate.toISOString() },
    });
  }

  function openEventDetails(event: AgendaEvent) {
    if (event.kind === 'match') {
      router.push({ pathname: '/booking-details', params: { matchId: event.match.id } });
      return;
    }

    // Academy sessions are edited in the Academy tab, not here — this screen
    // only manages pitch_blocks rows.
    if (event.kind === 'academy') return;

    // The web keeps event editing in the Agenda; native keeps its detail screen.
    if (Platform.OS === 'web') {
      setWebManageBlockId(event.block.id);
      return;
    }
    router.push({ pathname: '/manage-block', params: { blockId: event.block.id } });
  }

  // Shared between the day panel and List view so both render bookings
  // identically instead of maintaining two copies of the same card markup.
  function renderEventCard(event: AgendaEvent) {
    const meta = eventMeta(event);
    const showPlayers = event.kind === 'match';

    return (
      <AnimatedPressable
        key={event.id}
        style={[styles.eventCard, { borderLeftColor: meta.color }]}
        onPress={() => openEventDetails(event)}
      >
        <View style={styles.eventTimeRow}>
          <Text style={styles.eventTime}>
            {formatTime(event.startsAt)} – {formatTime(event.endsAt)}
          </Text>
          <View style={styles.eventTrailing}>
            <View style={[styles.eventBadge, { backgroundColor: meta.background }]}>
              <Text style={[styles.eventBadgeText, { color: meta.color }]}>
                {meta.label}
              </Text>
            </View>
            <Ionicons name="chevron-forward" size={14} color={colors.greyDark} />
          </View>
        </View>

        {showPlayers && event.kind === 'match' ? (
          <Text style={styles.eventDetail}>
            {t('agenda.playersLabel', {
              paid: event.match.players_paid_count,
              required: event.match.players_required,
            })}
            {event.match.gender_category !== 'mixed'
              ? ` · ${
                  event.match.gender_category === 'male'
                    ? t('agenda.genderMenOnly')
                    : t('agenda.genderWomenOnly')
                }`
              : ''}
          </Text>
        ) : event.kind === 'block' ? (
          <Text style={styles.eventDetail}>
            {showAllPitches ? pitchNameOf(event.pitchId) + ' · ' : ''}{event.block.block_type === 'external_booking'
              ? event.block.reference || t('agenda.externalBookingDefault')
              : event.block.reference || event.block.reason || t('agenda.blockedDefault')}
            {event.block.recurrence_group_id ? t('agenda.repeatsWeekly') : ''}
          </Text>
        ) : null}
      </AnimatedPressable>
    );
  }

  function renderWeeklineSide() {
    return (
          <View style={styles.weeklineSide}>
            <View style={styles.weeklineDayCard}>
              <Text style={styles.weeklineEyebrow}>{t('agenda.selectedDay')}</Text>
              <Text style={styles.weeklineSelectedNumber}>{selectedDate.getDate()}</Text>
              <Text style={styles.weeklineSelectedLabel}>
                {selectedDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long' })}
              </Text>
              <ScrollView style={styles.weeklineEvents} showsVerticalScrollIndicator={false}>
                {selectedDayEvents.length === 0 ? (
                  <Text style={styles.emptyDayText}>{t('agenda.nothingScheduled')}</Text>
                ) : selectedDayEvents.map((event) => {
                  const meta = eventMeta(event);
                  return (
                    <AnimatedPressable
                      key={event.id}
                      style={styles.weeklineEventRow}
                      onPress={() => openEventDetails(event)}
                    >
                      <View style={styles.weeklineEventContent}>
                        <View style={[styles.weeklineEventMark, { backgroundColor: meta.color }]} />
                        <View style={styles.weeklineEventRowText}>
                          <Text style={styles.weeklineRowTime}>{formatTime(event.startsAt)} – {formatTime(event.endsAt)}</Text>
                          <Text style={styles.weeklineRowLabel}>{meta.label}</Text>
                          {showAllPitches ? <Text style={[styles.weeklineReference, { color: meta.color }]}>{pitchNameOf(event.pitchId)}</Text> : null}
                          {event.kind === 'block' && (event.block.block_type === 'party' || event.block.block_type === 'external_booking') && (event.block.reference || readBookingReference(event.block.notes).phone) ? (
                            <Text style={styles.weeklineReference}>
                              {[event.block.reference, readBookingReference(event.block.notes).phone].filter(Boolean).join(' · ')}
                            </Text>
                          ) : null}
                        </View>
                        <Ionicons name="chevron-forward" size={13} color={colors.greyDark} />
                      </View>
                    </AnimatedPressable>
                  );
                })}
              </ScrollView>
            </View>
            <View style={styles.weeklineStatsCard}>
              <Text style={styles.weeklineEyebrow}>
                {visibleMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }).toUpperCase()} · {showAllPitches ? t('agenda.allPitches') : activePitch?.name}
              </Text>
              <View style={[styles.weeklineStatsRow, isTablet && { flexWrap: 'wrap', rowGap: 12 }]}>
                {[
                  { count: monthStats.confirmedMatches, label: t('agenda.statsConfirmedMatches') },
                  { count: monthStats.pendingMatches, label: t('agenda.statsPendingMatches') },
                  { count: monthStats.externalBookings, label: t('agenda.statsExternalBookings') },
                  { count: monthStats.parties, label: t('agenda.statsParties') },
                ].map((stat) => (
                  <View key={stat.label} style={[styles.weeklineStat, isTablet && { flexGrow: 0, flexBasis: '50%' }]}>
                    <Text style={styles.weeklineStatCount}>{stat.count}</Text>
                    <Text style={styles.weeklineStatLabel} numberOfLines={3}>{stat.label}</Text>
                  </View>
                ))}
              </View>
            </View>
          </View>
    );
  }

  if (!activePitch) {
    return (
      <Screen>
        <AppHeader title={t('agenda.title')} showBack={false} />
        <Text style={styles.emptyText}>{t('agenda.noPitchLinked')}</Text>
      </Screen>
    );
  }

  // The booking / manage pop-ups are used by the desktop AND the phone layout.
  const webModals = Platform.OS === 'web' && activePitch ? (
    <>
      <WebAgendaBookingModal
        kind={webBookingKind}
        selectedDate={selectedDate}
        initialPitchId={activePitch.id}
        onClose={() => setWebBookingKind(null)}
        onSaved={loadMonth}
      />
      <WebAgendaManageModal
        blockId={webManageBlockId}
        pitchName={pitchNameOf(events.find((event) => event.kind === 'block' && event.block.id === webManageBlockId)?.pitchId ?? activePitch.id) || activePitch.name}
        onClose={() => setWebManageBlockId(null)}
        onSaved={() => { void loadMonth(true); }}
      />
    </>
  ) : null;

  if (isCompactAgenda) {
    const visibleMobileDays = viewMode === 'week'
      ? mobileWeekDays
      : mobileMonthDays;
    const timelineHeight = HOURS.length * 64;
    const eventRanges = selectedDayEvents.map((event) => ({
      event,
      start: clamp((hourFraction(event.startsAt) - HOURS_START) * 64, 0, timelineHeight),
      end: clamp((hourFraction(event.endsAt) - HOURS_START) * 64, 0, timelineHeight),
    })).filter(({ end, start }) => end > start).sort((a, b) => a.start - b.start);
    const openRanges: Array<{ start: number; end: number }> = [];
    let cursor = 0;
    eventRanges.forEach(({ start, end }) => {
      if (start - cursor >= 54) openRanges.push({ start: cursor, end: start });
      cursor = Math.max(cursor, end);
    });
    if (timelineHeight - cursor >= 54) openRanges.push({ start: cursor, end: timelineHeight });
    const mobileMenuItems = [
      { label: t('nav.pitches'), route: '/(tabs)/pitches' },
      { label: t('nav.stats'), route: '/(tabs)/stats' },
      { label: t('nav.transactions'), route: '/(tabs)/transactions' },
    ];

    const viewToggle = (
      <View style={[styles.nativeViewToggle, isPhoneWeb && styles.phoneViewToggle]}>
        {(['week', 'month'] as ViewMode[]).map((mode) => (
          <Pressable key={mode} style={[styles.nativeViewButton, isPhoneWeb && styles.phoneViewButton, viewMode === mode && styles.nativeViewButtonActive]} onPress={() => selectViewMode(mode)}>
            <Text style={[styles.nativeViewButtonText, viewMode === mode && styles.nativeViewButtonTextActive]}>{mode === 'week' ? t('agenda.viewWeek') : t('agenda.viewMonth')}</Text>
          </Pressable>
        ))}
      </View>
    );
    const selectedDateTitle = (
      <Text style={[styles.nativeSelectedDate, isPhoneWeb && styles.phoneSelectedDate]} numberOfLines={1}>{selectedDate.toLocaleDateString(language === 'en' ? undefined : language, { weekday: isPhoneWeb ? 'short' : 'long', day: 'numeric', month: 'long' })}</Text>
    );

    return (
      <Screen
        scroll={isShortPhone}
        ambientGlows={false}
        background={<Image source={require('../../../assets/images/weekline-soft-halo.png')} style={styles.nativeBackground} resizeMode="stretch" />}
        style={styles.nativeRoot}
        contentStyle={[styles.nativeScreenContent, isShortPhone && styles.phoneShortContent]}
        safeAreaEdges={['top', 'right', 'left']}
      >
        <View style={[styles.nativeHeader, isPhoneWeb && styles.phoneHeader]}>
          <Pressable style={styles.nativeHeaderButton} onPress={() => setMobileMenuOpen((open) => !open)} accessibilityRole="button" accessibilityLabel={t('nav.more')}>
            <Ionicons name="menu-outline" size={26} color={colors.white} />
          </Pressable>
          <Image source={require('../../../assets/images/mypitch-weekline-logo.png')} style={styles.nativeLogo} resizeMode="contain" />
          <Pressable style={styles.nativeHeaderButton} onPress={() => router.push('/(tabs)/inbox' as any)} accessibilityRole="button" accessibilityLabel={t('inbox.notifications')}>
            <Ionicons name="notifications-outline" size={21} color={colors.white} />
            {totalUnread > 0 ? <View style={styles.nativeNotificationDot} /> : null}
          </Pressable>
          {mobileMenuOpen ? (
            <View style={styles.nativeQuickMenu}>
              {mobileMenuItems.map((item) => (
                <Pressable key={item.route} style={styles.nativeQuickMenuItem} onPress={() => { setMobileMenuOpen(false); router.push(item.route as any); }}>
                  <Text style={styles.nativeQuickMenuText}>{item.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>

        <View style={[styles.nativeTitleRow, isPhoneWeb && styles.phoneTitleRow]}>
          <Text style={[styles.nativeTitle, isPhoneWeb && styles.phoneTitle]}>{t('agenda.title')}</Text>
          <View style={styles.nativePickerWrap}>
            <Pressable style={styles.nativeMonthTrigger} onPress={() => { setMonthMenuOpen((open) => !open); setPitchMenuOpen(false); }} accessibilityRole="button" accessibilityState={{ expanded: monthMenuOpen }}>
              <Text style={styles.nativeMonthText}>{MONTH_LABELS[visibleMonth.getMonth()]} {visibleMonth.getFullYear()}</Text>
              <Ionicons name={monthMenuOpen ? 'chevron-up' : 'chevron-down'} size={15} color={colors.blueLight} />
            </Pressable>
            {monthMenuOpen ? (
              <View style={styles.nativeMonthMenu}>
                <View style={styles.nativeMonthYearRow}>
                  <Pressable style={styles.nativeYearButton} onPress={() => changeMonthMenuYear(-1)} accessibilityLabel="Previous year"><Ionicons name="chevron-back" size={16} color={colors.grey} /></Pressable>
                  <Text style={styles.nativeYearText}>{visibleMonth.getFullYear()}</Text>
                  <Pressable style={styles.nativeYearButton} onPress={() => changeMonthMenuYear(1)} accessibilityLabel="Next year"><Ionicons name="chevron-forward" size={16} color={colors.grey} /></Pressable>
                </View>
                <ScrollView style={styles.nativeMonthOptions} nestedScrollEnabled>
                  {MONTH_LABELS.map((month, index) => (
                    <Pressable key={month} style={[styles.nativeMonthOption, index === visibleMonth.getMonth() && styles.nativeMonthOptionActive]} onPress={() => selectMobileMonth(index)}>
                      <Text style={[styles.nativeMonthOptionText, index === visibleMonth.getMonth() && styles.nativeMonthOptionTextActive]}>{month}</Text>
                      {index === visibleMonth.getMonth() ? <Ionicons name="checkmark" size={15} color={colors.blueLight} /> : null}
                    </Pressable>
                  ))}
                </ScrollView>
              </View>
            ) : null}
          </View>
        </View>

        <View style={[styles.nativePitchWrap, isPhoneWeb && styles.phonePitchWrap]}>
          <View style={styles.nativePitchPicker}>
            <Pressable style={[styles.nativePitchTrigger, isPhoneWeb && styles.phonePitchControl]} onPress={() => { setPitchMenuOpen((open) => !open); setMonthMenuOpen(false); }} accessibilityRole="button" accessibilityState={{ expanded: pitchMenuOpen }}>
              {showAllPitches ? <Ionicons name="layers-outline" size={15} color={colors.blueLight} /> : <View style={[styles.nativePitchDot, { backgroundColor: pitchColorOf(activePitch.id) }]} />}
              <Text style={styles.nativePitchName} numberOfLines={1}>{showAllPitches ? t('agenda.allPitches') : activePitch.name}</Text>
              <Ionicons name={pitchMenuOpen ? 'chevron-up' : 'chevron-down'} size={17} color={colors.grey} />
            </Pressable>
            {pitchMenuOpen ? (
              <View style={styles.nativePitchMenu}>
                {pitches.length > 1 ? (
                  <Pressable style={styles.nativePitchOption} onPress={() => { setAllPitches(true); setPitchMenuOpen(false); }}>
                    <Ionicons name="layers-outline" size={15} color={colors.blueLight} />
                    <Text style={styles.nativePitchName} numberOfLines={1}>{t('agenda.allPitches')}</Text>
                    {showAllPitches ? <Ionicons name="checkmark" size={17} color={colors.blueLight} /> : null}
                  </Pressable>
                ) : null}
                {pitches.map((pitch, index) => (
                  <Pressable key={pitch.id} style={styles.nativePitchOption} onPress={() => { setAllPitches(false); setActivePitchId(pitch.id); setPitchMenuOpen(false); }}>
                    <View style={[styles.nativePitchDot, { backgroundColor: PITCH_COLORS[index % PITCH_COLORS.length] }]} />
                    <Text style={styles.nativePitchName} numberOfLines={1}>{pitch.name}</Text>
                    {!showAllPitches && pitch.id === activePitch.id ? <Ionicons name="checkmark" size={17} color={colors.blueLight} /> : null}
                  </Pressable>
                ))}
              </View>
            ) : null}
          </View>
          <Pressable style={[styles.nativeTodayButton, isPhoneWeb && styles.phonePitchControl]} onPress={goToToday} accessibilityRole="button" accessibilityLabel={t('agenda.today')}>
            <Text style={styles.nativeTodayText}>{t('agenda.today')}</Text>
          </Pressable>
        </View>

        <View style={styles.nativeViewAndDays}>
          {isPhoneWeb ? null : viewToggle}
          <View style={[styles.nativeDayNavigator, isPhoneWeb && styles.phoneDayNavigator]}>
            {viewMode === 'week' ? (
              <Pressable style={[styles.nativeDayArrow, isPhoneWeb && styles.phoneDay]} onPress={() => navigateMobileWeek(-1)} accessibilityRole="button" accessibilityLabel={t('agenda.previousWeek')}>
                <Ionicons name="chevron-back" size={21} color={colors.greySoft} />
              </Pressable>
            ) : null}
            <ScrollView
              ref={monthStripRef}
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator={false}
              style={[styles.nativeDaysStrip, isPhoneWeb && styles.phoneDayNavigator]}
              contentContainerStyle={styles.nativeDaysContent}
              onLayout={(event) => setMonthStripWidth(event.nativeEvent.layout.width)}
            >
              {visibleMobileDays.map((day) => {
                const isSelected = isSameDay(day, selectedDate);
                const dayEvents = eventsByDay.get(day.toDateString()) ?? [];
                return (
                  <Pressable
                    key={day.toISOString()}
                    style={[styles.nativeDay, isPhoneWeb && styles.phoneDay, isSelected && styles.nativeDaySelected]}
                    onPress={() => {
                      setSelectedDate(day);
                      if (day.getMonth() !== visibleMonth.getMonth() || day.getFullYear() !== visibleMonth.getFullYear()) {
                        setVisibleMonth(startOfMonth(day));
                      }
                    }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                  >
                    <Text style={[styles.nativeDayName, isSelected && styles.nativeDayTextSelected]}>{WEEKDAY_LABELS[(day.getDay() + 6) % 7]}</Text>
                    <Text style={[styles.nativeDayNumber, isSelected && styles.nativeDayTextSelected]}>{day.getDate()}</Text>
                    <View style={styles.nativeDayDots}>{dayEvents.slice(0, 3).map((event) => <View key={event.id} style={[styles.nativeDayDot, { backgroundColor: eventMeta(event).color }]} />)}</View>
                  </Pressable>
                );
              })}
            </ScrollView>
            {viewMode === 'week' ? (
              <Pressable style={[styles.nativeDayArrow, isPhoneWeb && styles.phoneDay]} onPress={() => navigateMobileWeek(1)} accessibilityRole="button" accessibilityLabel={t('agenda.nextWeek')}>
                <Ionicons name="chevron-forward" size={21} color={colors.greySoft} />
              </Pressable>
            ) : null}
          </View>
        </View>

        {isPhoneWeb ? <View style={styles.phoneDateRow}>{selectedDateTitle}{viewToggle}</View> : selectedDateTitle}
        <View style={[styles.nativeTimelineFrame, isShortPhone && styles.phoneShortTimeline]}>
          {isLoading ? <ActivityIndicator color={colors.blueLight} /> : errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : (
            <ScrollView ref={mobileTimelineRef} style={styles.nativeTimelineScroll} contentContainerStyle={{ height: timelineHeight }} nestedScrollEnabled showsVerticalScrollIndicator>
              <View style={[styles.nativeTimelineCanvas, { height: timelineHeight }]}>
                {HOURS.map((hour, index) => (
                  <View key={hour} style={[styles.nativeHourRow, { top: index * 64, height: 64 }]}>
                    <Text style={styles.nativeHourLabel}>{formatHourLabel(hour)}</Text>
                    <View style={styles.nativeHourRule} />
                  </View>
                ))}
                {openRanges.map(({ start, end }, index) => (
                  <Pressable key={`open-${index}`} style={[styles.nativeOpenSlot, { top: start + 4, height: Math.max(42, end - start - 8) }]} onPress={openAddExternalBooking}>
                    <Ionicons name="add" size={15} color={colors.blueLight} />
                    <Text style={styles.nativeOpenSlotText}>{t('agenda.available')}</Text>
                  </Pressable>
                ))}
                {eventRanges.map(({ event, start, end }) => {
                  const meta = eventMeta(event);
                  const detail = event.kind === 'match'
                      ? t('agenda.playersLabel', { paid: event.match.players_paid_count, required: event.match.players_required })
                    : event.kind === 'block'
                      ? event.block.block_type === 'external_booking' ? (event.block.reference || t('agenda.externalBookingDefault')) : (event.block.reference || event.block.reason || t('agenda.blockedDefault'))
                      : event.session.title;
                  const detailText = showAllPitches ? pitchNameOf(event.pitchId) + ' · ' + detail : detail;
                  return (
                    <Pressable key={event.id} style={[styles.nativeEventCard, { top: start + 4, height: Math.max(52, end - start - 8), borderColor: meta.color, backgroundColor: meta.background }]} onPress={() => openEventDetails(event)}>
                      <View style={[styles.nativeEventAccent, { backgroundColor: meta.color }]} />
                      <View style={styles.nativeEventCopy}>
                        <Text style={styles.nativeEventTitle} numberOfLines={1}>{meta.label}</Text>
                        <Text style={styles.nativeEventDetail} numberOfLines={1}>{detailText}</Text>
                      </View>
                      <Text style={[styles.nativeEventTime, { color: meta.color }]}>{formatTime(event.startsAt)} – {formatTime(event.endsAt)}</Text>
                    </Pressable>
                  );
                })}
                {selectedDayEvents.length === 0 ? <View style={styles.nativeEmptyState}><Text style={styles.nativeEmptyText}>{t('agenda.nothingScheduled')}</Text></View> : null}
              </View>
            </ScrollView>
          )}
        </View>

        <View style={[styles.nativeActions, isPhoneWeb && styles.phoneActions]}>
          <Pressable style={[styles.nativeAction, isPhoneWeb && styles.phoneAction, styles.nativeExternalAction]} onPress={openAddExternalBooking}>
            <Ionicons name="calendar-outline" size={22} color={colors.blueLight} /><Text style={[styles.nativeActionText, { color: colors.blueLight }]} numberOfLines={1}>{t('agenda.externalShort')}</Text>
          </Pressable>
          {!activePitch?.player_booking_paused ? <Pressable style={[styles.nativeAction, isPhoneWeb && styles.phoneAction, styles.nativeBlockAction, selectedDayIsPast && styles.actionDisabled]} onPress={openBlockSlot} disabled={selectedDayIsPast}>
            <Ionicons name="ban-outline" size={22} color={colors.grey} /><Text style={[styles.nativeActionText, { color: colors.grey }]}>{t('agenda.blockShort')}</Text>
          </Pressable> : null}
          <Pressable style={[styles.nativeAction, isPhoneWeb && styles.phoneAction, styles.nativePartyAction]} onPress={openAddParty}>
            <Ionicons name="people-outline" size={22} color={colors.pink} /><Text style={[styles.nativeActionText, { color: colors.pink }]}>{t('agenda.partyShort')}</Text>
          </Pressable>
        </View>
        {webModals}
      </Screen>
    );
  }

  return (
    <Screen
      scroll={!isDesktopAgenda}
      ambientGlows={!isDesktopAgenda}
      background={isDesktopAgenda ? <Image source={require('../../../assets/images/weekline-soft-halo.png')} style={styles.weeklineBackground} resizeMode="stretch" /> : undefined}
      style={isDesktopAgenda ? { backgroundColor: '#08111a' } : Platform.OS === 'web' && isDesktop ? { backgroundColor: colors.background } : undefined}
      contentStyle={[styles.screenContent, isDesktopAgenda && styles.weeklineScreen]}
      maxWidth={WIDE_CONTENT_MAX_WIDTH}
    >
      <View style={isDesktopAgenda ? styles.weeklineTop : undefined}>
        {isDesktopAgenda ? (
          <View>
            <Text style={styles.weeklinePageTitle}>{t('agenda.title')}</Text>
            <Text style={styles.weeklinePageSubtitle}>{t('agenda.subtitle')}</Text>
          </View>
        ) : (
          <AppHeader title={t('agenda.title')} subtitle={t('agenda.subtitle')} showBack={false} />
        )}

      <View style={[styles.actionsRow, isDesktopAgenda && styles.weeklineActions]}>
        {!activePitch?.player_booking_paused ? <Pressable
          style={[styles.actionButtonOutline, isDesktopAgenda && styles.weeklineActionButton, selectedDayIsPast && styles.actionDisabled]}
          onPress={openBlockSlot}
          disabled={selectedDayIsPast}
        >
          {!isDesktopAgenda && <Ionicons name="lock-closed-outline" size={16} color={colors.white} />}
          <Text style={[styles.actionButtonOutlineText, isDesktopAgenda && styles.weeklineActionText]} numberOfLines={1}>{t('agenda.blockSlot')}</Text>
        </Pressable> : null}

        {/* A party takes the pitch for an evening rather than a playing
            slot, so it gets its own button and its own time selection. */}
        <Pressable
          style={[styles.actionButtonOutline, isDesktopAgenda && styles.weeklineActionButton]}
          onPress={openAddParty}
        >
          {!isDesktopAgenda && <Ionicons name="balloon-outline" size={16} color={colors.pink} />}
          <Text style={[styles.actionButtonOutlineText, isDesktopAgenda && styles.weeklineActionText]} numberOfLines={1}>{t('agenda.addParty')}</Text>
        </Pressable>

        <Pressable
          style={[styles.actionButtonPrimary, isDesktopAgenda && styles.weeklineActionButton, isDesktopAgenda && styles.weeklinePrimaryButton]}
          onPress={openAddExternalBooking}
        >
          <Ionicons name="add" size={isDesktopAgenda ? 15 : 18} color={colors.blackText} />
          <Text style={[styles.actionButtonPrimaryText, isDesktopAgenda && styles.weeklinePrimaryText]} numberOfLines={1}>{t('agenda.addExternalBooking')}</Text>
        </Pressable>
      </View>
      </View>

      <View style={[styles.toolbarRow, isDesktopAgenda && styles.weeklineToolbar]}>
        <View style={[styles.pitchSelectorInline, isDesktopAgenda && styles.weeklinePitchSelector]}>
          {isDesktopAgenda ? (
            <View style={styles.pitchDropdown}>
              <Pressable
                style={styles.pitchDropdownTrigger}
                onPress={() => setPitchMenuOpen((open) => !open)}
                accessibilityRole="button"
                accessibilityLabel={t('agenda.choosePitch')}
                accessibilityState={{ expanded: pitchMenuOpen }}
              >
                {showAllPitches ? <Ionicons name="layers-outline" size={14} color={colors.greenLight} /> : <View style={[styles.pitchColorDot, { backgroundColor: pitchColorOf(activePitch.id) }]} />}
                <Text style={styles.pitchDropdownText} numberOfLines={1}>{showAllPitches ? t('agenda.allPitches') : activePitch.name}</Text>
                <Ionicons name={pitchMenuOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.grey} />
              </Pressable>
              {pitchMenuOpen && (
                <View style={styles.pitchDropdownMenu}>
                  {pitches.length > 1 ? (
                    <Pressable
                      style={[styles.pitchDropdownOption, showAllPitches && styles.pitchDropdownOptionActive]}
                      onPress={() => { setAllPitches(true); setPitchMenuOpen(false); }}
                      accessibilityRole="menuitem"
                    >
                      <Ionicons name="layers-outline" size={14} color={colors.greenLight} />
                      <Text style={styles.pitchDropdownText} numberOfLines={1}>{t('agenda.allPitches')}</Text>
                      {showAllPitches && <Ionicons name="checkmark" size={15} color={colors.greenLight} />}
                    </Pressable>
                  ) : null}
                  {pitches.map((pitch, index) => (
                    <Pressable
                      key={pitch.id}
                      style={[styles.pitchDropdownOption, !showAllPitches && pitch.id === activePitch.id && styles.pitchDropdownOptionActive]}
                      onPress={() => { setAllPitches(false); setActivePitchId(pitch.id); setPitchMenuOpen(false); }}
                      accessibilityRole="menuitem"
                    >
                      <View style={[styles.pitchColorDot, { backgroundColor: PITCH_COLORS[index % PITCH_COLORS.length] }]} />
                      <Text style={styles.pitchDropdownText} numberOfLines={1}>{pitch.name}</Text>
                      {!showAllPitches && pitch.id === activePitch.id && <Ionicons name="checkmark" size={15} color={colors.greenLight} />}
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          ) : pitches.length > 1 ? (
            pitches.map((pitch) => {
              const isActive = pitch.id === activePitch?.id;
              return (
                <AnimatedPressable
                  key={pitch.id}
                  style={[styles.pitchChip, isDesktopAgenda && styles.weeklinePitchChip, isActive && styles.pitchChipActive, isDesktopAgenda && isActive && styles.weeklinePitchChipActive]}
                  onPress={() => setActivePitchId(pitch.id)}
                >
                  <Ionicons name="location" size={12} color={isActive ? colors.white : colors.grey} />
                  <Text style={[styles.pitchChipText, isDesktopAgenda && styles.weeklinePitchText, isActive && styles.pitchChipTextActive]}>
                    {pitch.name}
                  </Text>
                </AnimatedPressable>
              );
            })
          ) : (
            <View style={[styles.pitchChip, isDesktopAgenda && styles.weeklinePitchChip, styles.pitchChipActive, isDesktopAgenda && styles.weeklinePitchChipActive]}>
              <Ionicons name="location" size={12} color={colors.white} />
              <Text style={[styles.pitchChipText, isDesktopAgenda && styles.weeklinePitchText, styles.pitchChipTextActive]}>{activePitch.name}</Text>
            </View>
          )}
          {isDesktopAgenda && (
            <Pressable
              style={styles.weeklineTodayButton}
              onPress={goToToday}
              accessibilityRole="button"
              accessibilityLabel={t('agenda.today')}
            >
              <Text style={styles.weeklineTodayText}>{t('agenda.today')}</Text>
            </Pressable>
          )}
        </View>

        <View style={[styles.viewToggleRow, isDesktopAgenda && styles.weeklineToggleRow]}>
          {(['week', 'month'] as ViewMode[]).map((mode) => {
            const isActive = viewMode === mode;
            const label =
              mode === 'week' ? t('agenda.viewWeek') : t('agenda.viewMonth');
            return (
              <AnimatedSelectable
                key={mode}
                active={isActive}
                style={[styles.viewToggleButton, isDesktopAgenda && styles.weeklineToggleButton]}
                background={['transparent', isDesktopAgenda ? colors.greenSoft : colors.blue]}
                onPress={() => selectViewMode(mode)}
              >
                {(progress) => (
                  <Animated.Text
                    style={[
                      styles.viewToggleText,
                      isDesktopAgenda && styles.weeklineToggleText,
                      {
                        color: progress.interpolate({
                          inputRange: [0, 1],
                          outputRange: [colors.grey, isDesktopAgenda ? colors.greenLight : colors.white],
                        }),
                      },
                    ]}
                  >
                    {label}
                  </Animated.Text>
                )}
              </AnimatedSelectable>
            );
          })}
        </View>
      </View>

      {isDesktopWeek ? (
        <View style={styles.weeklineLayout}>
          <View style={styles.weeklineBoard}>
            <View style={styles.weeklineBoardTitle}>
              <View>
                <Text style={styles.weeklineEyebrow}>{t('agenda.viewWeek')}</Text>
                <Text style={styles.weeklineRange}>{currentRangeLabel()}</Text>
              </View>
              <View style={styles.weeklineNav}>
                <AnimatedPressable style={styles.weeklineNavButton} onPress={goToPrevious}>
                  <Ionicons name="chevron-back" size={16} color={colors.grey} />
                </AnimatedPressable>
                <AnimatedPressable style={styles.weeklineNavButton} onPress={goToNext}>
                  <Ionicons name="chevron-forward" size={16} color={colors.grey} />
                </AnimatedPressable>
              </View>
            </View>

            <View style={[styles.weeklineDayHead, { paddingRight: gridScrollbar }]}>
              <View style={styles.weeklineTimeGutter} />
              {weekDays.map((day) => {
                const isSelected = isSameDay(day, selectedDate);
                return (
                  <AnimatedPressable
                    key={day.toISOString()}
                    style={[styles.weeklineDayHeading, isSelected && styles.weeklineDayHeadingSelected]}
                    onPress={() => selectAgendaDay(day)}
                  >
                    <Text style={styles.weeklineDayName}>{WEEKDAY_LABELS[(day.getDay() + 6) % 7]}</Text>
                    <Text style={[styles.weeklineDayDate, isSelected && styles.weeklineDayDateSelected]}>
                      {day.getDate()}
                    </Text>
                  </AnimatedPressable>
                );
              })}
            </View>

            <ScrollView ref={gridScrollRef} style={styles.weeklineGridScroll} nestedScrollEnabled showsVerticalScrollIndicator onLayout={measureGridScrollbar} onContentSizeChange={measureGridScrollbar}>
            <View style={[styles.weeklineGrid, { height: desktopGridHeight }]}>
              <View style={[styles.weeklineTimeGutter, { height: desktopGridHeight }]}>
                {HOURS.map((hour, index) => (
                  <Text key={hour} style={[styles.weeklineHour, { top: index * desktopHourHeight + 3 }]}>
                    {formatHourLabel(hour)}
                  </Text>
                ))}
              </View>
              {weekDays.map((day) => (
                <View
                  key={day.toISOString()}
                  style={[
                    styles.weeklineDayColumn,
                    isSameDay(day, selectedDate) && styles.weeklineDayColumnSelected,
                    { height: desktopGridHeight },
                  ]}
                >
                  {HOURS.map((hour, index) => (
                    <View key={hour} style={[styles.weeklineHourRule, { top: index * desktopHourHeight }]} />
                  ))}
                  {(eventsByDay.get(day.toDateString()) ?? []).map((event) => {
                    const meta = eventMeta(event);
                    const top = clamp((hourFraction(event.startsAt) - HOURS_START) * desktopHourHeight, 0, desktopGridHeight);
                    const bottom = clamp((hourFraction(event.endsAt) - HOURS_START) * desktopHourHeight, 0, desktopGridHeight);
                    if (bottom <= top) return null;
                    return (
                      <AnimatedPressable
                        key={event.id}
                        style={[
                          styles.weeklineEvent,
                          { top, height: Math.max(bottom - top, 20), backgroundColor: meta.background, borderLeftColor: meta.color },
                        ]}
                        onPress={() => openEventDetails(event)}
                      >
                        <Text style={[styles.weeklineEventTime, { color: meta.color }]} numberOfLines={1}>
                          {formatTime(event.startsAt)}
                        </Text>
                        <Text style={styles.weeklineEventLabel} numberOfLines={1}>{meta.label}</Text>
                      </AnimatedPressable>
                    );
                  })}
                </View>
              ))}
            </View>
            </ScrollView>
            {isLoading ? <ActivityIndicator style={styles.weeklineLoading} color={colors.greenLight} /> : null}
            {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
          </View>

          {renderWeeklineSide()}
        </View>
      ) : isDesktopMonth ? (
        <View style={styles.weeklineLayout}>
          <View style={styles.weeklineBoard}>
            <View style={styles.weeklineBoardTitle}>
              <View>
                <Text style={styles.weeklineEyebrow}>{t('agenda.viewMonth')}</Text>
                <Text style={styles.weeklineRange}>{currentRangeLabel()}</Text>
              </View>
              <View style={styles.weeklineNav}>
                <Pressable style={styles.weeklineNavButton} onPress={goToPrevious} accessibilityLabel="Previous month">
                  <Ionicons name="chevron-back" size={16} color={colors.grey} />
                </Pressable>
                <Pressable style={styles.weeklineNavButton} onPress={goToNext} accessibilityLabel="Next month">
                  <Ionicons name="chevron-forward" size={16} color={colors.grey} />
                </Pressable>
              </View>
            </View>
            <View style={styles.weeklineMonthWeekdays}>
              {WEEKDAY_LABELS.map((label, index) => (
                <Text key={index} style={styles.weeklineMonthWeekday}>{label}</Text>
              ))}
            </View>
            <View style={styles.weeklineMonthGrid}>
              {gridDays.map((day) => {
                const dayEvents = eventsByDay.get(day.toDateString()) ?? [];
                const inMonth = day.getMonth() === visibleMonth.getMonth();
                const isSelected = isSameDay(day, selectedDate);
                const firstEvent = dayEvents[0];
                const meta = firstEvent ? eventMeta(firstEvent) : null;
                return (
                  <Pressable
                    key={day.toISOString()}
                    style={[styles.weeklineMonthCell, isSelected && styles.weeklineMonthCellSelected]}
                    onPress={() => selectAgendaDay(day)}
                  >
                    <Text style={[styles.weeklineMonthDate, !inMonth && styles.weeklineMonthOutside, isSelected && styles.weeklineMonthDateSelected]}>
                      {day.getDate()}
                    </Text>
                    {firstEvent && meta ? (
                      <View style={[styles.weeklineMonthPreview, { backgroundColor: meta.background, borderLeftColor: meta.color }]}>
                        <Text style={[styles.weeklineMonthPreviewTime, { color: meta.color }]} numberOfLines={1}>{formatTime(firstEvent.startsAt)}</Text>
                        <Text style={styles.weeklineMonthPreviewLabel} numberOfLines={1}>{meta.label}</Text>
                      </View>
                    ) : null}
                    {dayEvents.length > 1 && (
                      <View style={styles.weeklineMonthDots}>
                        {dayEvents.slice(1, 4).map((event) => (
                          <View key={event.id} style={[styles.weeklineMonthDot, { backgroundColor: eventMeta(event).color }]} />
                        ))}
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
            {isLoading ? <ActivityIndicator style={styles.weeklineLoading} color={colors.greenLight} /> : null}
            {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
          </View>
          {renderWeeklineSide()}
        </View>
      ) : (
      <View style={isDesktop ? styles.desktopColumns : undefined}>
        <View style={isDesktop ? styles.calendarColumn : undefined}>
      {viewMode === 'month' ? (
        <View style={styles.mobileMonthPickerWrap}>
          <Pressable
            style={styles.mobileMonthPickerTrigger}
            onPress={() => setMonthMenuOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityLabel={`${MONTH_LABELS[visibleMonth.getMonth()]} ${visibleMonth.getFullYear()}`}
            accessibilityState={{ expanded: monthMenuOpen }}
          >
            <Text style={styles.mobileMonthPickerText}>{MONTH_LABELS[visibleMonth.getMonth()]} {visibleMonth.getFullYear()}</Text>
            <Ionicons name={monthMenuOpen ? 'chevron-up' : 'chevron-down'} size={17} color={colors.greenLight} />
          </Pressable>
          {monthMenuOpen ? (
            <View style={styles.mobileMonthMenu}>
              <View style={styles.mobileMonthMenuYearRow}>
                <Pressable style={styles.mobileMonthYearButton} onPress={() => changeMonthMenuYear(-1)} accessibilityLabel={String(visibleMonth.getFullYear() - 1)}>
                  <Ionicons name="chevron-back" size={16} color={colors.grey} />
                </Pressable>
                <Text style={styles.mobileMonthMenuYear}>{visibleMonth.getFullYear()}</Text>
                <Pressable style={styles.mobileMonthYearButton} onPress={() => changeMonthMenuYear(1)} accessibilityLabel={String(visibleMonth.getFullYear() + 1)}>
                  <Ionicons name="chevron-forward" size={16} color={colors.grey} />
                </Pressable>
              </View>
              <ScrollView style={styles.mobileMonthMenuList} nestedScrollEnabled showsVerticalScrollIndicator>
                {MONTH_LABELS.map((month, index) => (
                  <Pressable
                    key={`${visibleMonth.getFullYear()}-${index}`}
                    style={[styles.mobileMonthOption, index === visibleMonth.getMonth() && styles.mobileMonthOptionSelected]}
                    onPress={() => selectMobileMonth(index)}
                  >
                    <Text style={[styles.mobileMonthOptionText, index === visibleMonth.getMonth() && styles.mobileMonthOptionTextSelected]}>{month}</Text>
                    {index === visibleMonth.getMonth() ? <Ionicons name="checkmark" size={16} color={colors.greenLight} /> : null}
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </View>
      ) : (
        <View style={styles.monthNav}>
          <AnimatedPressable style={styles.monthNavButton} onPress={goToPrevious}>
            <Ionicons name="chevron-back" size={18} color={colors.white} />
          </AnimatedPressable>
          <Text style={styles.monthLabel}>{currentRangeLabel()}</Text>
          <AnimatedPressable style={styles.monthNavButton} onPress={goToNext}>
            <Ionicons name="chevron-forward" size={18} color={colors.white} />
          </AnimatedPressable>
        </View>
      )}

      <AnimatedSwap swapKey={isLoading ? 'loading' : viewMode}>
      {isLoading ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.greenLight} />
        </View>
      ) : viewMode === 'month' ? (
        <ScrollView
          ref={monthStripRef}
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator={false}
          style={styles.mobileMonthStrip}
          contentContainerStyle={styles.mobileMonthStripContent}
          onLayout={(event) => setMonthStripWidth(event.nativeEvent.layout.width)}
        >
          {mobileMonthDays.map((day) => {
            const dayEvents = eventsByDay.get(day.toDateString()) ?? [];
            const isSelected = isSameDay(day, selectedDate);
            return (
              <Pressable
                key={day.toISOString()}
                style={[styles.mobileMonthDay, isSelected && styles.mobileMonthDaySelected]}
                onPress={() => setSelectedDate(day)}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={day.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
              >
                <Text style={[styles.mobileMonthWeekday, isSelected && styles.mobileMonthDayTextSelected]}>
                  {WEEKDAY_LABELS[(day.getDay() + 6) % 7]}
                </Text>
                <Text style={[styles.mobileMonthDayNumber, isSelected && styles.mobileMonthDayTextSelected]}>{day.getDate()}</Text>
                <View style={styles.mobileMonthDayDots}>
                  {dayEvents.slice(0, 3).map((event) => (
                    <View key={event.id} style={[styles.mobileMonthDayDot, { backgroundColor: eventMeta(event).color }]} />
                  ))}
                </View>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : viewMode === 'week' ? (
        <View style={styles.weekWrap}>
          <View style={styles.weekHeaderRow}>
            <View style={styles.weekGutterHeader} />
            {weekDays.map((day) => {
              const isToday = isSameDay(day, new Date());
              const isSelected = isSameDay(day, selectedDate);
              return (
                <AnimatedPressable
                  key={day.toISOString()}
                  style={styles.weekHeaderCell}
                  onPress={() => setSelectedDate(day)}
                >
                  <Text style={styles.weekHeaderDayLabel}>{WEEKDAY_LABELS[(day.getDay() + 6) % 7]}</Text>
                  <Text
                    style={[
                      styles.weekHeaderDateLabel,
                      isToday && styles.weekHeaderDateToday,
                      isSelected && styles.weekHeaderDateSelected,
                    ]}
                  >
                    {day.getDate()}
                  </Text>
                </AnimatedPressable>
              );
            })}
          </View>

          <ScrollView style={styles.weekScroll} nestedScrollEnabled>
            <View style={styles.weekBodyRow}>
              <View style={styles.weekGutter}>
                {HOURS.map((hour) => (
                  <View key={hour} style={styles.weekHourLabelWrap}>
                    <Text style={styles.weekHourLabel}>{formatHourLabel(hour)}</Text>
                  </View>
                ))}
              </View>

              {weekDays.map((day) => {
                const dayEvents = eventsByDay.get(day.toDateString()) ?? [];
                return (
                  <View key={day.toISOString()} style={[styles.weekDayColumn, { height: WEEK_GRID_HEIGHT }]}>
                    {HOURS.map((hour, index) => (
                      <View
                        key={hour}
                        style={[styles.weekHourLine, { top: index * HOUR_ROW_HEIGHT }]}
                      />
                    ))}

                    {dayEvents.map((event) => {
                      const meta = eventMeta(event);
                      const top = clamp(
                        (hourFraction(event.startsAt) - HOURS_START) * HOUR_ROW_HEIGHT,
                        0,
                        WEEK_GRID_HEIGHT
                      );
                      const bottom = clamp(
                        (hourFraction(event.endsAt) - HOURS_START) * HOUR_ROW_HEIGHT,
                        0,
                        WEEK_GRID_HEIGHT
                      );
                      const height = Math.max(bottom - top, 22);

                      return (
                        <AnimatedPressable
                          key={event.id}
                          style={[
                            styles.weekEventBlock,
                            {
                              top,
                              height,
                              backgroundColor: meta.background,
                              borderLeftColor: meta.color,
                            },
                          ]}
                          onPress={() => openEventDetails(event)}
                        >
                          <Text style={[styles.weekEventTime, { color: meta.color }]} numberOfLines={1}>
                            {formatTime(event.startsAt)}
                          </Text>
                          <Text style={styles.weekEventLabel} numberOfLines={1}>
                            {meta.label}
                          </Text>
                        </AnimatedPressable>
                      );
                    })}
                  </View>
                );
              })}
            </View>
          </ScrollView>
        </View>
      ) : null}
      </AnimatedSwap>

      {errorMessage ? <Text style={styles.errorText}>{errorMessage}</Text> : null}
        </View>

        <View style={isDesktop ? styles.panelColumn : undefined}>
      <View style={styles.statsCard}>
        <Text style={styles.statsTitle}>{t('agenda.statsThisMonth')}</Text>

        <View style={styles.statsRow}>
          <View style={[styles.statsDot, { backgroundColor: colors.greenLight }]} />
          <Text style={styles.statsLabel}>{t('agenda.statsConfirmedMatches')}</Text>
          <Text style={styles.statsCount}>{monthStats.confirmedMatches}</Text>
        </View>

        <View style={styles.statsRow}>
          <View style={[styles.statsDot, { backgroundColor: colors.orange }]} />
          <Text style={styles.statsLabel}>{t('agenda.statsPendingMatches')}</Text>
          <Text style={styles.statsCount}>{monthStats.pendingMatches}</Text>
        </View>

        <View style={styles.statsRow}>
          <View style={[styles.statsDot, { backgroundColor: colors.blueLight }]} />
          <Text style={styles.statsLabel}>{t('agenda.statsExternalBookings')}</Text>
          <Text style={styles.statsCount}>{monthStats.externalBookings}</Text>
        </View>

        <View style={styles.statsRow}>
          <View style={[styles.statsDot, { backgroundColor: colors.pink }]} />
          <Text style={styles.statsLabel}>{t('agenda.statsParties')}</Text>
          <Text style={styles.statsCount}>{monthStats.parties}</Text>
        </View>

        <View style={styles.statsRow}>
          <View style={[styles.statsDot, { backgroundColor: colors.greyDark }]} />
          <Text style={styles.statsLabel}>{t('agenda.statsUnavailable')}</Text>
          <Text style={styles.statsCount}>{monthStats.unavailable}</Text>
        </View>

        <View style={styles.statsDivider} />

        <View style={styles.statsTotalRow}>
          <Text style={styles.statsTotalLabel}>{t('agenda.statsTotalReservations')}</Text>
          <Text style={styles.statsTotalCount}>{monthStats.total}</Text>
        </View>
      </View>

      <AnimatedSwap
        swapKey={selectedDate.toDateString()}
        style={[styles.dayPanel, isDesktop && styles.dayPanelDesktop]}
      >
        <Text style={styles.dayPanelTitle}>
          {selectedDate.toLocaleDateString(undefined, {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          })}
        </Text>
        <Text style={styles.dayPanelSubtitle}>
          {selectedDayEvents.length === 1
            ? t('agenda.bookingsCountOne', { count: selectedDayEvents.length })
            : t('agenda.bookingsCountOther', { count: selectedDayEvents.length })}
        </Text>

        {selectedDayEvents.length === 0 ? (
          <Text style={styles.emptyDayText}>{t('agenda.nothingScheduled')}</Text>
        ) : (
          selectedDayEvents.map((event) => renderEventCard(event))
        )}
      </AnimatedSwap>

      <View style={styles.ownerCard}>
        {pitchOwner?.logo_url ? (
          <Image source={{ uri: pitchOwner.logo_url }} style={styles.ownerAvatar} resizeMode="cover" />
        ) : (
          <View style={[styles.ownerAvatar, styles.ownerAvatarPlaceholder]}>
            <Ionicons name="business" size={28} color={colors.greenLight} />
          </View>
        )}
        {pitchOwner?.business_name ? (
          <Text style={styles.ownerName} numberOfLines={1}>
            {pitchOwner.business_name}
          </Text>
        ) : null}
      </View>
        </View>
      </View>
      )}
      {webModals}
    </Screen>
  );
}

const makeStyles = (colors: AppColors) =>
  StyleSheet.create({
    nativeRoot: {
      backgroundColor: '#08111A',
    },
    nativeScreenContent: {
      flex: 1,
      minHeight: 0,
      paddingHorizontal: 16,
      paddingTop: 4,
      paddingBottom: 2,
      backgroundColor: 'transparent',
    },
    nativeBackground: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height: '100%',
    },
    nativeHeader: {
      height: 48,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      position: 'relative',
      zIndex: 30,
      marginBottom: 5,
    },
    nativeHeaderButton: {
      width: 42,
      height: 42,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nativeNotificationDot: {
      position: 'absolute',
      width: 8,
      height: 8,
      right: 8,
      top: 8,
      borderRadius: 4,
      backgroundColor: colors.blueLight,
      borderWidth: 1,
      borderColor: colors.background,
    },
    nativeLogo: {
      width: 170,
      height: 38,
      position: 'absolute',
      left: '50%',
      transform: [{ translateX: -85 }],
    },
    nativeQuickMenu: {
      position: 'absolute',
      top: 46,
      left: 0,
      width: 210,
      padding: 5,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      backgroundColor: colors.card,
      zIndex: 80,
      elevation: 15,
    },
    nativeQuickMenuItem: {
      minHeight: 42,
      justifyContent: 'center',
      paddingHorizontal: 12,
      borderRadius: 6,
    },
    nativeQuickMenuText: {
      color: colors.white,
      fontSize: 14,
      fontWeight: '600',
    },
    nativeTitleRow: {
      minHeight: 52,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      zIndex: 20,
      marginBottom: 8,
    },
    nativeTitle: {
      color: colors.white,
      fontSize: 32,
      fontWeight: '700',
      letterSpacing: -0.8,
    },
    nativePickerWrap: {
      position: 'relative',
      zIndex: 40,
    },
    nativeMonthTrigger: {
      minWidth: 132,
      height: 40,
      paddingHorizontal: 12,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 7,
      borderWidth: 1,
      borderColor: colors.borderBlue,
      borderRadius: 22,
      backgroundColor: 'rgba(19,48,68,0.76)',
    },
    nativeMonthText: {
      color: colors.blueLight,
      fontSize: 13,
      fontWeight: '700',
    },
    nativeMonthMenu: {
      position: 'absolute',
      top: 45,
      right: 0,
      width: 190,
      padding: 7,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      zIndex: 60,
      elevation: 15,
    },
    nativeMonthYearRow: {
      height: 36,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 5,
    },
    nativeYearButton: {
      width: 32,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nativeYearText: {
      color: colors.white,
      fontSize: 14,
      fontWeight: '700',
    },
    nativeMonthOptions: {
      maxHeight: 290,
    },
    nativeMonthOption: {
      minHeight: 35,
      paddingHorizontal: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderRadius: 6,
    },
    nativeMonthOptionActive: {
      backgroundColor: colors.blueSoft,
    },
    nativeMonthOptionText: {
      color: colors.greySoft,
      fontSize: 13,
      fontWeight: '500',
    },
    nativeMonthOptionTextActive: {
      color: colors.blueLight,
      fontWeight: '700',
    },
    nativePitchWrap: {
      position: 'relative',
      zIndex: 15,
      marginBottom: 8,
      flexDirection: 'row',
      gap: 8,
    },
    nativePitchPicker: {
      flex: 1,
      minWidth: 0,
      position: 'relative',
    },
    nativeTodayButton: {
      minHeight: 48,
      paddingHorizontal: 14,
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      backgroundColor: 'rgba(16,28,39,0.78)',
    },
    nativeTodayText: {
      color: colors.blueLight,
      fontSize: 14,
      fontWeight: '700',
    },
    nativePitchTrigger: {
      minHeight: 48,
      paddingHorizontal: 14,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      backgroundColor: 'rgba(16,28,39,0.78)',
    },
    nativePitchDot: {
      width: 13,
      height: 13,
      borderRadius: 7,
    },
    nativePitchName: {
      flex: 1,
      color: colors.white,
      fontSize: 15,
      fontWeight: '600',
    },
    nativePitchMenu: {
      position: 'absolute',
      top: 51,
      left: 0,
      right: 0,
      padding: 5,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
      zIndex: 60,
      elevation: 15,
    },
    nativePitchOption: {
      minHeight: 42,
      paddingHorizontal: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    nativeViewAndDays: {
      zIndex: 1,
      marginBottom: 6,
    },
    nativeViewToggle: {
      alignSelf: 'flex-start',
      flexDirection: 'row',
      padding: 3,
      gap: 2,
      borderRadius: 8,
      backgroundColor: 'rgba(255,255,255,0.055)',
      marginBottom: 5,
    },
    nativeViewButton: {
      minWidth: 72,
      height: 29,
      paddingHorizontal: 11,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 6,
    },
    nativeViewButtonActive: {
      backgroundColor: colors.blueSoft,
    },
    nativeViewButtonText: {
      color: colors.grey,
      fontSize: 12,
      fontWeight: '600',
    },
    nativeViewButtonTextActive: {
      color: colors.blueLight,
    },
    nativeDayNavigator: {
      height: 78,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
    },
    nativeDayArrow: {
      width: 29,
      height: 76,
      alignItems: 'center',
      justifyContent: 'center',
    },
    nativeDaysStrip: {
      flex: 1,
      minWidth: 0,
      height: 78,
    },
    nativeDaysContent: {
      alignItems: 'center',
      gap: 5,
      paddingRight: 6,
    },
    nativeDay: {
      width: 48,
      height: 76,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    nativeDaySelected: {
      backgroundColor: colors.blueLight,
    },
    nativeDayName: {
      color: colors.grey,
      fontSize: 11,
      fontWeight: '600',
    },
    nativeDayNumber: {
      color: colors.white,
      fontSize: 17,
      fontWeight: '600',
    },
    nativeDayTextSelected: {
      color: '#06131C',
    },
    nativeDayDots: {
      height: 5,
      flexDirection: 'row',
      gap: 3,
    },
    nativeDayDot: {
      width: 4,
      height: 4,
      borderRadius: 2,
    },
    nativeSelectedDate: {
      color: colors.white,
      fontSize: 20,
      fontWeight: '700',
      letterSpacing: -0.25,
      marginTop: 2,
      marginBottom: 7,
    },
    nativeTimelineFrame: {
      flex: 1,
      minHeight: 80,
      marginBottom: 4,
      overflow: 'hidden',
    },
    nativeTimelineScroll: {
      flex: 1,
    },
    nativeTimelineCanvas: {
      position: 'relative',
      marginRight: 2,
    },
    nativeHourRow: {
      position: 'absolute',
      left: 0,
      right: 0,
      flexDirection: 'row',
      alignItems: 'flex-start',
    },
    nativeHourLabel: {
      width: 48,
      color: colors.grey,
      fontSize: 12,
      paddingTop: 2,
    },
    nativeHourRule: {
      flex: 1,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(147,177,195,0.30)',
      marginTop: 2,
    },
    nativeOpenSlot: {
      position: 'absolute',
      left: 54,
      right: 0,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: 'rgba(97,186,251,0.56)',
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      gap: 5,
      backgroundColor: 'rgba(8,17,26,0.2)',
    },
    nativeOpenSlotText: {
      color: colors.blueLight,
      fontSize: 14,
      fontWeight: '600',
    },
    nativeEventCard: {
      position: 'absolute',
      left: 54,
      right: 0,
      borderWidth: 1,
      borderRadius: 10,
      flexDirection: 'row',
      alignItems: 'center',
      overflow: 'hidden',
    },
    nativeEventAccent: {
      width: 8,
      alignSelf: 'stretch',
      marginRight: 11,
    },
    nativeEventCopy: {
      flex: 1,
      gap: 3,
      minWidth: 0,
    },
    nativeEventTitle: {
      color: colors.white,
      fontSize: 14,
      fontWeight: '700',
    },
    nativeEventDetail: {
      color: colors.greySoft,
      fontSize: 12,
    },
    nativeEventTime: {
      fontSize: 11,
      fontWeight: '600',
      paddingHorizontal: 8,
    },
    nativeEmptyState: {
      position: 'absolute',
      top: 8,
      left: 55,
      right: 0,
      height: 48,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 8,
      backgroundColor: 'rgba(255,255,255,0.035)',
    },
    nativeEmptyText: {
      color: colors.grey,
      fontSize: 13,
    },
    nativeActions: {
      flexDirection: 'row',
      gap: 8,
      paddingTop: 2,
      paddingBottom: 0,
    },
    nativeAction: {
      flex: 1,
      minWidth: 0,
      height: 68,
      borderWidth: 1,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 4,
      backgroundColor: 'rgba(8,17,26,0.35)',
    },
    nativeExternalAction: {
      borderColor: colors.blueLight,
    },
    nativeBlockAction: {
      borderColor: colors.greyDark,
    },
    nativePartyAction: {
      borderColor: colors.pink,
      backgroundColor: 'rgba(255,59,141,0.055)',
    },
    nativeActionText: {
      fontSize: 12,
      fontWeight: '600',
    },
    phoneHeader: { height: 44, marginBottom: 2 },
    phoneShortContent: { flex: 0, paddingBottom: 12 },
    phoneShortTimeline: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', height: 300 },
    phoneTitleRow: { minHeight: 40, marginBottom: 6 },
    phoneTitle: { fontSize: 24 },
    phonePitchWrap: { marginBottom: 6 },
    phonePitchControl: { minHeight: 44 },
    phoneDayNavigator: { height: 60 },
    phoneDay: { height: 58 },
    phoneDateRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 6 },
    phoneSelectedDate: { flexShrink: 1, fontSize: 16, marginTop: 0, marginBottom: 0 },
    phoneViewToggle: { alignSelf: 'center', marginBottom: 0 },
    phoneViewButton: { minWidth: 58, height: 30, paddingHorizontal: 8 },
    phoneActions: { gap: 6 },
    phoneAction: { height: 46, flexDirection: 'row', gap: 6 },
    screenContent: {
      paddingTop: 4,
    },
    weeklineScreen: {
      paddingTop: 18,
      paddingBottom: 14,
      backgroundColor: 'transparent',
    },
    weeklineBackground: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: '100%',
      height: '100%',
    },
    weeklineTop: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      marginBottom: 12,
    },
    weeklinePageTitle: {
      color: colors.white,
      fontSize: 32.4,
      lineHeight: 39.6,
      fontWeight: '700',
      letterSpacing: 0,
    },
    weeklinePageSubtitle: {
      color: colors.grey,
      fontSize: 12,
      marginTop: 3,
    },
    weeklineActions: {
      marginBottom: 0,
      gap: 6,
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
    },
    weeklineActionButton: {
      flexGrow: 0,
      flexShrink: 0,
      flexBasis: 'auto',
      height: 31,
      paddingHorizontal: 11,
      paddingVertical: 0,
      borderRadius: 7,
      gap: 5,
    },
    weeklineActionText: {
      fontSize: 13,
      fontWeight: '600',
    },
    weeklinePrimaryButton: {
      backgroundColor: colors.greenLight,
      minWidth: 146,
    },
    weeklinePrimaryText: {
      fontSize: 13,
      fontWeight: '700',
    },
    weeklineToolbar: {
      marginBottom: 12,
      zIndex: 5,
    },
    weeklinePitchChip: {
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: 7,
    },
    weeklinePitchChipActive: {
      backgroundColor: colors.card,
      borderColor: colors.border,
    },
    weeklinePitchText: {
      fontSize: 13,
      fontWeight: '600',
    },
    weeklineToggleButton: {
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: 5,
    },
    weeklineToggleRow: {
      borderRadius: 7,
    },
    weeklineToggleText: {
      fontSize: 13,
      fontWeight: '600',
    },
    weeklineLayout: {
      flex: 1,
      minHeight: 0,
      flexDirection: 'row',
      gap: 12,
    },
    weeklineBoard: {
      flex: 1.85,
      minWidth: 0,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      backgroundColor: colors.card,
      overflow: 'hidden',
    },
    weeklineBoardTitle: {
      paddingHorizontal: 14,
      paddingVertical: 11,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 55,
    },
    weeklineEyebrow: {
      color: colors.greyDark,
      fontSize: 11,
      fontWeight: '700',
      textTransform: 'uppercase',
      letterSpacing: 0.8,
    },
    weeklineRange: {
      color: colors.white,
      fontSize: 16,
      fontWeight: '600',
      marginTop: 4,
    },
    weeklineNav: {
      flexDirection: 'row',
      gap: 5,
    },
    weeklineNavButton: {
      width: 27,
      height: 27,
      borderRadius: 5,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    weeklineDayHead: {
      flexDirection: 'row',
      height: 48,
      borderTopWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    weeklineTimeGutter: {
      width: 48,
      position: 'relative',
    },
    weeklineDayHeading: {
      flex: 1,
      minWidth: 0,
      alignItems: 'center',
      justifyContent: 'center',
      borderLeftWidth: 1,
      borderLeftColor: colors.borderSoft,
    },
    weeklineDayHeadingSelected: {
      backgroundColor: colors.greenSoft,
    },
    weeklineDayName: {
      color: colors.greyDark,
      fontSize: 13,
      fontWeight: '600',
    },
    weeklineDayDate: {
      color: colors.white,
      fontSize: 16,
      fontWeight: '600',
    },
    weeklineDayDateSelected: {
      color: colors.greenLight,
    },
    weeklineMonthWeekdays: {
      flexDirection: 'row',
      height: 42,
      alignItems: 'center',
      borderTopWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.border,
    },
    weeklineMonthWeekday: {
      width: '14.2857%',
      textAlign: 'center',
      color: colors.greyDark,
      fontSize: 13,
      fontWeight: '600',
    },
    weeklineMonthGrid: {
      flex: 1,
      minHeight: 0,
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    weeklineMonthCell: {
      width: '14.2857%',
      height: '16.6667%',
      borderRightWidth: 1,
      borderBottomWidth: 1,
      borderColor: colors.borderSoft,
      paddingHorizontal: 7,
      paddingTop: 6,
      overflow: 'hidden',
    },
    weeklineMonthCellSelected: {
      backgroundColor: colors.greenSoft,
    },
    weeklineMonthDate: {
      color: colors.white,
      fontSize: 16,
      fontWeight: '600',
    },
    weeklineMonthOutside: {
      color: colors.greyDark,
      opacity: 0.55,
    },
    weeklineMonthDateSelected: {
      color: colors.greenLight,
    },
    weeklineMonthPreview: {
      borderLeftWidth: 2,
      borderRadius: 3,
      paddingHorizontal: 5,
      paddingVertical: 3,
      marginTop: 4,
    },
    weeklineMonthPreviewTime: {
      fontSize: 12,
      fontWeight: '700',
    },
    weeklineMonthPreviewLabel: {
      color: colors.white,
      fontSize: 12,
      fontWeight: '500',
    },
    weeklineMonthDots: {
      flexDirection: 'row',
      gap: 4,
      marginTop: 4,
    },
    weeklineMonthDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
    },
    weeklineGridScroll: {
      flex: 1,
      minHeight: 0,
    },
    weeklineGrid: {
      flexDirection: 'row',
    },
    weeklineHour: {
      color: colors.greyDark,
      fontSize: 12,
      textAlign: 'right',
      paddingRight: 8,
      position: 'absolute',
      right: 0,
    },
    weeklineDayColumn: {
      flex: 1,
      minWidth: 0,
      position: 'relative',
      borderLeftWidth: 1,
      borderLeftColor: colors.borderSoft,
    },
    weeklineDayColumnSelected: {
      backgroundColor: colors.surfaceMuted,
    },
    weeklineHourRule: {
      position: 'absolute',
      left: 0,
      right: 0,
      height: 1,
      backgroundColor: colors.borderSoft,
    },
    weeklineEvent: {
      position: 'absolute',
      left: 2,
      right: 2,
      paddingHorizontal: 6,
      paddingVertical: 3,
      borderLeftWidth: 2,
      borderRadius: 3,
      overflow: 'hidden',
    },
    weeklineEventTime: {
      fontSize: 13,
      fontWeight: '700',
    },
    weeklineEventLabel: {
      color: colors.white,
      fontSize: 13,
      fontWeight: '500',
    },
    weeklineLoading: {
      position: 'absolute',
      top: 12,
      right: 85,
    },
    weeklineSide: {
      flex: 1,
      minWidth: 235,
      gap: 12,
    },
    weeklineDayCard: {
      flex: 1,
      minHeight: 0,
      padding: 16,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      backgroundColor: colors.card,
    },
    weeklineSelectedNumber: {
      color: colors.white,
      fontSize: 31,
      fontWeight: '500',
      letterSpacing: -1,
      marginTop: 10,
    },
    weeklineSelectedLabel: {
      color: colors.grey,
      fontSize: 13,
      marginBottom: 14,
    },
    weeklineEvents: {
      flex: 1,
    },
    weeklineEventRow: {
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: colors.borderSoft,
    },
    weeklineEventContent: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
    },
    weeklineEventMark: {
      width: 3,
      alignSelf: 'stretch',
      borderRadius: 2,
    },
    weeklineEventRowText: {
      flex: 1,
      minWidth: 0,
    },
    weeklineRowTime: {
      color: colors.white,
      fontSize: 13,
      fontWeight: '600',
    },
    weeklineRowLabel: {
      color: colors.grey,
      fontSize: 13,
      marginTop: 3,
    },
    weeklineReference: {
      color: colors.greySoft,
      fontSize: 13,
      marginTop: 3,
    },
    weeklineStatsCard: {
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 8,
      backgroundColor: colors.card,
    },
    weeklineStatsRow: {
      flexDirection: 'row',
      marginTop: 12,
    },
    weeklineStat: {
      flex: 1,
      borderRightWidth: 1,
      borderRightColor: colors.border,
      paddingHorizontal: 7,
    },
    weeklineStatCount: {
      color: colors.white,
      fontSize: 17,
      fontWeight: '600',
    },
    weeklineStatLabel: {
      color: colors.grey,
      fontSize: 11,
      marginTop: 3,
    },
    desktopColumns: {
      flexDirection: 'row',
      gap: spacing.xl,
      alignItems: 'flex-start',
    },
    calendarColumn: {
      flex: 1.45,
    },
    panelColumn: {
      flex: 1,
    },
    dayPanelDesktop: {
      marginTop: 0,
    },
    emptyText: {
      color: colors.grey,
      fontSize: scaleFont(14),
      fontWeight: '600',
      textAlign: 'center',
      marginTop: spacing.xl,
    },
    actionsRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      marginBottom: spacing.lg,
    },
    actionButtonOutline: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    actionButtonOutlineText: {
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '800',
    },
    actionButtonPrimary: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
      borderRadius: radius.lg,
      backgroundColor: colors.green,
    },
    actionButtonPrimaryText: {
      color: colors.blackText,
      fontSize: scaleFont(13),
      fontWeight: '800',
    },
    actionDisabled: {
      opacity: 0.4,
    },
    toolbarRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: spacing.sm,
      marginBottom: spacing.lg,
    },
    pitchSelectorInline: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      flexShrink: 1,
    },
    weeklinePitchSelector: {
      flexWrap: 'nowrap',
      overflow: 'visible',
    },
    weeklineTodayButton: {
      minHeight: 34,
      paddingHorizontal: 14,
      justifyContent: 'center',
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 8,
    },
    weeklineTodayText: {
      color: colors.blueLight,
      fontSize: 13,
      fontWeight: '600',
    },
    pitchDropdown: {
      width: 216,
      position: 'relative',
      zIndex: 6,
    },
    pitchDropdownTrigger: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      paddingHorizontal: 12,
      minHeight: 34,
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 8,
    },
    pitchDropdownMenu: {
      position: 'absolute',
      top: 38,
      left: 0,
      right: 0,
      padding: 4,
      backgroundColor: colors.card,
      borderColor: colors.border,
      borderWidth: 1,
      borderRadius: 9,
      zIndex: 10,
      elevation: 10,
    },
    pitchDropdownOption: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      minHeight: 35,
      paddingHorizontal: 8,
      borderRadius: 6,
    },
    pitchDropdownOptionActive: {
      backgroundColor: colors.surfaceMuted,
    },
    pitchDropdownText: {
      flex: 1,
      minWidth: 0,
      color: colors.white,
      fontSize: 13,
      fontWeight: '600',
    },
    pitchColorDot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    pitchChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: spacing.md,
      paddingVertical: 8,
      borderRadius: radius.round,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    pitchChipActive: {
      backgroundColor: colors.blue,
      borderColor: colors.blue,
    },
    pitchChipText: {
      color: colors.grey,
      fontSize: scaleFont(12),
      fontWeight: '800',
    },
    pitchChipTextActive: {
      color: colors.white,
    },
    viewToggleRow: {
      flexDirection: 'row',
      backgroundColor: colors.card,
      borderRadius: radius.round,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 3,
      gap: 2,
    },
    viewToggleButton: {
      paddingHorizontal: spacing.md,
      paddingVertical: 7,
      borderRadius: radius.round,
    },
    viewToggleText: {
      fontSize: scaleFont(12),
      fontWeight: '800',
    },
    monthNav: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: spacing.md,
    },
    mobileMonthPickerWrap: {
      position: 'relative',
      zIndex: 20,
      marginBottom: spacing.sm,
    },
    mobileMonthPickerTrigger: {
      minHeight: 42,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.md,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.card,
    },
    mobileMonthPickerText: {
      color: colors.white,
      fontSize: scaleFont(15),
      fontWeight: '700',
    },
    mobileMonthMenu: {
      position: 'absolute',
      top: 46,
      left: 0,
      right: 0,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 10,
      padding: 6,
      zIndex: 30,
      elevation: 12,
    },
    mobileMonthMenuYearRow: {
      height: 38,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderBottomWidth: 1,
      borderBottomColor: colors.borderSoft,
      marginBottom: 4,
    },
    mobileMonthYearButton: {
      width: 36,
      height: 34,
      alignItems: 'center',
      justifyContent: 'center',
    },
    mobileMonthMenuYear: {
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '700',
    },
    mobileMonthMenuList: {
      maxHeight: 240,
    },
    mobileMonthOption: {
      minHeight: 38,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      borderRadius: 7,
    },
    mobileMonthOptionSelected: {
      backgroundColor: colors.greenSoft,
    },
    mobileMonthOptionText: {
      color: colors.grey,
      fontSize: scaleFont(13),
      fontWeight: '500',
    },
    mobileMonthOptionTextSelected: {
      color: colors.greenLight,
      fontWeight: '700',
    },
    mobileMonthStrip: {
      flexGrow: 0,
      height: 74,
      marginBottom: spacing.md,
    },
    mobileMonthStripContent: {
      alignItems: 'center',
      paddingHorizontal: 2,
      gap: 4,
    },
    mobileMonthDay: {
      width: 44,
      height: 68,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
      gap: 2,
    },
    mobileMonthDaySelected: {
      backgroundColor: colors.greenSoft,
      borderWidth: 1,
      borderColor: colors.greenLight,
    },
    mobileMonthWeekday: {
      color: colors.greyDark,
      fontSize: scaleFont(9),
      fontWeight: '600',
      textTransform: 'uppercase',
    },
    mobileMonthDayNumber: {
      color: colors.white,
      fontSize: scaleFont(15),
      fontWeight: '600',
    },
    mobileMonthDayTextSelected: {
      color: colors.greenLight,
    },
    mobileMonthDayDots: {
      height: 5,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
    },
    mobileMonthDayDot: {
      width: 3,
      height: 3,
      borderRadius: 2,
    },
    monthNavButton: {
      width: 36,
      height: 36,
      borderRadius: radius.round,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    monthLabel: {
      color: colors.white,
      fontSize: scaleFont(16),
      fontWeight: '900',
    },
    weekdayRow: {
      flexDirection: 'row',
      marginBottom: spacing.xs,
    },
    weekdayLabel: {
      flex: 1,
      textAlign: 'center',
      color: colors.greyDark,
      fontSize: scaleFont(10),
      fontWeight: '800',
    },
    loadingBox: {
      paddingVertical: spacing.xxl,
      alignItems: 'center',
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    dayCell: {
      width: '14.28%',
      aspectRatio: 1,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
      marginBottom: 2,
      // Always present but transparent until selected, so fading the colour
      // in can't shift the grid by a pixel.
      borderWidth: 1,
      borderColor: 'transparent',
    },
    dayCellOutside: {
      opacity: 0.35,
    },
    dayNumber: {
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '700',
    },
    dayNumberOutside: {
      color: colors.greyDark,
    },
    dayNumberSelected: {
      color: colors.greenLight,
      fontWeight: '900',
    },
    dayDots: {
      flexDirection: 'row',
      gap: 2,
      marginTop: 3,
      height: 6,
    },
    dayDot: {
      width: 5,
      height: 5,
      borderRadius: 3,
    },
    weekWrap: {
      marginBottom: spacing.sm,
    },
    weekHeaderRow: {
      flexDirection: 'row',
      marginBottom: spacing.xs,
    },
    weekGutterHeader: {
      width: 40,
    },
    weekHeaderCell: {
      flex: 1,
      alignItems: 'center',
      paddingVertical: 6,
      borderRadius: radius.sm,
    },
    weekHeaderDayLabel: {
      color: colors.greyDark,
      fontSize: scaleFont(9),
      fontWeight: '800',
    },
    weekHeaderDateLabel: {
      color: colors.white,
      fontSize: scaleFont(14),
      fontWeight: '900',
      marginTop: 2,
    },
    weekHeaderDateToday: {
      color: colors.greenLight,
    },
    weekHeaderDateSelected: {
      color: colors.blueLight,
    },
    weekScroll: {
      maxHeight: 460,
    },
    weekBodyRow: {
      flexDirection: 'row',
    },
    weekGutter: {
      width: 40,
    },
    weekHourLabelWrap: {
      height: HOUR_ROW_HEIGHT,
      alignItems: 'flex-end',
      paddingRight: 6,
    },
    weekHourLabel: {
      color: colors.greyDark,
      fontSize: scaleFont(9),
      fontWeight: '700',
      marginTop: -6,
    },
    weekDayColumn: {
      flex: 1,
      position: 'relative',
      borderLeftWidth: 1,
      borderLeftColor: colors.borderSoft,
    },
    weekHourLine: {
      position: 'absolute',
      left: 0,
      right: 0,
      height: 1,
      backgroundColor: colors.borderSoft,
    },
    weekEventBlock: {
      position: 'absolute',
      left: 2,
      right: 2,
      borderRadius: radius.sm,
      borderLeftWidth: 3,
      paddingHorizontal: 5,
      paddingVertical: 3,
      overflow: 'hidden',
    },
    weekEventTime: {
      fontSize: scaleFont(9),
      fontWeight: '900',
    },
    weekEventLabel: {
      color: colors.grey,
      fontSize: scaleFont(9),
      fontWeight: '700',
      marginTop: 1,
    },
    listWrap: {
      marginBottom: spacing.sm,
    },
    listDayHeader: {
      color: colors.grey,
      fontSize: scaleFont(11),
      fontWeight: '800',
      textTransform: 'uppercase',
      letterSpacing: 0.4,
      marginTop: spacing.md,
      marginBottom: spacing.xs,
    },
    errorText: {
      color: colors.red,
      fontSize: scaleFont(13),
      fontWeight: '700',
      marginTop: spacing.sm,
    },
    dayPanel: {
      marginTop: spacing.lg,
      borderRadius: radius.xl,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.lg,
    },
    dayPanelTitle: {
      color: colors.white,
      fontSize: scaleFont(17),
      fontWeight: '900',
    },
    dayPanelSubtitle: {
      color: colors.grey,
      fontSize: scaleFont(12),
      fontWeight: '700',
      marginTop: 2,
      marginBottom: spacing.md,
    },
    emptyDayText: {
      color: colors.greyDark,
      fontSize: scaleFont(13),
      fontWeight: '600',
      paddingVertical: spacing.md,
    },
    eventCard: {
      borderRadius: radius.md,
      backgroundColor: colors.cardDark,
      borderWidth: 1,
      borderColor: colors.border,
      borderLeftWidth: 3,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    eventTimeRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    eventTrailing: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    eventTime: {
      color: colors.white,
      fontSize: scaleFont(14),
      fontWeight: '800',
    },
    eventBadge: {
      borderRadius: radius.round,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    eventBadgeText: {
      fontSize: scaleFont(10),
      fontWeight: '900',
    },
    eventDetail: {
      color: colors.grey,
      fontSize: scaleFont(12),
      fontWeight: '600',
      marginTop: 4,
    },
    statsCard: {
      borderRadius: radius.xl,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      padding: spacing.lg,
      marginBottom: spacing.md,
    },
    statsTitle: {
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '900',
      marginBottom: spacing.md,
    },
    statsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      marginBottom: spacing.sm,
    },
    statsDot: {
      width: 9,
      height: 9,
      borderRadius: 5,
    },
    statsLabel: {
      flex: 1,
      color: colors.grey,
      fontSize: scaleFont(13),
      fontWeight: '600',
    },
    statsCount: {
      color: colors.white,
      fontSize: scaleFont(14),
      fontWeight: '900',
    },
    statsDivider: {
      height: 1,
      backgroundColor: colors.border,
      marginVertical: spacing.sm,
    },
    statsTotalRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    statsTotalLabel: {
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '900',
    },
    statsTotalCount: {
      color: colors.greenLight,
      fontSize: scaleFont(18),
      fontWeight: '900',
    },
    ownerCard: {
      alignItems: 'center',
      borderRadius: radius.xl,
      backgroundColor: colors.card,
      borderWidth: 1,
      borderColor: colors.border,
      paddingVertical: spacing.lg,
      paddingHorizontal: spacing.lg,
      marginTop: spacing.md,
    },
    ownerAvatar: {
      width: 72,
      height: 72,
      borderRadius: 36,
      backgroundColor: colors.cardDark,
    },
    ownerAvatarPlaceholder: {
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.border,
    },
    ownerName: {
      marginTop: spacing.sm,
      color: colors.white,
      fontSize: scaleFont(13),
      fontWeight: '900',
      maxWidth: '100%',
    },
  });
