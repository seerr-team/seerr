export const ombiContentType = 'application/vnd.seerr.ombi+json';
export const ombiFileLimit = 4 * 1024 * 1024;

export const skipReasons = {
  missingOwner: 'Missing account or explicit user mapping',
  invalidDate: 'Invalid or future request date',
  missingId: 'Supply a verified TMDB ID',
  ambiguous: 'Multiple Seerr media rows',
  blocked: 'Blocklisted',
  missingSeasons: 'No recorded seasons',
  conflict: 'Conflicting external IDs. Verify and map the TMDB ID',
  correctionConflict: 'Another Ombi title uses this TMDB ID',
  duplicate: 'Duplicate request',
} as const;
