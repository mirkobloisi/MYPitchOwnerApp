import Ionicons from '@expo/vector-icons/Ionicons';
import { LinearGradient } from 'expo-linear-gradient';
import { usePathname, useRouter } from 'expo-router';
import React, { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import WebInboxPanel from './WebInboxPanel';
import { useTranslation } from '../i18n/LanguageContext';
import { useAcademyRealtime } from '../lib/academyRealtime';
import { useAuth } from '../lib/auth';
import {
  BOTTOM_BAR_HEIGHT,
  useBreakpoint,
} from '../theme/breakpoints';
import { CONTENT_ZOOM_WHEN_FULL, ContentZoomContext } from '../theme/contentZoom';
import { AppColors, weeklineColors } from '../theme/palettes';
import { useAppTheme } from '../theme/ThemeContext';
import { radius, spacing } from '../theme/layout';
import { scaleFont } from '../theme/typography';

type IconName = keyof typeof Ionicons.glyphMap;

const NAV_ITEMS: { name: string; href: string; labelKey: string; icon: IconName }[] = [
  { name: 'agenda', href: '/agenda', labelKey: 'nav.agenda', icon: 'calendar-outline' },
  { name: 'pitches', href: '/pitches', labelKey: 'nav.pitches', icon: 'football-outline' },
  { name: 'academy', href: '/academy', labelKey: 'nav.academy', icon: 'school-outline' },
  { name: 'availability', href: '/availability', labelKey: 'nav.availability', icon: 'time-outline' },
  { name: 'stats', href: '/stats', labelKey: 'nav.stats', icon: 'bar-chart-outline' },
  { name: 'profile', href: '/profile', labelKey: 'nav.profile', icon: 'person-circle-outline' },
];
const PRIMARY_NAV_NAMES = new Set(['agenda', 'availability', 'academy']);
// Phone pages whose top right corner is free for the floating bell. The Agenda
// has its own, and detail pages keep their own buttons there.
const BELL_PAGES = new Set(['/academy', '/availability', '/pitches', '/stats', '/profile', '/transactions']);

/**
 * A detail screen reached from a tab (a booking, an academy's own page)
 * still highlights the tab it came from, rather than showing no active item.
 */
const ROUTE_TAB_OVERRIDE: Record<string, string> = {
  '/academy-details': '/academy',
  '/academy-chat': '/academy',
  '/academy-group': '/academy',
  '/booking-details': '/agenda',
  '/block-slot': '/agenda',
  '/add-external-booking': '/agenda',
  '/booking-settings': '/agenda',
  '/manage-block': '/agenda',
  '/team': '/profile',
};

/**
 * Browser navigation for the Pitch Owner app, kept mounted at the root so it
 * never disappears — not for the six desktop tabs, and not for a detail screen
 * (an academy's own page, a booking) reached by drilling into one of them.
 *
 * Native keeps the platform tab bar and has no equivalent of the sidebar — see
 * (tabs)/_layout.tsx.
 */
export default function WebAppShell({ children }: { children: ReactNode }) {
  const { isDesktop, isTablet, sidebarWidth } = useBreakpoint();
  const { t } = useTranslation();
  const pathname = usePathname();
  const isWeeklineDesktop = isDesktop;
  const isWeeklineWeb = Platform.OS === 'web';
  const router = useRouter();
  const { unread } = useAcademyRealtime();
  const { pitchOwner, canUseTab } = useAuth();
  // A staff member only sees the sections their owner gave them.
  const navItems = useMemo(() => NAV_ITEMS.filter((item) => canUseTab(item.name)), [canUseTab]);
  const primaryNavItems = navItems.filter((item) => PRIMARY_NAV_NAMES.has(item.name));
  const moreNavItems = navItems.filter((item) => !PRIMARY_NAV_NAMES.has(item.name));
  const canSeeInbox = canUseTab('academy');
  const [isInboxOpen, setIsInboxOpen] = useState(false);
  useEffect(() => {
    setIsInboxOpen(false);
    setIsMoreOpen(false);
    setPageScrolled(false);
  }, [pathname]);
  // The floating bell on a phone steps aside once the page is scrolled, so it
  // never sits on top of what the owner is reading or tapping.
  const [pageScrolled, setPageScrolled] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const onScroll = (event: Event) => {
      const page = event.target as HTMLElement | null;
      // Only the page itself counts, not a short list scrolling inside it.
      if (!page || typeof page.scrollTop !== 'number' || page.clientHeight < window.innerHeight * 0.6) return;
      if (page.scrollHeight <= page.clientHeight) return;
      setPageScrolled(page.scrollTop > 24);
    };
    document.addEventListener('scroll', onScroll, true);
    return () => document.removeEventListener('scroll', onScroll, true);
  }, []);
  const { colors } = useAppTheme();
  const shellColors = isWeeklineWeb ? weeklineColors : colors;
  const themed = useMemo(() => makeStyles(shellColors), [shellColors]);
  const [isMoreOpen, setIsMoreOpen] = useState(false);

  // On a tablet the side navigation can slide away; the page then gets the
  // room and grows a little so it is easier to read. The choice is remembered.
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem('mypitch.sidebarHidden') === '1'; } catch { return false; }
  });
  const collapsed = isTablet && sidebarHidden;
  const slide = useRef(new Animated.Value(collapsed ? 0 : 1)).current;
  useEffect(() => {
    Animated.timing(slide, { toValue: collapsed ? 0 : 1, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [collapsed, slide]);
  function toggleSidebar() {
    const next = !sidebarHidden;
    setSidebarHidden(next);
    try { localStorage.setItem('mypitch.sidebarHidden', next ? '1' : '0'); } catch { /* private mode */ }
  }
  const contentZoom = collapsed ? CONTENT_ZOOM_WHEN_FULL : 1;

  if (Platform.OS !== 'web') return <>{children}</>;

  const waiting: Record<string, number> = {
    academy: unread.players + unread.parents + unread.messages,
  };

  const effectivePath = ROUTE_TAB_OVERRIDE[pathname] ?? pathname;

  return (
    <View style={styles.root}>
      <Animated.View
        style={[
          styles.content,
          isWeeklineDesktop && styles.weeklineContent,
          isDesktop
            ? { paddingLeft: isTablet ? slide.interpolate({ inputRange: [0, 1], outputRange: [0, sidebarWidth] }) : sidebarWidth }
            : { paddingBottom: BOTTOM_BAR_HEIGHT },
        ]}
      >
        <ContentZoomContext.Provider value={contentZoom}>
          <View style={[styles.content, contentZoom !== 1 && ({ zoom: contentZoom } as any)]}>
            {children}
          </View>
        </ContentZoomContext.Provider>
      </Animated.View>

      {isDesktop && isTablet ? (
        <Animated.View
          style={[styles.sidebarHandle, { left: slide.interpolate({ inputRange: [0, 1], outputRange: [0, sidebarWidth] }) }]}
        >
          <Pressable
            style={styles.sidebarHandleButton}
            onPress={toggleSidebar}
            accessibilityRole="button"
            accessibilityLabel={collapsed ? t('nav.showMenu') : t('nav.hideMenu')}
            accessibilityState={{ expanded: !collapsed }}
          >
            <Ionicons name={collapsed ? 'chevron-forward' : 'chevron-back'} size={16} color="#A5B8C4" />
          </Pressable>
        </Animated.View>
      ) : null}

      {isDesktop ? (
        <Animated.View
          pointerEvents={collapsed ? 'none' : 'auto'}
          style={[
            themed.sidebar,
            isWeeklineDesktop && styles.weeklineSidebar,
            { width: sidebarWidth },
            isTablet && { transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [-sidebarWidth - 2, 0] }) }] },
          ]}
        >
          {isWeeklineDesktop && (
            <LinearGradient
              colors={['#0B1722', '#0D1B26', '#0A151E']}
              style={StyleSheet.absoluteFill}
            />
          )}
          <View style={[themed.brandRow, isWeeklineDesktop && styles.weeklineBrandRow]}>
            <Image
              source={isWeeklineDesktop
                ? require('../../assets/images/mypitch-weekline-logo.png')
                : require('../../assets/images/mypitch-logo.png')}
              style={[themed.brandLogo, isWeeklineDesktop && styles.weeklineBrandLogo, isWeeklineDesktop && { width: Math.min(180, sidebarWidth - 26) }]}
              resizeMode="contain"
              accessibilityLabel="MYPitch"
            />
            {!isWeeklineDesktop && <Text style={themed.brandRole}>{t('login.subtitle')}</Text>}
          </View>

          {isWeeklineDesktop && <Text style={styles.weeklineNavHeading}>{t('nav.workspace')}</Text>}
          <View style={themed.navGroup}>
            {navItems.map((item) => (
              <NavItem
                key={item.name}
                label={t(item.labelKey)}
                icon={item.icon}
                isDesktop
                isFocused={effectivePath === item.href}
                waiting={waiting[item.name] ?? 0}
                colorsOverride={isWeeklineWeb ? weeklineColors : undefined}
                weekline={isWeeklineDesktop}
                onPress={() => router.replace(item.href as any)}
              />
            ))}
          </View>
          {canSeeInbox ? <Pressable
            style={[themed.inboxOpenButton, isWeeklineDesktop && styles.weeklineInboxButton]}
            onPress={() => setIsInboxOpen(true)}
          >
            <Ionicons
              name={isDesktop ? 'notifications-outline' : 'mail-outline'}
              size={isWeeklineDesktop ? 15 : 17}
              color={isWeeklineDesktop ? weeklineColors.greenLight : colors.greenLight}
            />
            <Text style={[themed.inboxOpenLabel, isWeeklineDesktop && styles.weeklineInboxLabel]}>
              {t('inbox.title')}
            </Text>
            {unread.players + unread.parents + unread.messages > 0 ? (
              <Text style={themed.inboxOpenCount}>
                {unread.players + unread.parents + unread.messages}
              </Text>
            ) : null}
          </Pressable> : null}
          {isWeeklineDesktop && (
            <View style={styles.weeklineOwnerFooter}>
              <Text style={styles.weeklineOwnerName} numberOfLines={1}>
                {pitchOwner?.business_name || 'MYPitch'}
              </Text>
              <Text style={styles.weeklineOwnerCaption}>{t('nav.ownerWorkspace')}</Text>
            </View>
          )}
        </Animated.View>
      ) : (
        <View style={themed.bottomBar}>
          {primaryNavItems.map((item) => (
            <NavItem
              key={item.name}
              label={t(item.labelKey)}
              icon={item.icon}
              isDesktop={false}
              isFocused={effectivePath === item.href}
              waiting={waiting[item.name] ?? 0}
              colorsOverride={isWeeklineWeb ? weeklineColors : undefined}
              onPress={() => router.replace(item.href as any)}
            />
          ))}
          {moreNavItems.length > 0 ? <Pressable
            style={({ pressed }) => [themed.bottomItem, moreNavItems.some((item) => item.href === effectivePath) && themed.bottomItemActive, pressed && themed.itemPressed]}
            onPress={() => setIsMoreOpen((open) => !open)}
            accessibilityRole="button"
            accessibilityState={{ expanded: isMoreOpen }}
          >
            <View style={styles.moreIconWrap}>
              <Ionicons name="ellipsis-horizontal" size={20} color={moreNavItems.some((item) => item.href === effectivePath) ? shellColors.greenLight : shellColors.greyDark} />
            </View>
            <Text style={[themed.bottomLabel, { color: moreNavItems.some((item) => item.href === effectivePath) ? shellColors.greenLight : shellColors.greyDark }]}>{t('nav.more')}</Text>
          </Pressable> : null}
        </View>
      )}

      {!isDesktop && isMoreOpen ? <MoreMenu items={moreNavItems} label={t} activePath={effectivePath} onNavigate={(href) => { setIsMoreOpen(false); router.replace(href as any); }} /> : null}

      {!isDesktop && BELL_PAGES.has(pathname) && !pageScrolled && canSeeInbox ? (
        <Pressable
          style={styles.notificationButton}
          onPress={() => setIsInboxOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={t('inbox.notifications')}
        >
          <Ionicons name="notifications-outline" size={20} color={shellColors.white} />
          {unread.players + unread.parents + unread.messages > 0 ? (
            <View style={styles.notificationBadge}>
              <Text style={styles.notificationBadgeText}>{unread.players + unread.parents + unread.messages}</Text>
            </View>
          ) : null}
        </Pressable>
      ) : null}

      {isInboxOpen ? (
        <View style={styles.inboxOverlay}>
          <Pressable style={styles.inboxBackdrop} onPress={() => setIsInboxOpen(false)} />
          <WebInboxPanel initialTab="notifications" />
          <Pressable style={styles.closeInbox} onPress={() => setIsInboxOpen(false)} accessibilityLabel="Close inbox">
            <Ionicons name="close" size={19} color="#A5B8C4" />
          </Pressable>
        </View>
      ) : null}

    </View>
  );
}

