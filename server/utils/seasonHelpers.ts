// mappings translate into the sent series' numbering, which TheTVDB's own seasons of it already use
export const appliesSeasonMappings = (
  tvdbSeasons: boolean | null,
  show: { external_ids: { tvdb_id?: number | null } },
  tvdbId: number | null | undefined
): boolean => !tvdbSeasons || show.external_ids.tvdb_id !== tvdbId;
