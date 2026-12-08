import type { Session } from '@supabase/supabase-js';
import React, {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { fetchCurrentOwnerTerms } from './ownerTerms';
import { fetchMyLatestOwnerTermsAcceptance } from './pitchData';
import { supabase } from './supabase';
import type { VenueAddress } from './venueAddress';
import { withAbortableTimeout, withTimeout } from './withTimeout';

const OWNER_DATA_QUERY_TIMEOUT_MS = 10000;
const SESSION_CHECK_MS = 30000;

/**
 * A closed account keeps its token for up to an hour. Asking the server about it
 * makes the sign-in library drop a session that no longer exists, which signs
 * the screen out. A failed connection changes nothing.
 */
async function dropEndedSession() {
  try {
    const { data } = await supabase.auth.getSession();
    // The token is passed in so the shared sign-in lock is not held while waiting.
    if (data.session) await supabase.auth.getUser(data.session.access_token);
  } catch (error) {
    console.error('[auth] Could not check the session:', error);
  }
}

export type PitchOwnerRecord = {
  id: string;
  user_id: string;
  business_name: string;
  contact_name: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  logo_url: string | null;
  status: 'pending' | 'active' | 'suspended' | 'rejected';
  created_at: string;
};

export type PitchRecord = {
  id: string;
  pitch_owner_id: string;
  name: string;
  city: string;
  area: string | null;
  address: string | null;
  maps_url: string | null;
  pitch_type: string | null;
  format: string;
  duration_minutes: number;
  allow_half_hour_start: boolean;
  allowed_durations_minutes: number[];
  price_per_hour: number;
  platform_fee_percent: number;
  description: string | null;
  facilities: string[];
  status: 'active' | 'paused' | 'archived';
  player_booking_paused: boolean;
  player_booking_pause_reason: string | null;
  player_booking_paused_at: string | null;
  image_urls: string[];
};

type ProfileRecord = {
  id: string;
  role: string;
  full_name: string | null;
  email: string | null;
};

/**
 * A staff member's place in an owner's workspace. `allowed_tabs` is what the
 * owner chose for them; the database enforces the same list, so hiding a tab
 * here is a convenience, never the security boundary.
 */
export type StaffMembershipRecord = {
  id: string;
  pitch_owner_id: string;
  allowed_tabs: string[];
  status: string;
};

/** The workspace sections an owner can hand to a staff member. */
export const STAFF_ASSIGNABLE_TABS = [
  'agenda',
  'availability',
  'pitches',
  'academy',
  'stats',
  'transactions',
] as const;

type AuthContextValue = {
  isLoading: boolean;
  session: Session | null;
  profile: ProfileRecord | null;
  /** For a staff member this is their EMPLOYER's workspace record. */
  pitchOwner: PitchOwnerRecord | null;
  /** True for a signed-in staff member with an active membership. */
  isStaff: boolean;
  staffMembership: StaffMembershipRecord | null;
  /** Owners can use every tab; staff only the ones they were given (plus profile). */
  canUseTab: (tab: string) => boolean;
  pitches: PitchRecord[];
  activePitch: PitchRecord | null;
  setActivePitchId: (id: string) => void;
  /** Whether the signed-in owner has accepted the CURRENT_OWNER_TERMS_VERSION. */
  ownerTermsAccepted: boolean;
  refresh: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ error: string | null }>;
  signUp: (params: {
    email: string;
    password: string;
    businessName: string;
    contactName: string;
    phone: string;
    venueAddress?: VenueAddress;
  }) => Promise<{ error: string | null; needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [isLoading, setIsLoading] = useState(true);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [pitchOwner, setPitchOwner] = useState<PitchOwnerRecord | null>(null);
  const [pitches, setPitches] = useState<PitchRecord[]>([]);
  const [activePitchId, setActivePitchId] = useState<string | null>(null);
  const [ownerTermsAccepted, setOwnerTermsAccepted] = useState(false);
  const [staffMembership, setStaffMembership] = useState<StaffMembershipRecord | null>(null);
  const [resolvedOwnerUserId, setResolvedOwnerUserId] = useState<string | null>(null);
  const latestAuthUserIdRef = useRef<string | null>(null);
  const lastSeenUserIdRef = useRef<string | null>(null);

  // Each Owner has their own workspace. The moment the signed-in account
  // changes (sign-out, or signing in as someone else in the same tab), drop
  // everything that belonged to the previous account so it can never show
  // under the new one — not even for the instant before the new data loads.
  function adoptSession(nextSession: Session | null) {
    const nextUserId = nextSession?.user.id ?? null;
    latestAuthUserIdRef.current = nextUserId;
    if (lastSeenUserIdRef.current !== nextUserId) {
      lastSeenUserIdRef.current = nextUserId;
      setProfile(null);
      setPitchOwner(null);
      setPitches([]);
      setActivePitchId(null);
      setOwnerTermsAccepted(false);
      setStaffMembership(null);
      setResolvedOwnerUserId(null);
    }
    setSession(nextSession);
  }

  async function loadOwnerData(currentSession: Session | null) {
    if (!currentSession) {
      setProfile(null);
      setPitchOwner(null);
      setPitches([]);
      setActivePitchId(null);
      setOwnerTermsAccepted(false);
      setStaffMembership(null);
      if (latestAuthUserIdRef.current === null) setResolvedOwnerUserId(null);
      return;
    }

    const userId = currentSession.user.id;
    // A response that arrives after the signed-in account has changed belongs
    // to the previous account and must be thrown away, never applied.
    const isStale = () => latestAuthUserIdRef.current !== userId;

    try {
      // Every query here is individually bounded AND actually cancelled via
      // AbortController on timeout (see withTimeout.ts) — a plain
      // "stop waiting" timeout would leave the request occupying one of the
      // browser's handful of connection slots to Supabase forever, and this
      // function runs on every auth event (sign-in, tab-visible token
      // refresh, an explicit refresh() call), not just once at app start, so
      // a few of those piling up after the app sits idle is exactly what was
      // silently exhausting the connection pool and making every later
      // request — including ones with their own timeout — queue forever.
      const { data: profileData, error: profileError } = await withAbortableTimeout(
        supabase.from('profiles').select('id, role, full_name, email').eq('id', userId).maybeSingle(),
        OWNER_DATA_QUERY_TIMEOUT_MS,
        'loadOwnerData.profile'
      );

      if (profileError) throw profileError;
      if (isStale()) return;

      const profileRow = (profileData as ProfileRecord | null) ?? null;
      setProfile(profileRow);

      // A staff member works inside their employer's workspace: find their
      // active membership first, then load the employer's owner record (row
      // level security lets them read exactly that one).
      let membership: StaffMembershipRecord | null = null;
      if (profileRow?.role === 'staff') {
        const { data: membershipData, error: membershipError } = await withAbortableTimeout(
          supabase
            .from('owner_staff_memberships')
            .select('id, pitch_owner_id, allowed_tabs, status')
            .eq('user_id', userId)
            .eq('status', 'active')
            .maybeSingle(),
          OWNER_DATA_QUERY_TIMEOUT_MS,
          'loadOwnerData.staffMembership'
        );
        if (membershipError) throw membershipError;
        if (isStale()) return;
        membership = (membershipData as StaffMembershipRecord | null) ?? null;
      }
      setStaffMembership(membership);

      const ownerColumns =
        'id, user_id, business_name, contact_name, email, phone, address, logo_url, status, created_at';
      let ownerData: unknown = null;
      if (profileRow?.role === 'staff') {
        if (membership) {
          const { data, error: ownerError } = await withAbortableTimeout(
            supabase.from('pitch_owners').select(ownerColumns).eq('id', membership.pitch_owner_id).maybeSingle(),
            OWNER_DATA_QUERY_TIMEOUT_MS,
            'loadOwnerData.staffOwner'
          );
          if (ownerError) throw ownerError;
          ownerData = data;
        }
      } else {
        const { data, error: ownerError } = await withAbortableTimeout(
          supabase.from('pitch_owners').select(ownerColumns).eq('user_id', userId).maybeSingle(),
          OWNER_DATA_QUERY_TIMEOUT_MS,
          'loadOwnerData.owner'
        );
        if (ownerError) throw ownerError;
        ownerData = data;
      }

      if (isStale()) return;

      const owner = (ownerData as PitchOwnerRecord | null) ?? null;
      setPitchOwner(owner);

      if (owner && owner.status === 'active') {
        const { data: pitchesData, error: pitchesError } = await withAbortableTimeout(
          supabase
            .from('pitches')
            .select(
              'id, pitch_owner_id, name, city, area, address, maps_url, pitch_type, format, duration_minutes, allow_half_hour_start, allowed_durations_minutes, price_per_hour, platform_fee_percent, description, facilities, status, player_booking_paused, player_booking_pause_reason, player_booking_paused_at, image_urls'
            )
            .eq('pitch_owner_id', owner.id)
            .order('created_at', { ascending: true }),
          OWNER_DATA_QUERY_TIMEOUT_MS,
          'loadOwnerData.pitches'
        );

        if (pitchesError) throw pitchesError;
        if (isStale()) return;

        const ownedPitches = (pitchesData as PitchRecord[] | null) ?? [];
        setPitches(ownedPitches);
        // Keep the chosen pitch only if it really is one of THIS owner's.
        setActivePitchId((current) =>
          current && ownedPitches.some((pitch) => pitch.id === current)
            ? current
            : ownedPitches[0]?.id ?? null
        );

        if (membership) {
          // Staff work under the owner's own agreement with MYPitch; the
          // terms gate is the owner's, not theirs.
          setOwnerTermsAccepted(true);
        } else try {
          const acceptance = await fetchMyLatestOwnerTermsAcceptance();
          if (isStale()) return;
          // The version in force comes from the database, so publishing a new
          // Owner Terms version holds every owner at /accept-terms from its
          // effective date, without an app update. If the version itself can't
          // be read, fall back to "has accepted something" rather than locking
          // every owner out over a hiccup.
          const current = await fetchCurrentOwnerTerms().catch(() => null);
          if (isStale()) return;
          setOwnerTermsAccepted(current ? acceptance?.termsVersion === current.version : !!acceptance);
        } catch (acceptanceError) {
          if (isStale()) return;
          // Treat "couldn't tell" the same as "not accepted" — AppGate then
          // sends the owner to /accept-terms, which is safe to show again
          // even if they had actually already accepted (accepting a second
          // time for the same version is harmless), whereas silently letting
          // them into the app on a failed check is not.
          console.error('[auth] Failed to load owner terms acceptance:', acceptanceError);
          setOwnerTermsAccepted(false);
        }
      } else {
        setPitches([]);
        setActivePitchId(null);
        setOwnerTermsAccepted(false);
      }
    } catch (error) {
      // Never let a network/DB hiccup leave the app stuck on a loading
      // spinner forever — log it so it shows up in the Metro terminal, and
      // fall back to "no owner data" so AppGate can still route somewhere
      // sane (login/pending) instead of hanging indefinitely.
      console.error('[auth] Failed to load pitch owner data:', error);
      if (isStale()) return;
      setStaffMembership(null);
      setPitchOwner(null);
      setPitches([]);
      setActivePitchId(null);
      setOwnerTermsAccepted(false);
    }

    // A session is not ready for routing until its owner and terms checks
    // finish. Ignore a late response from a previous signed-in account.
    if (latestAuthUserIdRef.current === userId) setResolvedOwnerUserId(userId);
  }

  async function refresh() {
    const { data } = await withTimeout(supabase.auth.getSession(), 12000, 'refresh.getSession()');
    adoptSession(data.session);
    await loadOwnerData(data.session);
  }

  useEffect(() => {
    let isMounted = true;

    withTimeout(supabase.auth.getSession(), 12000, 'getSession()')
      .then(async ({ data }) => {
        if (!isMounted) return;
        adoptSession(data.session);
        // loadOwnerData bounds and catches every query itself now, so it
        // never needs an outer timeout wrapper to avoid hanging forever.
        await loadOwnerData(data.session);
      })
      .catch((error) => {
        console.error('[auth] Failed to load initial session:', error);
      })
      .finally(() => {
        if (isMounted) setIsLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!isMounted) return;
      adoptSession(nextSession);
      // Do NOT await Supabase calls inside this callback. Supabase waits for
      // every listener to finish before an auth call such as updateUser()
      // or signIn() returns, while still holding the auth lock; loading the
      // owner data needs that same lock, so awaiting it here made "change
      // password" spin until the lock timed out. Running it on the next tick
      // lets the auth call finish first. loadOwnerData catches its own
      // errors and timeouts internally.
      setTimeout(() => {
        if (isMounted) void loadOwnerData(nextSession);
      }, 0);
    });

    // Browsers throttle or fully pause background-tab timers and can drop a
    // TCP connection silently while the laptop sleeps or the tab sits
    // hidden a long time. Neither failure raises an error on its own, so
    // without this the owner/pitch data on screen can simply go stale until
    // something else happens to refetch it. Proactively reloading it the
    // moment the tab becomes visible again means the app recovers on its
    // own — the person should never need to reload the page to unstick it.
    let removeVisibilityListener: (() => void) | undefined;
    if (typeof document !== 'undefined') {
      const onVisible = () => {
        if (document.visibilityState === 'visible' && isMounted) {
          void dropEndedSession();
          refresh().catch((error) => {
            console.error('[auth] Failed to refresh on tab focus:', error);
          });
        }
      };
      document.addEventListener('visibilitychange', onVisible);
      removeVisibilityListener = () => document.removeEventListener('visibilitychange', onVisible);
    }

    const sessionCheck = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') void dropEndedSession();
    }, SESSION_CHECK_MS);

    return () => {
      isMounted = false;
      clearInterval(sessionCheck);
      listener.subscription.unsubscribe();
      removeVisibilityListener?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function signIn(email: string, password: string) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      return { error: error.message };
    }
    return { error: null };
  }

  // Used by the "Request owner access" signup screen. The actual role change
  // (profiles.role -> 'pitch_owner') and the pending pitch_owners row are
  // both created server-side by handle_new_user() off the pitch_owner_signup
  // metadata flag, not here — that way the request exists immediately even
  // when Supabase requires email confirmation before a session exists.
  async function signUp(params: {
    email: string;
    password: string;
    businessName: string;
    contactName: string;
    phone: string;
    venueAddress?: VenueAddress;
    ownerTermsSummary?: { version: string; acceptedAt: string };
  }) {
    const { data, error } = await supabase.auth.signUp({
      email: params.email,
      password: params.password,
      options: {
        data: {
          pitch_owner_signup: true,
          business_name: params.businessName,
          contact_name: params.contactName,
          phone: params.phone,
          ...(params.venueAddress ? {
            venue_country: params.venueAddress.country,
            venue_city: params.venueAddress.city,
            venue_street: params.venueAddress.street.trim(),
            venue_street_number: params.venueAddress.streetNumber.trim(),
            venue_postal_code: params.venueAddress.postalCode.trim(),
          } : {}),
          ...(params.ownerTermsSummary ? {
            owner_terms_summary_version: params.ownerTermsSummary.version,
            owner_terms_summary_accepted_at: params.ownerTermsSummary.acceptedAt,
          } : {}),
        },
      },
    });

    if (error) {
      return { error: error.message, needsEmailConfirmation: false };
    }

    return { error: null, needsEmailConfirmation: !data.session };
  }

  async function signOut() {
    await supabase.auth.signOut();
  }

  const activePitch = useMemo(
    () => pitches.find((pitch) => pitch.id === activePitchId) ?? pitches[0] ?? null,
    [pitches, activePitchId]
  );

  const authIsLoading = isLoading || (!!session && resolvedOwnerUserId !== session.user.id);

  const isStaff = !!staffMembership;
  const canUseTab = useMemo(
    () => (tab: string) => {
      if (!staffMembership) return true;
      return tab === 'profile' || staffMembership.allowed_tabs.includes(tab);
    },
    [staffMembership]
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      isLoading: authIsLoading,
      session,
      profile,
      pitchOwner,
      isStaff,
      staffMembership,
      canUseTab,
      pitches,
      activePitch,
      setActivePitchId,
      ownerTermsAccepted,
      refresh,
      signIn,
      signUp,
      signOut,
    }),
    [authIsLoading, session, profile, pitchOwner, isStaff, staffMembership, canUseTab, pitches, activePitch, ownerTermsAccepted]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }

  return context;
}
