// structurally typed so it accepts both the Season entity and its serialized form
export const externalSeasonNumber = (season: {
  seasonNumber: number;
  dispatchedSeasonNumber?: number | null;
}): number => season.dispatchedSeasonNumber ?? season.seasonNumber;

// mappings translate into the sent series' numbering, which TheTVDB's own seasons of it already use
export const appliesSeasonMappings = (
  tvdbSeasons: boolean,
  show: { external_ids?: { tvdb_id?: number | null } },
  tvdbId: number | null | undefined
): boolean => !tvdbSeasons || show.external_ids?.tvdb_id !== tvdbId;