function MoreMenu({
  items,
  label,
  activePath,
  onNavigate,
  desktop = false,
}: {
  items: typeof NAV_ITEMS;
  label: (key: string) => string;
  activePath: string;
  onNavigate: (href: string) => void;
  desktop?: boolean;
}) {
  // Only ever shown on the web, where everything uses the blue palette.
  const colors = weeklineColors;
  void desktop;
  return (
    <View style={[styles.moreMenu, desktop ? styles.desktopMoreMenu : styles.mobileMoreMenu, { backgroundColor: colors.card, borderColor: colors.border }]}>
      {items.map((item) => {
        const active = activePath === item.href;
        return (
          <Pressable key={item.name} style={[styles.moreMenuItem, active && { backgroundColor: colors.greenSoft }]} onPress={() => onNavigate(item.href)}>
            <Ionicons name={item.icon} size={17} color={active ? colors.greenLight : colors.greyDark} />
            <Text style={[styles.moreMenuLabel, { color: active ? colors.white : colors.grey }]}>{label(item.labelKey)}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function NavItem({
  label,
  icon,
  isDesktop,
  isFocused,
  waiting,
  colorsOverride,
  weekline = false,
  onPress,
}: {
  label: string;
  icon: IconName;
  isDesktop: boolean;
  isFocused: boolean;
  waiting: number;
  colorsOverride?: AppColors;
  weekline?: boolean;
  onPress: () => void;
}) {
  const { colors: appColors } = useAppTheme();
  const colors = colorsOverride ?? appColors;
  const themed = useMemo(() => makeStyles(colors), [colors]);
  const tint = isFocused ? colors.greenLight : colors.greyDark;

  return (
    <Pressable
      onPress={onPress}
      style={(state) => [
        isDesktop ? themed.sidebarItem : themed.bottomItem,
        isDesktop && weekline && styles.weeklineNavItem,
        isDesktop && isFocused && themed.sidebarItemActive,
        isDesktop && weekline && isFocused && styles.weeklineNavItemActive,
        isDesktop &&
          !isFocused &&
          (state as { hovered?: boolean }).hovered &&
          themed.sidebarItemHovered,
        state.pressed && themed.itemPressed,
      ]}
    >
      <View>
        <Ionicons name={icon} size={isDesktop ? (weekline ? 19 : 18) : 20} color={tint} />

        {waiting > 0 ? (
          <View style={themed.bell}>
            <Ionicons name="notifications" size={8} color={colors.blackText} />
          </View>
        ) : null}
      </View>
      <Text
        numberOfLines={isDesktop ? undefined : 1}
        style={[
          isDesktop ? themed.sidebarLabel : themed.bottomLabel,
          isDesktop && weekline && styles.weeklineNavText,
          { color: tint },
          isFocused && themed.labelActive,
          isDesktop && weekline && isFocused && styles.weeklineNavTextActive,
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  content: {
    flex: 1,
  },
  weeklineContent: {
    backgroundColor: '#08111a',
  },
  sidebarHandle: {
    position: 'absolute',
    top: '50%',
    marginTop: -28,
    zIndex: 60,
  },
  sidebarHandleButton: {
    width: 20,
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopRightRadius: 10,
    borderBottomRightRadius: 10,
    backgroundColor: '#142637',
    borderWidth: 1,
    borderLeftWidth: 0,
    borderColor: '#30495B',
    outlineStyle: 'none' as any,
  },
  weeklineSidebar: {
    backgroundColor: weeklineColors.backgroundSoft,
    paddingHorizontal: 13,
    paddingTop: 22,
  },
  weeklineBrandRow: {
    height: 70,
    justifyContent: 'center',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: '#30495B',
    marginBottom: 18,
    paddingHorizontal: 2,
  },
  weeklineBrandLogo: {
    width: 180,
    aspectRatio: 2048 / 688,
  },
  weeklineNavHeading: {
    color: '#84A5BC',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
    paddingHorizontal: 11,
    paddingBottom: 10,
  },
  weeklineNavItem: {
    borderWidth: 0,
    borderRadius: 5,
    paddingHorizontal: 11,
    paddingVertical: 11,
    gap: 11,
  },
  weeklineNavItemActive: {
    backgroundColor: '#1C4563',
    borderWidth: 0,
  },
  weeklineNavText: {
    fontSize: 15,
    fontWeight: '500',
  },
  weeklineNavTextActive: {
    fontWeight: '700',
    color: weeklineColors.white,
  },
  weeklineInboxButton: {
    marginTop: 16,
    paddingHorizontal: 11,
    paddingVertical: 11,
    borderRadius: 5,
  },
  weeklineInboxLabel: {
    fontSize: 15,
  },
  moreAnchor: {
    position: 'relative',
    zIndex: 25,
  },
  moreMenu: {
    position: 'absolute',
    zIndex: 40,
    elevation: 14,
    backgroundColor: weeklineColors.card,
    borderWidth: 1,
    borderColor: weeklineColors.border,
    borderRadius: 9,
    padding: 5,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 5 },
  },
  desktopMoreMenu: {
    top: 0,
    left: '100%',
    width: 210,
  },
  mobileMoreMenu: {
    right: 8,
    bottom: BOTTOM_BAR_HEIGHT + 7,
    width: 220,
  },
  moreMenuItem: {
    minHeight: 42,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    paddingHorizontal: 10,
    borderRadius: 6,
  },
  moreMenuLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  moreIconWrap: {
    width: 22,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notificationButton: {
    position: 'absolute',
    zIndex: 45,
    top: 9,
    right: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(16,28,39,0.94)',
    borderWidth: 1,
    borderColor: weeklineColors.border,
  },
  weeklineNotificationButton: {
    backgroundColor: '#101C27',
  },
  notificationBadge: {
    position: 'absolute',
    right: -2,
    top: -2,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 3,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: weeklineColors.greenLight,
  },
  notificationBadgeText: {
    color: weeklineColors.blackText,
    fontSize: 9,
    fontWeight: '800',
  },
  weeklineOwnerFooter: {
    marginTop: 'auto',
    borderTopWidth: 1,
    borderTopColor: weeklineColors.border,
    paddingTop: 13,
    paddingHorizontal: 8,
    paddingBottom: 14,
  },
  weeklineOwnerName: {
    color: weeklineColors.white,
    fontSize: 13,
    fontWeight: '600',
  },
  weeklineOwnerCaption: {
    color: weeklineColors.greyDark,
    fontSize: 11,
    marginTop: 3,
  },
  inboxOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 50,
  },
  inboxBackdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.52)',
  },
  closeInbox: {
    position: 'absolute',
    right: 13,
    top: 19,
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

const makeStyles = (colors: AppColors) =>
  StyleSheet.create({
    bell: {
      position: 'absolute',
      right: -6,
      top: -4,
      width: 14,
      height: 14,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.greenLight,
    },
    sidebar: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      backgroundColor: colors.card,
      borderRightWidth: 1,
      borderRightColor: colors.border,
      paddingHorizontal: spacing.md,
      paddingTop: spacing.xl,
    },
    brandRow: {
      paddingHorizontal: spacing.xs,
      marginBottom: spacing.xl,
      alignItems: 'center',
    },
    brandLogo: {
      width: 138,
      aspectRatio: 600 / 177,
    },
    brandRole: {
      color: colors.greenLight,
      fontSize: scaleFont(10),
      fontWeight: '800',
      marginTop: 6,
      textTransform: 'uppercase',
      letterSpacing: 0.8,
    },
    navGroup: {
      gap: 4,
    },
    inboxOpenButton: {
      marginTop: 16,
      paddingHorizontal: 12,
      paddingVertical: 11,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: colors.border,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    inboxOpenLabel: {
      flex: 1,
      color: colors.white,
      fontSize: 12,
      fontWeight: '600',
    },
    inboxOpenCount: {
      color: colors.greenLight,
      fontSize: 11,
      fontWeight: '700',
    },
    sidebarItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.sm,
      paddingVertical: 11,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    sidebarItemActive: {
      backgroundColor: colors.greenSoft,
      borderColor: colors.borderGreen,
    },
    sidebarItemHovered: {
      backgroundColor: colors.surfaceMuted,
    },
    sidebarLabel: {
      fontSize: scaleFont(13),
      fontWeight: '800',
    },
    bottomBar: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: BOTTOM_BAR_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: colors.card,
      borderTopWidth: 1,
      borderTopColor: colors.border,
    },
    bottomItem: {
      flexGrow: 1,
      flexShrink: 1,
      flexBasis: 'auto',
      minWidth: 0,
      paddingHorizontal: 2,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 2,
      paddingVertical: spacing.xs,
      // No browser focus box around a tab after it is tapped.
      outlineStyle: 'none' as any,
    },
    bottomItemActive: {
      backgroundColor: colors.greenSoft,
    },
    bottomLabel: {
      fontSize: scaleFont(11),
      fontWeight: '800',
    },
    labelActive: {
      fontWeight: '900',
    },
    itemPressed: {
      opacity: 0.7,
    },
  });
