import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import React, { ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { useTranslation } from '../i18n/LanguageContext';
import { useAcademyRealtime } from '../lib/academyRealtime';
import { AppColors } from '../theme/palettes';
import { useAppTheme } from '../theme/ThemeContext';
import { radius } from '../theme/layout';
import AnimatedPressable from './AnimatedPressable';
import { scaleFont } from '../theme/typography';
import { useBreakpoint } from '../theme/breakpoints';

type AppHeaderProps = {
  title: string;
  subtitle?: string;
  showBack?: boolean;
  right?: ReactNode;
  onBackPress?: () => void;
  colors?: AppColors;
};

export default function AppHeader({
  title,
  subtitle,
  showBack = true,
  right,
  onBackPress,
  colors: colorsOverride,
}: AppHeaderProps) {
  const router = useRouter();
  const { colors: themeColors } = useAppTheme();
  const colors = colorsOverride ?? themeColors;
  const { isDesktop } = useBreakpoint();
  const { t } = useTranslation();
  const { unread } = useAcademyRealtime();
  const totalUnread = unread.players + unread.parents + unread.messages;
  const showNotificationBell = Platform.OS !== 'web' && !showBack;
  // Phone browser, top-level tab: title sits left (like Agenda and Academy), clear of the floating bell.
  const phoneTab = Platform.OS === 'web' && !isDesktop && !showBack;
  const styles = makeStyles(colors);

  function handleBack() {
    if (onBackPress) {
      onBackPress();
      return;
    }

    router.back();
  }

  return (
    <View>
      <View style={[styles.header, isDesktop && !showBack && styles.desktopTabHeader, phoneTab && styles.phoneTabHeader, Platform.OS === 'web' && (showBack || phoneTab) && !subtitle && styles.detailHeaderAlone]}>
        {showBack ? (
          <AnimatedPressable
            pressedScale={0.9}
            style={[styles.headerSide, isDesktop && !showBack && styles.desktopTabHeaderSide]}
            onPress={handleBack}
          >
            <View style={styles.backButton}>
              <Ionicons name="chevron-back" size={22} color={colors.white} />
            </View>
          </AnimatedPressable>
        ) : (
          <View style={[styles.headerSide, isDesktop && !showBack && styles.desktopTabHeaderSide, phoneTab && styles.desktopTabHeaderSide]} />
        )}

        <Text numberOfLines={Platform.OS === 'web' && !isDesktop ? 2 : 1} style={[styles.headerTitle, showBack && styles.detailTitle, isDesktop && !showBack && styles.desktopTabTitle, phoneTab && styles.phoneTabTitle]}>
          {title}
        </Text>

        <View style={[styles.headerSide, styles.headerRight, isDesktop && !showBack && styles.desktopTabHeaderSide, phoneTab && styles.desktopTabHeaderSide]}>
          {showNotificationBell ? (
            <Pressable
              style={[styles.notificationButton, { backgroundColor: colors.card, borderColor: colors.border }]}
              onPress={() => router.push('/(tabs)/inbox' as any)}
              accessibilityRole="button"
              accessibilityLabel={t('inbox.notifications')}
            >
              <Ionicons name="notifications-outline" size={19} color={colors.white} />
              {totalUnread > 0 ? <View style={[styles.notificationBadge, { backgroundColor: colors.greenLight }]}><Text style={[styles.notificationBadgeText, { color: colors.blackText }]}>{totalUnread}</Text></View> : null}
            </Pressable>
          ) : right}
        </View>
      </View>

      {subtitle ? <Text style={[styles.subtitle, isDesktop && !showBack && styles.desktopTabSubtitle, phoneTab && styles.phoneTabSubtitle]}>{subtitle}</Text> : null}
    </View>
  );
}

const makeStyles = (colors: AppColors) => StyleSheet.create({
  header: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
  },
  headerSide: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backButton: {
    width: 44,
    height: 44,
    borderRadius: radius.round,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notificationButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
  },
  notificationBadge: {
    position: 'absolute',
    right: -3,
    top: -3,
    minWidth: 15,
    height: 15,
    paddingHorizontal: 3,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  notificationBadgeText: {
    fontSize: 8,
    fontWeight: '800',
  },
  headerTitle: {
    flex: 1,
    color: colors.white,
    fontSize: scaleFont(20),
    fontWeight: '900',
    textAlign: 'center',
  },
  // The right side grows with its button, so a long title stops short of it.
  headerRight: { width: 'auto', minWidth: 44 },
  detailTitle: { paddingHorizontal: 8 },
  detailHeaderAlone: { marginBottom: 14 },
  desktopTabHeader: { marginTop: 0 },
  phoneTabHeader: { marginTop: 10 },
  phoneTabTitle: {
    fontSize: 26,
    lineHeight: 32,
    fontWeight: '700',
    textAlign: 'left',
    paddingRight: 56,
  },
  phoneTabSubtitle: {
    textAlign: 'left',
    marginTop: 4,
    marginBottom: 16,
    paddingRight: 56,
  },
  desktopTabHeaderSide: { width: 0, height: 0 },
  desktopTabTitle: {
    fontSize: 32.4,
    lineHeight: 39.6,
    fontWeight: '700',
    textAlign: 'left',
  },
  desktopTabSubtitle: {
    color: colors.grey,
    fontSize: 12,
    fontWeight: '400',
    textAlign: 'left',
    marginTop: 3,
    marginBottom: 12,
  },
  subtitle: {
    color: colors.grey,
    fontSize: scaleFont(13),
    fontWeight: '600',
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 20,
  },
});
