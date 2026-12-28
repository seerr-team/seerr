import type { TmdbKeyword } from '@server/api/themoviedb/interfaces';
import type { MediaContext } from '@server/lib/routing/evaluateRuleset';

type TmdbMediaWithDetails = {
  genres: { id: number }[];
  original_language: string;
  keywords: { keywords: TmdbKeyword[] } | { results: TmdbKeyword[] };
  vote_average?: number;
  release_date?: string;
  first_air_date?: string;
  runtime?: number;
  episode_run_time?: number[];
  release_dates?: {
    results: {
      iso_3166_1: string;
      release_dates: { certification: string }[];
    }[];
  };
  content_ratings?: {
    results: { iso_3166_1: string; rating: string }[];
  };
  production_companies?: { id: number }[];
  networks?: { id: number }[];
  status?: string;
  origin_country?: string[];
};

export function buildMediaContext(
  tmdbMedia: TmdbMediaWithDetails,
  userId: number
): MediaContext {
  let keywordList: TmdbKeyword[] = [];
  if ('keywords' in tmdbMedia.keywords) {
    keywordList = tmdbMedia.keywords.keywords;
  } else if ('results' in tmdbMedia.keywords) {
    keywordList = tmdbMedia.keywords.results;
  }

  const releaseDate =
    'release_date' in tmdbMedia
      ? tmdbMedia.release_date
      : 'first_air_date' in tmdbMedia
        ? tmdbMedia.first_air_date
        : undefined;
  const mediaYear = releaseDate
    ? new Date(releaseDate).getFullYear()
    : undefined;

  const mediaRuntime =
    'runtime' in tmdbMedia
      ? tmdbMedia.runtime
      : 'episode_run_time' in tmdbMedia &&
          (tmdbMedia.episode_run_time ?? []).length > 0
        ? tmdbMedia.episode_run_time![0]
        : undefined;

  const mediaCertification = (() => {
    if ('release_dates' in tmdbMedia && tmdbMedia.release_dates) {
      const usRelease = tmdbMedia.release_dates.results.find(
        (r) => r.iso_3166_1 === 'US'
      );
      if (usRelease && 'release_dates' in usRelease) {
        const cert = usRelease.release_dates.find((rd) => rd.certification);
        return cert?.certification;
      }
    }
    if ('content_ratings' in tmdbMedia && tmdbMedia.content_ratings) {
      const usRating = tmdbMedia.content_ratings.results.find(
        (r) => r.iso_3166_1 === 'US'
      );
      return usRating?.rating;
    }
    return undefined;
  })();

  return {
    genreIds: tmdbMedia.genres.map((g) => g.id),
    language: tmdbMedia.original_language,
    keywordIds: keywordList.map((k: TmdbKeyword) => k.id),
    year: mediaYear,
    rating: 'vote_average' in tmdbMedia ? tmdbMedia.vote_average : undefined,
    userId,
    studioIds:
      'production_companies' in tmdbMedia
        ? (tmdbMedia.production_companies as { id: number }[]).map((c) => c.id)
        : undefined,
    networkIds:
      'networks' in tmdbMedia
        ? (tmdbMedia.networks as { id: number }[]).map((n) => n.id)
        : undefined,
    runtime: mediaRuntime,
    status: 'status' in tmdbMedia ? tmdbMedia.status : undefined,
    originCountry:
      'origin_country' in tmdbMedia
        ? (tmdbMedia.origin_country as string[])
        : undefined,
    certification: mediaCertification,
  };
}
