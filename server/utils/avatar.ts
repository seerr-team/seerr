import { getSettings } from '@server/lib/settings';

export const DEFAULT_AVATAR_PATH = '/images/default_avatar.png';

const isGravatar = (avatar: string): boolean =>
  URL.canParse(avatar, 'https://localhost') &&
  /(^|\.)gravatar\.com\.?$/.test(new URL(avatar, 'https://localhost').hostname);

export const resolveAvatar = (avatar: string): string =>
  !getSettings().main.gravatarEnabled && isGravatar(avatar)
    ? DEFAULT_AVATAR_PATH
    : avatar;
