import TheMovieDb from '@server/api/themoviedb';
import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import type {
  TmdbTvDetails,
  TmdbTvSeasonResult,
} from '@server/api/themoviedb/interfaces';
import Tvdb from '@server/api/tvdb';
import { MetadataProviderType, getSettings } from '@server/lib/settings';
import logger from '@server/logger';

export const getMetadataProvider = async (
  mediaType: 'movie' | 'tv' | 'anime'
): Promise<TheMovieDb | Tvdb> => {
  try {
    const settings = await getSettings();

    if (mediaType == 'movie') {
      return new TheMovieDb();
    }

    if (
      mediaType == 'tv' &&
      settings.metadataSettings.tv == MetadataProviderType.TVDB
    ) {
      return await Tvdb.getInstance();
    }

    if (
      mediaType == 'anime' &&
      settings.metadataSettings.anime == MetadataProviderType.TVDB
    ) {
      return await Tvdb.getInstance();
    }

    return new TheMovieDb();
  } catch (e) {
    logger.error('Failed to get metadata provider', {
      label: 'Metadata',
      message: e.message,
    });
    return new TheMovieDb();
  }
};

export const getTvMetadataProvider = async (
  tmdbTv: TmdbTvDetails
): Promise<TheMovieDb | Tvdb> =>
  getMetadataProvider(
    tmdbTv.keywords.results.some((keyword) => keyword.id === ANIME_KEYWORD_ID)
      ? 'anime'
      : 'tv'
  );

export const getProviderSeasons = async (
  tmdbTv: TmdbTvDetails
): Promise<{
  seasons: TmdbTvSeasonResult[];
  numberingTvdbId: number | null;
}> => {
  const metadataProvider = await getTvMetadataProvider(tmdbTv);

  if (metadataProvider instanceof TheMovieDb) {
    return { seasons: tmdbTv.seasons, numberingTvdbId: null };
  }

  const { show, tvdbSeasons } =
    await metadataProvider.getTvShowWithSeasonSource({ tvId: tmdbTv.id });

  return {
    seasons: show.seasons,
    numberingTvdbId: tvdbSeasons ? (show.external_ids.tvdb_id ?? null) : null,
  };
};
