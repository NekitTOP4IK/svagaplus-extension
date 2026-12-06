export interface ExtensionSettings {
  socialRatingEnabled: boolean;
  customNicknamesEnabled: boolean;
  vodUnmuteEnabled: boolean;
  vodServerAudioEnabled: boolean;
  vodServerAudioOffered: boolean;
}

export interface ViewerAccount {
  token: string;
  twitchLogin: string;
  avatarUrl: string | null;
  telegramLinked: boolean;
  lastCheckedAt: number;
}

export type ViewerAuthSource = 'oauth' | 'background' | 'popup' | 'api';

export type ViewerAuthStage =
  | 'authorize_url'
  | 'redirect_uri_validation'
  | 'launch_web_auth_flow'
  | 'oauth_callback_validation'
  | 'token_exchange'
  | 'viewer_hydration'
  | 'popup_message_transport'
  | 'settings_update';

export interface ViewerAuthFeedback {
  error: string | null;
  details: string | null;
  redirectUri: string | null;
  actualRedirectUri: string | null;
  source: ViewerAuthSource | null;
  stage: ViewerAuthStage | null;
  updatedAt: number;
}

export interface RuntimeChannelState {
  channelLogin: string | null;
  ratingEnabledForChannel: boolean | null;
  lastUpdatedAt: number;
}

export interface V3Badge {
  id: string;
  source: 'tra' | 'collectible' | 'tsr';
  title: string;
  url: string | null;
  kind: string | null;
  rank: number | null;
  periodId: string | null;
  active: boolean;
  rarity?: 'common' | 'rare' | 'epic' | 'mythic' | string | null;
  isAnimated?: boolean;
}

export interface V3ViewerBadges {
  viewer: {
    id: string | null;
    login: string;
    twitchId: string | null;
  };
  badges: V3Badge[];
  traBadges: V3Badge[];
  collectibleBadges?: V3Badge[];
  tsrBadges: V3Badge[];
}

export interface SocialRating {
  channelLogin: string;
  viewerLogin: string;
  swagScore: number;
  socialScore: number;
  enabled: boolean;
}

export interface SocialChannelStatus {
  channelLogin: string;
  ratingEnabled: boolean;
  activityPublic: boolean;
}
